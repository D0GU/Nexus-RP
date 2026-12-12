// Story panel: the chat's codex (people, places, objects, concepts, factions), its event timeline,
// and the world the chat belongs to. Entries found automatically after replies; world-wide entries are shared.
import { get, post, patch, del } from '../api.js';
import { h, $, clear, icon, toast, ask, confirmBox } from '../dom.js';
import { S, localGet, localSet } from '../state.js';
import { setSpend } from '../main.js';
import { popMenu } from './sidebar.js';
import { assistButton } from './assist.js';

export const KIND_LABEL = { person: 'People', place: 'Places', object: 'Objects', concept: 'Concepts', faction: 'Factions', event: 'Timeline' };
const KIND_ONE = { person: 'Person', place: 'Place', object: 'Object', concept: 'Concept', faction: 'Faction', event: 'Event' };
const KIND_ICON = { person: 'user', place: 'globe', object: 'coin', concept: 'sparkle', faction: 'users', event: 'history' };

let data = null;          // { world, entries }
let filter = localGet('storyFilter', 'all');
let search = '';
let openId = null;

export async function loadCodex(chatId) {
  data = await get(`/api/chats/${chatId}/codex`);
  return data;
}

export function renderStory(body) {
  const host = h('div.story');
  body.append(host);
  const chatId = S.chat.id;
  host.append(h('p.muted.small', 'Loading codex…'));
  loadCodex(chatId).then(() => { if (S.chat?.id === chatId) draw(host); }).catch((e) => { clear(host); host.append(h('p.err', e.message)); });
}

function draw(host) {
  clear(host);
  const entries = data.entries;
  const counts = {};
  for (const e of entries) counts[e.kind] = (counts[e.kind] || 0) + 1;
  const worldBtn = h('button.chip.ghost.world-chip', { title: 'The world this chat belongs to. Its world-wide entries are shared by every chat in it.', on: { click: (e) => worldMenu(e.currentTarget, host) } },
    icon('globe', 13), data.world?.name || 'World', icon('down', 11));
  const scanBtn = h('button.chip', { title: 'Read the latest messages again for anything new', on: { click: (e) => scan(host, e.currentTarget, false) } }, icon('refresh', 13), 'Scan');
  const moreBtn = h('button.icon-btn.sm', { title: 'More', on: { click: (e) => popMenu(e.currentTarget, [
    { label: 'Add an entry…', icon: 'plus', run: () => editEntry(host, null) },
    { label: 'Scan the whole chat (slower)', icon: 'refresh', run: () => scan(host, scanBtn, true) },
    { label: 'Export story notes (.md)', icon: 'download', run: () => { location.href = `/api/chats/${S.chat.id}/story.md`; } },
  ]) } }, icon('dots', 15));
  host.append(h('div.story-head', worldBtn, h('span.grow'), scanBtn, moreBtn));

  const kinds = ['all', 'event', 'person', 'place', 'object', 'concept', 'faction'];
  host.append(h('div.story-filters', kinds.filter((k) => k === 'all' || k === 'event' || counts[k]).map((k) =>
    h('button.fchip' + (filter === k ? '.on' : ''), { on: { click: () => { filter = k; localSet('storyFilter', k); draw(host); } } },
      k === 'all' ? `All ${entries.length}` : `${KIND_LABEL[k]} ${counts[k] || 0}`))));
  const sq = h('input.field.story-search', { placeholder: 'Search the codex', value: search, on: { input: (e) => { search = e.target.value; drawList(list); } } });
  host.append(sq);
  const list = h('div.story-list');
  host.append(list);
  drawList(list, host);
  if (!entries.length) {
    list.append(h('div.coach-empty', icon('book', 22),
      h('p', 'Nothing in the codex yet.'),
      h('p.muted.small', 'After each reply, the helper model notes new people, places, objects, ideas and what happened. Change how often in Settings → Models & cost.')));
  }
}

function drawList(list, host = list.parentElement) {
  clear(list);
  const s = search.trim().toLowerCase();
  let items = data.entries.filter((e) => (filter === 'all' || e.kind === filter)
    && (!s || [e.name, ...e.aliases, e.summary, e.details].join(' ').toLowerCase().includes(s)));
  if (filter === 'event') {
    items.sort((a, b) => (a.first_msg || 0) - (b.first_msg || 0));
    list.append(h('ol.timeline', items.map((e) => entryRow(e, host, true))));
    return;
  }
  // suggestions first, then pinned, then most recently relevant
  items.sort((a, b) => (b.suggest_global - a.suggest_global) || (b.pinned - a.pinned) || ((b.last_msg || 0) - (a.last_msg || 0)));
  if (filter === 'all') {
    const evs = items.filter((e) => e.kind === 'event').sort((a, b) => (b.first_msg || 0) - (a.first_msg || 0)).slice(0, 4);
    const things = items.filter((e) => e.kind !== 'event');
    if (things.length) list.append(...things.map((e) => entryRow(e, host)));
    if (evs.length) list.append(h('div.story-sub', 'Latest events', h('button.link', { on: { click: () => { filter = 'event'; draw(host); } } }, 'Timeline')), h('ol.timeline.compact', evs.reverse().map((e) => entryRow(e, host, true))));
    return;
  }
  list.append(...items.map((e) => entryRow(e, host)));
}

