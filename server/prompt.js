// Prompt assembly. The order of the stack IS the order sent; markers are filled at send time.
// Blocks are placed at the top (system), at a depth inside the history, or at the end (reply notes
// appended to the final user turn, the strongest position).
import { contentRule, contentNow, contentMode } from './content.js';
import { toneBlock, toneReminder } from './tone.js';
import { echoRule } from './voice/echo.js';
import { runawayStops } from './runaway.js';
import { q, one, J, getSetting } from './db.js';
import { activate } from './lore.js';
import { normalizeProfile, applyNudges } from './voice/profile.js';
import { compileVoiceBrief, targets } from './voice/bands.js';
import { pickLines, formatLines } from './voice/linebank.js';
import { cooldownState } from './voice/banned.js';
import { meter } from './voice/meter.js';
import { codexContext, worldBrief } from './codex.js';

export const MAIN_PROMPT = `You are {{char}} in an ongoing roleplay with {{user}}. Write only {{char}}'s next reply: what {{char}} does, says and notices.
{{user}} controls their own character. Never write {{user}}'s words, thoughts or actions. Address {{user}} by name or as "you", never as "the user".
Keep the story moving in small steps: react to what just happened, add one new thing (a want, an obstacle, a detail), and leave room for {{user}} to answer. Personality plays at full strength; no hedging disclaimers.

DIALOGUE
Speech is spontaneous talk between specific people, not narration in quote marks. Characters speak from mood, relationship and the moment; card traits shape word choice and priorities but are never announced to prove they exist. Shared context stays unsaid.
Most speech is ordinary: partial, plain, sometimes badly timed. People hesitate, interrupt, answer half a question, change the subject or let silence stand.
No exposition disguised as dialogue, no recapping what {{user}} just did or said, no explaining one's own subtext, no therapy-speak, no tidy emotional summaries.
Under strong emotion people get less articulate: fragments, deflection, an action instead of words.
At most one question per reply; a reply does not need to end by handing the turn over.`;

export const POST_PROMPT = `Write {{char}}'s next reply now, in {{char}}'s own voice as described in the reply notes. Do not speak or act for {{user}}.`;

export const NARRATION = {
  asterisk: 'Format: actions and narration in *asterisks*, spoken dialogue in "double quotes". Third person for {{char}}.',
  prose: 'Format: third person, past tense, plain prose; spoken dialogue in "double quotes". No asterisks.',
  second: 'Format: second person ("you") for {{user}}, present tense; spoken dialogue in "double quotes". No asterisks.',
};

export const DEFAULT_STACK = [
  { id: 'main', kind: 'text', label: 'Main prompt', place: 'top', enabled: true, content: MAIN_PROMPT },
  { id: 'narration', kind: 'marker', label: 'Narration style', place: 'top', enabled: true },
  { id: 'world', kind: 'marker', label: 'World setting', place: 'top', enabled: true },
  { id: 'persona', kind: 'marker', label: 'Your persona', place: 'top', enabled: true },
  { id: 'lore_before', kind: 'marker', label: 'Lore (before character)', place: 'top', enabled: true },
  { id: 'character', kind: 'marker', label: 'Speaking character', place: 'top', enabled: true },
  { id: 'cast', kind: 'marker', label: 'Cast (group chats)', place: 'top', enabled: true },
  { id: 'lore_after', kind: 'marker', label: 'Lore (after character)', place: 'top', enabled: true },
  { id: 'memory', kind: 'marker', label: 'Summary & memory notes', place: 'top', enabled: true },
  { id: 'codex', kind: 'marker', label: 'Story codex & recent events', place: 'top', enabled: true },
  { id: 'history', kind: 'marker', label: 'Chat history', place: 'history', enabled: true },
  { id: 'lore_depth', kind: 'marker', label: 'Lore (at depth)', place: 'depth', depth: 4, enabled: true },
  { id: 'scene', kind: 'marker', label: 'Scene note', place: 'depth', depth: 2, enabled: true },
  { id: 'voice', kind: 'marker', label: 'Voice brief & example lines', place: 'end', enabled: true },
  { id: 'post', kind: 'text', label: 'Post-history instructions', place: 'end', enabled: true, content: POST_PROMPT },
];

