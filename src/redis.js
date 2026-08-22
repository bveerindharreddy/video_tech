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

async function markLive(eventId, sessionId) {
  await client.sAdd(liveSetKey, eventId);
  await client.set(sessionKey(eventId), String(sessionId));
}

async function markOffline(eventId) {
  await client.sRem(liveSetKey, eventId);
  await client.del(sessionKey(eventId));
  await client.del(viewersKey(eventId));
}

async function currentSessionId(eventId) {
  const value = await client.get(sessionKey(eventId));
  return value ? Number(value) : null;
}

async function liveEventIds() {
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
  currentSessionId,
  liveEventIds,
  addViewer,
  removeViewer,
  viewerCount,
  peakViewers,
  clearPeak
};
