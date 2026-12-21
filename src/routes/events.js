const path = require('node:path');
const express = require('express');
const db = require('../db');
const redis = require('../redis');
const asyncHandler = require('../asyncHandler');
const { requirePublisher, requireEventPermission } = require('../auth');
const { PERMISSIONS } = require('../permissions');
const sources = require('../sources');
const { newEventId, newStreamKey, newViewerId, normalizeEventId } = require('../eventIds');
const { playbackUrls, ingestEndpoints } = require('../urls');
const { publishOffer } = require('../webrtc');
const { cleanString, SHORT_MAX, LONG_MAX } = require('../validate');
const recording = require('../recording');
const stopEvent = require('../stopEvent');
const cloudMedia = require('../cloudMedia');
const { joinLeaveLimiter, searchLimiter, eventCreateLimiter } = require('../rateLimit');

// Routes an authorized cameraman/co-host can use as well as the host. The
// middleware resolves either credential to req.event and req.actor, so these
// handlers no longer do their own ownership check.
const manageStream = requireEventPermission(PERMISSIONS.MANAGE_STREAM);

const router = express.Router();

const UNIQUE_VIOLATION = '23505';

function publicEvent(row) {
  return {
    eventId: row.event_id,
    eventUuid: row.event_uuid,
    title: row.title,
    hostName: row.host_name,
    description: row.description,
    scheduledFor: row.scheduled_for,
    state: row.state,
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    mediaProvider: cloudMedia.enabled() ? 'livekit' : 'srs',
    recordingEnabled: row.recording_enabled,
    retentionDays: row.retention_days,
    replayPublic: row.replay_public
  };
}

async function findEvent(eventId) {
  const { rows } = await db.query('SELECT * FROM events WHERE event_id = $1', [
    normalizeEventId(eventId)
  ]);
  return rows[0] || null;
}

function programSource(event, available) {
  const live = available.filter((source) => source.live);
  return live.find((source) => String(source.id) === String(event.program_source_id))
    || live.find((source) => source.isPrimary)
    || live[0]
    || null;
}

