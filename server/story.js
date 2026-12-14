// Story chats: a narrator writes the world like a book. One passage per turn; each character's beat is a
// paragraph starting with their name ("Amara: ..."), so every character keeps their own voice brief,
// dialect and never-list. The user plays their persona; anyone else in the world can appear.
import { contentRule, contentNow, contentMode, BODY_RULE } from './content.js';
import { toneBlock, toneReminder } from './tone.js';
import { cutRunaway, runawayStops } from './runaway.js';
import { q, one, run, now, J, migrate, ukey } from './db.js';
import { macros, estimate, voiceBlock, cardBlock, castNote, mergeRoles, voiceOf, fitHistory } from './prompt.js';
import { activate, recordLore } from './lore.js';
import { codexContext, worldBrief, worldOfChat } from './codex.js';
import { buildBody, streamChat, recordSpend, modelInfo, capabilities, complete, parseJson } from './openrouter.js';
import { applyDialect } from './voice/dialect.js';
import { meter } from './voice/meter.js';
import { splitStory, joinStory, beatsOf } from './storyformat.js';
import {
  genSettings, chatRow, membersOf, personaOf, visibleHistory, modelFor, messageOut, logitBiasFor, enforceBanned, enforceEcho, lastUserText,
  joinContinue, saveInspection, monthTotal, maybeSummarize, helperModel,
} from './generate.js';

migrate((d) => d.exec("ALTER TABLE chats ADD COLUMN kind TEXT NOT NULL DEFAULT 'character'"));

export const isStory = (chat) => chat?.kind === 'story';

export const STORY_PROMPT = `This is a roleplay told as a story. {{user}} is a character in it and speaks for themself; you write everyone and everything else: the narration, the cast below, anyone from the world roster, and new people when the scene calls for them.

FORMAT (strict)
- Narration is plain prose: place, movement, what {{user}} can see and hear. {{user}} is "you".
- When a character acts or speaks, give them their own paragraph that starts with their exact name and a colon, then what they do in plain prose and what they say in "double quotes". Example:
  Amara: She tips the key toward the lamp. "That isn't smith's work."
- One character per paragraph. No asterisks, headings, lists or notes.
- A new person who matters (they will talk more than once, or {{user}} will want to find them again) gets a proper name and their own named paragraph; they become part of the story from then on. Passers-by and crowds stay unnamed inside narration.

TURN SIZE
- This is a conversation, not a chapter: answer {{user}}'s last message the way a scene partner would. Usually one or two characters react, in one to four short paragraphs (about 40-180 words in total). A line of narration is optional.
- Then stop and hand the moment back to {{user}}. Never write {{user}}'s words, thoughts or decisions, and never skip ahead unless asked.
- Characters answer {{user}}; they never repeat or rephrase {{user}}'s words back, not even as a question.

STORY
- Keep the world and its people consistent; characters want things and act on them, they don't wait to be addressed. Absent characters stay absent until the story brings them in.
- Each character sounds like their own voice brief, not like the narrator and not like each other.`;

function storyNames(chat, members, persona) {
  const worldId = worldOfChat(chat);
  const roster = q('SELECT * FROM characters WHERE world_id = ? ORDER BY name COLLATE NOCASE', worldId).filter((c) => !members.some((m) => m.id === c.id));
  return { roster, known: [...members.map((m) => m.name), ...roster.map((c) => c.name), persona?.name || 'User'] };
}

