const express = require('express');
const db = require('../db');
const redis = require('../redis');
const config = require('../config');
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
router.use(requireAdmin);

// Average delivered bitrate used for egress estimates, in megabits per second.
const ASSUMED_BITRATE_MBPS = Number(process.env.ASSUMED_BITRATE_MBPS || 3);

async function logAction(actor, action, target, reason) {
  await db.query(
    'INSERT INTO admin_actions (actor, action, target, reason) VALUES ($1, $2, $3, $4)',
    [actor, action, target, reason || null]
  );
}

// Force-disconnects an active publisher through the media server's own API.
// Best effort: the DB state change is authoritative, the kick is a courtesy.
async function kickPublisher(srsClientId) {
  if (!srsClientId) return { kicked: false, reason: 'no active ingest client' };
  try {
    const response = await fetch(`${config.srsApiUrl}/api/v1/clients/${srsClientId}`, {
      method: 'DELETE'
    });
    return { kicked: response.ok, status: response.status };
  } catch (error) {
    return { kicked: false, reason: error.message };
  }
}

router.get('/overview', asyncHandler(async (req, res) => {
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

  const liveIds = await redis.liveEventIds();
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
  const limit = Math.min(Number(req.query.limit) || 50, 200);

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

  const { rows: sessions } = await db.query(
    `SELECT srs_client_id FROM stream_sessions
      WHERE event_id = $1 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`,
    [eventId]
  );

  const kick = await kickPublisher(sessions[0]?.srs_client_id);
  await db.query(
    'UPDATE stream_sessions SET ended_at = NOW() WHERE event_id = $1 AND ended_at IS NULL',
    [eventId]
  );
  await redis.markOffline(eventId);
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
    `SELECT p.id, p.name, p.banned, p.banned_reason, p.created_at,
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
    'UPDATE publishers SET banned = TRUE, banned_reason = $2 WHERE id = $1 RETURNING id, name, banned',
    [req.params.id, reason]
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Publisher not found' });
  }

  // A ban only bites on the next publish attempt unless in-flight streams are
  // closed too, so terminate whatever that publisher currently has live.
  const { rows: live } = await db.query(
    `SELECT e.event_id, s.srs_client_id
       FROM events e LEFT JOIN stream_sessions s
         ON s.event_id = e.event_id AND s.ended_at IS NULL
      WHERE e.publisher_id = $1 AND e.state = 'live'`,
    [req.params.id]
  );

  for (const row of live) {
    await kickPublisher(row.srs_client_id);
    await db.query(
      `UPDATE events SET state = 'ended', ended_at = COALESCE(ended_at, NOW())
        WHERE event_id = $1`,
      [row.event_id]
    );
    await db.query(
      'UPDATE stream_sessions SET ended_at = NOW() WHERE event_id = $1 AND ended_at IS NULL',
      [row.event_id]
    );
    await redis.markOffline(row.event_id);
  }

  await logAction(req.adminActor, 'ban_publisher', String(req.params.id), reason);
  return res.json({ publisher: rows[0], reason, endedEvents: live.map((row) => row.event_id) });
}));

router.post('/publishers/:id/unban', asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    'UPDATE publishers SET banned = FALSE, banned_reason = NULL WHERE id = $1 RETURNING id, name, banned',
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
