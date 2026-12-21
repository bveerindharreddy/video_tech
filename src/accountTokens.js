const { randomBytes } = require('node:crypto');
const db = require('./db');
const config = require('./config');
const { hashApiKey } = require('./eventIds');

// One-time links for password reset and email confirmation. Only the hash is
// stored, and a token is spent the moment it is used.
async function issue(publisherId, purpose, hours) {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO account_tokens (publisher_id, purpose, token_hash, expires_at)
     VALUES ($1, $2, $3, NOW() + make_interval(hours => $4))`,
    [publisherId, purpose, hashApiKey(token), hours]
  );
  return token;
}

async function consume(token, purpose) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const { rows } = await db.query(
    `UPDATE account_tokens SET used_at = NOW()
     WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > NOW()
     RETURNING publisher_id`,
    [hashApiKey(token), purpose]
  );
  if (!rows[0]) return null;
  // Spending one link spends every other outstanding link of the same kind.
  await db.query('UPDATE account_tokens SET used_at = NOW() WHERE publisher_id = $1 AND purpose = $2 AND used_at IS NULL', [rows[0].publisher_id, purpose]);
  return rows[0].publisher_id;
}

// Links in email must point at the configured public site. Building them from
// the request's Host header would let anyone who triggers a reset email point
// the victim's link at their own server, so that is allowed only in
// development.
function link(req, fragment) {
  const base = config.publicWebUrl || (config.nodeEnv === 'production' ? '' : `${req.protocol}://${req.get('host')}`);
  return base ? `${base.replace(/\/$/, '')}/#${fragment}` : '';
}

module.exports = { issue, consume, link };
