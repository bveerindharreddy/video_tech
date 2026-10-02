// Provision an internal administrator from JSON on stdin, never CLI arguments.
const db = require('../src/db');
const { hashPassword } = require('../src/passwords');
(async () => {
  let input = ''; for await (const chunk of process.stdin) input += chunk;
  const { email, name, password } = JSON.parse(input);
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof name !== 'string' || !name.trim() || typeof password !== 'string' || password.length < 12 || password.length > 128) throw new Error('Provide name, email and a password of 12–128 characters');
  await db.migrate();
  await db.query('INSERT INTO administrators(name,email,password_hash) VALUES($1,$2,$3)', [name.trim(), email.trim().toLowerCase(), await hashPassword(password)]);
  console.log('Administrator created');
})().catch(error => { console.error(error.code === '23505' ? 'Administrator already exists' : error.message); process.exitCode = 1; }).finally(() => db.pool.end());
