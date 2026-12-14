// Chat generation: speaker choice, streaming a reply, post-passes (dialect, banned-phrase line fix),
// swipes, continue, impersonate, and background summaries.
import { contentMode } from './content.js';
import { findEchoes, echoAllowed } from './voice/echo.js';
import { cutRunaway } from './runaway.js';
import { q, one, run, now, J, getSetting, ukey } from './db.js';
import { recordLore } from './lore.js';
import { DEFAULT_MODEL, CACHE_DIR } from './config.js';
import { assemble, voiceOf, estimate, macros } from './prompt.js';
import { buildBody, streamChat, complete, recordSpend, modelInfo, capabilities } from './openrouter.js';
import { applyDialect } from './voice/dialect.js';
import { findBanned } from './voice/banned.js';
import { meter } from './voice/meter.js';
import { loadVocab, biasFor } from './voice/tokenvocab.js';
import { compileVoiceBrief } from './voice/bands.js';
import { extractCodex } from './codex.js';

export const DEFAULT_GEN = { defaultModel: DEFAULT_MODEL, helperModel: '', maxContext: 32000, maxTokens: 700, temperature: 0.9, reasoning: 'none', drift: true, softCap: 25, logitBias: true, codexMode: 'batch', cacheFriendly: true, providerRouting: 'cheap' };
export const genSettings = () => ({ ...DEFAULT_GEN, ...getSetting('gen', {}) });

export const chatRow = (id) => one('SELECT * FROM chats WHERE id = ?', id);
export const membersOf = (chatId) => q(`SELECT c.*, m.muted, m.sort AS member_sort FROM chat_members m JOIN characters c ON c.id = m.character_id
  WHERE m.chat_id = ? ORDER BY m.sort, c.id`, chatId);
export const personaOf = (chat) => (chat.persona_id ? one('SELECT * FROM personas WHERE id = ?', chat.persona_id) : null)
  || one('SELECT * FROM personas WHERE is_default = 1') || one('SELECT * FROM personas ORDER BY id LIMIT 1') || null;
export const visibleHistory = (chatId, beforeId = Number.MAX_SAFE_INTEGER) =>
  q('SELECT * FROM messages WHERE chat_id = ? AND hidden = 0 AND id < ? ORDER BY id', chatId, beforeId);

export function modelFor(chat, speaker) {
  const g = genSettings();
  return (speaker?.model || chat.model || g.defaultModel || DEFAULT_MODEL).trim();
}
export const helperModel = (chat) => genSettings().helperModel || chat.model || genSettings().defaultModel;

export function messageOut(m) {
  return { ...m, swipes: J(m.swipes, []), meta: J(m.meta, {}) };
}

