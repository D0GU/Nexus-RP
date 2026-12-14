// Story codex: people, places, objects, concepts and factions that appear in a chat, plus the chat's events.
// Entries start in their chat; non-event entries can become world-wide (shared by every chat in the world).
// Extraction runs on the helper model after replies; matching is by name/alias, case-insensitive.
import { q, one, run, now, tx, J, migrate, ukey } from './db.js';
import { complete, parseJson } from './openrouter.js';

migrate((d) => d.exec(`
CREATE TABLE IF NOT EXISTS worlds (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS codex (
  id INTEGER PRIMARY KEY, world_id INTEGER REFERENCES worlds(id) ON DELETE CASCADE,
  chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE,          -- NULL = world-wide
  kind TEXT NOT NULL,                                                -- person | place | object | concept | faction | event
  name TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]', summary TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '',
  first_msg INTEGER, last_msg INTEGER, mentions INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'auto',
  suggest_global INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS codex_chat ON codex(chat_id);
CREATE INDEX IF NOT EXISTS codex_world ON codex(world_id);
CREATE TABLE IF NOT EXISTS codex_log (
  id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, message_id INTEGER, entry_id INTEGER NOT NULL, action TEXT NOT NULL,
  before TEXT, created INTEGER NOT NULL);
`));
// worlds.tone lives here, right after the table exists: tone.js is imported first, so on a brand-new database
// its own ALTER ran before CREATE TABLE worlds and the column was never added (POST /api/worlds then failed)
for (const sql of ['ALTER TABLE chats ADD COLUMN world_id INTEGER', "ALTER TABLE worlds ADD COLUMN theme TEXT NOT NULL DEFAULT ''",
  'ALTER TABLE characters ADD COLUMN world_id INTEGER', "ALTER TABLE worlds ADD COLUMN tone TEXT NOT NULL DEFAULT ''"]) migrate((d) => d.exec(sql));

/** World for a new chat: the one most of its characters belong to, else the default world. */
export function worldForCharacters(ids) {
  const counts = new Map();
  for (const id of ids) {
    const w = one('SELECT c.world_id FROM characters c JOIN worlds w ON w.id = c.world_id WHERE c.id = ?', id)?.world_id;
    if (w) counts.set(w, (counts.get(w) || 0) + 1);
  }
  if (!counts.size) return defaultWorld().id;
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

/** Setting text for the prompt (empty when the world has no theme or description). */
export function worldBrief(chat) {
  const w = one('SELECT * FROM worlds WHERE id = ?', worldOfChat(chat));
  if (!w || (!w.theme.trim() && !w.description.trim())) return '';
  return `Setting: ${w.name}${w.theme.trim() ? ` (${w.theme.trim()})` : ''}.${w.description.trim() ? `\n${w.description.trim()}` : ''}\nKeep places, technology, names, customs and turns of phrase true to this setting.`;
}

export const KINDS = ['person', 'place', 'object', 'concept', 'faction', 'event'];
export const SHAREABLE = new Set(['person', 'place', 'object', 'concept', 'faction']);

// ---------------------------------------------------------------- worlds
export function defaultWorld() {
  let w = one('SELECT * FROM worlds ORDER BY id LIMIT 1');
  if (!w) { const r = run('INSERT INTO worlds(name, description, created, updated) VALUES(?,?,?,?)', 'Default world', '', now(), now()); w = one('SELECT * FROM worlds WHERE id = ?', Number(r.lastInsertRowid)); }
  return w;
}
export function worldOfChat(chat) {
  if (chat.world_id && one('SELECT id FROM worlds WHERE id = ?', chat.world_id)) return chat.world_id;
  const w = defaultWorld();
  run('UPDATE chats SET world_id = ? WHERE id = ?', w.id, chat.id);
  return w.id;
}

// ---------------------------------------------------------------- shaping
export const entryOut = (e) => ({ ...e, aliases: J(e.aliases, []), scope: e.chat_id ? 'chat' : 'world' });
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/\s+/g, ' ').trim();
const namesOf = (e) => [e.name, ...J(e.aliases, [])].map(norm).filter(Boolean);

/** Entries visible to a chat: its own plus its world's. */
export function entriesFor(chatId) {
  const chat = one('SELECT * FROM chats WHERE id = ?', chatId);
  if (!chat) return [];
  const worldId = worldOfChat(chat);
  return q('SELECT * FROM codex WHERE chat_id = ? OR (chat_id IS NULL AND world_id = ?) ORDER BY kind, name COLLATE NOCASE', chatId, worldId);
}

function findByName(entries, name, aliases = []) {
  const wanted = new Set([name, ...aliases].map(norm).filter(Boolean));
  return entries.find((e) => namesOf(e).some((n) => wanted.has(n)));
}

