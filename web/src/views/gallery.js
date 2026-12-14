// Per-character galleries (like SillyTavern's): a grid on the character page, a lightbox from anywhere
// (character page, a character's avatar in a chat), upload by button, drag & drop or paste.
import { get, post, patch, del, api } from '../api.js';
import { h, clear, icon, toast, modal, ask, confirmBox } from '../dom.js';
import { S, emit } from '../state.js';
import { refresh, navigate } from '../main.js';
import { popMenu } from './sidebar.js';
import { openViewer } from './viewer.js';

const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';

async function uploadFiles(characterId, files) {
  let ok = 0;
  for (const f of files) {
    if (!/^image\//.test(f.type)) continue;
    try { await api('POST', `/api/characters/${characterId}/gallery?caption=${encodeURIComponent(f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').slice(0, 120))}`, f); ok++; }
    catch (e) { toast(`${f.name}: ${e.message}`, 'error'); }
  }
  if (ok) toast(`Added ${ok} image${ok > 1 ? 's' : ''}.`);
  return ok;
}

/** The Gallery tab on a character page. */
export async function galleryTab(body, C) {
  const grid = h('div.gal-grid');
  const file = h('input', { type: 'file', accept: ACCEPT, multiple: true, hidden: true });
  const count = h('span.muted.small');
  let items = [];
  const load = async () => {
    items = await get(`/api/characters/${C.id}/gallery`);
    clear(grid);
    count.textContent = `${items.length} image${items.length === 1 ? '' : 's'}`;
    items.forEach((g, k) => grid.append(h('button.gal-tile' + (g.file === C.avatar ? '.is-avatar' : ''), { title: g.caption || 'Open', on: { click: () => openGallery(C, k, { items, onChange: load }) } },
      h('img', { src: g.url, alt: g.caption || '', loading: 'lazy' }),
      g.file === C.avatar ? h('span.gal-badge', 'avatar') : null,
      g.caption ? h('span.gal-cap', g.caption) : null)));
    if (!items.length) grid.append(h('div.gal-empty', icon('image', 24), h('p', 'No images yet.'), h('p.muted.small', 'Drop images here, paste one (Ctrl+V), or upload. Portraits you paint on the Portrait tab land here too.')));
  };
  file.addEventListener('change', async () => { if (await uploadFiles(C.id, [...file.files])) { await load(); refresh(); emit('gallery', C.id); } file.value = ''; });
  const drop = h('div.gal-drop', grid);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async (e) => { e.preventDefault(); drop.classList.remove('over'); if (await uploadFiles(C.id, [...e.dataTransfer.files])) { await load(); refresh(); emit('gallery', C.id); } });
  const onPaste = async (e) => {
    if (!document.body.contains(drop)) { document.removeEventListener('paste', onPaste); return; }
    const imgs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (imgs.length && await uploadFiles(C.id, imgs)) { await load(); refresh(); emit('gallery', C.id); }
  };
  document.addEventListener('paste', onPaste);
  body.append(h('div.gal-head', h('button.btn.primary', { on: { click: () => file.click() } }, icon('upload', 14), 'Add images'), file, count, h('span.grow'),
    h('a.chip.ghost', { href: `#/ch/${C.id}/portrait` }, icon('image', 13), 'Paint with ComfyUI')), drop);
  await load();
}

