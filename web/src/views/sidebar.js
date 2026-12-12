// Left sidebar: chats and characters, plus links to personas and lorebooks.
import { openGuide } from './guide.js';
import { h, $, clear, icon, timeAgo } from '../dom.js';
import { S, localGet, localSet, avatarUrl } from '../state.js';
import { newChatDialog, forgeDialog, importCards } from './home.js';
import { post } from '../api.js';
import { refresh, navigate } from '../main.js';

let tab = localGet('sidebarTab', 'chats');

export function avatar(c, size = 30, cls = '') {
  const initials = String(c?.name || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const hue = ((c?.id || 1) * 47) % 360;
  return c?.avatar
    ? h('img.av' + cls, { src: avatarUrl(c.avatar), alt: '', width: size, height: size, loading: 'lazy', style: { width: `${size}px`, height: `${size}px` } })
    : h('span.av.blank' + cls, { style: { width: `${size}px`, height: `${size}px`, '--hue': hue, fontSize: `${Math.round(size * 0.38)}px` } }, initials);
}

export function avatarStack(members, size = 30) {
  if (members.length <= 1) return avatar(members[0], size);
  return h('span.av-stack', { style: { width: `${size}px`, height: `${size}px` } }, members.slice(0, 2).map((m, i) => avatar(m, Math.round(size * 0.72), i ? '.second' : '.first')));
}

export function renderSidebar() {
  const el = $('#sidebar');
  if (!el) return;
  clear(el);
  el.append(
    h('div.sb-head', h('a.sb-brand', { href: '#/' }, icon('voice', 18), h('span', 'Nexus'))),
    h('div.sb-tabs',
      h('button' + (tab === 'chats' ? '.on' : ''), { on: { click: () => { tab = 'chats'; localSet('sidebarTab', tab); renderSidebar(); } } }, icon('chat', 15), 'Chats'),
      h('button' + (tab === 'characters' ? '.on' : ''), { on: { click: () => { tab = 'characters'; localSet('sidebarTab', tab); renderSidebar(); } } }, icon('users', 15), 'Characters')));
  const body = h('div.sb-body');
  el.append(body);
  const search = h('input.field.sb-search', { type: 'search', placeholder: tab === 'chats' ? 'Search chats' : 'Search characters', value: localGet(`sbsearch:${tab}`, '') });
  const list = h('div.sb-list');
  const draw = () => {
    clear(list);
    const term = search.value.trim().toLowerCase();
    localSet(`sbsearch:${tab}`, search.value);
    if (tab === 'chats') {
      const items = S.chats.filter((c) => !term || c.title.toLowerCase().includes(term) || c.members.some((m) => m.name.toLowerCase().includes(term)));
      if (!S.chats.length) list.append(h('p.muted.small.pad', 'No chats yet. Start one from a character.'));
      for (const c of items) {
        const on = S.route.view === 'chat' && S.route.id === c.id;
        list.append(h('a.sb-item' + (on ? '.on' : ''), { href: `#/c/${c.id}` }, avatarStack(c.members, 34),
          h('span.sb-item-text', h('span.sb-item-title', c.kind === 'story' ? h('span.fork-dot', { title: 'Story' }, icon('book', 11)) : null, c.parent_id ? h('span.fork-dot', { title: 'Forked chat' }, icon('fork', 11)) : null, c.title),
            h('span.sb-item-sub', c.last || `${c.count} messages`)),
          h('span.sb-item-time', timeAgo(c.updated).replace(' ago', ''))));
      }
      body.querySelector('.sb-add')?.remove();
    } else {
      const items = S.characters.filter((c) => !term || c.name.toLowerCase().includes(term) || c.tags.some((t) => t.toLowerCase().includes(term)));
      if (!S.characters.length) list.append(h('p.muted.small.pad', 'Import a SillyTavern card, forge one from an idea, or start blank on the home page.'));
      // grouped by world (worlds A-Z, then characters without one)
      const groups = [...(S.worlds || []).map((w) => [w, items.filter((c) => c.world_id === w.id)]), [null, items.filter((c) => !c.world_id || !(S.worlds || []).some((w) => w.id === c.world_id))]].filter(([, l]) => l.length);
      const showHeads = groups.length > 1 || (groups[0] && groups[0][0]);
      for (const [w, group] of groups) {
      if (showHeads) list.append(w ? h('a.sb-group', { href: `#/w/${w.id}`, title: w.theme || '' }, icon('globe', 12), h('span', w.name), w.theme ? h('span.sb-group-theme', w.theme) : null) : h('div.sb-group', icon('users', 12), h('span', 'No world')));
      for (const c of group) {
        const on = S.route.view === 'character' && S.route.id === c.id;
        list.append(h('a.sb-item' + (on ? '.on' : ''), { href: `#/ch/${c.id}` }, avatar(c, 34),
          h('span.sb-item-text', h('span.sb-item-title', c.fav ? h('span.fav', '★ ') : null, c.name), h('span.sb-item-sub', c.blurb)),
          c.voice_status === 'drafting' ? h('span.sb-badge', { title: 'Drafting voice' }, icon('voice', 12)) : null));
      }
      }
    }
  };
  search.addEventListener('input', draw);
  draw();
  body.append(search, list);
  el.append(h('div.sb-foot',
    tab === 'chats' ? h('button.sb-link', { on: { click: () => newChatDialog() } }, icon('plus', 15), 'New chat') : h('button.sb-link', { on: { click: (e) => popMenu(e.currentTarget, [
      { label: 'Forge from an idea…', icon: 'wand', run: () => forgeDialog() },
      { label: 'Import cards (PNG / JSON)…', icon: 'upload', run: () => importCards() },
      { label: 'Blank character', icon: 'edit', run: async () => { const r = await post('/api/characters', { name: 'New character' }); await refresh(); navigate(`#/ch/${r.id}/card`); } },
    ]) } }, icon('plus', 15), 'New character'),
    h('a.sb-link' + (S.route.view === 'personas' ? '.on' : ''), { href: '#/personas' }, icon('user', 15), 'Personas'),
    h('a.sb-link' + (S.route.view === 'worlds' ? '.on' : ''), { href: '#/w' }, icon('globe', 15), 'Worlds'),
    h('a.sb-link' + (S.route.view === 'lore' ? '.on' : ''), { href: '#/lore' }, icon('scroll', 15), 'Lorebooks'),
    h('button.sb-link.sb-help', { title: 'Quick start guide', on: { click: () => openGuide() } }, h('span.help-q', '?'), 'Quick start')));
}

export function popMenu(anchor, items) {
  document.querySelector('.menu')?.remove();
  const menu = h('div.menu', items.filter(Boolean).map((it) => it === '-' ? h('div.menu-sep')
    : h('button.menu-item' + (it.danger ? '.danger' : ''), { on: { click: () => { menu.remove(); it.run(); } } }, it.icon ? icon(it.icon, 15) : null, h('span', it.label), it.check !== undefined ? h('span.menu-check', it.check ? '✓' : '') : null)));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.left))}px`;
  menu.style.top = `${r.bottom + 4 + menu.offsetHeight > innerHeight ? Math.max(8, r.top - menu.offsetHeight - 4) : r.bottom + 4}px`;
  setTimeout(() => document.addEventListener('mousedown', function away(e) { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('mousedown', away); } }), 10);
}
