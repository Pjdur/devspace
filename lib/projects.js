const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");
const { PROJECTS_ROOT } = require("./auth");

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TREE_DEPTH = 12;
const MAX_TREE_ENTRIES = 2000;
const HIDDEN_DIRECTORIES = new Set([
  ".git",
  ".ide-build",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
]);

function isUuid(value) {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function getUserProjectsRoot(userId) {
  if (!isUuid(userId)) throw new Error("Invalid user ID.");
  return path.join(PROJECTS_ROOT, userId);
}

function getProjectRoot(userId, projectId) {
  if (!isUuid(projectId)) throw new Error("Invalid project ID.");
  return path.join(getUserProjectsRoot(userId), projectId);
}

function isInsideRoot(root, target) {
  const relative = path.relative(root, target);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function resolveRelativePath(root, relativePath) {
  if (
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    relativePath.length > 500 ||
    relativePath.includes("\0") ||
    path.posix.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    /^[a-zA-Z]:/.test(relativePath)
  ) {
    throw new Error("Enter a valid project-relative file path.");
  }

  const normalized = path.normalize(relativePath.replace(/[\\/]+/g, path.sep));
  const target = path.resolve(root, normalized);
  if (!isInsideRoot(root, target)) {
    throw new Error("File paths must stay inside the selected project.");
  }
  return target;
}

async function getProject(userId, projectId) {
  const root = getProjectRoot(userId, projectId);
  try {
    const rootStat = await fs.lstat(root);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error("Project not found.");
    }
    const metadata = JSON.parse(
      await fs.readFile(path.join(root, ".ide-project.json"), "utf8"),
    );
    if (metadata.id !== projectId) throw new Error("Project not found.");
    return { ...metadata, root };
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) {
      throw new Error("Project not found.");
    }
    throw error;
  }
}

async function createProject(user, name) {
  const projectName = typeof name === "string" ? name.trim() : "";
  if (
    projectName.length < 1 ||
    projectName.length > 60 ||
    /[\x00-\x1f<>:"/\\|?*]/.test(projectName) ||
    projectName === "." ||
    projectName === ".."
  ) {
    throw new Error(
      "Project name must be 1–60 characters and cannot contain path or control characters.",
    );
  }

  const projectId = crypto.randomUUID();
  const root = getProjectRoot(user.id, projectId);
  const metadata = {
    id: projectId,
    name: projectName,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await fs.mkdir(root, { recursive: false });
  try {
    await fs.writeFile(
      path.join(root, ".ide-project.json"),
      JSON.stringify(metadata, null, 2),
      "utf8",
    );
    await fs.writeFile(
      path.join(root, "app.py"),
      'print("Hello from your project!")\n',
      "utf8",
      { flag: "wx" },
    );
  } catch (error) {
    await fs.rm(root, { recursive: true, force: true });
    throw error;
  }
  return metadata;
}

async function listProjects(userId) {
  const userRoot = getUserProjectsRoot(userId);
  await fs.mkdir(userRoot, { recursive: true });
  const entries = await fs.readdir(userRoot, { withFileTypes: true });
  const projects = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const metadata = JSON.parse(
        await fs.readFile(
          path.join(userRoot, entry.name, ".ide-project.json"),
          "utf8",
        ),
      );
      if (metadata.id === entry.name) {
        projects.push({
          id: metadata.id,
          name: metadata.name,
          createdAt: metadata.createdAt,
          updatedAt: metadata.updatedAt,
        });
      }
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError))
        throw error;
    }
  }

  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

async function assertNoSymlinkComponents(root, target, includeTarget) {
  const relative = path.relative(root, target);
  if (relative && !isInsideRoot(root, target)) {
    throw new Error("File paths must stay inside the selected project.");
  }

  const parts = relative ? relative.split(path.sep) : [];
  const componentCount = includeTarget
    ? parts.length
    : Math.max(0, parts.length - 1);
  let current = root;
  for (let index = 0; index < componentCount; index++) {
    current = path.join(current, parts[index]);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) {
        throw new Error("Project files cannot use symbolic links.");
      }
      if (index < componentCount - 1 && !stat.isDirectory()) {
        throw new Error("A parent path component is not a directory.");
      }
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
  }
}

