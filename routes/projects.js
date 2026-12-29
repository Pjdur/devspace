const express = require("express");
const path = require("path");
const chokidar = require("chokidar");
const router = express.Router();
const {
  createProject,
  createProjectDirectory,
  deleteProject,
  deleteProjectEntry,
  getProject,
  listProjectFiles,
  listProjects,
  moveProjectEntry,
  readProjectFile,
  renameProjectEntry,
  writeProjectFile,
} = require("../lib/projects");
const { getUser } = require("../lib/auth");
const { allowsLocalOrigin } = require("../lib/local-origin");
const { createProjectVenv } = require("../lib/sandbox");

function requireUser(req, res) {
  if (!allowsLocalOrigin(req.get("origin"), req.get("host"))) {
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

function sendError(res, error) {
  const status =
    error.statusCode ||
    (error.message === "Project not found." ||
    error.message === "File or folder not found."
      ? 404
      : 400);
  return res
    .status(status)
    .json({ error: error.message || "Project request failed." });
}

router.get("/", async function (req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    return res.json({ projects: await listProjects(user.id) });
  } catch (error) {
    return sendError(res, error);
  }
});

router.post("/", async function (req, res) {
  if (!req.is("application/json")) {
    return res
      .status(415)
      .json({ error: "Requests must use application/json." });
  }
  const user = requireUser(req, res);
  if (!user) return;
  try {
    return res
      .status(201)
      .json({ project: await createProject(user, req.body?.name) });
  } catch (error) {
    return sendError(res, error);
  }
});

router.delete("/:projectId", async function (req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    return res.json({
      project: await deleteProject(user.id, req.params.projectId),
    });
  } catch (error) {
    return sendError(res, error);
  }
});

router.get("/:projectId/files", async function (req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const result = await listProjectFiles(
      user.id,
      req.params.projectId,
      req.query.path || "",
    );
    return res.json(result);
  } catch (error) {
    return sendError(res, error);
  }
});

router.get("/:projectId/file", async function (req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    return res.json(
      await readProjectFile(user.id, req.params.projectId, req.query.path),
    );
  } catch (error) {
    return sendError(res, error);
  }
});

router.put("/:projectId/file", async function (req, res) {
  if (!req.is("application/json")) {
    return res
      .status(415)
      .json({ error: "Requests must use application/json." });
  }
  const user = requireUser(req, res);
  if (!user) return;
  try {
    await getProject(user.id, req.params.projectId);
    return res.json(
      await writeProjectFile(
        user.id,
        req.params.projectId,
        req.body?.path,
        req.body?.content,
      ),
    );
  } catch (error) {
    return sendError(res, error);
  }
});

router.post("/:projectId/folder", async function (req, res) {
  if (!req.is("application/json")) {
    return res
      .status(415)
      .json({ error: "Requests must use application/json." });
  }
  const user = requireUser(req, res);
  if (!user) return;
  try {
    await getProject(user.id, req.params.projectId);
    return res
      .status(201)
      .json(
        await createProjectDirectory(
          user.id,
          req.params.projectId,
          req.body?.path,
        ),
      );
  } catch (error) {
    return sendError(res, error);
  }
});

router.get("/:projectId/watch", async function (req, res) {
  const user = requireUser(req, res);
  if (!user) return;

  let project;
  try {
    project = await getProject(user.id, req.params.projectId);
  } catch (error) {
    return sendError(res, error);
  }

  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();

  const hiddenDirs = new Set([
    ".git",
    ".ide-build",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
  ]);
  let debounceTimer = null;
  let closed = false;

  const watcher = chokidar.watch(project.root, {
    ignoreInitial: true,
    usePolling: true,
    interval: 800,
    binaryInterval: 1500,
    depth: 12,
    ignored: (targetPath) => {
      const base = path.basename(targetPath);
      if (base === ".ide-project.json") return true;
      const rel = path.relative(project.root, targetPath);
      if (!rel || rel === ".") return false;
      return rel.split(/[\\/]+/).some((part) => hiddenDirs.has(part));
    },
  });

  function scheduleTreeEvent() {
    if (closed) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (!closed) {
        res.write("event: tree\ndata: {}\n\n");
      }
    }, 150);
  }

  watcher.on("add", scheduleTreeEvent);
  watcher.on("addDir", scheduleTreeEvent);
  watcher.on("unlink", scheduleTreeEvent);
  watcher.on("unlinkDir", scheduleTreeEvent);
  watcher.on("error", () => {
    // Keep stream alive; client will still work on manual refresh.
  });

  const keepaliveTimer = setInterval(() => {
    if (!closed) res.write(": keepalive\n\n");
  }, 25_000);
  keepaliveTimer.unref();

  req.on("close", () => {
    closed = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    clearInterval(keepaliveTimer);
    void watcher.close();
  });
});

router.post("/:projectId/rename", async function (req, res) {
  if (!req.is("application/json")) {
    return res
      .status(415)
      .json({ error: "Requests must use application/json." });
  }
  const user = requireUser(req, res);
  if (!user) return;
  try {
    return res.json({
      entry: await renameProjectEntry(
        user.id,
        req.params.projectId,
        req.body?.path,
        req.body?.name,
      ),
    });
  } catch (error) {
    return sendError(res, error);
  }
});

router.post("/:projectId/move", async function (req, res) {
  if (!req.is("application/json")) {
    return res
      .status(415)
      .json({ error: "Requests must use application/json." });
  }
  const user = requireUser(req, res);
  if (!user) return;
  try {
    return res.json({
      entry: await moveProjectEntry(
        user.id,
        req.params.projectId,
        req.body?.path,
        req.body?.targetDir,
      ),
    });
  } catch (error) {
    return sendError(res, error);
  }
});

router.delete("/:projectId/entry", async function (req, res) {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    return res.json(
      await deleteProjectEntry(user.id, req.params.projectId, req.query.path),
    );
  } catch (error) {
    return sendError(res, error);
  }
});

router.post("/:projectId/venv", async function (req, res) {
  const user = requireUser(req, res);
  if (!user) return;

  try {
    const project = await getProject(user.id, req.params.projectId);
    await createProjectVenv(project.root);
    return res.status(201).json({ ok: true, hasVenv: true });
  } catch (error) {
    return sendError(res, error);
  }
});

module.exports = router;
