const express = require('express');
const accountTokens = require('../accountTokens');
const db = require('../db');
const redis = require('../redis');
const config = require('../config');
const stopEvent = require('../stopEvent');
const asyncHandler = require('../asyncHandler');
const { requireAdmin } = require('../auth');
const { normalizeEventId } = require('../eventIds');
const { cleanString, LONG_MAX } = require('../validate');

// Validates an optional free-text reason field, falling back to
// `fallback` when omitted or blank. Returns { error } on bad input
// (wrong type or over the length cap) so the route can 400 cleanly.
function readReason(body, fallback) {
  const check = cleanString((body || {}).reason, {
    fieldName: 'reason',
    max: LONG_MAX,
    required: false
  });
  if (check.error) {
    return { error: check.error };
  }
  return { value: check.value || fallback };
}

const router = express.Router();
const { verifyPassword, hashPassword } = require('../passwords');
const { authTokenLimiter } = require('../rateLimit');
const { randomBytes } = require('node:crypto');
const { hashApiKey } = require('../eventIds');
router.post('/login', authTokenLimiter, asyncHandler(async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || email.length > 254 || typeof password !== 'string' || password.length > 128) return res.status(400).json({ error: 'Email and password required' });
  const { rows } = await db.query('SELECT * FROM administrators WHERE email=$1', [email.trim().toLowerCase()]);
  const valid = await verifyPassword(password, rows[0]?.password_hash);
  if (!valid || !rows[0] || rows[0].disabled) return res.status(401).json({ error: 'Email or password is incorrect' });
  const token = require('jsonwebtoken').sign({ sub: String(rows[0].id), role: 'super_admin' }, config.jwtSecret, { expiresIn: '2h' });
  await logAction(rows[0].email, 'admin_login', String(rows[0].id));
  res.json({ token, name: rows[0].name });
}));
router.use(requireAdmin);
router.get('/me', (req, res) => res.json({ name: req.administrator?.name || 'Service administrator' }));
router.post('/publishers', asyncHandler(async (req, res) => {
  const { name, email, password } = req.body || {};
  const checked = cleanString(name, { fieldName: 'name', max: 200 });
  if (checked.error || typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || typeof password !== 'string' || password.length < 12 || password.length > 128) return res.status(400).json({ error: 'Enter a name, valid email and password of 12–128 characters' });
  try {
    const { rows } = await db.query('INSERT INTO publishers(name,email,password_hash,api_key_hash) VALUES($1,$2,$3,$4) RETURNING id,name,email', [checked.value, email.trim().toLowerCase(), await hashPassword(password), hashApiKey(randomBytes(32).toString('hex'))]);
    await logAction(req.adminActor, 'create_account', String(rows[0].id));
    res.status(201).json({ publisher: rows[0] });
  } catch (error) { if (error.code === '23505') return res.status(409).json({ error: 'Email already exists' }); throw error; }
}));
router.param('id', (req, res, next, id) => /^\d+$/.test(id) ? next() : res.status(400).json({ error: 'Invalid account ID' }));
// For hosts who lost their password when the server has no email set up:
// the administrator passes this one-time link to the host directly.
router.post('/publishers/:id/reset-link', asyncHandler(async (req, res) => {
  const { rows } = await db.query('SELECT id FROM publishers WHERE id=$1 AND deleted_at IS NULL AND email IS NOT NULL', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Account not found' });
  const link = accountTokens.link(req, `reset=${await accountTokens.issue(rows[0].id, 'reset', 24)}`);
  if (!link) return res.status(409).json({ error: 'Set PUBLIC_WEB_URL so reset links point at your site' });
  await logAction(req.adminActor, 'issue_reset_link', req.params.id, 'One-time password reset link, valid 24 hours');
  res.json({ link, expiresInHours: 24 });
}));
router.delete('/publishers/:id', asyncHandler(async (req, res) => {
  const { rows } = await db.query("UPDATE publishers SET banned=TRUE, banned_reason='Account deleted', deleted_at=NOW(), password_hash=NULL WHERE id=$1 AND deleted_at IS NULL RETURNING id", [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Account not found' });
  const events = await disablePublisherEvents(req.params.id);
  await logAction(req.adminActor, 'delete_account', req.params.id, 'Credentials removed; event and audit history retained');
  res.json({ deleted: true, endedEvents: events });
}));
router.get('/devices', asyncHandler(async (req, res) => {
  const { rows } = await db.query(`SELECT d.id,d.event_id,d.source_id,d.label,d.device_name,d.last_seen_at,d.revoked,e.title,e.state,p.name AS owner,
    (d.last_seen_at > NOW() - INTERVAL '35 seconds' AND NOT d.revoked AND NOT p.banned AND e.state <> 'ended') AS connected
    FROM event_devices d JOIN events e ON e.event_id=d.event_id JOIN publishers p ON p.id=e.publisher_id
    ORDER BY d.last_seen_at DESC NULLS LAST LIMIT 200`);
  res.json({ devices: await Promise.all(rows.map(async row => ({ ...row, live: (await redis.liveSourceIds(row.event_id)).map(String).includes(String(row.source_id)) }))) });
}));
async function disablePublisherEvents(id) {
  const { rows } = await db.query("UPDATE events SET state='ended', terminated=TRUE, terminated_reason='Account disabled by administrator', ended_at=COALESCE(ended_at,NOW()) WHERE publisher_id=$1 AND state <> 'ended' RETURNING event_id", [id]);
  await db.query('UPDATE event_access SET revoked=TRUE WHERE event_id IN (SELECT event_id FROM events WHERE publisher_id=$1)', [id]);
  await db.query('UPDATE event_devices SET revoked=TRUE, session_id=NULL WHERE event_id IN (SELECT event_id FROM events WHERE publisher_id=$1)', [id]);
  for (const row of rows) await stopEvent(row.event_id);
  return rows.map(row => row.event_id);
}

// Average delivered bitrate used for egress estimates, in megabits per second.
const ASSUMED_BITRATE_MBPS = Number(process.env.ASSUMED_BITRATE_MBPS || 3);

async function logAction(actor, action, target, reason) {
  await db.query(
    'INSERT INTO admin_actions (actor, action, target, reason) VALUES ($1, $2, $3, $4)',
    [actor, action, target, reason || null]
  );
}

router.get('/overview', asyncHandler(async (req, res) => {
  const liveIds = await redis.liveEventIds();
  const { rows: counts } = await db.query(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE state = 'live')::int AS live,
       COUNT(*) FILTER (WHERE state = 'scheduled')::int AS scheduled,
       COUNT(*) FILTER (WHERE state = 'starting')::int AS starting,
       COUNT(*) FILTER (WHERE state = 'ended')::int AS ended,
       COUNT(*) FILTER (WHERE terminated)::int AS terminated
     FROM events`
  );

  const viewerCounts = await Promise.all(liveIds.map((id) => redis.viewerCount(id)));
  const concurrentViewers = viewerCounts.reduce((sum, value) => sum + value, 0);

  const { rows: publishers } = await db.query(
    `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE banned)::int AS banned FROM publishers`
  );

  return res.json({
    events: counts[0],
    publishers: publishers[0],
    concurrentViewers,
    liveEventIds: liveIds,
    generatedAt: new Date().toISOString()
  });
}));

router.get('/events', asyncHandler(async (req, res) => {
  const state = req.query.state;
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return res.status(400).json({ error: 'Limit must be between 1 and 200' });

  const { rows } = state
    ? await db.query(
        `SELECT e.*, p.name AS publisher_name, p.banned AS publisher_banned,
                (SELECT COUNT(*) FROM event_sources s
                  WHERE s.event_id = e.event_id AND s.removed = FALSE) AS source_count
           FROM events e JOIN publishers p ON p.id = e.publisher_id
          WHERE e.state = $1 ORDER BY e.created_at DESC LIMIT $2`,
        [state, limit]
      )
    : await db.query(
        `SELECT e.*, p.name AS publisher_name, p.banned AS publisher_banned,
                (SELECT COUNT(*) FROM event_sources s
                  WHERE s.event_id = e.event_id AND s.removed = FALSE) AS source_count
           FROM events e JOIN publishers p ON p.id = e.publisher_id
          ORDER BY e.state = 'live' DESC, e.created_at DESC LIMIT $1`,
        [limit]
      );

  const events = await Promise.all(
    rows.map(async (row) => ({
      eventId: row.event_id,
      title: row.title,
      hostName: row.host_name,
      publisher: { id: row.publisher_id, name: row.publisher_name, banned: row.publisher_banned },
      state: row.state,
      terminated: row.terminated,
      scheduledFor: row.scheduled_for,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      // Camera/source status, so operators can see at a glance that an event
      // is live on three of four feeds rather than just "live".
      sources: Number(row.source_count),
      liveSources: (await redis.liveSourceIds(row.event_id)).length,
      viewers: row.state === 'live' ? await redis.viewerCount(row.event_id) : 0,
      peakViewers: await redis.peakViewers(row.event_id)
    }))
  );

  return res.json({ events, count: events.length });
}));

router.post('/events/:eventId/terminate', asyncHandler(async (req, res) => {
  const eventId = normalizeEventId(req.params.eventId);
  const reasonCheck = readReason(req.body, 'Terminated by operator');
  if (reasonCheck.error) {
    return res.status(400).json({ error: reasonCheck.error });
  }
  const reason = reasonCheck.value;

  const { rows } = await db.query(
    `UPDATE events
        SET terminated = TRUE, terminated_reason = $2, state = 'ended',
            ended_at = COALESCE(ended_at, NOW())
      WHERE event_id = $1 RETURNING *`,
    [eventId, reason]
  );

  if (!rows[0]) {
    return res.status(404).json({ error: 'Event not found' });
  }

  const kick = await stopEvent(eventId);
  await logAction(req.adminActor, 'terminate_event', eventId, reason);

  return res.json({ eventId, terminated: true, reason, ingestDisconnect: kick });
}));

router.get('/events/:eventId/report', asyncHandler(async (req, res) => {
  const eventId = normalizeEventId(req.params.eventId);

  const { rows: eventRows } = await db.query('SELECT * FROM events WHERE event_id = $1', [eventId]);
  const event = eventRows[0];
  if (!event) {
    return res.status(404).json({ error: 'Event not found' });
  }

  const { rows: sessions } = await db.query(
    `SELECT s.id, s.protocol, s.client_ip, s.started_at, s.ended_at, s.peak_viewers, s.total_joins,
            src.label AS source_label,
            EXTRACT(EPOCH FROM (COALESCE(s.ended_at, NOW()) - s.started_at))::int AS duration_seconds
       FROM stream_sessions s
       LEFT JOIN event_sources src ON src.id = s.source_id
      WHERE s.event_id = $1 ORDER BY s.started_at`,
    [eventId]
  );

  // Per-camera status for the operator's "is every feed up?" view.
  const { rows: sourceRows } = await db.query(
    `SELECT s.id, s.label, s.ingest_name, s.is_primary, s.last_live_at,
            COUNT(ss.id)::int AS sessions
       FROM event_sources s
       LEFT JOIN stream_sessions ss ON ss.source_id = s.id
      WHERE s.event_id = $1 AND s.removed = FALSE
      GROUP BY s.id ORDER BY s.is_primary DESC, s.created_at`,
    [eventId]
  );
  const liveSourceIds = new Set(await redis.liveSourceIds(eventId));

  const { rows: totals } = await db.query(
    `SELECT
       COUNT(*) FILTER (WHERE action = 'join')::int AS joins,
       COUNT(*) FILTER (WHERE action = 'leave')::int AS leaves,
       COUNT(DISTINCT viewer_id)::int AS unique_viewers
     FROM viewer_events WHERE event_id = $1`,
    [eventId]
  );

  // Mean watch time per matched join/leave pair; viewers still watching are
  // measured up to now.
  const { rows: watch } = await db.query(
    `WITH paired AS (
       SELECT viewer_id,
              MIN(occurred_at) FILTER (WHERE action = 'join') AS joined_at,
              MAX(occurred_at) FILTER (WHERE action = 'leave') AS left_at
         FROM viewer_events WHERE event_id = $1 GROUP BY viewer_id
     )
     SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (COALESCE(left_at, NOW()) - joined_at))), 0)::int
              AS total_watch_seconds,
            COUNT(*) FILTER (WHERE left_at IS NULL)::int AS still_watching
       FROM paired WHERE joined_at IS NOT NULL`,
    [eventId]
  );

  const { rows: timeline } = await db.query(
    `SELECT date_trunc('minute', occurred_at) AS minute,
            COUNT(*) FILTER (WHERE action = 'join')::int AS joins,
            COUNT(*) FILTER (WHERE action = 'leave')::int AS leaves
       FROM viewer_events WHERE event_id = $1
       GROUP BY 1 ORDER BY 1`,
    [eventId]
  );

  const watchSeconds = watch[0].total_watch_seconds;
  const peakViewers = Math.max(
    ...sessions.map((session) => session.peak_viewers),
    await redis.peakViewers(eventId),
    0
  );

  return res.json({
    event: {
      eventId: event.event_id,
      title: event.title,
      hostName: event.host_name,
      state: event.state,
      terminated: event.terminated,
      terminatedReason: event.terminated_reason,
      startedAt: event.started_at,
      endedAt: event.ended_at
    },
    sessions,
    sources: sourceRows.map((row) => ({
      id: row.id,
      label: row.label,
      ingestName: row.ingest_name,
      isPrimary: row.is_primary,
      live: liveSourceIds.has(Number(row.id)),
      sessions: row.sessions,
      lastLiveAt: row.last_live_at
    })),
    audience: {
      joins: totals[0].joins,
      leaves: totals[0].leaves,
      uniqueViewers: totals[0].unique_viewers,
      stillWatching: watch[0].still_watching,
      peakViewers,
      totalWatchSeconds: watchSeconds,
      averageWatchSeconds: totals[0].unique_viewers
        ? Math.round(watchSeconds / totals[0].unique_viewers)
        : 0,
      dropOffRate: totals[0].joins ? Number((totals[0].leaves / totals[0].joins).toFixed(3)) : 0
    },
    bandwidth: {
      assumedBitrateMbps: ASSUMED_BITRATE_MBPS,
      estimatedEgressGb: Number(((watchSeconds * ASSUMED_BITRATE_MBPS) / 8 / 1024).toFixed(3))
    },
    timeline
  });
}));

router.get('/publishers', asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `SELECT p.id, p.name, p.email, p.deleted_at, p.banned, p.banned_reason, p.created_at,
            COUNT(e.id)::int AS event_count
       FROM publishers p LEFT JOIN events e ON e.publisher_id = p.id
      GROUP BY p.id ORDER BY p.created_at`
  );
  return res.json({ publishers: rows });
}));

router.post('/publishers/:id/ban', asyncHandler(async (req, res) => {
  const reasonCheck = readReason(req.body, 'Banned by operator');
  if (reasonCheck.error) {
    return res.status(400).json({ error: reasonCheck.error });
  }
  const reason = reasonCheck.value;
  const { rows } = await db.query(
    'UPDATE publishers SET banned = TRUE, banned_reason = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id, name, banned',
    [req.params.id, reason]
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Publisher not found' });
  }

  const endedEvents = await disablePublisherEvents(req.params.id);

  await logAction(req.adminActor, 'ban_publisher', String(req.params.id), reason);
  return res.json({ publisher: rows[0], reason, endedEvents });
}));

router.post('/publishers/:id/unban', asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    'UPDATE publishers SET banned = FALSE, banned_reason = NULL WHERE id = $1 AND deleted_at IS NULL RETURNING id, name, banned',
    [req.params.id]
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Publisher not found' });
  }
  await logAction(req.adminActor, 'unban_publisher', String(req.params.id), null);
  return res.json({ publisher: rows[0] });
}));

router.get('/actions', asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    'SELECT * FROM admin_actions ORDER BY created_at DESC LIMIT 100'
  );
  return res.json({ actions: rows });
}));

module.exports = router;
