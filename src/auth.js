import crypto from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { readJson, writeJson, createLock } from './fsutil.js';

const scrypt = promisify(crypto.scrypt);
const PARAMS = { N: 2 ** 15, r: 8, p: 1 };
const MAXMEM = 64 * 1024 * 1024;
const KEYLEN = 32;
const USERNAME = /^[a-z0-9._-]{1,32}$/;
export const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

const normalize = (username) => username.trim().toLowerCase();
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const derive = (password, salt, params) =>
  scrypt(password.normalize('NFC'), salt, KEYLEN, { ...params, maxmem: MAXMEM });

// Checked when the username doesn't exist, so a wrong name costs the same
// time as a wrong password and the two can't be told apart.
const NOBODY = {
  salt: crypto.randomBytes(16).toString('base64'),
  hash: Buffer.alloc(KEYLEN).toString('base64'),
  scrypt: PARAMS,
};

// Seconds to wait after the n-th failed attempt in a row: free for 4, then
// 1, 2, 4, 8 ... capped at 15 minutes.
const backoff = (failures) => (failures < 5 ? 0 : Math.min(2 ** (failures - 5), 900));

/** Create a user, or set a new password (which also logs out their old sessions). */
export async function setUserPassword(dataDir, username, password) {
  const name = normalize(username);
  if (!USERNAME.test(name)) throw new Error('Username must be 1-32 characters of a-z 0-9 . _ -');
  if (password.length < 8) throw new Error('Password must be at least 8 characters');
  const file = path.join(dataDir, 'users.json');
  const db = await readJson(file, { users: [] });
  const salt = crypto.randomBytes(16);
  const hash = await derive(password, salt, PARAMS);
  let user = db.users.find((u) => u.username === name);
  const created = !user;
  if (!user) {
    user = { id: crypto.randomBytes(16).toString('hex'), username: name, createdAt: new Date().toISOString() };
    db.users.push(user);
  }
  Object.assign(user, {
    salt: salt.toString('base64'),
    hash: hash.toString('base64'),
    scrypt: PARAMS,
    passwordSetAt: new Date().toISOString(),
  });
  await writeJson(file, db);
  return { created, username: name };
}

export async function createAuth(dataDir) {
  const usersFile = path.join(dataDir, 'users.json');
  const sessionsFile = path.join(dataDir, 'sessions.json');
  const readUsers = async () => (await readJson(usersFile, { users: [] })).users;
  const lock = createLock();
  // Keyed by the SHA-256 of the cookie token: a leaked sessions.json can't
  // be turned back into working cookies.
  const sessions = new Map(Object.entries(await readJson(sessionsFile, {})));
  const failures = new Map();

  const persist = () => lock('sessions', () => writeJson(sessionsFile, Object.fromEntries(sessions)));

  async function login(username, password) {
    const name = normalize(username);
    const now = Date.now();
    const record = failures.get(name) ?? { count: 0, until: 0 };
    if (record.until > now) return { retryAfter: Math.ceil((record.until - now) / 1000) };
    // Count the attempt before checking it, so a burst of parallel guesses
    // can't all slip through before the first failure is recorded.
    record.count += 1;
    record.until = now + backoff(record.count) * 1000;
    if (failures.size >= 10_000) failures.clear();
    failures.set(name, record);

    const user = (await readUsers()).find((u) => u.username === name);
    const target = user ?? NOBODY;
    const actual = await derive(password, Buffer.from(target.salt, 'base64'), target.scrypt);
    const match = crypto.timingSafeEqual(actual, Buffer.from(target.hash, 'base64'));
    if (!user || !match) return {};

    failures.delete(name);
    for (const [key, s] of sessions) if (s.expiresAt <= now) sessions.delete(key);
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(sha256(token), { userId: user.id, createdAt: now, expiresAt: now + SESSION_MS });
    await persist();
    return { token };
  }

  /** The user id a session cookie belongs to, or null. */
  async function userFor(token) {
    const key = sha256(token);
    const session = sessions.get(key);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(key);
      await persist();
      return null;
    }
    const user = (await readUsers()).find((u) => u.id === session.userId);
    // Deleted users and sessions older than the latest password change are out.
    if (!user || session.createdAt < Date.parse(user.passwordSetAt)) return null;
    return user.id;
  }

  async function logout(token) {
    if (sessions.delete(sha256(token))) await persist();
  }

  async function userCount() {
    return (await readUsers()).length;
  }

  return { login, userFor, logout, userCount };
}