export function assembleStory({ chat, mode, history, persona, members, settings, modelContext, maxTokens, continueText = '', instruction = '' }) {
  const userName = persona?.name || 'User';
  const names = { char: 'the narrator', user: userName };
  const contextLimit = Math.max(4096, Math.min(modelContext || 32768, settings.maxContext || 32000));
  const budget = contextLimit - (maxTokens || 900) - 300;
  const scene = J(chat.scene, {});
  const { roster, known } = storyNames(chat, members, persona);
  const present = members.filter((m) => !m.muted);
  const texts = history.slice(-10).map((m) => m.content);
  const blocks = [];
  const add = (id, label, place, text) => { const t = String(text || '').trim(); if (t) blocks.push({ id, label, place, tokens: estimate(t), text: t }); };

  add('main', 'Narrator prompt', 'top', macros(STORY_PROMPT, names));
  add('tone', 'Tone', 'top', toneBlock(scene.tone, '', 'story')); // rules up top: stable, so the cached prefix survives
  add('content', 'Adult content', 'top', contentRule(contentMode(settings)));
  add('world', 'World setting', 'top', worldBrief(chat));
  if (persona?.description) add('persona', 'Your persona', 'top', `<user name="${userName}">\n${macros(persona.description, names)}\n</user>`);
  const lore = activate({ chatId: chat.id, characterIds: members.map((m) => m.id), texts, seed: `${chat.id}:${history.length}`, budgetTokens: Math.floor(contextLimit * 0.2), estimate, turn: history.length });
  const loreText = [...lore.before_char, ...lore.after_char, ...lore.depth].map((e) => macros(e.content, names)).join('\n\n');
  if (loreText) add('lore', 'Lore', settings.cacheFriendly !== false ? 'end' : 'top', `<lore>\n${loreText}\n</lore>`);
  // full cards for the cast (shortened when the cast is big), one line each for the rest of the world
  const cardCap = present.length > 3 ? 900 : present.length > 1 ? 1800 : 4000;
  add('cast', 'Cast in this story', 'top', present.map((c) => {
    const block = cardBlock(c, { ...names, char: c.name });
    return block.length > cardCap ? block.slice(0, cardCap).replace(/\s+\S*$/, '') + '…\n</character>' : block;
  }).join('\n\n'));
  const away = [...members.filter((m) => m.muted), ...roster];
  if (away.length) add('roster', 'World roster', 'top', `Others in this world who can turn up when the story calls for them (give them beats with their name like the cast):\n${away.slice(0, 20).map((c) => `- ${c.name}: ${castNote(c)}`).join('\n')}`);
  const mem = [];
  if (chat.summary) mem.push(`Story so far:\n${chat.summary}`);
  if (chat.memory) mem.push(`Memory notes:\n${chat.memory}`);
  if (mem.length) add('memory', 'Summary & memory notes', 'top', `<memory>\n${mem.join('\n\n')}\n</memory>`);
  const cx = codexContext(chat.id, texts.slice(-8), { budgetTokens: Math.floor(contextLimit * 0.12), estimate });
  add('codex', 'Story codex & recent events', settings.cacheFriendly !== false ? 'end' : 'top', cx.text);

  // voices, read last: every present cast member (fewer example lines each when the cast is big)
  const k = present.length > 3 ? 1 : present.length > 1 ? 2 : 4;
  const storyTexts = history.filter((m) => m.role === 'char').slice(-6).map((m) => m.content);
  const lineIds = []; const meters = {};
  const voiceTexts = present.map((c) => {
    const lines = q('SELECT * FROM lines WHERE character_id = ?', c.id).map((l) => ({ ...l, moods: J(l.moods, []) }));
    const v = voiceBlock({ name: c.name, profile: J(c.voice, {}), nudges: scene.nudges?.[c.id], mood: scene.mood, lines, k,
      recentTexts: beatsOf(storyTexts, c.name, known).slice(-5), query: texts.slice(-2).join(' '),
      recentLineIds: scene.recentLines?.[c.id] || [], drift: settings.drift !== false, mesExample: c.mes_example });
    lineIds.push(...v.lineIds);
    if (v.meter) meters[c.id] = v.meter;
    return macros(v.text, { ...names, char: c.name });
  });
  add('voice', 'Voice briefs (each cast member)', 'end', voiceTexts.join('\n\n'));
  const sceneBits = [scene.mood ? `Mood: ${scene.mood}` : '', scene.note ? macros(scene.note, names) : ''].filter(Boolean);
  if (sceneBits.length) add('scene', 'Scene note', 'end', `Scene note: ${sceneBits.join('. ')}`);
  // tone: the rules up top (stable, cache-friendly), the reminder and any drift note at the end
  const tEnd = [toneReminder(scene.tone), scene.toneDrift ? `The last passage drifted off tone (${scene.toneDrift}); steer back now.` : ''].filter(Boolean).join(' ');
  if (tEnd) add('tone_now', 'Tone reminder', 'end', tEnd);
  add('content_now', 'Adult content (this scene)', 'end', contentNow(contentMode(settings), history.slice(-4).map((m) => m.content)));
  if (instruction) add('direction', 'One-off direction', 'end', `Direction for this passage only (from the person playing ${userName}): ${instruction}`);

  const top = blocks.filter((b) => b.place === 'top');
  const end = blocks.filter((b) => b.place === 'end');
  const kept = fitHistory(history, budget - blocks.reduce((s, b) => s + b.tokens, 0));
  const hist = kept.map((m) => {
    const content = macros(m.content, names);
    if (m.role === 'char') return { role: 'assistant', content };
    if (m.role === 'system') return { role: 'user', content: `[${content}]` };
    return { role: 'user', content: `${m.name || userName}: ${content}` };
  });
  let msgs = mergeRoles([{ role: 'system', content: top.map((b) => b.text).join('\n\n') }, ...hist]);
  const notes = end.map((b) => b.text).join('\n\n');
  const wrapNotes = (cue) => (notes ? `${cue}\n\n<passage_notes>\n${notes}\n</passage_notes>` : cue);
  const last = msgs[msgs.length - 1];
  let prefill = '';
  if (mode === 'continue' && continueText) {
    if (last.role === 'assistant' && last.content.endsWith(continueText)) msgs.pop();
    msgs.push({ role: 'user', content: wrapNotes('[Continue the last passage from exactly where it stops. Do not repeat what is already written.]') });
    prefill = continueText;
  } else if (!kept.length) {
    msgs.push({ role: 'user', content: wrapNotes(`[Open the story: a short first scene in this world (a few paragraphs at most) with one or two of the cast, ending where ${userName} can act.]`) });
  } else if (last.role === 'user') {
    last.content += `\n\n<passage_notes>\n${notes}\n</passage_notes>`;
  } else {
    msgs.push({ role: 'user', content: wrapNotes(`[${userName} waits and watches. Continue with a short beat: someone acts or speaks.]`) });
  }
  // logit bias only for words every present character avoids (one call writes them all)
  const nevers = present.map((c) => voiceOf(c).never.map((w) => w.toLowerCase()));
  const never = nevers.length ? nevers.reduce((a, b) => a.filter((w) => b.includes(w))) : [];
  const used = msgs.reduce((s, m) => s + estimate(m.content) + 4, 0);
  return {
    messages: msgs, prefill, known, roster,
    blocks: blocks.map(({ text, ...b }) => ({ ...b, preview: text.slice(0, 400) })),
    budget: { context: contextLimit, used, historyKept: kept.length, historyDropped: history.length - kept.length, lore: lore.list.map((e) => ({ id: e.id, book: e.book, comment: e.comment || '', why: e.why })), loreDropped: lore.dropped },
    loreTurn: lore.turn, loreStarted: lore.started,
    keptIds: kept.map((m) => m.id), lineIds, codexIds: cx.ids, meters, never,
    stop: runawayStops(userName),
  };
}

