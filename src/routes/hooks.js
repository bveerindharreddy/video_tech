const express = require('express');
const db = require('../db');
const redis = require('../redis');
const asyncHandler = require('../asyncHandler');
const sources = require('../sources');
const { normalizeStreamName } = require('../eventIds');
const recording = require('../recording');

const router = express.Router();

// SRS treats code 0 as "allow" and any other code as "deny".
const allow = (res, extra = {}) => res.json({ code: 0, ...extra });
const deny = (res, reason) => {
  console.warn('[hooks] denied:', reason);
  return res.json({ code: 1, reason });
};

function paramValue(param, name) {
  const query = String(param || '').replace(/^\?/, '');
  return new URLSearchParams(query).get(name);
}

// HLS/FLV pull requests report the requested filename as `stream`, e.g.
// "EV-XXXXXX-XXXXXXXX.m3u8" or "EV-XXXXXX-XXXXXXXX.flv", not the bare stream
// name RTMP publishes use. Strip the delivery-format suffix before treating it
// as one, or every HLS playlist/segment fetch is denied as "unknown event"
// and playback never starts.
function streamToName(stream) {
  return normalizeStreamName(String(stream || '').replace(/\.(m3u8|ts|flv)$/i, ''));
}

// SRS reports SRT and WebRTC publishers through this same hook after
// srt_to_rtmp / rtc_to_rtmp bridging, so the on_publish body looks just like
// a plain RTMP publish unless we read its markers: SRT's streamid carries an
// `m=publish` marker, and SRS appends `upstream=rtc` to `param` for anything
// that arrived over the WebRTC bridge (see the webrtc:// streamurl built by
// webrtcStreamUrl() in src/urls.js). Without this, every WebRTC publish gets
// silently mislabeled 'rtmp' in stream_sessions and the hook log.
function detectProtocol(body) {
  const param = String(body.param || '');
  if (param.includes('upstream=rtc')) return 'webrtc';
  if (param.includes('m=publish') || param.includes('m=request')) return 'srt';
  return 'rtmp';
}

