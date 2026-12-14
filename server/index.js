// Nexus server: JSON API + SSE generation + static frontend. Node built-ins only.
import { normalizeTone, afterReplyTone, toneLabel, TONES } from './tone.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PORT, HOST, WEB_DIST, MEDIA_DIR, BACKUP_DIR, COMFY_URL } from './config.js';
import { q, one, run, tx, now, J, getSetting, setSetting, asUser, currentUser, currentUid, ukey, migrate } from './db.js';
import * as auth from './auth.js';
import * as acc from './accounts.js';
import { readSecrets, writeSecrets, listModels, capabilities, spendSummary, keyStatus } from './openrouter.js';
import { generate, revoiceLine, inspection, maybeSummarize, speakerMeter, membersOf, personaOf, chatRow, visibleHistory,
  messageOut, genSettings, DEFAULT_GEN, monthTotal, modelFor, codexAfterReply, helperModel as helperModelFor } from './generate.js';
import { assemble, getStack, DEFAULT_STACK, BLOCK_HELP, NARRATION, macros, estimate } from './prompt.js';
import { loreStatus } from './lore.js';
import { splitRoll, rollDice, rollText } from './dice.js';
import * as codex from './codex.js';
import { generateStory, storyMeters, isStory, newcomerJobs, setNewcomerHook } from './story.js';
import { assist } from './assist.js';
import { describeScene } from './describe.js';
import { draftVoice, draftPersonaVoice, forgeCharacter, testVoice, adviseVoice, applyVoice } from './voiceops.js';
import { normalizeProfile } from './voice/profile.js';
import { DIALECT_PRESETS } from './voice/dialect.js';
import { dialogueSpans } from './voice/slop.js';
import { parseCardFile, toCardV2 } from './importers/stcard.js';
import { parseWorld, toWorld } from './importers/stworld.js';
import { writePngText } from './importers/png.js';
import { extractText } from './importers/textextract.js';
import { comfyStatus, generatePortraits } from './importers/comfy.js';
import { runBackup, localDay, safeName } from './backup.js';
import { modelInfo } from './openrouter.js';

const MAX_BODY = 4 * 1024 * 1024;
fs.mkdirSync(path.join(MEDIA_DIR, 'tmp'), { recursive: true });

// ---------------------------------------------------------------- helpers
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const bad = (msg) => { throw new HttpError(400, msg); };
const notFound = () => { throw new HttpError(404, 'not found'); };

function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
}
async function readBody(req, limit = MAX_BODY, raw = false) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'too large'); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  if (raw) return buf;
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { bad('invalid JSON'); }
}
const str = (v, max = 500, def = '') => (v === undefined || v === null ? def : String(v).slice(0, max));
const int = (v) => { const n = Number(v); if (!Number.isInteger(n)) bad('bad id'); return n; };
const arr = (v, max = 50, len = 200) => (Array.isArray(v) ? v.map((x) => str(x, len).trim()).filter(Boolean).slice(0, max) : []);
const clientIp = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';

const IMG_SIG = /^(ffd8ff|89504e47|52494646.{8}57454250|474946)/;
const imgExt = (buf) => { const h = buf.subarray(0, 4).toString('hex'); return h.startsWith('ffd8') ? 'jpg' : h.startsWith('8950') ? 'png' : h.startsWith('4749') ? 'gif' : 'webp'; };
function saveMedia(buf, prefix) {
  if (!IMG_SIG.test(buf.subarray(0, 12).toString('hex'))) bad('Use a JPEG, PNG, WebP or GIF image.');
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const name = `${prefix}-${crypto.randomBytes(5).toString('hex')}.${imgExt(buf)}`;
  fs.writeFileSync(path.join(MEDIA_DIR, name), buf, { mode: 0o600 });
  return name;
}
// media still used elsewhere (a gallery image that is also the avatar) is kept
function dropMedia(name) {
  if (!name || !/^[\w.-]+$/.test(name)) return;
  if (one('SELECT 1 FROM gallery WHERE file = ? UNION SELECT 1 FROM characters WHERE avatar = ? UNION SELECT 1 FROM personas WHERE avatar = ?', name, name, name)) return;
  fs.rmSync(path.join(MEDIA_DIR, name), { force: true });
}
migrate((d) => d.exec(`CREATE TABLE IF NOT EXISTS gallery (
  id INTEGER PRIMARY KEY, character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  file TEXT NOT NULL, caption TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'upload', sort INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS gallery_char ON gallery(character_id, sort, id);`));
const galleryOut = (g) => ({ ...g, url: `/api/media/${g.file}` });
function addToGallery(characterId, file, source, caption = '') {
  if (one('SELECT id FROM gallery WHERE character_id = ? AND file = ?', characterId, file)) return null;
  const sort = (one('SELECT MAX(sort) AS m FROM gallery WHERE character_id = ?', characterId)?.m ?? 0) + 1;
  return Number(run('INSERT INTO gallery(character_id, file, caption, source, sort, created) VALUES(?,?,?,?,?,?)', characterId, file, caption, source, sort, now()).lastInsertRowid);
}

// ---------------------------------------------------------------- data shaping
const CHAR_FIELDS = ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history', 'creator_notes', 'cast_note', 'creator', 'version', 'model'];
function charOut(c, full = false) {
  const base = { id: c.id, name: c.name, avatar: c.avatar, tags: J(c.tags, []), fav: c.fav, model: c.model, world_id: c.world_id ?? null, voice_status: c.voice_status, voice_source: c.voice_source, updated: c.updated,
    blurb: (c.cast_note || c.description || '').replace(/\s+/g, ' ').slice(0, 160) };
  if (!full) return { ...base, lines: one('SELECT COUNT(*) AS n FROM lines WHERE character_id = ?', c.id).n, gallery: one('SELECT COUNT(*) AS n FROM gallery WHERE character_id = ?', c.id).n };
  return { ...c, tags: J(c.tags, []), alt_greetings: J(c.alt_greetings, []), extensions: J(c.extensions, {}), voice: normalizeProfile(J(c.voice, {})),
    lines: q('SELECT * FROM lines WHERE character_id = ? ORDER BY id DESC', c.id).map((l) => ({ ...l, moods: J(l.moods, []) })),
    lorebooks: q("SELECT id, name FROM lorebooks WHERE scope = 'character' AND owner_id = ?", c.id) };
}
const personaOut = (p) => ({ ...p, voice: normalizeProfile(J(p.voice, {})), lines: q('SELECT * FROM lines WHERE persona_id = ? ORDER BY id DESC', p.id).map((l) => ({ ...l, moods: J(l.moods, []) })) });

function chatList() {
  return q('SELECT * FROM chats ORDER BY updated DESC').map((c) => {
    const members = q('SELECT c.id, c.name, c.avatar FROM chat_members m JOIN characters c ON c.id = m.character_id WHERE m.chat_id = ? ORDER BY m.sort', c.id);
    const last = one('SELECT name, content, role FROM messages WHERE chat_id = ? AND hidden = 0 ORDER BY id DESC LIMIT 1', c.id);
    const count = one('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?', c.id).n;
    return { id: c.id, title: c.title, updated: c.updated, members, count, parent_id: c.parent_id, world_id: c.world_id, kind: c.kind || 'character',
      last: last ? `${last.role === 'user' ? 'You: ' : last.name === 'Narrator' ? '' : last.name + ': '}${last.content.replace(/[*_]/g, '').replace(/\s+/g, ' ').slice(0, 120)}` : '' };
  });
}

function chatFull(id) {
  const chat = chatRow(id) || notFound();
  const members = membersOf(id);
  return {
    ...chat, scene: J(chat.scene, {}),
    members: members.map((m) => ({ id: m.id, name: m.name, avatar: m.avatar, muted: m.muted, model: m.model, voice_status: m.voice_status })),
    persona: personaOf(chat),
    world: one('SELECT id, name FROM worlds WHERE id = ?', codex.worldOfChat(chat)),
    codexCount: one('SELECT COUNT(*) AS n FROM codex WHERE chat_id = ? OR (chat_id IS NULL AND world_id = ?)', id, codex.worldOfChat(chat)).n,
    messages: q('SELECT * FROM messages WHERE chat_id = ? ORDER BY id', id).map(messageOut),
    meters: isStory(chat) ? storyMeters(id) : members.map((m) => speakerMeter(id, m)).filter(Boolean),
  };
}

function bootstrap() {
  const g = genSettings();
  const me = currentUser();
  ensureUserData(me);
  return {
    user: acc.publicUser(me),
    settings: { appearance: getSetting('appearance', {}), gen: { ...g, hasKey: !!readSecrets().openrouter_key }, last: getSetting('last', {}), ui: getSetting('ui', {}) },
    characters: q('SELECT * FROM characters ORDER BY fav DESC, updated DESC').map((c) => charOut(c)),
    personas: q('SELECT * FROM personas ORDER BY is_default DESC, id').map(personaOut),
    chats: chatList(),
    lorebooks: lorebookList(),
    worlds: worldList(),
    spend: { month: monthTotal(), cap: me?.monthly_cap != null ? me.monthly_cap : g.softCap, hard: me?.monthly_cap != null },
    narrations: Object.keys(NARRATION),
    tones: Object.entries(TONES).map(([id, t]) => ({ id, label: t.label, rules: t.rules })),
  };
}

function lorebookList() {
  return q('SELECT b.*, (SELECT COUNT(*) FROM entries e WHERE e.lorebook_id = b.id) AS count FROM lorebooks b ORDER BY scope, name').map((b) => ({
    ...b, owner: b.scope === 'character' ? one('SELECT name FROM characters WHERE id = ?', b.owner_id)?.name : b.scope === 'chat' ? one('SELECT title FROM chats WHERE id = ?', b.owner_id)?.title : null,
  }));
}

