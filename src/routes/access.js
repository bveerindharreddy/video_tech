const express = require('express');
const db = require('../db');
const asyncHandler = require('../asyncHandler');
const { requirePublisher } = require('../auth');
const { findEvent } = require('./events');
const { newAccessToken, hashApiKey } = require('../eventIds');
const { ROLES, permissionsFor } = require('../permissions');
const { cleanString, SHORT_MAX } = require('../validate');
const { accessManageLimiter } = require('../rateLimit');

// Mounted at /api/v1/events/:eventId/access with mergeParams.
//
// Granting and revoking access is the host's alone -- no delegated role
// carries MANAGE_ACCESS -- so this router requires the owning publisher
// rather than going through requireEventPermission.
const router = express.Router({ mergeParams: true });

router.use(requirePublisher, accessManageLimiter);

function publicGrant(row) {
  return {
    id: row.id,
    role: row.role,
    label: row.label,
    permissions: permissionsFor(row.role),
    revoked: row.revoked,
    revokedReason: row.revoked_reason,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at
  };
}

async function ownedEvent(req, res) {
  const event = await findEvent(req.params.eventId);
  if (!event) {
    res.status(404).json({ error: 'Event not found' });
    return null;
  }
  if (String(event.publisher_id) !== String(req.publisher.id)) {
    res.status(403).json({ error: 'Event belongs to another publisher' });
    return null;
  }
  return event;
}

// Authorizes a cameraman/co-host/photographer/moderator on this event. The
// access token comes back exactly once, here -- only its hash is stored.
router.post('/', asyncHandler(async (req, res) => {
  const event = await ownedEvent(req, res);
  if (!event) return;

  const { role, label } = req.body || {};
  if (!ROLES.includes(role)) {
    return res.status(400).json({ error: `role must be one of: ${ROLES.join(', ')}` });
  }
  const labelCheck = cleanString(label, { fieldName: 'label', max: SHORT_MAX });
  if (labelCheck.error) {
    return res.status(400).json({ error: labelCheck.error });
  }

  const accessToken = newAccessToken();
  const { rows } = await db.query(
    `INSERT INTO event_access (event_id, role, label, access_token_hash)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [event.event_id, role, labelCheck.value, hashApiKey(accessToken)]
  );

  return res.status(201).json({
    ...publicGrant(rows[0]),
    eventId: event.event_id,
    // Shown once. The host passes this to the operator out of band; it is
    // unrecoverable afterward and a lost one is re-issued by granting again.
    accessToken
  });
}));

router.get('/', asyncHandler(async (req, res) => {
  const event = await ownedEvent(req, res);
  if (!event) return;

  const { rows } = await db.query(
    'SELECT * FROM event_access WHERE event_id = $1 ORDER BY created_at',
    [event.event_id]
  );
  return res.json({ access: rows.map(publicGrant), count: rows.length });
}));

// Revocation is immediate: requireEventPermission re-reads the grant row on
// every request, so an operator's already-issued JWT stops working at once
// rather than when it expires.
router.post('/:grantId/revoke', asyncHandler(async (req, res) => {
  const event = await ownedEvent(req, res);
  if (!event) return;

  const reasonCheck = cleanString(req.body?.reason, {
    fieldName: 'reason', max: SHORT_MAX, required: false
  });
  if (reasonCheck.error) {
    return res.status(400).json({ error: reasonCheck.error });
  }

  const { rows } = await db.query(
    `UPDATE event_access SET revoked = TRUE, revoked_reason = $3
      WHERE id = $1 AND event_id = $2 RETURNING *`,
    [req.params.grantId, event.event_id, reasonCheck.value || 'Revoked by host']
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Access grant not found' });
  }

  return res.json(publicGrant(rows[0]));
}));

module.exports = router;
