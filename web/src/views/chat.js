// The chat page: messages on a page, streaming replies, swipes, edit, re-voice, line-bank chips,
// group speaker control, impersonate, fork, inspector.
import { get, post, patch, del, stream } from '../api.js';
import { h, $, clear, icon, toast, modal, ask, confirmBox, timeAgo } from '../dom.js';
import { S, emit, localGet, localSet, avatarUrl, money } from '../state.js';
import { refresh, navigate, setStatus, setSpend, renderTopbar } from '../main.js';
import { avatar, popMenu } from './sidebar.js';
import { renderRP, stripMarks } from './render.js';
import { pickModel, shortModel } from './models.js';
import { toggleRightPanel, renderRightPanel } from './panel.js';
import { openInspector } from './inspector.js';
import { awaitCodex, redrawStoryIfOpen, codexEntries, KIND_LABEL } from './story.js';
import { splitStory } from '../../../server/storyformat.js';
import { openViewer, viewerOpen, closeViewer } from './viewer.js';
import { attachSlash, runSlash } from './slash.js';

let ctrl = null;          // AbortController of the running generation
let listEl = null;
let composerEl = null;
let forcedSpeaker = null; // character id picked in the composer (groups)

const isStory = () => S.chat?.kind === 'story';
const isGroup = () => !isStory() && (S.chat?.members?.length || 0) > 1;

// ---------------------------------------------------------------- story passages
function storyKnown() {
  const world = S.chat.world_id;
  return [...S.chat.members.map((m) => m.name), ...S.characters.filter((c) => c.world_id === world).map((c) => c.name), S.chat.persona?.name].filter(Boolean);
}
function personFor(name) {
  return S.chat.members.find((m) => m.name === name) || S.characters.find((c) => c.name === name)
    || (S.chat.persona?.name === name ? S.chat.persona : { name, id: [...name].reduce((a, ch) => a + ch.charCodeAt(0), 0) });
}
/** A narrator passage as a book page: narration as prose, each character's beat with their portrait and name. */
export function storyBody(text) {
  const box = h('div.msg-body.story-body');
  for (const s of splitStory(text, storyKnown())) {
    if (!s.speaker) { box.append(h('div.st-narr', { html: renderRP(s.text) })); continue; }
    const who = personFor(s.speaker);
    box.append(h('div.st-beat', { dataset: { name: s.speaker } }, h('div.st-who', who.description !== undefined || S.characters.some((c) => c.id === who.id && c.name === who.name) ? h('button.av-btn', { title: `${s.speaker}'s pictures (beside the chat)`, on: { click: () => openViewer(who).catch(() => {}) } }, avatar(who, 26)) : avatar(who, 26), h('span.st-name', s.speaker)), h('div.st-text', { html: renderRP(s.text) })));
  }
  return box;
}
const memberById = (id) => S.chat?.members.find((m) => m.id === id);

export async function openChat(main, id) {
  S.chat = await get(`/api/chats/${id}`);
  document.title = `${S.chat.title} · Nexus`;
  forcedSpeaker = null;
  const wrap = h('div.chat-wrap');
  listEl = h('div.chat-page');
  composerEl = h('div.composer-wrap');
  wrap.append(listEl);
  main.append(wrap);
  $('#stage').insertBefore(composerEl, $('#footer'));
  drawMessages();
  drawComposer();
  requestAnimationFrame(() => { main.scrollTop = main.scrollHeight; });
  if (innerWidth > 1180 && localGet('panelOpen', false) && !S.rightPanel) S.rightPanel = localGet('panelTab', 'scene');
}

window.addEventListener('nexus:chat-changed', () => { if (S.chat && listEl) { drawMessages(); const mm = $('#main'); mm.scrollTop = mm.scrollHeight; } });

export function closeChat() {
  ctrl?.abort();
  ctrl = null;
  composerEl?.remove();
  composerEl = null;
  S.chat = null;
}

async function reloadChat({ keepScroll = true } = {}) {
  const main = $('#main');
  const atBottom = main.scrollHeight - main.scrollTop - main.clientHeight < 80;
  S.chat = await get(`/api/chats/${S.chat.id}`);
  drawMessages();
  if (!keepScroll || atBottom) main.scrollTop = main.scrollHeight;
  renderRightPanel(true);
}

// ---------------------------------------------------------------- topbar
export function chatTopbar(right) {
  const c = S.chat;
  const model = c.model || S.settings.gen?.defaultModel;
  right.append(
    h('button.chip.model-chip', { title: 'Model for this chat (characters can override it)', on: { click: async () => {
      const v = await pickModel({ current: c.model, allowEmpty: true, emptyLabel: `Use the default (${shortModel(S.settings.gen?.defaultModel)})`, title: 'Model for this chat' });
      if (v === null) return;
      S.chat = await patch(`/api/chats/${c.id}`, { model: v }); renderTopbar(); toast(`This chat now uses ${shortModel(v || S.settings.gen?.defaultModel)}.`);
    } } }, icon('bolt', 13), shortModel(model)),
    h('button.icon-btn', { title: 'Pictures beside the chat', on: { click: (e) => picturesMenu(e.currentTarget) } }, icon('image')),
    h('button.icon-btn', { title: 'Inspect the request (what the model sees)', on: { click: () => openInspector(c.id, members()) } }, icon('layers')),
    h('button.icon-btn' + (S.rightPanel === 'story' ? '.on' : ''), { title: 'Story: codex & timeline', on: { click: () => panel('story') } }, icon('book')),
    h('button.icon-btn' + (S.rightPanel === 'scene' ? '.on' : ''), { title: 'Scene & mood (Ctrl+.)', on: { click: () => panel('scene') } }, icon('sliders')),
    h('button.icon-btn' + (S.rightPanel === 'memory' ? '.on' : ''), { title: 'Summary & memory', on: { click: () => panel('memory') } }, icon('notes')),
    h('button.icon-btn' + (S.rightPanel === 'meter' ? '.on' : ''), { title: 'Voice meter', on: { click: () => panel('meter') } }, icon('wave')),
    h('button.icon-btn', { title: 'Chat options', on: { click: (e) => chatMenu(e.currentTarget) } }, icon('dots')));
}
const members = () => S.chat?.members || [];
// One character: toggle their picture window. Several: pick whose pictures to show.
function picturesMenu(anchor) {
  const cast = members().map((m) => S.characters.find((c) => c.id === m.id) || m);
  if (!cast.length) return;
  if (cast.length === 1) { if (viewerOpen(cast[0].id)) closeViewer(cast[0].id); else openViewer(cast[0]).catch(() => {}); return; }
  popMenu(anchor, cast.map((c) => ({ label: viewerOpen(c.id) ? `${c.name} ✓` : c.name, icon: 'image', run: () => (viewerOpen(c.id) ? closeViewer(c.id) : openViewer(c).catch(() => {})) })));
}
function panel(tab) { toggleRightPanel(S.rightPanel === tab ? null : tab); localSet('panelOpen', !!S.rightPanel); if (S.rightPanel) localSet('panelTab', S.rightPanel); }