// Lorebook timing, recursion and inclusion-group fields, cleaned (missing ones fall back to `cur`, else off)
const TIMING = ['sticky', 'cooldown', 'delay', 'no_recurse', 'no_chain', 'chain_only', 'grp', 'grp_weight', 'grp_first'];
function timing(e, cur = {}) {
  const n = (k, max, def = 0) => (k in e ? Math.max(0, Math.min(max, Math.trunc(Number(e[k]) || 0))) : (cur[k] ?? def));
  const b = (k) => (k in e ? (e[k] ? 1 : 0) : (cur[k] ?? 0));
  return { sticky: n('sticky', 999), cooldown: n('cooldown', 999), delay: n('delay', 9999), no_recurse: b('no_recurse'), no_chain: b('no_chain'), chain_only: b('chain_only'),
    grp: 'grp' in e ? str(e.grp, 120).trim() : (cur.grp ?? ''), grp_weight: 'grp_weight' in e ? Math.max(1, Math.min(1000, Math.trunc(Number(e.grp_weight)) || 100)) : (cur.grp_weight ?? 100), grp_first: b('grp_first') };
}
function insertEntries(bookId, entries) {
  for (const e of entries) {
    const t = timing(e);
    run(`INSERT INTO entries(lorebook_id, keys, secondary, logic, content, comment, constant, enabled, position, depth, ord, probability,
      sticky, cooldown, delay, no_recurse, no_chain, chain_only, grp, grp_weight, grp_first)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, bookId, JSON.stringify(arr(e.keys, 60, 100)), JSON.stringify(arr(e.secondary, 60, 100)),
    ['and_any', 'not_all', 'not_any', 'and_all'].includes(e.logic) ? e.logic : 'and_any', str(e.content, 20000), str(e.comment, 200),
    e.constant ? 1 : 0, e.enabled === false ? 0 : 1, ['before_char', 'after_char', 'depth'].includes(e.position) ? e.position : 'before_char',
    Number.isFinite(+e.depth) ? Math.max(0, Math.min(50, +e.depth)) : 4, Number.isFinite(+e.order) ? +e.order : (Number.isFinite(+e.ord) ? +e.ord : 100),
    Number.isFinite(+e.probability) ? Math.max(0, Math.min(100, +e.probability)) : 100,
    t.sticky, t.cooldown, t.delay, t.no_recurse, t.no_chain, t.chain_only, t.grp, t.grp_weight, t.grp_first);
  }
}

// background voice drafts (import / first save / key saved), two at a time
const drafting = new Set();
const draftQueue = [];
let draftRunning = 0;
setNewcomerHook((id) => draftInBackground(id));
function draftInBackground(characterId, opts = {}) {
  const k = ukey(characterId);
  if (drafting.has(k)) return;
  drafting.add(k);
  draftQueue.push([characterId, opts, currentUid(), currentUser()]);
  pumpDrafts();
}
function pumpDrafts() {
  while (draftRunning < 2 && draftQueue.length) {
    const [id, opts, uid, user] = draftQueue.shift();
    draftRunning++;
    // each draft runs as the user who queued it (the queue is shared)
    asUser(uid, () => draftVoice(id, opts), user).catch((e) => console.error('voice draft', uid, id, e.message))
      .finally(() => { drafting.delete(`${uid}:${id}`); draftRunning--; pumpDrafts(); });
  }
}
function draftMissingVoices() {
  for (const c of q("SELECT id FROM characters WHERE voice_status IN ('', 'error') AND (length(description) > 60 OR length(first_mes) > 60)")) draftInBackground(c.id);
}

function createCharacterFromCard(card, avatarBuf, lorebook) {
  return tx(() => {
    const r = run(`INSERT INTO characters(name, description, personality, scenario, first_mes, alt_greetings, mes_example, system_prompt, post_history,
      creator_notes, tags, creator, version, extensions, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    str(card.name, 120) || 'Unnamed', str(card.description, 50000), str(card.personality, 20000), str(card.scenario, 20000), str(card.first_mes, 30000),
    JSON.stringify(arr(card.alternate_greetings, 100, 30000)), str(card.mes_example, 30000), str(card.system_prompt, 20000), str(card.post_history_instructions, 20000),
    str(card.creator_notes, 20000), JSON.stringify(arr(card.tags, 30, 60)), str(card.creator, 120), str(card.character_version, 60), JSON.stringify(card.extensions || {}), now(), now());
    const id = Number(r.lastInsertRowid);
    if (avatarBuf) { try { run('UPDATE characters SET avatar = ? WHERE id = ?', saveMedia(avatarBuf, `char${id}`), id); } catch { /* no art */ } }
    if (lorebook?.entries?.length) {
      const b = run("INSERT INTO lorebooks(name, scope, owner_id, created, updated) VALUES(?, 'character', ?, ?, ?)", str(lorebook.name, 120) || `${card.name} lore`, id, now(), now());
      insertEntries(Number(b.lastInsertRowid), lorebook.entries);
    }
    return id;
  });
}

// Lines in the edited text that are new dialogue (candidates for the line bank)
function editedLines(oldText, newText) {
  const spans = (t) => dialogueSpans(t).map(([a, b]) => t.slice(a, b).trim());
  const old = new Set(spans(oldText).map((s) => s.toLowerCase()));
  return spans(newText).filter((s) => !old.has(s.toLowerCase()) && s.length > 4).slice(0, 8);
}

// ---------------------------------------------------------------- routes
const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, ...opts });
};

// --- auth
route('GET', '/api/session', (req) => {
  const u = auth.userOf(req);
  return { authed: !!u, user: acc.publicUser(u), hasUsers: acc.userCount() > 0 };
}, { public: true });
route('POST', '/api/login', async (req, res) => {
  const ip = clientIp(req);
  const wait = auth.loginBlocked(ip);
  if (wait) return send(res, 429, { error: `Too many attempts. Try again in ${Math.ceil(wait / 60)} min.` });
  const b = await readBody(req, 4096);
  const u = auth.tryLogin(ip, str(b.username, 64).trim(), b.password);
  if (!u) { await new Promise((r) => setTimeout(r, 400)); return send(res, 401, { error: 'That username and password didn\'t match.' }); }
  return send(res, 200, { ok: true, user: acc.publicUser(u) }, { 'Set-Cookie': auth.createSession(u.id, !!b.remember, req.headers['user-agent']) });
}, { public: true });
route('POST', '/api/logout', (req, res) => send(res, 200, { ok: true }, { 'Set-Cookie': auth.destroySession(req) }));
route('POST', '/api/logout-all', (req, res) => { acc.dropUserSessions(currentUser().id); send(res, 200, { ok: true }, { 'Set-Cookie': auth.destroySession(req) }); });
route('POST', '/api/password', async (req, res) => {
  const b = await readBody(req, 4096);
  if (str(b.new, 1024).length < 8) bad('Use at least 8 characters.');
  if (!auth.changePassword(currentUser().id, str(b.old, 1024), str(b.new, 1024))) return send(res, 403, { error: 'Current password is wrong.' });
  send(res, 200, { ok: true }, { 'Set-Cookie': auth.createSession(currentUser().id, true, req.headers['user-agent']) });
});

// --- users (admin)
const userRow = (u) => ({ ...acc.publicUser(u), month: asUser(u.id, () => monthTotal(), u) });
route('GET', '/api/users', () => acc.listUsers().map(userRow), { admin: true });
route('POST', '/api/users', async (req) => {
  const b = await readBody(req, 4096);
  try {
    const u = acc.createUser({ username: str(b.username, 64), password: str(b.password, 1024), is_admin: !!b.is_admin, monthly_cap: b.monthly_cap });
    asUser(u.id, () => ensureUserData(u), u);
    return userRow(u);
  } catch (e) { bad(e.message); }
}, { admin: true });
route('PATCH', '/api/users/:id', async (req, res, p) => {
  const b = await readBody(req, 4096);
  const id = int(p.id);
  if (id === currentUser().id && (b.is_admin === false || b.disabled === true)) bad('You can’t remove your own admin rights or disable yourself.');
  try {
    const patch = {};
    for (const k of ['is_admin', 'monthly_cap', 'disabled']) if (k in b) patch[k] = b[k];
    if (b.password) patch.password = str(b.password, 1024);
    return userRow(acc.updateUser(id, patch));
  } catch (e) { if (e.message === 'not found') notFound(); bad(e.message); }
}, { admin: true });
route('DELETE', '/api/users/:id', (req, res, p) => {
  const id = int(p.id);
  if (id === currentUser().id) bad('You can’t delete your own account.');
  acc.userById(id) || notFound();
  acc.deleteUser(id);
  return { ok: true };
}, { admin: true });

// --- bootstrap, settings, models, spend
route('GET', '/api/bootstrap', () => bootstrap());
route('PUT', '/api/settings/:key', async (req, res, p) => {
  if (!['appearance', 'gen', 'last', 'ui'].includes(p.key)) notFound();
  const b = await readBody(req, 64 * 1024);
  if (typeof b.value !== 'object' || Array.isArray(b.value)) bad('value must be an object');
  let v = b.value;
  if (p.key === 'gen') {
    const cur = genSettings();
    v = { ...cur, ...v };
    delete v.hasKey;
    v.maxContext = Math.max(4096, Math.min(1000000, Number(v.maxContext) || DEFAULT_GEN.maxContext));
    v.maxTokens = Math.max(100, Math.min(8000, Number(v.maxTokens) || DEFAULT_GEN.maxTokens));
    v.temperature = Math.max(0, Math.min(2, Number(v.temperature ?? DEFAULT_GEN.temperature)));
    v.softCap = Math.max(0, Number(v.softCap ?? 25));
    if (!['none', 'minimal', 'low', 'medium', 'high'].includes(v.reasoning)) v.reasoning = 'none';
    if (!['every', 'batch', 'manual'].includes(v.codexMode)) v.codexMode = 'batch';
    v.cacheFriendly = v.cacheFriendly !== false;
    v.storyCreates = v.storyCreates !== false;
    if (!['cheap', 'default'].includes(v.providerRouting)) v.providerRouting = 'cheap';
    if (!['default', 'explicit', 'fade'].includes(v.content)) v.content = 'default';
  }
  setSetting(p.key, v);
  return { ok: true, value: v };
});
route('POST', '/api/secrets', async (req) => {
  if (!currentUser()?.is_admin) throw new HttpError(403, 'Only an admin can change the OpenRouter key.');
  const b = await readBody(req, 8192);
  if ('openrouter_key' in b) writeSecrets({ openrouter_key: str(b.openrouter_key, 300).trim() });
  const hasKey = !!readSecrets().openrouter_key;
  if (hasKey) draftMissingVoices();
  return { hasKey };
});
route('GET', '/api/key', async () => (currentUser()?.is_admin ? keyStatus() : { hasKey: !!readSecrets().openrouter_key, shared: true }));
route('GET', '/api/models', async (req) => {
  const force = new URL(req.url, 'http://x').searchParams.get('refresh') === '1';
  return (await listModels({ force })).map((m) => ({ id: m.id, name: m.name, context: m.context, prompt: m.prompt, completion: m.completion, cap: capabilities(m) }));
});
route('GET', '/api/spend', () => ({ ...spendSummary(), cap: genSettings().softCap }));
route('GET', '/api/dialects', () => DIALECT_PRESETS);
route('GET', '/api/stack', () => ({ stack: getStack(), help: BLOCK_HELP, defaults: DEFAULT_STACK }));
route('PUT', '/api/stack', async (req) => {
  const b = await readBody(req, 256 * 1024);
  if (!Array.isArray(b.stack)) bad('stack required');
  const known = new Set(DEFAULT_STACK.map((x) => x.id));
  const stack = b.stack.slice(0, 40).map((x, i) => ({
    id: known.has(x.id) ? x.id : `custom${i}-${crypto.randomBytes(2).toString('hex')}`.replace(/^custom\d+-(.*)$/, (m) => (String(x.id || '').startsWith('custom') ? String(x.id).slice(0, 30) : m)),
    kind: known.has(x.id) ? DEFAULT_STACK.find((d) => d.id === x.id).kind : 'text',
    label: str(x.label, 80) || 'Block', place: ['top', 'depth', 'end', 'history'].includes(x.place) ? x.place : 'top',
    depth: Math.max(0, Math.min(50, Number(x.depth) || 0)), enabled: x.enabled !== false, content: str(x.content, 20000),
  }));
  if (!stack.some((x) => x.id === 'history')) bad('The chat history block must stay in the stack (disable it instead).');
  for (const s of stack) if (s.id === 'history') s.place = 'history';
  setSetting('stack', stack);
  return { stack };
});
route('POST', '/api/stack/reset', () => { setSetting('stack', null); return { stack: getStack() }; });

