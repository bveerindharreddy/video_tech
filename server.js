const express = require('express');
const path = require('path');
const config = require('./src/config');
const db = require('./src/db');
const redis = require('./src/redis');
const recording = require('./src/recording');
const { hashApiKey } = require('./src/eventIds');

const authRoutes = require('./src/routes/auth');
const eventRoutes = require('./src/routes/events');
const hookRoutes = require('./src/routes/hooks');
const adminRoutes = require('./src/routes/admin');
const guestRoutes = require('./src/routes/guests');
const rsvpRoutes = require('./src/routes/rsvp');
const chatRoutes = require('./src/routes/chat');
const accessRoutes = require('./src/routes/access');
const sourceRoutes = require('./src/routes/sources');

const app = express();

// Trust only explicitly configured proxy addresses, never arbitrary forwarded IPs.
app.set('trust proxy', process.env.TRUST_PROXY ? process.env.TRUST_PROXY.split(',').map(value => value.trim()) : process.env.TRUST_PROXY_HOPS === '1' ? 1 : false);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Frame-Options', 'DENY');
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
const corsOrigins = new Set((process.env.CORS_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean));
app.use('/api', (req, res, next) => {
  const origin = req.get('origin');
  if (origin && corsOrigins.has(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.vary('Origin');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  } else if (req.method === 'OPTIONS') {
    return res.status(403).json({ error: 'Origin is not allowed' });
  }
  next();
});
app.use(express.json({ limit: '100kb' }));
// Celebration OS is the single web client. The viewer/invitation routes in
// public remain part of that web product while their React screens are phased in.
app.use(express.static(path.join(__dirname, 'web', 'dist')));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/vendor/hls.min.js', (req, res) => res.sendFile(path.join(__dirname, 'web', 'node_modules', 'hls.js', 'dist', 'hls.min.js')));

app.get('/vendor/livekit-client.umd.js', (req, res) => res.sendFile(path.join(__dirname, 'web', 'node_modules', 'livekit-client', 'dist', 'livekit-client.umd.js')));
app.get('/api/v1/config', (req, res) => res.json({ mediaProvider: process.env.MEDIA_PROVIDER || 'srs', recordingAvailable: process.env.MEDIA_PROVIDER !== 'livekit', publicWebUrl: config.publicWebUrl, registrationEnabled: process.env.PUBLIC_REGISTRATION !== 'false' }));
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/device', require('./src/routes/devices').device);
app.use('/api/v1/events/:eventId/devices', require('./src/routes/devices').manage);
app.use('/api/v1/events', eventRoutes);
app.use('/api/v1/events/:eventId/guests', guestRoutes);
app.use('/api/v1/events/:eventId/chat', chatRoutes);
app.use('/api/v1/events/:eventId/access', accessRoutes);
app.use('/api/v1/events/:eventId/sources', sourceRoutes);
app.use('/api/v1/rsvp', rsvpRoutes);
app.use('/api/v1/admin', adminRoutes);
// Called by the media server, not by clients. Keep it off the public API path
// and firewalled to the media server's address in production.
const hookCidrs = process.env.HOOK_ALLOWED_CIDRS;
const allowedHookAddress = hookCidrs ? require('proxy-addr').compile(hookCidrs.split(',').map(value => value.trim())) : null;
app.use('/hooks/srs', (req, res, next) => {
  if (process.env.MEDIA_PROVIDER === 'livekit') return res.sendStatus(404);
  if (allowedHookAddress && !allowedHookAddress(req.socket.remoteAddress, 0)) {
    return res.status(403).json({ code: 1, error: 'Media server access only' });
  }
  next();
}, hookRoutes);

app.get('/health', async (req, res) => {
  const checks = { postgres: 'down', redis: 'down' };

  try {
    await db.query('SELECT 1');
    checks.postgres = 'up';
  } catch (error) {

  }

  try {
    await redis.client.ping();
    checks.redis = 'up';
  } catch (error) {

  }

  const healthy = checks.postgres === 'up' && checks.redis === 'up';
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    service: 'vivent-control-plane',
    checks,
    timestamp: new Date().toISOString()
  });
});

app.get(['/camera', '/admin'], (req, res) => res.sendFile(path.join(__dirname, 'web', 'dist', 'index.html')));

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

