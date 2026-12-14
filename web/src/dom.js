// Tiny DOM helpers: h('div.cls#id', {attrs, on:{click}}, ...children)
export function h(sel, attrs, ...kids) {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { kids.unshift(attrs); attrs = {}; }
  const m = sel.match(/^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i);
  const el = document.createElement(m?.[1] || 'div');
  for (const part of (m?.[2] || '').match(/[.#][\w-]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1);
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; } }
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset' && typeof v === 'object') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

// Native append()/prepend()/replaceChildren() print null and false as text ("null"). The app builds a lot of
// optional children with `cond ? h(...) : null`, so skip them everywhere instead of at every call site.
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  for (const name of ['append', 'prepend', 'replaceChildren']) {
    const orig = proto[name];
    proto[name] = function (...kids) { return orig.apply(this, kids.filter((k) => k != null && k !== false)); };
  }
}

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };
export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Inline SVG icons (stroke style, 24 grid)
const P = {
  menu: 'M4 7h16M4 12h16M4 17h10',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6L6 18',
  chat: 'M5 5h14a1 1 0 011 1v9a1 1 0 01-1 1h-7l-4 3v-3H5a1 1 0 01-1-1V6a1 1 0 011-1z',
  settings: 'M12 9a3 3 0 100 6 3 3 0 000-6zM19.4 13a7.6 7.6 0 000-2l2-1.5-2-3.4-2.4 1a7.4 7.4 0 00-1.7-1L15 3.5h-4l-.3 2.6a7.4 7.4 0 00-1.7 1l-2.4-1-2 3.4L6.6 11a7.6 7.6 0 000 2l-2 1.5 2 3.4 2.4-1a7.4 7.4 0 001.7 1l.3 2.6h4l.3-2.6a7.4 7.4 0 001.7-1l2.4 1 2-3.4z',
  sound: 'M5 10v4h3l4 4V6L8 10H5zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11',
  mute: 'M5 10v4h3l4 4V6L8 10H5zM16 10l5 5M21 10l-5 5',
  book: 'M5 4h10a3 3 0 013 3v13H8a3 3 0 01-3-3V4zM5 17a3 3 0 013-3h10',
  shelf: 'M4 20h16M6 20V6h3v14M11 20V4h3v16M16 20l2-13 3 .5-2 12.5',
  history: 'M4 12a8 8 0 108-8 8 8 0 00-6 2.7M4 4v4h4M12 8v4l3 2',
  notes: 'M6 4h9l4 4v12H6zM14 4v5h5M9 13h6M9 16h4',
  codex: 'M12 6c-2-1.3-5-2-8-2v14c3 0 6 .7 8 2 2-1.3 5-2 8-2V4c-3 0-6 .7-8 2zM12 6v14',
  trash: 'M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  drag: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  dice: 'M5 4h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01',
  send: 'M5 12h13M13 6l6 6-6 6',
  stop: 'M7 7h10v10H7z',
  check: 'M5 12l5 5L20 7',
  down: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  left: 'M15 6l-6 6 6 6',
  flame: 'M12 3c1 4 5 5 5 10a5 5 0 01-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3-1-3 0-6 1-8.5z',
  export: 'M12 4v11M7 9l5-5 5 5M5 15v4h14v-4',
  quote: 'M7 7h4v4c0 3-1.5 5-4 6M14 7h4v4c0 3-1.5 5-4 6',
  bold: 'M7 5h6a3.5 3.5 0 010 7H7zM7 12h7a3.5 3.5 0 010 7H7z',
  italic: 'M11 5h6M7 19h6M14 5l-4 14',
  scene: 'M6 12h.01M12 12h.01M18 12h.01',
  system: 'M4 6h16v12H4zM8 10h8M8 14h5',
  status: 'M5 4h14v16H5zM8 8h3M13 8h3M8 12h3M13 12h3M8 16h3M13 16h3',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
  logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  fullscreen: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6z',
  dots: 'M6 12h.01M12 12h.01M18 12h.01',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 20c1.5-4 4.5-6 8-6s6.5 2 8 6',
  users: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 19c1-3.5 3.6-5 6.5-5s5.5 1.5 6.5 5M16 4.5a3.5 3.5 0 010 6.8M18 14c2 .6 3.3 2.2 4 5',
  voice: 'M12 4a3 3 0 00-3 3v5a3 3 0 006 0V7a3 3 0 00-3-3zM6 11a6 6 0 0012 0M12 17v3',
  wave: 'M3 12h2M7 8v8M11 5v14M15 9v6M19 7v10M21 12h0',
  wand: 'M5 19L15 9M14 5l1-2 1 2 2 1-2 1-1 2-1-2-2-1zM19 11l.6-1.2L21 9l-1.4-.6L19 7l-.6 1.4L17 9l1.4.8z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  download: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  fork: 'M7 4v6a4 4 0 004 4h2a4 4 0 014 4v2M7 4a2 2 0 100 .01M17 20a2 2 0 100 .01M17 4v6',
  refresh: 'M4 12a8 8 0 0114-5.3L20 9M20 4v5h-5M20 12a8 8 0 01-14 5.3L4 15M4 20v-5h5',
  sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
  layers: 'M12 4l9 5-9 5-9-5 9-5zM3 14l9 5 9-5',
  play: 'M7 5l12 7-12 7z',
  skip: 'M6 5l9 7-9 7zM18 5v14',
  copy: 'M8 8h11v12H8zM5 16V4h11',
  hide: 'M3 3l18 18M10.6 6.1A10 10 0 0112 6c6 0 10 6 10 6a17 17 0 01-3.2 3.8M6.3 7.6A17 17 0 002 12s4 6 10 6a9.6 9.6 0 004.4-1',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z',
  globe: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
  coin: 'M12 3a9 9 0 100 18 9 9 0 000-18zM14.5 9.5c-.5-1-1.4-1.5-2.5-1.5-1.5 0-2.5.8-2.5 2s1 1.6 2.5 2 2.5.8 2.5 2-1 2-2.5 2c-1.2 0-2.1-.5-2.6-1.5M12 6.5v1.5M12 16v1.5',
  bolt: 'M13 3L5 14h6l-1 7 8-11h-6z',
  scroll: 'M7 4h11a2 2 0 012 2v1h-4M7 4a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7M7 4a2 2 0 012 2v12M12 10h4M12 14h4',
};
export function icon(name, size = 18) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size);
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.6');
  s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.classList.add('icon');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', P[name] || P.dots);
  s.append(p);
  return s;
}

