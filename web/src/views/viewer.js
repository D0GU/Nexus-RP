// Reference pictures beside the chat, like SillyTavern's gallery windows: one floating, non-modal window per
// character that stays open while you chat. Drag it by the title bar, resize it from the corner, step through
// the character's gallery. Each window opens in the free space next to the chat column; where you move it is
// remembered per character on this device, and open windows come back after a reload. A window shows only in
// chats with that character (or the chat it was opened from). Phone-width screens use the lightbox instead.
import { get } from '../api.js';
import { h, $, clear, icon, toast } from '../dom.js';
import { S, on, localGet, localSet } from '../state.js';
import { avatar } from './sidebar.js';
import { openGallery } from './gallery.js';

const NARROW = matchMedia('(max-width: 860px)');
const MIN_W = 220, MIN_H = 200, HEAD = 38;
const wins = new Map(); // characterId -> window state
let layer = null;
let zTop = 0;
let restored = false;

const isNarrow = () => NARROW.matches;
const inChat = () => S.route?.view === 'chat' && !!S.chat && S.chat.id === S.route.id;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const geoAll = () => localGet('refwin.geo', {});
const saveOpen = () => localSet('refwin.open', [...wins.values()].map((w) => ({ id: w.C.id, k: w.k, chats: [...w.chats] })));

function getLayer() {
  if (!layer || !document.body.contains(layer)) { layer = h('div#refwins'); document.body.append(layer); }
  return layer;
}

/**
 * Where a new window goes: beside the chat text (right side first, then left), outside the chat column when
 * it fits there, else over the column's empty margin so no words are covered. Only when there is no room at
 * all does it sit over the right edge of the chat. It stops above the message box.
 */
function defaultRect(n) {
  const pageEl = $('.chat-page');
  const main = $('#main')?.getBoundingClientRect() || { left: 0, right: innerWidth, top: 0 };
  const off = n * 28;
  const y = Math.round(main.top + 14 + off);
  let x, w;
  if (pageEl) {
    const page = pageEl.getBoundingClientRect();
    const cs = getComputedStyle(pageEl);
    const textR = page.right - parseFloat(cs.paddingRight || 0), textL = page.left + parseFloat(cs.paddingLeft || 0);
    const right = main.right - textR - 32, left = textL - main.left - 32;
    if (right >= MIN_W) { w = Math.min(460, right); x = main.right - page.right - 32 >= w ? page.right + 16 : main.right - 16 - w; }
    else if (left >= MIN_W) { w = Math.min(460, left); x = page.left - main.left - 32 >= w ? page.left - 16 - w : main.left + 16; }
  }
  if (x == null) { w = 340; x = main.right - w - 24; }
  let hgt = Math.min(innerHeight - y - 16, Math.round(w * 1.46) + HEAD);
  const comp = $('.composer-wrap .composer')?.getBoundingClientRect();
  if (comp && x < comp.right && x + w > comp.left) hgt = Math.min(hgt, comp.top - y - 12);
  return { x: Math.round(x - off), y, w: Math.round(w), h: Math.max(MIN_H, hgt) };
}

function place(w, r) {
  const width = clamp(r.w, MIN_W, Math.max(MIN_W, innerWidth - 16));
  const height = clamp(r.h, MIN_H, Math.max(MIN_H, innerHeight - 16));
  const x = clamp(r.x, 0, Math.max(0, innerWidth - width));
  const y = clamp(r.y, 0, Math.max(0, innerHeight - height));
  w.rect = { x, y, w: width, h: height };
  Object.assign(w.el.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
}

function saveGeo(w) { const all = geoAll(); all[w.C.id] = w.rect; localSet('refwin.geo', all); }

function raise(w) {
  w.el.style.zIndex = String(20 + (++zTop));
  if (zTop > 8) { // keep the stack inside 21..29, below menus (60) and modals (80)
    [...wins.values()].sort((a, b) => Number(a.el.style.zIndex) - Number(b.el.style.zIndex)).forEach((x, i) => { x.el.style.zIndex = String(21 + i); });
    zTop = wins.size;
  }
}

// drag (title bar) and resize (corner grip) with pointer events, so touch works too
function track(el, w, kind) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (kind === 'move' && e.target.closest('button'))) return;
    e.preventDefault();
    raise(w);
    el.setPointerCapture(e.pointerId);
    const start = { px: e.clientX, py: e.clientY, ...w.rect };
    w.el.classList.add(kind === 'move' ? 'moving' : 'sizing');
    const move = (ev) => {
      const dx = ev.clientX - start.px, dy = ev.clientY - start.py;
      if (kind === 'move') place(w, { ...start, x: start.x + dx, y: start.y + dy });
      else place(w, { ...start, w: start.w + dx, h: start.h + dy });
    };
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      w.el.classList.remove('moving', 'sizing');
      saveGeo(w);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  });
}

