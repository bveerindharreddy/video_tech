const express = require('express');
const db = require('../db');
const asyncHandler = require('../asyncHandler');
const { requirePublisher } = require('../auth');
const { findEvent } = require('./events');
const { newInviteToken } = require('../eventIds');
const { cleanString, cleanPartySize, SHORT_MAX } = require('../validate');
const { guestManageLimiter } = require('../rateLimit');

// Mounted at /api/v1/events/:eventId/guests with mergeParams so req.params.eventId
// is available here without every route repeating it.
const router = express.Router({ mergeParams: true });

router.use(requirePublisher, guestManageLimiter);

function publicGuest(row) {
  return {
    id: row.id,
    name: row.name,
    contact: row.contact,
    partySize: row.party_size,
    rsvpStatus: row.rsvp_status,
    rsvpNote: row.rsvp_note,
    invitedAt: row.invited_at,
    respondedAt: row.responded_at,
    // The token is the guest's whole credential -- only the owning host ever
    // sees it, so they can build the share link themselves.
    inviteToken: row.invite_token
  };
}

// Confirms the event exists and belongs to the caller before any guest-list
// operation touches it. Shared by every route below.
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

// Adds one invitee to the guest list and mints their RSVP token. Sharing the
// resulting link (WhatsApp/email/SMS) happens client-side for now.
router.post('/', asyncHandler(async (req, res) => {
  const event = await ownedEvent(req, res);
  if (!event) return;

  const { name, contact, partySize } = req.body || {};

  const nameCheck = cleanString(name, { fieldName: 'name', max: SHORT_MAX });
  if (nameCheck.error) {
    return res.status(400).json({ error: nameCheck.error });
  }
  const contactCheck = cleanString(contact, { fieldName: 'contact', max: SHORT_MAX, required: false });
  if (contactCheck.error) {
    return res.status(400).json({ error: contactCheck.error });
  }
  const partySizeCheck = cleanPartySize(partySize, { fieldName: 'partySize' });
  if (partySizeCheck.error) {
    return res.status(400).json({ error: partySizeCheck.error });
  }

  const { rows } = await db.query(
    `INSERT INTO event_guests (event_id, name, contact, invite_token, party_size)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [event.event_id, nameCheck.value, contactCheck.value || null, newInviteToken(), partySizeCheck.value]
  );

  return res.status(201).json(publicGuest(rows[0]));
}));

// The host's roster view, with an RSVP tally for the "Invitation and RSVP
// status" panel on the dashboard.
router.get('/', asyncHandler(async (req, res) => {
  const event = await ownedEvent(req, res);
  if (!event) return;

  const { rows } = await db.query(
    'SELECT * FROM event_guests WHERE event_id = $1 ORDER BY invited_at',
    [event.event_id]
  );

  const { rows: tally } = await db.query(
    `SELECT rsvp_status, COUNT(*)::int AS count, COALESCE(SUM(party_size), 0)::int AS attendees
       FROM event_guests WHERE event_id = $1 GROUP BY rsvp_status`,
    [event.event_id]
  );

  const summary = { pending: 0, yes: 0, no: 0, maybe: 0 };
  const attendeeSummary = { pending: 0, yes: 0, no: 0, maybe: 0 };
  for (const row of tally) {
    summary[row.rsvp_status] = row.count;
    attendeeSummary[row.rsvp_status] = row.attendees;
  }

  return res.json({
    guests: rows.map(publicGuest),
    count: rows.length,
    summary,
    attendeeSummary
  });
}));

router.delete('/:guestId', asyncHandler(async (req, res) => {
  const event = await ownedEvent(req, res);
  if (!event) return;

  const { rows } = await db.query(
    'DELETE FROM event_guests WHERE id = $1 AND event_id = $2 RETURNING id',
    [req.params.guestId, event.event_id]
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Guest not found' });
  }

  return res.json({ removed: true, id: rows[0].id });
}));

module.exports = router;