function chatMenu(anchor) {
  const c = S.chat;
  popMenu(anchor, [
    { label: 'Rename chat', icon: 'edit', run: async () => { const v = await ask('Rename chat', { value: c.title }); if (v) { S.chat = await patch(`/api/chats/${c.id}`, { title: v }); await refresh(); renderTopbar(); } } },
    isStory() ? null : { label: 'Narration style…', icon: 'scroll', run: narrationDialog },
    isStory() ? { label: 'Cast…', icon: 'users', run: membersDialog } : null,
    { label: 'You play as…', icon: 'user', run: personaDialog },
    isStory() ? null : { label: 'Characters in this chat…', icon: 'users', run: membersDialog },
    '-',
    { label: 'Delete chat', icon: 'trash', danger: true, run: async () => {
      if (!await confirmBox(`Delete “${c.title}”?`, 'All its messages go too. Last night’s backup still has it.')) return;
      await del(`/api/chats/${c.id}`); await refresh(); navigate('#/');
    } },
  ]);
}

function narrationDialog() {
  const opts = [['asterisk', '*Actions* and "speech" (SillyTavern style)'], ['prose', 'Third person, past tense prose'], ['second', 'Second person, present tense']];
  const m = modal(h('div.ask', h('h3', 'Narration style'), h('p.muted.small', 'Applies to new replies in this chat.'),
    ...opts.map(([v, l]) => h('button.pick' + (S.chat.narration === v ? '.on' : ''), { on: { click: async () => { S.chat = await patch(`/api/chats/${S.chat.id}`, { narration: v }); m.close(); toast('Narration updated.'); } } }, h('span.pick-name', l)))));
}
function personaDialog() {
  const m = modal(h('div.ask', h('h3', 'You play as'),
    ...S.personas.map((p) => h('button.pick' + (S.chat.persona?.id === p.id ? '.on' : ''), { on: { click: async () => { S.chat = await patch(`/api/chats/${S.chat.id}`, { persona_id: p.id }); m.close(); drawComposer(); } } }, avatar(p, 32), h('span.pick-name', p.name), p.use_voice ? h('span.muted.small', 'has a voice') : null)),
    h('a.link', { href: '#/personas', on: { click: () => m.close() } }, 'Manage personas')));
}
function membersDialog() {
  const box = h('div.ask');
  const m = modal(box);
  const draw = () => {
    clear(box);
    box.append(h('h3', isStory() ? 'Cast' : 'Characters in this chat'), h('p.muted.small', isStory() ? 'Off-stage characters stay in the story’s roster; the narrator brings them back when the story calls for them. Characters from the world can also walk in on their own.' : 'Muted characters stay in the scene but are never picked to speak automatically.'));
    for (const mem of S.chat.members) {
      box.append(h('div.pick.static', avatar(mem, 32), h('span.pick-name', mem.name),
        h('button.chip' + (mem.muted ? '' : '.ghost'), { on: { click: async () => { S.chat = await patch(`/api/chats/${S.chat.id}/members/${mem.id}`, { muted: !mem.muted }); draw(); drawComposer(); } } }, isStory() ? (mem.muted ? 'Off-stage' : 'In the scene') : (mem.muted ? 'Muted' : 'Mute')),
        S.chat.members.length > 1 || isStory() ? h('button.icon-btn.sm', { title: 'Remove from chat', on: { click: async () => { S.chat = await del(`/api/chats/${S.chat.id}/members/${mem.id}`); draw(); drawComposer(); await refresh(); } } }, icon('x', 14)) : null));
    }
    const others = S.characters.filter((c) => !S.chat.members.some((x) => x.id === c.id));
    if (others.length) {
      const sel = h('select.field', h('option', { value: '' }, 'Add a character…'), others.map((c) => h('option', { value: c.id }, c.name)));
      sel.addEventListener('change', async () => { if (!sel.value) return; S.chat = await post(`/api/chats/${S.chat.id}/members`, { character_id: Number(sel.value) }); draw(); drawComposer(); await refresh(); renderTopbar(); });
      box.append(sel);
    }
    box.append(h('div.row.end', h('button.btn.ghost', { on: { click: () => { m.close(); reloadChat(); } } }, 'Done')));
  };
  draw();
}

// ---------------------------------------------------------------- messages
function drawMessages() {
  clear(listEl);
  const msgs = S.chat.messages;
  if (S.chat.summary_upto) listEl.append(h('div.summary-mark', icon('notes', 13), 'Older messages are folded into the summary (Memory panel).'));
  if (!msgs.length && isStory()) listEl.append(h('div.chat-empty.story-empty', h('p', S.chat.world?.name || 'A new story'),
    h('p.muted', S.chat.scene?.note ? `Opening: ${S.chat.scene.note}` : 'The narrator sets the first scene, or you write the opening yourself below.'),
    h('button.btn.primary', { on: { click: () => run({ mode: 'reply' }) } }, icon('book', 15), 'Begin the story')));
  else if (!msgs.length) listEl.append(h('div.chat-empty', h('p', 'The scene is yours to open.'), h('p.muted', 'Write what you do or say below.')));
  const lastChar = [...msgs].reverse().find((m) => m.role === 'char');
  const tail = [...msgs].reverse().find((m) => m.role !== 'system');
  for (const m of msgs) {
    listEl.append(m.role !== 'system' ? messageEl(m, m.id === lastChar?.id && m.id === tail?.id)
      : m.meta?.describe ? sceneEl(m) : m.meta?.image ? pictureEl(m) : m.meta?.roll ? rollEl(m) : noteEl(m));
  }
}