function draw(w) {
  const g = w.items[w.k];
  if (!g) return;
  if (w.img.getAttribute('src') !== g.url) w.img.src = g.url;
  w.img.alt = g.caption || '';
  w.pos.textContent = w.items.length > 1 ? `${w.k + 1} / ${w.items.length}` : '';
  clear(w.cap); if (g.caption) w.cap.append(g.caption);
  w.cap.hidden = !g.caption;
  w.prev.hidden = w.next.hidden = w.items.length < 2;
  w.prev.disabled = w.k === 0; w.next.disabled = w.k === w.items.length - 1;
  w.strip.hidden = !w.thumbs || w.items.length < 2;
  w.thumbBtn.hidden = w.items.length < 2;
  w.thumbBtn.classList.toggle('on', w.thumbs);
  w.strip.querySelectorAll('.rw-thumb').forEach((t, n) => t.classList.toggle('on', n === w.k));
  if (!w.strip.hidden) w.strip.children[w.k]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  saveOpen();
}

function drawStrip(w) {
  clear(w.strip).append(...w.items.map((g, n) => h('button.rw-thumb', { title: g.caption || `Picture ${n + 1}`, on: { click: () => { w.k = n; draw(w); } } },
    h('img', { src: g.url, alt: '', loading: 'lazy' }))));
}

function drawHead(w) {
  const C = S.characters.find((c) => c.id === w.C.id) || w.C;
  clear(w.who).append(avatar(C, 22), h('strong.rw-name', C.name));
}

function go(w, d) { const n = w.k + d; if (n >= 0 && n < w.items.length) { w.k = n; draw(w); } }

function build(C, chatId) {
  const w = { C: { id: C.id, name: C.name, avatar: C.avatar }, items: [], k: 0, chats: new Set(chatId ? [chatId] : []), thumbs: localGet('refwin.thumbs', true) };
  w.img = h('img.rw-img', { alt: '', draggable: false, on: { dblclick: () => expand(w) } });
  w.prev = h('button.rw-nav.prev', { title: 'Previous (←)', on: { click: () => go(w, -1) } }, icon('left', 18));
  w.next = h('button.rw-nav.next', { title: 'Next (→)', on: { click: () => go(w, 1) } }, icon('right', 18));
  w.cap = h('div.rw-cap');
  w.pos = h('span.rw-pos');
  w.who = h('span.rw-who');
  w.strip = h('div.rw-strip');
  w.thumbBtn = h('button.icon-btn.sm', { title: 'Thumbnails', on: { click: () => { w.thumbs = !w.thumbs; localSet('refwin.thumbs', w.thumbs); draw(w); } } }, icon('image', 15));
  const head = h('header.rw-head', w.who, w.pos, h('span.grow'), w.thumbBtn,
    h('button.icon-btn.sm', { title: 'Open the full gallery (double-click the picture)', on: { click: () => expand(w) } }, icon('fullscreen', 15)),
    h('button.icon-btn.sm', { title: 'Close (Esc)', on: { click: () => closeViewer(w.C.id) } }, icon('x', 16)));
  const grip = h('span.rw-grip', { title: 'Resize' });
  w.el = h('section.refwin', { tabindex: -1, 'aria-label': `${C.name}: pictures`, dataset: { char: C.id } },
    head, h('div.rw-stage', w.img, w.prev, w.next, w.cap), w.strip, grip);
  w.el.addEventListener('pointerdown', () => raise(w), true);
  w.el.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, [contenteditable]')) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(w, -1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(w, 1); }
    else if (e.key === 'Escape') { e.preventDefault(); closeViewer(w.C.id); }
  });
  track(head, w, 'move');
  track(grip, w, 'size');
  drawHead(w);
  return w;
}

