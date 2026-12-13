// "Describe the scene": a narrator pass that paints the current moment in detail (place, light, sound,
// who is here and how they look) without moving the story. Saved as a scene message (role 'system',
// meta.describe) so later replies stay consistent with it; it can be regenerated, hidden or deleted.
import { contentRule, contentMode } from './content.js';
import { cutRunaway } from './runaway.js';
import { one, run, now, J } from './db.js';
import { macros, estimate, cardBlock, castNote } from './prompt.js';
import { codexContext, worldBrief } from './codex.js';
import { buildBody, streamChat, recordSpend, modelInfo } from './openrouter.js';
import { genSettings, chatRow, membersOf, personaOf, visibleHistory, modelFor, messageOut, saveInspection, monthTotal } from './generate.js';

const FOCUS = {
  scene: 'the whole scene',
  people: 'the people present: how each one looks right now, what they wear and carry, their posture, where they stand and what they are doing with their hands',
  place: 'the place itself: layout, light, sounds, smells, temperature, notable objects and exits',
};

export async function describeScene(opts, send, signal) {
  const chat = chatRow(opts.chatId);
  if (!chat) throw new Error('chat not found');
  const members = membersOf(chat.id).filter((m) => !m.muted);
  const persona = personaOf(chat);
  const userName = persona?.name || 'User';
  const names = { char: members[0]?.name || 'the narrator', user: userName };
  const g = genSettings();
  let target = null;
  if (opts.messageId) {
    target = one('SELECT * FROM messages WHERE id = ? AND chat_id = ?', Number(opts.messageId), chat.id);
    if (!target || !J(target.meta, {}).describe) throw new Error('Pick a scene description.');
  }
  const focusKey = FOCUS[opts.focus] ? opts.focus : null;
  const focus = focusKey ? FOCUS[focusKey] : String(opts.focus || '').trim().slice(0, 300) || FOCUS.scene;
  const history = visibleHistory(chat.id, target ? target.id : Number.MAX_SAFE_INTEGER);
  const model = String(opts.model || '').trim() || modelFor(chat, null);
  const info = await modelInfo(model);
  const scene = J(chat.scene, {});

  const ctx = [];
  const wb = worldBrief(chat);
  if (wb) ctx.push(wb);
  if (members.length) ctx.push(`People in this chat:\n${members.map((c) => (members.length > 2 ? `- ${c.name}: ${castNote(c)}` : cardBlock(c, { ...names, char: c.name }).slice(0, 2500))).join('\n\n')}`);
  if (persona?.description) ctx.push(`${userName} (the user's character): ${macros(persona.description, names)}`);
  if (chat.summary) ctx.push(`Story so far:\n${chat.summary}`);
  if (chat.memory) ctx.push(`Memory notes:\n${chat.memory}`);
  const cx = codexContext(chat.id, history.slice(-8).map((m) => m.content), { budgetTokens: 900, estimate });
  if (cx.text) ctx.push(cx.text);
  if (scene.mood || scene.note) ctx.push(`Scene note: ${[scene.mood, scene.note].filter(Boolean).join('. ')}`);

  // the recent chat as a transcript, newest last, within a modest budget
  let room = Math.min(9000, (info.context || 32000) / 3);
  const lines = [];
  for (let i = history.length - 1; i >= 0 && room > 0; i--) {
    const m = history[i];
    const who = m.role === 'user' ? userName : m.role === 'system' ? 'Scene' : m.name;
    const t = `${who}: ${macros(m.content, { ...names, char: m.name || names.char })}`;
    room -= estimate(t);
    if (room < 0 && lines.length >= 2) break;
    lines.unshift(t);
  }

  const system = `You are the narrator of a roleplay. Your only job now is to describe the current moment in rich, concrete detail so the reader can see it: ${focus}.
Rules:
- Present tense. ${userName} is "you".
- Describe only what is true at this exact moment, consistent with everything below. Fill gaps with plausible, specific details that fit the world, but invent no new events, arrivals or revelations.
- No dialogue, no one acts or decides anything, nothing moves forward. Never describe ${userName}'s thoughts or choices.
- Sensory and specific: light, sound, smell, temperature, textures, distances, what is in people's hands.
- Plain prose paragraphs, no headings or lists, no asterisks. About 120-250 words.`;
  const messages = [
    { role: 'system', content: [system, contentRule(contentMode(genSettings())), ctx.join('\n\n')].filter(Boolean).join('\n\n') },
    { role: 'user', content: `${lines.length ? `The chat so far (newest last):\n${lines.join('\n\n')}\n\n` : ''}Describe ${focusKey === 'people' ? 'the people here' : focusKey === 'place' ? 'the place' : 'the scene'} now${focusKey || !opts.focus ? '' : `, focusing on: ${focus}`}.${contentMode(genSettings()) === 'explicit' && focusKey !== 'place' ? ' Adult content is on: describe the women (and anyone undressed or being touched) in explicit, sexual terms, naming their bodies plainly.' : ''}` },
  ];
  const { body } = await buildBody({ model, messages, temperature: Math.min(1, g.temperature), maxTokens: Math.max(450, Math.min(g.maxTokens, 700)), reasoning: g.reasoning, sessionId: `nexus-describe-${chat.id}` });
  saveInspection(chat.id, { at: now(), model, speaker: 'Scene', mode: 'describe', body, blocks: [], budget: {}, logitBias: { used: [], skipped: [] }, cap: {} });
  send('start', { speaker: { id: null, name: 'Scene', describe: true }, model, mode: 'describe', messageId: target?.id || null });

  let raw = ''; let usage = null; let finish = null; let last = 0;
  for await (const d of streamChat(body, signal, (u, f) => { usage = u; finish = f; }, { chatId: chat.id, kind: 'describe' })) {
    raw += d;
    if (Date.now() - last > 80) { send('text', { text: raw }); last = Date.now(); }
  }
  if (signal?.aborted) return null;
  const cost = recordSpend({ chatId: chat.id, kind: 'describe', model, usage, genId: usage?.genId });
  const text = macros(cutRunaway(raw, names.user).replace(/^\s*(?:scene|narrator)\s*:\s*/i, '').trim(), names);
  if (!text) throw new Error(`Empty description from ${model}${finish ? ` (finish: ${finish})` : ''}.`);
  send('text', { text });
  const meta = { describe: true, focus: opts.focus || 'scene', finish };
  let id;
  if (target) {
    const swipes = J(target.swipes, []);
    if (!swipes.length) swipes.push({ content: target.content, model: target.model, cost: target.cost, meta: J(target.meta, {}), name: 'Scene' });
    swipes.push({ content: text, model, cost, meta, name: 'Scene' });
    run('UPDATE messages SET content = ?, swipes = ?, swipe = ?, model = ?, cost = cost + ?, meta = ?, updated = ? WHERE id = ?',
      text, JSON.stringify(swipes), swipes.length - 1, model, cost, JSON.stringify(meta), now(), target.id);
    id = target.id;
  } else {
    const r = run('INSERT INTO messages(chat_id, role, name, content, model, cost, meta, created, updated) VALUES(?,?,?,?,?,?,?,?,?)',
      chat.id, 'system', 'Scene', text, model, cost, JSON.stringify(meta), now(), now());
    id = Number(r.lastInsertRowid);
  }
  run('UPDATE chats SET updated = ? WHERE id = ?', now(), chat.id);
  send('done', { message: messageOut(one('SELECT * FROM messages WHERE id = ?', id)), cost, spend: monthTotal() });
  return id;
}
