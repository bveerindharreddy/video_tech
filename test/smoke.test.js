// End-to-end walk of the celebration lifecycle against a real Postgres and
// Redis. Run with: npm test (see the README for the prerequisites).
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/vivent_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6379/15';
process.env.PORT = '0';
process.env.NODE_ENV = 'test';
process.env.BOOTSTRAP_PUBLISHER_API_KEY = 'test-publisher-key';
process.env.ADMIN_TOKEN = 'test-admin-token';

const test = require('node:test');
const assert = require('node:assert/strict');

const { start } = require('../server');
const db = require('../src/db');
const redis = require('../src/redis');
const { hashApiKey } = require('../src/eventIds');

let baseUrl;
let server;
let publisherToken;
let event;

const api = async (path, options = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  return { status: response.status, body: await response.json() };
};

const asPublisher = (extra = {}) => ({ Authorization: `Bearer ${publisherToken}`, ...extra });
const asAdmin = () => ({ Authorization: 'Bearer test-admin-token' });

test.before(async () => {
  server = await start();
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  await db.query(
    `TRUNCATE viewer_events, stream_sessions, chat_messages, chat_participants,
              event_guests, event_access, event_sources, events, admin_actions
              RESTART IDENTITY CASCADE`
  );
  // start() just seeded (or reused) the bootstrap publisher via
  // ON CONFLICT DO NOTHING. Drop any *other* publisher row here so a
  // leftover/banned publisher from a prior interrupted run can never
  // poison the "SELECT id FROM publishers LIMIT 1" lookup the ban test
  // relies on -- this table isn't truncated above because wiping it
  // would also delete the bootstrap publisher start() just created.
  await db.query('DELETE FROM publishers WHERE api_key_hash <> $1', [
    hashApiKey(process.env.BOOTSTRAP_PUBLISHER_API_KEY)
  ]);
  // Also clear a stale ban on the surviving bootstrap publisher itself, in
  // case a prior run's ban test failed before it could unban.
  await db.query(
    `UPDATE publishers SET banned = FALSE, banned_reason = NULL
      WHERE api_key_hash = $1 AND banned`,
    [hashApiKey(process.env.BOOTSTRAP_PUBLISHER_API_KEY)]
  );
  await redis.client.flushDb();
});

test.after(async () => {
  server.close();
  await redis.client.quit();
  await db.pool.end();
});

test('health reports both dependencies up', async () => {
  const { status, body } = await api('/health');
  assert.equal(status, 200);
  assert.equal(body.checks.postgres, 'up');
  assert.equal(body.checks.redis, 'up');
});

test('publisher exchanges its API key for a JWT', async () => {
  const bad = await api('/api/v1/auth/token', {
    method: 'POST',
    body: JSON.stringify({ apiKey: 'wrong-key' })
  });
  assert.equal(bad.status, 401);

  const { status, body } = await api('/api/v1/auth/token', {
    method: 'POST',
    body: JSON.stringify({ apiKey: 'test-publisher-key' })
  });
  assert.equal(status, 200);
  assert.ok(body.token);
  publisherToken = body.token;
});

