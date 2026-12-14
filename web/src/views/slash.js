// Slash commands in the chat composer, like SillyTavern's: type / for the list (Tab or a click completes,
// Enter runs, Esc closes), /help lists everything, "//text" sends a message that starts with a slash.
// HOUSE RULE (DESIGN.md): every new feature adds its command here in the same change, with a /help line.
//
// Each command: { name, aliases, args, help, group, when?(x), run(args, x) }. `x` is the chat context from
// chat.js (slashCtx): the open chat, its members, and the composer's own actions (run, impersonate, dialogs).
// run() may return { restore: true } to put the typed text back (e.g. after a usage error it handled itself).
import { get, post, patch } from '../api.js';
import { h, clear, icon, toast, modal } from '../dom.js';
import { S } from '../state.js';
import { refresh, navigate, renderTopbar } from '../main.js';
import { parseSlash, findCommand, matchCommands, findPerson, splitName } from '../slashcore.js';
import { openViewer } from './viewer.js';
import { openInspector } from './inspector.js';
import { pickModel, loadModels, shortModel } from './models.js';

const need = (a, usage) => { if (!a) throw new Error(`Usage: ${usage}`); };
const names = (people) => people.map((p) => p.name.split(/\s+/)[0]).join(', ');
const who = (a, x, usage) => {
  const p = findPerson(a, x.members);
  if (!p) throw new Error(a ? `No “${a}” in this chat (${names(x.members)}).` : `Usage: ${usage}`);
  return p;
};
const lastChar = (x) => [...x.chat.messages].reverse().find((m) => m.role === 'char');
const sceneSet = async (x, part, label) => {
  const r = await patch(`/api/chats/${x.chat.id}`, { scene: part });
  S.chat.scene = r.scene;
  x.refreshPanel();
  toast(label);
};
const offWord = (a) => /^(off|clear|none|reset|-)$/i.test(a);

