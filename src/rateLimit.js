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

// GET/POST /rsvp/:token — public, keyed on the token itself so one guest
// retrying their own RSVP never throttles another guest behind the same NAT,
// while still bounding token-guessing attempts per token.
const rsvpLimiter = jsonLimiter({
  windowMs: 60 * 1000,
  limit: 20,
  message: 'Too many RSVP requests, try again in a minute.',
  keyGenerator: (req) => req.params.token
});

// Identifies whoever requireEventPermission authorized -- the owning host or
// a delegate -- so limiters on shared routes key on the actor rather than
// assuming a publisher is present.
const actorKey = (req) =>
  req.actor?.type === 'delegate' ? `grant:${req.actor.grantId}` : `pub:${req.publisher?.id}`;

// POST /events/:id/guests — bulk invite entry by the host or a co-host.
// Keyed on the actor so building a guest list doesn't compete with other
// hosts' rate budget.
const guestManageLimiter = jsonLimiter({
  windowMs: 60 * 1000,
  limit: 120,
  message: 'Too many guest-list changes, try again in a minute.',
  keyGenerator: actorKey
});

// POST /events/:id/chat/join — public, one guest joins chat once per visit;
// generous but bounded like joinLeaveLimiter.
const chatJoinLimiter = jsonLimiter({
  windowMs: 60 * 1000,
  limit: 60,
  message: 'Too many requests from this address, try again in a minute.'
});

// POST /events/:id/chat/messages — the actual spam-risk surface. Tighter
// than joining, generous enough for real conversation.
const chatPostLimiter = jsonLimiter({
  windowMs: 60 * 1000,
  limit: 30,
  message: 'Too many chat messages from this address, slow down.'
});

// POST/GET /events/:id/access — host-only grant management, keyed on the
// publisher like the other authenticated surfaces.
const accessManageLimiter = jsonLimiter({
  windowMs: 60 * 1000,
  limit: 60,
  message: 'Too many access-grant changes, try again in a minute.',
  keyGenerator: (req) => String(req.publisher.id)
});

// /events/:id/sources — camera management during a live production. Roomy:
// an operator legitimately polls the feed list while switching.
const sourceManageLimiter = jsonLimiter({
  windowMs: 60 * 1000,
  limit: 240,
  message: 'Too many camera-feed requests, try again in a minute.',
  keyGenerator: actorKey
});

module.exports = {
  authTokenLimiter,
  accessManageLimiter,
  sourceManageLimiter,
  joinLeaveLimiter,
  searchLimiter,
  eventCreateLimiter,
  rsvpLimiter,
  guestManageLimiter,
  chatJoinLimiter,
  chatPostLimiter
};
