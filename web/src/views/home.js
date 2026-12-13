// Home: recent chats, the character gallery, and the ways to make a character (import, forge, blank).
import { tonePicker } from './tone.js';
import { api, post } from '../api.js';
import { h, clear, icon, toast, modal, timeAgo } from '../dom.js';
import { S, avatarUrl } from '../state.js';
import { refresh, navigate } from '../main.js';
import { avatar, avatarStack } from './sidebar.js';
import { worldSelect } from './worlds.js';
import { assistButton } from './assist.js';

function greeting() {
  const hr = new Date().getHours();
  return hr < 5 ? 'Late night' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
}

export function renderHome(main) {
  const wrap = h('div.shelf');
  const lastChat = S.chats[0];
  wrap.append(h('header.shelf-head',
    h('div', h('h1.shelf-title', `${greeting()}.`),
      h('p.shelf-sub', `${S.characters.length} character${S.characters.length === 1 ? '' : 's'} · ${S.chats.length} chat${S.chats.length === 1 ? '' : 's'}`)),
    lastChat ? h('a.btn.primary.continue', { href: `#/c/${lastChat.id}` }, 'Continue ', h('em', lastChat.title), icon('right', 15)) : null));

  wrap.append(h('div.actions',
    actionCard('upload', 'Import cards', 'SillyTavern PNG or JSON cards, with their lorebooks. Voices are drafted automatically.', importCards),
    actionCard('wand', 'Forge from an idea', 'One line in, a full card out: greeting, voice profile and starter lines.', () => forgeDialog()),
    actionCard('edit', 'Blank character', 'Write the card yourself. The voice drafts itself once there is a description.', async () => { const r = await post('/api/characters', { name: 'New character' }); await refresh(); navigate(`#/ch/${r.id}/card`); }),
    actionCard('users', 'New chat', 'Talk with one character, or a few taking turns.', () => newChatDialog()),
    actionCard('book', 'New story', 'A whole world written like a book: a narrator and every character in their own voice.', () => newChatDialog([], { kind: 'story' }))));

  if (S.chats.length) {
    const row = h('div.chat-row');
    for (const c of S.chats.slice(0, 6)) {
      row.append(h('a.chat-card', { href: `#/c/${c.id}` }, h('div.cc-top', avatarStack(c.members, 40), h('div.cc-meta', h('div.cc-title', c.title), h('div.cc-time', timeAgo(c.updated)))),
        h('div.cc-last', c.last || '—')));
    }
    wrap.append(h('h2.section', 'Recent chats'), row);
  }

  const groups = [...S.worlds.map((w) => [w, S.characters.filter((c) => c.world_id === w.id)]), [null, S.characters.filter((c) => !c.world_id)]].filter(([, l]) => l.length);
  const grids = [];
  for (const [w, group] of groups) {
  const grid = h('div.char-grid');
  grids.push(groups.length > 1 || w ? h('h3.world-head', w ? h('a', { href: `#/w/${w.id}` }, icon('globe', 14), w.name) : h('span', icon('users', 14), 'No world'), w?.theme ? h('span.muted', ` · ${w.theme}`) : null) : null, grid);
  for (const c of group) {
    grid.append(h('div.char-card',
      h('a.portrait', { href: `#/ch/${c.id}`, style: c.avatar ? { backgroundImage: `url("${avatarUrl(c.avatar)}")` } : { '--hue': (c.id * 47) % 360 } },
        c.avatar ? null : h('span.portrait-initial', c.name.slice(0, 1)),
        h('span.portrait-name', c.name),
        c.voice_status === 'drafting' ? h('span.portrait-badge', icon('voice', 12), 'drafting voice') : c.voice_status === 'error' ? h('span.portrait-badge.err', 'voice draft failed') : null),
      h('div.char-info', h('div.ci-blurb', c.blurb || ''),
        h('div.row', h('button.chip', { on: { click: async () => { const r = await post('/api/chats', { character_ids: [c.id] }); await refresh(); navigate(`#/c/${r.id}`); } } }, icon('chat', 13), 'Chat'),
          h('a.chip.ghost', { href: `#/ch/${c.id}/voice` }, icon('voice', 13), 'Voice'),
          c.lines ? h('span.muted.small', `${c.lines} lines`) : null))));
  }
  }
  wrap.append(h('h2.section', 'Characters'), ...(S.characters.length ? grids.filter(Boolean) : [h('p.muted', 'No characters yet. Import a few SillyTavern cards or forge one.')]));
  main.append(wrap);
}

function actionCard(ic, title, sub, run) {
  return h('button.action-card', { on: { click: run } }, h('span.ac-icon', icon(ic, 20)), h('span.ac-title', title), h('span.ac-sub', sub));
}

