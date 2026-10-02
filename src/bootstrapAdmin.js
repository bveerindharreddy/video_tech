const db = require('./db');
const { hashPassword } = require('./passwords');

// Free hosting has no interactive shell. Provision only the first administrator;
// subsequent restarts must never reset an existing administrator's password.
module.exports = async function bootstrapAdmin() {
  const email = process.env.INITIAL_ADMIN_EMAIL;
  const password = process.env.INITIAL_ADMIN_PASSWORD;
  if (!email && !password) return;
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password || password.length < 12 || password.length > 128) {
    throw new Error('Set a valid INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD of 12–128 characters');
  }
  const hash = await hashPassword(password);
  const connection = await db.pool.connect();
  try {
    await connection.query('BEGIN');
    await connection.query('SELECT pg_advisory_xact_lock(87342019)');
    await connection.query(`INSERT INTO administrators(name,email,password_hash)
      SELECT 'Platform administrator',$1,$2 WHERE NOT EXISTS (SELECT 1 FROM administrators)`, [email.toLowerCase(), hash]);
    await connection.query('COMMIT');
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally { connection.release(); }
};
