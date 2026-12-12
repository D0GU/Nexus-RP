// Lorebooks: global, character and chat books; keyword entries with SillyTavern-compatible fields.
import { assistButton } from './assist.js';
import { get, post, patch, del, api } from '../api.js';
import { h, clear, icon, toast, ask, confirmBox } from '../dom.js';
import { S } from '../state.js';
import { refresh, navigate } from '../main.js';
import { chipList } from './voiceeditor.js';

export async function renderLore(main, id) {
  if (id) return renderBook(main, id);
  const wrap = h('div.shelf');
  wrap.append(h('header.shelf-head', h('div', h('h1.shelf-title', 'Lorebooks'), h('p.shelf-sub', 'Entries are added to the prompt only when their keywords come up in the last few messages. Constant entries are always in.'))),
    h('div.row', h('button.btn.primary', { on: { click: async () => { const name = await ask('New global lorebook', { placeholder: 'World name' }); if (!name) return; const r = await post('/api/lorebooks', { name, scope: 'global' }); await refresh(); navigate(`#/lore/${r.id}`); } } }, icon('plus', 14), 'New lorebook'),
      h('button.btn.ghost', { on: { click: importBook } }, icon('upload', 14), 'Import SillyTavern JSON')));
  const groups = { global: 'Global (every chat)', character: 'Character books (chats with that character)', chat: 'Chat books (one chat)' };
  for (const [scope, label] of Object.entries(groups)) {
    const books = S.lorebooks.filter((b) => b.scope === scope);
    if (!books.length) continue;
    wrap.append(h('h2.section', label), h('div.lore-grid', books.map((b) => h('a.lore-card' + (b.enabled ? '' : '.off'), { href: `#/lore/${b.id}` },
      h('span.lc-name', icon('scroll', 15), b.name), h('span.muted.small', `${b.count} entr${b.count === 1 ? 'y' : 'ies'}${b.owner ? ` · ${b.owner}` : ''}${b.enabled ? '' : ' · off'}`)))));
  }
  if (!S.lorebooks.length) wrap.append(h('p.muted', 'No lorebooks yet. Cards you import bring their own.'));
  main.append(wrap);
}

function importBook() {
  const file = h('input', { type: 'file', accept: '.json,application/json' });
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return;
    try { const r = await api('POST', `/api/lorebooks/import?scope=global&name=${encodeURIComponent(f.name)}`, f); toast(`Imported ${r.entries} entries.`); await refresh(); navigate(`#/lore/${r.id}`); }
    catch (e) { toast(e.message, 'error'); }
  });
  file.click();
}

async function renderBook(main, id) {
  const b = await get(`/api/lorebooks/${id}`);
  document.title = `${b.name} · Nexus`;
  const wrap = h('div.shelf.lore-book');
  const enabled = h('input', { type: 'checkbox', checked: !!b.enabled });
  enabled.addEventListener('change', async () => { await patch(`/api/lorebooks/${b.id}`, { enabled: enabled.checked }); refresh(); });
  const depth = h('input.field.num.sm', { type: 'number', min: 1, max: 20, value: b.scan_depth });
  depth.addEventListener('change', async () => { await patch(`/api/lorebooks/${b.id}`, { scan_depth: Number(depth.value) }); });
  const scope = h('select.field.inline-sel', [['global', 'Global'], ['character', 'Character'], ['chat', 'Chat']].map(([v, l]) => h('option', { value: v, selected: b.scope === v }, l)));
  const owner = h('select.field.inline-sel');
  const fillOwner = () => {
    clear(owner);
    const items = scope.value === 'character' ? S.characters.map((c) => [c.id, c.name]) : scope.value === 'chat' ? S.chats.map((c) => [c.id, c.title]) : [];
    owner.hidden = !items.length;
    for (const [v, l] of items) owner.append(h('option', { value: v, selected: v === b.owner_id }, l));
  };
  fillOwner();
  const saveScope = async () => { await patch(`/api/lorebooks/${b.id}`, { scope: scope.value, owner_id: scope.value === 'global' ? null : Number(owner.value) }); refresh(); };
  scope.addEventListener('change', () => { fillOwner(); saveScope(); });
  owner.addEventListener('change', saveScope);
  wrap.append(h('header.shelf-head',
    h('div.grow', h('h1.shelf-title.editable', { title: 'Rename', on: { click: async () => { const v = await ask('Rename lorebook', { value: b.name }); if (v) { await patch(`/api/lorebooks/${b.id}`, { name: v }); await refresh(); navigate(location.hash); } } } }, b.name),
      h('div.row', h('label.switch', enabled, h('span.track'), h('span.sw-text', 'On')), h('span.muted.small', 'Scope'), scope, owner, h('span.muted.small', 'Scan the last'), depth, h('span.muted.small', 'messages'))),
    h('div.row',
      h('a.chip', { href: `/api/lorebooks/${b.id}/export.json` }, icon('download', 12), 'Export'),
      h('button.chip', { on: { click: async () => { if (await confirmBox(`Delete ${b.name}?`, `${b.entries.length} entries.`)) { await del(`/api/lorebooks/${b.id}`); await refresh(); navigate('#/lore'); } } } }, icon('trash', 12), 'Delete'))));
  const list = h('div.entries');
  for (const e of b.entries) list.append(entryEl(e));
  wrap.append(h('div.row', h('button.btn.primary', { on: { click: async () => { const e = await post('/api/entries', { lorebook_id: b.id, keys: [], content: '' }); list.prepend(entryEl(e, true)); } } }, icon('plus', 14), 'New entry')), list);
  main.append(wrap);
}

