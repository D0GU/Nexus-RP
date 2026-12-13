// Worlds: themed settings that group characters and chats. A world's theme + description go into every
// reply of its chats; its world-wide codex entries are shared by all of them.
import { tonePicker } from './tone.js';
import { get, post, patch, del, api } from '../api.js';
import { h, clear, icon, toast, modal, ask, confirmBox, timeAgo } from '../dom.js';
import { S } from '../state.js';
import { refresh, navigate } from '../main.js';
import { avatar, avatarStack, popMenu } from './sidebar.js';
import { forgeDialog, pollDrafts, newChatDialog } from './home.js';
import { assistButton } from './assist.js';

const KIND_TITLE = { person: 'People', place: 'Places', object: 'Objects', concept: 'Concepts', faction: 'Factions' };
export const THEME_IDEAS = ['High fantasy', 'Grimdark fantasy', 'Cozy fantasy', 'Cultivation / xianxia', 'LitRPG / system', 'Cyberpunk', 'Space opera',
  'Post-apocalyptic', 'Modern day', 'Urban fantasy', 'Gothic horror', 'Victorian mystery', 'Western', 'Historical'];

export const worldName = (id) => S.worlds?.find((w) => w.id === id)?.name || null;

export async function renderWorlds(main, id) {
  if (id) return renderWorld(main, id);
  document.title = 'Worlds · Nexus';
  const wrap = h('div.shelf');
  wrap.append(h('header.shelf-head', h('div', h('h1.shelf-title', 'Worlds'),
    h('p.shelf-sub', 'Themed settings. Characters belong to one; chats inherit it from their characters. The theme and description go into every reply, and world-wide codex entries are shared across its chats.')),
  h('button.btn.primary', { on: { click: () => worldDialog() } }, icon('plus', 15), 'New world')));
  const grid = h('div.world-grid');
  for (const w of S.worlds) {
    const chars = S.characters.filter((c) => c.world_id === w.id);
    grid.append(h('a.world-card', { href: `#/w/${w.id}` },
      h('div.wc-top', h('span.wc-icon', icon('globe', 18)), h('div.grow', h('div.wc-name', w.name), w.theme ? h('div.wc-theme', w.theme) : h('div.wc-theme.muted', 'No theme yet'))),
      w.description ? h('p.wc-desc', w.description) : null,
      h('div.wc-foot', chars.length ? avatarStackMany(chars, 26) : null, h('span.muted.small', `${w.characters} character${w.characters === 1 ? '' : 's'} · ${w.chats} chat${w.chats === 1 ? '' : 's'} · ${w.entries} shared entr${w.entries === 1 ? 'y' : 'ies'}`))));
  }
  wrap.append(grid);
  const loose = S.characters.filter((c) => !c.world_id);
  if (loose.length) {
    wrap.append(h('h2.section', 'Not in a world yet'), h('p.muted.small', 'Their chats go to the world you pick when starting them (or the default world).'),
      h('div.loose-row', loose.map((c) => h('a.loose', { href: `#/ch/${c.id}` }, avatar(c, 30), h('span', c.name)))));
  }
  main.append(wrap);
}

function avatarStackMany(chars, size) {
  return h('span.av-row', chars.slice(0, 6).map((c) => avatar(c, size)), chars.length > 6 ? h('span.muted.small', ` +${chars.length - 6}`) : null);
}

