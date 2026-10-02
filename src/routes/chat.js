const express = require('express');
const db = require('../db');
const asyncHandler = require('../asyncHandler');
const { requireEventPermission, optionalPublisher } = require('../auth');
const { PERMISSIONS } = require('../permissions');
const { findEvent } = require('./events');
const { newViewerId } = require('../eventIds');
const { cleanString, SHORT_MAX, MESSAGE_MAX } = require('../validate');
const { chatJoinLimiter, chatPostLimiter } = require('../rateLimit');

// Mounted at /api/v1/events/:eventId/chat with mergeParams.
const router = express.Router({ mergeParams: true });

// Moderation is open to the host and to any delegate whose role carries
// MANAGE_CHAT (co-host, moderator) -- a large celebration's chat is exactly
// the thing a host wants help with.
const manageChat = requireEventPermission(PERMISSIONS.MANAGE_CHAT);

function publicParticipant(row) {
  return {
    id: row.id,
    viewerId: row.viewer_id,
    displayName: row.display_name,
    role: row.role,
    muted: row.muted,
    removed: row.removed,
    joinedAt: row.joined_at
  };
}

function publicMessage(row) {
  return {
    id: row.id,
    body: row.body,
    pinned: row.pinned,
    createdAt: row.created_at,
    author: {
      displayName: row.display_name,
      role: row.role
    }
  };
}

async function loadEvent(req, res) {
  const event = await findEvent(req.params.eventId);
  if (!event || event.terminated) {
    res.status(404).json({ error: 'Event not found' });
    return null;
  }
  return event;
}

async function findParticipant(eventId, viewerId) {
  const { rows } = await db.query(
    'SELECT * FROM chat_participants WHERE event_id = $1 AND viewer_id = $2',
    [eventId, viewerId]
  );
  return rows[0] || null;
}

// Enters the event's one continuous conversation. A guest may already carry
// a viewerId from POST /events/:id/join (same handle, same person); a
// publisher token whose owner matches the event is recognized as the host
// automatically. Re-joining with the same viewerId just refreshes the name.
router.post('/join', chatJoinLimiter, optionalPublisher, asyncHandler(async (req, res) => {
  const event = await loadEvent(req, res);
  if (!event) return;

  const isHost = req.publisher && String(event.publisher_id) === String(req.publisher.id);

  const nameCheck = cleanString(req.body?.displayName, {
    fieldName: 'displayName',
    max: SHORT_MAX,
    required: !isHost
  });
  if (nameCheck.error) {
    return res.status(400).json({ error: nameCheck.error });
  }
  const displayName = nameCheck.value || event.host_name;
  const viewerId = req.body?.viewerId || newViewerId();
  const role = isHost ? 'host' : 'guest';

  const { rows } = await db.query(
    `INSERT INTO chat_participants (event_id, viewer_id, display_name, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (event_id, viewer_id)
       DO UPDATE SET display_name = EXCLUDED.display_name
     RETURNING *`,
    [event.event_id, viewerId, displayName, role]
  );

  const participant = rows[0];
  if (participant.removed) {
    return res.status(403).json({ error: 'You have been removed from this chat' });
  }

  return res.status(201).json(publicParticipant(participant));
}));

// The conversation itself, oldest first. `after` (a message id) paginates
// forward for polling clients.
router.get('/messages', asyncHandler(async (req, res) => {
  const event = await loadEvent(req, res);
  if (!event) return;

  const after = req.query.after === undefined ? 0 : Number(req.query.after);
  const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    return res.status(400).json({ error: 'after must be a nonnegative integer and limit must be between 1 and 200' });
  }
  const latest = req.query.latest === 'true';

  const { rows } = await db.query(
    `SELECT m.id, m.body, m.pinned, m.created_at, p.viewer_id, p.display_name, p.role
       FROM chat_messages m JOIN chat_participants p ON p.id = m.participant_id
      WHERE m.event_id = $1 AND m.deleted = FALSE AND m.id > $2
      ORDER BY m.id ${latest ? 'DESC' : 'ASC'} LIMIT $3`,
    [event.event_id, after, limit]
  );

  return res.json({ messages: (latest ? rows.reverse() : rows).map(publicMessage), count: rows.length });
}));

