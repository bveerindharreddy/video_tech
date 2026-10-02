const db = require('./db');
const redis = require('./redis');
const { newStreamKey, newSourceIngestName, normalizeStreamName } = require('./eventIds');
const { ingestEndpoints, playbackUrls } = require('./urls');

// Shared camera-feed lookups. The ingest hooks and the operator-facing source
// routes both resolve feeds through here so there is one definition of what
// counts as a usable source.

const UNIQUE_VIOLATION = '23505';

// Every event gets one of these at creation time. Its ingest name is the
// Event ID itself, so the endpoint a host has always used keeps working and
// the primary feed remains what guests play back.
async function createPrimarySource(eventId, streamKey, label = 'Main') {
  const { rows } = await db.query(
    `INSERT INTO event_sources (event_id, label, ingest_name, stream_key, is_primary)
     VALUES ($1, $2, $1, $3, TRUE) RETURNING *`,
    [eventId, label, streamKey]
  );
  return rows[0];
}

// An additional camera. Retries on the (astronomically unlikely) ingest-name
// collision rather than trusting entropy alone, the same way Event IDs do.
async function createSource(eventId, label) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const { rows } = await db.query(
        `INSERT INTO event_sources (event_id, label, ingest_name, stream_key)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [eventId, label, newSourceIngestName(eventId), newStreamKey()]
      );
      return rows[0];
    } catch (error) {
      if (error.code !== UNIQUE_VIOLATION) throw error;
    }
  }
  return null;
}

// Resolves the feed an encoder is publishing to, with its event joined on.
// Removed sources resolve to null so a retired camera's key stops working.
async function findByIngestName(ingestName) {
  const { rows } = await db.query(
    `SELECT s.*, e.publisher_id, e.state AS event_state, e.terminated,
            p.banned AS publisher_banned
       FROM event_sources s
       JOIN events e ON e.event_id = s.event_id
       JOIN publishers p ON p.id = e.publisher_id
      WHERE s.ingest_name = $1 AND s.removed = FALSE`,
    [normalizeStreamName(ingestName)]
  );
  return rows[0] || null;
}

async function listForEvent(eventId) {
  const { rows } = await db.query(
    `SELECT * FROM event_sources
      WHERE event_id = $1 AND removed = FALSE
      ORDER BY is_primary DESC, created_at`,
    [eventId]
  );
  return rows;
}

// Public shape for an operator's camera list. `live` comes from Redis rather
// than a database column so a crashed API process cannot leave a feed looking
// permanently online.
function publicSource(row, { live = false, includeKey = false } = {}) {
  const base = {
    id: row.id,
    label: row.label,
    ingestName: row.ingest_name,
    isPrimary: row.is_primary,
    live,
    createdAt: row.created_at,
    lastLiveAt: row.last_live_at
  };

  // The stream key is what a cameraman types into their encoder, so the
  // operator-facing routes disclose it deliberately.
  return includeKey
    ? { ...base, streamKey: row.stream_key, ingest: process.env.MEDIA_PROVIDER === 'livekit' ? null : ingestEndpoints(row.ingest_name, row.stream_key), playback: live ? playbackUrls(row.ingest_name) : null }
    : base;
}

// Decorates a source list with current liveness in one Redis round trip.
async function withLiveness(eventId, rows, options = {}) {
  const liveIds = new Set(await redis.liveSourceIds(eventId));
  return rows.map((row) => publicSource(row, { ...options, live: liveIds.has(Number(row.id)) }));
}

module.exports = {
  createPrimarySource,
  createSource,
  findByIngestName,
  listForEvent,
  publicSource,
  withLiveness
};
