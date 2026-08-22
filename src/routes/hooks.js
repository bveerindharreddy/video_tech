const express = require('express');
const db = require('../db');
const redis = require('../redis');
const asyncHandler = require('../asyncHandler');
const { normalizeEventId } = require('../eventIds');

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
// "EV-XXXXXX-XXXXXXXX.m3u8" or "EV-XXXXXX-XXXXXXXX.flv", not the bare event
// id RTMP publishes use. Strip the delivery-format suffix before treating it
// as an Event ID, or every HLS playlist/segment fetch is denied as "unknown
// event" and playback never starts.
function streamToEventId(stream) {
  return normalizeEventId(String(stream || '').replace(/\.(m3u8|ts|flv)$/i, ''));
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
// GoPro, ATEM Mini, YOLOBox -- lands here before a single frame is accepted.
router.post('/on_publish', asyncHandler(async (req, res) => {
  const body = req.body || {};
  const eventId = normalizeEventId(body.stream);
  const suppliedKey = paramValue(body.param, 'key');

  if (!eventId || !suppliedKey) {
    return deny(res, 'Missing event id or stream key');
  }

  const { rows } = await db.query(
    `SELECT e.*, p.banned AS publisher_banned
       FROM events e JOIN publishers p ON p.id = e.publisher_id
      WHERE e.event_id = $1`,
    [eventId]
  );
  const event = rows[0];

  if (!event) return deny(res, `Unknown event ${eventId}`);
  if (event.stream_key !== suppliedKey) return deny(res, `Bad stream key for ${eventId}`);
  if (event.terminated) return deny(res, `Event ${eventId} was terminated`);
  if (event.publisher_banned) return deny(res, `Publisher for ${eventId} is banned`);
  if (event.state === 'ended') return deny(res, `Event ${eventId} has ended`);

  const protocol = detectProtocol(body);
  const { rows: sessionRows } = await db.query(
    `INSERT INTO stream_sessions (event_id, protocol, client_ip, srs_client_id)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [eventId, protocol, body.ip || null, body.client_id ? String(body.client_id) : null]
  );

  await db.query(
    `UPDATE events SET state = 'live', started_at = COALESCE(started_at, NOW())
      WHERE event_id = $1`,
    [eventId]
  );
  await redis.markLive(eventId, sessionRows[0].id);

  console.log(`[hooks] ${eventId} live via ${protocol} from ${body.ip || 'unknown'}`);
  return allow(res);
}));

// Fires on a clean stop *and* on an encoder dropout, so the event falls back to
// 'starting' rather than 'ended'. A reconnect resumes it; only the host's
// explicit end (or an operator terminate) closes an event for good.
router.post('/on_unpublish', asyncHandler(async (req, res) => {
  const eventId = normalizeEventId((req.body || {}).stream);
  if (!eventId) return allow(res);

  const sessionId = await redis.currentSessionId(eventId);
  const peak = await redis.peakViewers(eventId);

  if (sessionId) {
    await db.query(
      `UPDATE stream_sessions
          SET ended_at = NOW(), peak_viewers = GREATEST(peak_viewers, $2)
        WHERE id = $1 AND ended_at IS NULL`,
      [sessionId, peak]
    );
  }

  await db.query(
    `UPDATE events SET state = 'starting' WHERE event_id = $1 AND state = 'live'`,
    [eventId]
  );
  await redis.markOffline(eventId);
  await redis.clearPeak(eventId);

  console.log(`[hooks] ${eventId} ingest stopped (peak ${peak})`);
  return allow(res);
}));

// Playback authorization for pull protocols (FLV, WebRTC). Concurrency is
// counted through the join/leave API instead, so these only gate access.
router.post('/on_play', asyncHandler(async (req, res) => {
  const eventId = streamToEventId((req.body || {}).stream);
  const { rows } = await db.query(
    'SELECT state, terminated FROM events WHERE event_id = $1',
    [eventId]
  );
  const event = rows[0];

  if (!event) return deny(res, `Unknown event ${eventId}`);
  if (event.terminated) return deny(res, `Event ${eventId} was terminated`);

  return allow(res);
}));

router.post('/on_stop', (req, res) => allow(res));

module.exports = router;