// Tools shared by narrator notes and dice rolls: hide from the model, remove.
const sysTools = (m) => h('div.msg-tools', h('span.grow'),
  h('button.icon-btn.sm', { title: m.hidden ? 'Let the characters read it again' : 'Hide it from the characters', on: { click: async () => { await post(`/api/messages/${m.id}/hide`, { hidden: !m.hidden }); reloadChat(); } } }, icon('hide', 14)),
  h('button.icon-btn.sm', { title: 'Remove', on: { click: async () => { await del(`/api/messages/${m.id}`); reloadChat(); } } }, icon('trash', 14)));

// A narrator note (/sys): everyone reads it as a bracketed note; nobody replies to it by itself.
function noteEl(m) {
  return h('article.msg.sys-note' + (m.hidden ? '.hidden-msg' : ''), { 'data-id': m.id },
    h('div.note-body', icon('scroll', 13), h('div', { html: renderRP(m.content) })), sysTools(m));
}

// A dice roll (/roll): the card shows the dice, the characters read the sentence.
function rollEl(m) {
  const r = m.meta.roll;
  const detail = String(r.detail || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]).replace(/~~(\d+)~~/g, '<s>$1</s>');
  return h('article.msg.roll-msg' + (m.hidden ? '.hidden-msg' : ''), { 'data-id': m.id, title: m.content },
    h('div.roll-card', h('span.roll-die', icon('dice', 22)),
      h('div.roll-text', h('div.roll-head', `${r.who} rolls ${r.expr}`, r.label ? h('span.muted', ` · ${r.label}`) : null), h('div.roll-detail', { html: detail })),
      h('span.roll-total', String(r.total))), sysTools(m));
}

// A scene description: narration card, not a character message.
function sceneEl(m) {
  const el = h('article.msg.scene-desc' + (m.hidden ? '.hidden-msg' : ''), { 'data-id': m.id });
  const swipes = m.swipes || [];
  const label = { people: 'The people here', place: 'The place' }[m.meta?.focus] || (m.meta?.focus && m.meta.focus !== 'scene' ? `Scene · ${m.meta.focus}` : 'The scene');
  el.append(
    h('header.scene-head', icon('eye', 14), h('span', label), m.hidden ? h('span.msg-tag', 'hidden from the model') : null),
    h('div.msg-body', { html: renderRP(m.content) }),
    h('div.msg-tools',
      swipes.length > 1 ? h('span.swipes',
        h('button.icon-btn.sm', { title: 'Previous version', disabled: m.swipe <= 0, on: { click: () => setSwipe(m, m.swipe - 1) } }, icon('left', 14)),
        h('span.swipe-n', `${m.swipe + 1}/${swipes.length}`),
        h('button.icon-btn.sm', { title: 'Next version', disabled: m.swipe >= swipes.length - 1, on: { click: () => setSwipe(m, m.swipe + 1) } }, icon('right', 14))) : null,
      h('span.msg-meta', [m.model ? shortModel(m.model) : '', m.cost ? money(m.cost) : ''].filter(Boolean).join(' · ')),
      h('span.grow'),
      h('button.icon-btn.sm', { title: 'Describe it again', on: { click: () => run({ mode: 'describe', messageId: m.id, focus: m.meta?.focus }) } }, icon('refresh', 14)),
      h('button.icon-btn.sm', { title: 'Edit', on: { click: () => editMessage(m, el) } }, icon('edit', 14)),
      h('button.icon-btn.sm', { title: m.hidden ? 'Show to the model again' : 'Hide from the model (keep it for reading only)', on: { click: async () => { await post(`/api/messages/${m.id}/hide`, { hidden: !m.hidden }); reloadChat(); } } }, icon('hide', 14)),
      h('button.icon-btn.sm', { title: 'Remove', on: { click: async () => { await del(`/api/messages/${m.id}`); reloadChat(); } } }, icon('trash', 14))));
  return el;
}

// A gallery picture shown in the chat (the model only reads its caption).
function pictureEl(m) {
  const who = S.characters.find((c) => c.id === m.character_id) || { id: m.character_id, name: m.name };
  return h('article.msg.picture-msg' + (m.hidden ? '.hidden-msg' : ''), { 'data-id': m.id },
    h('button.pic-frame', { title: 'Open beside the chat', on: { click: () => openViewer(who, { file: m.meta.image }).catch(() => {}) } }, h('img', { src: `/api/media/${m.meta.image}`, alt: m.meta.caption || '', loading: 'lazy' })),
    h('div.msg-tools', h('span.msg-meta', who.name + (m.meta.caption ? ` · ${m.meta.caption}` : '')), h('span.grow'),
      h('button.icon-btn.sm', { title: m.hidden ? 'Let the model read the caption again' : 'Hide the caption from the model', on: { click: async () => { await post(`/api/messages/${m.id}/hide`, { hidden: !m.hidden }); reloadChat(); } } }, icon('hide', 14)),
      h('button.icon-btn.sm', { title: 'Remove from the chat (stays in the gallery)', on: { click: async () => { await del(`/api/messages/${m.id}`); reloadChat(); } } }, icon('trash', 14))));
}

function describeMenu(anchor) {
  popMenu(anchor, [
    { label: 'Describe the scene', icon: 'eye', run: () => run({ mode: 'describe', focus: 'scene' }) },
    { label: 'Describe the people here', icon: 'users', run: () => run({ mode: 'describe', focus: 'people' }) },
    { label: 'Describe the place', icon: 'globe', run: () => run({ mode: 'describe', focus: 'place' }) },
    { label: 'Describe something specific…', icon: 'edit', run: async () => {
      const v = await ask('What should be described?', { placeholder: 'e.g. the Widow’s hands · the view from the window · what is on the table', ok: 'Describe' });
      if (v) run({ mode: 'describe', focus: v });
    } },
  ]);
}

function speakerOf(m) {
  if (m.role === 'user') return S.chat.persona && (S.chat.persona.id === m.persona_id || !m.persona_id) ? S.chat.persona : { name: m.name || 'You', id: -1 };
  return memberById(m.character_id) || S.characters.find((c) => c.id === m.character_id) || { name: m.name, id: m.character_id };
}

