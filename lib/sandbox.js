const { execFile } = require("child_process");
const process = require("process");

const SANDBOX_IMAGE = process.env.IDE_SANDBOX_IMAGE || "ide-sandbox:latest";
const DOCKER_BIN =
  process.env.IDE_DOCKER_BIN ||
  (process.platform === "win32" ? "docker.exe" : "docker");
const DOCKER_TIMEOUT_MS = 30_000;

function runDocker(args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      DOCKER_BIN,
      args,
      {
        windowsHide: true,
        timeout: options.timeout || DOCKER_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || stdout || error.message).trim();
          const failure = new Error(detail || "Docker command failed.");
          failure.code = error.code;
          failure.killed = error.killed;
          failure.signal = error.signal;
          failure.stderr = detail;
          reject(failure);
          return;
        }
        resolve(String(stdout || "").trim());
      },
    );
  });
}

function dockerErrorMessage(error) {
  const detail = error && error.stderr ? error.stderr.toLowerCase() : "";
  if (
    (error && error.code === "ENOENT") ||
    detail.includes("is not recognized") ||
    detail.includes("command not found")
  ) {
    return "Docker is not installed or not on the server PATH. Install Docker Desktop and restart the DevSpace server.";
  }
  if (error && (error.killed || error.code === "ETIMEDOUT")) {
    return "Docker did not respond in time. Make sure Docker Desktop is running and not busy.";
  }
  if (
    detail.includes("cannot connect") ||
    detail.includes("failed to connect") ||
    detail.includes("error during connect") ||
    detail.includes("docker daemon") ||
    detail.includes("pipe/dockerdesktop") ||
    detail.includes("is the docker daemon running") ||
    detail.includes("the system cannot find the file specified")
  ) {
    return "Docker Desktop is not running. Start Docker Desktop and try again.";
  }
  return "Could not reach Docker. Make sure Docker Desktop is running.";
}

async function assertSandboxReady() {
  try {
    await runDocker(["image", "inspect", SANDBOX_IMAGE]);
  } catch (error) {
    const detail = error.stderr || "";
    if (detail.toLowerCase().includes("no such image")) {
      throw new Error(
        `The sandbox image "${SANDBOX_IMAGE}" is not built. Run "npm run sandbox:build" and try again.`,
      );
    }
    throw new Error(dockerErrorMessage(error));
  }
}

async function removeContainer(containerName) {
  if (!containerName) return;
  try {
    await runDocker(["rm", "-f", containerName]);
  } catch {
    // The container may already have exited; --rm removes it automatically.
  }
}

async function cleanupStaleSandboxes() {
  try {
    const output = await runDocker(
      ["ps", "-aq", "--filter", "label=ide.sandbox=1"],
      { timeout: 10_000 },
    );
    if (!output) return;
    await Promise.all(
      output
        .split(/\r?\n/)
        .filter(Boolean)
        .map(async (containerId) => {
          try {
            await runDocker(["rm", "-f", containerId], { timeout: 10_000 });
          } catch {
            // Best-effort cleanup on startup.
          }
        }),
    );
  } catch {
    // DevSpace remains usable for editing while Docker is unavailable.
  }
}

async function createProjectVenv(projectRoot) {
  await assertSandboxReady();
  try {
    await runDocker(
      [
        "run",
        "--rm",
        "--init",
        "--label",
        "ide.sandbox=1",
        "--user",
        "1000:1000",
        "--workdir",
        "/workspace",
        "--mount",
        `type=bind,source=${projectRoot},target=/workspace`,
        "--network",
        "none",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--memory",
        "512m",
        "--cpus",
        "1",
        "--pids-limit",
        "128",
        SANDBOX_IMAGE,
        "python3",
        "-m",
        "venv",
        "/workspace/.venv",
      ],
      { timeout: 180_000 },
    );
  } catch (error) {
    if (error.killed || error.code === "ETIMEDOUT") {
      const timeoutError = new Error(
        "Creating the virtual environment timed out. Try again, or install packages with pip directly (they persist in your user package folder).",
      );
      timeoutError.statusCode = 504;
      throw timeoutError;
    }
    error.statusCode = 500;
    throw error;
  }
}

module.exports = {
  DOCKER_BIN,
  SANDBOX_IMAGE,
  assertSandboxReady,
  cleanupStaleSandboxes,
  createProjectVenv,
  removeContainer,
  runDocker,
};
