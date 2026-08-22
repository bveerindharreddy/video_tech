const crypto = require('crypto');

// Crockford base32: no I, L, O or U, so IDs survive being read aloud and
// retyped into the app's event search box.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function base32(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

// EV-<time>-<hash>: the time block keeps IDs roughly sortable and partitions
// the keyspace by ~9 hour buckets, the hash block adds 40 bits of entropy
// inside each bucket. Collisions are still possible in theory, so callers
// insert against a UNIQUE constraint and retry.
function newEventId() {
  const eventUuid = crypto.randomUUID();
  const timestamp = Date.now();

  const timeBuffer = Buffer.alloc(6);
  timeBuffer.writeUIntBE(timestamp, 0, 6);

  const digest = crypto
    .createHash('sha256')
    .update(`${eventUuid}:${timestamp}:${crypto.randomBytes(16).toString('hex')}`)
    .digest();

  const timeBlock = base32(timeBuffer).slice(-6);
  const hashBlock = base32(digest).slice(0, 8);

  return { eventId: `EV-${timeBlock}-${hashBlock}`, eventUuid };
}

function newStreamKey() {
  return `sk_${crypto.randomBytes(24).toString('hex')}`;
}

function hashApiKey(apiKey) {
  return crypto.createHash('sha256').update(apiKey).digest('hex');
}

// Guests are counted without accounts, so viewers get an opaque handle we can
// pair join/leave telemetry against.
function newViewerId() {
  return `vw_${crypto.randomBytes(12).toString('hex')}`;
}

// 128 bits, unguessable by design -- this token is the guest's entire RSVP
// credential, no login involved. Rate limiting on the RSVP routes covers the
// rest.
function newInviteToken() {
  return `gt_${crypto.randomBytes(16).toString('hex')}`;
}

// Handed to a cameraman/co-host out of band; they exchange it for a
// short-lived, event-scoped JWT at POST /auth/event-token. Only the hash is
// stored, so this value is visible exactly once, at grant time.
function newAccessToken() {
  return `ea_${crypto.randomBytes(24).toString('hex')}`;
}

function normalizeEventId(input) {
  return String(input || '').trim().toUpperCase();
}

module.exports = {
  newEventId,
  newStreamKey,
  hashApiKey,
  newViewerId,
  newInviteToken,
  newAccessToken,
  normalizeEventId
};