router.post('/messages', chatPostLimiter, asyncHandler(async (req, res) => {
  const event = await loadEvent(req, res);
  if (!event) return;

  const bodyCheck = cleanString(req.body?.body, { fieldName: 'body', max: MESSAGE_MAX });
  if (bodyCheck.error) {
    return res.status(400).json({ error: bodyCheck.error });
  }
  const viewerId = req.body?.viewerId;
  if (!viewerId) {
    return res.status(400).json({ error: 'viewerId is required' });
  }

  const participant = await findParticipant(event.event_id, viewerId);
  if (!participant || participant.removed) {
    return res.status(403).json({ error: 'Join the chat before posting' });
  }
  if (participant.muted) {
    return res.status(403).json({ error: 'You have been muted in this chat' });
  }

  const { rows } = await db.query(
    `INSERT INTO chat_messages (event_id, participant_id, body)
     VALUES ($1, $2, $3) RETURNING id, body, pinned, created_at`,
    [event.event_id, participant.id, bodyCheck.value]
  );

  return res.status(201).json(publicMessage({
    ...rows[0],
    viewer_id: participant.viewer_id,
    display_name: participant.display_name,
    role: participant.role
  }));
}));

// --- moderation routes below: host, or a delegate with MANAGE_CHAT ---

router.get('/participants', manageChat, asyncHandler(async (req, res) => {
  const { event } = req;

  const { rows } = await db.query(
    'SELECT * FROM chat_participants WHERE event_id = $1 ORDER BY joined_at',
    [event.event_id]
  );
  return res.json({ participants: rows.map(publicParticipant), count: rows.length });
}));

router.post('/messages/:messageId/pin', manageChat, asyncHandler(async (req, res) => {
  const { event } = req;

  const pinned = req.body?.pinned !== false;
  const { rows } = await db.query(
    `UPDATE chat_messages SET pinned = $3
      WHERE id = $1 AND event_id = $2 AND deleted = FALSE RETURNING id, pinned`,
    [req.params.messageId, event.event_id, pinned]
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Message not found' });
  }
  return res.json({ id: rows[0].id, pinned: rows[0].pinned });
}));

router.delete('/messages/:messageId', manageChat, asyncHandler(async (req, res) => {
  const { event } = req;

  const reasonCheck = cleanString(req.body?.reason, {
    fieldName: 'reason', max: SHORT_MAX, required: false
  });
  if (reasonCheck.error) {
    return res.status(400).json({ error: reasonCheck.error });
  }

  const { rows } = await db.query(
    `UPDATE chat_messages SET deleted = TRUE, deleted_reason = $3
      WHERE id = $1 AND event_id = $2 RETURNING id`,
    [req.params.messageId, event.event_id, reasonCheck.value || 'Removed by host']
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Message not found' });
  }
  return res.json({ id: rows[0].id, deleted: true });
}));

router.post('/participants/:participantId/mute', manageChat, asyncHandler(async (req, res) => {
  const { event } = req;

  const muted = req.body?.muted !== false;
  const { rows } = await db.query(
    `UPDATE chat_participants SET muted = $3
      WHERE id = $1 AND event_id = $2 RETURNING *`,
    [req.params.participantId, event.event_id, muted]
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Participant not found' });
  }
  return res.json(publicParticipant(rows[0]));
}));

router.post('/participants/:participantId/remove', manageChat, asyncHandler(async (req, res) => {
  const { event } = req;

  const { rows } = await db.query(
    `UPDATE chat_participants SET removed = TRUE
      WHERE id = $1 AND event_id = $2 RETURNING *`,
    [req.params.participantId, event.event_id]
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Participant not found' });
  }
  return res.json(publicParticipant(rows[0]));
}));

module.exports = router;