export function worldDialog(w = null, after = null) {
  const name = h('input.field', { value: w?.name || '', placeholder: 'e.g. The Shattered Coast' });
  const theme = h('input.field', { value: w?.theme || '', placeholder: 'e.g. Grimdark fantasy', list: 'theme-ideas' });
  const ideas = h('datalist#theme-ideas', THEME_IDEAS.map((t) => h('option', { value: t })));
  const desc = h('textarea.field', { rows: 7, placeholder: 'The setting in a paragraph or two: era and technology, magic (or none), the tone, who holds power, how people talk. Sent with every reply in this world.' });
  desc.value = w?.description || '';
  let tone = w?.tone || null;
  const form = h('form.ask', { on: { submit: async (e) => {
    e.preventDefault();
    if (!name.value.trim()) return;
    try {
      const body = { name: name.value, theme: theme.value, description: desc.value, tone };
      const r = w ? await patch(`/api/worlds/${w.id}`, body) : await post('/api/worlds', body);
      m.close(); await refresh();
      if (after) after(r); else navigate(`#/w/${r.id}`);
    } catch (x) { toast(x.message, 'error'); }
  } } }, h('div.dialog-head', h('h3', w ? `Edit ${w.name}` : 'New world'), assistButton({ kind: 'world', fields: { name, theme, description: desc } })),
  h('label.lbl', 'Name', name), h('label.lbl', 'Theme', theme, ideas), h('label.lbl', 'Setting', desc),
  h('div.lbl', h('span', 'Default tone for new chats and stories here'), tonePicker(tone, (v) => { tone = v; }, { compact: true })),
  h('div.row.end', h('button.btn.ghost', { type: 'button', on: { click: () => m.close() } }, 'Cancel'), h('button.btn.primary', { type: 'submit' }, w ? 'Save' : 'Create')));
  const m = modal(form);
  m.box.classList.add('dialog-wide');
  setTimeout(() => name.focus(), 30);
}

async function renderWorld(main, id) {
  const d = await get(`/api/worlds/${id}`);
  const w = d.world;
  document.title = `${w.name} · Nexus`;
  const wrap = h('div.shelf.world-page');
  wrap.append(h('header.shelf-head',
    h('div.grow', h('h1.shelf-title', w.name), h('p.shelf-sub', w.theme || 'No theme yet')),
    h('button.btn.primary', { on: { click: () => newChatDialog([], { kind: 'story', worldId: w.id }) } }, icon('book', 15), 'New story'),
    h('button.btn.ghost', { on: { click: () => worldDialog(w, () => navigate(`#/w/${w.id}`)) } }, icon('edit', 15), 'Edit'),
    h('button.icon-btn', { title: 'More', on: { click: (e) => popMenu(e.currentTarget, [
      { label: 'Delete world', icon: 'trash', danger: true, run: async () => {
        if (!await confirmBox(`Delete ${w.name}?`, 'Its characters stay (they just leave the world) and its world-wide codex entries are deleted. Worlds that still have chats cannot be deleted.')) return;
        try { await del(`/api/worlds/${w.id}`); await refresh(); navigate('#/w'); } catch (x) { toast(x.message, 'error'); }
      } },
    ]) } }, icon('dots'))));
  wrap.append(h('div.world-desc', w.description ? h('p', w.description) : h('p.muted', 'No setting description. Add one so replies, forged characters and the codex stay in this world’s tone.')));

  // characters
  const addChar = h('button.chip', { on: { click: (e) => addCharacterMenu(e.currentTarget, w) } }, icon('plus', 13), 'Add character');
  const importBtn = h('button.chip.ghost', { on: { click: () => importInto(w) } }, icon('upload', 13), 'Import cards');
  const forgeBtn = h('button.chip.ghost', { on: { click: () => forgeDialog(w.id) } }, icon('wand', 13), 'Forge one');
  wrap.append(h('div.section-row', h('h2.section', `Characters · ${d.characters.length}`), h('span.grow'), addChar, importBtn, forgeBtn));
  const grid = h('div.world-chars');
  for (const c of d.characters) {
    grid.append(h('div.wchar', h('a.wchar-main', { href: `#/ch/${c.id}` }, avatar(c, 44), h('span.wchar-text', h('span.wchar-name', c.name), h('span.wchar-blurb', c.blurb || ''))),
      h('button.icon-btn.sm', { title: 'Remove from this world', on: { click: async () => { await patch(`/api/characters/${c.id}`, { world_id: null }); await refresh(); navigate(`#/w/${w.id}`); } } }, icon('x', 13))));
  }
  if (!d.characters.length) grid.append(h('p.muted.small', 'No characters yet. Add existing ones, import cards straight into this world, or forge one that fits it.'));
  wrap.append(grid);

  // chats
  wrap.append(h('h2.section', `Chats · ${d.chats.length}`));
  if (d.chats.length) {
    const row = h('div.chat-row');
    for (const c of d.chats.slice(0, 9)) row.append(h('a.chat-card', { href: `#/c/${c.id}` }, h('div.cc-top', avatarStack(c.members, 40), h('div.cc-meta', h('div.cc-title', c.title), h('div.cc-time', timeAgo(c.updated)))), h('div.cc-last', c.last || '—')));
    wrap.append(row);
  } else wrap.append(h('p.muted.small', 'No chats in this world yet.'));

  // shared codex
  wrap.append(h('h2.section', `Shared codex · ${d.entries.length}`),
    h('p.muted.small', 'People, places, objects, concepts and factions made world-wide from a chat’s Story panel. Every chat in this world can use them.'));
  const kinds = Object.keys(KIND_TITLE).filter((k) => d.entries.some((e) => e.kind === k));
  for (const k of kinds) {
    wrap.append(h('h3.sub', KIND_TITLE[k]), h('div.wcx-list', d.entries.filter((e) => e.kind === k).map((e) => h('div.wcx',
      h('div.row', h('strong', e.name), e.aliases.length ? h('span.muted.small', ` · ${e.aliases.join(', ')}`) : null, h('span.grow'),
        h('button.icon-btn.sm', { title: 'Edit', on: { click: () => editShared(e, w) } }, icon('edit', 13)),
        h('button.icon-btn.sm', { title: 'Delete', on: { click: async () => { if (!await confirmBox(`Delete “${e.name}”?`, 'Every chat in this world loses it.')) return; await del(`/api/codex/${e.id}`); navigate(`#/w/${w.id}`); } } }, icon('trash', 13))),
      h('p.small', e.summary), e.details ? h('p.small.muted.pre', e.details) : null))));
  }
  main.append(wrap);
}

