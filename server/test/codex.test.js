// Codex storage, prompt context, promotion and undo (no model calls). Runs on a throwaway database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'nexus-codex-'));
process.env.NEXUS_DATA = dir;
process.env.NEXUS_CONFIG = dir;
process.env.NEXUS_DB = path.join(dir, 'test.sqlite');

const { run, one, now } = await import('../db.js');
const codex = await import('../codex.js');

function chat(title = 'c') {
  const r = run('INSERT INTO chats(title, created, updated) VALUES(?,?,?)', title, now(), now());
  return Number(r.lastInsertRowid);
}
function msg(chatId, content) {
  return Number(run("INSERT INTO messages(chat_id, role, name, content, created, updated) VALUES(?, 'char', 'Amara', ?, ?, ?)", chatId, content, now(), now()).lastInsertRowid);
}
function entry(chatId, kind, name, extra = {}) {
  const w = codex.worldOfChat(one('SELECT * FROM chats WHERE id = ?', chatId));
  const r = run('INSERT INTO codex(world_id, chat_id, kind, name, aliases, summary, mentions, first_msg, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?)',
    w, chatId, kind, name, JSON.stringify(extra.aliases || []), extra.summary || `${name} summary`, extra.mentions || 1, extra.first_msg || null, now(), now());
  return Number(r.lastInsertRowid);
}

test('chats get the default world', () => {
  const a = chat('a');
  const w = codex.worldOfChat(one('SELECT * FROM chats WHERE id = ?', a));
  assert.ok(w);
  assert.equal(one('SELECT world_id FROM chats WHERE id = ?', a).world_id, w);
});

test('codexContext sends only entries mentioned recently (by name or alias), plus pinned, plus events', () => {
  const a = chat('ctx');
  entry(a, 'object', 'Iron Key', { aliases: ['the key'] });
  entry(a, 'place', 'Old Mill');
  const pinned = entry(a, 'concept', 'The Pact');
  run('UPDATE codex SET pinned = 1 WHERE id = ?', pinned);
  entry(a, 'event', 'Amara stole the key', { summary: 'She took it from the smith.' });
  const cx = codex.codexContext(a, ['*She turns the key over in her hand.*']);
  assert.match(cx.text, /Iron Key/);
  assert.match(cx.text, /The Pact/);
  assert.doesNotMatch(cx.text, /Old Mill/);
  assert.match(cx.text, /Amara stole the key/);
});

test('world-wide entries are visible in other chats of the same world, events never leave their chat', () => {
  const a = chat('a2'); const b = chat('b2');
  const id = entry(a, 'person', 'Old Tam', { summary: 'A ferryman.' });
  const ev = entry(a, 'event', 'Tam ferried them');
  assert.equal(codex.entriesFor(b).some((e) => e.id === id), false);
  codex.promote(id);
  assert.equal(codex.entriesFor(b).some((e) => e.id === id), true);
  assert.equal(codex.entriesFor(b).some((e) => e.id === ev), false);
  assert.throws(() => codex.promote(ev), /Events stay/);
});

test('promote merges same-named entries from other chats', () => {
  const a = chat('a3'); const b = chat('b3');
  const x = entry(a, 'object', 'Moonblade');
  const y = entry(b, 'object', 'moonblade', { aliases: ['the pale sword'] });
  run("UPDATE codex SET details = '- It hums at night' WHERE id = ?", y);
  const r = codex.promote(x);
  assert.equal(r.merged, 1);
  assert.equal(one('SELECT id FROM codex WHERE id = ?', y), undefined);
  const e = codex.entryOut(one('SELECT * FROM codex WHERE id = ?', x));
  assert.equal(e.scope, 'world');
  assert.ok(e.aliases.includes('the pale sword'));
  assert.match(e.details, /hums/);
});

test('suggestions: 3+ mentions or the same name in another chat', () => {
  const a = chat('a4'); const b = chat('b4');
  const busy = entry(a, 'place', 'Harbor', { mentions: 3 });
  const twin = entry(a, 'faction', 'Grey Guild');
  entry(b, 'faction', 'Grey Guild');
  const quiet = entry(a, 'object', 'Spoon');
  codex.refreshSuggestions(a, codex.worldOfChat(one('SELECT * FROM chats WHERE id = ?', a)));
  assert.equal(one('SELECT suggest_global FROM codex WHERE id = ?', busy).suggest_global, 1);
  assert.equal(one('SELECT suggest_global FROM codex WHERE id = ?', twin).suggest_global, 1);
  assert.equal(one('SELECT suggest_global FROM codex WHERE id = ?', quiet).suggest_global, 0);
});

test('undoForMessage removes additions and restores updated details', () => {
  const a = chat('a5');
  const m = msg(a, 'hello');
  const kept = entry(a, 'person', 'Bram');
  run("UPDATE codex SET details = '- old fact' WHERE id = ?", kept);
  const added = entry(a, 'object', 'Lantern');
  run("INSERT INTO codex_log(chat_id, message_id, entry_id, action, created) VALUES(?,?,?,'add',?)", a, m, added, now());
  run("INSERT INTO codex_log(chat_id, message_id, entry_id, action, before, created) VALUES(?,?,?,'update',?,?)", a, m, kept, JSON.stringify({ details: '- old fact' }), now());
  run("UPDATE codex SET details = '- old fact\n- new fact' WHERE id = ?", kept);
  run('UPDATE messages SET meta = ? WHERE id = ?', JSON.stringify({ codex: { added: [added], updated: [kept] } }), m);
  const r = codex.undoForMessage(m);
  assert.equal(r.undone, 2);
  assert.equal(one('SELECT id FROM codex WHERE id = ?', added), undefined);
  assert.equal(one('SELECT details FROM codex WHERE id = ?', kept).details, '- old fact');
  assert.equal(JSON.parse(one('SELECT meta FROM messages WHERE id = ?', m).meta).codex, undefined);
});

test('new chats take the world most of their characters share; worldBrief carries theme and description', () => {
  const w = Number(run("INSERT INTO worlds(name, theme, description, created, updated) VALUES('Neon Rain', 'Cyberpunk', 'Megacorps own the water.', ?, ?)", now(), now()).lastInsertRowid);
  const mk = (n, wid) => Number(run('INSERT INTO characters(name, world_id, created, updated) VALUES(?,?,?,?)', n, wid, now(), now()).lastInsertRowid);
  const a = mk('Vex', w); const b = mk('Kiro', w); const c = mk('Loose', null);
  assert.equal(codex.worldForCharacters([a, b, c]), w);
  assert.equal(codex.worldForCharacters([c]), codex.defaultWorld().id);
  const ch = Number(run('INSERT INTO chats(title, world_id, created, updated) VALUES(?,?,?,?)', 'x', w, now(), now()).lastInsertRowid);
  const brief = codex.worldBrief(one('SELECT * FROM chats WHERE id = ?', ch));
  assert.match(brief, /Neon Rain \(Cyberpunk\)/);
  assert.match(brief, /Megacorps/);
  const plain = Number(run('INSERT INTO chats(title, created, updated) VALUES(?,?,?)', 'y', now(), now()).lastInsertRowid);
  assert.equal(codex.worldBrief(one('SELECT * FROM chats WHERE id = ?', plain)), '');
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
