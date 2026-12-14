// World Info / lorebook activation, SillyTavern-compatible: keyword scan over recent messages, secondary-key
// logic, constants, deterministic probability, recursion (entries triggering entries), inclusion groups,
// timed effects (sticky / cooldown / delay, counted in messages) and a token budget.
//
// Timed effects need to know when an entry last started. After a real reply is saved, recordLore() writes the
// entries that started at that turn (turn = number of visible messages the reply was written after) and drops
// any records from that turn on. A swipe is written at the same turn, so it replaces its own record; deleting
// messages and replying again rewinds the timers. Previews (inspector, helpers) never write.
import { q, run, tx, J, migrate } from './db.js';

for (const sql of [
  'ALTER TABLE entries ADD COLUMN sticky INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE entries ADD COLUMN cooldown INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE entries ADD COLUMN delay INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE entries ADD COLUMN no_recurse INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE entries ADD COLUMN no_chain INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE entries ADD COLUMN chain_only INTEGER NOT NULL DEFAULT 0',
  "ALTER TABLE entries ADD COLUMN grp TEXT NOT NULL DEFAULT ''",
  'ALTER TABLE entries ADD COLUMN grp_weight INTEGER NOT NULL DEFAULT 100',
  'ALTER TABLE entries ADD COLUMN grp_first INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE lorebooks ADD COLUMN recursive INTEGER NOT NULL DEFAULT 1',
]) migrate((d) => d.exec(sql));
migrate((d) => d.exec(`CREATE TABLE IF NOT EXISTS lore_log (
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE, entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  turn INTEGER NOT NULL, PRIMARY KEY (chat_id, entry_id, turn));`));

export const MAX_RECURSION = 5; // SillyTavern's default is unlimited; passes stop as soon as nothing new triggers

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

/** Keyword/constant/probability test for one entry against a text (no timing, no recursion). */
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

export const groupsOf = (e) => String(e.grp || '').split(',').map((g) => g.trim().toLowerCase()).filter(Boolean);

/**
 * Timer state at `turn`, given the turn the entry last started (before this one).
 * stickyLeft: still in for this many messages counting this one; cooldownLeft: blocked for this many counting this one.
 */
export function timerState(entry, lastStart, turn) {
  if (lastStart == null || lastStart >= turn) return { stickyLeft: 0, cooldownLeft: 0 }; // a start at this turn is the one being redone (swipe)
  const sticky = Math.max(0, Number(entry.sticky) || 0);
  const cooldown = Math.max(0, Number(entry.cooldown) || 0);
  const end = lastStart + sticky; // the effect lasts through message lastStart + sticky
  return {
    stickyLeft: sticky && turn <= end ? end - turn + 1 : 0,
    cooldownLeft: cooldown && turn > end && turn <= end + cooldown ? end + cooldown - turn + 1 : 0,
  };
}

function lastStarts(chatId, turn) {
  const m = new Map();
  for (const r of q('SELECT entry_id, MAX(turn) AS turn FROM lore_log WHERE chat_id = ? AND turn < ? GROUP BY entry_id', chatId, turn)) m.set(r.entry_id, r.turn);
  return m;
}

// Books that apply to a chat: enabled global books, books owned by any member character, and the chat's own books.
export function booksFor(chatId, characterIds) {
  const ids = characterIds.length ? characterIds : [-1];
  return q(`SELECT * FROM lorebooks WHERE enabled = 1 AND (scope = 'global'
    OR (scope = 'character' AND owner_id IN (${ids.map(() => '?').join(',')}))
    OR (scope = 'chat' AND owner_id = ?))`, ...ids, chatId);
}

/**
 * The selection itself, without the database (tested directly).
 * candidates: entries, each with .scan (the text its book scans) and .recursive (its book lets other entries trigger it).
 * starts: Map entry id -> the turn it last started before `turn`.
 * Returns { picked: [entry + why], dropped: [{ entry, why }] }, before the token budget.
 */
export function selectEntries(candidates, { turn, seed = '', starts = new Map(), maxRecursion = MAX_RECURSION }) {
  const picked = new Map();
  const dropped = [];
  const timers = new Map(candidates.map((e) => [e.id, timerState(e, starts.get(e.id), turn)]));
  const blockedWhy = (e) => (e.delay > 0 && turn < e.delay ? 'delay' : timers.get(e.id).cooldownLeft > 0 ? 'cooldown' : null);
  const drop = (e, why) => { if (!dropped.some((d) => d.entry.id === e.id)) dropped.push({ entry: e, why }); };
  // 1. sticky entries stay in, whatever the chat says now
  for (const e of candidates) { const t = timers.get(e.id); if (t.stickyLeft > 0) picked.set(e.id, { ...e, why: 'sticky', stickyLeft: t.stickyLeft }); }
  // 2. constants and keyword hits in each book's own scan window
  for (const e of candidates) {
    if (picked.has(e.id) || e.chain_only) continue;
    if (!entryActive(e, e.scan, seed)) continue;
    const b = blockedWhy(e);
    if (b) { drop(e, b); continue; }
    picked.set(e.id, { ...e, why: e.constant ? 'constant' : 'keyword' });
  }
  // 3. recursion: the text of what is in can trigger more (skipping entries that opt out on either side)
  let fresh = [...picked.values()];
  let buffer = '';
  for (let step = 0; step < maxRecursion && fresh.length; step++) {
    const add = fresh.filter((e) => !e.no_chain).map((e) => e.content).join('\n');
    if (!add) break;
    buffer += '\n' + add;
    fresh = [];
    for (const e of candidates) {
      if (picked.has(e.id) || e.no_recurse || !e.recursive || e.constant) continue;
      if (!entryActive(e, buffer, `${seed}:r`)) continue;
      const b = blockedWhy(e);
      if (b) { drop(e, b); continue; }
      const hit = { ...e, why: 'recursion' };
      picked.set(e.id, hit); fresh.push(hit);
    }
  }
  // 4. inclusion groups: one entry per group. A sticky one keeps its place, then "wins its group" by order, else a weighted pick.
  const groups = new Map();
  for (const e of picked.values()) for (const g of groupsOf(e)) { if (!groups.has(g)) groups.set(g, []); groups.get(g).push(e); }
  for (const [g, members] of groups) {
    const live = members.filter((e) => picked.has(e.id));
    if (live.length < 2) continue;
    let winner = live.find((e) => e.why === 'sticky');
    if (!winner) { const first = live.filter((e) => e.grp_first).sort((a, b) => b.ord - a.ord); if (first.length) winner = first[0]; }
    if (!winner) {
      const total = live.reduce((s, e) => s + Math.max(1, e.grp_weight || 100), 0);
      let r = hash(`${seed}:grp:${g}`) * total;
      winner = live.find((e) => (r -= Math.max(1, e.grp_weight || 100)) < 0) || live[live.length - 1];
    }
    for (const e of live) if (e !== winner) { picked.delete(e.id); drop(e, `group “${g}”`); }
  }
  return { picked: [...picked.values()], dropped };
}

