const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const DATA_ROOT = path.resolve(process.env.IDE_DATA_DIR || 'D:\\ide');
const ACCOUNTS_ROOT = path.join(DATA_ROOT, 'Accounts');
const PROJECTS_ROOT = path.join(DATA_ROOT, 'Projects');
const PASSWORD_ITERATIONS = 310_000;
const PASSWORD_BYTES = 32;
const SESSION_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const COOKIE_NAME = 'ide_session';
const sessions = new Map();

const expiryTimer = setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(token);
  }
}, 60 * 60 * 1000);
expiryTimer.unref();

function normalizeUsername(username) {
  return username.trim().toLowerCase();
}

function isValidUsername(username) {
  return typeof username === 'string' &&
    username.length >= 3 &&
    username.length <= 32 &&
    /^[a-zA-Z0-9_-]+$/.test(username);
}

function hashPassword(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(password, salt, PASSWORD_ITERATIONS, PASSWORD_BYTES, 'sha256', (error, key) => {
      if (error) reject(error);
      else resolve(key.toString('hex'));
    });
  });
}

function accountPath(username) {
  return path.join(ACCOUNTS_ROOT, `${normalizeUsername(username)}.json`);
}

async function initializeAuth() {
  await Promise.all([
    fs.mkdir(ACCOUNTS_ROOT, { recursive: true }),
    fs.mkdir(PROJECTS_ROOT, { recursive: true })
  ]);
}

async function hasAccounts() {
  const files = await fs.readdir(ACCOUNTS_ROOT);
  return files.some((file) => file.endsWith('.json'));
}

async function register(username, password) {
  if (!isValidUsername(username)) {
    throw new Error('Use a username with 3–32 letters, numbers, underscores, or hyphens.');
  }
  if (typeof password !== 'string' || password.length < 10 || password.length > 256) {
    throw new Error('Password must be between 10 and 256 characters.');
  }

  const normalizedUsername = normalizeUsername(username);
  const userId = crypto.randomUUID();
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = await hashPassword(password, salt);
  const account = {
    id: userId,
    username: normalizedUsername,
    salt,
    passwordHash,
    createdAt: new Date().toISOString()
  };
  const filePath = accountPath(normalizedUsername);
  const handle = await fs.open(filePath, 'wx', 0o600).catch((error) => {
    if (error.code === 'EEXIST') {
      throw new Error('That username is already in use.');
    }
    throw error;
  });

  try {
    await handle.writeFile(JSON.stringify(account), 'utf8');
  } catch (error) {
    await handle.close();
    await fs.rm(filePath, { force: true });
    throw error;
  }
  await handle.close();
  await fs.mkdir(path.join(PROJECTS_ROOT, userId), { recursive: true });
  return { id: account.id, username: account.username };
}

async function login(username, password) {
  if (!isValidUsername(username) || typeof password !== 'string' || password.length > 256) {
    throw new Error('Username or password is incorrect.');
  }

  let account;
  try {
    account = JSON.parse(await fs.readFile(accountPath(username), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const salt = Buffer.alloc(16).toString('hex');
    await hashPassword(password || '', salt);
    throw new Error('Username or password is incorrect.');
  }

  const candidate = await hashPassword(password, account.salt);
  const expected = Buffer.from(account.passwordHash, 'hex');
  const actual = Buffer.from(candidate, 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    throw new Error('Username or password is incorrect.');
  }
  return { id: account.id, username: account.username };
}

function createSession(res, user) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + SESSION_MAX_AGE;
  sessions.set(token, { user, expiresAt });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: false,
    path: '/',
    maxAge: SESSION_MAX_AGE
  });
}

function destroySession(req, res) {
  const token = req.cookies?.[COOKIE_NAME];
  if (token) sessions.delete(token);
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: 'strict', path: '/' });
}

function getUser(req) {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return session.user;
}

function getUserFromCookieHeader(cookieHeader) {
  if (typeof cookieHeader !== 'string') return null;
  const token = cookieHeader.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
  if (!token) return null;
  const session = sessions.get(token);
  if (!session || session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return session.user;
}

module.exports = {
  ACCOUNTS_ROOT,
  COOKIE_NAME,
  DATA_ROOT,
  PROJECTS_ROOT,
  createSession,
  destroySession,
  getUser,
  getUserFromCookieHeader,
  hasAccounts,
  initializeAuth,
  login,
  register
};
