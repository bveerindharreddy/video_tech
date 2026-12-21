const express = require('express');
const {
  authenticateApiKey,
  signPublisherToken,
  authenticateAccessToken,
  signEventAccessToken
} = require('../auth');
const asyncHandler = require('../asyncHandler');
const { permissionsFor } = require('../permissions');
const { cleanString, SHORT_MAX } = require('../validate');
const { authTokenLimiter } = require('../rateLimit');

const router = express.Router();

const db = require('../db');
const { randomBytes } = require('node:crypto');
const { hashApiKey } = require('../eventIds');
const { hashPassword, verifyPassword } = require('../passwords');
const { requirePublisher } = require('../auth');
const accountTokens = require('../accountTokens');
const mailer = require('../mailer');
const validEmail = (email) => typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
const validPassword = (password) => typeof password === 'string' && password.length >= 12 && password.length <= 128;

// Mail goes out in the background: waiting for the SMTP server (or failing
// when it is down) only for addresses that have accounts would reveal which
// addresses those are.
const deliver = (mail) => { mailer.send(mail).catch((error) => console.error(`[mail] ${mail.subject}: ${error.message}`)); };

async function sendVerification(req, publisher) {
  const token = await accountTokens.issue(publisher.id, 'verify', 48);
  deliver({
    to: publisher.email,
    subject: 'Confirm your Vivent account',
    text: `Hi ${publisher.name},\n\nConfirm your email address to start using Vivent Studio:\n${accountTokens.link(req, `verify=${token}`)}\n\nThis link expires in 48 hours.`
  });
}
const hostSession = (publisher) => ({ token: signPublisherToken(publisher), publisher: { id: publisher.id, name: publisher.name, email: publisher.email } });

router.post('/register', authTokenLimiter, asyncHandler(async (req, res) => {
  if (process.env.PUBLIC_REGISTRATION === 'false') return res.status(403).json({ error: 'Accounts are created by your administrator. Contact your internal team.' });
  const { name, email, password } = req.body || {};
  const checked = cleanString(name, { fieldName: 'name', max: SHORT_MAX });
  if (checked.error) return res.status(400).json({ error: checked.error });
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return res.status(400).json({ error: 'Enter a valid email address' });
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) return res.status(400).json({ error: 'Password must contain 12–128 characters' });
  const passwordHash = await hashPassword(password);
  try {
    // With email configured, a self-registered account must confirm its
    // address before it can sign in.
    const verify = mailer.configured();
    const { rows } = await db.query('INSERT INTO publishers (name, email, password_hash, api_key_hash, email_verified) VALUES ($1,$2,$3,$4,$5) RETURNING id,name,email', [checked.value, email.trim().toLowerCase(), passwordHash, hashApiKey(randomBytes(32).toString('hex')), !verify]);
    if (verify) {
      await sendVerification(req, rows[0]);
      return res.status(201).json({ verificationRequired: true, email: rows[0].email });
    }
    return res.status(201).json(hostSession(rows[0]));
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'An account with that email already exists. Sign in instead.' });
    throw error;
  }
}));
router.post('/login', authTokenLimiter, asyncHandler(async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || email.length > 254 || password.length > 128) return res.status(400).json({ error: 'Email and password are required' });
  const { rows } = await db.query('SELECT * FROM publishers WHERE email = $1', [email.trim().toLowerCase()]);
  const publisher = rows[0];
  const valid = await verifyPassword(password, publisher?.password_hash);
  if (!publisher?.password_hash || !valid || publisher.banned) return res.status(401).json({ error: 'Email or password is incorrect, or the account is unavailable' });
  if (!publisher.email_verified) return res.status(403).json({ error: 'Confirm your email address first. Check your inbox for the link.', verificationRequired: true });
  res.json(hostSession(publisher));
}));

// Always answers the same way, so the form cannot be used to find out which
// addresses have accounts.
router.post('/password/forgot', authTokenLimiter, asyncHandler(async (req, res) => {
  const { email } = req.body || {};
  if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email address' });
  const { rows } = await db.query('SELECT id, name, email FROM publishers WHERE email = $1 AND deleted_at IS NULL AND banned = FALSE AND password_hash IS NOT NULL', [email.trim().toLowerCase()]);
  if (rows[0]) {
    const token = await accountTokens.issue(rows[0].id, 'reset', 1);
    deliver({
      to: rows[0].email,
      subject: 'Reset your Vivent password',
      text: `Hi ${rows[0].name},\n\nChoose a new password here:\n${accountTokens.link(req, `reset=${token}`)}\n\nThis link expires in 1 hour. If you did not ask for it, ignore this email.`
    });
  }
  res.status(202).json({ sent: true, emailConfigured: mailer.configured() });
}));