function entryRow(e, host, asEvent = false) {
  const isOpen = openId === e.id;
  const jump = () => {
    const el = document.querySelector(`article[data-id="${e.first_msg}"]`);
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1400); }
    else toast('That message is no longer in this chat.');
  };
  const head = h('div.cx-head', { on: { click: () => { openId = isOpen ? null : e.id; draw(host); } } },
    asEvent ? null : h('span.cx-icon', icon(KIND_ICON[e.kind] || 'notes', 14)),
    h('span.cx-name', e.name),
    e.scope === 'world' ? h('span.cx-badge.world', { title: 'World-wide: known in every chat of this world' }, 'world') : null,
    e.suggest_global ? h('span.cx-badge.suggest', { title: 'This keeps coming up. Make it world-wide so other chats in this world know it too.' }, 'suggest world') : null,
    e.pinned ? h('span.cx-badge', { title: 'Always sent with replies' }, 'pinned') : null);
  const summary = h('p.cx-sum', e.summary || h('span.muted', 'No summary.'));
  const kids = [head, summary];
  if (isOpen) {
    if (e.aliases.length) kids.push(h('p.cx-al.muted.small', 'Also: ', e.aliases.join(', ')));
    if (e.details) kids.push(h('ul.cx-details', e.details.split('\n').filter(Boolean).map((d) => h('li', d.replace(/^- /, '')))));
    kids.push(h('div.cx-actions',
      e.suggest_global || (e.scope === 'chat' && e.kind !== 'event') ? h('button.chip' + (e.suggest_global ? '.accent' : '.ghost'), { on: { click: () => promote(e, host) } }, icon('globe', 13), 'Make world-wide') : null,
      e.scope === 'world' ? h('button.chip.ghost', { title: 'Keep it in this chat only', on: { click: async () => { await post(`/api/codex/${e.id}/demote`, { chat_id: S.chat.id }); await refreshData(host); } } }, 'Only this chat') : null,
      e.suggest_global ? h('button.chip.ghost', { on: { click: async () => { await patch(`/api/codex/${e.id}`, { suggest_global: false }); await refreshData(host); } } }, 'Not now') : null,
      e.first_msg ? h('button.chip.ghost', { on: { click: jump } }, icon('right', 12), 'Go to') : null,
      h('span.grow'),
      e.kind !== 'event' ? h('button.icon-btn.sm' + (e.pinned ? '.on' : ''), { title: e.pinned ? 'Unpin' : 'Pin: always send with replies', on: { click: async () => { await patch(`/api/codex/${e.id}`, { pinned: !e.pinned }); await refreshData(host); } } }, icon('heart', 13)) : null,
      h('button.icon-btn.sm', { title: 'Edit', on: { click: () => editEntry(host, e) } }, icon('edit', 13)),
      h('button.icon-btn.sm', { title: 'Delete', on: { click: async () => {
        if (!await confirmBox(`Delete “${e.name}”?`, e.scope === 'world' ? 'It is world-wide: every chat in this world loses it.' : 'It is removed from this chat’s codex.')) return;
        await del(`/api/codex/${e.id}`); openId = null; await refreshData(host);
      } } }, icon('trash', 13))));
  }
  return h(asEvent ? 'li.cx.event' + (isOpen ? '.open' : '') : 'div.cx' + (isOpen ? '.open' : ''), { dataset: { id: e.id } }, ...kids);
}

async function refreshData(host) {
  await loadCodex(S.chat.id);
  draw(host);
}

async function promote(e, host) {
  try {
    const r = await post(`/api/codex/${e.id}/promote`);
    toast(r.merged ? `“${e.name}” is world-wide now (merged with ${r.merged} copy from other chats).` : `“${e.name}” is world-wide now.`);
    await refreshData(host);
  } catch (x) { toast(x.message, 'error'); }
}