// Strip a leading "Narrator:" and anything once the model starts writing the user's turn.
export function cleanPassage(text, userName) {
  // "Narration:" / "Narrator:" labels are not speakers: plain narration paragraphs have no label
  let t = cutRunaway(String(text || ''), userName).replace(/^\s+/, '').replace(/(^|\n)[ \t]*(?:\*\*)?(?:narrat(?:or|ion)|scene)(?:\*\*)?[ \t]*:(?:\*\*)?[ \t]*/gi, '$1');
  const esc = userName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const i = t.search(new RegExp(`(^|\\n)\\s*(?:\\*\\*)?${esc}(?:\\*\\*)?\\s*:`, 'i'));
  if (i >= 0) t = t.slice(0, i);
  return t.replace(/<\/?passage_notes>[\s\S]*$/i, '').trimEnd();
}

// Models sometimes run a beat into the previous paragraph ("...old work. Bruen: He didn't..."): split it out.
export function breakBeats(text, names) {
  let t = text;
  for (const n of [...new Set(names)].sort((a, b) => b.length - a.length)) {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(`([.!?"”’…*])[ \\t]+(?:\\*\\*)?(${esc})(?:\\*\\*)?:[ \\t]+`, 'g'), '$1\n\n$2: ');
  }
  return t;
}

