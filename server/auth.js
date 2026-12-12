// Login: username + password per user (accounts.js), opaque session cookies (only their SHA-256 is stored),
// failed logins rate-limited by forwarded client IP and globally.
import { SECURE_COOKIES } from './config.js';
import * as acc from './accounts.js';

const COOKIE = 'nexus_session';
const REMEMBER_MS = 90 * 24 * 3600 * 1000;
const SHORT_MS = 12 * 3600 * 1000;
const now = () => Date.now();

// ---- rate limiting (in memory): 6 failures per IP per 15 min, 30 failures overall per hour
const fails = new Map();
let globalFails = [];
function pruned(list, windowMs) { const t = now() - windowMs; return list.filter((x) => x > t); }
export function loginBlocked(ip) {
  const mine = pruned(fails.get(ip) || [], 15 * 60e3);
  fails.set(ip, mine);
  globalFails = pruned(globalFails, 3600e3);
  if (mine.length >= 6) return Math.ceil((mine[0] + 15 * 60e3 - now()) / 1000);
  if (globalFails.length >= 30) return Math.ceil((globalFails[0] + 3600e3 - now()) / 1000);
  return 0;
}
function noteFail(ip) { fails.set(ip, [...(fails.get(ip) || []), now()]); globalFails.push(now()); }

// verify against a fixed hash when the username does not exist, so timing does not reveal usernames
const DUMMY = acc.hashPassword('not-a-real-password');

/** Returns the user on success, else null. */
export function tryLogin(ip, username, password) {
  if (typeof password !== 'string' || password.length > 1024 || typeof username !== 'string' || username.length > 64) { noteFail(ip); return null; }
  const u = acc.userByName(username);
  const ok = acc.verifyPassword(password, u?.hash || DUMMY) && u && !u.disabled;
  if (!ok) { noteFail(ip); return null; }
  fails.delete(ip);
  return u;
}

function cookieToken(req) {
  const c = req.headers.cookie || '';
  const m = c.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? m[1] : null;
}

export function createSession(userId, remember, agent = '') {
  const ttl = remember ? REMEMBER_MS : SHORT_MS;
  const token = acc.newSession(userId, ttl, agent);
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (SECURE_COOKIES) parts.push('Secure');
  if (remember) parts.push(`Max-Age=${Math.floor(ttl / 1000)}`);
  return parts.join('; ');
}

/** The logged-in user for this request, or null. */
export const userOf = (req) => acc.sessionUser(cookieToken(req));

export function destroySession(req) {
  acc.dropSession(cookieToken(req));
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax${SECURE_COOKIES ? '; Secure' : ''}; Max-Age=0`;
}

export function changePassword(userId, oldPw, newPw) {
  const u = acc.userById(userId);
  if (!u || !acc.verifyPassword(oldPw, u.hash)) return false;
  acc.updateUser(userId, { password: newPw });
  return true;
}