async function listProjectFiles(userId, projectId, relativeDirectory = "") {
  const project = await getProject(userId, projectId);
  const directory = relativeDirectory
    ? resolveRelativePath(project.root, relativeDirectory)
    : project.root;
  await assertNoSymlinkComponents(project.root, directory, true);

  const stat = await fs.stat(directory);
  if (!stat.isDirectory())
    throw new Error("The selected path is not a folder.");

  let entryCount = 0;
  async function readDirectory(current, relative, depth) {
    if (depth > MAX_TREE_DEPTH || entryCount >= MAX_TREE_ENTRIES) return [];
    const entries = await fs.readdir(current, { withFileTypes: true });
    const items = [];

    for (const entry of entries) {
      if (entry.name === ".ide-project.json" || entry.isSymbolicLink())
        continue;
      if (entry.isDirectory() && HIDDEN_DIRECTORIES.has(entry.name)) continue;
      entryCount++;
      if (entryCount > MAX_TREE_ENTRIES) break;

      const itemPath = relative ? path.join(relative, entry.name) : entry.name;
      if (entry.isDirectory()) {
        items.push({
          name: entry.name,
          path: itemPath,
          type: "directory",
          children: await readDirectory(
            path.join(current, entry.name),
            itemPath,
            depth + 1,
          ),
        });
      } else if (entry.isFile()) {
        items.push({ name: entry.name, path: itemPath, type: "file" });
      }
    }

    return items.sort((a, b) => {
      if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  let hasVenv = false;
  try {
    const venvStat = await fs.lstat(path.join(project.root, ".venv"));
    hasVenv = !venvStat.isSymbolicLink() && venvStat.isDirectory();
  } catch {
    hasVenv = false;
  }

  return {
    project: { id: project.id, name: project.name },
    path: relativeDirectory,
    items: await readDirectory(directory, relativeDirectory, 0),
    truncated: entryCount >= MAX_TREE_ENTRIES,
    hasVenv,
  };
}

async function readProjectFile(userId, projectId, relativePath) {
  const project = await getProject(userId, projectId);
  const target = resolveRelativePath(project.root, relativePath);
  await assertNoSymlinkComponents(project.root, target, true);

  const stat = await fs.stat(target);
  if (!stat.isFile()) throw new Error("The selected path is not a file.");
  if (stat.size > MAX_FILE_BYTES)
    throw new Error("File is too large to open (max 1 MB).");
  return {
    path: relativePath.replace(/\\/g, "/"),
    content: await fs.readFile(target, "utf8"),
  };
}

async function touchProjectMetadata(project) {
  const metadataPath = path.join(project.root, ".ide-project.json");
  const metadata = {
    id: project.id,
    name: project.name,
    createdAt: project.createdAt,
    updatedAt: new Date().toISOString(),
  };
  await fs.writeFile(metadataPath, JSON.stringify(metadata, null, 2), "utf8");
}

async function writeProjectFile(userId, projectId, relativePath, content) {
  if (typeof content !== "string")
    throw new Error("File content must be text.");
  if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) {
    throw new Error("File is too large (max 1 MB).");
  }

  const project = await getProject(userId, projectId);
  const target = resolveRelativePath(project.root, relativePath);
  const relative = path.relative(project.root, target);
  const parts = relative.split(path.sep);
  let parent = project.root;
  await assertNoSymlinkComponents(project.root, project.root, true);

  for (const part of parts.slice(0, -1)) {
    parent = path.join(parent, part);
    try {
      const stat = await fs.lstat(parent);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error("A parent path component is not a regular folder.");
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await fs.mkdir(parent);
    }
  }

  try {
    const existing = await fs.lstat(target);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error("The selected path is not a regular file.");
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  await fs.writeFile(target, content, "utf8");
  await touchProjectMetadata(project);
  return { path: relativePath.replace(/\\/g, "/") };
}

async function createProjectDirectory(userId, projectId, relativePath) {
  const project = await getProject(userId, projectId);
  const target = resolveRelativePath(project.root, relativePath);
  await assertNoSymlinkComponents(project.root, target, false);

  const parent = path.dirname(target);
  let parentStat;
  try {
    parentStat = await fs.lstat(parent);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error("The selected folder does not exist.");
    }
    throw error;
  }
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw new Error("The selected path is not a regular folder.");
  }

  try {
    await fs.mkdir(target);
  } catch (error) {
    if (error.code === "EEXIST") {
      throw new Error("A file or folder with that name already exists.");
    }
    throw error;
  }

  await touchProjectMetadata(project);
  return { path: relativePath.replace(/\\/g, "/") };
}

async function deleteProjectEntry(userId, projectId, relativePath) {
  const project = await getProject(userId, projectId);
  const target = resolveRelativePath(project.root, relativePath);
  if (path.basename(target) === ".ide-project.json") {
    throw new Error("Cannot delete project metadata.");
  }
  await assertNoSymlinkComponents(project.root, target, true);

  let stat;
  try {
    stat = await fs.lstat(target);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error("File or folder not found.");
    }
    throw error;
  }

  if (stat.isSymbolicLink()) {
    throw new Error("Project files cannot use symbolic links.");
  }

  await fs.rm(target, { recursive: true, force: false });
  await touchProjectMetadata(project);
  return {
    path: relativePath.replace(/\\/g, "/"),
    type: stat.isDirectory() ? "directory" : "file",
  };
}