export const COMMANDS = [
  // ---- chat
  { name: 'help', aliases: ['?', 'commands'], args: '[command]', group: 'Chat', help: 'List the commands, or explain one',
    run: (a) => helpDialog(a) },
  { name: 'sys', aliases: ['note', 'narrator'], args: '<text>', group: 'Chat', help: 'Narrator note everyone reads (no reply)',
    run: async (a, x) => { need(a, '/sys The rain stops. Somewhere a bell rings.'); x.add(await post(`/api/chats/${x.chat.id}/messages`, { role: 'system', content: a })); } },
  { name: 'as', aliases: ['sendas'], args: '<name> <text>', group: 'Chat', help: 'Post a line as a character (no generation)',
    run: async (a, x) => {
      need(a, '/as <name> <what they say or do>');
      const { who: p, rest } = splitName(a, x.members);
      if (!p) throw new Error(`Start with a name from this chat: ${names(x.members)}.`);
      need(rest, `/as ${p.name.split(/\s+/)[0]} <what they say or do>`);
      x.add(await post(`/api/chats/${x.chat.id}/messages`, { role: 'char', character_id: p.id, content: rest }));
    } },
  { name: 'go', aliases: ['trigger', 'next'], args: '[name]', group: 'Chat', help: 'Someone speaks now, without a message from you',
    run: async (a, x) => { if (x.isStory || !a) return x.run({ mode: 'reply', speakerId: x.isStory ? null : x.speaker() }); await x.run({ mode: 'reply', speakerId: who(a, x).id }); } },
  { name: 'continue', aliases: ['cont'], group: 'Chat', help: 'Continue the last reply',
    run: async (a, x) => { const m = lastChar(x); if (!m) throw new Error('No reply to continue yet.'); await x.run({ mode: 'continue', messageId: m.id }); } },
  { name: 'regen', aliases: ['retry', 'swipe', 'reroll'], args: '[direction]', group: 'Chat', help: 'New version of the last reply, optionally with a direction',
    run: async (a, x) => { const m = lastChar(x); if (!m) throw new Error('No reply to regenerate yet.'); await x.run({ mode: 'swipe', messageId: m.id, ...(a ? { instruction: a } : {}) }); } },
  { name: 'impersonate', aliases: ['imp'], group: 'Chat', help: 'Write your next line for you (in your persona’s voice)',
    run: async (a, x) => { await x.impersonate(); } },
  { name: 'describe', aliases: ['desc', 'look'], args: '[scene | people | place | anything]', group: 'Chat', help: 'Describe the scene, the people, the place, or something specific',
    run: async (a, x) => { await x.run({ mode: 'describe', focus: !a ? 'scene' : /^(scene|people|place)$/i.test(a) ? a.toLowerCase() : a }); } },
  { name: 'direct', aliases: ['steer'], args: '<what happens>', group: 'Chat', help: 'Steer the next reply without acting (“skip to nightfall”)',
    run: async (a, x) => { need(a, '/direct skip to nightfall'); await x.run({ mode: 'reply', instruction: a, speakerId: x.isStory ? null : x.speaker() }); } },
  { name: 'roll', aliases: ['r', 'dice'], args: '<dice> [what for]', group: 'Chat', help: 'Roll real dice: 2d6+1, d20, 4d6kh3 (characters read the result)',
    run: async (a, x) => { need(a, '/roll 2d6+1 lockpicking'); x.add(await post(`/api/chats/${x.chat.id}/roll`, { args: a })); } },

  // ---- scene & memory
  { name: 'scene', args: '[text | off]', group: 'Scene & memory', help: 'Set the scene note (no text: open the Scene panel)',
    run: async (a, x) => { if (!a) return x.panel('scene'); await sceneSet(x, { note: offWord(a) ? '' : a }, offWord(a) ? 'Scene note cleared.' : 'Scene note set.'); } },
  { name: 'mood', args: '[words | off]', group: 'Scene & memory', help: 'Set the mood (also steers which example lines are picked)',
    run: async (a, x) => { if (!a) return x.panel('scene'); await sceneSet(x, { mood: offWord(a) ? '' : a }, offWord(a) ? 'Mood cleared.' : `Mood: ${a}.`); } },
  { name: 'tone', args: '[preset | your words | off]', group: 'Scene & memory', help: 'Tone of the chat: comedic, cozy, dark… or your own words',
    run: async (a, x) => {
      if (!a) return x.panel('scene');
      if (offWord(a)) return sceneSet(x, { tone: null }, 'Tone cleared.');
      const pre = (S.tones || []).find((t) => t.id === a.toLowerCase() || t.label.toLowerCase().startsWith(a.toLowerCase()));
      await sceneSet(x, { tone: pre ? { preset: pre.id, strength: x.chat.scene?.tone?.strength || 'firm' } : { custom: a, strength: x.chat.scene?.tone?.strength || 'firm' } }, `Tone: ${pre ? pre.label : a}.`);
    } },
  { name: 'remember', aliases: ['mem', 'memo'], args: '<fact>', group: 'Scene & memory', help: 'Add a line to the memory notes (sent with every reply)',
    run: async (a, x) => {
      need(a, '/remember Kiki promised to fix the boat by Friday');
      const r = await patch(`/api/chats/${x.chat.id}`, { memory: (x.chat.memory ? x.chat.memory.replace(/\s+$/, '') + '\n' : '') + a });
      S.chat.memory = r.memory; x.refreshPanel(); toast('Added to the memory notes.');
    } },
  { name: 'summarize', aliases: ['sum'], group: 'Scene & memory', help: 'Fold the whole chat into the summary now',
    run: async (a, x) => { toast('Summarizing…'); const r = await post(`/api/chats/${x.chat.id}/summarize`); S.chat.summary = r.summary; x.refreshPanel(); toast('Summary updated.'); } },

  // ---- cast & pictures
  { name: 'pic', aliases: ['pics', 'pictures', 'gallery'], args: '[name]', group: 'Cast & pictures', help: 'Open someone’s pictures beside the chat',
    run: async (a, x) => {
      const p = a ? (findPerson(a, x.members) || findPerson(a, S.characters)) : x.members.length === 1 ? x.members[0] : null;
      if (!p) throw new Error(a ? `No character called “${a}”.` : `Whose pictures? /pic ${x.members[0]?.name.split(/\s+/)[0] || '<name>'}`);
      await openViewer(S.characters.find((c) => c.id === p.id) || p);
    } },
  { name: 'voice', aliases: ['advisor'], args: '[name] [: what to change]', group: 'Cast & pictures', help: 'Open the voice editor; with a request, ask the voice advisor',
    run: async (a, x) => {
      let { who: p, rest } = splitName(a, x.members);
      if (!p) ({ who: p, rest } = splitName(a, S.characters));
      if (!p && x.members.length === 1) { p = x.members[0]; rest = a; }
      if (!p) throw new Error(`Whose voice? /voice ${x.members[0]?.name.split(/\s+/)[0] || '<name>'}: make her drier`);
      const request = rest.replace(/^[\s:,-]+/, '').trim();
      if (request) sessionStorage.setItem('nexus:advisor', JSON.stringify({ id: p.id, text: request }));
      navigate(`#/ch/${p.id}/voice`);
    } },
  { name: 'persona', aliases: ['me'], args: '[name]', group: 'Cast & pictures', help: 'Who you play as in this chat',
    run: async (a, x) => {
      if (!a) return x.personaDialog();
      const p = findPerson(a, S.personas);
      if (!p) throw new Error(`No persona “${a}” (${S.personas.map((y) => y.name).join(', ') || 'none yet'}).`);
      S.chat = await patch(`/api/chats/${x.chat.id}`, { persona_id: p.id }); x.redraw(); toast(`You play as ${p.name}.`);
    } },
  { name: 'mute', args: '<name>', group: 'Cast & pictures', when: (x) => x.isGroup || x.isStory, help: 'Keep a character quiet in this chat',
    run: async (a, x) => { const p = who(a, x, '/mute <name>'); S.chat = await patch(`/api/chats/${x.chat.id}/members/${p.id}`, { muted: true }); x.redraw(); toast(`${p.name} is muted.`); } },
  { name: 'unmute', args: '<name>', group: 'Cast & pictures', when: (x) => x.isGroup || x.isStory, help: 'Let a muted character speak again',
    run: async (a, x) => { const p = who(a, x, '/unmute <name>'); S.chat = await patch(`/api/chats/${x.chat.id}/members/${p.id}`, { muted: false }); x.redraw(); toast(`${p.name} can speak again.`); } },

  // ---- chat settings
  { name: 'model', args: '[name | default]', group: 'Chat settings', help: 'Model for this chat (no name: open the picker)',
    run: async (a, x) => {
      let v;
      if (!a) { v = await pickModel({ current: x.chat.model, allowEmpty: true, emptyLabel: `Use the default (${shortModel(S.settings.gen?.defaultModel)})`, title: 'Model for this chat' }); if (v === null) return; }
      else if (offWord(a) || /^default$/i.test(a)) v = '';
      else {
        const list = await loadModels(); const q = a.toLowerCase();
        const m = list.find((y) => y.id.toLowerCase() === q) || list.find((y) => y.id.toLowerCase().endsWith('/' + q)) || list.find((y) => y.id.toLowerCase().includes(q) || (y.name || '').toLowerCase().includes(q));
        if (!m) throw new Error(`No model matching “${a}”. /model without a name opens the picker.`);
        v = m.id;
      }
      S.chat = await patch(`/api/chats/${x.chat.id}`, { model: v }); renderTopbar(); toast(`This chat now uses ${shortModel(v || S.settings.gen?.defaultModel)}.`);
    } },
  { name: 'narration', args: '[asterisk | prose | second]', group: 'Chat settings', when: (x) => !x.isStory, help: 'Narration style: *actions*, prose, or second person',
    run: async (a, x) => {
      if (!a) return x.narrationDialog();
      const v = /^(ast|star|act|\*)/i.test(a) ? 'asterisk' : /^(pro|third|past)/i.test(a) ? 'prose' : /^(sec|2|you)/i.test(a) ? 'second' : null;
      if (!v) throw new Error('Pick asterisk, prose or second.');
      S.chat = await patch(`/api/chats/${x.chat.id}`, { narration: v }); toast(`Narration: ${v}.`);
    } },
  { name: 'title', aliases: ['rename'], args: '<new title>', group: 'Chat settings', help: 'Rename this chat',
    run: async (a, x) => { need(a, '/title The lighthouse job'); S.chat = await patch(`/api/chats/${x.chat.id}`, { title: a }); await refresh(); renderTopbar(); toast('Renamed.'); } },
  { name: 'fork', aliases: ['branch'], group: 'Chat settings', help: 'Copy this chat up to the last message into a new chat',
    run: async (a, x) => {
      const last = x.chat.messages[x.chat.messages.length - 1];
      if (!last) throw new Error('Nothing to fork yet.');
      const r = await post(`/api/chats/${x.chat.id}/fork`, { message_id: last.id }); await refresh(); navigate(`#/c/${r.id}`); toast('Forked. The original chat is untouched.');
    } },
  { name: 'panel', args: '<scene | memory | meter | story | off>', group: 'Chat settings', help: 'Open a side panel',
    run: async (a, x) => {
      const k = /^sc/i.test(a) ? 'scene' : /^mem/i.test(a) ? 'memory' : /^met/i.test(a) ? 'meter' : /^(st|cod)/i.test(a) ? 'story' : offWord(a) || /^clo/i.test(a) ? null : undefined;
      if (k === undefined) throw new Error('Usage: /panel scene | memory | meter | story | off');
      x.panel(k);
    } },
  { name: 'inspect', group: 'Chat settings', help: 'Show the last request exactly as the model saw it',
    run: async (a, x) => { openInspector(x.chat.id, x.members); } },

  // ---- lore
  { name: 'lore', aliases: ['wi'], args: '[test <text>]', group: 'Lore', help: 'What lore the next reply gets, and why; timers; “test” tries a line',
    run: async (a, x) => {
      const t = a.match(/^test\s+([\s\S]+)/i)?.[1] || '';
      if (a && !t) throw new Error('Usage: /lore  or  /lore test <a line to try>');
      const r = await get(`/api/chats/${x.chat.id}/lore${t ? `?text=${encodeURIComponent(t)}` : ''}`);
      loreDialog(r, t);
    } },
];