// Each character's dialect, only inside their own beats.
function dialectPass(text, members, known, seed) {
  const segs = splitStory(text, known);
  let applied = 0;
  for (const s of segs) {
    const c = members.find((m) => m.name === s.speaker);
    const d = c && voiceOf(c).dialect;
    if (d?.rules?.length) { const r = applyDialect(s.text, d, { seed: `${seed}:${c.id}` }); s.text = r.text; applied += r.applied; }
  }
  return { text: joinStory(segs), applied };
}

export async function generateStory(opts, send, signal) {
  const chat = chatRow(opts.chatId);
  if (!chat) throw new Error('chat not found');
  let members = membersOf(chat.id);
  const persona = personaOf(chat);
  const userName = persona?.name || 'User';
  const g = genSettings();
  const maxTokens = g.maxTokens;
  const mode = opts.mode || 'reply';
  let target = null;
  if (mode === 'swipe' || mode === 'continue') {
    target = one('SELECT * FROM messages WHERE id = ? AND chat_id = ?', Number(opts.messageId), chat.id);
    if (!target || target.role !== 'char') throw new Error('Pick a story passage.');
  }
  const history = visibleHistory(chat.id, mode === 'swipe' ? target.id : Number.MAX_SAFE_INTEGER);
  const model = String(opts.model || '').trim() || modelFor(chat, null);
  const instruction = String(opts.instruction || '').trim().slice(0, 600);
  const info = await modelInfo(model);
  const cap = capabilities(info);
  const asm = assembleStory({ chat, mode, history, persona, members, settings: g, modelContext: info.context, maxTokens,
    continueText: mode === 'continue' ? target.content : '', instruction });
  let messages = asm.messages;
  if (mode === 'continue') {
    if (cap.prefill) messages = [...messages, { role: 'assistant', content: target.content }];
    else messages[messages.length - 1].content += `\n\nThe passage so far:\n${target.content}`;
  }
  const lb = await logitBiasFor(model, asm.never, cap);
  const { body } = await buildBody({ model, messages, temperature: g.temperature, maxTokens, reasoning: g.reasoning, logitBias: lb.bias, stop: asm.stop, sessionId: `nexus-chat-${chat.id}` });
  saveInspection(chat.id, { at: now(), model, speaker: 'Narrator', mode, instruction, body, blocks: asm.blocks, budget: asm.budget, logitBias: { used: lb.used, skipped: lb.skipped }, cap });
  send('start', { speaker: { id: null, name: 'Narrator', story: true }, model, mode, messageId: target?.id || null });

  const seed = `${chat.id}:${history.length}:${mode}`;
  let raw = ''; let usage = null; let finish = null; let lastSent = 0;
  for await (const delta of streamChat(body, signal, (u, f) => { usage = u; finish = f; }, { chatId: chat.id, kind: `story-${mode}` })) {
    raw += delta;
    if (Date.now() - lastSent > 80) {
      const base = mode === 'continue' ? joinContinue(target.content, raw) : raw;
      send('text', { text: cleanPassage(base, userName) });
      lastSent = Date.now();
    }
  }
  if (signal?.aborted) return null;
  const cost = recordSpend({ chatId: chat.id, kind: `story-${mode}`, model, usage, genId: usage?.genId });
  raw = macros(cleanPassage(raw, userName), { char: 'the narrator', user: userName });
  if (!raw.trim() && mode === 'continue') throw new Error('The narrator had nothing to add: the model treats that passage as finished. Use regenerate, or write your next line.');
  if (!raw.trim()) throw new Error(finish === 'length' ? 'The model used its whole token budget thinking. Lower reasoning or raise the reply length.' : `Empty passage from ${model}${finish ? ` (finish: ${finish})` : ''}.`);
  let text = breakBeats(mode === 'continue' ? joinContinue(target.content, raw) : raw, asm.known);

  // characters from the world roster who stepped in join the cast
  const segs = splitStory(text, asm.known);
  const joined = [];
  for (const s of segs) {
    const c = asm.roster.find((r) => r.name === s.speaker);
    if (c && !joined.includes(c.id)) {
      const sort = (one('SELECT MAX(sort) AS m FROM chat_members WHERE chat_id = ?', chat.id)?.m ?? -1) + 1;
      run('INSERT OR IGNORE INTO chat_members(chat_id, character_id, sort) VALUES(?,?,?)', chat.id, c.id, sort);
      joined.push(c.id);
    }
  }
  if (joined.length) members = membersOf(chat.id);
  // named people the narrator just invented: become characters of this world (in the background)
  const newcomers = [...new Set(segs.map((s) => s.speaker).filter((n) => n && !asm.known.some((k) => k === n)))].filter(looksLikeName).slice(0, 3);

  const d = dialectPass(text, members, asm.known, seed);
  text = d.text;
  send('text', { text });

  // never-lists: fix only the offending beat, in that character's voice
  const fixedAll = []; const failedAll = [];
  const segs2 = splitStory(text, asm.known);
  for (const s of segs2) {
    const c = members.find((m) => m.name === s.speaker);
    const never = c ? voiceOf(c).never : [];
    if (!never.length) continue;
    const r = await enforceBanned({ chat, speaker: c, persona, text: s.text, never });
    if (r.fixed.length) { s.text = r.text; fixedAll.push(...r.fixed); }
    failedAll.push(...r.failed);
  }
  if (fixedAll.length) { text = joinStory(segs2); send('replace', { text, fixed: fixedAll }); }

  // echo guard per beat: characters answer the user instead of parroting them (rarely allowed)
  const echoFixed = []; const echoKept = []; const echoGaps = {};
  if (mode !== 'continue') {
    const userText = lastUserText(history);
    const gaps = J(chatRow(chat.id).scene, {}).echoGap || {};
    const segs3 = splitStory(text, asm.known);
    for (const s of segs3) {
      const c = members.find((m) => m.name === s.speaker);
      if (!c || !userText) continue;
      const r = await enforceEcho({ chat, speaker: c, persona, text: s.text, userText, gap: echoGaps[c.id] ?? gaps[c.id] ?? 0 });
      if (r.fixed.length) { s.text = r.text; echoFixed.push(...r.fixed); }
      if (r.kept) echoKept.push(c.name);
      echoGaps[c.id] = r.kept ? 0 : (echoGaps[c.id] ?? gaps[c.id] ?? 0) + 1;
    }
    if (echoFixed.length) { text = joinStory(segs3); send('replace', { text, fixed: echoFixed, echo: true }); }
  }

  const speakers = [...new Set(splitStory(text, asm.known).map((s) => s.speaker).filter(Boolean))];
  const meta = { story: true, finish, speakers, joined: joined.length ? joined : null,
    usage: usage ? { prompt: usage.prompt_tokens, completion: usage.completion_tokens, reasoning: usage.completion_tokens_details?.reasoning_tokens || 0 } : null,
    dialect: d.applied ? { applied: d.applied } : null, banned: fixedAll.length || failedAll.length ? { fixed: fixedAll, failed: failedAll } : null,
    logitBias: lb.used.length ? lb.used : null, lines: asm.lineIds, instruction: instruction || null,
    echo: echoFixed.length || echoKept.length ? { fixed: echoFixed, kept: echoKept.length > 0 } : null };
  let msgId;
  if (mode === 'swipe' || mode === 'continue') {
    const swipes = J(target.swipes, []);
    if (!swipes.length) swipes.push({ content: target.content, model: target.model, cost: target.cost, meta: J(target.meta, {}), name: 'Narrator' });
    if (mode === 'swipe') swipes.push({ content: text, model, cost, meta, name: 'Narrator' });
    else swipes[target.swipe] = { ...(swipes[target.swipe] || {}), content: text, model, cost: (swipes[target.swipe]?.cost || 0) + cost, meta };
    const idx = mode === 'swipe' ? swipes.length - 1 : target.swipe;
    run('UPDATE messages SET content = ?, swipes = ?, swipe = ?, model = ?, cost = cost + ?, meta = ?, updated = ? WHERE id = ?',
      text, JSON.stringify(swipes), idx, model, cost, JSON.stringify(meta), now(), target.id);
    msgId = target.id;
  } else {
    const r = run('INSERT INTO messages(chat_id, role, character_id, name, content, model, cost, meta, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?)',
      chat.id, 'char', null, 'Narrator', text, model, cost, JSON.stringify(meta), now(), now());
    msgId = Number(r.lastInsertRowid);
  }
  if (mode !== 'continue') recordLore(chat.id, asm.loreTurn, asm.loreStarted);
  if (Object.keys(echoGaps).length) {
    const scene = J(chatRow(chat.id).scene, {});
    scene.echoGap = { ...(scene.echoGap || {}), ...echoGaps };
    run('UPDATE chats SET scene = ? WHERE id = ?', JSON.stringify(scene), chat.id);
  }
  if (asm.lineIds.length) {
    for (const id of asm.lineIds) run('UPDATE lines SET uses = uses + 1, last_used = ? WHERE id = ?', now(), id);
    const scene = J(chatRow(chat.id).scene, {});
    scene.recentLines = scene.recentLines || {};
    for (const c of members) {
      const mine = asm.lineIds.filter((id) => one('SELECT character_id FROM lines WHERE id = ?', id)?.character_id === c.id);
      if (mine.length) scene.recentLines[c.id] = [...mine, ...(scene.recentLines[c.id] || [])].slice(0, 12);
    }
    run('UPDATE chats SET scene = ? WHERE id = ?', JSON.stringify(scene), chat.id);
  }
  run('UPDATE chats SET updated = ? WHERE id = ?', now(), chat.id);
  const msg = messageOut(one('SELECT * FROM messages WHERE id = ?', msgId));
  send('done', { message: msg, cost, meters: storyMeters(chat.id), joined, newcomers, spend: monthTotal() });
  if (newcomers.length && genSettings().storyCreates !== false) {
    const job = createNewcomers(chat.id, newcomers, text, msgId).catch((e) => { console.error('newcomers', e.message); return []; });
    const nk = ukey(chat.id);
    newcomerJobs.set(nk, job);
    job.finally(() => { if (newcomerJobs.get(nk) === job) newcomerJobs.delete(nk); });
  }
  if (asm.budget.historyDropped > 0) maybeSummarize(chat.id, asm.keptIds[0]).catch((e) => console.error('summary', e.message));
  return msgId;
}

