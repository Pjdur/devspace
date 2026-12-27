const crypto = require("crypto");
const fs = require("fs/promises");
const net = require("net");
const os = require("os");
const path = require("path");
const pty = require("node-pty");
const { WebSocket } = require("ws");
const { DATA_ROOT } = require("./auth");
const { LANGUAGES, buildRunCommand } = require("./runner");
const { allowsLocalOrigin } = require("./local-origin");
const { getProject } = require("./projects");
const {
  DOCKER_BIN,
  SANDBOX_IMAGE,
  assertSandboxReady,
  removeContainer,
} = require("./sandbox");

const MAX_SESSIONS = 2;
const MAX_PENDING_OUTPUT = 256 * 1024;
const CONNECT_TIMEOUT_MS = 15_000;
const DEV_PREVIEW_PORTS = [3001, 5000, 5173, 8000, 8080, 8501];
const USER_VOLUME_PREFIX = "devspace-user-";
const SANDBOX_BASHRC_SOURCE = path.join(__dirname, "..", "sandbox", "bashrc");
const SANDBOX_BASHRC = path.join(DATA_ROOT, "sandbox-bashrc");
const sessions = new Map();
let pendingSessions = 0;

function getDockerEnv() {
  const allowed = [
    "PATH",
    "PATHEXT",
    "SystemRoot",
    "SystemDrive",
    "windir",
    "ComSpec",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "HOME",
    "TMPDIR",
    "DOCKER_CONFIG",
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "DOCKER_DEFAULT_PLATFORM",
  ];
  const env = {};
  for (const key of allowed) {
    if (typeof process.env[key] === "string") env[key] = process.env[key];
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  return env;
}

function isLocalPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

async function getAvailablePortArgs() {
  const checks = await Promise.all(
    DEV_PREVIEW_PORTS.map(async (port) => ({
      port,
      free: await isLocalPortFree(port),
    })),
  );
  const args = [];
  for (const { port, free } of checks) {
    if (free) {
      args.push("-p", `127.0.0.1:${port}:${port}`);
    }
  }
  return args;
}

function getUserVolumeName(userId) {
  if (
    typeof userId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      userId,
    )
  ) {
    throw new Error("Invalid user ID.");
  }
  return `${USER_VOLUME_PREFIX}${userId}`;
}

function getSandboxSpec(project, sessionId, portArgs = [], packagesVolume) {
  const containerName = `ide-sandbox-${sessionId}`;
  return {
    containerName,
    file: DOCKER_BIN,
    label: "Sandbox",
    args: [
      "run",
      "--rm",
      "--init",
      "-it",
      "--name",
      containerName,
      "--hostname",
      "workspace",
      "--label",
      "ide.sandbox=1",
      "--user",
      "1000:1000",
      "--workdir",
      "/workspace",
      "--mount",
      `type=bind,source=${project.root},target=/workspace`,
      "--mount",
      `type=bind,source=${SANDBOX_BASHRC},target=/etc/sandbox/bashrc,readonly`,
      "--mount",
      `type=volume,source=${packagesVolume},target=/home/sandbox`,
      "--network",
      "bridge",
      ...portArgs,
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--memory",
      "768m",
      "--cpus",
      "1",
      "--pids-limit",
      "256",
      "--tmpfs",
      "/tmp:rw,nosuid,nodev,size=128m",
      "-e",
      "TERM=xterm-256color",
      "-e",
      "COLORTERM=truecolor",
      "-e",
      "PIP_BREAK_SYSTEM_PACKAGES=1",
      "-e",
      "TMPDIR=/home/sandbox/tmp",
      "-e",
      "NPM_CONFIG_PREFIX=/home/sandbox/.local",
      "-e",
      "HOST=0.0.0.0",
      "-e",
      "FLASK_RUN_HOST=0.0.0.0",
      "-e",
      "STREAMLIT_SERVER_ADDRESS=0.0.0.0",
      "-e",
      "STREAMLIT_SERVER_HEADLESS=true",
      "-e",
      `IDE_PROJECT_NAME=${project.name}`,
      SANDBOX_IMAGE,
      "bash",
      "--noprofile",
      "--rcfile",
      "/etc/sandbox/bashrc",
      "-i",
    ],
  };
}

async function prepareSandboxBashrc() {
  const source = await fs.readFile(SANDBOX_BASHRC_SOURCE, "utf8");
  await fs.mkdir(DATA_ROOT, { recursive: true });
  await fs.writeFile(SANDBOX_BASHRC, source.replace(/\r\n?/g, "\n"), "utf8");
}