/**
 * texts: recent message texts, newest last. turn: visible messages before this reply (timers and delay use it;
 * null = no timers, e.g. a test). Returns entries grouped by position, plus .started (ids whose timers start
 * now, for recordLore) and .dropped (what matched but stayed out, and why).
 */
export function activate({ chatId, characterIds, texts, seed, budgetTokens, estimate, turn = null }) {
  const books = booksFor(chatId, characterIds);
  const out = { before_char: [], after_char: [], depth: [], list: [], started: [], dropped: [], tokens: 0, turn };
  if (!books.length) return out;
  const T = turn ?? texts.length;
  const candidates = [];
  for (const b of books) {
    const scan = texts.slice(-Math.max(1, b.scan_depth)).join('\n');
    for (const e of q('SELECT * FROM entries WHERE lorebook_id = ? AND enabled = 1', b.id)) candidates.push({ ...e, book: b.name, scan, recursive: b.recursive !== 0 });
  }
  const { picked, dropped } = selectEntries(candidates, { turn: T, seed, starts: turn == null ? new Map() : lastStarts(chatId, T) });
  // constants and sticky first, then by order (higher order = more important, kept when the budget is tight)
  picked.sort((a, b) => ((b.constant || b.why === 'sticky') - (a.constant || a.why === 'sticky')) || (b.ord - a.ord));
  let used = 0;
  for (const e of picked) {
    const t = estimate(e.content);
    if (used + t > budgetTokens) { dropped.push({ entry: e, why: 'budget' }); continue; }
    used += t;
    out.list.push(e);
  }
  out.list.sort((a, b) => a.ord - b.ord);
  for (const e of out.list) {
    delete e.scan;
    (out[e.position] || out.before_char).push(e);
    if (e.why !== 'sticky' && (e.sticky > 0 || e.cooldown > 0)) out.started.push(e.id);
  }
  out.dropped = dropped.map((d) => ({ id: d.entry.id, book: d.entry.book, title: d.entry.comment || J(d.entry.keys, [])[0] || '', why: d.why }));
  out.tokens = used;
  return out;
}

/** After a reply is saved: the entries that started at `turn`, replacing anything recorded from that turn on. */
export function recordLore(chatId, turn, startedIds = []) {
  if (turn == null) return;
  tx(() => {
    run('DELETE FROM lore_log WHERE chat_id = ? AND turn >= ?', chatId, turn);
    for (const id of new Set(startedIds)) run('INSERT OR IGNORE INTO lore_log(chat_id, entry_id, turn) VALUES(?,?,?)', chatId, id, turn);
  });
}

/** For /lore: what the next reply would get, why, what matched but stayed out, and every running timer. */
export function loreStatus({ chatId, characterIds, texts, turn, budgetTokens, estimate, seed }) {
  const r = activate({ chatId, characterIds, texts, seed, budgetTokens, estimate, turn });
  const title = (e) => e.comment || J(e.keys, [])[0] || `entry ${e.id}`;
  const books = booksFor(chatId, characterIds);
  const starts = lastStarts(chatId, turn);
  const timers = [];
  for (const b of books) {
    for (const e of q('SELECT * FROM entries WHERE lorebook_id = ? AND enabled = 1', b.id)) {
      const t = timerState(e, starts.get(e.id), turn);
      if (t.stickyLeft || t.cooldownLeft) timers.push({ id: e.id, book: b.name, title: title(e), ...t });
      else if (e.delay > 0 && turn < e.delay) timers.push({ id: e.id, book: b.name, title: title(e), delayLeft: e.delay - turn });
    }
  }
  return {
    turn,
    active: r.list.map((e) => ({ id: e.id, book: e.book, title: title(e), why: e.why, stickyLeft: e.stickyLeft || 0, position: e.position })),
    dropped: r.dropped,
    timers,
    tokens: r.tokens,
    books: books.map((b) => ({ id: b.id, name: b.name, recursive: b.recursive !== 0 })),
  };
}
