# DevSpace

The DevSpace server is designed to run on port 3000. This guide covers prerequisites, installation, first run, configuration, operations, backups, and troubleshooting.

---

## 1. Architecture

```text
Browser (http://127.0.0.1:3000)
        |
        | HTTP + WebSocket
        v
Node.js / Express server (app.js, bound to 127.0.0.1:3000)
        |
        +-- D:\ide\Accounts\<username>.json        accounts and password hashes
        +-- D:\ide\Projects\<user>\<project>\      project files
        |
        +-- docker run ... ide-sandbox:latest      one container per terminal
                                                   mounts only that project at /workspace
```

Each terminal session is a disposable, unprivileged Linux container. The container runs on Docker's isolated bridge network (so package managers can download dependencies, without host-network access) and sees only the project folder bound to `/workspace`. Everything else on the host is outside the container.

---

## 2. Prerequisites

### Required

- **Windows 10/11 x64** (the default data path and behavior target Windows)
- **Node.js 20 or newer** with npm — tested with Node.js `24.18.0`
- **WSL 2** (required for the default/tested Docker Desktop WSL 2 backend)
- **Docker Desktop** — use the WSL 2 backend (Docker VMM is an alternative, but WSL 2 is the tested default)
- Hardware virtualization enabled in BIOS/UEFI
- At least **8 GB RAM** recommended; the sandbox container is limited to 768 MB, but Docker Desktop needs headroom
- ~3 GB free disk space for the sandbox image and Docker data

### One-time setup checks

From an Administrator PowerShell:

```powershell
wsl --install
# Restart Windows when prompted, then finish Linux user setup if asked.
wsl --version
```

Install Docker Desktop, start it, accept the WSL 2 backend, and verify:

```powershell
docker version
docker run --rm hello-world
```

Confirm Node and npm:

```powershell
node --version
npm --version
```

---

## 3. Configuration

The server reads these environment variables (there is no automatic `.env` loader, so set them in the shell, service, or Task Scheduler environment):

| Variable            | Default                                     | Description                                    |
| ------------------- | ------------------------------------------- | ---------------------------------------------- |
| `IDE_DATA_DIR`      | `D:\ide`                                    | Root directory for `Accounts\` and `Projects\` |
| `IDE_SANDBOX_IMAGE` | `ide-sandbox:latest`                        | Docker image used for sandbox terminals        |
| `IDE_DOCKER_BIN`    | `docker.exe` on Windows, `docker` elsewhere | Docker CLI executable                          |

Additional fixed behavior in the current code:

- Server bind address: `127.0.0.1`
- Server port: `3000`
- Both are set in `app.js`. Change them only if you understand the local-origin restrictions described in [Security Notes](#9-security-notes).
- Data directories are created automatically if they do not exist.

---

## 4. Deploying on Windows (Quick Start)

Run these commands from the repository folder (for example `C:\Projects\DevSpace`):

```powershell
# 1. Install dependencies
npm install

# 2. Make sure Docker Desktop is running
docker version

# 3. Build the sandbox image once
npm run sandbox:build

