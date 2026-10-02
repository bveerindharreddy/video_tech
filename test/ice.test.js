const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { iceServers } = require('../src/ice');
test('TURN credentials are scoped, expire, and never expose the relay secret', () => {
 const oldSecret=process.env.TURN_SHARED_SECRET, oldUrls=process.env.TURN_URLS;
 try {
  process.env.TURN_SHARED_SECRET='test-secret-not-for-deployment';
  process.env.TURN_URLS='turn:relay.example.test:3478?transport=udp,turns:relay.example.test:5349?transport=tcp';
  const relay=iceServers('device-17', 1700000000000)[1];
  assert.equal(relay.username,'1700086400:device-17');
  assert.equal(relay.credential,createHmac('sha1',process.env.TURN_SHARED_SECRET).update(relay.username).digest('base64'));
  assert.equal(relay.urls.length,2);
  assert.notEqual(iceServers('device-18',1700000000000)[1].credential,relay.credential);
  assert.ok(!JSON.stringify(relay).includes(process.env.TURN_SHARED_SECRET));
 }finally{
  if(oldSecret===undefined)delete process.env.TURN_SHARED_SECRET;else process.env.TURN_SHARED_SECRET=oldSecret;
  if(oldUrls===undefined)delete process.env.TURN_URLS;else process.env.TURN_URLS=oldUrls;
 }
});

test('colocated TURN gets a private SRS route alongside the public candidate', () => {
 const { withRelayCandidate } = require('../src/webrtc');
 const sdp='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=candidate:0 1 udp 2130706431 203.0.113.1 8000 typ host generation 0\r\n';
 const result=withRelayCandidate(sdp,'172.29.10.20');
 assert.ok(result.includes('203.0.113.1 8000 typ host'));
 assert.ok(result.includes('172.29.10.20 8000 typ host'));
 assert.ok(result.indexOf('172.29.10.20') < result.indexOf('203.0.113.1'));
 assert.equal(result.split('a=candidate:').length,3);
 assert.equal(withRelayCandidate(sdp,'not-an-ip'),sdp);
});