// Characters that already have cards (never duplicated into the codex)
function cardNames(chatId) {
  const rows = q('SELECT c.name FROM chat_members m JOIN characters c ON c.id = m.character_id WHERE m.chat_id = ?', chatId);
  const persona = one('SELECT p.name FROM chats c LEFT JOIN personas p ON p.id = c.persona_id WHERE c.id = ?', chatId)?.name;
  const names = new Set();
  for (const r of rows) { names.add(norm(r.name)); names.add(norm(r.name.split(/\s+/)[0])); }
  if (persona) names.add(norm(persona));
  names.add('user'); names.add('you');
  return names;
}

// ---------------------------------------------------------------- extraction
const EXTRACT_SYSTEM = `You keep the codex of an ongoing roleplay story, like a novelist's notes. From the NEW MESSAGES, record only what matters to the story:
- new people (named or clearly recurring NPCs), places, objects (items that are given, found, used, lost, or matter), concepts (magic systems, customs, rules of the world, secrets, titles) and factions;
- new facts about entries that already exist (a wound, a promise, who now holds an item, a changed relationship);
- events: things that HAPPENED in these messages that change the story (decisions, deals, fights, reveals, arrivals, departures, gifts). Skip small talk and gestures.
Never add the main characters listed under CAST or the user's character as people (facts about them can go in events). Call the user's character by the name given in CAST, never "the user".
Write summaries as standalone plain facts, past tense for events, present tense for things. Be brief: a summary is one or two sentences.
Return JSON only:
{"new": [{"kind": "person|place|object|concept|faction", "name": "", "aliases": [], "summary": ""}],
 "updates": [{"name": "existing entry name", "fact": "one new fact"}],
 "events": [{"title": "3-8 words", "summary": "one or two sentences"}]}
Use empty arrays when nothing qualifies. Most exchanges add 0-2 things.`;

const extracting = new Set();

/**
 * Scan messages (default: the last exchange ending at messageId) and update the codex.
 * Returns { added: [ids], updated: [ids] } and records them on the message meta for undo.
 */