router.post('/password/reset', authTokenLimiter, asyncHandler(async (req, res) => {
  const { token, password } = req.body || {};
  if (!validPassword(password)) return res.status(400).json({ error: 'Password must contain 12–128 characters' });
  const publisherId = await accountTokens.consume(token, 'reset');
  if (!publisherId) return res.status(400).json({ error: 'This reset link is invalid, used or expired. Request a new one.' });
  // Signs out every existing session, and a reset link reaching the inbox
  // also proves the address.
  const { rows } = await db.query(
    `UPDATE publishers SET password_hash = $2, sessions_valid_after = NOW(), email_verified = TRUE
     WHERE id = $1 AND deleted_at IS NULL AND banned = FALSE RETURNING id, name, email`,
    [publisherId, await hashPassword(password)]
  );
  if (!rows[0]) return res.status(400).json({ error: 'This account is unavailable' });
  res.json(hostSession(rows[0]));
}));

router.post('/email/verify', authTokenLimiter, asyncHandler(async (req, res) => {
  const publisherId = await accountTokens.consume((req.body || {}).token, 'verify');
  if (!publisherId) return res.status(400).json({ error: 'This confirmation link is invalid, used or expired. Sign in to get a new one.' });
  const { rows } = await db.query('UPDATE publishers SET email_verified = TRUE WHERE id = $1 AND deleted_at IS NULL AND banned = FALSE RETURNING id, name, email', [publisherId]);
  if (!rows[0]) return res.status(400).json({ error: 'This account is unavailable' });
  res.json(hostSession(rows[0]));
}));

router.post('/email/resend', authTokenLimiter, asyncHandler(async (req, res) => {
  const { email } = req.body || {};
  if (!validEmail(email)) return res.status(400).json({ error: 'Enter a valid email address' });
  const { rows } = await db.query('SELECT id, name, email FROM publishers WHERE email = $1 AND email_verified = FALSE AND deleted_at IS NULL AND banned = FALSE', [email.trim().toLowerCase()]);
  if (rows[0]) await sendVerification(req, rows[0]);
  res.status(202).json({ sent: true });
}));
router.get('/me', requirePublisher, (req, res) => res.json({ publisher: { id: req.publisher.id, name: req.publisher.name } }));

// The mobile app trades its provisioned API key for a short-lived publisher
// JWT, which then authorizes every event lifecycle call.
router.post('/token', authTokenLimiter, asyncHandler(async (req, res) => {
  const { apiKey } = req.body || {};

  const apiKeyCheck = cleanString(apiKey, { fieldName: 'apiKey', max: SHORT_MAX });
  if (apiKeyCheck.error) {
    return res.status(400).json({ error: apiKeyCheck.error });
  }

  const publisher = await authenticateApiKey(apiKeyCheck.value);

  if (!publisher) {
    return res.status(401).json({ error: 'Unknown API key' });
  }
  if (publisher.banned) {
    return res.status(403).json({ error: 'Publisher is banned', reason: publisher.banned_reason });
  }

  return res.json({
    token: signPublisherToken(publisher),
    publisher: { id: publisher.id, name: publisher.name }
  });
}));

// A cameraman or co-host trades the access token the host gave them for an
// event-scoped JWT. They never receive publisher credentials, so this token
// can only ever act on the one event it was granted for.
router.post('/event-token', authTokenLimiter, asyncHandler(async (req, res) => {
  const { accessToken } = req.body || {};

  const accessTokenCheck = cleanString(accessToken, { fieldName: 'accessToken', max: SHORT_MAX });
  if (accessTokenCheck.error) {
    return res.status(400).json({ error: accessTokenCheck.error });
  }

  const grant = await authenticateAccessToken(accessTokenCheck.value);
  if (!grant) {
    return res.status(401).json({ error: 'Unknown, revoked, or expired access token' });
  }

  return res.json({
    token: signEventAccessToken(grant),
    eventId: grant.event_id,
    role: grant.role,
    label: grant.label,
    permissions: permissionsFor(grant.role)
  });
}));

module.exports = router;
