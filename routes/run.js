const express = require('express');
const router = express.Router();
const { createTerminalSession, getTerminalSession } = require('../lib/terminal');
const { LANGUAGES } = require('../lib/runner');
const { allowsLocalOrigin } = require('../lib/local-origin');
const { getProject, writeProjectFile } = require('../lib/projects');
const { getUser } = require('../lib/auth');

const MAX_CODE_LENGTH = 200_000;

function isSameOrigin(req) {
  return allowsLocalOrigin(req.get('origin'), req.get('host'));
}

function requireUser(req, res) {
  if (!isSameOrigin(req)) {
    res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
    return null;
  }
  const user = getUser(req);
  if (!user) {
    res.status(401).json({ error: 'Please sign in.' });
    return null;
  }
  return user;
}

router.post('/', async function (req, res) {
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must use application/json.' });
  }
  const user = requireUser(req, res);
  if (!user) return;

  const cols = Number.isInteger(req.body?.cols) ? Math.min(500, Math.max(2, req.body.cols)) : 100;
  const rows = Number.isInteger(req.body?.rows) ? Math.min(300, Math.max(2, req.body.rows)) : 30;
  const { projectId } = req.body || {};
  if (typeof projectId !== 'string') {
    return res.status(400).json({ error: 'Choose a project before opening a terminal.' });
  }

  try {
    const session = await createTerminalSession(cols, rows, user.id, projectId);
    return res.status(201).json({
      terminalId: session.id,
      shell: session.shell
    });
  } catch (error) {
    const status = error.statusCode || (error.message === 'Project not found.' ? 404 : 500);
    return res.status(status).json({ error: error.message || 'Could not start a terminal.' });
  }
});

router.post('/:id/run', async function (req, res) {
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must use application/json.' });
  }
  const user = requireUser(req, res);
  if (!user) return;

  const session = getTerminalSession(req.params.id, user.id);
  if (!session) {
    return res.status(404).json({ error: 'Terminal session not found.' });
  }

  const { language, path: filePath, code } = req.body || {};
  if (typeof language !== 'string' || !Object.prototype.hasOwnProperty.call(LANGUAGES, language)) {
    return res.status(400).json({ error: `Unsupported language "${language}".` });
  }
  if (typeof code !== 'string') {
    return res.status(400).json({ error: 'The "code" field must be a string.' });
  }
  if (typeof filePath !== 'string') {
    return res.status(400).json({ error: 'Select a project file before running it.' });
  }
  if (code.length > MAX_CODE_LENGTH) {
    return res.status(413).json({ error: 'Code is too large (max 200 KB).' });
  }

  try {
    await getProject(user.id, session.projectId);
    await writeProjectFile(user.id, session.projectId, filePath, code);
    const command = await session.runCode(language, filePath);
    return res.json({ command });
  } catch (error) {
    return res.status(409).json({ error: error.message || 'Could not run code in the terminal.' });
  }
});

module.exports = router;