async function createTerminalSession(cols, rows, userId, projectId) {
  if (sessions.size + pendingSessions >= MAX_SESSIONS) {
    throw new Error(
      "The maximum number of local terminal sessions is already running.",
    );
  }

  pendingSessions++;
  const id = crypto.randomUUID();
  let project;
  try {
    project = await getProject(userId, projectId);
  } catch (error) {
    pendingSessions--;
    throw error;
  }
  try {
    await assertSandboxReady();
  } catch (error) {
    pendingSessions--;
    error.statusCode = 503;
    throw error;
  }
  try {
    await prepareSandboxBashrc();
  } catch (error) {
    pendingSessions--;
    error.statusCode = 500;
    throw new Error(
      `Could not prepare the sandbox shell configuration: ${error.message}`,
    );
  }

  const portArgs = await getAvailablePortArgs();
  const packagesVolume = getUserVolumeName(userId);
  const sandbox = getSandboxSpec(project, id, portArgs, packagesVolume);

  const sessionPromise = Promise.resolve().then(() => {
    const env = getDockerEnv();

    let shellProcess;
    try {
      shellProcess = pty.spawn(sandbox.file, sandbox.args, {
        name: "xterm-256color",
        cols,
        rows,
        cwd: os.tmpdir(),
        env,
      });
    } catch (error) {
      throw error;
    }

    let socket = null;
    let closed = false;
    let pendingOutput = "";
    let connectTimer;

    const session = {
      id,
      shell: sandbox.label,
      projectId,
      userId,
      projectName: project.name,
      directory: "/workspace",
      containerName: sandbox.containerName,
      process: shellProcess,
      get connected() {
        return Boolean(socket && socket.readyState === WebSocket.OPEN);
      },
      sendOutput(data) {
        if (closed) return;

        if (socket && socket.readyState === WebSocket.OPEN) {
          if (socket.bufferedAmount > MAX_PENDING_OUTPUT) {
            socket.close(1013, "Terminal output buffer exceeded.");
            return;
          }
          socket.send(data);
          return;
        }

        pendingOutput += data;
        if (Buffer.byteLength(pendingOutput) > MAX_PENDING_OUTPUT) {
          pendingOutput = pendingOutput.slice(-MAX_PENDING_OUTPUT);
        }
      },
      attach(ws) {
        if (closed || socket) {
          ws.close(1008, "This terminal session is already connected.");
          return;
        }

        clearTimeout(connectTimer);
        socket = ws;
        if (pendingOutput) {
          ws.send(pendingOutput);
          pendingOutput = "";
        }

        ws.on("message", (message, isBinary) => {
          if (isBinary) {
            ws.close(1003, "Binary terminal messages are not supported.");
            return;
          }
          if (message.length > 100_000) {
            ws.close(1009, "Terminal input is too large.");
            return;
          }

          let data;
          try {
            data = JSON.parse(message.toString());
          } catch {
            ws.close(1003, "Invalid terminal message.");
            return;
          }

          if (data.type === "input" && typeof data.data === "string") {
            shellProcess.write(data.data);
          } else if (
            data.type === "resize" &&
            Number.isInteger(data.cols) &&
            Number.isInteger(data.rows) &&
            data.cols >= 2 &&
            data.cols <= 500 &&
            data.rows >= 2 &&
            data.rows <= 300
          ) {
            shellProcess.resize(data.cols, data.rows);
          }
        });

        ws.on("close", () => {
          void session.close();
        });
        ws.on("error", (error) => {
          console.error("Terminal WebSocket error:", error);
          void session.close();
        });
      },
      async runCode(language, relativePath) {
        if (closed || !session.connected) {
          throw new Error("The terminal is not connected.");
        }
        if (!Object.prototype.hasOwnProperty.call(LANGUAGES, language)) {
          throw new Error(`Unsupported language: ${language}`);
        }

        const command = buildRunCommand(language, relativePath);
        shellProcess.write(`${command}\r`);
        return command;
      },
      async close(killProcess = true) {
        if (closed) return;
        closed = true;
        clearTimeout(connectTimer);
        sessions.delete(id);

        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.close(1000, "Terminal session ended.");
        }
        if (killProcess) {
          try {
            shellProcess.write("exit\r");
          } catch {
            // The PTY may already be gone.
          }
          try {
            await removeContainer(sandbox.containerName);
          } catch {
            // The container may already have exited.
          }
          try {
            shellProcess.kill();
          } catch {
            // The PTY may already be gone.
          }
        }
      },
    };

    sessions.set(id, session);
    shellProcess.onData((data) => session.sendOutput(data));
    shellProcess.onExit(({ exitCode }) => {
      if (!closed) {
        session.sendOutput(`\r\n[Shell exited with code ${exitCode}]\r\n`);
        closed = true;
        clearTimeout(connectTimer);
        sessions.delete(id);
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.close(1000, "Terminal shell exited.");
        }
      }
    });

    connectTimer = setTimeout(() => {
      void session.close();
    }, CONNECT_TIMEOUT_MS);
    connectTimer.unref();
    return session;
  });

  return sessionPromise.then(
    (session) => {
      pendingSessions--;
      return session;
    },
    (error) => {
      pendingSessions--;
      throw error;
    },
  );
}

function getTerminalSession(id, userId) {
  const session = sessions.get(id);
  return session && session.userId === userId ? session : null;
}

function getSessionForUpgrade(req) {
  const match = /^\/api\/terminal\/([0-9a-f-]+)$/i.exec(
    new URL(req.url, "http://localhost").pathname,
  );
  if (!match) return null;
  if (!allowsLocalOrigin(req.headers.origin, req.headers.host)) return null;
  const user = require("./auth").getUserFromCookieHeader(req.headers.cookie);
  return user ? getTerminalSession(match[1], user.id) : null;
}

module.exports = {
  createTerminalSession,
  getTerminalSession,
  getSessionForUpgrade,
};
