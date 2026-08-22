const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('./config');
const db = require('./db');
const { hashApiKey } = require('./eventIds');

// Constant-time string compare so admin-token checks don't leak length/prefix
// info through response timing.
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signPublisherToken(publisher) {
  return jwt.sign(
    { sub: String(publisher.id), name: publisher.name, role: 'publisher' },
    config.jwtSecret,
    { expiresIn: config.jwtTtl }
  );
}

function bearerToken(req) {
  const header = req.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

// Exchanges a long-lived publisher API key for a short-lived JWT.
async function authenticateApiKey(apiKey) {
  if (!apiKey) return null;
  const { rows } = await db.query(
    'SELECT id, name, banned, banned_reason FROM publishers WHERE api_key_hash = $1',
    [hashApiKey(apiKey)]
  );
  return rows[0] || null;
}

async function requirePublisher(req, res, next) {
  const token = bearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Missing bearer token' });
  }

  let claims;
  try {
    claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch (error) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }

  if (claims.role !== 'publisher') {
    return res.status(403).json({ error: 'Publisher token required' });
  }

  // Re-read the row on every request so a ban takes effect immediately rather
  // than when the current JWT happens to expire.
  const { rows } = await db.query(
    'SELECT id, name, banned, banned_reason FROM publishers WHERE id = $1',
    [claims.sub]
  );
  const publisher = rows[0];

  if (!publisher) {
    return res.status(401).json({ error: 'Publisher no longer exists' });
  }
  if (publisher.banned) {
    return res.status(403).json({ error: 'Publisher is banned', reason: publisher.banned_reason });
  }

  req.publisher = publisher;
  return next();
}

// Like requirePublisher, but a missing/invalid/banned token is not an error
// -- it just leaves req.publisher unset. Chat join needs this: a guest has
// no token at all, while the host's own client does, and the route tells
// them apart without forcing every guest through an auth flow.
async function optionalPublisher(req, res, next) {
  const token = bearerToken(req);
  if (!token) return next();

  try {
    const claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    if (claims.role !== 'publisher') return next();

    const { rows } = await db.query(
      'SELECT id, name, banned, banned_reason FROM publishers WHERE id = $1',
      [claims.sub]
    );
    if (rows[0] && !rows[0].banned) {
      req.publisher = rows[0];
    }
  } catch (error) {
    // Bad/expired token on a route that doesn't require one -- proceed anonymously.
  }
  return next();
}

function requireAdmin(req, res, next) {
  const token = bearerToken(req) || req.get('x-admin-token');
  if (!token || !safeEqual(token, config.adminToken)) {
    return res.status(401).json({ error: 'Admin token required' });
  }
  req.adminActor = req.get('x-admin-actor') || 'admin';
  return next();
}

module.exports = {
  signPublisherToken,
  authenticateApiKey,
  requirePublisher,
  optionalPublisher,
  requireAdmin
};
