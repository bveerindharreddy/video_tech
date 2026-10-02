const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
process.env.LIVEKIT_URL = 'wss://media.example.test';
process.env.LIVEKIT_API_KEY = 'test-key';
process.env.LIVEKIT_API_SECRET = 'test-media-secret-with-enough-length';
const media = require('../src/cloudMedia');

test('cloud camera token only publishes camera/microphone to its assigned event', async () => {
  const result = await media.token('EV-CLOUD-TEST', 42);
  const claims = jwt.verify(result.token, process.env.LIVEKIT_API_SECRET);
  assert.equal(claims.sub, 'camera-42');
  assert.equal(claims.video.room, 'EV-CLOUD-TEST');
  assert.equal(claims.video.canPublish, true);
  assert.equal(claims.video.canSubscribe, false);
  assert.equal(claims.video.canPublishData, false);
  assert.deepEqual(claims.video.canPublishSources, ['camera', 'microphone']);
  assert.ok(claims.exp - claims.nbf <= 60);
  assert.equal(result.url, process.env.LIVEKIT_URL);
});
test('cloud viewer token cannot publish and has a unique identity', async () => {
  const first = jwt.verify((await media.token('EV-CLOUD-TEST')).token, process.env.LIVEKIT_API_SECRET);
  const second = jwt.verify((await media.token('EV-CLOUD-TEST')).token, process.env.LIVEKIT_API_SECRET);
  assert.notEqual(first.sub, second.sub);
  assert.equal(first.video.canPublish, false);
  assert.equal(first.video.canSubscribe, true);
  assert.equal(first.video.canPublishData, false);
  assert.equal(first.video.room, 'EV-CLOUD-TEST');
});
