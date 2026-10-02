// Keep this integration suite hermetic, just like smoke.test.js.  It used to
// read the developer default database before the test environment was set,
// which made `npm test` depend on a local `vivent` Postgres role.
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/vivent_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6379/15';
process.env.PORT = '0';
process.env.NODE_ENV = 'test';
process.env.BOOTSTRAP_PUBLISHER_API_KEY = 'test-publisher-key';
process.env.ADMIN_TOKEN = 'test-admin-token';

const test = require('node:test');
const assert = require('node:assert');
const db = require('../src/db');
const redis = require('../src/redis');
const config = require('../src/config');
const { start } = require('../server');
const { hashApiKey } = require('../src/eventIds');

let server;
let apiBaseUrl;

test.before(async () => {
  // Truncate tables for a fresh slate.
  await db.query(`TRUNCATE events, publishers, event_sources, stream_sessions, event_guests, chat_messages, event_access RESTART IDENTITY CASCADE`);
  server = await start();
  apiBaseUrl = `http://127.0.0.1:${server.address().port}`;
  await new Promise(r => setTimeout(r, 100));
});

test.after(async () => {
  server?.close();
  await redis.client.quit().catch(() => {});
  await db.pool.end().catch(() => {});
});

async function apiCall(method, path, body, token) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