export function importCards() {
  const file = h('input', { type: 'file', multiple: true, accept: '.png,.json,image/png,application/json', hidden: true });
  file.addEventListener('change', async () => {
    const files = [...file.files];
    let ok = 0; let lastId = null;
    for (const f of files) {
      try {
        const r = await api('POST', `/api/characters/import?name=${encodeURIComponent(f.name)}`, f);
        ok++; lastId = r.id;
        toast(`Imported ${r.name}${r.lorebook ? ' with its lorebook' : ''}. Drafting the voice…`);
      } catch (e) { toast(`${f.name}: ${e.message}`, 'error'); }
    }
    await refresh();
    if (ok === 1 && lastId) navigate(`#/ch/${lastId}`);
    else if (ok) navigate('#/');
    // poll until drafts finish
    if (ok) pollDrafts();
  });
  document.body.append(file);
  file.click();
  setTimeout(() => file.remove(), 60000);
}

let polling = null;
export function pollDrafts() {
  if (polling) return;
  polling = setInterval(async () => {
    await refresh();
    if (!S.characters.some((c) => c.voice_status === 'drafting')) { clearInterval(polling); polling = null; if (S.route.view === 'home') navigate('#/'); }
  }, 4000);
}

export function forgeDialog(worldId = null) {
  const idea = h('textarea.field', { rows: 4, placeholder: 'e.g. a retired mercenary who runs a noodle stall and pretends she never fought; dry, tired, secretly kind' });
  const name = h('input.field', { placeholder: 'Name (optional)' });
  const explicit = h('input', { type: 'checkbox', checked: S.settings?.gen?.content === 'explicit' });
  const world = worldSelect(worldId, { includeNone: true });
  const btn = h('button.btn.primary', { type: 'submit' }, icon('wand', 15), 'Forge');
  const status = h('p.muted.small');
  const form = h('form.ask', { on: { submit: async (e) => {
    e.preventDefault();
    if (!idea.value.trim()) return;
    btn.disabled = true; status.textContent = 'Forging the card, voice and lines (about half a minute)…';
    try {
      const r = await post('/api/forge', { idea: idea.value, name: name.value, explicit: explicit.checked, world_id: Number(world.value) || null });
      m.close(); await refresh(); toast('Forged. Check the voice and lines before chatting.'); navigate(`#/ch/${r.id}/card`);
    } catch (x) { status.textContent = x.message; btn.disabled = false; }
  } } }, h('h3', 'Forge a character'), idea, name, h('label.lbl', 'World (the character is written to fit it)', world), h('label.check', explicit, h('span', 'Adult content allowed')), status,
  h('div.row.end', h('button.btn.ghost', { type: 'button', on: { click: () => m.close() } }, 'Cancel'), btn));
  const m = modal(form);
  setTimeout(() => idea.focus(), 30);
}

