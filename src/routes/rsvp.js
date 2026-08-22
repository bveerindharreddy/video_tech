const express = require('express');
const db = require('../db');
const asyncHandler = require('../asyncHandler');
const { cleanString, LONG_MAX } = require('../validate');
const { rsvpLimiter } = require('../rateLimit');

// Mounted at /api/v1/rsvp. No auth beyond the invite token itself -- this is
// the guest's entire RSVP credential, delivered to them out of band.
const router = express.Router();

router.use(rsvpLimiter);

const VALID_STATUSES = ['yes', 'no', 'maybe'];

async function findGuestByToken(token) {
  const { rows } = await db.query(
    `SELECT g.*, e.title, e.host_name, e.description, e.scheduled_for, e.state, e.terminated
       FROM event_guests g JOIN events e ON e.event_id = g.event_id
      WHERE g.invite_token = $1`,
    [token]
  );
  return rows[0] || null;
}

function publicInvite(row) {
  return {
    guestName: row.name,
    partySize: row.party_size,
    rsvpStatus: row.rsvp_status,
    rsvpNote: row.rsvp_note,
    respondedAt: row.responded_at,
    event: {
      title: row.title,
      hostName: row.host_name,
      description: row.description,
      scheduledFor: row.scheduled_for,
      state: row.terminated ? 'ended' : row.state
    }
  };
}

// The link a guest taps from WhatsApp/email/SMS to see what they're being
// invited to before answering.
router.get('/:token', asyncHandler(async (req, res) => {
  const guest = await findGuestByToken(req.params.token);
  if (!guest) {
    return res.status(404).json({ error: 'Invitation not found' });
  }
  return res.json(publicInvite(guest));
}));

// The actual RSVP. A guest can change their answer any time before the
// event; each response overwrites the last rather than appending.
router.post('/:token', asyncHandler(async (req, res) => {
  const guest = await findGuestByToken(req.params.token);
  if (!guest) {
    return res.status(404).json({ error: 'Invitation not found' });
  }

  const { status, note } = req.body || {};
  if (!VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` });
  }
  const noteCheck = cleanString(note, { fieldName: 'note', max: LONG_MAX, required: false });
  if (noteCheck.error) {
    return res.status(400).json({ error: noteCheck.error });
  }

  await db.query(
    `UPDATE event_guests
        SET rsvp_status = $2, rsvp_note = $3, responded_at = NOW()
      WHERE invite_token = $1`,
    [req.params.token, status, noteCheck.value || null]
  );

  return res.json(publicInvite(await findGuestByToken(req.params.token)));
}));

module.exports = router;