test('creating an invitation mints a unique Event ID and ingest endpoints', async () => {
  const unauthorized = await api('/api/v1/events', {
    method: 'POST',
    body: JSON.stringify({ title: 'No auth', hostName: 'Nobody' })
  });
  assert.equal(unauthorized.status, 401);

  const { status, body } = await api('/api/v1/events', {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({
      title: "Priya & Arjun's Wedding",
      hostName: 'Priya',
      description: 'Mandap ceremony',
      scheduledFor: '2026-09-01T10:00:00.000Z'
    })
  });

  assert.equal(status, 201);
  assert.match(body.eventId, /^EV-[0-9A-HJKMNP-TV-Z]{6}-[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(body.state, 'scheduled');
  assert.ok(body.ingest.rtmp.combined.includes(body.eventId));
  assert.ok(body.ingest.srt.streamId.includes(body.streamKey));
  event = body;
});

test('Event IDs do not repeat across a burst of invitations', async () => {
  const created = await Promise.all(
    Array.from({ length: 40 }, (unused, index) =>
      api('/api/v1/events', {
        method: 'POST',
        headers: asPublisher(),
        body: JSON.stringify({ title: `Event ${index}`, hostName: 'Host' })
      })
    )
  );

  const ids = created.map((result) => result.body.eventId);
  assert.equal(created.filter((result) => result.status === 201).length, 40);
  assert.equal(new Set(ids).size, 40);
});

test('guests find the event by pasting its Event ID', async () => {
  const { body } = await api(`/api/v1/events?q=${event.eventId}`);
  assert.equal(body.events[0].eventId, event.eventId);

  const byName = await api('/api/v1/events?q=Priya');
  assert.ok(byName.body.events.some((item) => item.eventId === event.eventId));
});

test('stream keys stay off the public event payload', async () => {
  const { body } = await api(`/api/v1/events/${event.eventId}`);
  assert.equal(body.streamKey, undefined);
  assert.equal(body.state, 'scheduled');
});

test('Start Event arms the event for ingest', async () => {
  const { status, body } = await api(`/api/v1/events/${event.eventId}/start`, {
    method: 'POST',
    headers: asPublisher()
  });
  assert.equal(status, 200);
  assert.equal(body.state, 'starting');
});

test('a publisher can list only their own events via /mine', async () => {
  const { status, body } = await api('/api/v1/events/mine', { headers: asPublisher() });
  assert.equal(status, 200);
  assert.ok(body.events.some((item) => item.eventId === event.eventId));
  assert.ok(body.count >= 41, 'the seeded event plus the 40-event uniqueness burst');

  const noAuth = await api('/api/v1/events/mine');
  assert.equal(noAuth.status, 401);
});

test('the WebRTC offer proxy requires auth, validates the SDP, and fails cleanly with no media server', async () => {
  const noAuth = await api(`/api/v1/events/${event.eventId}/webrtc/offer`, {
    method: 'POST',
    body: JSON.stringify({ sdp: 'v=0\r\n' })
  });
  assert.equal(noAuth.status, 401);

  const missingSdp = await api(`/api/v1/events/${event.eventId}/webrtc/offer`, {
    method: 'POST', headers: asPublisher(), body: JSON.stringify({})
  });
  assert.equal(missingSdp.status, 400);

  const malformedSdp = await api(`/api/v1/events/${event.eventId}/webrtc/offer`, {
    method: 'POST', headers: asPublisher(), body: JSON.stringify({ sdp: 'not an sdp offer' })
  });
  assert.equal(malformedSdp.status, 400);

  // No SRS container in the test environment: the proxy must report a clean
  // 502 instead of crashing or hanging so the app can show a real error.
  const unreachable = await api(`/api/v1/events/${event.eventId}/webrtc/offer`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' })
  });
  assert.equal(unreachable.status, 502);
});

test('ingest is rejected without the right stream key', async () => {
  const { body } = await api('/hooks/srs/on_publish', {
    method: 'POST',
    body: JSON.stringify({
      action: 'on_publish', client_id: '900', ip: '10.0.0.9',
      app: 'live', stream: event.eventId, param: '?key=not-the-key'
    })
  });
  assert.equal(body.code, 1);

  const unknown = await api('/hooks/srs/on_publish', {
    method: 'POST',
    body: JSON.stringify({ stream: 'EV-000000-00000000', param: `?key=${event.streamKey}` })
  });
  assert.equal(unknown.code ?? unknown.body.code, 1);
});

test('a valid RTMP publish takes the event live', async () => {
  const { body } = await api('/hooks/srs/on_publish', {
    method: 'POST',
    body: JSON.stringify({
      action: 'on_publish', client_id: '901', ip: '10.0.0.9',
      app: 'live', stream: event.eventId, param: `?key=${event.streamKey}`
    })
  });
  assert.equal(body.code, 0);

  const state = await api(`/api/v1/events/${event.eventId}`);
  assert.equal(state.body.state, 'live');
});

test('an SRT publish is recorded with the right protocol', async () => {
  const srtEvent = await api('/api/v1/events', {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ title: 'ATEM Mini feed', hostName: 'Studio' })
  });

  const { body } = await api('/hooks/srs/on_publish', {
    method: 'POST',
    body: JSON.stringify({
      client_id: '902', ip: '10.0.0.10', app: 'live',
      stream: srtEvent.body.eventId,
      param: `?m=publish&key=${srtEvent.body.streamKey}`
    })
  });
  assert.equal(body.code, 0);

  const { rows } = await db.query(
    'SELECT protocol FROM stream_sessions WHERE event_id = $1',
    [srtEvent.body.eventId]
  );
  assert.equal(rows[0].protocol, 'srt');
});