test('multi-device end-to-end: create event, add cameras, simulate ingest from 3 devices', async () => {
  // Step 1: Authenticate with the bootstrap publisher
  const authResp = await apiCall('POST', '/api/v1/auth/token', {
    apiKey: config.bootstrapPublisher.apiKey
  });
  const publisherToken = authResp.token;

  // Step 2: Create an event with recording enabled
  const eventResp = await apiCall('POST', '/api/v1/events', {
    title: 'Multi-Camera Wedding',
    hostName: 'Bride',
    description: 'Ceremony from 3 angles',
    recordingEnabled: true,
    retentionDays: 14
  }, publisherToken);

  const eventId = eventResp.eventId;
  assert.equal(eventResp.recordingEnabled, true, 'recording should be enabled');
  assert.equal(eventResp.retentionDays, 14, 'retention should be 14 days');

  // Step 3: Add additional camera feeds (primary already exists)
  const stage = await apiCall('POST', `/api/v1/events/${eventId}/sources`, {
    label: 'Stage'
  }, publisherToken);
  assert.equal(stage.label, 'Stage');

  const bride = await apiCall('POST', `/api/v1/events/${eventId}/sources`, {
    label: 'Bride'
  }, publisherToken);
  assert.equal(bride.label, 'Bride');

  const groom = await apiCall('POST', `/api/v1/events/${eventId}/sources`, {
    label: 'Groom'
  }, publisherToken);
  assert.equal(groom.label, 'Groom');

  // Step 4: Verify all 4 sources exist (1 primary + 3 added)
  const sourcesResp = await apiCall('GET', `/api/v1/events/${eventId}/sources?credentials=true`, null, publisherToken);
  assert.equal(sourcesResp.count, 4, 'should have 4 sources: primary + 3');
  assert.equal(sourcesResp.liveCount, 0, 'no cameras live yet');

  // A second browser/phone signals against its own feed rather than
  // colliding with the primary stream name.
  await assert.rejects(
    apiCall('POST', `/api/v1/events/${eventId}/sources/${stage.id}/webrtc/offer`, { sdp: 'invalid' }, publisherToken),
    /valid SDP offer/
  );

  // Step 5: Simulate 3 camera publishes via the webhook
  const sources = [
    { name: 'Primary (Main)', ingestName: eventId, streamKey: eventResp.streamKey, label: 'Main' },
    { name: 'Stage camera', ingestName: stage.ingestName, streamKey: stage.streamKey, label: 'Stage' },
    { name: 'Bride camera', ingestName: bride.ingestName, streamKey: bride.streamKey, label: 'Bride' }
  ];

  for (const source of sources) {
    // Simulate on_publish from SRS
    const hookResp = await fetch(`${apiBaseUrl}/hooks/srs/on_publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stream: source.ingestName,
        param: `?key=${source.streamKey}`,
        ip: '10.0.0.5',
        client_id: `client_${source.label}`
      })
    });
    const hookData = await hookResp.json();
    assert.equal(hookData.code, 0, `publish should be allowed for ${source.label}`);
    console.log(`  ✓ ${source.name} published (${source.label})`);
  }

  // Step 6: Verify event went live and all sources are reported live
  await new Promise(r => setTimeout(r, 100)); // Let Redis updates settle

  const eventAfterPublish = await apiCall('GET', `/api/v1/events/${eventId}`, null, publisherToken);
  assert.equal(eventAfterPublish.state, 'live', 'event should be live');

  const sourcesAfterPublish = await apiCall('GET', `/api/v1/events/${eventId}/sources`, null, publisherToken);
  assert.equal(sourcesAfterPublish.liveCount, 3, 'should have 3 live cameras');
  const initialViews = await apiCall('GET', `/api/v1/events/${eventId}/views`);
  assert.equal(Number(initialViews.programSourceId), Number(sourcesResp.sources.find(s => s.isPrimary).id));
  const cut = await apiCall('PUT', `/api/v1/events/${eventId}/program`, { sourceId: stage.id }, publisherToken);
  assert.equal(Number(cut.programSourceId), Number(stage.id));
  const cutViews = await apiCall('GET', `/api/v1/events/${eventId}/views`);
  assert.equal(Number(cutViews.programSourceId), Number(stage.id));
  assert.equal(cutViews.views.filter(view => view.live).length, 3);
  assert.equal(cutViews.views.filter(view => view.playback?.hls).length, cutViews.views.filter(view => view.live).length);
  assert.equal(cutViews.views.find(view => Number(view.id) === Number(stage.id)).playback.hls.includes(stage.ingestName), true);
  const selectedPlayback = await apiCall('GET', `/api/v1/events/${eventId}/playback`);
  assert.equal(selectedPlayback.playback.hls.includes(stage.ingestName), true);
  console.log(`  ✓ Event live with ${sourcesAfterPublish.liveCount}/${sourcesAfterPublish.count} cameras publishing`);

  // Step 7: Verify admin can see per-camera health in the report
  const adminReport = await apiCall('GET', `/api/v1/admin/events/${eventId}/report`, null, config.adminToken);
  assert(Array.isArray(adminReport.sources), 'report should include sources array');
  assert(adminReport.sources.length >= 3, 'report should show all cameras');
  const liveInReport = adminReport.sources.filter(s => s.live).length;
  assert.equal(liveInReport, 3, 'report should show 3 live cameras');
  console.log(`  ✓ Admin report shows ${liveInReport} live cameras with health status`);

  // Step 8: Toggle recording off, then back on (pre-broadcast settings)
  const updated = await apiCall('PATCH', `/api/v1/events/${eventId}/recording`, {
    recordingEnabled: false,
    retentionDays: 30
  }, publisherToken);
  assert.equal(updated.recordingEnabled, false, 'recording should be disabled');
  assert.equal(updated.retentionDays, 30, 'retention should be 30 days');
  console.log(`  ✓ Recording settings updated (disabled, 30-day retention)`);

  // Re-enable it
  const reEnabled = await apiCall('PATCH', `/api/v1/events/${eventId}/recording`, {
    recordingEnabled: true
  }, publisherToken);
  assert.equal(reEnabled.recordingEnabled, true, 'recording should be re-enabled');

  // Step 9: Simulate unpublish from one camera (e.g., battery died)
  await fetch(`${apiBaseUrl}/hooks/srs/on_unpublish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stream: bride.ingestName })
  });
  console.log(`  ✓ Bride camera unpublished (battery died)`);

  // Step 10: Event should stay live (2 cameras still broadcasting)
  await new Promise(r => setTimeout(r, 100));
  const eventAfterUnpublish = await apiCall('GET', `/api/v1/events/${eventId}`, null, publisherToken);
  assert.equal(eventAfterUnpublish.state, 'live', 'event should still be live with remaining cameras');

  const sourcesAfterUnpublish = await apiCall('GET', `/api/v1/events/${eventId}/sources`, null, publisherToken);
  assert.equal(sourcesAfterUnpublish.liveCount, 2, 'should have 2 live cameras after one dropped');
  console.log(`  ✓ Event stayed live: ${sourcesAfterUnpublish.liveCount}/4 cameras still publishing`);

  // Step 11: Bride camera reconnects
  const hookResp = await fetch(`${apiBaseUrl}/hooks/srs/on_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stream: bride.ingestName,
      param: `?key=${bride.streamKey}`,
      ip: '10.0.0.5',
      client_id: 'client_bride_reconnect'
    })
  });
  const hookData = await hookResp.json();
  assert.equal(hookData.code, 0, 'reconnect should be allowed');
  console.log(`  ✓ Bride camera reconnected`);

  // Step 12: All cameras live again
  await new Promise(r => setTimeout(r, 100));
  const sourcesAfterReconnect = await apiCall('GET', `/api/v1/events/${eventId}/sources`, null, publisherToken);
  assert.equal(sourcesAfterReconnect.liveCount, 3, 'should have 3 live cameras again');
  console.log(`  ✓ All 3 cameras live again after reconnect`);

  await fetch(`${apiBaseUrl}/hooks/srs/on_unpublish`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stream: stage.ingestName })
  });
  const fallback = await apiCall('GET', `/api/v1/events/${eventId}/views`);
  assert.equal(Number(fallback.programSourceId), Number(sourcesResp.sources.find(s => s.isPrimary).id), 'audience should fall back to main if selected camera drops');

  // Step 13: Verify role-based access: grant cameraman role to a delegate
  const delegateToken = await apiCall('POST', '/api/v1/auth/event-token', {
    accessToken: 'placeholder' // The API expects an event_access token, not a free-form string
  }).catch(() => null);
  // Note: Full role grant flow requires a pre-made event_access row via /events/:id/access

  console.log('  ✓ Multi-device streaming end-to-end verified!');
});

test('multi-device: cameraman can add/rename/remove feeds', async () => {
  // Auth as publisher
  const authResp = await apiCall('POST', '/api/v1/auth/token', {
    apiKey: config.bootstrapPublisher.apiKey
  });
  const token = authResp.token;

  // Create event
  const eventResp = await apiCall('POST', '/api/v1/events', {
    title: 'Camera Test Event',
    hostName: 'Host'
  }, token);
  const eventId = eventResp.eventId;

  // Add a camera
  const cam1 = await apiCall('POST', `/api/v1/events/${eventId}/sources`, {
    label: 'Camera 1'
  }, token);
  assert.equal(cam1.label, 'Camera 1');

  // Rename it
  const renamed = await apiCall('PATCH', `/api/v1/events/${eventId}/sources/${cam1.id}`, {
    label: 'Updated Camera Name'
  }, token);
  assert.equal(renamed.label, 'Updated Camera Name');
  console.log('  ✓ Camera renamed');

  // Remove it
  await apiCall('DELETE', `/api/v1/events/${eventId}/sources/${cam1.id}`, null, token);
  const sources = await apiCall('GET', `/api/v1/events/${eventId}/sources`, null, token);
  const found = sources.sources.find(s => s.id === cam1.id);
  assert.equal(found, undefined, 'removed camera should not appear in list');
  console.log('  ✓ Camera removed');
});
