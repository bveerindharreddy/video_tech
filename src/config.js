require('dotenv').config();

const num = (value, fallback) => (value === undefined ? fallback : Number(value));

const config = {
  publicWebUrl: process.env.PUBLIC_WEB_URL || process.env.RENDER_EXTERNAL_URL || '',
  iceServers: [
    { urls: process.env.STUN_URL || 'stun:stun.l.google.com:19302' },
    ...(process.env.TURN_URL ? [{ urls: process.env.TURN_URL, username: process.env.TURN_USERNAME || '', credential: process.env.TURN_PASSWORD || '' }] : [])
  ],
  port: num(process.env.PORT, 3000),
  nodeEnv: process.env.NODE_ENV || 'development',

  databaseUrl: process.env.DATABASE_URL || 'postgres://vivent:vivent@localhost:5432/vivent',
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',

  jwtSecret: process.env.JWT_SECRET || 'dev-only-jwt-secret-change-me',
  jwtTtl: process.env.JWT_TTL || '12h',
  // Delegate (cameraman/co-host) sessions. Shorter than a publisher's: a
  // celebration is a single day's work, and a stale operator token should
  // not stay usable for a week.
  eventAccessTtl: process.env.EVENT_ACCESS_TTL || '24h',
  adminToken: process.env.ADMIN_TOKEN || 'dev-only-admin-token-change-me',

  // Bootstrap publisher credential the mobile app uses to obtain JWTs.
  bootstrapPublisher: {
    name: process.env.BOOTSTRAP_PUBLISHER_NAME || 'Vivent Mobile App',
    apiKey: process.env.BOOTSTRAP_PUBLISHER_API_KEY || 'dev-only-publisher-api-key'
  },

  // Ingest + delivery endpoints handed back to publishers and viewers.
  ingest: {
    rtmpHost: process.env.RTMP_HOST || 'localhost',
    rtmpPort: num(process.env.RTMP_PORT, 1935),
    srtHost: process.env.SRT_HOST || 'localhost',
    srtPort: num(process.env.SRT_PORT, 10080),
    app: process.env.INGEST_APP || 'live'
  },

  delivery: {
    // Origin is the media server itself; cdnHost fronts it once Bunny is wired up.
    originHost: process.env.ORIGIN_HOST || 'localhost:8080',
    cdnHost: process.env.CDN_HOST || '',
    scheme: process.env.DELIVERY_SCHEME || 'http',
    webrtcHost: process.env.WEBRTC_HOST || 'localhost:8000'
  },

  // Bunny CDN token authentication. Leave empty to serve unsigned origin URLs.
  bunny: {
    tokenKey: process.env.BUNNY_TOKEN_KEY || '',
    tokenTtlSeconds: num(process.env.BUNNY_TOKEN_TTL, 3600)
  },

  // SRS internal HTTP API, used to force-disconnect a publisher.
  srsApiUrl: process.env.SRS_API_URL || 'http://localhost:1985'
};

module.exports = config;
