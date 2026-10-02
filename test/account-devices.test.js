process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/vivent_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6379/15';
process.env.NODE_ENV = 'test'; process.env.PORT = '0';
const test = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server');
const db = require('../src/db'); const redis = require('../src/redis'); const config = require('../src/config');
let server, origin;
async function api(path, token, method = 'GET', body) {
  const response = await fetch(`${origin}/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}
test.before(async () => { server = await start(); origin = `http://127.0.0.1:${server.address().port}`; });
test.after(async () => { await new Promise(resolve => server.close(resolve)); await redis.client.quit(); await db.pool.end(); });

test('account → real event → two scoped cameras → program switching → revocation', async () => {
  const email = `host-${Date.now()}@example.test`;
  const password = 'Long unique password 9876!';
  const account = await api('/auth/register', null, 'POST', { name: 'Real host', email, password });
  assert.equal(account.status, 201); const host = account.body.token;
  const stored = (await db.query('SELECT password_hash FROM publishers WHERE email=$1', [email])).rows[0];
  assert.ok(stored.password_hash && !stored.password_hash.includes(password));
  assert.equal((await api('/auth/login', null, 'POST', { email, password: 'wrong' })).status, 401);
  assert.equal((await api('/auth/login', null, 'POST', { email: email.toUpperCase(), password })).status, 200);
  assert.equal((await api('/auth/me', host)).body.publisher.name, 'Real host');
  const event = (await api('/events', host, 'POST', { title: 'Multi-device real event', hostName: 'Host' })).body;
  const path = `/events/${event.eventId}`;
  const stranger = (await api('/auth/register', null, 'POST', { name: 'Other host', email: `other-${Date.now()}@example.test`, password })).body.token;
  assert.equal((await api(`${path}/devices`, stranger)).status, 403);
  const first = await api(`${path}/devices`, host, 'POST', { label: 'Stage phone' });
  const second = await api(`${path}/devices`, host, 'POST', { label: 'Entrance laptop' });
  assert.equal(first.status, 201); assert.notEqual(first.body.sourceId, second.body.sourceId);
  const firstSession = await api('/device/connect', null, 'POST', { inviteToken: first.body.inviteToken, deviceName: 'Phone 1' });
  const secondSession = await api('/device/connect', null, 'POST', { inviteToken: second.body.inviteToken, deviceName: 'Laptop 2' });
  assert.equal(firstSession.status, 201); assert.equal(secondSession.status, 201);
  assert.equal((await api('/device/connect', null, 'POST', { inviteToken: first.body.inviteToken })).status, 410);
  const camera = firstSession.body.token;
  const session = await api('/device/heartbeat', camera, 'POST', {});
  assert.equal(session.body.title, event.title); assert.equal(session.body.source.streamKey, undefined);
  assert.equal((await api(`${path}/start`, camera, 'POST')).status, 403);
  assert.equal((await api(`${path}/sources?credentials=true`, camera)).status, 403);
  assert.equal((await api('/device/offer', camera, 'POST', { sdp: 'v=0\r\n' })).status, 409);
  const list = await api(`${path}/devices`, host);
  assert.equal(list.body.devices.filter(d => d.connected).length, 2);
  assert.equal(list.body.devices[0].inviteToken, undefined);
  await api(`${path}/start`, host, 'POST');
  const feeds = (await api(`${path}/sources?credentials=true`, host)).body.sources;
  for (const feed of feeds.filter(f => !f.isPrimary)) {
    const response = await fetch(`${origin}/hooks/srs/on_publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stream: feed.ingestName, param: `?key=${feed.streamKey}`, client_id: `device-${feed.id}` }) });
    assert.equal((await response.json()).code, 0);
  }
  const reconnected = feeds.find(f => String(f.id) === String(first.body.sourceId));
  await fetch(`${origin}/hooks/srs/on_publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stream: reconnected.ingestName, param: `?key=${reconnected.streamKey}`, client_id: 'replacement-client' }) });
  await fetch(`${origin}/hooks/srs/on_unpublish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stream: reconnected.ingestName, client_id: `device-${reconnected.id}` }) });
  assert.equal((await api(`${path}/devices`, host)).body.devices.filter(d => d.live).length, 2, 'late disconnect must not stop the replacement connection');
  assert.equal((await api(`${path}/program`, host, 'PUT', { sourceId: Number(second.body.sourceId) })).status, 200);
  assert.equal(String((await api(`${path}/views`)).body.programSourceId), String(second.body.sourceId));
  await api(`${path}/devices/${first.body.id}`, host, 'DELETE');
  assert.equal((await api('/device/heartbeat', camera, 'POST', {})).status, 403);
  assert.equal((await api('/device/session', secondSession.body.token)).status, 200);
  await api(`${path}/end`, host, 'POST');
  assert.equal((await api('/device/session', secondSession.body.token)).status, 403);
});