# 4. Start the DevSpace server
npm start
```

Expected startup output:

```text
Server running on port 3000
```

Open:

```text
http://127.0.0.1:3000
```

### First login

- If no accounts exist, choose **Create account**.
- Username: 3–32 letters, numbers, `_`, or `-`.
- Password: 10–256 characters.
- After signing in, create a project. A default `app.py` is created.
- Opening a project starts a `Sandbox` terminal in that project's working directory.
- The **Run** button saves the current editor file first, then runs it inside the sandbox terminal.

### Verify the sandbox works

In the terminal:

```bash
id -u          # should print 1000
pwd            # should print /workspace
ls -A          # should list only the project files
python app.py  # should run the project's Python file
```

`/mnt/c`, `/mnt/d`, and host Windows folders should not exist inside the sandbox.

---

## 5. What `npm run sandbox:build` does

The command runs:

```powershell
docker build -t ide-sandbox:latest ./sandbox
```

The image in `sandbox/Dockerfile` contains:

- Debian bookworm base
- Bash and bash-completion
- Python 3.11 (`python` is linked to `python3`)
- Node.js 22
- Go 1.23
- Rust/Cargo (Debian package, currently Rust 1.63)
- An unprivileged `sandbox` user (uid 1000)

Rebuild the image after changing `sandbox/Dockerfile`. Existing terminals keep using the old image until they close; restarting the DevSpace server also cleans up stale sandbox containers.

The `npm run sandbox:build` script always tags the image as `ide-sandbox:latest`. If you want a different tag, build it manually and set `IDE_SANDBOX_IMAGE` when starting the server:

```powershell
docker build -t ide-sandbox:prod ./sandbox
$env:IDE_SANDBOX_IMAGE = "ide-sandbox:prod"
npm start
```

For normal deployments, leaving the default `ide-sandbox:latest` is simplest.

---

## 6. Data Directory and Persistence

Default layout:

```text
D:\ide\
  Accounts\
    <username>.json          # PBKDF2-SHA256 password hash + user UUID
  Projects\
    <user-uuid>\
      <project-uuid>\
        .ide-project.json     # project metadata
        app.py                # project files
