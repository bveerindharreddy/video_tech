process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/vivent_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6379/15';
process.env.NODE_ENV = 'test'; process.env.PORT = '0';
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
process.env.RECORDINGS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vivent-replay-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server');
const db = require('../src/db'); const redis = require('../src/redis');
const mailer = require('../src/mailer');
const { hashPassword } = require('../src/passwords');
let server, origin;
async function api(route, token, method = 'GET', body) {
  const response = await fetch(`${origin}/api/v1${route}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
const linkToken = (mail, kind) => new RegExp(`#${kind}=([\\w-]+)`).exec(mail.text)[1];
const lastMailTo = (email) => mailer.outbox.filter(mail => mail.to === email).at(-1);
test.before(async () => { server = await start(); origin = `http://127.0.0.1:${server.address().port}`; });
test.after(async () => { await new Promise(resolve => server.close(resolve)); await redis.client.quit(); await db.pool.end(); fs.rmSync(process.env.RECORDINGS_DIR, { recursive: true, force: true }); });

test('password reset: one-time link, ends old sessions, never reveals which emails exist', async () => {
  const email = `reset-${Date.now()}@example.test`;
  const oldSession = (await api('/auth/register', null, 'POST', { name: 'Forgetful host', email, password: 'Original password 111!' })).body.token;
  const unknown = await api('/auth/password/forgot', null, 'POST', { email: `nobody-${Date.now()}@example.test` });
  const known = await api('/auth/password/forgot', null, 'POST', { email });
  assert.equal(unknown.status, 202); assert.deepEqual(unknown.body, known.body);
  const mail = lastMailTo(email);
  assert.match(mail.text, new RegExp(`^.*${origin.replace(/[.:/]/g, '\\$&')}/#reset=`, 'm'));
  const token = linkToken(mail, 'reset');
  assert.equal((await api('/auth/password/reset', null, 'POST', { token, password: 'short' })).status, 400);
  await new Promise(resolve => setTimeout(resolve, 1100)); // JWT iat has 1-second resolution
  const reset = await api('/auth/password/reset', null, 'POST', { token, password: 'Brand new password 222!' });
  assert.equal(reset.status, 200);
  assert.equal((await api('/auth/me', reset.body.token)).status, 200);
  assert.equal((await api('/auth/me', oldSession)).status, 401, 'sessions from before the reset must end');
  assert.equal((await api('/events', oldSession, 'POST', { title: 'x', hostName: 'x' })).status, 401);
  assert.equal((await api('/auth/password/reset', null, 'POST', { token, password: 'Another password 333!' })).status, 400, 'link is single-use');
  assert.equal((await api('/auth/login', null, 'POST', { email, password: 'Original password 111!' })).status, 401);
  assert.equal((await api('/auth/login', null, 'POST', { email, password: 'Brand new password 222!' })).status, 200);
});

test('with SMTP configured, a new account must confirm its email before signing in', async () => {
  process.env.SMTP_URL = 'smtp://mail.example.test';
  try {
    const email = `verify-${Date.now()}@example.test`; const password = 'Verify me password 444!';
    const created = await api('/auth/register', null, 'POST', { name: 'New host', email, password });
    assert.equal(created.status, 201); assert.equal(created.body.verificationRequired, true); assert.equal(created.body.token, undefined);
    const blocked = await api('/auth/login', null, 'POST', { email, password });
    assert.equal(blocked.status, 403); assert.equal(blocked.body.verificationRequired, true);
    await api('/auth/email/resend', null, 'POST', { email });
    const first = linkToken(mailer.outbox.filter(mail => mail.to === email)[0], 'verify');
    const latest = linkToken(lastMailTo(email), 'verify');
    const verified = await api('/auth/email/verify', null, 'POST', { token: latest });
    assert.equal(verified.status, 200); assert.ok(verified.body.token);
    assert.equal((await api('/auth/email/verify', null, 'POST', { token: first })).status, 400, 'older links are spent too');
    assert.equal((await api('/auth/login', null, 'POST', { email, password })).status, 200);
  } finally { delete process.env.SMTP_URL; }
});

test('an administrator can issue a reset link when email is not set up', async () => {
  const adminEmail = `admin-reset-${Date.now()}@example.test`; const password = 'Admin password 555555!';
  await db.query('INSERT INTO administrators(name,email,password_hash) VALUES($1,$2,$3)', ['Ops', adminEmail, await hashPassword(password)]);
  const admin = (await api('/admin/login', null, 'POST', { email: adminEmail, password })).body.token;
  const hostEmail = `managed-reset-${Date.now()}@example.test`;
  const id = (await api('/admin/publishers', admin, 'POST', { name: 'Managed', email: hostEmail, password })).body.publisher.id;
  const host = (await api('/auth/login', null, 'POST', { email: hostEmail, password })).body.token;
  assert.equal((await api(`/admin/publishers/${id}/reset-link`, host, 'POST')).status, 403);
  const issued = await api(`/admin/publishers/${id}/reset-link`, admin, 'POST');
  assert.equal(issued.status, 200);
  const token = /#reset=([\w-]+)$/.exec(issued.body.link)[1];
  assert.equal((await api('/auth/password/reset', null, 'POST', { token, password: 'Host chosen password 666!' })).status, 200);
  assert.ok((await api('/admin/actions', admin)).body.actions.some(action => action.action === 'issue_reset_link' && action.target === String(id)));
});

test('replay: private by default, only after the event, serves a VOD playlist of the recording', async () => {
  const host = (await api('/auth/register', null, 'POST', { name: 'Replay host', email: `replay-${Date.now()}@example.test`, password: 'Replay password 777!' })).body.token;
  const event = (await api('/events', host, 'POST', { title: 'Recorded wedding', hostName: 'Host' })).body;
  const route = `/events/${event.eventId}`;
  const main = (await api(`${route}/sources?credentials=true`, host)).body.sources.find(source => source.isPrimary);
  const directory = path.join(process.env.RECORDINGS_DIR, event.eventId);
  fs.mkdirSync(directory, { recursive: true });
  const first = `${main.ingestName}-20261220T100000.ts`; const second = `${main.ingestName}-20261220T100010.ts`;
  fs.writeFileSync(path.join(directory, first), 'segment-one'); fs.writeFileSync(path.join(directory, second), 'segment-two');
  fs.writeFileSync(path.join(directory, `${main.ingestName}-20261220T100000.csv`), `${path.join(directory, first)},0.000,9.600\n`);

  assert.equal((await api(`${route}/recording`, host, 'PATCH', { replayPublic: 'yes' })).status, 400);
  await api(`${route}/start`, host, 'POST');
  assert.equal((await api(`${route}/replay`)).status, 404, 'not shared yet');
  assert.equal((await api(`${route}/recording`, host, 'PATCH', { replayPublic: true })).body.replayPublic, true);
  assert.equal((await api(`${route}/replay`)).status, 404, 'not offered while the event is running');
  await api(`${route}/end`, host, 'POST');

  const replay = await api(`${route}/replay`);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body.feeds.map(feed => feed.label), [main.label]);
  const playlist = await (await fetch(`${origin}${replay.body.feeds[0].playlist}`)).text();
  assert.match(playlist, /#EXT-X-PLAYLIST-TYPE:VOD/); assert.match(playlist, /#EXT-X-ENDLIST/);
  assert.match(playlist, new RegExp(`#EXTINF:9\\.600,\\n${first}\\n#EXT-X-DISCONTINUITY\\n#EXTINF:10\\.000,\\n${second}`));
  const segment = await fetch(`${origin}/api/v1${route}/replay/${main.ingestName}/${first}`);
  assert.equal(segment.status, 200); assert.equal(await segment.text(), 'segment-one');
  assert.equal((await fetch(`${origin}/api/v1${route}/replay/${main.ingestName}/..%2F..%2Fpasswd`)).status, 404);
  assert.equal((await fetch(`${origin}/api/v1${route}/replay/${main.ingestName}-X/${first}`)).status, 404);

  await api(`${route}/recording`, host, 'PATCH', { replayPublic: false });
  assert.equal((await fetch(`${origin}/api/v1${route}/replay/${main.ingestName}/${first}`)).status, 404, 'unsharing hides segments immediately');
});