app.use((error, req, res, next) => {
  // Oversized or malformed JSON bodies are rejected by express.json() before
  // any route runs; surface those as clean 4xxs instead of a generic 500.
  if (error.type === 'entity.too.large' || error.status === 413) {
    return res.status(413).json({ error: 'Request body too large' });
  }
  if (error.type === 'entity.parse.failed' || error instanceof SyntaxError) {
    return res.status(400).json({ error: 'Malformed JSON body' });
  }

  console.error('[api]', error);
  res.status(500).json({ error: 'Internal server error' });
});

// Provisions the credential the mobile app uses on a fresh database.
async function seedBootstrapPublisher() {
  const { name, apiKey } = config.bootstrapPublisher;
  const { rows } = await db.query(
    `INSERT INTO publishers (name, api_key_hash) VALUES ($1, $2)
     ON CONFLICT (api_key_hash) DO NOTHING
     RETURNING id, name`,
    [name, hashApiKey(apiKey)]
  );

  if (rows[0]) {
    console.log(`[boot] seeded publisher "${rows[0].name}" (id ${rows[0].id})`);
  }
}

async function start() {
  if (config.nodeEnv === 'production') {
    if (process.env.MEDIA_PROVIDER !== 'livekit' && !allowedHookAddress) throw new Error('Set HOOK_ALLOWED_CIDRS to the media server network addresses before production startup.');
    const insecure = [
      config.jwtSecret.startsWith('dev-only') || config.jwtSecret.length < 32,
      config.adminToken.startsWith('dev-only') || config.adminToken.length < 32,
      config.bootstrapPublisher.apiKey.startsWith('dev-only') || config.bootstrapPublisher.apiKey.length < 32
    ];
    if (insecure.some(Boolean)) {
      throw new Error('Refusing to start in production with default or short secrets (minimum 32 characters). Set JWT_SECRET, ADMIN_TOKEN and BOOTSTRAP_PUBLISHER_API_KEY.');
    }
  }

  if (process.env.MEDIA_PROVIDER === 'livekit' && (!process.env.LIVEKIT_URL || !process.env.LIVEKIT_API_KEY || !process.env.LIVEKIT_API_SECRET)) throw new Error('LiveKit URL and server credentials are required');
  await db.waitForConnection();
  await db.migrate();
  await redis.client.connect();
  await seedBootstrapPublisher();
  await require('./src/bootstrapAdmin')();


  const server = app.listen(config.port, () => {
    console.log(`[boot] control plane listening on http://localhost:${config.port}`);
    console.log(`[boot] rtmp ingest rtmp://${config.ingest.rtmpHost}:${config.ingest.rtmpPort}/${config.ingest.app}`);
    console.log(`[boot] srt ingest  srt://${config.ingest.srtHost}:${config.ingest.srtPort}`);
  });

  // Retention cleanup: delete expired recording directories daily. Runs in the background
  // on a 24-hour cycle, starting 10 seconds after boot (so short-lived dev
  // instances still clean up, but prod has time to boot fully first).
  async function cleanupExpiredRecordings() {
    try {
      const { rows } = await db.query(`
        SELECT event_id, retention_days, ended_at
          FROM events
         WHERE ended_at IS NOT NULL
           AND ended_at < NOW() - INTERVAL '1 day' * retention_days
         LIMIT 100
      `);

      if (rows.length > 0) {
        console.log(`[retention] found ${rows.length} expired events eligible for deletion`);
        for (const row of rows) recording.removeExpired(row.event_id);
      }
    } catch (error) {
      console.error('[retention] cleanup failed:', error.message);
    }
  }

  // Schedule cleanup every 24 hours, starting 10 seconds after boot.
  const retentionStartTimer = setTimeout(() => {
    console.log('[retention] cleanup job started');
    cleanupExpiredRecordings();
    retentionInterval = setInterval(cleanupExpiredRecordings, 24 * 60 * 60 * 1000);
  }, 10000);
  let retentionInterval;

  // `start()` is also used by integration tests and short-lived embedded
  // deployments. Do not leave a timer querying a pool that its owner has
  // already closed, and do not keep Node alive after the HTTP server closes.
  server.once('close', () => {
    clearTimeout(retentionStartTimer);
    if (retentionInterval) clearInterval(retentionInterval);
  });

  const shutdown = async (signal) => {
    console.log(`[boot] ${signal} received, shutting down`);
    server.close();
    await redis.client.quit().catch(() => {});
    await db.pool.end().catch(() => {});
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}

if (require.main === module) {
  start().catch((error) => {
    console.error('[boot] startup failed:', error.message);
    process.exit(1);
  });
}

module.exports = { app, start };
