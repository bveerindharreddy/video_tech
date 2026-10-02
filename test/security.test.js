process.env.NODE_ENV = 'test';
process.env.CORS_ORIGINS = 'https://studio.example.test';
process.env.HOOK_ALLOWED_CIDRS = '192.0.2.0/24';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { app } = require('../server');

test('media hooks use the socket address, not spoofable forwarded headers', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/hooks/srs/on_publish`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '192.0.2.5' }, body: '{}'
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 1);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-powered-by'), null);
    const api = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/nonexistent`);
    assert.equal(api.headers.get('cache-control'), 'no-store');
    const preflight = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/token`, { method: 'OPTIONS', headers: { Origin: 'https://studio.example.test' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://studio.example.test');
    const denied = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/token`, { method: 'OPTIONS', headers: { Origin: 'https://untrusted.example.test' } });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('production refuses unsafe configuration before connecting or seeding', () => {
  for (const hooks of ['', '127.0.0.1/32']) {
    const result = spawnSync(process.execPath, ['server.js'], {
      cwd: require('node:path').join(__dirname, '..'), encoding: 'utf8', timeout: 3000,
      env: { ...process.env, NODE_ENV: 'production', HOOK_ALLOWED_CIDRS: hooks, JWT_SECRET: 'short', DATABASE_URL: 'postgres://invalid:invalid@127.0.0.1:1/invalid' }
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, hooks ? /default or short secrets/ : /HOOK_ALLOWED_CIDRS/);
    assert.doesNotMatch(result.stdout, /seeded publisher/);
  }
});