async function scan(host, btn, all) {
  btn.disabled = true;
  const label = btn.lastChild.textContent;
  btn.lastChild.textContent = all ? 'Scanning chat…' : 'Scanning…';
  try {
    const r = await post(`/api/chats/${S.chat.id}/codex/scan`, { all });
    data = { world: r.world, entries: r.entries };
    if (r.spend !== undefined) setSpend(r.spend);
    toast(r.added || r.updated ? `Codex: ${r.added} new, ${r.updated} updated.` : 'Nothing new found.');
    draw(host);
  } catch (e) { toast(e.message, 'error'); }
  finally { btn.disabled = false; btn.lastChild.textContent = label; }
}

function editEntry(host, e) {
  const isNew = !e;
  const v = e || { kind: 'person', name: '', aliases: [], summary: '', details: '', scope: 'chat' };
  const kind = h('select.field', ['person', 'place', 'object', 'concept', 'faction', 'event'].map((k) => h('option', { value: k, selected: v.kind === k }, KIND_ONE[k])));
  const name = h('input.field', { value: v.name, placeholder: 'Name' });
  const aliases = h('input.field', { value: v.aliases.join(', '), placeholder: 'Other names, comma separated' });
  const summary = h('textarea.field', { rows: 3, placeholder: 'One or two sentences' }); summary.value = v.summary;
  const details = h('textarea.field', { rows: 5, placeholder: 'Facts, one per line' }); details.value = v.details;
  const world = h('input', { type: 'checkbox', checked: v.scope === 'world' });
  const form = h('div.cx-form',
    h('div.row', kind, name),
    h('label.lbl', 'Other names', aliases),
    h('label.lbl', 'Summary', summary),
    h('label.lbl', 'Facts', details),
    isNew ? h('label.row.small', world, ' World-wide (people, places, things and ideas only)') : null,
    h('div.row.end',
      h('button.btn.ghost', { on: { click: () => draw(host) } }, 'Cancel'),
      h('button.btn.primary', { on: { click: async () => {
        const body = { kind: kind.value, name: name.value, aliases: aliases.value.split(',').map((s) => s.trim()).filter(Boolean), summary: summary.value, details: details.value };
        try {
          if (isNew) await post('/api/codex', { ...body, chat_id: S.chat.id, scope: world.checked ? 'world' : 'chat' });
          else await patch(`/api/codex/${e.id}`, body);
          await refreshData(host);
        } catch (x) { toast(x.message, 'error'); }
      } } }, isNew ? 'Add' : 'Save')));
  clear(host);
  host.append(h('div.dialog-head', h('h3.story-title', isNew ? 'New codex entry' : `Edit “${e.name}”`),
    assistButton({ kind: 'codex_entry', small: true, label: 'Help', fields: { kind, name, aliases, summary, details }, context: () => ({ chatId: S.chat.id }) })), form);
  name.focus();
}

async function worldMenu(anchor, host) {
  const worlds = await get('/api/worlds');
  popMenu(anchor, [
    ...worlds.map((w) => ({ label: `${w.name}  ·  ${w.entries} shared`, icon: 'globe', check: w.id === data.world?.id, run: async () => {
      if (w.id === data.world?.id) return;
      await patch(`/api/chats/${S.chat.id}`, { world_id: w.id });
      toast(`This chat is now in ${w.name}.`);
      await refreshData(host);
    } })),
    '-',
    { label: 'New world…', icon: 'plus', run: async () => {
      const n = await ask('New world', { placeholder: 'e.g. The Shattered Coast' });
      if (!n) return;
      const w = await post('/api/worlds', { name: n });
      if (await confirmBox(`Move this chat to ${w.name}?`, 'Its own codex entries move with it. World-wide entries of the old world stay behind.', { ok: 'Move', danger: false })) {
        await patch(`/api/chats/${S.chat.id}`, { world_id: w.id });
      }
      await refreshData(host);
    } },
    { label: 'Rename this world…', icon: 'edit', run: async () => {
      const n = await ask('Rename world', { value: data.world?.name || '' });
      if (!n) return;
      await patch(`/api/worlds/${data.world.id}`, { name: n });
      await refreshData(host);
    } },
  ]);
}

// ---------------------------------------------------------------- after a reply
/** Wait for the codex pass of the reply that just finished; returns entries added (names). */
export async function awaitCodex(chatId) {
  const r = await get(`/api/chats/${chatId}/codex/wait`);
  if (S.chat?.id === chatId) data = { world: r.world, entries: r.entries };
  const added = (r.result?.added || []).map((id) => r.entries.find((e) => e.id === id)).filter(Boolean);
  const updated = (r.result?.updated || []).map((id) => r.entries.find((e) => e.id === id)).filter(Boolean);
  return { added, updated, messageId: r.result?.messageId, entries: r.entries, created: r.created || [] };
}

export const codexEntries = () => data?.entries || [];
export function redrawStoryIfOpen() {
  const host = $('#rightpanel .story');
  if (host && data) draw(host);
}