test('joining counts a viewer and returns playback URLs', async () => {
  const first = await api(`/api/v1/events/${event.eventId}/join`, { method: 'POST', body: '{}' });
  assert.equal(first.status, 200);
  assert.ok(first.body.playback.hls.endsWith(`/live/${event.eventId}.m3u8`));
  assert.equal(first.body.viewers, 1);

  const second = await api(`/api/v1/events/${event.eventId}/join`, { method: 'POST', body: '{}' });
  assert.equal(second.body.viewers, 2);

  const left = await api(`/api/v1/events/${event.eventId}/leave`, {
    method: 'POST',
    body: JSON.stringify({ viewerId: second.body.viewerId })
  });
  assert.equal(left.body.viewers, 1);
});

test('admin overview reflects live state and concurrency', async () => {
  const denied = await api('/api/v1/admin/overview');
  assert.equal(denied.status, 401);

  const { body } = await api('/api/v1/admin/overview', { headers: asAdmin() });
  assert.equal(body.events.live, 2);
  assert.equal(body.concurrentViewers, 1);
  assert.ok(body.liveEventIds.includes(event.eventId));
});

test('an encoder dropout leaves the event resumable rather than ended', async () => {
  await api('/hooks/srs/on_unpublish', {
    method: 'POST',
    body: JSON.stringify({ stream: event.eventId })
  });

  const state = await api(`/api/v1/events/${event.eventId}`);
  assert.equal(state.body.state, 'starting');

  const republish = await api('/hooks/srs/on_publish', {
    method: 'POST',
    body: JSON.stringify({
      client_id: '903', app: 'live', stream: event.eventId, param: `?key=${event.streamKey}`
    })
  });
  assert.equal(republish.body.code, 0);
  assert.equal((await api(`/api/v1/events/${event.eventId}`)).body.state, 'live');
});

test('the post-event report aggregates sessions and audience', async () => {
  const { body } = await api(`/api/v1/admin/events/${event.eventId}/report`, { headers: asAdmin() });

  assert.equal(body.event.eventId, event.eventId);
  assert.equal(body.sessions.length, 2, 'original publish plus the reconnect');
  assert.equal(body.audience.joins, 2);
  assert.equal(body.audience.leaves, 1);
  assert.equal(body.audience.uniqueViewers, 2);
  assert.ok(body.bandwidth.estimatedEgressGb >= 0);
});

test('guest list: host invites a guest, guest RSVPs by token, no login involved', async () => {
  const unauthorized = await api(`/api/v1/events/${event.eventId}/guests`, {
    method: 'POST',
    body: JSON.stringify({ name: 'Rahul' })
  });
  assert.equal(unauthorized.status, 401);

  const invited = await api(`/api/v1/events/${event.eventId}/guests`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ name: 'Rahul', contact: 'rahul@example.com', partySize: 2 })
  });
  assert.equal(invited.status, 201);
  assert.equal(invited.body.rsvpStatus, 'pending');
  assert.ok(invited.body.inviteToken.startsWith('gt_'));
  const { inviteToken } = invited.body;

  // The invite link a guest opens before answering -- no auth required.
  const preview = await api(`/api/v1/rsvp/${inviteToken}`);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.guestName, 'Rahul');
  assert.equal(preview.body.event.title, event.title);
  assert.equal(preview.body.rsvpStatus, 'pending');

  const badStatus = await api(`/api/v1/rsvp/${inviteToken}`, {
    method: 'POST',
    body: JSON.stringify({ status: 'nope' })
  });
  assert.equal(badStatus.status, 400);

  const responded = await api(`/api/v1/rsvp/${inviteToken}`, {
    method: 'POST',
    body: JSON.stringify({ status: 'yes', note: 'Bringing my partner' })
  });
  assert.equal(responded.status, 200);
  assert.equal(responded.body.rsvpStatus, 'yes');
  assert.ok(responded.body.respondedAt);

  const unknownToken = await api('/api/v1/rsvp/gt_doesnotexist');
  assert.equal(unknownToken.status, 404);

  const list = await api(`/api/v1/events/${event.eventId}/guests`, { headers: asPublisher() });
  assert.equal(list.body.count, 1);
  assert.equal(list.body.summary.yes, 1);
  assert.equal(list.body.attendeeSummary.yes, 2);

  const otherPublisherView = await api(`/api/v1/events/${event.eventId}/guests`, {
    headers: { Authorization: 'Bearer not-a-real-token' }
  });
  assert.equal(otherPublisherView.status, 401);
});