function messageEl(m, isLast) {
  const who = speakerOf(m);
  const el = h(`article.msg.${m.role}` + (m.hidden ? '.hidden-msg' : ''), { 'data-id': m.id });
  const shown = m.content.replace(/\{\{user\}\}/gi, S.chat.persona?.name || 'You').replace(/\{\{char\}\}/gi, who.name || '');
  const story = isStory() && m.role === 'char';
  const userBeat = isStory() && m.role === 'user';
  const body = story ? storyBody(shown)
    : userBeat ? h('div.msg-body.story-body', h('div.st-beat.st-user', h('div.st-who', avatar(who, 26), h('span.st-name', who.name)), h('div.st-text', { html: renderRP(shown) })))
      : h('div.msg-body', { html: renderRP(shown) });
  if (isStory()) el.classList.add('story-msg');
  const swipes = m.swipes || [];
  const av = m.role === 'char' && who.id ? h('button.av-btn', { title: `${who.name}'s pictures (beside the chat)`, on: { click: () => openViewer(who).catch(() => {}) } }, avatar(who, isStory() ? 24 : 30)) : avatar(who, isStory() ? 24 : 30);
  const head = story || userBeat ? null : h('header.msg-head', av, h('span.msg-name', who.name),
    m.meta?.greeting ? h('span.msg-tag', 'greeting') : null,
    m.hidden ? h('span.msg-tag', 'hidden from the model') : null);
  const tools = h('div.msg-tools');
  if (m.role === 'char' && (swipes.length > 1 || isLast)) {
    tools.append(h('span.swipes',
      h('button.icon-btn.sm', { title: 'Previous version', disabled: m.swipe <= 0, on: { click: () => setSwipe(m, m.swipe - 1) } }, icon('left', 14)),
      h('span.swipe-n', swipes.length ? `${m.swipe + 1}/${swipes.length}` : '1/1'),
      h('button.icon-btn.sm', { title: isLast && m.swipe >= swipes.length - 1 ? 'New version (regenerate)' : 'Next version', disabled: !isLast && m.swipe >= swipes.length - 1,
        on: { click: () => (m.swipe < swipes.length - 1 ? setSwipe(m, m.swipe + 1) : run({ mode: 'swipe', messageId: m.id })) } }, icon('right', 14))));
  }
  const metaBits = [];
  if (m.model) metaBits.push(shortModel(m.model));
  if (m.cost) metaBits.push(money(m.cost));
  if (m.meta?.dialect?.applied) metaBits.push(`dialect ×${m.meta.dialect.applied}`);
  if (m.meta?.banned?.fixed?.length) metaBits.push(`${m.meta.banned.fixed.length} banned phrase${m.meta.banned.fixed.length > 1 ? 's' : ''} fixed`);
  if (m.meta?.banned?.failed?.length) metaBits.push(`kept: “${m.meta.banned.failed.join('”, “')}”`);
  if (m.meta?.tone && m.meta.tone.score <= 3) metaBits.push(`tone ${m.meta.tone.score}/5${m.meta.tone.drift ? `: ${m.meta.tone.drift}` : ''}`);
  if (m.meta?.echo?.fixed?.length) metaBits.push(`${m.meta.echo.fixed.length} echo${m.meta.echo.fixed.length > 1 ? 'es' : ''} fixed`);
  if (m.meta?.instruction) metaBits.push(`direction: “${m.meta.instruction.slice(0, 40)}${m.meta.instruction.length > 40 ? '…' : ''}”`);
  const lastMsg = S.chat.messages[S.chat.messages.length - 1];
  const cx = m.meta?.codex;
  const cxN = (cx?.added?.length || 0) + (cx?.updated?.length || 0);
  const cxChip = cxN ? h('button.cx-chip', { title: 'What this message added to the story codex', on: { click: (e) => codexChipMenu(m, e.currentTarget) } }, icon('book', 12), cx.added?.length ? `+${cx.added.length}` : `~${cx.updated.length}`) : null;
  tools.append(...[cxChip, h('span.msg-meta', { title: m.meta?.usage ? `${m.meta.usage.prompt} prompt + ${m.meta.usage.completion} completion tokens` : '' }, metaBits.join(' · ')),
    h('span.grow'),
    m.role === 'char' ? h('span.regen-group',
      h('button.icon-btn.sm', { title: isLast ? 'Regenerate (new version, →)' : 'Regenerate this message as a new version', on: { click: () => run({ mode: 'swipe', messageId: m.id }) } }, icon('refresh', 14)),
      h('button.icon-btn.sm.regen-more', { title: 'Regenerate with…', on: { click: (e) => regenMenu(m, e.currentTarget) } }, icon('down', 12))) : null,
    m.role === 'user' && lastMsg?.id === m.id ? h('button.chip.ghost.sm-chip', { title: 'Ask for a reply to this message', on: { click: () => run({ mode: 'reply', speakerId: forcedSpeaker }) } }, icon('play', 12), 'Reply') : null,
    h('button.icon-btn.sm', { title: 'Edit', on: { click: () => editMessage(m, el) } }, icon('edit', 14)),
    m.role === 'char' && isLast ? h('button.icon-btn.sm', { title: 'Continue this reply', on: { click: () => run({ mode: 'continue', messageId: m.id }) } }, icon('skip', 14)) : null,
    h('button.icon-btn.sm', { title: 'More', on: { click: (e) => messageMenu(m, e.currentTarget) } }, icon('dots', 14))].filter(Boolean));
  el.append(...[head, body, tools].filter(Boolean));
  if (m.role === 'char' && m.meta?.editedLines?.length) el.append(lineChips(m));
  if (m.role === 'char') body.addEventListener('mouseup', () => setTimeout(() => selectionBubble(m, body), 0));
  return el;
}

function lineChips(m) {
  const box = h('div.line-chips', h('span.lc-label', icon('voice', 12), 'Save your edit to the line bank:'));
  for (const text of m.meta.editedLines) {
    const chip = h('button.chip.line-chip', { title: 'Add to this character’s line bank', on: { click: async () => {
      try { await post('/api/lines', { character_id: m.character_id, text, source: 'edit' }); chip.classList.add('saved'); chip.disabled = true; chip.lastChild.textContent = ' saved'; }
      catch (e) { toast(e.message, 'error'); }
    } } }, h('span.lc-text', text.length > 90 ? text.slice(0, 90) + '…' : text), h('span.lc-plus', ' +'));
    box.append(chip);
  }
  box.append(h('button.icon-btn.sm', { title: 'Dismiss', on: { click: async () => { box.remove(); } } }, icon('x', 12)));
  return box;
}

async function setSwipe(m, index) {
  const r = await post(`/api/messages/${m.id}/swipe`, { index });
  Object.assign(m, r);
  drawMessages();
}