// ---------------------------------------------------------------- speaker choice
const wordRx = (name) => new RegExp(`\\b${name.split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');

export async function pickSpeaker(chat, members, history) {
  const live = members.filter((m) => !m.muted);
  if (live.length <= 1) return live[0] || members[0];
  const last = history[history.length - 1];
  const lastChar = [...history].reverse().find((m) => m.role === 'char');
  if (last?.role === 'user') {
    const named = live.filter((c) => wordRx(c.name).test(last.content));
    if (named.length === 1) return named[0];
    if (named.length > 1) return named.sort((a, b) => last.content.search(wordRx(a.name)) - last.content.search(wordRx(b.name)))[0];
  }
  // ask a small model who fits the scene
  try {
    const recent = history.slice(-6).map((m) => `${m.role === 'user' ? (m.name || 'User') : m.name}: ${m.content.slice(0, 500)}`).join('\n');
    const r = await complete({
      model: helperModel(chat), maxTokens: 12, temperature: 0.2,
      messages: [{ role: 'system', content: 'You decide who speaks next in a group roleplay. Answer with exactly one name from the list, nothing else.' },
        { role: 'user', content: `Characters:\n${live.map((c) => `- ${c.name}`).join('\n')}\n\nRecent messages:\n${recent}\n\nWho should speak next? Prefer someone who was addressed or has reason to react; avoid ${lastChar?.name || 'nobody'} speaking twice in a row unless addressed.` }],
    }, { chatId: chat.id, kind: 'speaker' });
    const name = r.text.trim().replace(/^["'*]+|["'*.]+$/g, '').toLowerCase();
    const hit = live.find((c) => c.name.toLowerCase() === name) || live.find((c) => name.includes(c.name.toLowerCase().split(/\s+/)[0]));
    if (hit) return hit;
  } catch (e) { console.error('pickSpeaker', e.message); }
  // fallback: whoever has been quiet longest
  const lastSpoke = (c) => { for (let i = history.length - 1; i >= 0; i--) if (history[i].character_id === c.id) return i; return -1; };
  return [...live].sort((a, b) => lastSpoke(a) - lastSpoke(b))[0];
}

// ---------------------------------------------------------------- logit bias (cached per model+words)
const biasCache = new Map();
export async function logitBiasFor(model, words, cap) {
  if (!cap.logitBias || !words.length || !genSettings().logitBias) return { bias: null, used: [], skipped: [] };
  const key = model + '|' + words.join('|');
  if (biasCache.has(key)) return biasCache.get(key);
  let out = { bias: null, used: [], skipped: words.map((w) => ({ word: w, reason: 'no tokenizer for this model' })) };
  try {
    const vocab = await loadVocab(model, CACHE_DIR);
    if (vocab) out = biasFor(vocab, words);
  } catch (e) { console.error('vocab', e.message); }
  biasCache.set(key, out);
  return out;
}

// ---------------------------------------------------------------- line fix / re-voice
export async function revoiceLine({ chat, speaker, persona, reply, target, avoid = [], instruction = '', kind = 'revoice' }) {
  const p = voiceOf(speaker);
  const scene = J(chat.scene, {});
  const brief = compileVoiceBrief(p, { name: speaker.name, nudges: scene.nudges?.[speaker.id], mood: scene.mood });
  const lines = q('SELECT text FROM lines WHERE character_id = ? ORDER BY uses ASC, id DESC LIMIT 4', speaker.id).map((l) => `- "${l.text}"`).join('\n');
  const recent = visibleHistory(chat.id).slice(-6).map((m) => `${m.role === 'user' ? (persona?.name || 'User') : m.name}: ${m.content.slice(0, 600)}`).join('\n');
  const marked = reply.includes(target) ? reply.replace(target, `⟦${target}⟧`) : `${reply}\n\n⟦${target}⟧`;
  const r = await complete({
    model: modelFor(chat, speaker), temperature: 0.8, maxTokens: 300, json: true,
    messages: [
      { role: 'system', content: `You are a line editor for a roleplay. You rewrite ONE marked line so it sounds like ${speaker.name}, keeping what happens and what is meant. Keep the format of the marked line: if it uses *asterisks* for actions keep them; if it is plain prose, add none. Speech stays in "double quotes".${contentMode(genSettings()) === 'explicit' ? ' This is adult fiction: keep explicit words and body-part names as plain as the original; never soften them.' : ''} Return JSON: {"line": "..."}.` },
      { role: 'user', content: `How ${speaker.name} talks:\n${brief}${lines ? `\n\nExample lines:\n${lines}` : ''}\n\nRecent chat:\n${recent}\n\nThe reply, with the line to rewrite marked ⟦like this⟧:\n${marked}\n\n${avoid.length ? `The new line must not contain: ${avoid.map((a) => `"${a}"`).join(', ')}.\n` : ''}${instruction ? `Extra direction: ${instruction}\n` : ''}Rewrite only the marked line. Similar length. Return JSON {"line": "..."}.` },
    ],
  }, { chatId: chat.id, kind });
  let line = '';
  try { line = JSON.parse(r.text.replace(/^```(?:json)?|```$/g, '').trim()).line; } catch { const m = r.text.match(/"line"\s*:\s*"((?:[^"\\]|\\.)*)"/); if (m) line = JSON.parse(`"${m[1]}"`); }
  line = String(line || '').trim().replace(/^⟦|⟧$/g, '');
  return { line, cost: r.cost };
}

export async function enforceBanned({ chat, speaker, persona, text, never }) {
  if (!never.length) return { text, fixed: [], failed: [] };
  const fixed = []; const failed = [];
  for (let round = 0; round < 3; round++) {
    const { hits } = findBanned(text, never);
    if (!hits.length) break;
    const h = hits[0];
    const target = text.slice(h.sentenceStart, h.sentenceEnd);
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      try {
        const { line } = await revoiceLine({ chat, speaker, persona, reply: text, target, avoid: never, kind: 'banned-fix' });
        if (line && !findBanned(line, never).hits.length) {
          text = text.slice(0, h.sentenceStart) + line + text.slice(h.sentenceEnd);
          fixed.push({ phrase: h.phrase, from: target, to: line });
          ok = true;
        }
      } catch (e) { console.error('banned fix', e.message); break; }
    }
    if (!ok) { failed.push(h.phrase); break; }
  }
  return { text, fixed, failed };
}

// Echo guard: rewrite lines that repeat or rephrase the user's last message, except on the rare
// reply the character's echo policy allows (see voice/echo.js).
export const lastUserText = (history) => [...history].reverse().find((m) => m.role === 'user')?.content || '';
export async function enforceEcho({ chat, speaker, persona, text, userText, gap = 0 }) {
  const policy = voiceOf(speaker).echo;
  const hits = findEchoes(text, userText);
  if (!hits.length) return { text, fixed: [], kept: false, found: 0 };
  if (echoAllowed(policy, gap, Math.random())) return { text, fixed: [], kept: true, found: hits.length };
  const user = persona?.name || 'the user';
  const fixed = [];
  for (const h of hits.slice(0, 2).reverse()) { // last first, so earlier offsets stay valid
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        let { line } = await revoiceLine({ chat, speaker, persona, reply: text, target: h.text, kind: 'echo-fix',
          instruction: `This line repeats or rephrases what ${user} just said ("${userText.replace(/\s+/g, ' ').slice(0, 240)}"). Rewrite it so ${speaker.name} answers or reacts instead, without reusing ${user}'s wording. Keep it short: the rest of the reply stays as it is, so don't repeat what comes after it.${h.speech ? ' It sits inside quote marks already: return only the spoken words, no quote marks, no actions.' : ''}` });
        let ln = String(line || '').trim();
        if (h.speech) ln = ln.replace(/^["“]+|["”]+$/g, '').trim();
        // models like to run on into the next sentence, which then appears twice: keep as many sentences as the original had
        const nSent = Math.max(1, (h.text.match(/[.!?…]+(?=\s|$)/g) || []).length);
        const sents = ln.match(/[^.!?…]+(?:[.!?…]+|$)/g) || [ln];
        if (sents.length > nSent) ln = sents.slice(0, nSent).join('').trim();
        if (ln && !(h.speech && /["“”*]/.test(ln)) && !findEchoes(h.speech ? `"${ln}"` : ln, userText).length) {
          const dia = voiceOf(speaker).dialect;
          if (h.speech && dia?.rules?.length) ln = applyDialect(`"${ln}"`, dia, { seed: `${chat.id}:echo:${h.start}` }).text.replace(/^"|"$/g, '');
          line = ln;
          text = text.slice(0, h.start) + line + text.slice(h.end);
          fixed.push({ from: h.text, to: line });
          break;
        }
      } catch (e) { console.error('echo fix', e.message); break; }
    }
    // couldn't rewrite it: a short spoken parrot ("By the old mill, you say.") is simply dropped
    if (!fixed.some((f) => f.from === h.text) && h.speech && h.text.split(/\s+/).length <= 7) {
      const after = text.slice(h.end).replace(/^\s+/, '');
      if (/^["”]/.test(after) && /["“]\s*$/.test(text.slice(0, h.start))) {
        // the parrot was the whole quote: drop the quote marks too
        const a = text.slice(0, h.start).replace(/["“]\s*$/, '').trimEnd();
        text = a + (a ? ' ' : '') + after.replace(/^["”]\s*/, '');
      } else text = text.slice(0, h.start) + after;
      fixed.push({ from: h.text, to: '' });
    }
  }
  return { text, fixed, kept: false, found: hits.length };
}

// ---------------------------------------------------------------- the main entry
/**
 * opts: { chatId, mode: 'reply'|'swipe'|'continue'|'impersonate', speakerId?, messageId? }
 * send(event, data): SSE writer. Events: start, text, replace, done, error, note
 */
export async function generate(opts, send, signal) {
  const chat = chatRow(opts.chatId);
  if (!chat) throw new Error('chat not found');
  const members = membersOf(chat.id);
  if (!members.length) throw new Error('This chat has no characters.');
  const persona = personaOf(chat);
  const g = genSettings();
  const mode = opts.mode || 'reply';

  let target = null; // message being swiped / continued
  if (mode === 'swipe' || mode === 'continue') {
    target = one('SELECT * FROM messages WHERE id = ? AND chat_id = ?', Number(opts.messageId), chat.id);
    if (!target || target.role !== 'char') throw new Error('Pick a character message.');
  }
  const history = visibleHistory(chat.id, mode === 'swipe' ? target.id : Number.MAX_SAFE_INTEGER);
  const userSpeaker = mode === 'impersonate';
  let speaker;
  if (userSpeaker) speaker = members[0];
  else if (mode === 'swipe' && opts.speakerId) speaker = members.find((m) => m.id === Number(opts.speakerId)); // "someone else says it"
  if (!speaker && !userSpeaker && target) speaker = members.find((m) => m.id === target.character_id) || one('SELECT * FROM characters WHERE id = ?', target.character_id);
  else if (!speaker && !userSpeaker && opts.speakerId) speaker = members.find((m) => m.id === Number(opts.speakerId));
  if (!speaker) speaker = await pickSpeaker(chat, members, history);
  if (!speaker) throw new Error('No one to speak.');

  // a one-off model for this generation only (regenerate with another model)
  const model = String(opts.model || '').trim() || (userSpeaker ? modelFor(chat, null) : modelFor(chat, speaker));
  const instruction = String(opts.instruction || '').trim().slice(0, 600);
  const info = await modelInfo(model);
  const cap = capabilities(info);
  const asm = assemble({ chat, speaker, mode, history, persona, members, settings: g, modelContext: info.context, maxTokens: g.maxTokens,
    continueText: mode === 'continue' ? target.content : '', userSpeaker, instruction });
  let messages = asm.messages;
  if (mode === 'continue') {
    if (cap.prefill) messages = [...messages, { role: 'assistant', content: target.content }];
    else messages[messages.length - 1].content += `\n\n${speaker.name}'s reply so far:\n${target.content}`;
  }
  const lb = userSpeaker ? { bias: null, used: [], skipped: [] } : await logitBiasFor(model, asm.never, cap);
  const { body } = await buildBody({ model, messages, temperature: g.temperature, maxTokens: g.maxTokens, reasoning: g.reasoning, logitBias: lb.bias, stop: asm.stop, sessionId: `nexus-chat-${chat.id}` });
  saveInspection(chat.id, { at: now(), model, speaker: userSpeaker ? persona?.name : speaker.name, mode, instruction, body, blocks: asm.blocks, budget: asm.budget, logitBias: { used: lb.used, skipped: lb.skipped }, cap });

  const voice = userSpeaker ? (persona?.use_voice ? J(persona.voice, {}) : {}) : voiceOf(speaker);
  send('start', { speaker: userSpeaker ? { persona: true, id: persona?.id, name: persona?.name } : { id: speaker.id, name: speaker.name, avatar: speaker.avatar }, model, mode, messageId: target?.id || null });

  let raw = '';
  let usage = null; let finish = null;
  const seed = `${chat.id}:${history.length}:${mode}`;
  const shown = () => {
    const base = mode === 'continue' ? joinContinue(target.content, cutRunaway(raw, persona?.name)) : cutRunaway(raw, persona?.name);
    return voice.dialect?.rules?.length ? applyDialect(base, voice.dialect, { seed }).text : base;
  };
  let lastSent = 0;
  for await (const delta of streamChat(body, signal, (u, f) => { usage = u; finish = f; }, { chatId: chat.id, kind: userSpeaker ? 'impersonate' : mode })) {
    raw += delta;
    if (Date.now() - lastSent > 70) { send('text', { text: shown() }); lastSent = Date.now(); }
  }
  if (signal?.aborted) return null;
  const cost = recordSpend({ chatId: chat.id, kind: userSpeaker ? 'impersonate' : mode, model, usage, genId: usage?.genId });
  raw = userSpeaker ? cleanReply(raw, persona?.name, null) : cleanReply(raw, speaker.name, persona?.name);
  raw = macros(raw, { char: speaker.name, user: persona?.name || 'User' }); // models sometimes echo {{user}} from old text
  if (!raw.trim() && mode === 'continue') throw new Error(`${speaker.name} had nothing to add: the model treats that reply as finished. Use regenerate, or write your next line.`);
  if (!raw.trim()) throw new Error(finish === 'length' ? 'The model used its whole token budget thinking. Lower reasoning or raise the reply length.' : `Empty reply from ${model}${finish ? ` (finish: ${finish})` : ''}.`);
  let text = mode === 'continue' ? joinContinue(target.content, raw) : raw;
  let dialectInfo = null;
  if (voice.dialect?.rules?.length) { const d = applyDialect(text, voice.dialect, { seed }); text = d.text; dialectInfo = { applied: d.applied, opportunities: d.opportunities }; }
  send('text', { text });

  if (userSpeaker) { send('done', { impersonation: text, cost }); return null; }

  // banned-phrase pass: rewrite only the offending line
  const bannedRes = await enforceBanned({ chat, speaker, persona, text, never: voiceOf(speaker).never });
  if (bannedRes.fixed.length) { text = bannedRes.text; send('replace', { text, fixed: bannedRes.fixed }); }

  // echo pass: the character answers the user instead of parroting them (rarely allowed)
  const sceneNow = J(one('SELECT scene FROM chats WHERE id = ?', chat.id)?.scene, {});
  const echoGap = sceneNow.echoGap?.[speaker.id] || 0;
  const echoRes = mode === 'continue' ? { text, fixed: [], kept: false, found: 0 } : await enforceEcho({ chat, speaker, persona, text, userText: lastUserText(history), gap: echoGap });
  if (echoRes.fixed.length) { text = echoRes.text; send('replace', { text, fixed: echoRes.fixed, echo: true }); }

  const meta = { finish, usage: usage ? { prompt: usage.prompt_tokens, completion: usage.completion_tokens, reasoning: usage.completion_tokens_details?.reasoning_tokens || 0 } : null,
    dialect: dialectInfo, banned: bannedRes.fixed.length || bannedRes.failed.length ? { fixed: bannedRes.fixed, failed: bannedRes.failed } : null,
    logitBias: lb.used.length ? lb.used : null, lines: asm.lineIds, instruction: instruction || null,
    echo: echoRes.found ? { fixed: echoRes.fixed, kept: echoRes.kept } : null };
  let msgId;
  if (mode === 'swipe' || mode === 'continue') {
    const swipes = J(target.swipes, []);
    if (!swipes.length) swipes.push({ content: target.content, model: target.model, cost: target.cost, meta: J(target.meta, {}), character_id: target.character_id, name: target.name });
    for (const s of swipes) { if (s.character_id == null) { s.character_id = target.character_id; s.name = target.name; } }
    if (mode === 'swipe') swipes.push({ content: text, model, cost, meta, character_id: speaker.id, name: speaker.name });
    else swipes[target.swipe] = { ...(swipes[target.swipe] || {}), content: text, model, cost: (swipes[target.swipe]?.cost || 0) + cost, meta };
    const idx = mode === 'swipe' ? swipes.length - 1 : target.swipe;
    run('UPDATE messages SET content = ?, swipes = ?, swipe = ?, model = ?, cost = cost + ?, meta = ?, character_id = ?, name = ?, updated = ? WHERE id = ?',
      text, JSON.stringify(swipes), idx, model, cost, JSON.stringify(meta), speaker.id, speaker.name, now(), target.id);
    msgId = target.id;
  } else {
    const r = run('INSERT INTO messages(chat_id, role, character_id, name, content, model, cost, meta, created, updated) VALUES(?,?,?,?,?,?,?,?,?,?)',
      chat.id, 'char', speaker.id, speaker.name, text, model, cost, JSON.stringify(meta), now(), now());
    msgId = Number(r.lastInsertRowid);
  }
  // lorebook timers (sticky / cooldown) start with a saved reply; a continue extends one and starts nothing
  if (mode !== 'continue') recordLore(chat.id, asm.loreTurn, asm.loreStarted);
  // example-line rotation memory
  {
    const scene = J(one('SELECT scene FROM chats WHERE id = ?', chat.id)?.scene, {});
    if (asm.lineIds.length) {
      for (const id of asm.lineIds) run('UPDATE lines SET uses = uses + 1, last_used = ? WHERE id = ?', now(), id);
      scene.recentLines = scene.recentLines || {};
      scene.recentLines[speaker.id] = [...asm.lineIds, ...(scene.recentLines[speaker.id] || [])].slice(0, 12);
    }
    if (mode !== 'continue') { scene.echoGap = scene.echoGap || {}; scene.echoGap[speaker.id] = echoRes.kept ? 0 : echoGap + 1; }
    run('UPDATE chats SET scene = ? WHERE id = ?', JSON.stringify(scene), chat.id);
  }
  run('UPDATE chats SET updated = ? WHERE id = ?', now(), chat.id);
  const msg = messageOut(one('SELECT * FROM messages WHERE id = ?', msgId));
  send('done', { message: msg, cost, meter: speakerMeter(chat.id, speaker), spend: monthTotal() });
  if (asm.budget.historyDropped > 0) maybeSummarize(chat.id, asm.keptIds[0]).catch((e) => console.error('summary', e.message));
  return msgId;
}

