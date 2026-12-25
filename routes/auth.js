const express = require('express');
const router = express.Router();
const {
  createSession,
  destroySession,
  getUser,
  hasAccounts,
  login,
  register
} = require('../lib/auth');
const { allowsLocalOrigin } = require('../lib/local-origin');

function isSameOrigin(req) {
  return allowsLocalOrigin(req.get('origin'), req.get('host'));
}

router.get('/status', async function (req, res) {
  try {
    return res.json({ hasAccounts: await hasAccounts() });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not read account status.' });
  }
});

router.get('/me', function (req, res) {
  return res.json({ user: getUser(req) });
});

router.post('/register', async function (req, res) {
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must use application/json.' });
  }
  if (!isSameOrigin(req)) {
    return res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
  }

  try {
    const user = await register(req.body?.username, req.body?.password);
    createSession(res, user);
    return res.status(201).json({ user });
  } catch (error) {
    const status = error.code === 'EEXIST' || error.message === 'That username is already in use.' ? 409 : 400;
    return res.status(status).json({ error: error.message || 'Could not create the account.' });
  }
});

router.post('/login', async function (req, res) {
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must use application/json.' });
  }
  if (!isSameOrigin(req)) {
    return res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
  }

  try {
    const user = await login(req.body?.username, req.body?.password);
    createSession(res, user);
    return res.json({ user });
  } catch (error) {
    const status = error.message === 'Username or password is incorrect.' ? 401 : 500;
    return res.status(status).json({ error: error.message || 'Could not sign in.' });
  }
});

router.post('/logout', function (req, res) {
  if (!isSameOrigin(req)) {
    return res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
  }
  destroySession(req, res);
  return res.json({ ok: true });
});

module.exports = router;
