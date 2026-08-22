const rateLimit = require('express-rate-limit');
const config = require('./config');

// The smoke suite fires dozens of requests in a tight loop against a single
// IP/publisher on purpose (ID-collision bursts, join/leave concurrency,
// repeated token exchanges) to exercise business logic, not abuse handling.
// Enforcing real limits there would make the suite flaky rather than prove
// anything, so the whole rate-limiting layer is inert under NODE_ENV=test.
const skipInTest = () => config.nodeEnv === 'test';

function jsonLimiter({ windowMs, limit, message, keyGenerator }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skip: skipInTest,
    // server.js sets `trust proxy: true` deliberately (the API sits behind a
    // reverse proxy/CDN in production) — acknowledge that instead of letting
    // express-rate-limit refuse to construct the limiter over it.
    validate: { trustProxy: false },
    ...(keyGenerator ? { keyGenerator } : {}),
    handler: (req, res) => {
      res.status(429).json({ error: message });
    }
  });
}

// POST /api/v1/auth/token — credential-guessing surface. Tight per-IP limit.
const authTokenLimiter = jsonLimiter({
  windowMs: 60 * 1000,
  limit: 10,
  message: 'Too many token requests from this address, try again in a minute.'
});

// POST /:eventId/join and /:eventId/leave — guest-facing, no auth. Real
// guests join/leave once or twice; generous but bounded catches scripted abuse.
const joinLeaveLimiter = jsonLimiter({
  windowMs: 60 * 1000,
  limit: 60,
  message: 'Too many requests from this address, try again in a minute.'
});

// GET /api/v1/events (search + browse) — moderate per-IP limit.
const searchLimiter = jsonLimiter({
  windowMs: 60 * 1000,
  limit: 30,
  message: 'Too many search requests from this address, try again in a minute.'
});

// POST /api/v1/events — publishers are already authenticated by the time this
// runs (mount it after `requirePublisher`), so key on the JWT subject rather
// than IP: publishers sharing a network/NAT shouldn't throttle each other,
// and one publisher can't dodge the limit by rotating source IPs.
const eventCreateLimiter = jsonLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  message: 'Too many events created, try again later.',
  keyGenerator: (req) => String(req.publisher.id)
});

module.exports = { authTokenLimiter, joinLeaveLimiter, searchLimiter, eventCreateLimiter };
