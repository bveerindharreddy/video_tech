const express = require('express');
const jwt = require('jsonwebtoken');
const { randomBytes } = require('node:crypto');
const db = require('../db');
const config = require('../config');
const redis = require('../redis');
const sources = require('../sources');
const recording = require('../recording');
const cloudMedia = require('../cloudMedia');
const { iceServers } = require('../ice');
const { hashApiKey, newStreamKey, newSourceIngestName } = require('../eventIds');
const { requireEventPermission } = require('../auth');
const asyncHandler = require('../asyncHandler');
const { authTokenLimiter, sourceManageLimiter } = require('../rateLimit');
const { publishOffer } = require('../webrtc');

const manage = express.Router({ mergeParams: true });
const device = express.Router();
manage.use(requireEventPermission('manage_stream'), sourceManageLimiter);
function text(value, fallback = '') { return typeof value === 'string' ? value.trim().slice(0, 120) : fallback; }
function publicDevice(row, liveIds) {
  return { id: row.id, sourceId: row.source_id, label: row.label, deviceName: row.device_name, claimed: !!row.claimed_at,
    revoked: row.revoked, expiresAt: row.expires_at, lastSeenAt: row.last_seen_at,
    connected: !row.revoked && !!row.last_seen_at && Date.now() - new Date(row.last_seen_at).getTime() < 35000,
    live: !row.revoked && liveIds.includes(Number(row.source_id)) };
}
manage.get('/', asyncHandler(async (req, res) => {
  const { rows } = await db.query('SELECT * FROM event_devices WHERE event_id = $1 ORDER BY created_at', [req.event.event_id]);
  const liveIds = await redis.liveSourceIds(req.event.event_id);
  res.json({ devices: rows.map(row => publicDevice(row, liveIds)) });
}));
manage.post('/', asyncHandler(async (req, res) => {
  if (req.event.state === 'ended' || req.event.terminated) return res.status(409).json({ error: 'This event has ended' });
  const label = text(req.body?.label);
  if (!label) return res.status(400).json({ error: 'Give this camera a name' });
  const token = randomBytes(32).toString('base64url');
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: feeds } = await client.query('INSERT INTO event_sources(event_id,label,ingest_name,stream_key) VALUES ($1,$2,$3,$4) RETURNING *', [req.event.event_id, label, newSourceIngestName(req.event.event_id), newStreamKey()]);
    const { rows } = await client.query('INSERT INTO event_devices(event_id,source_id,label,invite_hash) VALUES($1,$2,$3,$4) RETURNING *', [req.event.event_id, feeds[0].id, label, hashApiKey(token)]);
    await client.query('COMMIT');
    res.status(201).json({ ...publicDevice(rows[0], []), inviteToken: token });
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}));
async function disconnectSource(eventId, sourceId) {
  if (cloudMedia.enabled()) { await cloudMedia.disconnect(eventId, sourceId); return [true]; }
  const { rows } = await db.query('UPDATE stream_sessions SET ended_at = NOW() WHERE event_id=$1 AND source_id=$2 AND ended_at IS NULL RETURNING srs_client_id', [eventId, sourceId]);
  recording.stop(Number(sourceId));
  const remaining = await redis.markSourceOffline(eventId, sourceId);
  if (!remaining) {
    await db.query("UPDATE events SET state='starting' WHERE event_id=$1 AND state='live'", [eventId]);
    await redis.markOffline(eventId);
  }
  return Promise.all(rows.map(async row => {
    if (!row.srs_client_id) return false;
    try { return (await fetch(`${config.srsApiUrl}/api/v1/clients/${encodeURIComponent(row.srs_client_id)}`, { method: 'DELETE', signal: AbortSignal.timeout(5000) })).ok; } catch { return false; }
  }));
}
manage.delete('/:deviceId', asyncHandler(async (req, res) => {
  if (!/^\d+$/.test(req.params.deviceId)) return res.status(400).json({ error: 'Invalid device ID' });
  const { rows } = await db.query('UPDATE event_devices SET revoked=TRUE, session_id=NULL, last_seen_at=NULL WHERE id=$1 AND event_id=$2 RETURNING *', [req.params.deviceId, req.event.event_id]);
  if (!rows[0]) return res.status(404).json({ error: 'Device not found' });
  await db.query('UPDATE event_sources SET removed=TRUE, stream_key=$2 WHERE id=$1', [rows[0].source_id, newStreamKey()]);
  const results = await disconnectSource(req.event.event_id, rows[0].source_id);
  res.json({ revoked: true, disconnected: results.every(Boolean) });
}));