export function joinContinue(a, b) {
  if (!b) return a;
  if (/\s$/.test(a) || /^\s/.test(b) || /^[,.;:!?'"’)\]—-]/.test(b)) return a + b;
  return a + ' ' + b;
}

// Strip a leading "Name:" the model may add, and anything after it starts writing the user's turn.
export function cleanReply(text, name, userName) {
  let t = cutRunaway(String(text || ''), userName).replace(/^\s+/, '');
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (name) t = t.replace(new RegExp(`^${esc(name)}\\s*:\\s*`, 'i'), '');
  if (userName) { const i = t.search(new RegExp(`\\n\\s*${esc(userName)}\\s*:`, 'i')); if (i > 0) t = t.slice(0, i); }
  return t.replace(/<\/?reply_notes>[\s\S]*$/i, '').trimEnd();
}

export function speakerMeter(chatId, speaker) {
  const texts = q('SELECT content FROM messages WHERE chat_id = ? AND character_id = ? AND role = ? AND hidden = 0 ORDER BY id DESC LIMIT 5', chatId, speaker.id, 'char').map((r) => r.content).reverse();
  if (!texts.length) return null;
  const p = voiceOf(speaker);
  p._corpus = q('SELECT text FROM lines WHERE character_id = ?', speaker.id).map((l) => l.text).join('\n');
  return { characterId: speaker.id, name: speaker.name, ...meter(texts, p) };
}

export function monthTotal() {
  const m = new Date().toISOString().slice(0, 7);
  return one('SELECT COALESCE(SUM(cost),0) AS c FROM spend WHERE month = ?', m).c;
}

// ---------------------------------------------------------------- inspector (last request per chat, in memory)
const inspections = new Map();
export function saveInspection(chatId, data) { inspections.set(ukey(chatId), data); if (inspections.size > 200) inspections.delete(inspections.keys().next().value); }
export const inspection = (chatId) => inspections.get(ukey(chatId)) || null;

// ---------------------------------------------------------------- summaries
const summarizing = new Set();
export async function maybeSummarize(chatId, firstKeptId, { force = false } = {}) {
  const sk = ukey(chatId);
  if (summarizing.has(sk)) return null;
  const chat = chatRow(chatId);
  if (!chat) return null;
  const upto = firstKeptId || Number.MAX_SAFE_INTEGER;
  const pending = q('SELECT * FROM messages WHERE chat_id = ? AND hidden = 0 AND id > ? AND id < ? ORDER BY id', chatId, chat.summary_upto, upto);
  if (!pending.length || (!force && pending.length < 6)) return null;
  summarizing.add(sk);
  try {
    const persona = personaOf(chat);
    const text = pending.map((m) => `${m.role === 'user' ? (persona?.name || 'User') : m.name}: ${m.content}`).join('\n\n').slice(-60000);
    const r = await complete({
      model: helperModel(chat), temperature: 0.3, maxTokens: 700,
      messages: [{ role: 'system', content: 'You keep the running summary of a roleplay so the story can continue after old messages leave the context. Write plain past-tense notes: events, decisions, promises, injuries, relationships, places, open threads. No commentary, no prose style, no quotes unless a line matters later. Max 250 words.' },
        { role: 'user', content: `${chat.summary ? `Summary so far:\n${chat.summary}\n\n` : ''}New messages to fold in:\n${text}\n\nReturn the full updated summary.` }],
    }, { chatId, kind: 'summary' });
    const summary = r.text.trim();
    if (summary) run('UPDATE chats SET summary = ?, summary_upto = ?, updated = ? WHERE id = ?', summary, pending[pending.length - 1].id, now(), chatId);
    return summary;
  } finally { summarizing.delete(sk); }
}

export { estimate, macros };

// ---------------------------------------------------------------- codex after a reply
/** Runs the codex pass for a finished reply according to the codex mode. Returns the result or null. */
export async function codexAfterReply(chatId, messageId) {
  const mode = genSettings().codexMode || 'every';
  if (mode === 'manual') return null;
  const chat = chatRow(chatId);
  if (!chat) return null;
  const scene = J(chat.scene, {});
  if (mode === 'batch') {
    const since = one('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND role = ? AND id > ?', chatId, 'char', scene.codexLast || 0).n;
    if (since < 4) return null;
  }
  const lookback = mode === 'batch' ? 10 : 2;
  const r = await extractCodex(chatId, { messageId, lookback, model: helperModel(chat) });
  const fresh = J(chatRow(chatId)?.scene, {});
  fresh.codexLast = messageId;
  run('UPDATE chats SET scene = ? WHERE id = ?', JSON.stringify(fresh), chatId);
  return r;
}