const GROUPS = ['Chat', 'Scene & memory', 'Cast & pictures', 'Chat settings', 'Lore'];

/** Run "/name args" in chat context x. Returns { restore: true } when the typed text should come back. */
export async function runSlash(text, x) {
  const p = parseSlash(text);
  if (!p) return null;
  const cmd = findCommand(COMMANDS, p.name);
  if (!cmd || (cmd.when && !cmd.when(x))) {
    toast(cmd ? `/${cmd.name} doesn’t apply in this chat.` : `No command /${p.name}. Type /help for the list (or //text to send a slash).`, 'warn');
    return { restore: true };
  }
  try { return (await cmd.run(p.args, x)) || {}; }
  catch (e) { toast(e.message, 'error'); return { restore: true }; }
}

/** The popup under the composer: commands matching what is typed after "/". getCtx() gives the chat context. */
export function attachSlash(input, getCtx) {
  let pop = null; let items = []; let sel = 0;
  const close = () => { pop?.remove(); pop = null; };
  const token = () => {
    const v = input.value;
    if (!v.startsWith('/') || v.startsWith('//')) return null;
    const name = v.match(/^\/(\S*)/)[1];
    return input.selectionStart <= name.length + 1 ? name : null;
  };
  const complete = (c) => {
    const rest = input.value.replace(/^\/\S*\s?/, '');
    input.value = `/${c.name} ${rest}`;
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event('input'));
    input.focus();
  };
  const draw = () => {
    const t = token();
    if (t === null) return close();
    items = matchCommands(COMMANDS, t, getCtx()).slice(0, 9);
    if (!items.length) return close();
    sel = Math.min(sel, items.length - 1);
    if (!pop) { pop = h('div.slash.slash-cmds', { role: 'listbox' }); document.body.append(pop); }
    clear(pop).append(...items.map((c, i) => h('div.slash-item' + (i === sel ? '.on' : ''), { role: 'option', on: { mousedown: (e) => { e.preventDefault(); complete(c); } } },
      h('span.sc-name', h('b', `/${c.name}`), c.args ? h('i', ` ${c.args}`) : null), h('span.sc-help', c.help))),
    h('div.slash-foot', 'Tab completes · Enter runs · /help lists all'));
    const r = input.getBoundingClientRect();
    Object.assign(pop.style, { left: `${Math.round(r.left)}px`, bottom: `${Math.round(innerHeight - r.top + 8)}px`, width: `${Math.round(Math.min(Math.max(r.width, 320), 520))}px` });
  };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('click', draw);
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('keydown', (e) => {
    if (!pop) return;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.key === 'ArrowDown') { stop(); sel = (sel + 1) % items.length; draw(); }
    else if (e.key === 'ArrowUp') { stop(); sel = (sel - 1 + items.length) % items.length; draw(); }
    else if (e.key === 'Tab') { stop(); complete(items[sel]); }
    else if (e.key === 'Escape') { stop(); close(); }
    else if (e.key === 'Enter' && !e.shiftKey) {
      // a complete command name runs (the composer's Enter handles it); a partial one completes first
      if (findCommand(COMMANDS, token())) { close(); return; }
      stop(); complete(items[sel]);
    }
  });
  return { close };
}