test('event chat: guest joins with the shared viewerId, posts, host moderates', async () => {
  const noName = await api(`/api/v1/events/${event.eventId}/chat/join`, {
    method: 'POST', body: JSON.stringify({})
  });
  assert.equal(noName.status, 400);

  const guestJoin = await api(`/api/v1/events/${event.eventId}/chat/join`, {
    method: 'POST',
    body: JSON.stringify({ displayName: 'Rahul' })
  });
  assert.equal(guestJoin.status, 201);
  assert.equal(guestJoin.body.role, 'guest');
  const guestViewerId = guestJoin.body.viewerId;

  // A publisher token belonging to the event owner is recognized as the host
  // automatically, no displayName required.
  const hostJoin = await api(`/api/v1/events/${event.eventId}/chat/join`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({})
  });
  assert.equal(hostJoin.status, 201);
  assert.equal(hostJoin.body.role, 'host');
  assert.equal(hostJoin.body.displayName, event.hostName);

  const posted = await api(`/api/v1/events/${event.eventId}/chat/messages`, {
    method: 'POST',
    body: JSON.stringify({ viewerId: guestViewerId, body: 'Congratulations!!' })
  });
  assert.equal(posted.status, 201);
  assert.equal(posted.body.author.displayName, 'Rahul');
  const messageId = posted.body.id;

  const strangerPost = await api(`/api/v1/events/${event.eventId}/chat/messages`, {
    method: 'POST',
    body: JSON.stringify({ viewerId: 'vw_never_joined', body: 'hi' })
  });
  assert.equal(strangerPost.status, 403);

  const messages = await api(`/api/v1/events/${event.eventId}/chat/messages`);
  assert.equal(messages.body.count, 1);
  assert.equal(messages.body.messages[0].id, messageId);
  assert.equal(messages.body.messages[0].author.viewerId, undefined, 'public messages must never reveal posting credentials');
  assert.equal((await api(`/api/v1/events/${event.eventId}/chat/messages?limit=-1`)).status, 400);
  assert.equal((await api(`/api/v1/events/${event.eventId}/chat/messages?after=1.5`)).status, 400);
  assert.equal((await api(`/api/v1/events/${event.eventId}/chat/messages?latest=true&limit=1`)).body.messages[0].id, messageId);

  const pin = await api(`/api/v1/events/${event.eventId}/chat/messages/${messageId}/pin`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ pinned: true })
  });
  assert.equal(pin.status, 200);
  assert.equal(pin.body.pinned, true);

  const mute = await api(`/api/v1/events/${event.eventId}/chat/participants/${guestJoin.body.id}/mute`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ muted: true })
  });
  assert.equal(mute.status, 200);
  assert.equal(mute.body.muted, true);

  const blockedPost = await api(`/api/v1/events/${event.eventId}/chat/messages`, {
    method: 'POST',
    body: JSON.stringify({ viewerId: guestViewerId, body: 'still there?' })
  });
  assert.equal(blockedPost.status, 403);

  const deleted = await api(`/api/v1/events/${event.eventId}/chat/messages/${messageId}`, {
    method: 'DELETE',
    headers: asPublisher()
  });
  assert.equal(deleted.status, 200);

  const afterDelete = await api(`/api/v1/events/${event.eventId}/chat/messages`);
  assert.equal(afterDelete.body.count, 0, 'deleted messages are excluded');

  const participants = await api(`/api/v1/events/${event.eventId}/chat/participants`, {
    headers: asPublisher()
  });
  assert.equal(participants.body.count, 2);
});

