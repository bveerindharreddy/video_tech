const db = require('./db');
const redis = require('./redis');
const config = require('./config');
const recording = require('./recording');

// End every camera session, including feeds other than the selected program.
module.exports = async function stopEvent(eventId) {
  if (require('./cloudMedia').enabled()) { await require('./cloudMedia').end(eventId); await redis.markOffline(eventId); return { clients: [], allDisconnected: true }; }
  const { rows } = await db.query(
    'SELECT source_id, srs_client_id FROM stream_sessions WHERE event_id = $1 AND ended_at IS NULL', [eventId]
  );
  const peak = await redis.peakViewers(eventId);
  await db.query('UPDATE stream_sessions SET ended_at = NOW(), peak_viewers = GREATEST(peak_viewers, $2) WHERE event_id = $1 AND ended_at IS NULL', [eventId, peak]);
  await redis.markOffline(eventId);
  const results = await Promise.all(rows.map(async row => {
    recording.stop(row.source_id);
    if (!row.srs_client_id) return { kicked: false, reason: 'No media client ID' };
    try {
      const response = await fetch(`${config.srsApiUrl}/api/v1/clients/${encodeURIComponent(row.srs_client_id)}`, { method: 'DELETE', signal: AbortSignal.timeout(5000) });
      return { kicked: response.ok, status: response.status };
    } catch { return { kicked: false, reason: 'Media server unavailable' }; }
  }));
  return { clients: results, allDisconnected: results.every(result => result.kicked) };
};