export async function extractCodex(chatId, { messageId = null, lookback = 2, model, kind = 'codex' } = {}) {
  const ek = ukey(chatId);
  if (extracting.has(ek)) return { added: [], updated: [], skipped: 'busy' };
  extracting.add(ek);
  try {
    const chat = one('SELECT * FROM chats WHERE id = ?', chatId);
    if (!chat) return { added: [], updated: [] };
    const worldId = worldOfChat(chat);
    const upto = messageId || one('SELECT MAX(id) AS m FROM messages WHERE chat_id = ? AND hidden = 0', chatId)?.m;
    if (!upto) return { added: [], updated: [] };
    const msgs = q('SELECT * FROM messages WHERE chat_id = ? AND hidden = 0 AND id <= ? ORDER BY id DESC LIMIT ?', chatId, upto, Math.max(1, lookback)).reverse();
    if (!msgs.length) return { added: [], updated: [] };
    const persona = one('SELECT p.name FROM chats c LEFT JOIN personas p ON p.id = c.persona_id WHERE c.id = ?', chatId)?.name || 'User';
    const cast = q('SELECT c.name FROM chat_members m JOIN characters c ON c.id = m.character_id WHERE m.chat_id = ?', chatId).map((r) => r.name);
    const existing = entriesFor(chatId);
    const known = existing.filter((e) => e.kind !== 'event').map((e) => `- [${e.kind}] ${e.name}${J(e.aliases, []).length ? ` (${J(e.aliases, []).join(', ')})` : ''}: ${e.summary.slice(0, 140)}`).join('\n');
    const recentEvents = existing.filter((e) => e.kind === 'event' && e.chat_id === chatId).slice(-6).map((e) => `- ${e.name}: ${e.summary.slice(0, 120)}`).join('\n');
    const text = msgs.map((m) => `${m.role === 'user' ? persona : m.name}: ${m.content}`).join('\n\n').slice(-14000);
    const r = await complete({
      model, temperature: 0.2, maxTokens: 900, json: true,
      messages: [{ role: 'system', content: EXTRACT_SYSTEM },
        { role: 'user', content: `CAST (have their own cards, never add as people): ${[...cast, `${persona} (the user)`].join(', ')}\n\nCODEX SO FAR:\n${known || '(empty)'}\n\nRECENT EVENTS:\n${recentEvents || '(none)'}\n\nNEW MESSAGES:\n${text}` }],
    }, { chatId, kind });
    const j = parseJson(r.text) || {};
    const skip = cardNames(chatId);
    const added = []; const updated = [];
    tx(() => {
      for (const n of (Array.isArray(j.new) ? j.new : []).slice(0, 6)) {
        const k = SHAREABLE.has(n?.kind) ? n.kind : null;
        const name = String(n?.name || '').trim().slice(0, 80);
        if (!k || !name || skip.has(norm(name))) continue;
        const aliases = (Array.isArray(n.aliases) ? n.aliases : []).map((a) => String(a).trim().slice(0, 60)).filter(Boolean).slice(0, 6);
        const hit = findByName(existing, name, aliases);
        if (hit) { // the model re-announced something known: treat as a mention
          bump(hit, upto, chatId, updated);
          continue;
        }
        const res = run(`INSERT INTO codex(world_id, chat_id, kind, name, aliases, summary, first_msg, last_msg, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?)`,
          worldId, chatId, k, name, JSON.stringify(aliases), String(n.summary || '').trim().slice(0, 600), upto, upto, now(), now());
        const id = Number(res.lastInsertRowid);
        run('INSERT INTO codex_log(chat_id, message_id, entry_id, action, created) VALUES(?,?,?,?,?)', chatId, upto, id, 'add', now());
        existing.push(one('SELECT * FROM codex WHERE id = ?', id));
        added.push(id);
      }
      for (const u of (Array.isArray(j.updates) ? j.updates : []).slice(0, 6)) {
        const hit = findByName(existing, u?.name || '');
        const fact = String(u?.fact || '').trim().slice(0, 400);
        if (!hit || !fact || hit.kind === 'event') continue;
        if (hit.details.toLowerCase().includes(fact.toLowerCase().slice(0, 40))) continue;
        run('INSERT INTO codex_log(chat_id, message_id, entry_id, action, before, created) VALUES(?,?,?,?,?,?)', chatId, upto, hit.id, 'update', JSON.stringify({ details: hit.details }), now());
        const details = (hit.details ? hit.details + '\n' : '') + `- ${fact}`;
        run('UPDATE codex SET details = ?, last_msg = ?, mentions = mentions + 1, updated = ? WHERE id = ?', details.slice(-4000), upto, now(), hit.id);
        hit.details = details;
        if (!updated.includes(hit.id)) updated.push(hit.id);
      }
      for (const ev of (Array.isArray(j.events) ? j.events : []).slice(0, 3)) {
        const title = String(ev?.title || '').trim().slice(0, 80);
        if (!title) continue;
        const res = run(`INSERT INTO codex(world_id, chat_id, kind, name, summary, first_msg, last_msg, created, updated) VALUES(?,?,?,?,?,?,?,?,?)`,
          worldId, chatId, 'event', title, String(ev.summary || '').trim().slice(0, 600), upto, upto, now(), now());
        const id = Number(res.lastInsertRowid);
        run('INSERT INTO codex_log(chat_id, message_id, entry_id, action, created) VALUES(?,?,?,?,?)', chatId, upto, id, 'add', now());
        added.push(id);
      }
      // mentions in the new text bump existing entries (cheap, no model)
      const lower = norm(text);
      for (const e of existing) {
        if (e.kind === 'event' || added.includes(e.id) || updated.includes(e.id)) continue;
        if (namesOf(e).some((n) => n.length > 2 && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower))) {
          run('UPDATE codex SET mentions = mentions + 1, last_msg = ? WHERE id = ?', upto, e.id);
        }
      }
      refreshSuggestions(chatId, worldId);
      const m = one('SELECT meta FROM messages WHERE id = ?', upto);
      if (m && (added.length || updated.length)) {
        const meta = J(m.meta, {});
        meta.codex = { added: [...new Set([...(meta.codex?.added || []), ...added])], updated: [...new Set([...(meta.codex?.updated || []), ...updated])] };
        run('UPDATE messages SET meta = ? WHERE id = ?', JSON.stringify(meta), upto);
      }
    });
    return { added, updated, cost: r.cost, messageId: upto };
  } finally { extracting.delete(ek); }
}

function bump(e, msgId, chatId, updated) {
  run('UPDATE codex SET mentions = mentions + 1, last_msg = ?, updated = ? WHERE id = ?', msgId, now(), e.id);
  void chatId; void updated;
}

// Suggest world-wide for chat entries that matter (3+ mentions) or that another chat in the world also has.
export function refreshSuggestions(chatId, worldId) {
  const mine = q('SELECT * FROM codex WHERE chat_id = ? AND kind != ? AND suggest_global = 0', chatId, 'event');
  if (!mine.length) return;
  const others = q('SELECT * FROM codex WHERE world_id = ? AND chat_id IS NOT NULL AND chat_id != ? AND kind != ?', worldId, chatId, 'event');
  for (const e of mine) {
    const elsewhere = findByName(others, e.name, J(e.aliases, []));
    if (e.mentions >= 3 || elsewhere) run('UPDATE codex SET suggest_global = 1 WHERE id = ?', e.id);
  }
}