test('a cameraman runs the stream on the host behalf without owning the event', async () => {
  const badRole = await api(`/api/v1/events/${event.eventId}/access`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ role: 'owner', label: 'Nice try' })
  });
  assert.equal(badRole.status, 400);

  const granted = await api(`/api/v1/events/${event.eventId}/access`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ role: 'operator', label: 'Ravi (wedding videographer)' })
  });
  assert.equal(granted.status, 201);
  assert.deepEqual(granted.body.permissions, ['manage_stream']);
  // The raw token is disclosed exactly once, at grant time.
  assert.ok(granted.body.accessToken.startsWith('ea_'));

  const exchanged = await api('/api/v1/auth/event-token', {
    method: 'POST',
    body: JSON.stringify({ accessToken: granted.body.accessToken })
  });
  assert.equal(exchanged.status, 200);
  assert.equal(exchanged.body.role, 'operator');
  assert.equal(exchanged.body.eventId, event.eventId);
  const asOperator = () => ({ Authorization: `Bearer ${exchanged.body.token}` });

  // The whole point: the operator can read ingest credentials and drive the
  // broadcast, on an event they do not own.
  const credentials = await api(`/api/v1/events/${event.eventId}/credentials`, {
    headers: asOperator()
  });
  assert.equal(credentials.status, 200);
  assert.equal(credentials.body.streamKey, event.streamKey);

  // ...but an operator holds only manage_stream: the guest list and chat
  // moderation stay closed to them.
  const guests = await api(`/api/v1/events/${event.eventId}/guests`, { headers: asOperator() });
  assert.equal(guests.status, 403);
  assert.equal(guests.body.requiredPermission, 'manage_guests');

  const participants = await api(`/api/v1/events/${event.eventId}/chat/participants`, {
    headers: asOperator()
  });
  assert.equal(participants.status, 403);

  // A delegate can never widen access -- only the owning host can.
  const escalation = await api(`/api/v1/events/${event.eventId}/access`, {
    method: 'POST',
    headers: asOperator(),
    body: JSON.stringify({ role: 'co_host', label: 'Myself, promoted' })
  });
  assert.equal(escalation.status, 403);

  // Nor can the token reach a different event.
  const otherEvent = await api('/api/v1/events', {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ title: 'Someone else party', hostName: 'Other' })
  });
  const crossEvent = await api(`/api/v1/events/${otherEvent.body.eventId}/credentials`, {
    headers: asOperator()
  });
  assert.equal(crossEvent.status, 403);

  // Revoking bites immediately, not when the JWT expires.
  const revoked = await api(`/api/v1/events/${event.eventId}/access/${granted.body.id}/revoke`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ reason: 'Shoot finished' })
  });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.revoked, true);

  const afterRevoke = await api(`/api/v1/events/${event.eventId}/credentials`, {
    headers: asOperator()
  });
  assert.equal(afterRevoke.status, 403);

  const reExchange = await api('/api/v1/auth/event-token', {
    method: 'POST',
    body: JSON.stringify({ accessToken: granted.body.accessToken })
  });
  assert.equal(reExchange.status, 401);
});

test('a co-host moderates chat and manages guests, but cannot grant access', async () => {
  const granted = await api(`/api/v1/events/${event.eventId}/access`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ role: 'co_host', label: 'Aunt Meera' })
  });
  assert.equal(granted.status, 201);

  const exchanged = await api('/api/v1/auth/event-token', {
    method: 'POST',
    body: JSON.stringify({ accessToken: granted.body.accessToken })
  });
  const asCoHost = () => ({ Authorization: `Bearer ${exchanged.body.token}` });

  const guests = await api(`/api/v1/events/${event.eventId}/guests`, { headers: asCoHost() });
  assert.equal(guests.status, 200);

  const invited = await api(`/api/v1/events/${event.eventId}/guests`, {
    method: 'POST',
    headers: asCoHost(),
    body: JSON.stringify({ name: 'Invited by the co-host' })
  });
  assert.equal(invited.status, 201);

  const participants = await api(`/api/v1/events/${event.eventId}/chat/participants`, {
    headers: asCoHost()
  });
  assert.equal(participants.status, 200);

  const escalation = await api(`/api/v1/events/${event.eventId}/access`, {
    method: 'POST',
    headers: asCoHost(),
    body: JSON.stringify({ role: 'operator', label: 'A friend' })
  });
  assert.equal(escalation.status, 403);

  const listed = await api(`/api/v1/events/${event.eventId}/access`, { headers: asPublisher() });
  assert.equal(listed.body.count, 2, 'the revoked operator plus this co-host');
  assert.ok(listed.body.access.every((grant) => grant.accessToken === undefined),
    'listing never re-discloses tokens');
});

test('a photographer cannot touch the livestream', async () => {
  const granted = await api(`/api/v1/events/${event.eventId}/access`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ role: 'photographer', label: 'Studio Lens' })
  });
  const exchanged = await api('/api/v1/auth/event-token', {
    method: 'POST',
    body: JSON.stringify({ accessToken: granted.body.accessToken })
  });
  const asPhotographer = () => ({ Authorization: `Bearer ${exchanged.body.token}` });

  assert.deepEqual(exchanged.body.permissions, ['contribute_media']);

  const credentials = await api(`/api/v1/events/${event.eventId}/credentials`, {
    headers: asPhotographer()
  });
  assert.equal(credentials.status, 403);

  const end = await api(`/api/v1/events/${event.eventId}/end`, {
    method: 'POST',
    headers: asPhotographer()
  });
  assert.equal(end.status, 403);
});

