// World Info / lorebook activation: keyword scan over recent messages, secondary-key logic,
// constants, deterministic probability, and a token budget.
import { q, J } from './db.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function keyMatcher(key) {
  const k = String(key || '').trim();
  if (!k) return null;
  const m = k.match(/^\/(.+)\/([a-z]*)$/i);
  if (m) { try { return new RegExp(m[1], m[2].includes('i') ? m[2] : m[2] + 'i'); } catch { return null; } }
  // word-safe, case-insensitive; keys ending in punctuation or starting with it skip the boundary on that side
  const pre = /^\w/.test(k) ? '\\b' : '';
  const post = /\w$/.test(k) ? '\\b' : '';
  return new RegExp(pre + esc(k) + post, 'i');
}

const anyHit = (keys, text) => keys.some((k) => keyMatcher(k)?.test(text));
const allHit = (keys, text) => keys.every((k) => keyMatcher(k)?.test(text));

function hash(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967295; }

export function entryActive(e, text, seed = '') {
  if (!e.enabled) return false;
  let on = !!e.constant;
  if (!on) {
    const keys = J(e.keys, []);
    if (!keys.length || !anyHit(keys, text)) return false;
    const sec = J(e.secondary, []);
    if (sec.length) {
      if (e.logic === 'and_any') on = anyHit(sec, text);
      else if (e.logic === 'and_all') on = allHit(sec, text);
      else if (e.logic === 'not_any') on = !anyHit(sec, text);
      else if (e.logic === 'not_all') on = !allHit(sec, text);
      else on = true;
    } else on = true;
  }
  if (on && e.probability < 100) on = hash(`${seed}:${e.id}`) * 100 < e.probability;
  return on;
}

// Books that apply to a chat: enabled global books, books owned by any member character, and the chat's own books.
export function booksFor(chatId, characterIds) {
  const ids = characterIds.length ? characterIds : [-1];
  return q(`SELECT * FROM lorebooks WHERE enabled = 1 AND (scope = 'global'
    OR (scope = 'character' AND owner_id IN (${ids.map(() => '?').join(',')}))
    OR (scope = 'chat' AND owner_id = ?))`, ...ids, chatId);
}

// texts: recent message texts, newest last. Returns activated entries grouped by position.
export function activate({ chatId, characterIds, texts, seed, budgetTokens, estimate }) {
  const books = booksFor(chatId, characterIds);
  const out = { before_char: [], after_char: [], depth: [], list: [] };
  if (!books.length) return out;
  const entries = [];
  for (const b of books) {
    const scan = texts.slice(-Math.max(1, b.scan_depth)).join('\n');
    for (const e of q('SELECT * FROM entries WHERE lorebook_id = ? AND enabled = 1', b.id)) {
      if (entryActive(e, scan, seed)) entries.push({ ...e, book: b.name });
    }
  }
  // constants first, then by order (higher order = more important, kept when the budget is tight)
  entries.sort((a, b) => (b.constant - a.constant) || (b.ord - a.ord));
  let used = 0;
  for (const e of entries) {
    const t = estimate(e.content);
    if (used + t > budgetTokens) continue;
    used += t;
    out.list.push(e);
  }
  out.list.sort((a, b) => a.ord - b.ord);
  for (const e of out.list) (out[e.position] || out.before_char).push(e);
  out.tokens = used;
  return out;
}