export function newChatDialog(preselect = [], { kind = 'character', worldId = null } = {}) {
  let mode = kind;
  const chosen = new Set(preselect);
  let storyWorld = worldId || S.worlds.find((w) => S.characters.some((c) => c.world_id === w.id))?.id || S.worlds[0]?.id || null;
  const storyCast = new Set();
  const resetCast = () => { storyCast.clear(); for (const c of S.characters) if (c.world_id === storyWorld) storyCast.add(c.id); };
  resetCast();
  const box = h('form.ask.newchat');
  const persona = h('select.field', S.personas.map((p) => h('option', { value: p.id, selected: !!p.is_default }, p.name)));
  const narration = h('select.field', [['asterisk', '*Actions* and "speech"'], ['prose', 'Third person prose'], ['second', 'Second person']].map(([v, l]) => h('option', { value: v }, l)));
  const world = worldSelect('auto', { includeAuto: true });
  const premise = h('textarea.field', { rows: 3, placeholder: 'Optional: where and how it opens. e.g. Dusk at the harbour forge; a courier has been found dead by the old mill.' });
  const worldHint = h('p.hint');
  let tone = null; let toneTouched = false;
  const toneFor = (wid) => S.worlds.find((w) => w.id === wid)?.tone || null;
  const list = h('div.pick-list');
  const btn = h('button.btn.primary', { type: 'submit' }, 'Start chat');
  const draw = () => {
    clear(box);
    const tabs = h('div.seg.kind-seg',
      h('button' + (mode === 'character' ? '.on' : ''), { type: 'button', on: { click: () => { mode = 'character'; draw(); } } }, icon('chat', 14), 'Character chat'),
      h('button' + (mode === 'story' ? '.on' : ''), { type: 'button', on: { click: () => { mode = 'story'; draw(); } } }, icon('book', 14), 'Story'));
    clear(list);
    if (mode === 'character') {
      const groups = [...S.worlds.map((w) => [w, S.characters.filter((c) => c.world_id === w.id)]), [null, S.characters.filter((c) => !c.world_id)]].filter(([, l]) => l.length);
      for (const [w, group] of groups) {
        if (groups.length > 1 || w) list.append(h('div.pick-group', icon(w ? 'globe' : 'users', 12), w ? w.name : 'No world', w?.theme ? h('span.muted', ` · ${w.theme}`) : null));
        for (const c of group) {
          list.append(h('button.pick' + (chosen.has(c.id) ? '.on' : ''), { type: 'button', on: { click: () => { chosen.has(c.id) ? chosen.delete(c.id) : chosen.add(c.id); draw(); } } },
            avatar(c, 36), h('span.pick-name', c.name), h('span.pick-check', chosen.has(c.id) ? icon('check', 15) : null)));
        }
      }
      if (!S.characters.length) list.append(h('p.muted', 'No characters yet.'));
      const ws = new Set([...chosen].map((id) => S.characters.find((c) => c.id === id)?.world_id).filter(Boolean));
      worldHint.textContent = ws.size > 1 ? 'These characters come from different worlds; the chat uses the world you pick here.' : '';
      btn.textContent = chosen.size > 1 ? `Start group chat (${chosen.size})` : 'Start chat';
      box.append(h('h3', 'New chat'), tabs, h('p.muted.small', 'Talk with one character (or a few, each answering in turn as their own message).'), list,
        h('div.two', h('label.lbl', 'You play as', persona), h('label.lbl', 'Narration', narration)),
        h('label.lbl', 'World', world), worldHint,
        h('div.lbl', h('span', 'Tone'), tonePicker(tone, (v) => { tone = v; toneTouched = true; }, { compact: true })));
    } else {
      const wsel = h('select.field', S.worlds.map((w) => h('option', { value: w.id, selected: w.id === storyWorld }, w.theme ? `${w.name} · ${w.theme}` : w.name)));
      wsel.addEventListener('change', () => { storyWorld = Number(wsel.value); resetCast(); if (!toneTouched) tone = toneFor(storyWorld); draw(); });
      if (!S.worlds.length) box.append(h('p.muted', 'No worlds yet.'));
      const w = S.worlds.find((x) => x.id === storyWorld);
      const inWorld = S.characters.filter((c) => c.world_id === storyWorld);
      for (const c of inWorld) {
        list.append(h('button.pick' + (storyCast.has(c.id) ? '.on' : ''), { type: 'button', on: { click: () => { storyCast.has(c.id) ? storyCast.delete(c.id) : storyCast.add(c.id); draw(); } } },
          avatar(c, 36), h('span.pick-name', c.name), h('span.pick-check', storyCast.has(c.id) ? icon('check', 15) : null)));
      }
      if (!inWorld.length) list.append(h('div.empty-cast', 'No characters in this world yet. The narrator will create people as the story needs them, or you can add characters to this world from their page.'));
      btn.textContent = 'Start story';
      box.append(h('h3', 'New story'), tabs,
        h('p.muted.small', 'You play your persona; the story answers in short turns, with each character speaking in their own named paragraph and voice. Other characters from the world, and new people the story needs, can walk in.'),
        h('label.lbl', 'World', wsel), h('p.hint', w?.description ? w.description.slice(0, 220) + (w.description.length > 220 ? '…' : '') : w?.theme ? w.theme : 'This world has no setting description yet. Add one on the Worlds page so the narrator knows the tone.'),
        h('div.cast-head', h('span', `Cast · ${storyCast.size} of ${inWorld.length}`), inWorld.length ? h('button.link', { type: 'button', on: { click: () => { if (storyCast.size === inWorld.length) storyCast.clear(); else inWorld.forEach((c) => storyCast.add(c.id)); draw(); } } }, storyCast.size === inWorld.length ? 'None' : 'All') : null), list,
        h('label.lbl', 'You play as', persona),
        h('div.lbl', h('span', 'Tone', w?.tone ? h('span.muted.small', ' (this world’s default)') : null), tonePicker(toneTouched ? tone : (tone = toneFor(storyWorld)), (v) => { tone = v; toneTouched = true; }, { compact: true })),
        h('div.lbl', h('div.lbl-row', h('span', 'Opening'), assistButton({ kind: 'story_opening', small: true, label: 'Suggest', fields: { premise }, context: () => ({ worldId: storyWorld, cast: [...storyCast] }) })), premise));
    }
    box.append(h('div.row.end', h('button.btn.ghost', { type: 'button', on: { click: () => m.close() } }, 'Cancel'), btn));
  };
  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    let r;
    if (mode === 'story') {
      if (!storyWorld) { toast('Create a world first (Worlds page).'); return; }
      r = await post('/api/chats', { kind: 'story', world_id: storyWorld, character_ids: [...storyCast], persona_id: Number(persona.value) || null, premise: premise.value, tone });
    } else {
      if (!chosen.size) { toast('Pick at least one character.'); return; }
      r = await post('/api/chats', { character_ids: [...chosen], persona_id: Number(persona.value) || null, narration: narration.value, world_id: world.value === 'auto' ? null : Number(world.value), tone: toneTouched ? tone : undefined });
    }
    m.close(); await refresh(); navigate(`#/c/${r.id}`);
  });
  const m = modal(box);
  m.box.classList.add('dialog-wide');
  draw();
}