function entryEl(e, openNow = false) {
  const el = h('details.entry' + (e.enabled ? '' : '.off'), { open: openNow });
  const title = () => e.comment || e.keys.join(', ') || 'New entry';
  const sum = h('summary', h('span.e-title', title()), e.constant ? h('span.badge', 'constant') : null, h('span.muted.small', ` ${e.position === 'depth' ? `depth ${e.depth}` : e.position.replace('_', ' ')} · order ${e.ord}`));
  let t = null;
  const save = (patchObj) => { Object.assign(e, patchObj); clearTimeout(t); t = setTimeout(async () => { try { Object.assign(e, await patch(`/api/entries/${e.id}`, patchObj)); sum.querySelector('.e-title').textContent = title(); } catch (x) { toast(x.message, 'error'); } }, 400); };
  const comment = h('input.field', { value: e.comment, placeholder: 'Title (not sent)' });
  comment.addEventListener('input', () => save({ comment: comment.value }));
  const content = h('textarea.field', { rows: 5, placeholder: 'What the model reads when this triggers. Write it standalone.' });
  content.value = e.content;
  content.addEventListener('input', () => save({ content: content.value }));
  const keysBox = h('div');
  const mkKeys = () => keysBox.replaceChildren(chipList(e.keys, 'Keywords (Enter to add; /regex/ works)', (v) => save({ keys: v })));
  mkKeys();
  const keys = keysBox;
  const sec = chipList(e.secondary, 'Secondary keywords (optional)', (v) => save({ secondary: v }));
  const logic = h('select.field.inline-sel', [['and_any', 'and any of'], ['and_all', 'and all of'], ['not_any', 'and none of'], ['not_all', 'and not all of']].map(([v, l]) => h('option', { value: v, selected: e.logic === v }, l)));
  logic.addEventListener('change', () => save({ logic: logic.value }));
  const pos = h('select.field.inline-sel', [['before_char', 'Before the character'], ['after_char', 'After the character'], ['depth', 'At a depth in the chat']].map(([v, l]) => h('option', { value: v, selected: e.position === v }, l)));
  const depth = h('input.field.num.sm', { type: 'number', min: 0, max: 50, value: e.depth });
  pos.addEventListener('change', () => { save({ position: pos.value }); depth.hidden = pos.value !== 'depth'; });
  depth.hidden = e.position !== 'depth';
  depth.addEventListener('change', () => save({ depth: Number(depth.value) }));
  const ord = h('input.field.num.sm', { type: 'number', value: e.ord, title: 'Higher order is kept first when the lore budget is full' });
  ord.addEventListener('change', () => save({ ord: Number(ord.value) }));
  const prob = h('input.field.num.sm', { type: 'number', min: 0, max: 100, value: e.probability, title: 'Chance to trigger (%)' });
  prob.addEventListener('change', () => save({ probability: Number(prob.value) }));
  const constant = h('input', { type: 'checkbox', checked: !!e.constant });
  constant.addEventListener('change', () => save({ constant: constant.checked }));
  const enabled = h('input', { type: 'checkbox', checked: !!e.enabled });
  enabled.addEventListener('change', () => { save({ enabled: enabled.checked }); el.classList.toggle('off', !enabled.checked); });
  const helper = assistButton({ kind: 'lore_entry', small: true, fields: { comment, content, keys: { get: () => e.keys, set: (v) => { save({ keys: v }); mkKeys(); } } },
    context: () => ({ lorebookId: e.lorebook_id, entryId: e.id }) });
  el.append(sum, h('div.e-body', h('div.lbl-row', comment, helper), h('label.lbl', 'Keywords', keys), h('div.row', h('span.muted.small', 'Secondary:'), logic), sec,
    h('label.lbl', 'Content', content),
    h('div.row', pos, depth, h('span.muted.small', 'order'), ord, h('span.muted.small', 'chance %'), prob,
      h('label.check', constant, h('span', 'Constant')), h('label.check', enabled, h('span', 'Enabled')), h('span.grow'),
      h('button.icon-btn.sm', { title: 'Delete entry', on: { click: async () => { await del(`/api/entries/${e.id}`); el.remove(); } } }, icon('trash', 14)))));
  return el;
}