// Called when the host creates the invitation, well before the celebration
// starts. The returned Event ID is what guests receive and later paste into
// the event search box.
router.post('/', requirePublisher, eventCreateLimiter, asyncHandler(async (req, res) => {
  const { title, hostName, description, scheduledFor, recordingEnabled, retentionDays } = req.body || {};

  const titleCheck = cleanString(title, { fieldName: 'title', max: SHORT_MAX });
  if (titleCheck.error) {
    return res.status(400).json({ error: titleCheck.error });
  }
  const hostNameCheck = cleanString(hostName, { fieldName: 'hostName', max: SHORT_MAX });
  if (hostNameCheck.error) {
    return res.status(400).json({ error: hostNameCheck.error });
  }
  const descriptionCheck = cleanString(description, {
    fieldName: 'description',
    max: LONG_MAX,
    required: false
  });
  if (descriptionCheck.error) {
    return res.status(400).json({ error: descriptionCheck.error });
  }
  if (scheduledFor !== undefined && scheduledFor !== null) {
    if (typeof scheduledFor !== 'string' || Number.isNaN(Date.parse(scheduledFor))) {
      return res.status(400).json({ error: 'scheduledFor must be an ISO 8601 timestamp string' });
    }
  }

  // Recording settings: boolean enabled flag and retention window in days.
  const recording_ = cloudMedia.enabled() ? false : typeof recordingEnabled === 'boolean' ? recordingEnabled : true;
  if (retentionDays !== undefined && retentionDays !== null) {
    if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
      return res.status(400).json({ error: 'retentionDays must be an integer between 1 and 365' });
    }
  }
  const retention_ = retentionDays ? Math.min(Math.max(retentionDays, 1), 365) : 7;

  const title_ = titleCheck.value;
  const hostName_ = hostNameCheck.value;
  const description_ = descriptionCheck.value || '';

  const streamKey = newStreamKey();

  // Retry on the astronomically unlikely ID collision rather than trusting
  // entropy alone; the UNIQUE constraint is the real guarantee.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { eventId, eventUuid } = newEventId();

    try {
      const { rows } = await db.query(
        `INSERT INTO events
           (event_id, event_uuid, publisher_id, title, host_name, description, scheduled_for, stream_key, recording_enabled, retention_days)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [
          eventId,
          eventUuid,
          req.publisher.id,
          title_,
          hostName_,
          description_,
          scheduledFor || null,
          streamKey,
          recording_,
          retention_
        ]
      );

      const event = rows[0];
      // The feed the Event ID itself carries. Additional cameras are added
      // through /events/:id/sources and ingest alongside this one.
      await sources.createPrimarySource(event.event_id, event.stream_key);

      return res.status(201).json({
        ...publicEvent(event),
        streamKey: event.stream_key,
        ingest: ingestEndpoints(event.event_id, event.stream_key),
        playback: playbackUrls(event.event_id)
      });
    } catch (error) {
      if (error.code !== UNIQUE_VIOLATION) throw error;
    }
  }

  return res.status(503).json({ error: 'Could not allocate a unique Event ID, retry' });
}));

// Powers the "paste an Event ID" box and the browsable event list.
router.get('/', searchLimiter, asyncHandler(async (req, res) => {
  const term = String(req.query.q || '').trim();
  const limit = Math.min(Number(req.query.limit) || 25, 100);

  const { rows } = term
    ? await db.query(
        `SELECT * FROM events
          WHERE terminated = FALSE
            AND (event_id = $1 OR title ILIKE $2 OR host_name ILIKE $2)
          ORDER BY (event_id = $1) DESC, created_at DESC
          LIMIT $3`,
        [normalizeEventId(term), `%${term}%`, limit]
      )
    : await db.query(
        `SELECT * FROM events
          WHERE terminated = FALSE AND state IN ('scheduled', 'starting', 'live')
          ORDER BY state = 'live' DESC, scheduled_for NULLS LAST, created_at DESC
          LIMIT $1`,
        [limit]
      );

  const events = await Promise.all(
    rows.map(async (row) => ({
      ...publicEvent(row),
      viewers: row.state === 'live' ? await redis.viewerCount(row.event_id) : 0
    }))
  );

  return res.json({ events, count: events.length });
}));

// "My Events" — the host's own invitations, past and upcoming, regardless of
// state. Must be registered ahead of GET /:eventId or "mine" would be parsed
// as an Event ID.
router.get('/mine', requirePublisher, asyncHandler(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const { rows } = await db.query(
    `SELECT * FROM events WHERE publisher_id = $1
      ORDER BY state = 'live' DESC, COALESCE(scheduled_for, created_at) DESC
      LIMIT $2`,
    [req.publisher.id, limit]
  );

  const events = await Promise.all(
    rows.map(async (row) => ({
      ...publicEvent(row),
      terminated: row.terminated,
      viewers: row.state === 'live' ? await redis.viewerCount(row.event_id) : 0
    }))
  );

  return res.json({ events, count: events.length });
}));

router.get('/:eventId', asyncHandler(async (req, res) => {
  const event = await findEvent(req.params.eventId);
  if (!event || event.terminated) {
    return res.status(404).json({ error: 'Event not found' });
  }

  return res.json({
    ...publicEvent(event),
    viewers: await redis.viewerCount(event.event_id)
  });
}));

// Public viewer status. Only the on-air camera's playback URL is disclosed;
// operators get private preview URLs from the authenticated source list.
router.post('/:eventId/media-token', joinLeaveLimiter, asyncHandler(async (req, res) => {
  const event = await findEvent(req.params.eventId);
  if (!event || event.terminated || event.state === 'ended') return res.status(404).json({ error: 'Event unavailable' });
  if (!cloudMedia.enabled()) return res.status(409).json({ error: 'Cloud media is not enabled' });
  res.json(await cloudMedia.token(event.event_id));
}));
router.get('/:eventId/views', asyncHandler(async (req, res) => {
  const event = await findEvent(req.params.eventId);
  if (!event || event.terminated) {
    return res.status(404).json({ error: 'Event not found' });
  }

  const rows = await sources.listForEvent(event.event_id);
  const liveSources = await sources.withLiveness(event.event_id, rows);
  const program = programSource(event, liveSources);
  return res.json({
    eventId: event.event_id,
    state: event.state,
    mediaProvider: cloudMedia.enabled() ? 'livekit' : 'srs',
    programSourceId: program?.id || null,
    selectedSourceId: event.program_source_id || null,
    views: liveSources.map((source) => ({
      id: source.id,
      label: source.label,
      isPrimary: source.isPrimary,
      live: source.live,
      playback: source.live ? playbackUrls(source.ingestName) : null
    }))
  });
}));

// Host/operator makes the audience cut. Only a currently live source may be
// selected; viewers follow programSourceId on their next views poll.
router.put('/:eventId/program', manageStream, asyncHandler(async (req, res) => {
  const sourceId = Number(req.body?.sourceId);
  if (!Number.isSafeInteger(sourceId) || sourceId < 1) {
    return res.status(400).json({ error: 'sourceId must be a positive integer' });
  }
  const rows = await sources.listForEvent(req.event.event_id);
  const live = await sources.withLiveness(req.event.event_id, rows);
  const selected = live.find((source) => Number(source.id) === sourceId);
  if (!selected) return res.status(404).json({ error: 'Camera source not found' });
  if (!selected.live) return res.status(409).json({ error: 'Camera source is not live' });
  await db.query('UPDATE events SET program_source_id = $2 WHERE event_id = $1', [req.event.event_id, sourceId]);
  await db.query(
    'INSERT INTO program_cuts (event_id, source_id, actor) VALUES ($1, $2, $3)',
    [req.event.event_id, sourceId, req.actor.name]
  );
  return res.json({ eventId: req.event.event_id, programSourceId: sourceId, label: selected.label });
}));

router.get('/:eventId/recordings', manageStream, (req, res) => {
  res.json({ eventId: req.event.event_id, recordings: recording.list(req.event.event_id) });
});

router.get('/:eventId/recordings/:name', manageStream, (req, res) => {
  const target = recording.file(req.event.event_id, req.params.name);
  if (!target) return res.status(404).json({ error: 'Recording not found' });
  return res.download(target);
});

// Ingest credentials never travel on the public event payload. An authorized
// cameraman needs these to point their encoder at the event, so this is
// permission-gated rather than owner-only.
router.get('/:eventId/credentials', manageStream, asyncHandler(async (req, res) => {
  const { event } = req;
  const rows = await sources.listForEvent(event.event_id);

  return res.json({
    ...publicEvent(event),
    // Primary-feed fields, unchanged since before multi-camera ingest so
    // existing encoder setups and clients keep working untouched.
    streamKey: event.stream_key,
    ingest: ingestEndpoints(event.event_id, event.stream_key),
    // Every camera on the event, each with its own endpoints.
    sources: await sources.withLiveness(event.event_id, rows, { includeKey: true })
  });
}));

// The "Start Event" button. Arms the event for ingest; the media server's
// on_publish hook is what actually flips it to live. The host or an
// authorized operator can start the event.
router.post('/:eventId/start', manageStream, asyncHandler(async (req, res) => {
  const { event } = req;
  if (event.terminated) {
    return res.status(409).json({ error: 'Event was terminated by an operator' });
  }
  if (event.state === 'ended') {
    return res.status(409).json({ error: 'Event has already ended' });
  }

  const { rows } = await db.query(
    `UPDATE events SET state = 'starting'
      WHERE event_id = $1 AND state = 'scheduled'
      RETURNING *`,
    [event.event_id]
  );
  const armed = rows[0] || event;

  return res.json({
    ...publicEvent(armed),
    streamKey: armed.stream_key,
    ingest: ingestEndpoints(armed.event_id, armed.stream_key),
    playback: playbackUrls(armed.event_id)
  });
}));

// Browser-camera publishing. The app's "Start Event" flow calls this with a
// WebRTC SDP offer; we forward it to the media server's internal RTC signaling
// API and hand back its answer. This keeps SRS's raw HTTP API (which can kick
// any client with zero auth of its own) off the public internet — the browser
// never talks to SRS directly, only to this already-authenticated proxy.
router.post('/:eventId/webrtc/offer', manageStream, asyncHandler(async (req, res) => {
  const { event } = req;
  if (event.terminated) {
    return res.status(409).json({ error: 'Event was terminated by an operator' });
  }
  if (event.state === 'ended') {
    return res.status(409).json({ error: 'Event has already ended' });
  }

  return publishOffer(res, { ingestName: event.event_id, streamKey: event.stream_key, sdp: req.body?.sdp });
}));

router.post('/:eventId/end', manageStream, asyncHandler(async (req, res) => {
  const { event } = req;

  const { rows } = await db.query(
    `UPDATE events SET state = 'ended', ended_at = COALESCE(ended_at, NOW())
      WHERE event_id = $1 RETURNING *`,
    [event.event_id]
  );
  const ingestDisconnect = await stopEvent(event.event_id);

  return res.json({ ...publicEvent(rows[0]), ingestDisconnect });
}));

// "Join Celebration". Returns freshly signed playback URLs and a viewer handle
// the client echoes back on leave so concurrency stays accurate.
router.post('/:eventId/join', joinLeaveLimiter, asyncHandler(async (req, res) => {
  const event = await findEvent(req.params.eventId);
  if (!event || event.terminated) {
    return res.status(404).json({ error: 'Event not found' });
  }
  if (event.state === 'ended') {
    return res.status(409).json({ error: 'Event has ended', state: event.state });
  }

  const viewerId = req.body?.viewerId || newViewerId();
  const sessionId = await redis.currentSessionId(event.event_id);

  if (event.state === 'live') {
    await redis.addViewer(event.event_id);
    await db.query(
      `INSERT INTO viewer_events (event_id, session_id, viewer_id, action, client_ip)
       VALUES ($1, $2, $3, 'join', $4)`,
      [event.event_id, sessionId, viewerId, req.ip]
    );
    if (sessionId) {
      await db.query(
        'UPDATE stream_sessions SET total_joins = total_joins + 1 WHERE id = $1',
        [sessionId]
      );
    }
  }

  const liveSources = event.state === 'live'
    ? await sources.withLiveness(event.event_id, await sources.listForEvent(event.event_id)) : [];
  const program = programSource(event, liveSources);
  return res.json({
    ...publicEvent(event),
    viewerId,
    // Guests can open the app early; they poll until state flips to live.
    playback: program ? playbackUrls(program.ingestName) : null,
    viewers: await redis.viewerCount(event.event_id)
  });
}));

router.post('/:eventId/leave', joinLeaveLimiter, asyncHandler(async (req, res) => {
  const event = await findEvent(req.params.eventId);
  if (!event) {
    return res.status(404).json({ error: 'Event not found' });
  }

  const { viewerId } = req.body || {};
  if (!viewerId) {
    return res.status(400).json({ error: 'viewerId is required' });
  }

  const viewers = await redis.removeViewer(event.event_id);
  await db.query(
    `INSERT INTO viewer_events (event_id, session_id, viewer_id, action, client_ip)
     VALUES ($1, $2, $3, 'leave', $4)`,
    [event.event_id, await redis.currentSessionId(event.event_id), viewerId, req.ip]
  );

  return res.json({ eventId: event.event_id, viewers });
}));

// Playback tokens expire; players refresh through here without rejoining.
router.get('/:eventId/playback', asyncHandler(async (req, res) => {
  const event = await findEvent(req.params.eventId);
  if (!event || event.terminated) {
    return res.status(404).json({ error: 'Event not found' });
  }
  if (event.state !== 'live') {
    return res.status(409).json({ error: 'Event is not live', state: event.state });
  }

  const liveSources = await sources.withLiveness(event.event_id, await sources.listForEvent(event.event_id));
  const program = programSource(event, liveSources);
  if (!program) return res.status(409).json({ error: 'No live camera' });

  return res.json({
    eventId: event.event_id,
    state: event.state,
    playback: playbackUrls(program.ingestName),
    viewers: await redis.viewerCount(event.event_id)
  });
}));

// Patch recording settings for an event. Only the host can change these;
// changes take effect immediately (before the next stream starts).
router.patch('/:eventId/recording', requireEventPermission(PERMISSIONS.MANAGE_ACCESS), asyncHandler(async (req, res) => {
  const { recordingEnabled, retentionDays, replayPublic } = req.body || {};
  if (cloudMedia.enabled() && recordingEnabled === true) return res.status(409).json({ error: 'Cloud recording is not configured in this test environment' });

  // Validate: at least one field must be present.
  const updates = {};
  if (recordingEnabled !== undefined) {
    if (typeof recordingEnabled !== 'boolean') {
      return res.status(400).json({ error: 'recordingEnabled must be a boolean' });
    }
    updates.recording_enabled = recordingEnabled;
  }
  if (retentionDays !== undefined) {
    if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
      return res.status(400).json({ error: 'retentionDays must be an integer between 1 and 365' });
    }
    updates.retention_days = retentionDays;
  }

  if (replayPublic !== undefined) {
    if (typeof replayPublic !== 'boolean') {
      return res.status(400).json({ error: 'replayPublic must be a boolean' });
    }
    updates.replay_public = replayPublic;
  }

  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: 'No updates provided' });
  }

  // Build dynamic UPDATE query.
  const setClauses = Object.entries(updates).map(([k, v], i) => `${k} = $${i + 1}`).join(', ');
  const values = Object.values(updates);
  const { rows } = await db.query(
    `UPDATE events SET ${setClauses} WHERE event_id = $${values.length + 1} RETURNING *`,
    [...values, req.event.event_id]
  );

  if (!rows[0]) {
    return res.status(404).json({ error: 'Event not found' });
  }

  if (recordingEnabled === false) {
    for (const source of await sources.listForEvent(req.event.event_id)) recording.stop(source.id);
  }

  return res.json(publicEvent(rows[0]));
}));

// Post-event replay for guests. Recordings stay private unless the host
// shares the replay, and it is only offered once the event has ended.
async function replayEvent(req, res) {
  const event = await findEvent(req.params.eventId);
  if (!event || event.terminated || event.state !== 'ended' || !event.replay_public) {
    res.status(404).json({ error: 'No replay is available for this event' });
    return null;
  }
  return event;
}

router.get('/:eventId/replay', searchLimiter, asyncHandler(async (req, res) => {
  const event = await replayEvent(req, res);
  if (!event) return;
  const feeds = (await sources.listForEvent(event.event_id))
    .filter((source) => recording.segments(event.event_id, source.ingest_name).length)
    .map((source) => ({
      label: source.label,
      playlist: `/api/v1/events/${event.event_id}/replay/${source.ingest_name}/index.m3u8`
    }));
  res.json({ ...publicEvent(event), feeds });
}));

router.get('/:eventId/replay/:ingestName/index.m3u8', asyncHandler(async (req, res) => {
  const event = await replayEvent(req, res);
  if (!event) return;
  const segments = recording.segments(event.event_id, req.params.ingestName);
  if (!segments.length) return res.status(404).json({ error: 'No recording for this camera' });
  // Every segment restarts its timestamps at zero, so each one after the
  // first is marked as a discontinuity.
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-MEDIA-SEQUENCE:0',
    `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...segments.map((segment) => segment.duration)))}`];
  segments.forEach((segment, i) => {
    if (i) lines.push('#EXT-X-DISCONTINUITY');
    lines.push(`#EXTINF:${segment.duration.toFixed(3)},`, segment.name);
  });
  lines.push('#EXT-X-ENDLIST', '');
  res.type('application/vnd.apple.mpegurl').send(lines.join('\n'));
}));

router.get('/:eventId/replay/:ingestName/:segment', asyncHandler(async (req, res) => {
  const event = await replayEvent(req, res);
  if (!event) return;
  const { ingestName, segment } = req.params;
  const target = segment.startsWith(`${ingestName}-`) && recording.segments(event.event_id, ingestName).some((s) => s.name === segment)
    ? recording.file(event.event_id, segment) : null;
  if (!target) return res.status(404).json({ error: 'Recording not found' });
  res.type('video/mp2t').sendFile(path.resolve(target));
}));

module.exports = router;
module.exports.publicEvent = publicEvent;
module.exports.findEvent = findEvent;