function helpDialog(name = '') {
  if (name) {
    const c = findCommand(COMMANDS, name.replace(/^\//, ''));
    if (!c) throw new Error(`No command /${name.replace(/^\//, '')}.`);
    toast(`/${c.name}${c.args ? ' ' + c.args : ''} · ${c.help}${c.aliases?.length ? ` · also ${c.aliases.map((y) => '/' + y).join(' ')}` : ''}`);
    return;
  }
  const body = h('div.slash-help');
  for (const g of GROUPS) {
    const list = COMMANDS.filter((c) => c.group === g);
    body.append(h('h3', g), h('div.sh-list', list.map((c) => h('div.sh-row', h('code', `/${c.name}`, c.args ? h('i', ` ${c.args}`) : null),
      h('span', c.help, c.aliases?.length ? h('small.muted', ` · also ${c.aliases.map((y) => '/' + y).join(' ')}`) : null)))));
  }
  const m = modal(h('div.ask.slash-help-box', h('div.row', h('h3', icon('scroll', 16), ' Slash commands'), h('span.grow'), h('button.icon-btn', { on: { click: () => m.close() } }, icon('x', 16))),
    h('p.muted.small', 'Type / in the message box for the list. Tab completes, Enter runs, Esc closes. Start a message with // to send text that begins with a slash.'), body));
  m.box.classList.add('dialog-wide');
}

function loreDialog(r, testText) {
  const why = { keyword: 'keyword', constant: 'always on', recursion: 'via another entry', sticky: 'sticky' };
  const row = (e, extra) => h('div.lore-row', h('span.lr-title', e.title), h('span.muted.small', e.book), h('span.grow'), extra);
  const active = r.active.length ? r.active.map((e) => row(e, h('span.badge' + (e.why === 'keyword' ? '' : '.timing'), e.why === 'sticky' ? `sticky · ${e.stickyLeft} left` : why[e.why] || e.why)))
    : [h('p.muted.small', r.books.length ? 'Nothing matches right now.' : 'No lorebooks apply to this chat.')];
  const out = r.dropped.map((d) => row(d, h('span.badge.off', d.why === 'budget' ? 'over the lore budget' : d.why)));
  const timers = r.timers.map((t) => row(t, h('span.badge.timing', t.stickyLeft ? `sticky · ${t.stickyLeft} left` : t.cooldownLeft ? `cooling down · ${t.cooldownLeft} left` : `waits · ${t.delayLeft} more messages`)));
  const m = modal(h('div.ask.lore-status',
    h('div.row', h('h3', icon('scroll', 16), testText ? ' Lore test' : ' Lore for the next reply'), h('span.grow'), h('button.icon-btn', { on: { click: () => m.close() } }, icon('x', 16))),
    h('p.muted.small', testText ? `If the next message said “${testText.slice(0, 120)}”: ` : '', `Message ${r.turn} · about ${r.tokens} tokens of lore · ${r.books.length} book${r.books.length === 1 ? '' : 's'} (${r.books.map((b) => b.name).join(', ') || 'none'}).`),
    h('h4', `In (${r.active.length})`), ...active,
    out.length ? h('h4', `Matched but left out (${out.length})`) : null, ...out,
    timers.length ? h('h4', 'Timers') : null, ...timers,
    h('div.row.end', h('a.chip', { href: '#/lore', on: { click: () => m.close() } }, icon('scroll', 12), 'Lorebooks'))));
  m.box.classList.add('dialog-wide');
}