export const BLOCK_HELP = {
  main: 'Standing instructions for every chat.',
  narration: "The chat's narration style (asterisks, prose, second person).",
  persona: 'Who you are playing (the chat persona).',
  lore_before: 'Lorebook entries positioned before the character.',
  character: "The speaking character's description, personality, scenario and card notes.",
  cast: 'In group chats: the other characters, observable traits only.',
  lore_after: 'Lorebook entries positioned after the character.',
  memory: "The chat's auto summary and your memory notes.",
  world: "The chat's world: its name, theme and setting description (edit on the Worlds page).",
  codex: "Codex entries (people, places, objects, concepts, factions) mentioned in recent messages, from this chat and its world, plus the chat's latest events.",
  history: 'The conversation itself (trimmed to fit the context).',
  lore_depth: 'Lorebook entries set to a depth.',
  scene: 'The scene mood/note from the chat header, a few messages from the end.',
  voice: "The speaker's voice brief, signature phrases on cooldown, never/always lists, example lines and drift reminders.",
  post: 'Read last. Keep it short.',
};

export function getStack() {
  const saved = getSetting('stack', null);
  if (!Array.isArray(saved) || !saved.length) return DEFAULT_STACK.map((b) => ({ ...b }));
  // markers introduced after the user saved their stack go in at their default spot, switched on
  const out = saved.map((b) => ({ ...b }));
  DEFAULT_STACK.forEach((d, i) => {
    if (out.some((b) => b.id === d.id)) return;
    const prev = DEFAULT_STACK.slice(0, i).reverse().find((x) => out.some((b) => b.id === x.id));
    const at = prev ? out.findIndex((b) => b.id === prev.id) + 1 : 0;
    out.splice(at, 0, { ...d });
  });
  return out;
}

export const estimate = (s) => Math.ceil(String(s || '').length / 3.6);

// Blocks whose text changes between turns (moved after the history when cacheFriendly is on).
export const DYNAMIC_BLOCKS = new Set(['lore_before', 'lore_after', 'lore', 'codex']);

/**
 * The newest messages that fit in `room` tokens (at least 2). When older messages must go, the cut is
 * rounded to a multiple of `step` messages so the first kept message stays the same for several turns:
 * a stable start keeps the prompt cache valid instead of missing on every turn.
 */
export function fitHistory(history, room, { step = 8 } = {}) {
  let used = 0; let start = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    const t = estimate(history[i].content) + 4;
    if (used + t > room && history.length - i > 2) break;
    used += t; start = i;
  }
  if (start > 0) start = Math.min(history.length - 2, Math.ceil(start / step) * step);
  return history.slice(Math.max(0, start));
}

export function macros(text, { char, user }) {
  return String(text || '')
    .replace(/\{\{char\}\}|<BOT>/gi, char || 'Character')
    .replace(/\{\{user\}\}|<USER>/gi, user || 'User')
    .replace(/\{\{original\}\}/gi, '');
}

const charRow = (id) => one('SELECT * FROM characters WHERE id = ?', id);

export function voiceOf(row) { return normalizeProfile(J(row?.voice, {})); }

export function cardBlock(c, names) {
  const parts = [`<character name="${c.name}">`];
  if (c.description) parts.push(macros(c.description, names));
  if (c.personality) parts.push(`Personality: ${macros(c.personality, names)}`);
  if (c.scenario) parts.push(`Scenario: ${macros(c.scenario, names)}`);
  if (c.system_prompt) parts.push(`Notes for playing ${c.name}: ${macros(c.system_prompt.replace(/\{\{original\}\}/gi, ''), names)}`);
  parts.push('</character>');
  return parts.join('\n');
}

export const castNote = (c) => (c.cast_note || String(c.description || '').split(/(?<=[.!?])\s+/).slice(0, 2).join(' ')).slice(0, 400);

// The recent replies of one character (plain text, oldest first)
export function recentBy(chatId, characterId, n = 5, beforeId = Infinity) {
  return q('SELECT content FROM messages WHERE chat_id = ? AND character_id = ? AND role = ? AND hidden = 0 AND id < ? ORDER BY id DESC LIMIT ?',
    chatId, characterId, 'char', beforeId === Infinity ? Number.MAX_SAFE_INTEGER : beforeId, n).map((r) => r.content).reverse();
}

// Drift reminders: one line per out-of-band meter feature, from the speaker's last replies.
function driftLines(m, name) {
  const out = [];
  for (const o of (m?.out || []).slice(0, 3)) {
    const [lo, hi] = o.target;
    const fmt = (v) => (o.key.endsWith('Rate') || o.key.endsWith('Share') ? `${Math.round(v * 100)}%` : Math.round(v * 10) / 10);
    out.push(`${o.label}: recent replies ran ${o.direction === 'high' ? 'high' : 'low'} (${fmt(o.value)}); ${name}'s usual range is ${fmt(lo)}–${fmt(hi)}.`);
  }
  for (const s of (m?.signatureOveruse || []).slice(0, 2)) out.push(`"${s.phrase}" came up ${s.count} times recently; leave it out this time.`);
  return out;
}