function addCharacterMenu(anchor, w) {
  const others = S.characters.filter((c) => c.world_id !== w.id);
  if (!others.length) { toast('Every character is already here.'); return; }
  popMenu(anchor, others.map((c) => ({ label: `${c.name}${c.world_id ? `  (from ${worldName(c.world_id)})` : ''}`, icon: 'user', run: async () => {
    await patch(`/api/characters/${c.id}`, { world_id: w.id }); await refresh(); navigate(`#/w/${w.id}`); toast(`${c.name} now lives in ${w.name}.`);
  } })));
}

function importInto(w) {
  const file = h('input', { type: 'file', multiple: true, accept: '.png,.json,image/png,application/json', hidden: true });
  file.addEventListener('change', async () => {
    let ok = 0;
    for (const f of [...file.files]) {
      try { const r = await api('POST', `/api/characters/import?name=${encodeURIComponent(f.name)}&world=${w.id}`, f); ok++; toast(`Imported ${r.name} into ${w.name}. Drafting the voice…`); }
      catch (e) { toast(`${f.name}: ${e.message}`, 'error'); }
    }
    await refresh(); navigate(`#/w/${w.id}`);
    if (ok) pollDrafts();
  });
  document.body.append(file); file.click(); setTimeout(() => file.remove(), 60000);
}

function editShared(e, w) {
  const name = h('input.field', { value: e.name });
  const aliases = h('input.field', { value: e.aliases.join(', ') });
  const summary = h('textarea.field', { rows: 3 }); summary.value = e.summary;
  const details = h('textarea.field', { rows: 5 }); details.value = e.details;
  const form = h('form.ask', { on: { submit: async (ev) => {
    ev.preventDefault();
    await patch(`/api/codex/${e.id}`, { name: name.value, aliases: aliases.value.split(',').map((s) => s.trim()).filter(Boolean), summary: summary.value, details: details.value });
    m.close(); navigate(`#/w/${w.id}`);
  } } }, h('h3', `Edit ${e.name}`), h('label.lbl', 'Name', name), h('label.lbl', 'Other names', aliases), h('label.lbl', 'Summary', summary), h('label.lbl', 'Facts', details),
  h('div.row.end', h('button.btn.ghost', { type: 'button', on: { click: () => m.close() } }, 'Cancel'), h('button.btn.primary', { type: 'submit' }, 'Save')));
  const m = modal(form);
}

/** A <select> of worlds. includeNone adds "No world"; includeAuto adds "From the characters". */
export function worldSelect(value, { includeNone = false, includeAuto = false } = {}) {
  return h('select.field', [
    includeAuto ? h('option', { value: 'auto', selected: value === 'auto' }, 'From the characters') : null,
    includeNone ? h('option', { value: '', selected: !value }, 'No world') : null,
    ...S.worlds.map((w) => h('option', { value: w.id, selected: value === w.id }, w.theme ? `${w.name} · ${w.theme}` : w.name)),
  ]);
}