/** Voice meter for each cast member, measured on their own beats in the last passages. */
export function storyMeters(chatId) {
  const chat = chatRow(chatId);
  const members = membersOf(chatId);
  const persona = personaOf(chat);
  const { known } = storyNames(chat, members, persona);
  const texts = q("SELECT content FROM messages WHERE chat_id = ? AND role = 'char' AND hidden = 0 ORDER BY id DESC LIMIT 8", chatId).map((r) => r.content).reverse();
  return members.map((c) => {
    const beats = beatsOf(texts, c.name, known).slice(-5);
    if (!beats.length) return null;
    const p = voiceOf(c);
    p._corpus = q('SELECT text FROM lines WHERE character_id = ?', c.id).map((l) => l.text).join('\n');
    return { characterId: c.id, name: c.name, ...meter(beats, p) };
  }).filter(Boolean);
}

// ---------------------------------------------------------------- characters the narrator creates
// "The Widow" or "Old Tam" are names; "The guard" or "A voice" are roles (lower-case after the article)
const ROLE_SET = new Set(['guard', 'guards', 'crowd', 'voice', 'voices', 'someone', 'man', 'woman', 'child', 'boy', 'girl', 'stranger', 'merchant', 'innkeeper', 'soldier', 'servant', 'all', 'everyone', 'both', 'other', 'others', 'narrator', 'narration', 'scene', 'vendor']);
export const looksLikeName = (n) => !/^(?:[Tt]he|[Aa]n?|[Ss]ome|[Aa]nother)\s+[a-z]/.test(n) && !ROLE_SET.has(n.toLowerCase()) && /^[A-Z\u00C0-\u024F]/.test(n) && n.length >= 2 && n.length <= 40;

