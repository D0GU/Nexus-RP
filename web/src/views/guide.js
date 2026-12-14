// Quick start guide: shown after login until the user ticks "don't show again" (saved per user on the server);
// always reachable from the ? in the sidebar.
import { put } from '../api.js';
import { h, icon, modal } from '../dom.js';
import { S } from '../state.js';

const CARDS = [
  ['users', 'Characters', [
    'Import SillyTavern PNG or JSON cards from the Characters tab, or make one with “Help me write the card”.',
    'Each character has its own world, lore and gallery.']],
  ['voice', 'Voice', [
    'The Voice tab controls how a character talks: sliders, signature phrases, a never-say list and dialect.',
    'Line bank holds sample lines; Test bench tries a voice out before you chat.']],
  ['chat', 'Chats', [
    '<b>New chat</b> starts a one-on-one or group chat.',
    'Enter sends, Shift+Enter adds a new line. Write *actions* in asterisks and "speech" in quotes.']],
  ['book', 'Story chats', [
    'A narrator runs a whole world: each character speaks under their own name, and you play your persona.',
    'New people the narrator introduces become characters in that world.']],
  ['refresh', 'Regenerate', [
    '↻ on a reply writes a new version; ← and → flip between versions.',
    'The ▾ menu adds a direction (“shorter, angrier”), another model, or another character saying it.']],
  ['scroll', 'Slash commands', [
    'Type <b>/</b> in the message box for commands: <b>/roll 2d6</b>, <b>/sys</b> a narrator note, <b>/as Kiki …</b>, <b>/scene</b>, <b>/remember</b>, <b>/pic</b>, <b>/lore</b>.',
    '<b>/help</b> lists them all. Tab completes, Enter runs; start with // to send a message that begins with a slash.']],
  ['eye', 'Describe & impersonate', [
    '<b>Describe</b> under the message box asks for more detail about the scene, the people or the place.',
    '<b>Impersonate</b> writes your next message for you, in your persona’s voice.']],
  ['codex', 'Story codex', [
    'People, places, objects and events are collected automatically as you play; +N chips show what a reply added.',
    'Open it from the Story icon in the top bar. Entries can be promoted to the whole world.']],
  ['globe', 'Worlds & lore', [
    '<b>Worlds</b> group characters under a theme. <b>Lorebooks</b> add facts when their keywords come up.',
    '<b>Personas</b> are who you play.']],
  ['image', 'Galleries', [
    'Each character page has a Gallery tab: add images by upload, drag and drop or paste.',
    'Click a character’s avatar in a chat to open their gallery, or post a picture into the chat.']],
  ['sparkle', 'Let the model help', [
    'Most “new” forms (characters, worlds, personas, lore, openings) have a ✦ button: describe what you want and the model fills in the fields.']],
  ['layers', 'Top bar in a chat', [
    'Choose the model, open the Scene & mood, Summary, Voice meter and Story panels, and see exactly what the model was sent.']],
  ['settings', 'Settings', [
    'Themes and fonts, speech and action colours, models and spend, your password. Ctrl+, opens it; Ctrl+\\ hides the sidebar.']],
];

export function openGuide({ auto = false } = {}) {
  const hide = h('input', { type: 'checkbox', checked: !!S.settings?.ui?.guideHidden });
  const save = () => {
    const ui = { ...(S.settings.ui || {}), guideHidden: hide.checked };
    if (!!S.settings.ui?.guideHidden === hide.checked) return;
    S.settings.ui = ui;
    put('/api/settings/ui', { value: ui }).catch(() => {});
  };
  const para = (t) => { const p = h('p'); p.innerHTML = t; return p; };
  const box = h('div.guide',
    h('div.guide-head', h('div.guide-mark', icon('voice', 22)), h('div', h('h2', `Welcome${S.user ? `, ${S.user.username}` : ''}`), h('p.muted', 'Nexus at a glance. You can open this again any time from the ? in the sidebar.')),
      h('button.icon-btn', { title: 'Close', on: { click: () => m.close() } }, icon('x', 18))),
    h('div.guide-grid', ...CARDS.map(([ic, title, lines]) => h('section.guide-card', h('h3', icon(ic, 16), title), ...lines.map(para)))),
    S.user?.is_admin ? h('p.guide-admin.muted.small', 'As admin you also have Settings → Users: add people, reset passwords and set monthly spending limits.') : null,
    h('div.guide-foot', h('label.check', hide, h('span', 'Don’t show this when I log in')), h('span.grow'),
      h('button.btn.primary', { on: { click: () => m.close() } }, 'Got it')));
  const m = modal(box, { wide: true, onClose: save });
  m.box.classList.add('guide-modal');
  if (auto) sessionStorage.setItem('nexus-guide-shown', '1');
}

/** After login: once per browser session, unless the user turned it off. */
export function maybeShowGuide() {
  if (S.settings?.ui?.guideHidden || sessionStorage.getItem('nexus-guide-shown')) return;
  setTimeout(() => { if (!document.querySelector('.guide-modal')) openGuide({ auto: true }); }, 400);
}