test('a multi-camera event ingests several named feeds at once', async () => {
  const created = await api('/api/v1/events', {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ title: 'Multi-camera wedding', hostName: 'Studio' })
  });
  const multi = created.body;

  // Every event starts with exactly one feed, and its ingest name is the
  // Event ID itself -- the endpoint hosts have always used.
  const initial = await api(`/api/v1/events/${multi.eventId}/sources`, { headers: asPublisher() });
  assert.equal(initial.body.count, 1);
  assert.equal(initial.body.sources[0].isPrimary, true);
  assert.equal(initial.body.sources[0].ingestName, multi.eventId);
  assert.equal(initial.body.sources[0].live, false);

  const stage = await api(`/api/v1/events/${multi.eventId}/sources`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ label: 'Stage' })
  });
  assert.equal(stage.status, 201);
  assert.equal(stage.body.isPrimary, false);
  assert.notEqual(stage.body.ingestName, multi.eventId, 'a second camera gets its own stream name');
  assert.notEqual(stage.body.streamKey, multi.streamKey, 'and its own key');
  assert.ok(stage.body.ingest.rtmp.combined.includes(stage.body.ingestName));

  const bride = await api(`/api/v1/events/${multi.eventId}/sources`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ label: 'Bride' })
  });
  assert.equal(bride.status, 201);

  // A camera's key only authorizes its own feed.
  const wrongKey = await api('/hooks/srs/on_publish', {
    method: 'POST',
    body: JSON.stringify({ stream: stage.body.ingestName, param: `?key=${multi.streamKey}` })
  });
  assert.equal(wrongKey.body.code, 1);

  const publish = (ingestName, key, clientId) =>
    api('/hooks/srs/on_publish', {
      method: 'POST',
      body: JSON.stringify({
        client_id: clientId, ip: '10.0.0.20', app: 'live', stream: ingestName, param: `?key=${key}`
      })
    });

  assert.equal((await publish(multi.eventId, multi.streamKey, '910')).body.code, 0);
  assert.equal((await publish(stage.body.ingestName, stage.body.streamKey, '911')).body.code, 0);
  assert.equal((await publish(bride.body.ingestName, bride.body.streamKey, '912')).body.code, 0);

  const allLive = await api(`/api/v1/events/${multi.eventId}/sources`, { headers: asPublisher() });
  assert.equal(allLive.body.liveCount, 3, 'three cameras feeding one event');
  assert.equal((await api(`/api/v1/events/${multi.eventId}`)).body.state, 'live');

  const guestViews = await api(`/api/v1/events/${multi.eventId}/views`);
  assert.equal(guestViews.status, 200);
  assert.equal(guestViews.body.views.length, 3, 'guest can see camera status');
  assert.equal(guestViews.body.views.every((view) => view.live), true);
  assert.equal(guestViews.body.views.filter((view) => view.playback?.hls).length, guestViews.body.views.filter(view => view.live).length, 'all live feeds have viewer-grid playback URLs');
  assert.equal(
    JSON.stringify(guestViews.body).includes('streamKey'),
    false,
    'public camera metadata never leaks ingest credentials'
  );

  // The point of the whole phase: losing one camera mid-ceremony must not
  // interrupt the event.
  await api('/hooks/srs/on_unpublish', {
    method: 'POST',
    body: JSON.stringify({ stream: stage.body.ingestName })
  });

  const afterDrop = await api(`/api/v1/events/${multi.eventId}`);
  assert.equal(afterDrop.body.state, 'live', 'a dropped camera does not end the event');

  const remaining = await api(`/api/v1/events/${multi.eventId}/sources`, { headers: asPublisher() });
  assert.equal(remaining.body.liveCount, 2);
  assert.equal(remaining.body.sources.find((s) => s.label === 'Stage').live, false);

  // Only when the last feed goes does the event fall back to 'starting'.
  await api('/hooks/srs/on_unpublish', {
    method: 'POST', body: JSON.stringify({ stream: bride.body.ingestName })
  });
  assert.equal((await api(`/api/v1/events/${multi.eventId}`)).body.state, 'live');

  await api('/hooks/srs/on_unpublish', {
    method: 'POST', body: JSON.stringify({ stream: multi.eventId })
  });
  assert.equal((await api(`/api/v1/events/${multi.eventId}`)).body.state, 'starting');

  // Each feed's connection is attributed to its own camera.
  const { rows } = await db.query(
    `SELECT s.label, COUNT(ss.id)::int AS sessions
       FROM event_sources s LEFT JOIN stream_sessions ss ON ss.source_id = s.id
      WHERE s.event_id = $1 GROUP BY s.label ORDER BY s.label`,
    [multi.eventId]
  );
  assert.deepEqual(rows, [
    { label: 'Bride', sessions: 1 },
    { label: 'Main', sessions: 1 },
    { label: 'Stage', sessions: 1 }
  ]);
});