// Build the voice block for a speaker (character or persona)
export function voiceBlock({ name, profile, nudges, mood, lines, recentTexts, query, recentLineIds = [], drift = true, mesExample = '', k = 4, userName = null }) {
  const p = normalizeProfile({ ...profile, sliders: applyNudges(normalizeProfile(profile).sliders, nudges || {}) });
  // p carries the nudged sliders already, so the brief gets no nudges a second time
  const parts = [`<voice name="${name}">`, compileVoiceBrief(p, { name, mood })];
  const cds = cooldownState(p.signatures, recentTexts || []);
  const allowed = cds.filter((s) => s.allowed).map((s) => `"${s.phrase}"`);
  if (allowed.length) parts.push(`Signature phrases ${name} may use (at most one, only if it fits naturally): ${allowed.join(', ')}.`);
  if (p.never.length) parts.push(`${name} never says: ${p.never.map((x) => `"${x}"`).join(', ')}.`);
  if (userName) { const er = echoRule(p.echo, name, userName); if (er) parts.push(er); }
  let chosen = [];
  if (lines?.length) {
    chosen = pickLines(lines, { query, mood, recentIds: recentLineIds, k });
    if (chosen.length) parts.push(formatLines(chosen, name));
  } else if (mesExample) {
    const ex = mesExample.split(/<START>/i).map((s) => s.trim()).filter(Boolean).slice(0, 2).join('\n\n');
    if (ex) parts.push(`How ${name} sounds (examples; match the voice, never reuse the wording):\n${ex}`);
  }
  let m = null;
  if (drift && recentTexts?.length >= 2) {
    m = meter(recentTexts, p);
    const d = driftLines(m, name);
    if (d.length) parts.push('Lately: ' + d.join(' '));
  }
  parts.push('</voice>');
  return { text: parts.join('\n'), lineIds: chosen.map((l) => l.id), meter: m, targets: targets(p) };
}

function roleFor(rawMsg, speakerId, isGroup, names) {
  const msg = { ...rawMsg, content: macros(rawMsg.content, { char: rawMsg.name || names.char, user: names.user }) };
  if (msg.role === 'char' && msg.character_id === speakerId) return { role: 'assistant', content: msg.content };
  if (msg.role === 'char') return { role: 'user', content: `${msg.name}: ${msg.content}` };
  if (msg.role === 'system') return { role: 'user', content: `[${msg.content}]` };
  return { role: 'user', content: isGroup ? `${msg.name || names.user}: ${msg.content}` : msg.content };
}

export function mergeRoles(msgs) {
  const out = [];
  for (const m of msgs) {
    const last = out[out.length - 1];
    if (last && last.role === m.role && m.role !== 'system') last.content += '\n\n' + m.content;
    else out.push({ ...m });
  }
  return out;
}

/**
 * assemble({ chat, speaker (character row) | personaSpeaker, mode: 'reply'|'continue'|'impersonate', pending user text? })
 * Returns { messages, blocks, budget, lineIds, meter, logitWords, stop }
 */