```

### Persistence behavior

- Accounts, password hashes, projects, and files **persist across restarts**.
- Browser sign-in sessions are held **in memory only** in `lib/auth.js` (cookie lifetime is 7 days, but restarting the server signs everyone out).
- There is no database to install or migrate.

### Backups

1. Stop the DevSpace server (`Ctrl+C` in its terminal, or stop the scheduled task/service).
2. Copy the entire data directory:
   ```powershell
   New-Item -ItemType Directory -Force D:\Backups | Out-Null
   Copy-Item -Path D:\ide -Destination "D:\Backups\ide-$(Get-Date -Format yyyyMMdd-HHmmss)" -Recurse -Force
   ```
   You may have to change the path depending on the storage directory.
3. Restart the server.

Backups contain source code and account password hashes. Store them with appropriate NTFS permissions.

### Restore

1. Stop the server.
2. Restore the `Accounts` and `Projects` folders to `D:\ide` (or your `IDE_DATA_DIR`).
3. Start the server. Existing accounts can sign in; projects reappear under their owners.

### Password reset / account removal

There is no password-reset UI yet. To remove an account:

1. Stop the server.
2. Delete `Accounts\<username>.json`.
3. Optionally delete the matching user folder under `Projects\` (find the user UUID inside the account JSON file before deleting it) to remove that user's projects.

---

## 7. Running the Server Continuously

`npm start` runs `node app.js` in the foreground. For an always-on local deployment:

1. Ensure Docker Desktop is configured to start at login.
2. Create a Task Scheduler task:
   - Trigger: **At log on**
   - Program: `C:\Program Files\nodejs\node.exe`
   - Arguments: `C:\Projects\DevSpace\app.js`
   - Start in: `C:\Projects\DevSpace`
   - Run whether user is logged on or not only if Docker Desktop is also running in that context; otherwise run only when logged on.
3. Set `IDE_DATA_DIR`, `IDE_SANDBOX_IMAGE`, or `IDE_DOCKER_BIN` in the task/system environment if you are not using defaults.

Startup behavior:

- `app.js` initializes the data folders, cleans up stale containers labelled `ide.sandbox=1`, then listens on `127.0.0.1:3000`.
- If Docker is unavailable, DevSpace still starts and lets you open/edit/save projects; terminal creation returns a `503` with a message explaining that Docker or the sandbox image is missing.
- Container cleanup is best-effort and bounded with short timeouts so a slow Docker daemon does not block startup indefinitely.

To stop the server, press `Ctrl+C` in the foreground or stop the scheduled task. Closing a terminal removes its container. If the server is killed abruptly, leftover sandbox containers are cleaned up the next time the server starts.

### Do not use `node --watch`

Do not replace `npm start` with `node --watch app.js` on Windows. Node's watch mode conflicts with the `node-pty` worker processes used for the terminal and can crash the server.

---

## 8. Updating the Deployment

1. Back up the data directory (optional but recommended).
2. Stop the DevSpace server.
3. Pull/copy the new source code.
4. If `package.json` changed:
   ```powershell
   npm install
   ```
5. If `sandbox/Dockerfile` changed:
   ```powershell
   npm run sandbox:build
   ```
6. Start the server again:
   ```powershell
   npm start
   ```

Users will need to sign in again after the restart because sessions are in memory.

---

## 9. Security Notes

### Current deployment posture

This application is intended for **local single-machine use**:

- The HTTP server binds only to `127.0.0.1` in `app.js`.
- Origin checks in `lib/local-origin.js` only accept `localhost` or `127.0.0.1` as the host.
- Session cookies are `HttpOnly`, `SameSite=Strict`, and marked `Secure=false` because the server runs over local HTTP.

**Do not expose port 3000 directly to the internet or an untrusted network** without adding TLS, changing bind/origin/cookie settings, and adding proper authentication hardening.

### Sandbox isolation: what it does and does not protect

Each terminal container:

- Runs as non-root uid `1000`
- Uses `--network bridge` (isolated from the host network namespace, with outbound internet access for package installation)
- Drops all Linux capabilities (`--cap-drop ALL`, including `NET_RAW` and `NET_ADMIN`) and sets `no-new-privileges`
- Has memory (`768m`), CPU (`1`), and PID (`256`) limits
- Mounts only the selected project folder at `/workspace`, the read-only shell rcfile, and a per-user named volume `devspace-user-<userId>` at `/home/sandbox` for persistent packages and caches
- Does **not** mount the Docker socket, your user profile, or other drives
- Is removed on disconnect and cleaned up at startup if stale

Important caveat: **the Node DevSpace server itself still runs on Windows with your Windows user account.** The container isolates terminal commands and executed code, not a compromised server process. Do not treat this as a hardened multi-tenant hosting platform for untrusted users without running the server under OS/VM/container isolation as well.

### Package installation & network access

Containers use `--network bridge` so `pip`, `npm`, `go`, and `cargo` can download packages inside the sandbox, while `--user 1000:1000`, `--cap-drop ALL`, `--security-opt no-new-privileges`, and CPU/memory/PID limits remain enforced. Because the DevSpace server binds to `127.0.0.1`, it is not reachable from inside the container. If you want a strictly offline sandbox, change `--network bridge` back to `--network none` in `lib/terminal.js`.

`PIP_BREAK_SYSTEM_PACKAGES=1` is set for the sandbox, so plain `pip install <package>` works even though Debian Bookworm marks the system Python as externally managed (PEP 668). Installed console scripts land in `/home/sandbox/.local/bin`, which is already on `PATH`. `TMPDIR` points to `/home/sandbox/tmp` (disk-backed inside the container) so large downloads and wheel unpacking do not fill the small RAM-backed `/tmp` tmpfs.

### Virtual environments, packages, and running web servers

- **Packages persist per user automatically.** Each account gets a Docker named volume `devspace-user-<userId>` mounted at `/home/sandbox`. `pip install <pkg>` installs into the writable user site (`~/.local`), `npm install -g` uses `~/.local` (`NPM_CONFIG_PREFIX`), and `cargo install` / `go install` binaries live under `~/.cargo/bin` and `~/go/bin`. All are on `PATH` and survive page reloads, terminal restarts, and server restarts. Installed packages are shared across all of that user's projects.
- **`.venv` is optional.** When you open a `.py` file in a project without `.venv`, DevSpace shows an in-page prompt asking whether to create `/workspace/.venv` (per-project version isolation). `.venv`, `venv`, and `__pycache__` are hidden from the sidebar and file watcher. If present, `sandbox/bashrc` activates `.venv` automatically in new terminals, and the editor's Run button prefers `/workspace/.venv/bin/python`.
- Web servers: each sandbox publishes common dev ports to `127.0.0.1` when they are free on the host: `3001`, `5000`, `5173`, `8000`, `8080`, `8501`. Container env vars default dev servers to `0.0.0.0` (`HOST=0.0.0.0`, `FLASK_RUN_HOST=0.0.0.0`, `STREAMLIT_SERVER_ADDRESS=0.0.0.0`, `STREAMLIT_SERVER_HEADLESS=true`). Open the printed URL in your host browser. If you run two projects at once, only free ports are published per container, so pick a free port for the second project.
- Remove a user's saved packages with `docker volume rm devspace-user-<userId>` (list them with `docker volume ls --filter name=devspace-user-`).

### Other limits

- At most **2 terminal sessions** can run concurrently across the server (`MAX_SESSIONS` in `lib/terminal.js`). Close an unused project/tab if you see the limit error.
- Rust in the image is Debian's `1.63`. Update the Dockerfile to use `rustup` if you need a newer toolchain.
- Docker Desktop must be running before terminal sessions can start.

### Remote access (optional, safer than exposing the port)

If you need to reach DevSpace from another machine, use an SSH tunnel rather than opening the firewall:

```powershell
ssh -L 3000:127.0.0.1:3000 user@your-pc
```

Then open `http://127.0.0.1:3000` in your local browser. The browser still sees a localhost Host/Origin, so the built-in origin checks pass while SSH encrypts the connection.