/** Make a chat entry world-wide; merges any same-named entries in the world's other chats. */
export function promote(entryId) {
  const e = one('SELECT * FROM codex WHERE id = ?', entryId);
  if (!e) throw new Error('not found');
  if (e.kind === 'event') throw new Error('Events stay in their chat.');
  return tx(() => {
    const twins = q('SELECT * FROM codex WHERE world_id = ? AND id != ? AND kind != ?', e.world_id, e.id, 'event').filter((x) => namesOf(x).some((n) => namesOf(e).includes(n)));
    let details = e.details; const aliases = new Set(J(e.aliases, []));
    let mentions = e.mentions;
    for (const t of twins) {
      if (t.details) details = [details, t.details].filter(Boolean).join('\n');
      for (const a of J(t.aliases, [])) aliases.add(a);
      if (norm(t.name) !== norm(e.name)) aliases.add(t.name);
      mentions += t.mentions;
      run('DELETE FROM codex WHERE id = ?', t.id);
    }
    run('UPDATE codex SET chat_id = NULL, suggest_global = 0, details = ?, aliases = ?, mentions = ?, updated = ? WHERE id = ?',
      details.slice(-6000), JSON.stringify([...aliases].slice(0, 12)), mentions, now(), e.id);
    return { merged: twins.length };
  });
}

/** Undo what the extraction did on one message. */
export function undoForMessage(messageId) {
  const logs = q('SELECT * FROM codex_log WHERE message_id = ? ORDER BY id DESC', messageId);
  tx(() => {
    for (const l of logs) {
      if (l.action === 'add') run('DELETE FROM codex WHERE id = ?', l.entry_id);
      else if (l.action === 'update' && l.before) run('UPDATE codex SET details = ? WHERE id = ?', J(l.before, {}).details || '', l.entry_id);
      run('DELETE FROM codex_log WHERE id = ?', l.id);
    }
    const m = one('SELECT meta FROM messages WHERE id = ?', messageId);
    if (m) { const meta = J(m.meta, {}); delete meta.codex; run('UPDATE messages SET meta = ? WHERE id = ?', JSON.stringify(meta), messageId); }
  });
  return { undone: logs.length };
}

// ---------------------------------------------------------------- prompt context
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Codex text for the prompt: entries mentioned in recent messages (chat + world), pinned ones, and the latest events.
 * texts: recent message texts (newest last).
 */
export function codexContext(chatId, texts, { budgetTokens = 1500, estimate = (s) => Math.ceil(s.length / 3.6), events = 8 } = {}) {
  const all = entriesFor(chatId);
  if (!all.length) return { text: '', ids: [] };
  const scan = norm(texts.slice(-6).join('\n'));
  const things = all.filter((e) => e.kind !== 'event');
  const hit = things.filter((e) => e.pinned || namesOf(e).some((n) => n.length > 2 && new RegExp(`\\b${esc(n)}\\b`).test(scan)));
  // most recently relevant first, then by mentions
  hit.sort((a, b) => (b.pinned - a.pinned) || ((b.last_msg || 0) - (a.last_msg || 0)) || (b.mentions - a.mentions));
  const lines = []; const ids = []; let used = 0;
  for (const e of hit) {
    const al = J(e.aliases, []);
    const line = `- ${e.name}${al.length ? ` (${al.join(', ')})` : ''} [${e.kind}${e.chat_id ? '' : ', known across this world'}]: ${e.summary}${e.details ? ' ' + e.details.split('\n').slice(-5).map((d) => d.replace(/^- /, '')).join(' ') : ''}`;
    const t = estimate(line);
    if (used + t > budgetTokens) continue;
    used += t; lines.push(line); ids.push(e.id);
  }
  const evs = all.filter((e) => e.kind === 'event' && e.chat_id === chatId).sort((a, b) => (a.first_msg || 0) - (b.first_msg || 0)).slice(-events);
  const parts = [];
  if (lines.length) parts.push(`Codex (people, places and things that came up; use them when they fit, stay consistent with these facts):\n${lines.join('\n')}`);
  if (evs.length) parts.push(`Recent story events, oldest first:\n${evs.map((e) => `- ${e.name}: ${e.summary}`).join('\n')}`);
  return { text: parts.join('\n\n'), ids };
}

export function codexForChat(chatId) {
  const chat = one('SELECT * FROM chats WHERE id = ?', chatId);
  const worldId = chat ? worldOfChat(chat) : null;
  return { worldId, world: worldId ? one('SELECT * FROM worlds WHERE id = ?', worldId) : null, entries: entriesFor(chatId).map(entryOut) };
}