function normalizeEntryName(name) {
  if (typeof name !== "string") {
    throw new Error("Enter a valid name.");
  }
  const trimmed = name.trim();
  if (
    trimmed.length < 1 ||
    trimmed.length > 120 ||
    trimmed === "." ||
    trimmed === ".." ||
    /[\\/]/.test(trimmed) ||
    /[\x00-\x1f<>:"|?*]/.test(trimmed)
  ) {
    throw new Error(
      "Names must be 1–120 characters and cannot contain path, control, or reserved characters.",
    );
  }
  return trimmed;
}

async function getExistingEntry(project, relativePath) {
  const target = resolveRelativePath(project.root, relativePath);
  if (path.basename(target) === ".ide-project.json") {
    throw new Error("Cannot change project metadata.");
  }
  await assertNoSymlinkComponents(project.root, target, true);
  let stat;
  try {
    stat = await fs.lstat(target);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error("File or folder not found.");
    }
    throw error;
  }
  if (stat.isSymbolicLink()) {
    throw new Error("Project files cannot use symbolic links.");
  }
  return { target, stat };
}

async function renameProjectEntry(userId, projectId, relativePath, newName) {
  const project = await getProject(userId, projectId);
  const name = normalizeEntryName(newName);
  if (name === ".ide-project.json") {
    throw new Error("That name is reserved.");
  }
  const { target, stat } = await getExistingEntry(project, relativePath);
  const destination = path.join(path.dirname(target), name);
  if (!isInsideRoot(project.root, destination)) {
    throw new Error("File paths must stay inside the selected project.");
  }

  const samePath = destination === target;
  const caseOnlyRename =
    process.platform === "win32" &&
    destination.toLowerCase() === target.toLowerCase();
  if (!samePath) {
    if (!caseOnlyRename) {
      try {
        await fs.lstat(destination);
        throw new Error("A file or folder with that name already exists.");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    await fs.rename(target, destination);
    await touchProjectMetadata(project);
  }

  return {
    path: path.relative(project.root, destination).replace(/\\/g, "/"),
    oldPath: relativePath.replace(/\\/g, "/"),
    type: stat.isDirectory() ? "directory" : "file",
  };
}

async function moveProjectEntry(
  userId,
  projectId,
  relativePath,
  targetDirectory,
) {
  const project = await getProject(userId, projectId);
  const { target, stat } = await getExistingEntry(project, relativePath);

  const destDir = targetDirectory
    ? resolveRelativePath(project.root, targetDirectory)
    : project.root;
  await assertNoSymlinkComponents(project.root, destDir, true);
  let destStat;
  try {
    destStat = await fs.lstat(destDir);
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error("The destination folder does not exist.");
    }
    throw error;
  }
  if (destStat.isSymbolicLink() || !destStat.isDirectory()) {
    throw new Error("The destination is not a folder.");
  }

  const destination = path.join(destDir, path.basename(target));
  if (stat.isDirectory()) {
    const destRel = path.relative(target, destDir);
    if (
      destRel === "" ||
      (destRel !== ".." &&
        !destRel.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(destRel))
    ) {
      throw new Error("Cannot move a folder into itself.");
    }
  }

  if (destination === target) {
    return {
      path: relativePath.replace(/\\/g, "/"),
      oldPath: relativePath.replace(/\\/g, "/"),
      type: stat.isDirectory() ? "directory" : "file",
    };
  }

  try {
    await fs.lstat(destination);
    throw new Error("A file or folder with that name already exists.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  await fs.rename(target, destination);
  await touchProjectMetadata(project);
  return {
    path: path.relative(project.root, destination).replace(/\\/g, "/"),
    oldPath: relativePath.replace(/\\/g, "/"),
    type: stat.isDirectory() ? "directory" : "file",
  };
}

async function deleteProject(userId, projectId) {
  const project = await getProject(userId, projectId);
  await fs.rm(project.root, { recursive: true, force: false });
  return { id: project.id, name: project.name };
}

module.exports = {
  createProject,
  createProjectDirectory,
  deleteProject,
  deleteProjectEntry,
  getProject,
  getProjectRoot,
  listProjectFiles,
  listProjects,
  moveProjectEntry,
  readProjectFile,
  renameProjectEntry,
  writeProjectFile,
};
