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
  const recursive = h('input', { type: 'checkbox', checked: b.recursive !== 0 });
  recursive.addEventListener('change', async () => { await patch(`/api/lorebooks/${b.id}`, { recursive: recursive.checked }); toast(recursive.checked ? 'Other entries’ text can now trigger this book’s entries.' : 'Only the chat triggers this book’s entries now.'); });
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
      h('div.row', h('label.switch', enabled, h('span.track'), h('span.sw-text', 'On')), h('span.muted.small', 'Scope'), scope, owner, h('span.muted.small', 'Scan the last'), depth, h('span.muted.small', 'messages')),
      h('div.row', h('label.check', { title: 'Recursion: when an entry is in, its text is scanned too, so it can bring in other entries (SillyTavern’s recursive scan). Entries can opt out under Timing & chaining.' }, recursive, h('span', 'Entries can be triggered by other entries’ text')))),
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
  const badges = h('span.e-badges');
  const drawBadges = () => clear(badges).append(
    e.constant ? h('span.badge', 'constant') : null,
    e.sticky ? h('span.badge.timing', { title: `Stays in for ${e.sticky} messages after it triggers` }, `sticky ${e.sticky}`) : null,
    e.cooldown ? h('span.badge.timing', { title: `Can’t trigger again for ${e.cooldown} messages after that` }, `cooldown ${e.cooldown}`) : null,
    e.delay ? h('span.badge.timing', { title: `Waits until the chat has ${e.delay} messages` }, `from msg ${e.delay}`) : null,
    e.grp ? h('span.badge.timing', { title: 'Inclusion group: only one entry of the group goes in' }, `group ${e.grp}`) : null,
    e.chain_only ? h('span.badge.timing', 'only via other entries') : null);
  drawBadges();
  const sum = h('summary', h('span.e-title', title()), badges, h('span.muted.small', ` ${e.position === 'depth' ? `depth ${e.depth}` : e.position.replace('_', ' ')} · order ${e.ord}`));
  let t = null;
  let pending = {};
  const save = (patchObj) => {
    Object.assign(e, patchObj); Object.assign(pending, patchObj); drawBadges(); clearTimeout(t);
    t = setTimeout(async () => { const body = pending; pending = {}; try { Object.assign(e, await patch(`/api/entries/${e.id}`, body)); sum.querySelector('.e-title').textContent = title(); drawBadges(); } catch (x) { toast(x.message, 'error'); } }, 400);
  };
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
  // timing, recursion and inclusion groups (SillyTavern World Info fields); counted in messages
  const num = (k, max, title) => { const i = h('input.field.num.sm', { type: 'number', min: 0, max, value: e[k] || 0, title }); i.addEventListener('change', () => save({ [k]: Math.max(0, Number(i.value) || 0) })); return i; };
  const tick = (k, label, title, invert = false) => {
    const c = h('input', { type: 'checkbox', checked: invert ? !e[k] : !!e[k] });
    c.addEventListener('change', () => save({ [k]: invert ? !c.checked : c.checked }));
    return h('label.check', { title }, c, h('span', label));
  };
  const grp = h('input.field.sm.grp-in', { value: e.grp || '', placeholder: 'none', title: 'Entries sharing a group name: only one of them goes in at a time. Several groups: comma separated.' });
  grp.addEventListener('change', () => save({ grp: grp.value.trim() }));
  const timingBox = h('details.e-timing', { open: !!(e.sticky || e.cooldown || e.delay || e.grp || e.no_recurse || e.no_chain || e.chain_only) },
    h('summary', icon('history', 13), 'Timing & chaining'),
    h('div.row', h('span.muted.small', 'Sticky'), num('sticky', 999, 'Once triggered, stays in for this many messages even if the keywords stop coming up'), h('span.muted.small', 'messages ·'),
      h('span.muted.small', 'Cooldown'), num('cooldown', 999, 'After it has been in, it can’t trigger again for this many messages'), h('span.muted.small', 'messages ·'),
      h('span.muted.small', 'Wait until message'), num('delay', 9999, 'Can’t trigger before the chat has this many messages (0 = from the start)')),
    h('div.row', tick('no_recurse', 'Other entries can trigger this', 'When off, only the chat itself can trigger it, never another entry’s text', true),
      tick('no_chain', 'Its text can trigger other entries', 'When off, nothing in this entry brings in other entries', true),
      tick('chain_only', 'Only when another entry triggers it', 'Ignores the chat; comes in only through another entry’s text')),
    h('div.row', h('span.muted.small', 'Group'), grp, h('span.muted.small', 'weight'), num('grp_weight', 1000, 'When several group members match, the chance this one is picked (relative to the others)'),
      tick('grp_first', 'Wins its group', 'If it matches, it is picked over the group’s other entries (highest order first)')),
    h('p.hint', 'Counted in messages, like SillyTavern: in a one-on-one chat each exchange is two. A sticky entry stays in its group until it runs out.'));
  if (e.grp_weight == null) e.grp_weight = 100;
  const helper = assistButton({ kind: 'lore_entry', small: true, fields: { comment, content, keys: { get: () => e.keys, set: (v) => { save({ keys: v }); mkKeys(); } } },
    context: () => ({ lorebookId: e.lorebook_id, entryId: e.id }) });
  el.append(sum, h('div.e-body', h('div.lbl-row', comment, helper), h('label.lbl', 'Keywords', keys), h('div.row', h('span.muted.small', 'Secondary:'), logic), sec,
    h('label.lbl', 'Content', content),
    timingBox,
    h('div.row', pos, depth, h('span.muted.small', 'order'), ord, h('span.muted.small', 'chance %'), prob,
      h('label.check', constant, h('span', 'Constant')), h('label.check', enabled, h('span', 'Enabled')), h('span.grow'),
      h('button.icon-btn.sm', { title: 'Delete entry', on: { click: async () => { await del(`/api/entries/${e.id}`); el.remove(); } } }, icon('trash', 14)))));
  return el;
}