/** Lightbox over a character's gallery. C: { id, name, avatar }. */
export async function openGallery(C, start = 0, { items = null, onChange = null } = {}) {
  items = items || await get(`/api/characters/${C.id}/gallery`);
  if (!items.length) { toast(`${C.name} has no gallery images yet.`); return; }
  let k = Math.max(0, Math.min(items.length - 1, start));
  const img = h('img.lb-img', { alt: '' });
  const cap = h('div.lb-cap');
  const pos = h('span.lb-pos');
  const stage = h('div.lb-stage', img);
  const prev = h('button.lb-nav.prev', { title: 'Previous (←)', on: { click: () => go(-1) } }, icon('left', 22));
  const next = h('button.lb-nav.next', { title: 'Next (→)', on: { click: () => go(1) } }, icon('right', 22));
  const strip = h('div.lb-strip');
  const tools = h('div.lb-tools');
  const box = h('div.lightbox', h('div.lb-top', h('strong', C.name), pos, h('span.grow'), tools, h('button.icon-btn', { title: 'Close (Esc)', on: { click: () => m.close() } }, icon('x', 18))),
    h('div.lb-main', prev, stage, next), cap, strip);
  const m = modal(box, { onClose: () => document.removeEventListener('keydown', onKey) });
  m.box.classList.add('lb-modal');
  const notify = () => { onChange?.(); emit('gallery', C.id); };
  const changed = () => { notify(); refresh(); };
  function draw() {
    const g = items[k];
    img.src = g.url;
    pos.textContent = `${k + 1} / ${items.length}`;
    clear(cap).append(g.caption ? h('span', g.caption) : h('span.muted', 'No caption'),
      h('button.link', { on: { click: async () => { const v = await ask('Caption', { value: g.caption, placeholder: 'What the picture shows (the model reads this if you show it in a chat)' }); if (v === null) return; Object.assign(g, await patch(`/api/gallery/${g.id}`, { caption: v })); draw(); notify(); } } }, 'Edit'));
    clear(tools).append(
      /^#\/c\//.test(location.hash) && innerWidth > 860 ? h('button.chip.ghost', { title: 'Keep this picture open beside the chat while you write', on: { click: () => { m.close(); openViewer(C, { index: k }).catch(() => {}); } } }, icon('image', 13), 'Beside chat') : null,
      S.chat && S.chat.members?.some((x) => x.id === C.id) ? h('button.chip', { title: 'Post this picture in the open chat', on: { click: () => sendToChat(g, S.chat.id) } }, icon('chat', 13), 'Show in chat') : null,
      g.file !== C.avatar ? h('button.chip.ghost', { title: 'Use as portrait', on: { click: async () => { const r = await post(`/api/gallery/${g.id}/avatar`); C.avatar = r.avatar; toast('Portrait set.'); draw(); changed(); } } }, icon('user', 13), 'Use as portrait') : h('span.badge', 'portrait'),
      h('a.icon-btn', { href: g.url, download: `${C.name}-${g.id}`, title: 'Download' }, icon('download', 16)),
      h('button.icon-btn', { title: 'More', on: { click: (e) => popMenu(e.currentTarget, [
        k > 0 ? { label: 'Move earlier', icon: 'left', run: () => reorder(-1) } : null,
        k < items.length - 1 ? { label: 'Move later', icon: 'right', run: () => reorder(1) } : null,
        '-',
        { label: 'Delete image', icon: 'trash', danger: true, run: async () => {
          if (!await confirmBox('Delete this image?', g.file === C.avatar ? 'It stays as the portrait until you pick another.' : 'It is removed from the gallery.')) return;
          await del(`/api/gallery/${g.id}`); items.splice(k, 1); changed();
          if (!items.length) { m.close(); return; }
          k = Math.min(k, items.length - 1); drawStrip(); draw();
        } },
      ]) } }, icon('dots', 16)));
    prev.disabled = k === 0; next.disabled = k === items.length - 1;
    strip.querySelectorAll('.lb-thumb').forEach((t, n) => t.classList.toggle('on', n === k));
    strip.children[k]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function drawStrip() { clear(strip).append(...items.map((g, n) => h('button.lb-thumb', { on: { click: () => { k = n; draw(); } } }, h('img', { src: g.url, alt: '', loading: 'lazy' })))); }
  async function reorder(dir) {
    const [g] = items.splice(k, 1); items.splice(k + dir, 0, g); k += dir;
    await patch(`/api/gallery/${g.id}`, { order: items.map((x) => x.id) });
    drawStrip(); draw(); notify();
  }
  function go(d) { const n = k + d; if (n >= 0 && n < items.length) { k = n; draw(); } }
  const onKey = (e) => { if (e.key === 'ArrowLeft') go(-1); else if (e.key === 'ArrowRight') go(1); };
  document.addEventListener('keydown', onKey);
  async function sendToChat(g, chatId) {
    try {
      const msg = await post(`/api/gallery/${g.id}/send`, { chat_id: chatId });
      m.close();
      if (S.chat?.id === chatId) { S.chat.messages.push(msg); window.dispatchEvent(new CustomEvent('nexus:chat-changed')); }
      toast('Posted in the chat. The model sees the caption.');
    } catch (e) { toast(e.message, 'error'); }
  }
  drawStrip(); draw();
}
