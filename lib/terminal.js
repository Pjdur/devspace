const crypto = require('crypto');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const pty = require('node-pty');
const { WebSocket } = require('ws');
const { LANGUAGES, buildRunCommand } = require('./runner');
const { allowsLocalOrigin } = require('./local-origin');

const MAX_SESSIONS = 2;
const MAX_PENDING_OUTPUT = 256 * 1024;
const CONNECT_TIMEOUT_MS = 15_000;
const sessions = new Map();
let pendingSessions = 0;

function getShell() {
  if (process.platform === 'win32') {
    return { file: 'powershell.exe', args: ['-NoLogo'], label: 'PowerShell' };
  }

  const shell = process.env.SHELL || '/bin/bash';
  return {
    file: shell,
    args: path.basename(shell).includes('bash') ? ['--login', '-i'] : ['-i'],
    label: path.basename(shell)
  };
}

function createTerminalSession(cols, rows) {
  if (sessions.size + pendingSessions >= MAX_SESSIONS) {
    throw new Error('The maximum number of local terminal sessions is already running.');
  }

  pendingSessions++;
  const id = crypto.randomUUID();
  const directoryPromise = fs.mkdtemp(path.join(os.tmpdir(), 'web-ide-terminal-'));
  const shell = getShell();

  const sessionPromise = directoryPromise.then((directory) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter((entry) => typeof entry[1] === 'string')
    );
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';

    let shellProcess;
    try {
      shellProcess = pty.spawn(shell.file, shell.args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd: process.cwd(),
        env
      });
    } catch (error) {
      return fs.rm(directory, { recursive: true, force: true }).then(() => {
        throw error;
      });
    }

    let socket = null;
    let closed = false;
    let pendingOutput = '';
    let connectTimer;

    const session = {
      id,
      shell: shell.label,
      directory,
      process: shellProcess,
      get connected() {
        return Boolean(socket && socket.readyState === WebSocket.OPEN);
      },
      sendOutput(data) {
        if (closed) return;

        if (socket && socket.readyState === WebSocket.OPEN) {
          if (socket.bufferedAmount > MAX_PENDING_OUTPUT) {
            socket.close(1013, 'Terminal output buffer exceeded.');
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
          ws.close(1008, 'This terminal session is already connected.');
          return;
        }

        clearTimeout(connectTimer);
        socket = ws;
        if (pendingOutput) {
          ws.send(pendingOutput);
          pendingOutput = '';
        }

        ws.on('message', (message, isBinary) => {
          if (isBinary) {
            ws.close(1003, 'Binary terminal messages are not supported.');
            return;
          }
          if (message.length > 100_000) {
            ws.close(1009, 'Terminal input is too large.');
            return;
          }

          let data;
          try {
            data = JSON.parse(message.toString());
          } catch {
            ws.close(1003, 'Invalid terminal message.');
            return;
          }

          if (data.type === 'input' && typeof data.data === 'string') {
            shellProcess.write(data.data);
          } else if (
            data.type === 'resize' &&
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

        ws.on('close', () => {
          void session.close();
        });
        ws.on('error', (error) => {
          console.error('Terminal WebSocket error:', error);
          void session.close();
        });
      },
      async runCode(language, code) {
        if (closed || !session.connected) {
          throw new Error('The terminal is not connected.');
        }
        if (!Object.prototype.hasOwnProperty.call(LANGUAGES, language)) {
          throw new Error(`Unsupported language: ${language}`);
        }

        await fs.writeFile(
          path.join(directory, `main${LANGUAGES[language].extension}`),
          code,
          'utf8'
        );
        const command = buildRunCommand(language, directory);
        shellProcess.write(`${command}\r`);
        return command;
      },
      async close(killProcess = true) {
        if (closed) return;
        closed = true;
        clearTimeout(connectTimer);
        sessions.delete(id);

        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.close(1000, 'Terminal session ended.');
        }
        if (killProcess) {
          try {
            shellProcess.write('exit\r');
          } catch (error) {
            console.error('Could not close terminal shell gracefully:', error);
          }

          const killTimer = setTimeout(() => {
            try {
              shellProcess.kill();
            } catch (error) {
              console.error('Could not stop terminal process:', error);
            }
            void removeDirectory();
          }, 2_000);
          killTimer.unref();
        } else {
          await removeDirectory();
        }
      }
    };

    let directoryRemoved = false;
    async function removeDirectory() {
      if (directoryRemoved) return;
      directoryRemoved = true;
      try {
        await fs.rm(directory, { recursive: true, force: true });
      } catch (error) {
        console.error('Could not remove terminal workspace:', error);
      }
    }

    sessions.set(id, session);
    shellProcess.onData((data) => session.sendOutput(data));
    shellProcess.onExit(({ exitCode }) => {
      if (!closed) {
        session.sendOutput(`\r\n[Shell exited with code ${exitCode}]\r\n`);
        closed = true;
        clearTimeout(connectTimer);
        sessions.delete(id);
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.close(1000, 'Terminal shell exited.');
        }
      }
      void removeDirectory();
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
    }
  );
}

function getTerminalSession(id) {
  return sessions.get(id);
}

function getSessionForUpgrade(req) {
  const match = /^\/api\/terminal\/([0-9a-f-]+)$/i.exec(new URL(req.url, 'http://localhost').pathname);
  if (!match) return null;
  if (!allowsLocalOrigin(req.headers.origin, req.headers.host)) return null;
  return sessions.get(match[1]) || null;
}

module.exports = { createTerminalSession, getTerminalSession, getSessionForUpgrade };
