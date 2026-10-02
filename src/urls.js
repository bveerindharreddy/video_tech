const crypto = require('crypto');
const config = require('./config');

// Bunny CDN token authentication: base64url(sha256(key + path + expires)).
// Returns the path unsigned when no security key is configured, which is the
// case for local development against the origin.
function signCdnPath(pathname, ttlSeconds = config.bunny.tokenTtlSeconds) {
  if (!config.bunny.tokenKey) {
    return { path: pathname, expires: null, token: null };
  }

  const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
  const token = crypto
    .createHash('sha256')
    .update(`${config.bunny.tokenKey}${pathname}${expires}`)
    .digest('base64')
    .replace(/\n/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');

  return { path: `${pathname}?token=${token}&expires=${expires}`, expires, token };
}

function playbackUrls(eventId) {
  if (process.env.MEDIA_PROVIDER === 'livekit') return { provider: 'livekit', hls: null, flv: null, webrtc: null };
  const { scheme, cdnHost, originHost, webrtcHost } = config.delivery;
  const host = cdnHost || originHost;
  const hlsPath = `/${config.ingest.app}/${eventId}.m3u8`;
  const signed = signCdnPath(hlsPath);

  return {
    hls: `${scheme}://${host}${signed.path}`,
    hlsExpiresAt: signed.expires ? new Date(signed.expires * 1000).toISOString() : null,
    flv: `${scheme}://${originHost}/${config.ingest.app}/${eventId}.flv`,
    webrtc: `webrtc://${webrtcHost}/${config.ingest.app}/${eventId}`
  };
}

// Ingest endpoints for one camera feed. `ingestName` is the stream name that
// camera publishes as: the Event ID itself for an event's primary source (so
// the ID created at invitation time still carries the broadcast, exactly as
// before multi-camera ingest), or `<eventId>-<suffix>` for an additional
// camera. Every protocol path lands on `live/<ingestName>`.
function ingestEndpoints(ingestName, streamKey) {
  const { rtmpHost, rtmpPort, srtHost, srtPort, app } = config.ingest;
  const streamId = `#!::r=${app}/${ingestName},m=publish,key=${streamKey}`;

  return {
    rtmp: {
      url: `rtmp://${rtmpHost}:${rtmpPort}/${app}`,
      streamKey: `${ingestName}?key=${streamKey}`,
      // Single-field form for encoders without a separate stream key input.
      combined: `rtmp://${rtmpHost}:${rtmpPort}/${app}/${ingestName}?key=${streamKey}`
    },
    rtmps: {
      url: `rtmps://${rtmpHost}/${app}`,
      streamKey: `${ingestName}?key=${streamKey}`
    },
    srt: {
      url: `srt://${srtHost}:${srtPort}?streamid=${encodeURIComponent(streamId)}`,
      streamId,
      latencyMs: 120
    }
  };
}

// SRS's own "streamurl" naming for the RTC (WebRTC) publish API — same
// app/eventId/key shape as the RTMP and SRT ingest URLs above, just with a
// webrtc:// scheme. Server-side only: it is passed to SRS's internal HTTP
// API, never exposed to a browser directly (see src/routes/events.js's
// /webrtc/offer proxy — SRS's raw API port stays off the public internet).
function webrtcStreamUrl(ingestName, streamKey) {
  const { rtmpHost, app } = config.ingest;
  return `webrtc://${rtmpHost}/${app}/${ingestName}?key=${streamKey}`;
}

module.exports = { signCdnPath, playbackUrls, ingestEndpoints, webrtcStreamUrl };