export function assemble({ chat, speaker, mode = 'reply', history, persona, members, settings, modelContext, maxTokens, continueText = '', userSpeaker = false, instruction = '' }) {
  const stack = getStack();
  const names = { char: speaker.name, user: persona?.name || 'User' };
  const isGroup = members.length > 1;
  const contextLimit = Math.max(4096, Math.min(modelContext || 32768, settings.maxContext || 32000));
  const budget = contextLimit - (maxTokens || 700) - 300;
  const scene = J(chat.scene, {});
  const blocks = [];
  const top = []; const end = []; const depth = [];

  // lore: scan the last messages (all books' scan depth handled inside)
  const texts = history.slice(-10).map((m) => m.content);
  const lore = activate({ chatId: chat.id, characterIds: members.map((m) => m.id), texts, seed: `${chat.id}:${history.length}`,
    budgetTokens: Math.floor(contextLimit * 0.25), estimate, turn: history.length });
  const loreText = (arr) => arr.map((e) => macros(e.content, names)).join('\n\n');

  // voice
  let voice = null;
  if (userSpeaker) {
    if (persona?.use_voice) {
      voice = voiceBlock({ name: persona.name, profile: J(persona.voice, {}), mood: scene.mood, lines: q('SELECT * FROM lines WHERE persona_id = ?', persona.id).map((l) => ({ ...l, moods: J(l.moods, []) })),
        recentTexts: history.filter((m) => m.role === 'user').slice(-5).map((m) => m.content), query: history.slice(-1)[0]?.content || '', drift: settings.drift !== false });
    }
  } else {
    const lines = q('SELECT * FROM lines WHERE character_id = ?', speaker.id).map((l) => ({ ...l, moods: J(l.moods, []) }));
    const recentLineIds = J(chat.scene, {}).recentLines?.[speaker.id] || [];
    voice = voiceBlock({ name: speaker.name, profile: J(speaker.voice, {}), nudges: scene.nudges?.[speaker.id], mood: scene.mood, lines,
      recentTexts: history.filter((m) => m.role === 'char' && m.character_id === speaker.id).slice(-5).map((m) => m.content),
      query: history.filter((m) => m.role !== 'char' || m.character_id !== speaker.id).slice(-2).map((m) => m.content).join(' '),
      recentLineIds, drift: settings.drift !== false, mesExample: speaker.mes_example, userName: names.user });
  }

  let codexIds = [];
  const fill = (b) => {
    if (b.id === 'main') {
      const base = userSpeaker ? macros(`You write the next message for {{user}}, the human's own character in this roleplay with ${members.map((c) => c.name).join(' and ')}. Write only what {{user}} says and does, in the same style and length as {{user}}'s earlier messages (usually short). Never write lines or actions for ${members.map((c) => c.name).join(' or ')}.`, names) : macros(b.content || '', names);
      return [base, contentRule(contentMode(settings))].filter(Boolean).join('\n\n');
    }
    switch (b.id) {
      case 'narration': return macros(NARRATION[chat.narration] || NARRATION.asterisk, names);
      case 'persona': return persona?.description ? `<user name="${names.user}">\n${macros(persona.description, names)}\n</user>` : '';
      case 'lore_before': return lore.before_char.length ? `<lore>\n${loreText(lore.before_char)}\n</lore>` : '';
      case 'lore_after': return lore.after_char.length ? `<lore>\n${loreText(lore.after_char)}\n</lore>` : '';
      case 'character':
        if (userSpeaker) return members.map((c) => cardBlock(c, { ...names, char: c.name })).join('\n\n');
        return cardBlock(speaker, names);
      case 'cast': {
        const others = members.filter((c) => c.id !== speaker.id);
        if (!others.length || userSpeaker) return '';
        return `Also in the scene (what ${speaker.name} can see; ${speaker.name} only knows what was said in front of them):\n` + others.map((c) => `- ${c.name}: ${castNote(c)}`).join('\n');
      }
      case 'memory': {
        const p = [];
        if (chat.summary) p.push(`Story so far:\n${chat.summary}`);
        if (chat.memory) p.push(`Memory notes:\n${chat.memory}`);
        return p.length ? `<memory>\n${p.join('\n\n')}\n</memory>` : '';
      }
      case 'world': return macros(worldBrief(chat), names);
      case 'codex': {
        const cx = codexContext(chat.id, history.slice(-8).map((m) => m.content), { budgetTokens: Math.floor(contextLimit * 0.12), estimate });
        codexIds = cx.ids;
        return cx.text ? macros(cx.text, names) : '';
      }
      case 'scene': {
        const p = [];
        if (scene.mood) p.push(`Mood: ${scene.mood}`);
        if (scene.note) p.push(macros(scene.note, names));
        const tb = toneBlock(scene.tone, scene.toneDrift);
        return [p.length ? `Scene note: ${p.join('. ')}` : '', tb].filter(Boolean).join('\n');
      }
      case 'lore_depth': return lore.depth.length ? loreText(lore.depth) : '';
      case 'voice': return macros(voice?.text || '', names);
      case 'post': {
        let t = macros(b.content || '', names);
        if (!userSpeaker && speaker.post_history) t = (t ? t + '\n' : '') + macros(speaker.post_history, names);
        if (userSpeaker) t = `Write ${names.user}'s next message (the human's character) in first person as ${names.user} would. Only ${names.user}'s words and actions.`;
        const tr = toneReminder(scene.tone);
        if (tr) t = (t ? t + '\n' : '') + tr;
        return t;
      }
      default: return b.kind === 'text' ? macros(b.content || '', names) : '';
    }
  };

  for (const b of stack) {
    if (!b.enabled || b.id === 'history') continue;
    const text = fill(b).trim();
    if (!text) continue;
    // cache-friendly order: blocks that change from turn to turn go after the history, so the prompt
    // prefix (system + older messages) stays identical and the provider bills it at the cache-read rate
    const place = settings.cacheFriendly !== false && DYNAMIC_BLOCKS.has(b.id) ? 'end' : b.place;
    const entry = { id: b.id, label: b.label, place, depth: b.depth, tokens: estimate(text), text };
    blocks.push(entry);
    if (place === 'end') end.push(entry); else if (place === 'depth') depth.push(entry); else top.push(entry);
  }

  // history within budget
  const fixed = blocks.reduce((s, b) => s + b.tokens, 0);
  let room = budget - fixed;
  const histEnabled = stack.find((b) => b.id === 'history')?.enabled !== false;
  const kept = histEnabled ? fitHistory(history, room) : [];
  const dropped = history.length - kept.length;

  // assemble
  let msgs = [{ role: 'system', content: top.map((b) => b.text).join('\n\n') }];
  // impersonation: the human's own past messages are the assistant side, every character is the other side
  const hist = userSpeaker
    ? kept.map((m) => (m.role === 'user' ? { role: 'assistant', content: m.content } : { role: 'user', content: m.role === 'char' ? `${m.name}: ${m.content}` : `[${m.content}]` }))
    : kept.map((m) => roleFor(m, speaker.id, isGroup, names));
  // depth injections: insert d messages from the end, as bracketed user notes (portable across providers)
  for (const d of depth.sort((a, b) => (b.depth || 0) - (a.depth || 0))) {
    const at = Math.max(0, hist.length - (d.depth || 0));
    hist.splice(at, 0, { role: 'user', content: `[${d.text}]` });
  }
  msgs.push(...hist);
  msgs = mergeRoles(msgs);

  let notes = end.map((b) => b.text).join('\n\n');
  const cNow = contentNow(contentMode(settings), history.slice(-4).map((m) => m.content));
  if (cNow) { notes = notes ? `${notes}\n\n${cNow}` : cNow; blocks.push({ id: 'content_now', label: 'Adult content (this scene)', place: 'end', tokens: estimate(cNow), text: cNow }); }
  if (instruction) {
    const dir = `Direction for this reply only (from the person playing ${names.user}): ${instruction}. Keep ${userSpeaker ? names.user : names.char}'s voice.`;
    notes = notes ? `${notes}\n\n${dir}` : dir;
    blocks.push({ id: 'direction', label: 'One-off direction', place: 'end', tokens: estimate(dir), text: dir });
  }
  const last = msgs[msgs.length - 1];
  let prefill = '';
  if (mode === 'continue' && continueText) {
    // continue: the reply so far is the trailing assistant turn when allowed, else quoted in the notes
    const instr = `[Continue ${names.char}'s last reply from exactly where it stops. Do not repeat what is already written.]`;
    if (last.role === 'assistant' && last.content.endsWith(continueText)) msgs.pop();
    msgs.push({ role: 'user', content: notes ? `${instr}\n\n<reply_notes>\n${notes}\n</reply_notes>` : instr });
    prefill = continueText;
  } else if (last.role === 'user' && msgs.length > 1) {
    if (notes) last.content += `\n\n<reply_notes>\n${notes}\n</reply_notes>`;
  } else {
    const cue = userSpeaker ? `[Write ${names.user}'s next message.]` : `[${names.char} speaks next.]`;
    msgs.push({ role: 'user', content: notes ? `${cue}\n\n<reply_notes>\n${notes}\n</reply_notes>` : cue });
  }

  const used = msgs.reduce((s, m) => s + estimate(m.content) + 4, 0);
  const never = userSpeaker ? [] : voiceOf(speaker).never;
  return {
    messages: msgs, prefill, blocks: blocks.map(({ text, ...b }) => ({ ...b, preview: text.slice(0, 400) })),
    budget: { context: contextLimit, used, historyKept: kept.length, historyDropped: dropped, lore: lore.list.map((e) => ({ id: e.id, book: e.book, comment: e.comment || J(e.keys, [])[0] || '', why: e.why })), loreDropped: lore.dropped },
    loreTurn: lore.turn, loreStarted: lore.started,
    keptIds: kept.map((m) => m.id), lineIds: voice?.lineIds || [], codexIds, meter: voice?.meter || null, never,
    stop: runawayStops(names.user, members.filter((c) => c.id !== speaker.id).map((c) => c.name)),
  };
}
