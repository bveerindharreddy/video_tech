const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool({ connectionString: config.databaseUrl, max: Number(process.env.DB_POOL_MAX || 5), connectionTimeoutMillis: 15000, ...(process.env.DATABASE_SSL === 'true' ? { ssl: { rejectUnauthorized: true, ...(process.env.DATABASE_CA_CERT ? { ca: process.env.DATABASE_CA_CERT.replace(/\\n/g, '\n') } : {}) } } : {}) });

pool.on('error', (error) => {
  console.error('[postgres] idle client error:', error.message);
});

const query = (text, params) => pool.query(text, params);

async function migrate() {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  const security = fs.readFileSync(path.join(__dirname, '..', 'db', 'supabase-security.sql'), 'utf8');
  const connection = await pool.connect();
  try {
    await connection.query('BEGIN');
    await connection.query('SELECT pg_advisory_xact_lock(87342018)');
    await connection.query(schema);
    await connection.query(security);
    await connection.query('COMMIT');
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally { connection.release(); }
}

// Retries briefly so `docker compose up` works regardless of container order.
async function waitForConnection(attempts = 30, delayMs = 1000) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (error) {
      if (attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

module.exports = { pool, query, migrate, waitForConnection };
