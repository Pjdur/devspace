const express = require("express");
const router = express.Router();
const {
  createProject,
  createProjectDirectory,
  getProject,
  listProjectFiles,
  listProjects,
  readProjectFile,
  writeProjectFile,
} = require("../lib/projects");
const { getUser } = require("../lib/auth");
const { allowsLocalOrigin } = require("../lib/local-origin");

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
  const status = error.message === "Project not found." ? 404 : 400;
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

module.exports = router;
