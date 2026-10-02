const { AccessToken, RoomServiceClient, TrackSource } = require('livekit-server-sdk');
const { randomUUID } = require('node:crypto');
const db = require('./db');
const enabled = () => process.env.MEDIA_PROVIDER === 'livekit';
let client;
const cache = new Map();
function service() {
  if (!client) client = new RoomServiceClient(process.env.LIVEKIT_URL.replace(/^ws/, 'http'), process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, { timeout: 10 });
  return client;
}
const identity = sourceId => `camera-${sourceId}`;
async function token(eventId, sourceId) {
  const grant = { room: eventId, roomJoin: true, canPublish: !!sourceId, canSubscribe: !sourceId, canPublishData: false, canUpdateOwnMetadata: false };
  if (sourceId) grant.canPublishSources = [TrackSource.CAMERA, TrackSource.MICROPHONE];
  const access = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, { identity: sourceId ? identity(sourceId) : `viewer-${randomUUID()}`, ttl: 60 });
  access.addGrant(grant);
  return { provider: 'livekit', url: process.env.LIVEKIT_URL, token: await access.toJwt(), room: eventId, sourceId: sourceId || null };
}
function missing(error) { return error?.status === 404 || error?.code === 'not_found'; }
async function participants(eventId) { try { return await service().listParticipants(eventId); } catch (error) { if (missing(error)) return []; throw error; } }
async function status(eventId) {
  const current = cache.get(eventId);
  if (current && current.expires > Date.now()) return current.value;
  const value = (async () => {
    const { rows: events } = await db.query('SELECT state,terminated FROM events WHERE event_id=$1', [eventId]);
    if (!events[0] || events[0].state === 'ended' || events[0].terminated) return { sourceIds: [], viewers: 0 };
    const list = await participants(eventId);
    const { rows } = await db.query('SELECT source_id FROM event_devices WHERE event_id=$1 AND NOT revoked', [eventId]);
    const allowed = new Set(rows.map(row => Number(row.source_id)));
    const cameras = list.filter(p => /^camera-\d+$/.test(p.identity) && p.tracks.some(t => t.type === 1 && !t.muted) && allowed.has(Number(p.identity.slice(7))));
    const sourceIds = cameras.map(p => Number(p.identity.slice(7)));
    const viewers = list.filter(p => p.identity.startsWith('viewer-')).length;
    const connection = await db.pool.connect();
    try {
      await connection.query('BEGIN');
      const { rows: locked } = await connection.query('SELECT state,terminated FROM events WHERE event_id=$1 FOR UPDATE', [eventId]);
      if (locked[0].state === 'ended' || locked[0].terminated) {
        await connection.query('COMMIT');
        return { sourceIds: [], viewers: 0 };
      }
      await connection.query("UPDATE stream_sessions SET ended_at=NOW() WHERE event_id=$1 AND protocol='livekit' AND ended_at IS NULL AND NOT (srs_client_id=ANY($2::text[]))", [eventId, cameras.map(p => p.sid)]);
      for (const camera of cameras) {
        await connection.query(`INSERT INTO stream_sessions(event_id,source_id,protocol,srs_client_id,peak_viewers)
          SELECT $1,$2,'livekit',$3,$4 WHERE NOT EXISTS (SELECT 1 FROM stream_sessions WHERE event_id=$1 AND srs_client_id=$3 AND ended_at IS NULL)`, [eventId, Number(camera.identity.slice(7)), camera.sid, viewers]);
      }
      await connection.query('UPDATE stream_sessions SET peak_viewers=GREATEST(peak_viewers,$2) WHERE event_id=$1 AND ended_at IS NULL', [eventId, viewers]);
      await connection.query("UPDATE events SET state=$2 WHERE event_id=$1 AND state IN ('starting','live')", [eventId, sourceIds.length ? 'live' : 'starting']);
      await connection.query('COMMIT');
    } catch (error) { await connection.query('ROLLBACK'); throw error; }
    finally { connection.release(); }
    return { sourceIds, viewers };
  })();
  cache.set(eventId, { expires: Date.now() + 2000, value });
  try { return await value; } catch (error) { cache.delete(eventId); throw error; }
}
async function disconnect(eventId, sourceId) {
  try { await service().removeParticipant(eventId, identity(sourceId)); } catch (error) { if (!missing(error)) throw error; }
  await db.query("UPDATE stream_sessions SET ended_at=NOW() WHERE event_id=$1 AND source_id=$2 AND ended_at IS NULL", [eventId, sourceId]);
  cache.delete(eventId);
}
async function end(eventId) {
  for (const p of await participants(eventId)) {
    try { await service().removeParticipant(eventId, p.identity); } catch (error) { if (!missing(error)) throw error; }
  }
  try { await service().deleteRoom(eventId); } catch (error) { if (!missing(error)) throw error; }
  await db.query('UPDATE stream_sessions SET ended_at=NOW() WHERE event_id=$1 AND ended_at IS NULL', [eventId]);
  cache.delete(eventId);
}
module.exports = { enabled, token, status, disconnect, end };
