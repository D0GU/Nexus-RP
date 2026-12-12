// Accounts: users and login sessions, in their own database (DATA_DIR/accounts.sqlite).
// Each user's content lives in DATA_DIR/users/<id>.sqlite (see db.js).
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, CONFIG_DIR } from './config.js';
import { USERS_DIR, userDbPath, closeUserDb } from './db.js';

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
export const adb = new DatabaseSync(process.env.NEXUS_ACCOUNTS_DB || path.join(DATA_DIR, 'accounts.sqlite'));
adb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
adb.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0, monthly_cap REAL, disabled INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL, last_login INTEGER);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created INTEGER NOT NULL, expires INTEGER NOT NULL, agent TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

const now = () => Date.now();
export const USERNAME_RX = /^[a-z0-9][a-z0-9_.-]{1,31}$/i;

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$${salt.toString('base64')}$${key.toString('base64')}`;
}
export function verifyPassword(pw, stored) {
  const [kind, n, salt, key] = String(stored).split('$');
  if (kind !== 'scrypt') return false;
  const want = Buffer.from(key, 'base64');
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), want.length, { N: Number(n), r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(want, got);
}

export const publicUser = (u) => u && ({ id: u.id, username: u.username, is_admin: !!u.is_admin, monthly_cap: u.monthly_cap, disabled: !!u.disabled, created: u.created, last_login: u.last_login });
export const userById = (id) => adb.prepare('SELECT * FROM users WHERE id = ?').get(id);
export const userByName = (name) => adb.prepare('SELECT * FROM users WHERE username = ?').get(String(name || '').trim());
export const listUsers = () => adb.prepare('SELECT * FROM users ORDER BY id').all();
export const userCount = () => adb.prepare('SELECT COUNT(*) AS n FROM users').get().n;

export function createUser({ username, password, is_admin = false, monthly_cap = null, hash = null }) {
  const name = String(username || '').trim();
  if (!USERNAME_RX.test(name)) throw new Error('Usernames are 2-32 letters, digits, dots, dashes or underscores.');
  if (userByName(name)) throw new Error('That username is taken.');
  if (!hash && String(password || '').length < 8) throw new Error('Use at least 8 characters for the password.');
  const r = adb.prepare('INSERT INTO users(username, hash, is_admin, monthly_cap, created) VALUES(?,?,?,?,?)')
    .run(name, hash || hashPassword(password), is_admin ? 1 : 0, monthly_cap == null || monthly_cap === '' ? null : Math.max(0, Number(monthly_cap)), now());
  return userById(Number(r.lastInsertRowid));
}
export function updateUser(id, { is_admin, monthly_cap, disabled, password }) {
  const u = userById(id);
  if (!u) throw new Error('not found');
  if (password !== undefined) {
    if (String(password).length < 8) throw new Error('Use at least 8 characters for the password.');
    adb.prepare('UPDATE users SET hash = ? WHERE id = ?').run(hashPassword(password), id);
    adb.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); // a new password logs every device out
  }
  if (is_admin !== undefined) adb.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(is_admin ? 1 : 0, id);
  if (monthly_cap !== undefined) adb.prepare('UPDATE users SET monthly_cap = ? WHERE id = ?').run(monthly_cap == null || monthly_cap === '' ? null : Math.max(0, Number(monthly_cap)), id);
  if (disabled !== undefined) {
    adb.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, id);
    if (disabled) adb.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }
  return userById(id);
}
/** Deleting a user keeps their database as users/<id>.sqlite.deleted-<date> (recoverable). */
export function deleteUser(id) {
  closeUserDb(id);
  const f = userDbPath(id);
  const stamp = new Date().toISOString().slice(0, 10);
  for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(f + ext)) fs.renameSync(f + ext, `${f}${ext}.deleted-${stamp}`);
  adb.prepare('DELETE FROM users WHERE id = ?').run(id);
}

// ---- sessions
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
export function newSession(userId, ttl, agent = '') {
  const token = crypto.randomBytes(32).toString('base64url');
  adb.prepare('INSERT INTO sessions(hash, user_id, created, expires, agent) VALUES(?,?,?,?,?)').run(sha(token), userId, now(), now() + ttl, String(agent).slice(0, 200));
  adb.prepare('DELETE FROM sessions WHERE expires < ?').run(now());
  adb.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(now(), userId);
  return token;
}
export function sessionUser(token) {
  if (!token) return null;
  const s = adb.prepare('SELECT * FROM sessions WHERE hash = ?').get(sha(token));
  if (!s || s.expires < now()) return null;
  const u = userById(s.user_id);
  return u && !u.disabled ? u : null;
}
export const dropSession = (token) => token && adb.prepare('DELETE FROM sessions WHERE hash = ?').run(sha(token));
export const dropUserSessions = (userId) => adb.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);

export const getMeta = (k, fb = null) => { const r = adb.prepare('SELECT value FROM meta WHERE key = ?').get(k); try { return r ? JSON.parse(r.value) : fb; } catch { return fb; } };
export const setMeta = (k, v) => adb.prepare('INSERT INTO meta(key, value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));

/**
 * One-time move from the single-user layout: DATA_DIR/nexus.sqlite becomes users/<id>.sqlite of a new admin
 * account that keeps the old password (from ~/.config/nexus/auth.json). The old file is renamed, not deleted.
 */
export function migrateLegacy(username) {
  const legacy = path.join(DATA_DIR, 'nexus.sqlite');
  if (userCount() || !fs.existsSync(legacy)) return null;
  let hash = null;
  try { hash = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'auth.json'), 'utf8')).hash; } catch { /* no password yet */ }
  if (!hash) throw new Error('No old password in auth.json; create the admin with scripts/add-user.js instead.');
  const u = createUser({ username, hash, is_admin: true });
  fs.mkdirSync(USERS_DIR, { recursive: true, mode: 0o700 });
  const old = new DatabaseSync(legacy);
  old.exec(`VACUUM INTO '${userDbPath(u.id).replace(/'/g, "''")}'`);
  old.close();
  for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(legacy + ext)) fs.renameSync(legacy + ext, `${legacy}${ext}.pre-users`);
  return u;
}
