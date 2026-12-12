// SQLite storage (node:sqlite, built into Node 22). One database file PER USER in DATA_DIR/users/<id>.sqlite,
// so users' characters, worlds, chats, personas, lorebooks, settings and spend never mix.
// The current user comes from an AsyncLocalStorage context set per request (asUser); background work started
// inside a request keeps that context. Tests set NEXUS_DB to use a single database without users.
import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
export const USERS_DIR = path.join(DATA_DIR, 'users');
const SINGLE = process.env.NEXUS_DB || null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, created INTEGER NOT NULL, expires INTEGER NOT NULL, agent TEXT NOT NULL DEFAULT '');

CREATE TABLE IF NOT EXISTS characters (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', personality TEXT NOT NULL DEFAULT '', scenario TEXT NOT NULL DEFAULT '',
  first_mes TEXT NOT NULL DEFAULT '', alt_greetings TEXT NOT NULL DEFAULT '[]', mes_example TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '', post_history TEXT NOT NULL DEFAULT '', creator_notes TEXT NOT NULL DEFAULT '',
  cast_note TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]', creator TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '', extensions TEXT NOT NULL DEFAULT '{}',
  avatar TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '{}', voice_source TEXT NOT NULL DEFAULT '', voice_status TEXT NOT NULL DEFAULT '',
  fav INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS personas (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '{}', use_voice INTEGER NOT NULL DEFAULT 0, is_default INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL, updated INTEGER NOT NULL);

-- example lines for a character or a persona
CREATE TABLE IF NOT EXISTS lines (
  id INTEGER PRIMARY KEY, character_id INTEGER REFERENCES characters(id) ON DELETE CASCADE,
  persona_id INTEGER REFERENCES personas(id) ON DELETE CASCADE,
  text TEXT NOT NULL, moods TEXT NOT NULL DEFAULT '[]', situation TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual', uses INTEGER NOT NULL DEFAULT 0, last_used INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lines_char ON lines(character_id);

CREATE TABLE IF NOT EXISTS lorebooks (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'global', -- global | character | chat
  owner_id INTEGER, enabled INTEGER NOT NULL DEFAULT 1, scan_depth INTEGER NOT NULL DEFAULT 3,
  created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY, lorebook_id INTEGER NOT NULL REFERENCES lorebooks(id) ON DELETE CASCADE,
  keys TEXT NOT NULL DEFAULT '[]', secondary TEXT NOT NULL DEFAULT '[]', logic TEXT NOT NULL DEFAULT 'and_any',
  content TEXT NOT NULL DEFAULT '', comment TEXT NOT NULL DEFAULT '', constant INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1, position TEXT NOT NULL DEFAULT 'before_char', depth INTEGER NOT NULL DEFAULT 4,
  ord INTEGER NOT NULL DEFAULT 100, probability INTEGER NOT NULL DEFAULT 100);
CREATE INDEX IF NOT EXISTS entries_book ON entries(lorebook_id);

CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, persona_id INTEGER REFERENCES personas(id) ON DELETE SET NULL,
  model TEXT NOT NULL DEFAULT '', narration TEXT NOT NULL DEFAULT 'asterisk',
  scene TEXT NOT NULL DEFAULT '{}', memory TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '',
  summary_upto INTEGER NOT NULL DEFAULT 0, auto_turns INTEGER NOT NULL DEFAULT 1,
  parent_id INTEGER, fork_from INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chat_members (
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0, muted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (chat_id, character_id));
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL,               -- user | char | system
  character_id INTEGER, persona_id INTEGER, name TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL, swipes TEXT NOT NULL DEFAULT '[]', swipe INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL DEFAULT '', cost REAL NOT NULL DEFAULT 0, meta TEXT NOT NULL DEFAULT '{}',
  hidden INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);

CREATE TABLE IF NOT EXISTS spend (
  id INTEGER PRIMARY KEY, at INTEGER NOT NULL, month TEXT NOT NULL, chat_id INTEGER, kind TEXT NOT NULL,
  model TEXT NOT NULL, cost REAL NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS spend_month ON spend(month);
`;

const MIGRATIONS = [];
const DBS = new Map();
const ctx = new AsyncLocalStorage();

function openDb(file) {
  const d = new DatabaseSync(file);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  d.exec(SCHEMA);
  for (const m of MIGRATIONS) m(d);
  return d;
}
export const userDbPath = (uid) => SINGLE || path.join(USERS_DIR, `${uid}.sqlite`);
export function dbFor(uid) {
  const key = SINGLE ? 0 : uid;
  if (!DBS.has(key)) {
    fs.mkdirSync(USERS_DIR, { recursive: true, mode: 0o700 });
    DBS.set(key, openDb(userDbPath(uid)));
  }
  return DBS.get(key);
}
export function closeUserDb(uid) { DBS.get(uid)?.close(); DBS.delete(uid); }
/** Schema changes added by other modules; run on every database already open and every one opened later. */
export function migrate(fn) {
  const safe = (d) => { try { fn(d); } catch (e) { if (!/duplicate column|already exists/i.test(e.message)) throw e; } };
  MIGRATIONS.push(safe);
  for (const d of DBS.values()) safe(d);
}
/** Run fn as this user (their database, their settings). */
export const asUser = (uid, fn, user = null) => ctx.run({ uid, user }, fn);
export const currentUid = () => ctx.getStore()?.uid ?? (SINGLE ? 0 : null);
export const currentUser = () => ctx.getStore()?.user || null;
/** Key for in-memory maps that hold per-user ids (chat ids repeat across users). */
export const ukey = (id) => `${currentUid()}:${id}`;
function cur() {
  const uid = currentUid();
  if (uid == null) throw new Error('No user context for the database.');
  return dbFor(uid);
}
export const db = new Proxy({}, { get: (_, k) => { const d = cur(); const v = d[k]; return typeof v === 'function' ? v.bind(d) : v; } });

export const now = () => Date.now();

export function q(sql, ...args) { return cur().prepare(sql).all(...args); }
export function one(sql, ...args) { return cur().prepare(sql).get(...args); }
export function run(sql, ...args) { return cur().prepare(sql).run(...args); }

export function tx(fn) {
  const d = cur();
  d.exec('BEGIN');
  try { const r = fn(); d.exec('COMMIT'); return r; }
  catch (e) { d.exec('ROLLBACK'); throw e; }
}

export function getSetting(key, fallback = null) {
  const r = one('SELECT value FROM settings WHERE key = ?', key);
  if (!r) return fallback;
  try { return JSON.parse(r.value); } catch { return fallback; }
}
export function setSetting(key, value) {
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key, JSON.stringify(value));
}

export const J = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