// --- media
route('GET', '/api/media/:file', (req, res, p) => {
  if (!/^[\w.-]+$/.test(p.file)) notFound();
  // only media this user's own data points at (tmp- portrait candidates are random and short-lived)
  if (!p.file.startsWith('tmp-') && !one('SELECT 1 FROM characters WHERE avatar = ? UNION SELECT 1 FROM personas WHERE avatar = ?', p.file, p.file) && !ownsGalleryFile(p.file)) notFound();
  const f = path.join(MEDIA_DIR, p.file.startsWith('tmp-') ? 'tmp' : '', p.file);
  if (!fs.existsSync(f)) notFound();
  const ext = path.extname(f).slice(1);
  res.writeHead(200, { 'Content-Type': { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' }[ext] || 'application/octet-stream', 'Cache-Control': 'private, max-age=31536000, immutable' });
  res.end(fs.readFileSync(f));
}, { raw: true });

// --- characters
route('GET', '/api/characters', () => q('SELECT * FROM characters ORDER BY fav DESC, updated DESC').map((c) => charOut(c)));
route('GET', '/api/characters/:id', (req, res, p) => charOut(one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound(), true));
route('POST', '/api/characters', async (req) => {
  const b = await readBody(req);
  const r = run('INSERT INTO characters(name, created, updated) VALUES(?,?,?)', str(b.name, 120).trim() || 'New character', now(), now());
  return { id: Number(r.lastInsertRowid) };
});
route('PATCH', '/api/characters/:id', async (req, res, p) => {
  const b = await readBody(req, 512 * 1024);
  const cur = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  const sets = []; const vals = [];
  for (const f of CHAR_FIELDS) if (f in b) { sets.push(`${f} = ?`); vals.push(str(b[f], f === 'name' ? 120 : 60000)); }
  if ('alt_greetings' in b) { sets.push('alt_greetings = ?'); vals.push(JSON.stringify(arr(b.alt_greetings, 100, 30000))); }
  if ('tags' in b) { sets.push('tags = ?'); vals.push(JSON.stringify(arr(b.tags, 30, 60))); }
  if ('fav' in b) { sets.push('fav = ?'); vals.push(b.fav ? 1 : 0); }
  if ('world_id' in b) { sets.push('world_id = ?'); vals.push(b.world_id ? (one('SELECT id FROM worlds WHERE id = ?', int(b.world_id)) || notFound()).id : null); }
  if ('voice' in b) { sets.push('voice = ?'); vals.push(JSON.stringify(normalizeProfile(b.voice))); if (!cur.voice_status) { sets.push("voice_status = 'ready'"); sets.push("voice_source = 'manual'"); } }
  if (!sets.length) return charOut(cur, true);
  run(`UPDATE characters SET ${sets.join(', ')}, updated = ? WHERE id = ?`, ...vals, now(), cur.id);
  const row = one('SELECT * FROM characters WHERE id = ?', cur.id);
  // first real card text and no voice yet -> draft one automatically
  if (!row.voice_status && (row.description.length > 60 || row.first_mes.length > 60) && !('voice' in b)) draftInBackground(row.id);
  return charOut(row, true);
});
route('DELETE', '/api/characters/:id', (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  tx(() => { run("DELETE FROM lorebooks WHERE scope = 'character' AND owner_id = ?", c.id); run('DELETE FROM characters WHERE id = ?', c.id); });
  dropMedia(c.avatar);
  return { ok: true };
});
route('PUT', '/api/characters/:id/avatar', async (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  const buf = await readBody(req, 12 * 1024 * 1024, true);
  const name = saveMedia(buf, `char${c.id}`);
  if (c.avatar) addToGallery(c.id, c.avatar, 'avatar'); // the old portrait stays in the gallery
  run('UPDATE characters SET avatar = ?, updated = ? WHERE id = ?', name, now(), c.id);
  addToGallery(c.id, name, 'avatar');
  return { avatar: name };
});
route('POST', '/api/characters/import', async (req, res) => {
  const buf = await readBody(req, 30 * 1024 * 1024, true);
  const filename = new URL(req.url, 'http://x').searchParams.get('name') || 'card.png';
  let parsed;
  try { parsed = parseCardFile(buf, filename); } catch (e) { bad(`Couldn't read that card: ${e.message}`); }
  const id = createCharacterFromCard(parsed.card, parsed.avatar, parsed.lorebook);
  const wq = Number(new URL(req.url, 'http://x').searchParams.get('world')) || 0;
  if (wq && one('SELECT id FROM worlds WHERE id = ?', wq)) run('UPDATE characters SET world_id = ? WHERE id = ?', wq, id);
  draftInBackground(id);
  return { id, name: parsed.card.name, lorebook: !!parsed.lorebook?.entries?.length };
});
route('GET', '/api/characters/:id/export.png', (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  const book = one("SELECT * FROM lorebooks WHERE scope = 'character' AND owner_id = ? ORDER BY id LIMIT 1", c.id);
  const entries = book ? q('SELECT * FROM entries WHERE lorebook_id = ?', book.id).map((e) => ({ ...e, keys: J(e.keys, []), secondary: J(e.secondary, []), order: e.ord })) : [];
  const v2 = toCardV2({ ...c, alternate_greetings: J(c.alt_greetings, []), tags: J(c.tags, []), post_history_instructions: c.post_history, character_version: c.version,
    extensions: { ...J(c.extensions, {}), nexus: { voice: J(c.voice, {}), lines: q('SELECT text, moods, situation FROM lines WHERE character_id = ?', c.id).map((l) => ({ ...l, moods: J(l.moods, []) })) } } }, entries);
  let png = c.avatar && c.avatar.endsWith('.png') && fs.existsSync(path.join(MEDIA_DIR, c.avatar)) ? fs.readFileSync(path.join(MEDIA_DIR, c.avatar)) : fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'assets/blank-card.png'));
  const b64 = Buffer.from(JSON.stringify(v2)).toString('base64');
  png = writePngText(png, { chara: b64, ccv3: Buffer.from(JSON.stringify({ ...v2, spec: 'chara_card_v3', spec_version: '3.0' })).toString('base64') });
  res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Disposition': `attachment; filename="${safeName(c.name).replace(/"/g, '')}.png"`, 'Cache-Control': 'no-store' });
  res.end(png);
}, { raw: true });

// voice
// voice advisor: propose (nothing saved) / apply a proposal or its undo (returns the next undo)
route('POST', '/api/characters/:id/voice/advise', async (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  const b = await readBody(req, 256 * 1024);
  return adviseVoice(c.id, { profile: b.profile || null, request: str(b.request, 2000), history: Array.isArray(b.history) ? b.history.slice(-6) : [] });
});
route('POST', '/api/characters/:id/voice/apply', async (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  const b = await readBody(req, 256 * 1024);
  const undo = applyVoice(c.id, { profile: b.profile || null, addLines: Array.isArray(b.addLines) ? b.addLines.slice(0, 20) : [],
    removeLineIds: Array.isArray(b.removeLineIds) ? b.removeLineIds.slice(0, 60) : [], source: str(b.source, 120) || 'advisor' });
  return { character: charOut(one('SELECT * FROM characters WHERE id = ?', c.id), true), undo };
});
route('POST', '/api/characters/:id/voice/draft', async (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  const b = await readBody(req, 4 * 1024 * 1024);
  const r = await draftVoice(c.id, { reference: str(b.reference, 3000000), referenceName: str(b.referenceName, 200) });
  return { ...r, character: charOut(one('SELECT * FROM characters WHERE id = ?', c.id), true) };
});
route('POST', '/api/characters/:id/voice/reference', async (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  const buf = await readBody(req, 40 * 1024 * 1024, true);
  const filename = new URL(req.url, 'http://x').searchParams.get('name') || 'reference.txt';
  let text;
  try { text = extractText(buf, filename).text; } catch (e) { bad(e.message); }
  if (!text.trim()) bad('No text found in that file.');
  const r = await draftVoice(c.id, { reference: text, referenceName: filename });
  return { ...r, character: charOut(one('SELECT * FROM characters WHERE id = ?', c.id), true) };
});
route('POST', '/api/characters/:id/test', async (req, res, p) => {
  const b = await readBody(req, 256 * 1024);
  if (!str(b.situation, 2000).trim()) bad('Describe a situation first.');
  return testVoice(int(p.id), { profile: b.profile, situation: str(b.situation, 2000), model: str(b.model, 120) || undefined, narration: str(b.narration, 20) || 'asterisk' });
});
route('POST', '/api/forge', async (req) => {
  const b = await readBody(req, 16 * 1024);
  if (!str(b.idea, 4000).trim()) bad('Describe the character idea.');
  const world = b.world_id ? one('SELECT * FROM worlds WHERE id = ?', int(b.world_id)) || notFound() : null;
  const r = await forgeCharacter(str(b.idea, 4000), { name: str(b.name, 120), explicit: !!b.explicit, world });
  if (world) run('UPDATE characters SET world_id = ? WHERE id = ?', world.id, r.id);
  return r;
});

// lines
route('POST', '/api/lines', async (req) => {
  const b = await readBody(req, 64 * 1024);
  const text = str(b.text, 600).trim();
  if (!text) bad('empty line');
  const cid = b.character_id ? int(b.character_id) : null; const pid = b.persona_id ? int(b.persona_id) : null;
  if (!cid && !pid) bad('character_id or persona_id required');
  const r = run('INSERT INTO lines(character_id, persona_id, text, moods, situation, source, created) VALUES(?,?,?,?,?,?,?)',
    cid, pid, text, JSON.stringify(arr(b.moods, 6, 40).map((m) => m.toLowerCase())), str(b.situation, 160), ['manual', 'edit', 'revoice'].includes(b.source) ? b.source : 'manual', now());
  const l = one('SELECT * FROM lines WHERE id = ?', Number(r.lastInsertRowid));
  return { ...l, moods: J(l.moods, []) };
});
route('PATCH', '/api/lines/:id', async (req, res, p) => {
  const b = await readBody(req, 64 * 1024);
  const cur = one('SELECT * FROM lines WHERE id = ?', int(p.id)) || notFound();
  run('UPDATE lines SET text = ?, moods = ?, situation = ? WHERE id = ?', str(b.text ?? cur.text, 600).trim() || cur.text,
    b.moods ? JSON.stringify(arr(b.moods, 6, 40).map((m) => m.toLowerCase())) : cur.moods, str(b.situation ?? cur.situation, 160), cur.id);
  const l = one('SELECT * FROM lines WHERE id = ?', cur.id);
  return { ...l, moods: J(l.moods, []) };
});
route('DELETE', '/api/lines/:id', (req, res, p) => { run('DELETE FROM lines WHERE id = ?', int(p.id)); return { ok: true }; });

// portraits (ComfyUI)
route('GET', '/api/comfy/status', () => comfyStatus(COMFY_URL));
const portraitBusy = new Set();
route('POST', '/api/characters/:id/portraits', async (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  const b = await readBody(req, 16 * 1024);
  if (portraitBusy.has(ukey(c.id))) bad('Already painting portraits for this character.');
  const prompt = str(b.prompt, 2000).trim();
  if (!prompt) bad('Describe the portrait (tags work best).');
  portraitBusy.add(ukey(c.id));
  try {
    const out = await generatePortraits(COMFY_URL, { prompt, negative: str(b.negative, 2000) || undefined, ckpt: str(b.ckpt, 200) || undefined, seeds: Array.from({ length: Math.max(1, Math.min(4, Number(b.count) || 4)) }, () => crypto.randomInt(1, 2 ** 31)) });
    return out.map((o) => {
      const name = `tmp-char${c.id}-${o.seed}-${crypto.randomBytes(3).toString('hex')}.png`;
      fs.writeFileSync(path.join(MEDIA_DIR, 'tmp', name), o.png, { mode: 0o600 });
      return { file: name, seed: o.seed };
    });
  } finally { portraitBusy.delete(ukey(c.id)); }
});
route('POST', '/api/characters/:id/portraits/pick', async (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  const b = await readBody(req);
  const file = str(b.file, 120);
  if (!/^tmp-[\w.-]+\.png$/.test(file)) bad('bad file');
  const src = path.join(MEDIA_DIR, 'tmp', file);
  if (!fs.existsSync(src)) bad('That candidate expired. Paint again.');
  const name = saveMedia(fs.readFileSync(src), `char${c.id}`);
  if (b.galleryOnly) { addToGallery(c.id, name, 'portrait', str(b.caption, 500)); return { file: name }; }
  if (c.avatar) addToGallery(c.id, c.avatar, 'avatar');
  run('UPDATE characters SET avatar = ?, updated = ? WHERE id = ?', name, now(), c.id);
  addToGallery(c.id, name, 'portrait', str(b.caption, 500));
  return { avatar: name };
});

// --- galleries (per character, like SillyTavern's): uploads, ComfyUI portraits, past avatars
route('GET', '/api/characters/:id/gallery', (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  if (c.avatar && !one('SELECT 1 FROM gallery WHERE character_id = ?', c.id)) addToGallery(c.id, c.avatar, 'avatar'); // seed with the portrait
  return q('SELECT * FROM gallery WHERE character_id = ? ORDER BY sort, id', c.id).map(galleryOut);
});
route('POST', '/api/characters/:id/gallery', async (req, res, p) => {
  const c = one('SELECT * FROM characters WHERE id = ?', int(p.id)) || notFound();
  if (one('SELECT COUNT(*) AS n FROM gallery WHERE character_id = ?', c.id).n >= 500) bad('This gallery is full (500 images).');
  const buf = await readBody(req, 20 * 1024 * 1024, true);
  const caption = str(new URL(req.url, 'http://x').searchParams.get('caption'), 500);
  if (c.avatar && !one('SELECT 1 FROM gallery WHERE character_id = ?', c.id)) addToGallery(c.id, c.avatar, 'avatar'); // the portrait comes first
  const id = addToGallery(c.id, saveMedia(buf, `gal${c.id}`), 'upload', caption);
  return galleryOut(one('SELECT * FROM gallery WHERE id = ?', id));
});
route('PATCH', '/api/gallery/:id', async (req, res, p) => {
  const g = one('SELECT * FROM gallery WHERE id = ?', int(p.id)) || notFound();
  const b = await readBody(req);
  if ('caption' in b) run('UPDATE gallery SET caption = ? WHERE id = ?', str(b.caption, 500), g.id);
  if (Array.isArray(b.order)) b.order.map(int).forEach((gid, k) => run('UPDATE gallery SET sort = ? WHERE id = ? AND character_id = ?', k + 1, gid, g.character_id));
  return galleryOut(one('SELECT * FROM gallery WHERE id = ?', g.id));
});
route('DELETE', '/api/gallery/:id', (req, res, p) => {
  const g = one('SELECT * FROM gallery WHERE id = ?', int(p.id)) || notFound();
  run('DELETE FROM gallery WHERE id = ?', g.id);
  dropMedia(g.file); // kept if it is still the avatar
  return { ok: true };
});
route('POST', '/api/gallery/:id/avatar', (req, res, p) => {
  const g = one('SELECT * FROM gallery WHERE id = ?', int(p.id)) || notFound();
  const c = one('SELECT * FROM characters WHERE id = ?', g.character_id);
  if (c.avatar && c.avatar !== g.file) addToGallery(c.id, c.avatar, 'avatar');
  run('UPDATE characters SET avatar = ?, updated = ? WHERE id = ?', g.file, now(), c.id);
  return { avatar: g.file };
});
// show a gallery image in a chat (a picture card; the model only sees its caption)
route('POST', '/api/gallery/:id/send', async (req, res, p) => {
  const g = one('SELECT * FROM gallery WHERE id = ?', int(p.id)) || notFound();
  const b = await readBody(req);
  const chat = chatRow(int(b.chat_id)) || notFound();
  const c = one('SELECT name FROM characters WHERE id = ?', g.character_id);
  const text = `Picture of ${c.name}${g.caption ? `: ${g.caption}` : ''}`;
  const r = run('INSERT INTO messages(chat_id, role, character_id, name, content, meta, created, updated) VALUES(?,?,?,?,?,?,?,?)',
    chat.id, 'system', g.character_id, c.name, text, JSON.stringify({ image: g.file, gallery: g.id, caption: g.caption }), now(), now());
  run('UPDATE chats SET updated = ? WHERE id = ?', now(), chat.id);
  return messageOut(one('SELECT * FROM messages WHERE id = ?', Number(r.lastInsertRowid)));
});

// --- personas
route('GET', '/api/personas', () => q('SELECT * FROM personas ORDER BY is_default DESC, id').map(personaOut));
route('POST', '/api/personas', async (req) => {
  const b = await readBody(req);
  const first = !one('SELECT id FROM personas LIMIT 1');
  const r = run('INSERT INTO personas(name, description, is_default, created, updated) VALUES(?,?,?,?,?)', str(b.name, 80).trim() || 'You', str(b.description, 8000), first ? 1 : 0, now(), now());
  return personaOut(one('SELECT * FROM personas WHERE id = ?', Number(r.lastInsertRowid)));
});
route('PATCH', '/api/personas/:id', async (req, res, p) => {
  const b = await readBody(req, 256 * 1024);
  const cur = one('SELECT * FROM personas WHERE id = ?', int(p.id)) || notFound();
  if (b.is_default) run('UPDATE personas SET is_default = 0');
  run('UPDATE personas SET name = ?, description = ?, voice = ?, use_voice = ?, is_default = ?, updated = ? WHERE id = ?',
    str(b.name ?? cur.name, 80).trim() || cur.name, str(b.description ?? cur.description, 8000), 'voice' in b ? JSON.stringify(normalizeProfile(b.voice)) : cur.voice,
    'use_voice' in b ? (b.use_voice ? 1 : 0) : cur.use_voice, b.is_default ? 1 : cur.is_default, now(), cur.id);
  return personaOut(one('SELECT * FROM personas WHERE id = ?', cur.id));
});
route('PUT', '/api/personas/:id/avatar', async (req, res, p) => {
  const cur = one('SELECT * FROM personas WHERE id = ?', int(p.id)) || notFound();
  const name = saveMedia(await readBody(req, 12 * 1024 * 1024, true), `persona${cur.id}`);
  dropMedia(cur.avatar);
  run('UPDATE personas SET avatar = ? WHERE id = ?', name, cur.id);
  return { avatar: name };
});
route('DELETE', '/api/personas/:id', (req, res, p) => { const c = one('SELECT * FROM personas WHERE id = ?', int(p.id)); if (c) { run('DELETE FROM personas WHERE id = ?', c.id); dropMedia(c.avatar); } return { ok: true }; });
route('POST', '/api/personas/:id/voice/draft', async (req, res, p) => {
  const b = await readBody(req, 4 * 1024 * 1024);
  await draftPersonaVoice(int(p.id), { reference: str(b.reference, 200000) });
  return personaOut(one('SELECT * FROM personas WHERE id = ?', int(p.id)));
});

// --- lorebooks
route('GET', '/api/lorebooks', () => lorebookList());
route('GET', '/api/lorebooks/:id', (req, res, p) => {
  const b = one('SELECT * FROM lorebooks WHERE id = ?', int(p.id)) || notFound();
  return { ...b, entries: q('SELECT * FROM entries WHERE lorebook_id = ? ORDER BY ord, id', b.id).map((e) => ({ ...e, keys: J(e.keys, []), secondary: J(e.secondary, []) })) };
});
route('POST', '/api/lorebooks', async (req) => {
  const b = await readBody(req);
  const scope = ['global', 'character', 'chat'].includes(b.scope) ? b.scope : 'global';
  const r = run('INSERT INTO lorebooks(name, scope, owner_id, created, updated) VALUES(?,?,?,?,?)', str(b.name, 120).trim() || 'New lorebook', scope, scope === 'global' ? null : int(b.owner_id), now(), now());
  return { id: Number(r.lastInsertRowid) };
});
route('PATCH', '/api/lorebooks/:id', async (req, res, p) => {
  const b = await readBody(req);
  const cur = one('SELECT * FROM lorebooks WHERE id = ?', int(p.id)) || notFound();
  const scope = ['global', 'character', 'chat'].includes(b.scope) ? b.scope : cur.scope;
  if ('recursive' in b) run('UPDATE lorebooks SET recursive = ? WHERE id = ?', b.recursive ? 1 : 0, cur.id);
  run('UPDATE lorebooks SET name = ?, scope = ?, owner_id = ?, enabled = ?, scan_depth = ?, updated = ? WHERE id = ?', str(b.name ?? cur.name, 120).trim() || cur.name, scope,
    scope === 'global' ? null : (b.owner_id !== undefined ? int(b.owner_id) : cur.owner_id), 'enabled' in b ? (b.enabled ? 1 : 0) : cur.enabled,
    Math.max(1, Math.min(20, Number(b.scan_depth ?? cur.scan_depth) || 3)), now(), cur.id);
  return { ok: true };
});
route('DELETE', '/api/lorebooks/:id', (req, res, p) => { run('DELETE FROM lorebooks WHERE id = ?', int(p.id)); return { ok: true }; });
route('POST', '/api/lorebooks/import', async (req) => {
  const buf = await readBody(req, 20 * 1024 * 1024, true);
  const sp = new URL(req.url, 'http://x').searchParams;
  let json; try { json = JSON.parse(buf.toString('utf8')); } catch { bad('That is not a JSON lorebook.'); }
  let w; try { w = parseWorld(json); } catch (e) { bad(`Couldn't read that lorebook: ${e.message}`); }
  const scope = ['global', 'character', 'chat'].includes(sp.get('scope')) ? sp.get('scope') : 'global';
  const id = tx(() => {
    const r = run('INSERT INTO lorebooks(name, scope, owner_id, created, updated) VALUES(?,?,?,?,?)', str(w.name || (sp.get('name') || 'Imported').replace(/\.json$/i, ''), 120), scope, scope === 'global' ? null : int(sp.get('owner')), now(), now());
    const bid = Number(r.lastInsertRowid);
    insertEntries(bid, w.entries);
    return bid;
  });
  return { id, entries: w.entries.length };
});
route('GET', '/api/lorebooks/:id/export.json', (req, res, p) => {
  const b = one('SELECT * FROM lorebooks WHERE id = ?', int(p.id)) || notFound();
  const entries = q('SELECT * FROM entries WHERE lorebook_id = ?', b.id).map((e) => ({ ...e, keys: J(e.keys, []), secondary: J(e.secondary, []), order: e.ord, constant: !!e.constant, enabled: !!e.enabled }));
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${safeName(b.name).replace(/"/g, '')}.json"` });
  res.end(JSON.stringify(toWorld(b.name, entries), null, 2));
}, { raw: true });
route('POST', '/api/entries', async (req) => {
  const b = await readBody(req, 128 * 1024);
  const book = one('SELECT id FROM lorebooks WHERE id = ?', int(b.lorebook_id)) || notFound();
  insertEntries(book.id, [{ keys: b.keys || [], content: b.content || '', comment: b.comment || '', ...b }]);
  const e = one('SELECT * FROM entries WHERE lorebook_id = ? ORDER BY id DESC LIMIT 1', book.id);
  return { ...e, keys: J(e.keys, []), secondary: J(e.secondary, []) };
});
route('PATCH', '/api/entries/:id', async (req, res, p) => {
  const b = await readBody(req, 128 * 1024);
  const cur = one('SELECT * FROM entries WHERE id = ?', int(p.id)) || notFound();
  const v = (k, conv) => (k in b ? conv(b[k]) : cur[k]);
  const t = timing(b, cur);
  run(`UPDATE entries SET sticky = ?, cooldown = ?, delay = ?, no_recurse = ?, no_chain = ?, chain_only = ?, grp = ?, grp_weight = ?, grp_first = ? WHERE id = ?`,
    ...TIMING.map((k) => t[k]), cur.id);
  run(`UPDATE entries SET keys = ?, secondary = ?, logic = ?, content = ?, comment = ?, constant = ?, enabled = ?, position = ?, depth = ?, ord = ?, probability = ? WHERE id = ?`,
    'keys' in b ? JSON.stringify(arr(b.keys, 60, 100)) : cur.keys, 'secondary' in b ? JSON.stringify(arr(b.secondary, 60, 100)) : cur.secondary,
    v('logic', (x) => (['and_any', 'not_all', 'not_any', 'and_all'].includes(x) ? x : cur.logic)), v('content', (x) => str(x, 20000)), v('comment', (x) => str(x, 200)),
    v('constant', (x) => (x ? 1 : 0)), v('enabled', (x) => (x ? 1 : 0)), v('position', (x) => (['before_char', 'after_char', 'depth'].includes(x) ? x : cur.position)),
    v('depth', (x) => Math.max(0, Math.min(50, Number(x) || 0))), v('ord', (x) => Number(x) || 0), v('probability', (x) => Math.max(0, Math.min(100, Number(x) || 0))), cur.id);
  const e = one('SELECT * FROM entries WHERE id = ?', cur.id);
  return { ...e, keys: J(e.keys, []), secondary: J(e.secondary, []) };
});
route('DELETE', '/api/entries/:id', (req, res, p) => { run('DELETE FROM entries WHERE id = ?', int(p.id)); return { ok: true }; });

// --- chats
route('GET', '/api/chats', () => chatList());
function addGreeting(chatId, c, personaName = 'User') {
  const greetings = [c.first_mes, ...J(c.alt_greetings, [])].filter((g) => g && g.trim()).map((g) => macros(g, { char: c.name, user: personaName }));
  if (!greetings.length) return;
  const swipes = greetings.length > 1 ? greetings.map((content) => ({ content, greeting: true })) : [];
  run('INSERT INTO messages(chat_id, role, character_id, name, content, swipes, meta, created, updated) VALUES(?,?,?,?,?,?,?,?,?)',
    chatId, 'char', c.id, c.name, greetings[0], JSON.stringify(swipes), JSON.stringify({ greeting: true }), now(), now());
}
route('POST', '/api/chats', async (req) => {
  const b = await readBody(req);
  const story = b.kind === 'story';
  let ids = (Array.isArray(b.character_ids) ? b.character_ids : []).map(int);
  let world = b.world_id ? (one('SELECT * FROM worlds WHERE id = ?', int(b.world_id)) || notFound()) : null;
  if (story) {
    world = world || one('SELECT * FROM worlds WHERE id = ?', codex.defaultWorld().id);
    if (!Array.isArray(b.character_ids)) ids = q('SELECT id FROM characters WHERE world_id = ? ORDER BY fav DESC, id', world.id).map((r) => r.id);
  } else if (!ids.length) bad('Pick at least one character.');
  const chars = ids.map((id) => one('SELECT * FROM characters WHERE id = ?', id) || notFound());
  const persona = b.persona_id ? int(b.persona_id) : (one('SELECT id FROM personas WHERE is_default = 1') || one('SELECT id FROM personas LIMIT 1'))?.id || null;
  const worldId = world?.id || codex.worldForCharacters(ids);
  const title = str(b.title, 160).trim() || (story ? `${world.name}` : chars.map((c) => c.name).join(', '));
  const id = tx(() => {
    const r = run('INSERT INTO chats(title, persona_id, narration, world_id, kind, created, updated) VALUES(?,?,?,?,?,?,?)',
      title, persona, story ? 'prose' : (NARRATION[b.narration] ? b.narration : 'asterisk'), worldId, story ? 'story' : 'character', now(), now());
    const cid = Number(r.lastInsertRowid);
    chars.forEach((c, k) => run('INSERT INTO chat_members(chat_id, character_id, sort) VALUES(?,?,?)', cid, c.id, k));
    {
      // a new chat takes the tone it was given, else its world's
      const sc = {};
      if (story && str(b.premise, 3000).trim()) sc.note = str(b.premise, 3000).trim();
      const wt = worldId ? one('SELECT tone FROM worlds WHERE id = ?', worldId)?.tone : '';
      const tone = normalizeTone(b.tone) || normalizeTone(J(wt, null));
      if (tone) sc.tone = tone;
      if (Object.keys(sc).length) run('UPDATE chats SET scene = ? WHERE id = ?', JSON.stringify(sc), cid);
    }
    if (!story) addGreeting(cid, chars[0], (persona && one('SELECT name FROM personas WHERE id = ?', persona)?.name) || 'User');
    return cid;
  });
  return { id, kind: story ? 'story' : 'character' };
});
route('GET', '/api/chats/:id', (req, res, p) => chatFull(int(p.id)));
route('PATCH', '/api/chats/:id', async (req, res, p) => {
  const b = await readBody(req, 512 * 1024);
  const cur = chatRow(int(p.id)) || notFound();
  const scene = 'scene' in b ? { ...J(cur.scene, {}), ...(typeof b.scene === 'object' ? b.scene : {}) } : J(cur.scene, {});
  if ('scene' in b) {
    scene.mood = str(scene.mood, 300); scene.note = str(scene.note, 3000);
    const t = normalizeTone(scene.tone);
    if (JSON.stringify(t) !== JSON.stringify(normalizeTone(J(cur.scene, {}).tone))) { scene.toneDrift = ''; scene.toneSince = 0; scene.toneLast = null; } // a new tone starts clean
    scene.tone = t;
  }
  run('UPDATE chats SET title = ?, model = ?, narration = ?, scene = ?, memory = ?, summary = ?, persona_id = ?, updated = ? WHERE id = ?',
    str(b.title ?? cur.title, 160).trim() || cur.title, str(b.model ?? cur.model, 120).trim(), NARRATION[b.narration] ? b.narration : cur.narration,
    JSON.stringify(scene), str(b.memory ?? cur.memory, 20000), str(b.summary ?? cur.summary, 20000),
    'persona_id' in b ? (b.persona_id ? int(b.persona_id) : null) : cur.persona_id, now(), cur.id);
  if ('world_id' in b) {
    const w = one('SELECT id FROM worlds WHERE id = ?', int(b.world_id)) || notFound();
    // the chat's own entries move with it; world-wide entries stay with their world
    tx(() => { run('UPDATE chats SET world_id = ? WHERE id = ?', w.id, cur.id); run('UPDATE codex SET world_id = ? WHERE chat_id = ?', w.id, cur.id); });
  }
  return chatFull(cur.id);
});
route('DELETE', '/api/chats/:id', (req, res, p) => { tx(() => { run("DELETE FROM lorebooks WHERE scope = 'chat' AND owner_id = ?", int(p.id)); run('DELETE FROM chats WHERE id = ?', int(p.id)); }); return { ok: true }; });
route('POST', '/api/chats/:id/members', async (req, res, p) => {
  const b = await readBody(req);
  const chat = chatRow(int(p.id)) || notFound();
  const c = one('SELECT * FROM characters WHERE id = ?', int(b.character_id)) || notFound();
  const sort = (one('SELECT MAX(sort) AS m FROM chat_members WHERE chat_id = ?', chat.id)?.m ?? -1) + 1;
  run('INSERT OR IGNORE INTO chat_members(chat_id, character_id, sort) VALUES(?,?,?)', chat.id, c.id, sort);
  return chatFull(chat.id);
});
route('PATCH', '/api/chats/:id/members/:cid', async (req, res, p) => {
  const b = await readBody(req);
  run('UPDATE chat_members SET muted = ? WHERE chat_id = ? AND character_id = ?', b.muted ? 1 : 0, int(p.id), int(p.cid));
  return chatFull(int(p.id));
});
route('DELETE', '/api/chats/:id/members/:cid', (req, res, p) => {
  if (!isStory(chatRow(int(p.id))) && one('SELECT COUNT(*) AS n FROM chat_members WHERE chat_id = ?', int(p.id)).n <= 1) bad('A chat needs at least one character.');
  run('DELETE FROM chat_members WHERE chat_id = ? AND character_id = ?', int(p.id), int(p.cid));
  return chatFull(int(p.id));
});
route('POST', '/api/chats/:id/fork', async (req, res, p) => {
  const b = await readBody(req);
  const chat = chatRow(int(p.id)) || notFound();
  const upto = int(b.message_id);
  const id = tx(() => {
    const r = run('INSERT INTO chats(title, persona_id, model, narration, scene, memory, summary, summary_upto, parent_id, fork_from, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      `${chat.title} (fork)`, chat.persona_id, chat.model, chat.narration, chat.scene, chat.memory, chat.summary, 0, chat.id, upto, now(), now());
    const nid = Number(r.lastInsertRowid);
    run('UPDATE chats SET kind = ? WHERE id = ?', chat.kind || 'character', nid);
    for (const m of q('SELECT * FROM chat_members WHERE chat_id = ?', chat.id)) run('INSERT INTO chat_members(chat_id, character_id, sort, muted) VALUES(?,?,?,?)', nid, m.character_id, m.sort, m.muted);
    const idMap = new Map();
    for (const m of q('SELECT * FROM messages WHERE chat_id = ? AND id <= ? ORDER BY id', chat.id, upto)) {
      const meta = J(m.meta, {}); delete meta.codex;
      const mr = run('INSERT INTO messages(chat_id, role, character_id, persona_id, name, content, swipes, swipe, model, cost, meta, hidden, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        nid, m.role, m.character_id, m.persona_id, m.name, m.content, m.swipes, m.swipe, m.model, 0, JSON.stringify(meta), m.hidden, m.created, now());
      idMap.set(m.id, Number(mr.lastInsertRowid));
    }
    // the fork keeps the codex as it stood at the fork point (world-wide entries are shared anyway)
    run('UPDATE chats SET world_id = ? WHERE id = ?', codex.worldOfChat(chat), nid);
    for (const e of q('SELECT * FROM codex WHERE chat_id = ? AND (first_msg IS NULL OR first_msg <= ?)', chat.id, upto)) {
      const map = (x) => (x == null ? null : idMap.get(x) ?? [...idMap.values()].pop() ?? null);
      run('INSERT INTO codex(world_id, chat_id, kind, name, aliases, summary, details, first_msg, last_msg, mentions, source, suggest_global, pinned, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        e.world_id, nid, e.kind, e.name, e.aliases, e.summary, e.details, map(e.first_msg), map(Math.min(e.last_msg ?? upto, upto)), e.mentions, e.source, e.suggest_global, e.pinned, e.created, now());
    }
    // the summary only covered old messages; re-summarize lazily
    run('UPDATE chats SET summary = ?, summary_upto = 0 WHERE id = ?', '', nid);
    return nid;
  });
  return { id };
});
route('POST', '/api/chats/:id/messages', async (req, res, p) => {
  const b = await readBody(req, 256 * 1024);
  const chat = chatRow(int(p.id)) || notFound();
  const content = str(b.content, 60000).trim();
  if (!content) bad('empty message');
  let r;
  if (b.role === 'system') { // /sys: a narrator note everyone reads, no reply
    r = run('INSERT INTO messages(chat_id, role, name, content, meta, created, updated) VALUES(?,?,?,?,?,?,?)', chat.id, 'system', 'Narrator', content, JSON.stringify({ note: true }), now(), now());
  } else if (b.role === 'char') { // /as: a line written for a character, no generation
    const who = membersOf(chat.id).find((m) => m.id === Number(b.character_id)) || bad('That character is not in this chat.');
    r = run('INSERT INTO messages(chat_id, role, character_id, name, content, meta, created, updated) VALUES(?,?,?,?,?,?,?,?)', chat.id, 'char', who.id, who.name, content, JSON.stringify({ manual: true }), now(), now());
  } else {
    const persona = personaOf(chat);
    r = run('INSERT INTO messages(chat_id, role, persona_id, name, content, created, updated) VALUES(?,?,?,?,?,?,?)', chat.id, 'user', persona?.id ?? null, persona?.name || 'You', content, now(), now());
  }
  run('UPDATE chats SET updated = ? WHERE id = ?', now(), chat.id);
  return messageOut(one('SELECT * FROM messages WHERE id = ?', Number(r.lastInsertRowid)));
});
// /roll: real dice, posted as a roll card the characters read ("Dogu rolls 2d6+1 for lockpicking: 4 + 3 + 1 = 8.")
route('POST', '/api/chats/:id/roll', async (req, res, p) => {
  const b = await readBody(req);
  const chat = chatRow(int(p.id)) || notFound();
  const { expr, label } = b.expr !== undefined ? { expr: str(b.expr, 200), label: str(b.label, 120).trim() } : splitRoll(str(b.args, 300));
  let r; try { r = rollDice(expr); } catch (e) { bad(e.message); }
  const who = str(b.who, 120).trim() || personaOf(chat)?.name || 'You';
  const ins = run('INSERT INTO messages(chat_id, role, name, content, meta, created, updated) VALUES(?,?,?,?,?,?,?)', chat.id, 'system', 'Dice', rollText(who, r, label),
    JSON.stringify({ roll: { expr: r.expr, total: r.total, detail: r.detail, label, who } }), now(), now());
  run('UPDATE chats SET updated = ? WHERE id = ?', now(), chat.id);
  return messageOut(one('SELECT * FROM messages WHERE id = ?', Number(ins.lastInsertRowid)));
});
route('PATCH', '/api/messages/:id', async (req, res, p) => {
  const b = await readBody(req, 256 * 1024);
  const m = one('SELECT * FROM messages WHERE id = ?', int(p.id)) || notFound();
  const content = str(b.content, 60000);
  const edited = m.role === 'char' ? editedLines(m.content, content) : [];
  const meta = { ...J(m.meta, {}), edited: true, editedLines: edited };
  const swipes = J(m.swipes, []);
  if (swipes.length && swipes[m.swipe]) swipes[m.swipe] = { ...swipes[m.swipe], content };
  run('UPDATE messages SET content = ?, swipes = ?, meta = ?, updated = ? WHERE id = ?', content, JSON.stringify(swipes), JSON.stringify(meta), now(), m.id);
  return messageOut(one('SELECT * FROM messages WHERE id = ?', m.id));
});
route('DELETE', '/api/messages/:id', (req, res, p) => {
  const m = one('SELECT * FROM messages WHERE id = ?', int(p.id)) || notFound();
  const after = new URL(req.url, 'http://x').searchParams.get('after') === '1';
  for (const x of after ? q('SELECT id FROM messages WHERE chat_id = ? AND id >= ?', m.chat_id, m.id) : [m]) codex.undoForMessage(x.id);
  if (after) run('DELETE FROM messages WHERE chat_id = ? AND id >= ?', m.chat_id, m.id); else run('DELETE FROM messages WHERE id = ?', m.id);
  if (one('SELECT summary_upto FROM chats WHERE id = ?', m.chat_id)?.summary_upto >= m.id) run('UPDATE chats SET summary_upto = ? WHERE id = ?', Math.max(0, m.id - 1), m.chat_id);
  return { ok: true };
});
// rewind: drop every message after this one (used by "regenerate from here")
route('POST', '/api/messages/:id/rewind', (req, res, p) => {
  const m = one('SELECT * FROM messages WHERE id = ?', int(p.id)) || notFound();
  for (const x of q('SELECT id FROM messages WHERE chat_id = ? AND id > ?', m.chat_id, m.id)) codex.undoForMessage(x.id);
  const r = run('DELETE FROM messages WHERE chat_id = ? AND id > ?', m.chat_id, m.id);
  if (one('SELECT summary_upto FROM chats WHERE id = ?', m.chat_id)?.summary_upto > m.id) run('UPDATE chats SET summary_upto = ? WHERE id = ?', m.id, m.chat_id);
  return { ok: true, removed: Number(r.changes) };
});
route('POST', '/api/messages/:id/swipe', async (req, res, p) => {
  const b = await readBody(req);
  const m = one('SELECT * FROM messages WHERE id = ?', int(p.id)) || notFound();
  const swipes = J(m.swipes, []);
  if (!swipes.length) bad('no swipes');
  const idx = Math.max(0, Math.min(swipes.length - 1, int(b.index)));
  const sw = swipes[idx];
  run('UPDATE messages SET swipe = ?, content = ?, model = ?, character_id = ?, name = ?, meta = ?, updated = ? WHERE id = ?', idx, sw.content, sw.model || m.model,
    sw.character_id ?? m.character_id, sw.name || m.name, JSON.stringify({ ...J(m.meta, {}), ...(sw.meta || {}), greeting: J(m.meta, {}).greeting }), now(), m.id);
  return messageOut(one('SELECT * FROM messages WHERE id = ?', m.id));
});
route('POST', '/api/messages/:id/hide', async (req, res, p) => {
  const b = await readBody(req);
  run('UPDATE messages SET hidden = ? WHERE id = ?', b.hidden ? 1 : 0, int(p.id));
  return messageOut(one('SELECT * FROM messages WHERE id = ?', int(p.id)));
});
route('POST', '/api/messages/:id/replace', async (req, res, p) => {
  const b = await readBody(req, 128 * 1024);
  const m = one('SELECT * FROM messages WHERE id = ?', int(p.id)) || notFound();
  const from = str(b.from, 4000); const to = str(b.to, 4000);
  if (!from || !m.content.includes(from)) bad('That line is no longer in the message.');
  const content = m.content.replace(from, to);
  const swipes = J(m.swipes, []);
  if (swipes.length && swipes[m.swipe]) swipes[m.swipe] = { ...swipes[m.swipe], content };
  const meta = J(m.meta, {}); meta.revoiced = [...(meta.revoiced || []), { from, to }].slice(-10);
  run('UPDATE messages SET content = ?, swipes = ?, meta = ?, updated = ? WHERE id = ?', content, JSON.stringify(swipes), JSON.stringify(meta), now(), m.id);
  return messageOut(one('SELECT * FROM messages WHERE id = ?', m.id));
});
route('POST', '/api/revoice', async (req) => {
  const b = await readBody(req, 128 * 1024);
  const m = one('SELECT * FROM messages WHERE id = ?', int(b.messageId)) || notFound();
  if (m.role !== 'char') bad('Re-voice works on character lines.');
  const target = str(b.target, 4000).trim();
  if (!target || !m.content.includes(target)) bad('Select text inside the message first.');
  const chat = chatRow(m.chat_id);
  const speaker = one('SELECT * FROM characters WHERE id = ?', m.character_id) || notFound();
  const voice = normalizeProfile(J(speaker.voice, {}));
  const { line, cost } = await revoiceLine({ chat, speaker, persona: personaOf(chat), reply: m.content, target, avoid: voice.never, instruction: str(b.instruction, 500) });
  if (!line) throw new HttpError(502, 'The model returned nothing usable. Try again.');
  const { applyDialect } = await import('./voice/dialect.js');
  const out = voice.dialect?.rules?.length ? applyDialect(line, voice.dialect, { seed: `${m.id}:${target}` }).text : line;
  return { line: out, cost, spend: monthTotal() };
});

// "Help me write"
route('POST', '/api/assist', async (req) => {
  const b = await readBody(req, 64 * 1024);
  const current = typeof b.current === 'object' && b.current ? Object.fromEntries(Object.entries(b.current).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => str(x, 200)) : str(v, 8000)])) : {};
  const r = await assist({ kind: str(b.kind, 40), prompt: str(b.prompt, 2000), current, keep: b.keep !== false, context: typeof b.context === 'object' && b.context ? b.context : {} });
  return { ...r, spend: monthTotal() };
});

// ---------------------------------------------------------------- story codex & worlds
const KIND_OK = (k) => codex.KINDS.includes(k);
function worldList() {
  codex.defaultWorld();
  return q(`SELECT w.*, (SELECT COUNT(*) FROM chats c WHERE c.world_id = w.id) AS chats,
    (SELECT COUNT(*) FROM characters c WHERE c.world_id = w.id) AS characters,
    (SELECT COUNT(*) FROM codex x WHERE x.world_id = w.id AND x.chat_id IS NULL) AS entries FROM worlds w ORDER BY w.name COLLATE NOCASE`).map((w) => ({ ...w, tone: normalizeTone(J(w.tone, null)) }));
}
route('GET', '/api/worlds', () => worldList());
route('POST', '/api/worlds', async (req) => {
  const b = await readBody(req);
  const name = str(b.name, 120).trim() || bad('Name the world.');
  const r = run('INSERT INTO worlds(name, theme, description, tone, created, updated) VALUES(?,?,?,?,?,?)', name, str(b.theme, 160).trim(), str(b.description, 6000), normalizeTone(b.tone) ? JSON.stringify(normalizeTone(b.tone)) : '', now(), now());
  return worldList().find((x) => x.id === Number(r.lastInsertRowid));
});
route('PATCH', '/api/worlds/:id', async (req, res, p) => {
  const b = await readBody(req);
  const w = one('SELECT * FROM worlds WHERE id = ?', int(p.id)) || notFound();
  run('UPDATE worlds SET name = ?, theme = ?, description = ?, updated = ? WHERE id = ?', str(b.name ?? w.name, 120).trim() || w.name, str(b.theme ?? w.theme, 160).trim(), str(b.description ?? w.description, 6000), now(), w.id);
  if ('tone' in b) run('UPDATE worlds SET tone = ? WHERE id = ?', JSON.stringify(normalizeTone(b.tone)) === 'null' ? '' : JSON.stringify(normalizeTone(b.tone)), w.id);
  return worldList().find((x) => x.id === w.id);
});
route('DELETE', '/api/worlds/:id', (req, res, p) => {
  const w = one('SELECT * FROM worlds WHERE id = ?', int(p.id)) || notFound();
  if (one('SELECT COUNT(*) AS n FROM chats WHERE world_id = ?', w.id).n) bad('Move or delete the chats in this world first.');
  if (one('SELECT COUNT(*) AS n FROM worlds').n <= 1) bad('Keep at least one world.');
  tx(() => { run('UPDATE characters SET world_id = NULL WHERE world_id = ?', w.id); run('DELETE FROM codex WHERE world_id = ?', w.id); run('DELETE FROM worlds WHERE id = ?', w.id); });
  return { ok: true };
});
route('GET', '/api/worlds/:id', (req, res, p) => {
  const w = one('SELECT * FROM worlds WHERE id = ?', int(p.id)) || notFound();
  return { world: w,
    characters: q('SELECT * FROM characters WHERE world_id = ? ORDER BY fav DESC, name COLLATE NOCASE', w.id).map((c) => charOut(c)),
    chats: chatList().filter((c) => c.world_id === w.id),
    entries: q('SELECT * FROM codex WHERE world_id = ? AND chat_id IS NULL ORDER BY kind, name COLLATE NOCASE', w.id).map(codex.entryOut) };
});
route('GET', '/api/worlds/:id/codex', (req, res, p) => {
  const w = one('SELECT * FROM worlds WHERE id = ?', int(p.id)) || notFound();
  return { world: w, entries: q('SELECT * FROM codex WHERE world_id = ? AND chat_id IS NULL ORDER BY kind, name COLLATE NOCASE', w.id).map(codex.entryOut) };
});
route('GET', '/api/chats/:id/codex', (req, res, p) => { chatRow(int(p.id)) || notFound(); return codex.codexForChat(int(p.id)); });
// waits for the codex pass of the latest reply (the client calls this right after a reply finishes)
route('GET', '/api/chats/:id/codex/wait', async (req, res, p) => {
  const job = codexJobs.get(ukey(int(p.id)));
  const r = job ? await job : null;
  const nj = newcomerJobs.get(ukey(int(p.id)));
  const created = nj ? await nj : [];
  return { result: r, created, ...codex.codexForChat(int(p.id)) };
});
route('POST', '/api/chats/:id/codex/scan', async (req, res, p) => {
  const b = await readBody(req);
  const chat = chatRow(int(p.id)) || notFound();
  const all = q('SELECT id FROM messages WHERE chat_id = ? AND hidden = 0 ORDER BY id', chat.id);
  if (!all.length) return { added: 0, updated: 0, ...codex.codexForChat(chat.id) };
  // whole chat: walk it in windows of 8 so long chats fit the helper's context
  const windows = b.all ? all.filter((_, k) => (k + 1) % 8 === 0 || k === all.length - 1).map((m) => m.id) : [all[all.length - 1].id];
  let added = 0; let updated = 0; let cost = 0;
  for (const mid of windows.slice(-40)) {
    const r = await codex.extractCodex(chat.id, { messageId: mid, lookback: 8, model: helperModelFor(chat) });
    added += r.added.length; updated += r.updated.length; cost += r.cost || 0;
  }
  return { added, updated, cost, spend: monthTotal(), ...codex.codexForChat(chat.id) };
});
route('POST', '/api/codex', async (req) => {
  const b = await readBody(req, 64 * 1024);
  const chat = chatRow(int(b.chat_id)) || notFound();
  const kind = KIND_OK(b.kind) ? b.kind : bad('Pick a kind.');
  const name = str(b.name, 80).trim() || bad('Name it.');
  const world = b.scope === 'world' && kind !== 'event';
  const last = one('SELECT MAX(id) AS m FROM messages WHERE chat_id = ?', chat.id)?.m || null;
  const r = run('INSERT INTO codex(world_id, chat_id, kind, name, aliases, summary, details, first_msg, last_msg, source, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    codex.worldOfChat(chat), world ? null : chat.id, kind, name, JSON.stringify((Array.isArray(b.aliases) ? b.aliases : []).map((a) => str(a, 60).trim()).filter(Boolean).slice(0, 12)),
    str(b.summary, 1000), str(b.details, 6000), last, last, 'manual', now(), now());
  return codex.entryOut(one('SELECT * FROM codex WHERE id = ?', Number(r.lastInsertRowid)));
});
route('PATCH', '/api/codex/:id', async (req, res, p) => {
  const b = await readBody(req, 64 * 1024);
  const e = one('SELECT * FROM codex WHERE id = ?', int(p.id)) || notFound();
  const kind = KIND_OK(b.kind) ? b.kind : e.kind;
  if (kind === 'event' && e.chat_id == null) bad('Events stay in a chat.');
  run('UPDATE codex SET kind = ?, name = ?, aliases = ?, summary = ?, details = ?, pinned = ?, suggest_global = ?, updated = ? WHERE id = ?',
    kind, str(b.name ?? e.name, 80).trim() || e.name,
    'aliases' in b ? JSON.stringify((Array.isArray(b.aliases) ? b.aliases : []).map((a) => str(a, 60).trim()).filter(Boolean).slice(0, 12)) : e.aliases,
    str(b.summary ?? e.summary, 1000), str(b.details ?? e.details, 6000), 'pinned' in b ? (b.pinned ? 1 : 0) : e.pinned,
    'suggest_global' in b ? (b.suggest_global ? 1 : 0) : e.suggest_global, now(), e.id);
  return codex.entryOut(one('SELECT * FROM codex WHERE id = ?', e.id));
});
route('DELETE', '/api/codex/:id', (req, res, p) => { run('DELETE FROM codex WHERE id = ?', int(p.id)); run('DELETE FROM codex_log WHERE entry_id = ?', int(p.id)); return { ok: true }; });
route('POST', '/api/codex/:id/promote', (req, res, p) => {
  one('SELECT id FROM codex WHERE id = ?', int(p.id)) || notFound();
  try { const r = codex.promote(int(p.id)); return { ...r, entry: codex.entryOut(one('SELECT * FROM codex WHERE id = ?', int(p.id))) }; }
  catch (e) { bad(e.message); }
});
route('POST', '/api/codex/:id/demote', async (req, res, p) => {
  const b = await readBody(req);
  const e = one('SELECT * FROM codex WHERE id = ?', int(p.id)) || notFound();
  const chat = chatRow(int(b.chat_id)) || notFound();
  run('UPDATE codex SET chat_id = ?, world_id = ?, updated = ? WHERE id = ?', chat.id, codex.worldOfChat(chat), now(), e.id);
  return codex.entryOut(one('SELECT * FROM codex WHERE id = ?', e.id));
});
route('POST', '/api/messages/:id/codex-undo', (req, res, p) => codex.undoForMessage(int(p.id)));
route('GET', '/api/chats/:id/story.md', (req, res, p) => {
  const chat = chatRow(int(p.id)) || notFound();
  const { entries, world } = codex.codexForChat(chat.id);
  const evs = entries.filter((e) => e.kind === 'event' && e.chat_id === chat.id).sort((a, b) => (a.first_msg || 0) - (b.first_msg || 0));
  const groups = ['person', 'place', 'object', 'concept', 'faction'];
  const title = { person: 'People', place: 'Places', object: 'Objects', concept: 'Concepts', faction: 'Factions' };
  let md = `# ${chat.title}\n\n_World: ${world?.name || ''}_\n\n## Timeline\n\n${evs.map((e, k) => `${k + 1}. **${e.name}.** ${e.summary}`).join('\n') || '_No events yet._'}\n`;
  for (const g of groups) {
    const list = entries.filter((e) => e.kind === g);
    if (list.length) md += `\n## ${title[g]}\n\n${list.map((e) => `### ${e.name}${e.scope === 'world' ? ' ·  world' : ''}\n\n${e.summary}${e.details ? `\n\n${e.details}` : ''}`).join('\n\n')}\n`;
  }
  res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="${chat.title.replace(/[^\w .-]+/g, '_').slice(0, 60)}-story.md"` });
  res.end(md);
}, { raw: true });

// generation (SSE)
const busy = new Set();
const codexJobs = new Map(); // chatId -> promise of the codex pass for the latest reply
route('POST', '/api/generate', async (req, res) => {
  const b = await readBody(req, 64 * 1024);
  const chatId = int(b.chatId);
  chatRow(chatId) || notFound();
  const bk = ukey(chatId);
  if (busy.has(bk)) return send(res, 409, { error: 'Still writing the last reply.' });
  busy.add(bk);
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
  const ev = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  try {
    if ((b.mode === 'swipe' || b.mode === 'describe') && b.messageId) codex.undoForMessage(int(b.messageId)); // the old version's codex finds go with it
    const gen = b.mode === 'describe' ? describeScene : isStory(chatRow(chatId)) && b.mode !== 'impersonate' ? generateStory : generate;
    const msgId = await gen({ chatId, focus: str(b.focus, 300), mode: b.mode, speakerId: b.speakerId, messageId: b.messageId, instruction: str(b.instruction, 600), model: str(b.model, 160) }, ev, ctrl.signal);
    if (msgId && b.mode !== 'impersonate' && b.mode !== 'describe' && b.mode !== 'continue') {
      // tone: strict waits for the check (and may ask the client for one retry); firm checks in the background
      const tone = normalizeTone(J(chatRow(chatId).scene, {}).tone);
      if (tone) {
        const tj = afterReplyTone({ chatId, messageId: msgId, model: helperModelFor(chatRow(chatId)) }).catch((e) => { console.error('tone', e.message); return null; });
        if (tone.strength === 'strict') {
          const r = await tj;
          if (r) ev('tone', { messageId: msgId, score: r.score, drift: r.drift, retry: r.score <= 2 && !b.toneRetry, label: toneLabel(tone) });
        }
      }
    }
    if (msgId && b.mode !== 'impersonate') {
      const job = codexAfterReply(chatId, msgId).catch((e) => { console.error('codex', e.message); return { error: e.message }; });
      codexJobs.set(bk, job);
      job.finally(() => { if (codexJobs.get(bk) === job) codexJobs.delete(bk); });
    }
  } catch (e) {
    if (!ctrl.signal.aborted) { console.error('generate', e.message); ev('error', { error: e.message }); }
  } finally { clearInterval(ping); busy.delete(bk); res.end(); }
}, { raw: true });

route('GET', '/api/chats/:id/inspect', (req, res, p) => inspection(int(p.id)) || { empty: true });
route('POST', '/api/chats/:id/preview', async (req, res, p) => {
  const b = await readBody(req);
  const chat = chatRow(int(p.id)) || notFound();
  const members = membersOf(chat.id);
  const speaker = members.find((m) => m.id === Number(b.speakerId)) || members[0];
  const g = genSettings();
  const model = modelFor(chat, speaker);
  const info = await modelInfo(model);
  const asm = assemble({ chat, speaker, history: visibleHistory(chat.id), persona: personaOf(chat), members, settings: g, modelContext: info.context, maxTokens: g.maxTokens });
  return { at: now(), preview: true, model, speaker: speaker.name, body: { model, messages: asm.messages }, blocks: asm.blocks, budget: asm.budget, cap: capabilities(info) };
});
route('POST', '/api/chats/:id/summarize', async (req, res, p) => {
  const chat = chatRow(int(p.id)) || notFound();
  const s = await maybeSummarize(chat.id, Number.MAX_SAFE_INTEGER, { force: true });
  return { summary: s ?? chatRow(chat.id).summary };
});
// lore status for /lore: what the next reply would get and why, what stayed out, running timers.
// ?text= adds a line as if it were the next message (/lore test …).
route('GET', '/api/chats/:id/lore', async (req, res, p) => {
  const chat = chatRow(int(p.id)) || notFound();
  const sp = new URL(req.url, 'http://x').searchParams;
  const history = visibleHistory(chat.id, Number.MAX_SAFE_INTEGER);
  const texts = history.slice(-10).map((m) => m.content);
  const extra = str(sp.get('text'), 2000).trim();
  if (extra) texts.push(extra);
  const g = genSettings();
  const info = await modelInfo(chat.model || g.defaultModel).catch(() => null);
  const ctxTokens = info?.context || 32000;
  return loreStatus({ chatId: chat.id, characterIds: membersOf(chat.id).map((m) => m.id), texts, turn: history.length + (extra ? 1 : 0),
    seed: `${chat.id}:${history.length}`, budgetTokens: Math.floor(ctxTokens * (isStory(chat) ? 0.2 : 0.25)), estimate });
});
route('GET', '/api/chats/:id/meter', (req, res, p) => (isStory(chatRow(int(p.id))) ? storyMeters(int(p.id)) : membersOf(int(p.id)).map((m) => speakerMeter(int(p.id), m)).filter(Boolean)));

// backups
route('GET', '/api/backups', () => ({ dir: BACKUP_DIR, last: acc.getMeta('nightly_last', null) }));
route('POST', '/api/backups/run', () => ({ ok: true, dest: runBackup(acc.listUsers()) }), { admin: true });

// ---------------------------------------------------------------- static files
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
const SEC = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' };

function serveStatic(req, res, pathname) {
  const rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  let file = path.join(WEB_DIST, rel);
  if (!file.startsWith(WEB_DIST)) { res.writeHead(403); return res.end(); }
  if (!rel || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (path.extname(rel) && rel.startsWith('assets/')) { res.writeHead(404, SEC); return res.end('not found'); }
    file = path.join(WEB_DIST, 'index.html');
  }
  if (!fs.existsSync(file)) { res.writeHead(503, { 'Content-Type': 'text/plain' }); return res.end('Frontend not built yet (npm run build).'); }
  const ext = path.extname(file);
  const immutable = file.includes(`${path.sep}assets${path.sep}`);
  const headers = { ...SEC, 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : ext === '.html' ? 'no-cache' : 'public, max-age=86400' };
  const accept = req.headers['accept-encoding'] || '';
  if (/\.(js|css|html|svg|json)$/.test(file)) {
    for (const [enc, e2] of [['br', '.br'], ['gzip', '.gz']]) {
      if (new RegExp(`\\b${enc}\\b`).test(accept) && fs.existsSync(file + e2)) {
        headers['Content-Encoding'] = enc; headers.Vary = 'Accept-Encoding';
        res.writeHead(200, headers); return res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(file + e2));
      }
    }
  }
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(file));
}

// ---------------------------------------------------------------- server
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const pathname = url.pathname;
  try {
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
      return serveStatic(req, res, pathname);
    }
    if (pathname === '/api/health') {
      // the deploy script waits for busy: 0 before restarting; only local requests (not through Caddy) see it
      const local = !req.headers['x-forwarded-for'] && /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket.remoteAddress || '');
      return send(res, 200, local ? { ok: true, busy: busy.size, drafting: draftRunning } : { ok: true });
    }
    const r = routes.find((x) => x.method === req.method && x.re.test(pathname));
    if (!r) notFound();
    if (req.method !== 'GET' && req.headers['x-nexus'] !== '1') throw new HttpError(403, 'forbidden');
    const user = r.public ? null : auth.userOf(req);
    if (!r.public && !user) throw new HttpError(401, 'login required');
    if (r.admin && !user.is_admin) throw new HttpError(403, 'admins only');
    const m = pathname.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    // everything a request does (and the background work it starts) runs on this user's own database
    const out = user ? await asUser(user.id, () => r.handler(req, res, params), user) : await r.handler(req, res, params);
    if (!res.headersSent && out !== undefined) send(res, 200, out);
  } catch (e) {
    if (res.headersSent) { res.end(); return; }
    const code = e.code && Number.isInteger(e.code) ? e.code : 500;
    if (code === 500) console.error(req.method, pathname, e);
    send(res, code, { error: code === 500 ? (e.message?.startsWith('OpenRouter') || e.message?.startsWith('The ') || e.message?.startsWith('No ') ? e.message : 'Something went wrong on the server.') : e.message });
  }
});
server.requestTimeout = 0;
server.headersTimeout = 30000;

// ---------------------------------------------------------------- nightly (03:40 local) + temp cleanup
const forEachUser = (fn) => { for (const u of acc.listUsers()) { try { asUser(u.id, () => fn(u), u); } catch (e) { console.error('user', u.username, e.message); } } };
function nightly() {
  const day = localDay();
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: process.env.TZ || 'America/Belize', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  const tmp = path.join(MEDIA_DIR, 'tmp');
  for (const f of fs.existsSync(tmp) ? fs.readdirSync(tmp) : []) { const s = fs.statSync(path.join(tmp, f)); if (Date.now() - s.mtimeMs > 6 * 3600e3) fs.rmSync(path.join(tmp, f), { force: true }); }
  if (hm < '03:40' || acc.getMeta('nightly_last', {})?.day === day) return;
  const result = { day, at: new Date().toISOString() };
  try { result.backup = runBackup(acc.listUsers()); } catch (e) { result.backupError = e.message; console.error('backup', e); }
  acc.setMeta('nightly_last', result);
  console.log('nightly', JSON.stringify(result));
}
if (!process.env.NEXUS_NO_NIGHTLY) setInterval(() => { try { nightly(); } catch (e) { console.error(e); } }, 10 * 60e3).unref();

// a new user's database gets a default persona named after them, so chats have a "you"
function ensureUserData(u) {
  if (!u || one('SELECT id FROM personas LIMIT 1')) return;
  const name = u.username.charAt(0).toUpperCase() + u.username.slice(1);
  run("INSERT INTO personas(name, description, is_default, created, updated) VALUES(?, '', 1, ?, ?)", name, now(), now());
}

if (process.env.NEXUS_MIGRATE_USER) {
  const u = acc.migrateLegacy(process.env.NEXUS_MIGRATE_USER);
  if (u) console.log(`moved the single-user data into the account "${u.username}" (admin)`);
}
if (readSecrets().openrouter_key) setTimeout(() => forEachUser(() => draftMissingVoices()), 3000);

server.listen(PORT, HOST, () => {
  console.log(`nexus listening on http://${HOST}:${PORT}${acc.userCount() ? '' : ' (no users yet: run scripts/add-user.js)'}`);
});

function ownsGalleryFile(file) { return !!one('SELECT 1 FROM gallery WHERE file = ?', file); }
