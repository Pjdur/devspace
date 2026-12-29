const express = require("express");
const router = express.Router();
const { createTerminalSession } = require("../lib/terminal");
const { allowsLocalOrigin } = require("../lib/local-origin");
const { getUser } = require("../lib/auth");

function isSameOrigin(req) {
  return allowsLocalOrigin(req.get("origin"), req.get("host"));
}

function requireUser(req, res) {
  if (!isSameOrigin(req)) {
    res.status(403).json({ error: "Cross-origin requests are not allowed." });
    return null;
  }
  const user = getUser(req);
  if (!user) {
    res.status(401).json({ error: "Please sign in." });
    return null;
  }
  return user;
}

router.post("/", async function (req, res) {
  if (!req.is("application/json")) {
    return res
      .status(415)
      .json({ error: "Requests must use application/json." });
  }
  const user = requireUser(req, res);
  if (!user) return;

  const cols = Number.isInteger(req.body?.cols)
    ? Math.min(500, Math.max(2, req.body.cols))
    : 100;
  const rows = Number.isInteger(req.body?.rows)
    ? Math.min(300, Math.max(2, req.body.rows))
    : 30;
  const { projectId } = req.body || {};
  if (typeof projectId !== "string") {
    return res
      .status(400)
      .json({ error: "Choose a project before opening a terminal." });
  }

  try {
    const session = await createTerminalSession(cols, rows, user.id, projectId);
    return res.status(201).json({
      terminalId: session.id,
      shell: session.shell,
    });
  } catch (error) {
    const status =
      error.statusCode || (error.message === "Project not found." ? 404 : 500);
    return res
      .status(status)
      .json({ error: error.message || "Could not start a terminal." });
  }
});

module.exports = router;
