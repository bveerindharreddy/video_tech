const { createClient } = require('redis');
const config = require('./config');

const client = createClient({ url: config.redisUrl });

client.on('error', (error) => {
  console.error('[redis] client error:', error.message);
});

const liveSetKey = 'live:events';
const viewersKey = (eventId) => `viewers:${eventId}`;
const peakKey = (eventId) => `peak:${eventId}`;
const sessionKey = (eventId) => `session:${eventId}`;
// Which cameras are currently feeding this event: sourceId -> sessionId.
const sourcesKey = (eventId) => `sources:${eventId}`;

async function markLive(eventId, sessionId) {
  await client.sAdd(liveSetKey, eventId);
  await client.set(sessionKey(eventId), String(sessionId));
}

async function markOffline(eventId) {
  await client.sRem(liveSetKey, eventId);
  await client.del(sessionKey(eventId));
  await client.del(viewersKey(eventId));
  await client.del(sourcesKey(eventId));
}

// A camera started feeding. The event-level session pointer follows the most
// recent source to go live so viewer join/leave telemetry still attributes to
// a real open session.
async function markSourceLive(eventId, sourceId, sessionId) {
  await client.hSet(sourcesKey(eventId), String(sourceId), String(sessionId));
  await markLive(eventId, sessionId);
}

// A camera stopped. Returns how many are still feeding, which is what decides
// whether the event itself drops out of 'live' -- losing one of four cameras
// must not interrupt the celebration.
async function markSourceOffline(eventId, sourceId) {
  await client.hDel(sourcesKey(eventId), String(sourceId));
  return client.hLen(sourcesKey(eventId));
}

async function sessionIdForSource(eventId, sourceId) {
  const value = await client.hGet(sourcesKey(eventId), String(sourceId));
  return value ? Number(value) : null;
}

async function liveSourceIds(eventId) {
  if (require('./cloudMedia').enabled()) return (await require('./cloudMedia').status(eventId)).sourceIds;
  const map = await client.hGetAll(sourcesKey(eventId));
  return Object.keys(map).map(Number);
}

async function currentSessionId(eventId) {
  if (require('./cloudMedia').enabled()) {
    await require('./cloudMedia').status(eventId);
    const { rows } = await require('./db').query('SELECT id FROM stream_sessions WHERE event_id=$1 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1', [eventId]);
    return rows[0]?.id || null;
  }
  const value = await client.get(sessionKey(eventId));
  return value ? Number(value) : null;
}

async function liveEventIds() {
  if (require('./cloudMedia').enabled()) {
    const { rows } = await require('./db').query("SELECT event_id FROM events WHERE state IN ('starting','live') AND NOT terminated");
    const states = await Promise.all(rows.map(async row => ({ id: row.event_id, live: (await require('./cloudMedia').status(row.event_id)).sourceIds.length > 0 })));
    return states.filter(row => row.live).map(row => row.id);
  }
  return client.sMembers(liveSetKey);
}

async function addViewer(eventId) {
  const count = await client.incr(viewersKey(eventId));
  // Peak is per-session; markOffline clears the counter but peak survives for
  // the post-event report until it is folded into the session row.
  const peak = await client.get(peakKey(eventId));
  if (!peak || count > Number(peak)) {
    await client.set(peakKey(eventId), String(count));
  }
  return count;
}

async function removeViewer(eventId) {
  const count = await client.decr(viewersKey(eventId));
  if (count < 0) {
    await client.set(viewersKey(eventId), '0');
    return 0;
  }
  return count;
}

async function viewerCount(eventId) {
  if (require('./cloudMedia').enabled()) return (await require('./cloudMedia').status(eventId)).viewers;
  const value = await client.get(viewersKey(eventId));
  return value ? Number(value) : 0;
}

async function peakViewers(eventId) {
  const value = await client.get(peakKey(eventId));
  return value ? Number(value) : 0;
}

async function clearPeak(eventId) {
  await client.del(peakKey(eventId));
}

module.exports = {
  client,
  markLive,
  markOffline,
  markSourceLive,
  markSourceOffline,
  sessionIdForSource,
  liveSourceIds,
  currentSessionId,
  liveEventIds,
  addViewer,
  removeViewer,
  viewerCount,
  peakViewers,
  clearPeak
};