---

## 10. Deploying on Linux or macOS (advanced)

The Node server is mostly cross-platform, but the current defaults and docs target Windows:

- Set `IDE_DATA_DIR` to a Linux/macOS path, for example:
  ```bash
  export IDE_DATA_DIR=/srv/devspace
  ```
- Ensure `docker` is installed and accessible by the server user (`IDE_DOCKER_BIN=docker` by default off Windows).
- The container bind mount uses the host project root; Docker Desktop or a Linux Docker daemon must allow that path.
- `app.js` still binds `127.0.0.1:3000`; `lib/local-origin.js` still requires `localhost`/`127.0.0.1` host headers.
- Project paths and path traversal checks in `lib/projects.js` use Node's `path` module and adapt to POSIX separators.

If you plan a public server deployment, run the Node process inside an isolated VM/container/OS account instead of directly on your desktop user account.

---

## 11. File Map

| Path                           | Purpose                                                                   |
| ------------------------------ | ------------------------------------------------------------------------- |
| `app.js`                       | Entry point, Express routes, WebSocket upgrade, startup cleanup           |
| `lib/auth.js`                  | Account files (`D:\ide\Accounts`), PBKDF2 hashing, in-memory sessions     |
| `lib/projects.js`              | Per-user project storage under `D:\ide\Projects`, path/symlink validation |
| `lib/terminal.js`              | PTY sessions, Docker container launch/cleanup, WebSocket handling         |
| `lib/sandbox.js`               | Docker preflight, venv creation, friendly errors, stale cleanup           |
| `lib/runner.js`                | POSIX run commands for JavaScript, Python, Rust, Go                       |
| `lib/local-origin.js`          | Localhost-only Origin/Host validation                                     |
| `routes/auth.js`               | Register, login, logout, auth status endpoints                            |
| `routes/projects.js`           | Project, folder, file, venv creation, and live file-watch API             |
| `routes/run.js`                | Terminal creation and editor Run endpoints                                |
| `sandbox/Dockerfile`           | Sandbox image with four language runtimes                                 |
| `sandbox/bashrc`               | Sandbox shell aliases, history, and live working-directory prompt         |
| `views/login.html`             | Sign-in screen served only to unauthenticated visitors                    |
| `views/index.html`             | Dashboard and IDE client code, served only to signed-in users             |
| `public/stylesheets/style.css` | Dark theme and layout styles                                              |