test('camera feeds can be renamed and retired without disturbing the others', async () => {
  const created = await api('/api/v1/events', {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ title: 'Feed management', hostName: 'Studio' })
  });
  const managed = created.body;

  const extra = await api(`/api/v1/events/${managed.eventId}/sources`, {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ label: 'Camera 2' })
  });

  // Renaming is safe mid-event: the ingest name is a random suffix, never
  // derived from the label, so an already-configured encoder keeps working.
  const renamed = await api(`/api/v1/events/${managed.eventId}/sources/${extra.body.id}`, {
    method: 'PATCH',
    headers: asPublisher(),
    body: JSON.stringify({ label: 'Entrance' })
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.label, 'Entrance');
  assert.equal(renamed.body.ingestName, extra.body.ingestName, 'renaming never moves the endpoint');

  assert.equal(
    (await api('/hooks/srs/on_publish', {
      method: 'POST',
      body: JSON.stringify({
        client_id: '920', stream: extra.body.ingestName, param: `?key=${extra.body.streamKey}`
      })
    })).body.code,
    0,
    'the encoder configured before the rename still publishes'
  );

  // The primary feed is what the Event ID itself carries, so it cannot be
  // removed out from under every guest's playback URL.
  const primary = (await api(`/api/v1/events/${managed.eventId}/sources`, {
    headers: asPublisher()
  })).body.sources.find((source) => source.isPrimary);

  const removePrimary = await api(
    `/api/v1/events/${managed.eventId}/sources/${primary.id}`,
    { method: 'DELETE', headers: asPublisher() }
  );
  assert.equal(removePrimary.status, 409);

  // Retiring a camera stops its key authorizing ingest immediately.
  const removed = await api(`/api/v1/events/${managed.eventId}/sources/${extra.body.id}`, {
    method: 'DELETE',
    headers: asPublisher()
  });
  assert.equal(removed.status, 200);

  const afterRemoval = await api('/hooks/srs/on_publish', {
    method: 'POST',
    body: JSON.stringify({
      client_id: '921', stream: extra.body.ingestName, param: `?key=${extra.body.streamKey}`
    })
  });
  assert.equal(afterRemoval.body.code, 1);

  const listed = await api(`/api/v1/events/${managed.eventId}/sources`, { headers: asPublisher() });
  assert.equal(listed.body.count, 1, 'only the primary feed remains');

  // Close this event out; later tests assert on how many events are live.
  await api(`/api/v1/events/${managed.eventId}/end`, { method: 'POST', headers: asPublisher() });
});

test('an authorized cameraman manages the feeds, a photographer cannot', async () => {
  const created = await api('/api/v1/events', {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ title: 'Delegated production', hostName: 'Studio' })
  });
  const production = created.body;

  const eventTokenFor = async (role) => {
    const granted = await api(`/api/v1/events/${production.eventId}/access`, {
      method: 'POST',
      headers: asPublisher(),
      body: JSON.stringify({ role, label: `${role} for the shoot` })
    });
    const exchanged = await api('/api/v1/auth/event-token', {
      method: 'POST',
      body: JSON.stringify({ accessToken: granted.body.accessToken })
    });
    return { Authorization: `Bearer ${exchanged.body.token}` };
  };

  const asOperator = await eventTokenFor('operator');
  const added = await api(`/api/v1/events/${production.eventId}/sources`, {
    method: 'POST',
    headers: asOperator,
    body: JSON.stringify({ label: 'Drone' })
  });
  assert.equal(added.status, 201, 'the cameraman sets up their own feeds');
  assert.ok(added.body.streamKey, 'and receives the key to configure the encoder');

  const asPhotographer = await eventTokenFor('photographer');
  const denied = await api(`/api/v1/events/${production.eventId}/sources`, {
    method: 'POST',
    headers: asPhotographer,
    body: JSON.stringify({ label: 'Should not exist' })
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.requiredPermission, 'manage_stream');
});

