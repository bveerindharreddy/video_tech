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