function messageMenu(m, anchor) {
  popMenu(anchor, [
    { label: 'Copy text', icon: 'copy', run: () => navigator.clipboard?.writeText(m.content).then(() => toast('Copied.')) },
    m.role === 'char' ? { label: 'Regenerate as new version', icon: 'refresh', run: () => run({ mode: 'swipe', messageId: m.id }) } : null,
    m.role === 'user' && !isLastMessage(m) ? { label: 'Regenerate from here (drops later messages)', icon: 'refresh', run: () => regenFromUser(m) } : null,
    m.role === 'user' ? { label: isLastMessage(m) ? 'Reply with a direction…' : 'Regenerate from here with a direction…', icon: 'wand', run: () => regenFromUser(m, { direction: true }) } : null,
    { label: 'Fork a new chat from here', icon: 'fork', run: async () => { const r = await post(`/api/chats/${S.chat.id}/fork`, { message_id: m.id }); await refresh(); navigate(`#/c/${r.id}`); toast('Forked. The original chat is untouched.'); } },
    { label: m.hidden ? 'Show to the model again' : 'Hide from the model', icon: 'hide', run: async () => { await post(`/api/messages/${m.id}/hide`, { hidden: !m.hidden }); reloadChat(); } },
    '-',
    { label: 'Delete message', icon: 'trash', danger: true, run: async () => { await del(`/api/messages/${m.id}`); reloadChat(); } },
    { label: 'Delete this and everything after', icon: 'trash', danger: true, run: async () => {
      if (!await confirmBox('Delete from here to the end?', 'Fork first if you might want this branch later.')) return;
      await del(`/api/messages/${m.id}?after=1`); reloadChat();
    } },
  ]);
}

function editMessage(m, el) {
  const body = el.querySelector('.msg-body');
  const ta = h('textarea.field.msg-edit');
  ta.value = m.content;
  const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 4 + 'px'; };
  ta.addEventListener('input', fit);
  const save = async () => {
    if (ta.value === m.content) { cancel(); return; }
    const r = await patch(`/api/messages/${m.id}`, { content: ta.value });
    Object.assign(m, r);
    drawMessages();
    if (m.meta?.editedLines?.length) toast('Edited lines can go to the line bank — tap them under the message.');
  };
  const cancel = () => drawMessages();
  ta.addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); });
  const saveRegen = async () => {
    if (ta.value !== m.content) { const r = await patch(`/api/messages/${m.id}`, { content: ta.value }); Object.assign(m, r); }
    await post(`/api/messages/${m.id}/rewind`); await reloadChat();
    run({ mode: 'reply', speakerId: forcedSpeaker });
  };
  body.replaceWith(h('div.msg-editbox', ta, h('div.row.end', h('span.muted.small', 'Ctrl+Enter saves'), h('button.btn.ghost', { on: { click: cancel } }, 'Cancel'),
    m.role === 'user' ? h('button.btn.ghost', { title: 'Save, drop every later message and get a new reply', on: { click: saveRegen } }, icon('refresh', 14), isLastMessage(m) ? 'Save & reply' : 'Save & regenerate') : null,
    h('button.btn.primary', { on: { click: save } }, 'Save'))));
  el.querySelector('.line-chips')?.remove();
  fit(); ta.focus();
}

// ---------------------------------------------------------------- story codex
async function followCodex(chatId) {
  try {
    const r = await awaitCodex(chatId);
    if (S.chat?.id !== chatId) return;
    const msg = r.messageId ? S.chat.messages.find((x) => x.id === r.messageId) : null;
    if (msg && (r.added.length || r.updated.length)) {
      msg.meta = { ...(msg.meta || {}), codex: { added: r.added.map((e) => e.id), updated: r.updated.map((e) => e.id) } };
      S.chat.codexCount = r.entries.length;
      drawMessages();
      if (r.added.length) toast(`Codex: ${r.added.map((e) => e.name).slice(0, 3).join(', ')}${r.added.length > 3 ? ` +${r.added.length - 3}` : ''}`);
    }
    if (r.created?.length && S.chat?.id === chatId) {
      await refresh(); await reloadChat(); drawComposer();
      toast(`${r.created.map((c) => c.name).join(', ')} ${r.created.length > 1 ? 'are' : 'is'} now a character in ${S.chat.world?.name || 'this world'} (voice drafting).`);
    }
    redrawStoryIfOpen();
  } catch { /* the codex is best-effort */ }
}

function codexChipMenu(m, anchor) {
  const all = codexEntries();
  const ids = [...(m.meta.codex.added || []), ...(m.meta.codex.updated || [])];
  const rows = ids.map((id) => all.find((e) => e.id === id)).filter(Boolean);
  const isAdded = (id) => (m.meta.codex.added || []).includes(id);
  const open = () => { if (S.rightPanel !== 'story') toggleRightPanel('story'); localSet('panelOpen', true); localSet('panelTab', 'story'); };
  popMenu(anchor, [
    ...(rows.length ? rows.map((e) => ({ label: `${isAdded(e.id) ? 'New' : 'Updated'} · ${e.name} (${(KIND_LABEL[e.kind] || e.kind).toLowerCase()})`, icon: 'book', run: open }))
      : [{ label: `${ids.length} codex change${ids.length > 1 ? 's' : ''}: open Story`, icon: 'book', run: open }]),
    '-',
    { label: 'Undo these codex changes', icon: 'trash', danger: true, run: async () => {
      await post(`/api/messages/${m.id}/codex-undo`);
      delete m.meta.codex; drawMessages(); renderRightPanel(true); toast('Codex changes undone.');
    } },
  ]);
}

// ---------------------------------------------------------------- regeneration
const isLastMessage = (m) => S.chat.messages[S.chat.messages.length - 1]?.id === m.id;

function regenMenu(m, anchor) {
  const others = isStory() ? [] : (S.chat.members || []).filter((x) => x.id !== m.character_id);
  const later = !isLastMessage(m);
  popMenu(anchor, [
    { label: 'New version', icon: 'refresh', run: () => run({ mode: 'swipe', messageId: m.id }) },
    { label: 'New version with a direction…', icon: 'wand', run: () => regenWithDirection(m) },
    { label: 'New version with another model…', icon: 'bolt', run: async () => {
      const v = await pickModel({ current: '', title: 'Regenerate once with…' });
      if (v) run({ mode: 'swipe', messageId: m.id, model: v });
    } },
    ...(others.length ? ['-', ...others.map((o) => ({ label: `${o.name} says it instead`, icon: 'users', run: () => run({ mode: 'swipe', messageId: m.id, speakerId: o.id }) }))] : []),
    later ? '-' : null,
    later ? { label: 'Drop everything after, then regenerate', icon: 'trash', danger: true, run: async () => {
      if (!await confirmBox('Regenerate from here?', 'Every message after this one is deleted first. Fork the chat instead if you might want that branch.', { ok: 'Drop and regenerate' })) return;
      await post(`/api/messages/${m.id}/rewind`); await reloadChat(); run({ mode: 'swipe', messageId: m.id });
    } } : null,
  ]);
}