test('ending an event disconnects every camera and denies reconnects', async () => {
  const config = require('../src/config');
  const http = require('node:http');
  const disconnected = [];
  const mediaServer = http.createServer((req, res) => { disconnected.push(req.url); res.end('{}'); });
  await new Promise(resolve => mediaServer.listen(0, '127.0.0.1', resolve));
  const previous = config.srsApiUrl;
  config.srsApiUrl = `http://127.0.0.1:${mediaServer.address().port}`;
  try {
    const created = (await api('/api/v1/events', { method: 'POST', headers: asPublisher(), body: JSON.stringify({ title: 'End every camera', hostName: 'Host' }) })).body;
    await api(`/api/v1/events/${created.eventId}/sources`, { method: 'POST', headers: asPublisher(), body: JSON.stringify({ label: 'Second camera' }) });
    const feeds = (await api(`/api/v1/events/${created.eventId}/sources?credentials=true`, { headers: asPublisher() })).body.sources;
    for (const feed of feeds) {
      assert.equal((await api('/hooks/srs/on_publish', { method: 'POST', body: JSON.stringify({ stream: feed.ingestName, param: `?key=${feed.streamKey}`, client_id: `camera-${feed.id}` }) })).body.code, 0);
    }
    const ended = await api(`/api/v1/events/${created.eventId}/end`, { method: 'POST', headers: asPublisher() });
    assert.equal(ended.status, 200);
    assert.equal(ended.body.ingestDisconnect.allDisconnected, true);
    assert.equal(disconnected.length, feeds.length);
    assert.equal((await api('/hooks/srs/on_play', { method: 'POST', body: JSON.stringify({ stream: feeds[0].ingestName }) })).body.code, 1, 'ended events deny new playback');
    assert.deepEqual(await redis.liveSourceIds(created.eventId), []);
    const open = await db.query('SELECT id FROM stream_sessions WHERE event_id = $1 AND ended_at IS NULL', [created.eventId]);
    assert.equal(open.rows.length, 0);
    assert.equal((await api('/hooks/srs/on_publish', { method: 'POST', body: JSON.stringify({ stream: feeds[0].ingestName, param: `?key=${feeds[0].streamKey}` }) })).body.code, 1);
  } finally { config.srsApiUrl = previous; await new Promise(resolve => mediaServer.close(resolve)); }
});

test('terminating an event blocks any further ingest', async () => {
  const { body } = await api(`/api/v1/admin/events/${event.eventId}/terminate`, {
    method: 'POST',
    headers: asAdmin(),
    body: JSON.stringify({ reason: 'Test termination' })
  });
  assert.equal(body.terminated, true);

  const republish = await api('/hooks/srs/on_publish', {
    method: 'POST',
    body: JSON.stringify({ stream: event.eventId, param: `?key=${event.streamKey}` })
  });
  assert.equal(republish.body.code, 1);

  const lookup = await api(`/api/v1/events/${event.eventId}`);
  assert.equal(lookup.status, 404);
});

test('banning a publisher ends its live events and blocks new tokens', async () => {
  const { rows } = await db.query('SELECT id FROM publishers LIMIT 1');
  const publisherId = rows[0].id;

  const { body } = await api(`/api/v1/admin/publishers/${publisherId}/ban`, {
    method: 'POST',
    headers: asAdmin(),
    body: JSON.stringify({ reason: 'Test ban' })
  });
  assert.equal(body.publisher.banned, true);
  assert.ok(body.endedEvents.length >= 1, 'active and scheduled events are ended');
  const remaining = await db.query("SELECT COUNT(*)::int AS count FROM events WHERE publisher_id=$1 AND state <> 'ended'", [publisherId]);
  assert.equal(remaining.rows[0].count, 0);

  const rejected = await api('/api/v1/auth/token', {
    method: 'POST',
    body: JSON.stringify({ apiKey: 'test-publisher-key' })
  });
  assert.equal(rejected.status, 403);

  // An already-issued JWT must stop working the moment the ban lands.
  const withOldToken = await api('/api/v1/events', {
    method: 'POST',
    headers: asPublisher(),
    body: JSON.stringify({ title: 'Should fail', hostName: 'Banned' })
  });
  assert.equal(withOldToken.status, 403);

  await api(`/api/v1/admin/publishers/${publisherId}/unban`, {
    method: 'POST',
    headers: asAdmin()
  });
});

test('operator actions are written to the audit log', async () => {
  const { body } = await api('/api/v1/admin/actions', { headers: asAdmin() });
  const actions = body.actions.map((action) => action.action);
  assert.ok(actions.includes('terminate_event'));
  assert.ok(actions.includes('ban_publisher'));
  assert.ok(actions.includes('unban_publisher'));
});