export const newcomerJobs = new Map();
let onCreated = () => {};
/** index.js hooks voice drafting in here (avoids an import cycle). */
export function setNewcomerHook(fn) { onCreated = fn; }

async function createNewcomers(chatId, names, passage, msgId) {
  const chat = chatRow(chatId);
  const worldId = worldOfChat(chat);
  const world = one('SELECT * FROM worlds WHERE id = ?', worldId);
  const recent = visibleHistory(chatId).slice(-6).map((m) => `${m.role === 'user' ? (m.name || 'User') : 'Story'}: ${m.content}`).join('\n\n').slice(-8000);
  const created = [];
  for (const name of names) {
    if (one('SELECT id FROM characters WHERE world_id = ? AND name = ? COLLATE NOCASE', worldId, name)) continue;
    const known = one("SELECT summary, details FROM codex WHERE world_id = ? AND kind = 'person' AND name = ? COLLATE NOCASE", worldId, name);
    const r = await complete({
      model: helperModel(chat), temperature: 0.6, maxTokens: 700, json: true,
      messages: [
        { role: 'system', content: `You turn a person who just appeared in a roleplay story into a short character card. Use only what the story shows plus reasonable, modest inferences that fit the world. Plain and specific; no lists of quirks.${contentMode(genSettings()) === 'explicit' ? ` Adult content is allowed. ${BODY_RULE}` : ''} Return JSON only.` },
        { role: 'user', content: `World: ${world?.name || ''}${world?.theme ? ` (${world.theme})` : ''}. ${world?.description || ''}\n${known ? `Already noted about ${name}: ${known.summary} ${known.details}\n` : ''}\nRecent story:\n${recent}\n\nThe person: ${name}.\nReturn {"create": true|false (false if this is a generic role or crowd, not one individual), "description": "appearance, role, what they want; 60-150 words", "personality": "1-2 sentences", "cast_note": "what a stranger sees at first sight, 1 sentence", "speech": "how they talk, 1-2 sentences, from their lines in the story", "tags": ["2-4 tags"]}` },
      ],
    }, { chatId, kind: 'story-character' });
    const j = parseJson(r.text) || {};
    if (j.create === false || !j.description) continue;
    const res = run(`INSERT INTO characters(name, description, personality, cast_note, creator_notes, tags, creator, world_id, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      name, String(j.description), String(j.personality || ''), String(j.cast_note || ''), `Created by the narrator in "${chat.title}". Speech: ${String(j.speech || '')}`,
      JSON.stringify((Array.isArray(j.tags) ? j.tags : []).map(String).slice(0, 6)), 'Nexus story', worldId, now(), now());
    const id = Number(res.lastInsertRowid);
    const sort = (one('SELECT MAX(sort) AS m FROM chat_members WHERE chat_id = ?', chatId)?.m ?? -1) + 1;
    run('INSERT OR IGNORE INTO chat_members(chat_id, character_id, sort) VALUES(?,?,?)', chatId, id, sort);
    // the codex keeps no separate "person" entry for someone who now has a card
    run("DELETE FROM codex WHERE world_id = ? AND kind = 'person' AND name = ? COLLATE NOCASE", worldId, name);
    onCreated(id, { speech: String(j.speech || ''), lines: beatsOf([passage], name, [name]) });
    created.push({ id, name });
  }
  if (created.length) {
    const m = one('SELECT meta FROM messages WHERE id = ?', msgId);
    if (m) { const meta = J(m.meta, {}); meta.created = created; run('UPDATE messages SET meta = ? WHERE id = ?', JSON.stringify(meta), msgId); }
  }
  return created;
}
