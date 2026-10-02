const { createHmac } = require('node:crypto');
const config = require('./config');

// Issue short-lived TURN REST credentials only to authorized camera sessions.
// Coturn and the API share the secret; clients never receive it.
function iceServers(subject, now = Date.now()) {
  const urls = (process.env.TURN_URLS || process.env.TURN_URL || '').split(',').map(value => value.trim()).filter(Boolean);
  const secret = process.env.TURN_SHARED_SECRET;
  if (!secret || !urls.length) return config.iceServers;
  const username = `${Math.floor(now / 1000) + 86400}:${subject}`;
  return [{ urls: process.env.STUN_URL || 'stun:stun.l.google.com:19302' }, {
    urls, username, credential: createHmac('sha1', secret).update(username).digest('base64')
  }];
}
module.exports = { iceServers };