async function regenWithDirection(m, { fromUser = false } = {}) {
  const last = localGet('lastDirection', '');
  const v = await ask(fromUser ? 'Regenerate the reply with a direction' : 'New version with a direction', {
    value: last, ok: 'Regenerate', placeholder: 'e.g. shorter · she refuses · more teasing · end on a question · no flirting this time',
  });
  if (!v) return;
  localSet('lastDirection', v);
  if (fromUser) { await post(`/api/messages/${m.id}/rewind`); await reloadChat(); run({ mode: 'reply', speakerId: forcedSpeaker, instruction: v }); }
  else run({ mode: 'swipe', messageId: m.id, instruction: v });
}

async function regenFromUser(m, { direction = false } = {}) {
  if (direction) return regenWithDirection(m, { fromUser: true });
  if (!await confirmBox('Regenerate from here?', 'Every message after yours is deleted and a new reply is written. Fork the chat first if you want to keep that branch.', { ok: 'Regenerate' })) return;
  await post(`/api/messages/${m.id}/rewind`);
  await reloadChat();
  run({ mode: 'reply', speakerId: forcedSpeaker });
}

// ← / → on the last reply (when you're not typing): previous version / next version or regenerate
document.addEventListener('keydown', (e) => {
  if (!S.chat || ctrl || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const t = e.target;
  const typing = t && (t.isContentEditable || /^(INPUT|SELECT)$/.test(t.tagName) || (t.tagName === 'TEXTAREA' && (t.id !== 'composer-input' || t.value)));
  if (typing || document.querySelector('.modal-back')) return;
  const msgs = S.chat.messages;
  const m = msgs[msgs.length - 1];
  if (!m || m.role !== 'char') return;
  const n = (m.swipes || []).length;
  e.preventDefault();
  if (e.key === 'ArrowLeft' && m.swipe > 0) setSwipe(m, m.swipe - 1);
  else if (e.key === 'ArrowRight') { if (n && m.swipe < n - 1) setSwipe(m, m.swipe + 1); else run({ mode: 'swipe', messageId: m.id }); }
});

// ---------------------------------------------------------------- re-voice a selected line
function selectionBubble(m, body) {
  document.querySelector('.bubble')?.remove();
  const sel = getSelection();
  if (!sel || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  if (!body.contains(range.commonAncestorContainer)) return;
  const picked = sel.toString().trim();
  if (picked.length < 3) return;
  const target = findInSource(m.content, picked);
  if (!target) return;
  const r = range.getBoundingClientRect();
  const bubble = h('div.bubble',
    h('button.bb.ask', { title: 'Rewrite just this line in the character’s voice', on: { mousedown: (e) => e.preventDefault(), click: () => { bubble.remove(); revoiceDialog(m, target); } } }, icon('voice', 15), 'Re-voice'),
    h('span.bb-sep'),
    h('button.bb.ask', { title: 'Add this line to the line bank as an example', on: { mousedown: (e) => e.preventDefault(), click: async () => {
      bubble.remove();
      await post('/api/lines', { character_id: m.character_id, text: target, source: 'manual' }); toast('Added to the line bank.');
    } } }, icon('plus', 15), 'Line bank'));
  document.body.append(bubble);
  bubble.style.left = `${Math.max(8, Math.min(innerWidth - bubble.offsetWidth - 8, r.left + r.width / 2 - bubble.offsetWidth / 2))}px`;
  bubble.style.top = `${Math.max(8, r.top - bubble.offsetHeight - 8)}px`;
  const away = (e) => { if (!bubble.contains(e.target)) { bubble.remove(); document.removeEventListener('mousedown', away); } };
  setTimeout(() => document.addEventListener('mousedown', away), 10);
  $('#main').addEventListener('scroll', () => bubble.remove(), { once: true });
}

// The selection is rendered text (no asterisks/quotes markup); find the matching source span.
function findInSource(src, picked) {
  if (src.includes(picked)) return picked;
  const plain = stripMarks(picked).replace(/\s+/g, ' ').trim();
  // build a char map from stripped source back to raw indices
  const map = []; let stripped = '';
  for (let i = 0; i < src.length; i++) { if (src[i] === '*' || src[i] === '_') continue; map.push(i); stripped += src[i]; }
  const norm = stripped.replace(/\s/g, ' ');
  const at = norm.indexOf(plain);
  if (at < 0) return null;
  let s = map[at]; let e = map[at + plain.length - 1] + 1;
  // widen to include wrapping markup and quotes
  while (s > 0 && /[*_"“]/.test(src[s - 1])) s--;
  while (e < src.length && /[*_"”]/.test(src[e])) e++;
  return src.slice(s, e);
}

function revoiceDialog(m, target) {
  const who = speakerOf(m);
  const out = h('div.revoice-out', h('span.thinking', h('i'), h('i'), h('i')));
  const dir = h('input.field', { placeholder: 'Optional direction, e.g. “angrier”, “shorter”, “more hesitant”' });
  let line = '';
  const tryAgain = async () => {
    clear(out).append(h('span.thinking', h('i'), h('i'), h('i')));
    btns.forEach((b) => { b.disabled = true; });
    try {
      const r = await post('/api/revoice', { messageId: m.id, target, instruction: dir.value });
      line = r.line; setSpend(r.spend);
      clear(out).append(h('div.msg-body', { html: renderRP(line) }));
      btns.forEach((b) => { b.disabled = false; });
    } catch (e) { clear(out).append(h('p.err', e.message)); btns[0].disabled = false; }
  };
  const accept = async (bank) => {
    if (!line) return;
    const r = await post(`/api/messages/${m.id}/replace`, { from: target, to: line });
    Object.assign(m, r);
    if (bank) { await post('/api/lines', { character_id: m.character_id, text: line, source: 'revoice' }); toast('Replaced and saved to the line bank.'); }
    else toast('Line replaced.');
    md.close(); drawMessages();
  };
  const btns = [
    h('button.btn.ghost', { on: { click: tryAgain } }, icon('refresh', 14), 'Try again'),
    h('button.btn.ghost', { on: { click: () => accept(true) } }, 'Use + save to line bank'),
    h('button.btn.primary', { on: { click: () => accept(false) } }, 'Use this line'),
  ];
  const md = modal(h('div.ask.revoice', h('h3', `Re-voice ${who.name}`),
    h('div.revoice-from', h('span.sel-label', 'Original'), h('div.msg-body', { html: renderRP(target) })),
    h('div.revoice-to', h('span.sel-label', 'In voice'), out), dir,
    h('div.row.end', h('button.btn.ghost', { on: { click: () => md.close() } }, 'Cancel'), ...btns)));
  dir.addEventListener('keydown', (e) => { if (e.key === 'Enter') tryAgain(); });
  tryAgain();
}

// ---------------------------------------------------------------- composer
function drawComposer() {
  if (!composerEl) return;
  clear(composerEl);
  const input = h('textarea#composer-input', { rows: 1, placeholder: isStory() ? (S.chat.persona?.name && !/^(you|user)$/i.test(S.chat.persona.name) ? `What does ${S.chat.persona.name} do or say?` : 'What do you do or say?') : isGroup() ? 'What do you do or say? (name someone to have them answer)' : `What do you do or say?` });
  input.value = localGet(`draft:${S.chat.id}`, '');
  const fit = () => { input.style.height = 'auto'; input.style.height = Math.min(260, input.scrollHeight) + 'px'; };
  input.addEventListener('input', () => { fit(); localSet(`draft:${S.chat.id}`, input.value); });
  attachSlash(input, () => slashCtx(input));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !(innerWidth <= 860)) { e.preventDefault(); if (!ctrl) sendUser(input); }
  });
  const sendBtn = h('button.send', { title: 'Send (Enter)', on: { click: () => (ctrl ? ctrl.abort() : sendUser(input)) } }, icon('send', 16));
  const speakers = h('div.speakers');
  if (isGroup()) {
    speakers.append(h('button.spk' + (forcedSpeaker === null ? '.on' : ''), { title: 'The app picks who answers', on: { click: () => { forcedSpeaker = null; drawComposer(); } } }, icon('users', 14), 'Auto'));
    for (const mem of S.chat.members) {
      speakers.append(h('button.spk' + (forcedSpeaker === mem.id ? '.on' : '') + (mem.muted ? '.muted' : ''), { title: `${mem.name} answers next`, on: { click: () => { forcedSpeaker = forcedSpeaker === mem.id ? null : mem.id; drawComposer(); } } }, avatar(mem, 20), mem.name.split(/\s+/)[0]));
    }
  }
  if (isStory()) {
    speakers.append(h('span.cast-label', icon('book', 13), 'Cast'),
      ...S.chat.members.filter((m) => !m.muted).map((m) => h('span.cast-chip', { title: `${m.name} is in the scene` }, avatar(m, 18), m.name.replace(/^(The|A|An)\s+/, '').split(/\s+/)[0])),
      h('button.icon-btn.sm', { title: 'Who is in the scene', on: { click: membersDialog } }, icon('users', 14)));
  }
  const describeBtn = h('span.split-btn',
    h('button.icon-btn', { title: 'Describe the scene in more detail (does not move the story)', on: { click: () => !ctrl && run({ mode: 'describe', focus: 'scene' }) } }, icon('eye', 15), h('span.lbl', 'Describe')),
    h('button.icon-btn.split-more', { title: 'Describe the people, the place, or something specific', on: { click: (e) => !ctrl && describeMenu(e.currentTarget) } }, icon('down', 11)));
  const tools = h('div.comp-row', speakers, h('span.grow'), describeBtn,
    isStory() ? h('button.icon-btn', { title: 'Steer the next passage without acting (e.g. “skip to nightfall”, “someone knocks”)', on: { click: async () => {
      if (ctrl) return;
      const v = await ask('Direct the story', { placeholder: 'e.g. skip to nightfall · a stranger arrives · Bruen finally tells the truth', ok: 'Write it' });
      if (v) run({ mode: 'reply', instruction: v });
    } } }, icon('scroll', 15), h('span.lbl', 'Direct')) : null,
    isStory() ? h('button.icon-btn', { title: 'Next passage (you wait and watch)', on: { click: () => !ctrl && run({ mode: 'reply' }) } }, icon('play', 15), h('span.lbl', 'Next')) : null,
    isGroup() ? h('button.icon-btn', { title: 'Let the next character speak (no message from you)', on: { click: () => !ctrl && run({ mode: 'reply', speakerId: forcedSpeaker }) } }, icon('play', 15), h('span.lbl', 'Next')) : null,
    h('button.icon-btn', { title: S.chat.persona?.use_voice ? `Impersonate: write your line in ${S.chat.persona.name}'s voice` : 'Impersonate: draft your next line', on: { click: () => !ctrl && impersonate(input) } }, icon('wand', 15), h('span.lbl', 'Impersonate')),
    sendBtn);
  composerEl.append(h('div.composer', h('div.comp-box', input, tools)));
  fit();
  composerEl._send = sendBtn;
}

// What slash commands can reach: the open chat and the composer's own actions.
function slashCtx(input) {
  return {
    chat: S.chat, isGroup: isGroup(), isStory: isStory(),
    members: (S.chat?.members || []).map((m) => ({ ...(S.characters.find((c) => c.id === m.id) || {}), ...m })),
    input, run, speaker: () => forcedSpeaker,
    impersonate: () => impersonate(input),
    add: (msg) => { S.chat.messages.push(msg); drawMessages(); $('#main').scrollTop = $('#main').scrollHeight; },
    panel: (tab) => { if (tab ? S.rightPanel !== tab : S.rightPanel) panel(tab || S.rightPanel); }, // open that panel (null closes), never toggles it shut
    refreshPanel: () => renderRightPanel(true),
    redraw: () => { renderTopbar(); drawComposer(); drawMessages(); renderRightPanel(true); },
    personaDialog, narrationDialog,
  };
}

async function sendUser(input) {
  const raw = input.value.trim();
  if (raw.startsWith('/') && !raw.startsWith('//')) {
    input.value = ''; input.style.height = ''; localSet(`draft:${S.chat.id}`, '');
    const r = await runSlash(raw, slashCtx(input));
    if (r?.restore && !input.value) { input.value = raw; input.dispatchEvent(new Event('input')); }
    return;
  }
  const text = raw.startsWith('//') ? raw.slice(1) : raw;
  if (text) {
    const msg = await post(`/api/chats/${S.chat.id}/messages`, { content: text });
    input.value = ''; input.style.height = ''; localSet(`draft:${S.chat.id}`, '');
    S.chat.messages.push(msg);
    drawMessages();
    $('#main').scrollTop = $('#main').scrollHeight;
  }
  await run({ mode: 'reply', speakerId: forcedSpeaker });
}

async function impersonate(input) {
  const prev = input.value;
  input.value = ''; input.placeholder = 'Writing your line…';
  await run({ mode: 'impersonate' }, {
    text: (d) => { input.value = d.text; input.dispatchEvent(new Event('input')); },
    done: (d) => { if (d.impersonation) { input.value = d.impersonation; input.dispatchEvent(new Event('input')); input.focus(); } },
  });
  if (!input.value) input.value = prev;
  input.placeholder = 'What do you do or say?';
}

function setBusy(on) {
  const b = composerEl?._send;
  if (!b) return;
  b.classList.toggle('busy', on);
  clear(b).append(icon(on ? 'stop' : 'send', on ? 14 : 16));
  b.title = on ? 'Stop' : 'Send (Enter)';
}

/** Run a generation. extra handlers override (used by impersonate). */
async function run(opts, extra = null) {
  if (ctrl) return;
  ctrl = new AbortController();
  setBusy(true);
  const main = $('#main');
  let pending = null; let pendingBody = null; let target = null;
  const stick = () => { if (main.scrollHeight - main.scrollTop - main.clientHeight < 160) main.scrollTop = main.scrollHeight; };
  setStatus(opts.mode === 'impersonate' ? 'Writing your line…' : opts.mode === 'describe' ? 'Describing the scene…' : 'Choosing who speaks…');
  const paint = (t) => { if (isStory() && opts.mode !== 'describe') pendingBody.replaceChildren(...storyBody(t).childNodes); else pendingBody.innerHTML = renderRP(t); };
  const handlers = {
    start: (d) => {
      setStatus(opts.mode === 'impersonate' ? `Writing as ${d.speaker.name}…` : opts.mode === 'describe' ? `Describing the scene · ${shortModel(d.model)}` : `${d.speaker.name} is answering · ${shortModel(d.model)}`);
      if (opts.mode === 'impersonate') return;
      if (d.messageId) {
        target = listEl.querySelector(`article[data-id="${d.messageId}"]`);
        pendingBody = target?.querySelector('.msg-body');
        if (pendingBody && (opts.mode === 'swipe' || opts.mode === 'describe')) pendingBody.innerHTML = '<p><span class="thinking"><i></i><i></i><i></i></span></p>';
      } else {
        const who = memberById(d.speaker.id) || d.speaker;
        pendingBody = h('div.msg-body' + (isStory() && !d.speaker.describe ? '.story-body' : ''), h('p', h('span.thinking', h('i'), h('i'), h('i'))));
        pending = d.speaker.describe ? h('article.msg.scene-desc.streaming', h('header.scene-head', icon('eye', 14), h('span', 'Describing…')), pendingBody)
          : isStory() ? h('article.msg.char.story-msg.streaming', pendingBody)
          : h('article.msg.char.streaming', h('header.msg-head', avatar(who, 30), h('span.msg-name', who.name)), pendingBody);
        listEl.append(pending);
        listEl.querySelector('.chat-empty')?.remove();
      }
      stick();
    },
    text: (d) => { if (pendingBody) { paint(d.text); stick(); } },
    replace: (d) => { if (pendingBody) paint(d.text); toast(d.echo ? `Rewrote ${d.fixed.length > 1 ? `${d.fixed.length} lines` : 'a line'} that echoed you.` : `Fixed ${d.fixed.length} banned phrase${d.fixed.length > 1 ? 's' : ''}: rewrote only that line.`); },
    done: (d) => {
      if (d.spend !== undefined) setSpend(d.spend);
      if (d.message) {
        const i = S.chat.messages.findIndex((x) => x.id === d.message.id);
        if (i >= 0) S.chat.messages[i] = d.message; else S.chat.messages.push(d.message);
        if (d.meter) { S.chat.meters = [...(S.chat.meters || []).filter((x) => x.characterId !== d.meter.characterId), d.meter]; }
        if (d.meters) S.chat.meters = d.meters;
        if (d.newcomers?.length && S.settings.gen?.storyCreates !== false) toast(`New in the story: ${d.newcomers.join(', ')}. Writing their character card…`);
        if (d.joined?.length) { reloadChat(); toast(`${d.joined.map((id) => S.characters.find((c) => c.id === id)?.name).filter(Boolean).join(', ')} joined the story.`); }
        drawMessages(); stick(); renderRightPanel(true);
        if (opts.mode !== 'impersonate' && (S.settings.gen?.codexMode !== 'manual' || d.newcomers?.length)) followCodex(S.chat.id);
      }
    },
    error: (d) => { toast(d.error, 'error'); pending?.remove(); if (target) drawMessages(); },
    tone: (d) => {
      const m = S.chat.messages.find((x) => x.id === d.messageId);
      if (m) { m.meta = { ...(m.meta || {}), tone: { score: d.score, drift: d.drift } }; drawMessages(); }
      if (d.retry) toneRetry = d;
      else if (d.score <= 2) toast(`Still off tone (${d.score}/5): ${d.drift}`, 'warn');
    },
    ...(extra || {}),
  };
  let toneRetry = null;
  try {
    await stream('/api/generate', { chatId: S.chat.id, ...opts }, handlers, ctrl.signal);
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message, 'error');
    else { toast('Stopped.'); pending?.remove(); reloadChat(); }
  } finally {
    ctrl = null; setBusy(false); setStatus('');
    refresh().catch(() => {});
  }
  // strict tone: a reply that came out clearly off tone gets one new version with a direction to fix it
  if (toneRetry) {
    toast(`Off tone (${toneRetry.score}/5: ${toneRetry.drift}). Writing a new version…`);
    await run({ mode: 'swipe', messageId: toneRetry.messageId, toneRetry: true, instruction: `Keep the tone ${toneRetry.label}. Fix this: ${toneRetry.drift}.` });
  }
}