export function toast(msg, kind = '') {
  let host = $('#toasts');
  if (!host) { host = h('div#toasts'); document.body.append(host); }
  const t = h('div.toast' + (kind ? '.' + kind : ''), msg);
  host.append(t);
  setTimeout(() => t.classList.add('out'), kind === 'error' ? 6000 : 3200);
  setTimeout(() => t.remove(), kind === 'error' ? 6600 : 3800);
}

// Promise-based modal prompts
export function modal(content, { wide = false, onClose } = {}) {
  const back = h('div.modal-back');
  const box = h('div.modal' + (wide ? '.wide' : ''), { role: 'dialog' }, content);
  back.append(box);
  const close = () => { back.classList.add('out'); setTimeout(() => back.remove(), 160); document.removeEventListener('keydown', onKey); onClose?.(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  return { close, box };
}

export function ask(title, { value = '', placeholder = '', ok = 'Save', multiline = false } = {}) {
  return new Promise((resolve) => {
    const input = multiline ? h('textarea.field', { rows: 5, placeholder }) : h('input.field', { type: 'text', placeholder });
    input.value = value;
    let done = false;
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const form = h('form.ask', { on: { submit: (e) => { e.preventDefault(); finish(input.value.trim()); } } },
      h('h3', title), input,
      h('div.row.end', h('button.btn.ghost', { type: 'button', on: { click: () => finish(null) } }, 'Cancel'), h('button.btn.primary', { type: 'submit' }, ok)));
    const m = modal(form, { onClose: () => { if (!done) { done = true; resolve(null); } } });
    setTimeout(() => { input.focus(); input.select?.(); }, 30);
  });
}

export function confirmBox(title, body, { ok = 'Delete', danger = true } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const m = modal(h('div.ask', h('h3', title), body ? h('p.muted', body) : null,
      h('div.row.end', h('button.btn.ghost', { on: { click: () => finish(false) } }, 'Cancel'),
        h('button.btn' + (danger ? '.danger' : '.primary'), { on: { click: () => finish(true) } }, ok))),
    { onClose: () => { if (!done) { done = true; resolve(false); } } });
  });
}

export function timeAgo(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) +
    ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export const countWords = (text) => (String(text).match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