// Ingest authorization. Every camera class -- phone, DSLR through an encoder,
// GoPro, ATEM Mini, YOLOBox -- lands here before a single frame is accepted,
// and every feed of a multi-camera event arrives here separately under its
// own stream name and key.
router.post('/on_publish', asyncHandler(async (req, res) => {
  const body = req.body || {};
  const streamName = streamToName(body.stream);
  const suppliedKey = paramValue(body.param, 'key');

  if (!streamName || !suppliedKey) {
    return deny(res, 'Missing stream name or stream key');
  }

  const source = await sources.findByIngestName(streamName);

  if (!source) return deny(res, `Unknown stream ${streamName}`);
  if (source.stream_key !== suppliedKey) return deny(res, `Bad stream key for ${streamName}`);
  if (source.terminated) return deny(res, `Event ${source.event_id} was terminated`);
  if (source.publisher_banned) return deny(res, `Publisher for ${source.event_id} is banned`);
  if (source.event_state === 'ended') return deny(res, `Event ${source.event_id} has ended`);

  const protocol = detectProtocol(body);
  const { rows: sessionRows } = await db.query(
    `INSERT INTO stream_sessions (event_id, source_id, protocol, client_ip, srs_client_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [
      source.event_id,
      source.id,
      protocol,
      body.ip || null,
      body.client_id ? String(body.client_id) : null
    ]
  );

  // Fetch event and check if recording is enabled.
  const { rows: eventRows } = await db.query(
    'SELECT recording_enabled FROM events WHERE event_id = $1',
    [source.event_id]
  );
  const recordingEnabled = eventRows[0]?.recording_enabled ?? true;

  await db.query(
    `UPDATE events SET state = 'live', started_at = COALESCE(started_at, NOW())
      WHERE event_id = $1`,
    [source.event_id]
  );
  await db.query('UPDATE event_sources SET last_live_at = NOW() WHERE id = $1', [source.id]);
  await redis.markSourceLive(source.event_id, source.id, sessionRows[0].id);

  // Pull each authorized feed into its own segmented recording. Wait briefly
  // for SRS to accept the publish after this hook responds.
  if (recordingEnabled && process.env.NODE_ENV !== 'test') {
    setTimeout(async () => {
      try {
        const current = await sources.findByIngestName(source.ingest_name);
        const sessionId = await redis.sessionIdForSource(source.event_id, source.id);
        const { rows } = await db.query('SELECT recording_enabled FROM events WHERE event_id = $1', [source.event_id]);
        if (current && !current.terminated && current.event_state === 'live' && rows[0]?.recording_enabled && String(sessionId) === String(sessionRows[0].id)) {
          recording.start({ eventId: source.event_id, sourceId: source.id, ingestName: source.ingest_name });
        }
      } catch (error) { console.error('[recording] delayed start failed:', error.message); }
    }, 1000).unref();
  }

  console.log(
    `[hooks] ${source.event_id} feed "${source.label}" live via ${protocol} from ${body.ip || 'unknown'}`
  );
  return allow(res);
}));

// Fires on a clean stop *and* on an encoder dropout, so the event falls back to
// 'starting' rather than 'ended'. A reconnect resumes it; only the host's
// explicit end (or an operator terminate) closes an event for good.
//
// With several cameras on one event this only closes the feed that dropped:
// the event leaves 'live' when the *last* one goes, so losing a single camera
// mid-ceremony never interrupts the celebration.
router.post('/on_unpublish', asyncHandler(async (req, res) => {
  const streamName = streamToName((req.body || {}).stream);
  if (!streamName) return allow(res);

  const source = await sources.findByIngestName(streamName);
  if (!source) return allow(res);
  const eventId = source.event_id;
  const peak = await redis.peakViewers(eventId);
  const sessionId = await redis.sessionIdForSource(eventId, source.id);
  const clientId = req.body?.client_id;
  if (sessionId && clientId) {
    const { rows } = await db.query('SELECT srs_client_id FROM stream_sessions WHERE id=$1', [sessionId]);
    if (rows[0]?.srs_client_id && rows[0].srs_client_id !== String(clientId)) {
      // A delayed stop for an old connection must not kill a reconnected feed.
      await db.query('UPDATE stream_sessions SET ended_at=NOW() WHERE source_id=$1 AND srs_client_id=$2 AND ended_at IS NULL', [source.id, String(clientId)]);
      return allow(res);
    }
  }
  recording.stop(source.id);

  if (sessionId) {
    await db.query(
      `UPDATE stream_sessions
          SET ended_at = NOW(), peak_viewers = GREATEST(peak_viewers, $2)
        WHERE id = $1 AND ended_at IS NULL`,
      [sessionId, peak]
    );
  }

  const remaining = await redis.markSourceOffline(eventId, source.id);

  if (remaining > 0) {
    console.log(
      `[hooks] ${eventId} feed "${source.label}" stopped, ${remaining} still live — event continues`
    );
    return allow(res);
  }

  await db.query(
    `UPDATE events SET state = 'starting' WHERE event_id = $1 AND state = 'live'`,
    [eventId]
  );
  await redis.markOffline(eventId);
  await redis.clearPeak(eventId);

  console.log(`[hooks] ${eventId} last feed stopped (peak ${peak})`);
  return allow(res);
}));

// Playback authorization for pull protocols (FLV, WebRTC). Concurrency is
// counted through the join/leave API instead, so these only gate access.
// Resolves through the source table so an operator monitoring an individual
// camera feed is authorized the same way an audience member is.
router.post('/on_play', asyncHandler(async (req, res) => {
  const streamName = streamToName((req.body || {}).stream);
  const source = await sources.findByIngestName(streamName);

  if (!source) return deny(res, `Unknown stream ${streamName}`);
  if (source.terminated) return deny(res, `Event ${source.event_id} was terminated`);
  if (source.event_state === 'ended') return deny(res, `Event ${source.event_id} has ended`);
  if (source.publisher_banned) return deny(res, `Publisher for ${source.event_id} is banned`);

  return allow(res);
}));

router.post('/on_stop', (req, res) => allow(res));

module.exports = router;