---

## 12. Troubleshooting

| Problem                                                               | Cause / Fix                                                                                                                                                                                                                           |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Docker Desktop is not running. Start Docker Desktop and try again.`  | Start Docker Desktop and wait until `docker version` succeeds.                                                                                                                                                                        |
| `The sandbox image "ide-sandbox:latest" is not built.`                | Run `npm run sandbox:build`.                                                                                                                                                                                                          |
| `Docker did not respond in time...`                                   | Docker Desktop is starting, busy, or starved of memory. Wait, free RAM, restart Docker Desktop.                                                                                                                                       |
| Terminal takes several seconds to show a prompt                       | The first container start/unpack is slower under WSL 2 and low memory. Subsequent starts are faster.                                                                                                                                  |
| `EADDRINUSE` / port 3000 in use                                       | Stop the other process: `Get-NetTCPConnection -LocalPort 3000 -State Listen`. Change `PORT` in `app.js` if needed (also update origin expectations).                                                                                  |
| `The maximum number of local terminal sessions is already running.`   | Close another terminal/project tab; the server caps total terminal sessions at 2.                                                                                                                                                     |
| Browser shows sign-in screen after restarting the server              | Expected: sessions are in memory. Sign in again.                                                                                                                                                                                      |
| `npm install` fails building `node-pty`                               | Use a supported Node LTS version, install Visual Studio Build Tools with the C++ workload, then run `npm rebuild node-pty`. Do not use `node --watch` to start the server.                                                            |
| Login or API calls return `403 Cross-origin requests are not allowed` | You are accessing the server through a non-localhost hostname or proxy that changes the `Host`/`Origin` headers. Use `127.0.0.1:3000` or an SSH tunnel.                                                                               |
| Projects/files are not visible                                        | Check `IDE_DATA_DIR` and NTFS permissions on `D:\ide`. Confirm your account ID matches the folder under `Projects\`.                                                                                                                  |
| Container still running after a crash                                 | Restart the DevSpace server; startup removes containers labelled `ide.sandbox=1`. You can also inspect with `docker ps -a --filter label=ide.sandbox=1`.                                                                              |
| Creating `.venv` times out                                            | Creating a venv on a Windows bind mount writes many small files; the timeout is now 3 minutes. Packages installed with `pip install` already persist in your user package volume.                                                     |
| Cannot `pip install` / `npm install` inside terminal                  | Check that Docker Desktop has internet access and DNS resolution. `pip install` is pre-configured with `PIP_BREAK_SYSTEM_PACKAGES=1` and persists in the per-user `~/.local` volume.                                                  |
| URL printed by Streamlit/Flask/Node server does not open              | Only ports `3001`, `5000`, `5173`, `8000`, `8080`, and `8501` are published to the host, and each only when free on `127.0.0.1`. Bind the server to `0.0.0.0` and use one of those ports.                                             |
| `No space left on device` during install                              | Large installs used to fill the 128 MB RAM-backed `/tmp` tmpfs; `TMPDIR` now points to disk-backed `/home/sandbox/tmp`. Clear caches with `rm -rf ~/.cache/pip ~/.npm` or start a fresh terminal (each session is a fresh container). |

---

## 13. Quick Reference

```powershell
# One-time
npm install
npm run sandbox:build

# Every run
# (Docker Desktop must be running)
npm start

# Where data lives
D:\ide\Accounts
D:\ide\Projects

# Check sandbox containers
docker ps -a --filter label=ide.sandbox=1

# Rebuild sandbox image after Dockerfile changes
npm run sandbox:build

# Stop everything
# Ctrl+C in the server terminal; then optionally quit Docker Desktop
```

---

## 14. License

MIT — see [LICENSE](LICENSE).
