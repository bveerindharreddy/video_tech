const express = require('express');
const db = require('../db');
const redis = require('../redis');
const asyncHandler = require('../asyncHandler');
const { requireEventPermission } = require('../auth');
const { PERMISSIONS } = require('../permissions');
const sources = require('../sources');
const { cleanString, SHORT_MAX } = require('../validate');
const { sourceManageLimiter } = require('../rateLimit');
const { publishOffer } = require('../webrtc');

// Mounted at /api/v1/events/:eventId/sources with mergeParams.
//
// Camera feeds are the operator's working surface, so this is gated on
// MANAGE_STREAM -- the host and any authorized cameraman/co-host reach it,
// a photographer or chat moderator does not.
const router = express.Router({ mergeParams: true });

router.use(requireEventPermission(PERMISSIONS.MANAGE_STREAM), sourceManageLimiter);

async function findSource(eventId, sourceId) {
  const { rows } = await db.query(
    'SELECT * FROM event_sources WHERE id = $1 AND event_id = $2 AND removed = FALSE',
    [sourceId, eventId]
  );
  return rows[0] || null;
}

// Adds a camera and returns the endpoints its operator points an encoder at.
// The label is what the production team sees -- Stage, Bride, Groom, Entrance.
router.post('/', asyncHandler(async (req, res) => {
  const { event } = req;

  const labelCheck = cleanString(req.body?.label, { fieldName: 'label', max: SHORT_MAX });
  if (labelCheck.error) {
    return res.status(400).json({ error: labelCheck.error });
  }

  const source = await sources.createSource(event.event_id, labelCheck.value);
  if (!source) {
    return res.status(503).json({ error: 'Could not allocate a unique ingest name, retry' });
  }

  return res.status(201).json(sources.publicSource(source, { includeKey: true }));
}));

// The operator's feed list: what cameras exist and which are feeding right
// now. This is the data a switcher UI polls (Phase 4).
router.get('/', asyncHandler(async (req, res) => {
  const { event } = req;
  const rows = await sources.listForEvent(event.event_id);
  const includeKey = req.query.credentials === 'true';

  const list = await sources.withLiveness(event.event_id, rows, { includeKey });
  return res.json({
    sources: list,
    count: list.length,
    liveCount: list.filter((source) => source.live).length
  });
}));

// Each browser/phone publishes to its own feed. This prevents multiple camera
// devices from colliding on the event's primary WebRTC stream name.
router.post('/:sourceId/webrtc/offer', asyncHandler(async (req, res) => {
  const source = await findSource(req.event.event_id, req.params.sourceId);
  if (!source) return res.status(404).json({ error: 'Camera feed not found' });
  if (req.event.terminated) return res.status(409).json({ error: 'Event was terminated by an operator' });
  if (req.event.state === 'ended') return res.status(409).json({ error: 'Event has already ended' });
  return publishOffer(res, { ingestName: source.ingest_name, streamKey: source.stream_key, sdp: req.body?.sdp });
}));

// Renaming is safe mid-event: ingest names are random suffixes, never derived
// from the label, so an encoder already pointed at this feed keeps working.
router.patch('/:sourceId', asyncHandler(async (req, res) => {
  const { event } = req;

  const labelCheck = cleanString(req.body?.label, { fieldName: 'label', max: SHORT_MAX });
  if (labelCheck.error) {
    return res.status(400).json({ error: labelCheck.error });
  }

  const { rows } = await db.query(
    `UPDATE event_sources SET label = $3
      WHERE id = $1 AND event_id = $2 AND removed = FALSE RETURNING *`,
    [req.params.sourceId, event.event_id, labelCheck.value]
  );
  if (!rows[0]) {
    return res.status(404).json({ error: 'Camera feed not found' });
  }

  const liveIds = await redis.liveSourceIds(event.event_id);
  return res.json(
    sources.publicSource(rows[0], { live: liveIds.includes(Number(rows[0].id)) })
  );
}));

// Retires a camera: its key stops authorizing ingest immediately. The primary
// feed cannot be removed -- it is the stream the Event ID itself carries, and
// dropping it would orphan every guest's playback URL.
router.delete('/:sourceId', asyncHandler(async (req, res) => {
  const { event } = req;

  const source = await findSource(event.event_id, req.params.sourceId);
  if (!source) {
    return res.status(404).json({ error: 'Camera feed not found' });
  }
  if (source.is_primary) {
    return res.status(409).json({ error: 'The primary feed cannot be removed' });
  }

  await db.query('UPDATE event_sources SET removed = TRUE WHERE id = $1', [source.id]);
  await redis.markSourceOffline(event.event_id, source.id);

  return res.json({ removed: true, id: source.id, label: source.label });
}));

module.exports = router;