function expand(w) {
  openGallery(w.C, w.k, { items: w.items }).catch(() => {}); // its changes come back through the 'gallery' event
}

async function loadItems(w, { file = null, index = null } = {}) {
  w.items = await get(`/api/characters/${w.C.id}/gallery`);
  if (file) { const i = w.items.findIndex((g) => g.file === file); if (i >= 0) w.k = i; }
  else if (index != null) w.k = index;
  w.k = clamp(w.k, 0, Math.max(0, w.items.length - 1));
  drawStrip(w);
  draw(w);
}

/**
 * Open (or bring forward) the picture window for character C, on picture `index` or the picture whose media
 * file is `file`. On phone-width screens this opens the lightbox instead.
 */
export async function openViewer(C, { index = null, file = null } = {}) {
  if (isNarrow()) {
    const items = await get(`/api/characters/${C.id}/gallery`);
    const at = file ? Math.max(0, items.findIndex((g) => g.file === file)) : index || 0;
    return openGallery(C, at, { items });
  }
  let w = wins.get(C.id);
  const fresh = !w;
  if (fresh) {
    w = build(C, inChat() ? S.chat.id : null);
    w.items = await get(`/api/characters/${C.id}/gallery`);
    if (!w.items.length) { toast(`${C.name} has no gallery images yet.`); return; }
    wins.set(C.id, w);
    getLayer().append(w.el);
    place(w, geoAll()[C.id] || defaultRect(wins.size - 1));
    await loadItems(w, { file, index: index ?? 0 });
  } else {
    if (inChat()) w.chats.add(S.chat.id);
    await loadItems(w, { file, index });
  }
  w.el.hidden = false;
  raise(w);
  w.el.focus({ preventScroll: true });
  syncViewers();
}

export function closeViewer(id) {
  const w = wins.get(id);
  if (!w) return;
  w.el.remove();
  wins.delete(id);
  saveOpen();
}

export const viewerOpen = (id) => wins.has(id);

/** Re-read a character's gallery (after an upload, delete, reorder or caption edit). */
export async function reloadViewer(id) {
  const w = wins.get(id);
  if (!w) return;
  try {
    const cur = w.items[w.k]?.id;
    w.items = await get(`/api/characters/${id}/gallery`);
    if (!w.items.length) { closeViewer(id); return; }
    const i = w.items.findIndex((g) => g.id === cur);
    w.k = i >= 0 ? i : clamp(w.k, 0, w.items.length - 1);
    drawHead(w); drawStrip(w); draw(w);
  } catch { /* keep what is shown */ }
}

/** Show the windows that belong to the open chat, hide the rest (other chats, other pages). Called after every route. */
export function syncViewers() {
  if (inChat() && !restored && S.characters.length) {
    restored = true;
    const saved = localGet('refwin.open', []);
    for (const s of saved) {
      const C = S.characters.find((c) => c.id === s.id);
      if (!C || wins.has(C.id) || isNarrow()) continue;
      const w = build(C, null);
      (s.chats || []).forEach((id) => w.chats.add(id));
      w.k = s.k || 0;
      wins.set(C.id, w);
      getLayer().append(w.el);
      place(w, geoAll()[C.id] || defaultRect(wins.size - 1));
      raise(w);
      loadItems(w, { index: w.k }).then(() => { if (!w.items.length) closeViewer(C.id); }).catch(() => closeViewer(C.id));
    }
  }
  const members = new Set((S.chat?.members || []).map((m) => m.id));
  for (const w of wins.values()) w.el.hidden = !(inChat() && (members.has(w.C.id) || w.chats.has(S.chat.id)));
}

on('gallery', (id) => reloadViewer(id));
on('refresh', () => { for (const w of wins.values()) drawHead(w); });
window.addEventListener('resize', () => { for (const w of wins.values()) place(w, w.rect); });
window.addEventListener('hashchange', () => { if (!/^#\/c\//.test(location.hash)) for (const w of wins.values()) w.el.hidden = true; });
