const express = require('express');
const router = express.Router();
const { createTerminalSession, getTerminalSession } = require('../lib/terminal');
const { LANGUAGES } = require('../lib/runner');
const { allowsLocalOrigin } = require('../lib/local-origin');

const MAX_CODE_LENGTH = 200_000;

function isSameOrigin(req) {
  return allowsLocalOrigin(req.get('origin'), req.get('host'));
}

router.post('/', async function (req, res) {
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must use application/json.' });
  }
  if (!isSameOrigin(req)) {
    return res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
  }

  const cols = Number.isInteger(req.body?.cols) ? Math.min(500, Math.max(2, req.body.cols)) : 100;
  const rows = Number.isInteger(req.body?.rows) ? Math.min(300, Math.max(2, req.body.rows)) : 30;

  try {
    const session = await createTerminalSession(cols, rows);
    return res.status(201).json({
      terminalId: session.id,
      shell: session.shell
    });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Could not start a terminal.' });
  }
});

router.post('/:id/run', async function (req, res) {
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must use application/json.' });
  }
  if (!isSameOrigin(req)) {
    return res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
  }

  const session = getTerminalSession(req.params.id);
  if (!session) {
    return res.status(404).json({ error: 'Terminal session not found.' });
  }

  const { language, code } = req.body || {};
  if (typeof language !== 'string' || !Object.prototype.hasOwnProperty.call(LANGUAGES, language)) {
    return res.status(400).json({ error: `Unsupported language "${language}".` });
  }
  if (typeof code !== 'string') {
    return res.status(400).json({ error: 'The "code" field must be a string.' });
  }
  if (code.length > MAX_CODE_LENGTH) {
    return res.status(413).json({ error: 'Code is too large (max 200 KB).' });
  }

  try {
    const command = await session.runCode(language, code);
    return res.json({ command });
  } catch (error) {
    return res.status(409).json({ error: error.message || 'Could not run code in the terminal.' });
  }
});

module.exports = router;
