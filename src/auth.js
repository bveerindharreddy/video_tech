const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('./config');
const db = require('./db');
const asyncHandler = require('./asyncHandler');
const { hashApiKey, normalizeEventId } = require('./eventIds');
const { roleHas } = require('./permissions');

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

// A password reset ends every host session issued before it.
const sessionEnded = (publisher, claims) => Boolean(publisher.sessions_valid_after)
  && claims.iat < Math.floor(publisher.sessions_valid_after.getTime() / 1000);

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
    'SELECT id, name, banned, banned_reason, sessions_valid_after FROM publishers WHERE id = $1',
    [claims.sub]
  );
  const publisher = rows[0];

  if (!publisher) {
    return res.status(401).json({ error: 'Publisher no longer exists' });
  }
  if (sessionEnded(publisher, claims)) {
    return res.status(401).json({ error: 'Session ended. Sign in again.' });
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
      'SELECT id, name, banned, banned_reason, sessions_valid_after FROM publishers WHERE id = $1',
      [claims.sub]
    );
    if (rows[0] && !rows[0].banned && !sessionEnded(rows[0], claims)) {
      req.publisher = rows[0];
    }
  } catch (error) {
    // Bad/expired token on a route that doesn't require one -- proceed anonymously.
  }
  return next();
}

// Short-lived credential for a delegate (cameraman, co-host, photographer,
// moderator). Scoped to one event and one role -- it cannot create events,
// cannot reach another event, and dies with its TTL even if the grant row is
// never revoked.
function signEventAccessToken(grant) {
  return jwt.sign(
    { sub: String(grant.id), role: 'event_access', eventId: grant.event_id, eventRole: grant.role },
    config.jwtSecret,
    { expiresIn: config.eventAccessTtl }
  );
}

// Exchanges a delegate's long-lived access token for that JWT. Returns null
// for an unknown or revoked grant.
async function authenticateAccessToken(accessToken) {
  if (!accessToken) return null;
  const { rows } = await db.query(
    `SELECT a.*, e.terminated
       FROM event_access a JOIN events e ON e.event_id = a.event_id
      WHERE a.access_token_hash = $1`,
    [hashApiKey(accessToken)]
  );
  const grant = rows[0];
  if (!grant || grant.revoked || grant.terminated) return null;

  await db.query('UPDATE event_access SET last_used_at = NOW() WHERE id = $1', [grant.id]);
  return grant;
}

// Authorizes an action on req.params.eventId as either the owning host or a
// delegate whose role carries `permission`, and hands the route a uniform
// req.actor so it never has to care which it was.
//
// The host is re-read (and re-checked for bans) on every request, and a
// delegate's grant row is re-read too, so revoking access takes effect
// immediately rather than whenever the JWT happens to expire.
function requireEventPermission(permission) {
  return asyncHandler(async (req, res, next) => {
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

    const eventId = normalizeEventId(req.params.eventId);
    const { rows: eventRows } = await db.query('SELECT * FROM events WHERE event_id = $1', [eventId]);
    const event = eventRows[0];
    if (!event) {
      return res.status(404).json({ error: 'Event not found' });
    }

    if (claims.role === 'publisher') {
      const { rows } = await db.query(
        'SELECT id, name, banned, banned_reason, sessions_valid_after FROM publishers WHERE id = $1',
        [claims.sub]
      );
      const publisher = rows[0];
      if (!publisher) {
        return res.status(401).json({ error: 'Publisher no longer exists' });
      }
      if (sessionEnded(publisher, claims)) {
        return res.status(401).json({ error: 'Session ended. Sign in again.' });
      }
      if (publisher.banned) {
        return res.status(403).json({ error: 'Publisher is banned', reason: publisher.banned_reason });
      }
      if (String(event.publisher_id) !== String(publisher.id)) {
        return res.status(403).json({ error: 'Event belongs to another publisher' });
      }

      req.publisher = publisher;
      req.event = event;
      // The host holds every permission implicitly.
      req.actor = { type: 'host', role: 'host', name: publisher.name, publisherId: publisher.id };
      return next();
    }

    if (claims.role === 'event_access') {
      if (normalizeEventId(claims.eventId) !== eventId) {
        return res.status(403).json({ error: 'Token is scoped to a different event' });
      }

      const { rows } = await db.query('SELECT * FROM event_access WHERE id = $1', [claims.sub]);
      const grant = rows[0];
      if (!grant || grant.revoked) {
        return res.status(403).json({ error: 'Access has been revoked' });
      }
      if (!roleHas(grant.role, permission)) {
        return res.status(403).json({
          error: `Your ${grant.role} role does not permit this action`,
          requiredPermission: permission
        });
      }

      req.event = event;
      req.actor = {
        type: 'delegate',
        role: grant.role,
        name: grant.label,
        grantId: grant.id
      };
      return next();
    }

    return res.status(403).json({ error: 'Token is not valid for event access' });
  });
}

async function requireAdmin(req, res, next) {
  const token = bearerToken(req) || req.get('x-admin-token');
  if (token && safeEqual(token, config.adminToken)) {
    req.adminActor = 'service-admin';
    return next();
  }
  let claims;
  try { claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }); }
  catch { return res.status(401).json({ error: 'Administrator sign-in required' }); }
  if (claims.role !== 'super_admin') return res.status(403).json({ error: 'Administrator access required' });
  const { rows } = await db.query('SELECT id,email,name FROM administrators WHERE id=$1 AND disabled=FALSE', [claims.sub]);
  if (!rows[0]) return res.status(401).json({ error: 'Administrator access revoked' });
  req.adminActor = rows[0].email;
  req.administrator = rows[0];
  return next();
}

module.exports = {
  signPublisherToken,
  authenticateApiKey,
  requirePublisher: asyncHandler(requirePublisher),
  optionalPublisher: asyncHandler(optionalPublisher),
  signEventAccessToken,
  authenticateAccessToken,
  requireEventPermission,
  requireAdmin: asyncHandler(requireAdmin)
};