device.post('/connect', authTokenLimiter, asyncHandler(async (req, res) => {
  const token = text(req.body?.inviteToken);
  if (!token) return res.status(400).json({ error: 'Camera invitation required' });
  const sessionId = randomBytes(24).toString('hex');
  // Atomic claim prevents two devices from silently sharing one camera slot.
  const { rows } = await db.query(`UPDATE event_devices d SET claimed_at=NOW(), last_seen_at=NOW(), session_id=$2, device_name=$3
    FROM events e, publishers p WHERE d.event_id=e.event_id AND e.publisher_id=p.id AND d.invite_hash=$1 AND d.claimed_at IS NULL AND NOT d.revoked AND d.expires_at>NOW() AND e.state<>'ended' AND NOT e.terminated AND NOT p.banned RETURNING d.*`, [hashApiKey(token), sessionId, text(req.body?.deviceName, 'Camera device') || 'Camera device']);
  if (!rows[0]) return res.status(410).json({ error: 'Camera link expired, was already used, or was revoked. Ask the host for a new link.' });
  const row = rows[0];
  const signed = jwt.sign({ sub: String(row.id), role: 'device', sessionId }, config.jwtSecret, { expiresIn: '24h' });
  res.status(201).json({ token: signed, eventId: row.event_id, sourceId: row.source_id, label: row.label });
}));
const authorize = asyncHandler(async (req, res, next) => {
  let claims;
  try { claims = jwt.verify((req.get('authorization') || '').replace(/^Bearer /, ''), config.jwtSecret, { algorithms: ['HS256'] }); } catch { return res.status(401).json({ error: 'Camera session expired. Ask the host for a new link.' }); }
  if (claims.role !== 'device') return res.status(403).json({ error: 'Camera session required' });
  const { rows } = await db.query(`SELECT d.*,e.title,e.host_name,e.state,e.terminated,p.banned FROM event_devices d JOIN events e ON e.event_id=d.event_id JOIN publishers p ON p.id=e.publisher_id WHERE d.id=$1 AND d.session_id=$2 AND NOT d.revoked`, [claims.sub, claims.sessionId]);
  if (!rows[0] || rows[0].banned || rows[0].terminated || rows[0].state === 'ended') return res.status(403).json({ error: 'Camera access ended or was revoked' });
  req.device = rows[0]; next();
});
device.use(authorize);
async function session(req, res) {
  const row = req.device;
  await db.query('UPDATE event_devices SET last_seen_at=NOW() WHERE id=$1', [row.id]);
  const feeds = await sources.listForEvent(row.event_id);
  const source = feeds.find(feed => String(feed.id) === String(row.source_id));
  if (!source) return res.status(403).json({ error: 'Camera was removed' });
  res.json({ eventId: row.event_id, title: row.title, hostName: row.host_name, state: row.state, label: row.label, source: sources.publicSource(source), mediaProvider: cloudMedia.enabled() ? 'livekit' : 'srs', iceServers: iceServers(`device-${row.id}`) });
}
device.get('/session', asyncHandler(session));
device.post('/heartbeat', asyncHandler(session));
device.post('/media-token', asyncHandler(async (req, res) => {
  if (!cloudMedia.enabled()) return res.status(409).json({ error: 'Cloud media is not enabled' });
  if (req.device.state === 'scheduled') return res.status(409).json({ error: 'Waiting for the host to start this event' });
  res.json(await cloudMedia.token(req.device.event_id, req.device.source_id));
}));
device.post('/offer', asyncHandler(async (req, res) => {
  if (req.device.state === 'scheduled') return res.status(409).json({ error: 'Waiting for the host to start this event' });
  const source = (await sources.listForEvent(req.device.event_id)).find(row => String(row.id) === String(req.device.source_id));
  if (!source) return res.status(403).json({ error: 'Camera was removed' });
  return publishOffer(res, { ingestName: source.ingest_name, streamKey: source.stream_key, sdp: req.body?.sdp });
}));
device.post('/stop', asyncHandler(async (req, res) => {
  const results = await disconnectSource(req.device.event_id, req.device.source_id);
  res.json({ stopped: true, disconnected: results.every(Boolean) });
}));
device.post('/disconnect', asyncHandler(async (req, res) => {
  await db.query('UPDATE event_devices SET last_seen_at=NULL WHERE id=$1', [req.device.id]);
  res.json({ disconnected: true });
}));
module.exports = { manage, device };
