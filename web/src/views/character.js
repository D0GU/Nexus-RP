// Character page: card, voice, line bank, lore, test bench, portrait.
import { get, post, patch, del, api } from '../api.js';
import { h, $, clear, icon, toast, modal, ask, confirmBox, timeAgo } from '../dom.js';
import { S, avatarUrl, money } from '../state.js';
import { refresh, navigate, setSpend, renderTopbar } from '../main.js';
import { avatar, popMenu } from './sidebar.js';
import { voiceEditor, chipList } from './voiceeditor.js';
import { voiceAdvisor } from './advisor.js';
import { renderRP } from './render.js';
import { pickModel, shortModel } from './models.js';
import { newChatDialog } from './home.js';
import { worldName, worldDialog } from './worlds.js';
import { assistButton } from './assist.js';
import { galleryTab, openGallery } from './gallery.js';
import { targets } from '../../../server/voice/bands.js';

const TABS = [['card', 'Card', 'edit'], ['voice', 'Voice', 'voice'], ['lines', 'Line bank', 'quote'], ['bench', 'Test bench', 'play'], ['lore', 'Lore', 'scroll'], ['gallery', 'Gallery', 'image'], ['portrait', 'Portrait', 'sparkle']];
let C = null;            // the character (full)
let draft = null;        // unsaved voice profile
let dirty = false;

export async function renderCharacter(main, id, tab) {
  C = await get(`/api/characters/${id}`);
  draft = null; dirty = false;
  document.title = `${C.name} · Nexus`;
  const current = TABS.some(([k]) => k === tab) ? tab : (C.voice_status ? 'voice' : 'card');
  const wrap = h('div.char-page');
  const head = h('header.char-head',
    h('button.char-av', { title: 'Open the gallery', on: { click: () => openGallery(C) } }, avatar(C, 72)),
    h('div.grow',
      h('h1.shelf-title', C.name),
      h('div.char-sub', C.voice_status === 'drafting' ? h('span.badge', icon('voice', 12), 'drafting voice…') : C.voice_source ? h('span.muted', `voice from ${C.voice_source}`) : h('span.muted', 'no voice yet'),
        h('span.muted', ` · ${C.lines.length} lines`), C.model ? h('span.muted', ` · model ${shortModel(C.model)}`) : null,
        h('button.chip.ghost.world-chip', { title: 'The world this character belongs to', on: { click: (e) => worldMenu(e.currentTarget) } }, icon('globe', 12), worldName(C.world_id) || 'No world', icon('down', 11)))),
    h('button.btn.primary', { on: { click: async () => { const r = await post('/api/chats', { character_ids: [C.id] }); await refresh(); navigate(`#/c/${r.id}`); } } }, icon('chat', 15), 'Chat'),
    h('button.icon-btn', { title: 'More', on: { click: (e) => charMenu(e.currentTarget) } }, icon('dots')));
  const tabs = h('nav.char-tabs', TABS.map(([k, label, ic]) => h('a' + (k === current ? '.on' : ''), { href: `#/ch/${C.id}/${k}`, on: { click: (e) => { if (dirty && !confirm('Leave without saving the voice changes?')) e.preventDefault(); } } }, icon(ic, 14), label)));
  const body = h('div.char-body');
  wrap.append(head, tabs, body);
  main.append(wrap);
  ({ card: cardTab, voice: voiceTab, lines: linesTab, bench: benchTab, lore: loreTab, gallery: (b) => galleryTab(b, C), portrait: portraitTab })[current](body);
  if (C.voice_status === 'drafting') pollDraft(main, id, current);
}

function pollDraft(main, id, tab) {
  const t = setInterval(async () => {
    if (S.route.view !== 'character' || S.route.id !== id) { clearInterval(t); return; }
    const c = await get(`/api/characters/${id}`).catch(() => null);
    if (c && c.voice_status !== 'drafting') { clearInterval(t); toast(c.voice_status === 'ready' ? `${c.name}'s voice is ready.` : 'The voice draft failed. Try “Draft again”.', c.voice_status === 'ready' ? '' : 'error'); clear(main); await renderCharacter(main, id, tab); refresh(); }
  }, 3000);
}

function worldMenu(anchor) {
  const set = async (id, label) => { C = await patch(`/api/characters/${C.id}`, { world_id: id }); await refresh(); navigate(location.hash); toast(id ? `${C.name} now lives in ${label}.` : `${C.name} is not in any world.`); };
  popMenu(anchor, [
    ...S.worlds.map((w) => ({ label: w.theme ? `${w.name} · ${w.theme}` : w.name, icon: 'globe', check: C.world_id === w.id, run: () => set(w.id, w.name) })),
    { label: 'No world', icon: 'x', check: !C.world_id, run: () => set(null) },
    '-',
    { label: 'New world…', icon: 'plus', run: () => worldDialog(null, (w) => set(w.id, w.name)) },
    C.world_id ? { label: 'Open this world', icon: 'right', run: () => navigate(`#/w/${C.world_id}`) } : null,
  ]);
}

function charMenu(anchor) {
  popMenu(anchor, [
    { label: C.fav ? 'Unfavourite' : 'Favourite', icon: 'heart', run: async () => { await patch(`/api/characters/${C.id}`, { fav: !C.fav }); await refresh(); navigate(location.hash); } },
    { label: 'Model for this character…', icon: 'bolt', run: async () => {
      const v = await pickModel({ current: C.model, allowEmpty: true, emptyLabel: 'Use the chat’s model', title: `Model for ${C.name}` });
      if (v === null) return; await patch(`/api/characters/${C.id}`, { model: v }); toast(v ? `${C.name} now always uses ${shortModel(v)}.` : `${C.name} uses the chat’s model.`); navigate(location.hash);
    } },
    { label: 'Group chat with…', icon: 'users', run: () => newChatDialog([C.id]) },
    { label: 'Export SillyTavern card (PNG)', icon: 'download', run: () => { location.href = `/api/characters/${C.id}/export.png`; } },
    '-',
    { label: 'Delete character', icon: 'trash', danger: true, run: async () => {
      if (!await confirmBox(`Delete ${C.name}?`, 'Their chats lose this character; the line bank and character lorebook go too. Last night’s backup still has them.')) return;
      await del(`/api/characters/${C.id}`); await refresh(); navigate('#/');
    } },
  ]);
}

// ---------------------------------------------------------------- card
function cardTab(body) {
  const f = {};
  const field = (key, label, rows = 0, ph = '') => {
    const el = rows ? h('textarea.field', { rows, placeholder: ph }) : h('input.field', { placeholder: ph });
    el.value = C[key] || '';
    f[key] = el;
    return h('label.lbl', label, el);
  };
  const greetings = h('div.greetings');
  const alts = [...(C.alt_greetings || [])];
  const drawAlts = () => {
    clear(greetings);
    alts.forEach((g, i) => {
      const t = h('textarea.field', { rows: 4 }); t.value = g;
      t.addEventListener('input', () => { alts[i] = t.value; });
      greetings.append(h('div.alt', h('div.row', h('span.muted.small', `Alternate greeting ${i + 1} (a swipe on the first message)`), h('span.grow'), h('button.icon-btn.sm', { on: { click: () => { alts.splice(i, 1); drawAlts(); } } }, icon('x', 13))), t));
    });
    greetings.append(h('button.chip', { on: { click: () => { alts.push(''); drawAlts(); } } }, icon('plus', 12), 'Add alternate greeting'));
  };
  drawAlts();
  const tags = h('div');
  const mkTags = () => tags.replaceChildren(chipList(C.tags || [], 'Add a tag', (v) => { C.tags = v; }));
  mkTags();
  const save = h('button.btn.primary', { on: { click: async () => {
    const payload = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
    payload.alt_greetings = alts.filter((x) => x.trim());
    payload.tags = C.tags;
    try {
      const wasEmpty = !C.voice_status;
      C = await patch(`/api/characters/${C.id}`, payload);
      await refresh(); renderTopbar();
      toast(wasEmpty && C.description.length > 60 ? 'Saved. Drafting the voice from the card…' : 'Saved.');
      if (wasEmpty && C.description.length > 60) setTimeout(() => navigate(`#/ch/${C.id}/voice`), 400);
    } catch (e) { toast(e.message, 'error'); }
  } } }, 'Save card');
  const helper = assistButton({ kind: 'character', label: 'Help me write the card',
    fields: () => ({ name: f.name, description: f.description, personality: f.personality, scenario: f.scenario, first_mes: f.first_mes, cast_note: f.cast_note,
      tags: { get: () => C.tags || [], set: (v) => { C.tags = v; mkTags(); } } }),
    context: () => ({ worldId: C.world_id, characterId: C.id }) });
  body.append(h('div.card-assist', helper, h('span.muted.small', 'Describe the character in a line or two; empty fields get filled and your text is kept. Save when you are happy.')));
  body.append(h('div.form-grid',
    h('div.col',
      field('name', 'Name'),
      field('description', 'Description (appearance, background, what they want)', 12),
      field('personality', 'Personality', 3),
      field('scenario', 'Scenario', 3),
      field('cast_note', 'Cast note: what others see at first sight (used in group chats)', 2, 'Tall, soot-stained apron, watches the door.'),
      h('label.lbl', 'Tags', tags)),
    h('div.col',
      field('first_mes', 'First message (greeting)', 8),
      greetings,
      h('details.adv', h('summary', 'Advanced (SillyTavern fields)'),
        field('mes_example', 'Example dialogue (used only until the line bank has lines)', 6),
        field('system_prompt', 'Card instructions (added to the prompt, never replacing the main prompt)', 3),
        field('post_history', 'Post-history instructions (read last)', 2),
        field('creator_notes', 'Creator notes (not sent)', 3),
        h('div.two', field('creator', 'Creator'), field('version', 'Version'))))),
  h('div.row.end.sticky-save', save));
}

// ---------------------------------------------------------------- voice
function voiceTab(body) {
  const status = h('div.voice-status');
  const saveBtn = h('button.btn.primary', { disabled: true, on: { click: saveVoice } }, 'Save voice');
  const ed = voiceEditor({ profile: draft || C.voice, name: C.name, onChange: (p) => { draft = p; dirty = true; saveBtn.disabled = false; } });
  async function saveVoice() {
    try { C = await patch(`/api/characters/${C.id}`, { voice: ed.get() }); draft = null; dirty = false; saveBtn.disabled = true; toast('Voice saved.'); }
    catch (e) { toast(e.message, 'error'); }
  }
  const redraft = h('button.chip', { title: 'Replace the voice with a fresh draft from the card', on: { click: () => draftDialog(false) } }, icon('refresh', 13), 'Draft again from card');
  const fromRef = h('button.chip', { title: 'Paste text or upload a book/transcript the character talks in', on: { click: () => draftDialog(true) } }, icon('upload', 13), 'Draft from a reference');
  status.append(h('div.row', C.voice_source ? h('span.muted.small', C.voice_source === 'advisor' ? 'Current voice tuned with the advisor.' : `Current voice drafted from ${C.voice_source}.`) : h('span.muted.small', 'No voice drafted yet.'), h('span.grow'), redraft, fromRef,
    h('a.chip', { href: `#/ch/${C.id}/bench` }, icon('play', 13), 'Test bench'), saveBtn));
  const advisor = voiceAdvisor({ C, getProfile: () => ed.get(), isDirty: () => dirty,
    onApplied: (char) => { C = char; draft = null; dirty = false; refresh(); navigate(`#/ch/${C.id}/voice`); } });
  body.append(status, advisor, ed.el);
}

function draftDialog(withRef) {
  const text = h('textarea.field', { rows: 8, placeholder: `Paste lines, a scene, or a transcript where ${C.name} talks. Names and quote marks help me find their lines.` });
  const file = h('input', { type: 'file', accept: '.txt,.md,.epub,.docx,.html,.htm,.json,.jsonl' });
  const status = h('p.muted.small');
  const btn = h('button.btn.primary', withRef ? 'Draft voice from this' : 'Draft again');
  const m = modal(h('div.ask', h('h3', withRef ? `Draft ${C.name}'s voice from a reference` : `Draft ${C.name}'s voice from the card`),
    withRef ? h('p.muted.small', 'Upload a book (EPUB/DOCX/TXT) or a chat log, or paste text. Only the passages where this character speaks are sent to the model.') : h('p.muted.small', 'This replaces the profile and the auto-drafted example lines. Lines you saved from edits or added by hand stay.'),
    withRef ? text : null, withRef ? h('label.lbl', 'Or a file', file) : null, status,
    h('div.row.end', h('button.btn.ghost', { on: { click: () => m.close() } }, 'Cancel'), btn)));
  btn.addEventListener('click', async () => {
    btn.disabled = true; status.textContent = 'Drafting (about 20–40 seconds)…';
    try {
      let r;
      if (withRef && file.files[0]) r = await api('POST', `/api/characters/${C.id}/voice/reference?name=${encodeURIComponent(file.files[0].name)}`, file.files[0]);
      else r = await post(`/api/characters/${C.id}/voice/draft`, { reference: withRef ? text.value : '', referenceName: withRef ? 'pasted text' : '' });
      m.close(); toast(`Voice drafted · ${r.lines} example lines${r.cost ? ` · ${money(r.cost)}` : ''}.`);
      draft = null; dirty = false; refresh(); navigate(`#/ch/${C.id}/voice`);
    } catch (e) { status.textContent = e.message; btn.disabled = false; }
  });
}

// ---------------------------------------------------------------- lines
function linesTab(body) {
  const list = h('div.lines');
  const filter = h('input.field', { type: 'search', placeholder: 'Filter by text, mood or situation' });
  const draw = () => {
    clear(list);
    const t = filter.value.trim().toLowerCase();
    const items = C.lines.filter((l) => !t || l.text.toLowerCase().includes(t) || l.situation.toLowerCase().includes(t) || l.moods.some((m) => m.includes(t)));
    if (!C.lines.length) list.append(h('div.coach-empty', icon('quote', 22), h('p', 'No example lines yet.'), h('p.muted', 'Draft the voice, add lines here, or save lines from chat edits and re-voices.')));
    for (const l of items) list.append(lineRow(l, draw));
  };
  filter.addEventListener('input', draw);
  const text = h('textarea.field', { rows: 2, placeholder: `"A line ${C.name} would say."` });
  const moods = h('input.field', { placeholder: 'moods, comma separated (tired, amused)' });
  const situation = h('input.field', { placeholder: 'situation (turning down a customer)' });
  const add = h('form.add-line', { on: { submit: async (e) => {
    e.preventDefault();
    if (!text.value.trim()) return;
    const l = await post('/api/lines', { character_id: C.id, text: text.value.trim(), moods: moods.value.split(',').map((x) => x.trim()).filter(Boolean), situation: situation.value });
    C.lines.unshift(l); text.value = ''; moods.value = ''; situation.value = ''; draw();
  } } }, text, h('div.two', moods, situation), h('div.row.end', h('button.btn.primary', { type: 'submit' }, icon('plus', 14), 'Add line')));
  body.append(h('p.hint', 'Up to four lines are picked for each reply by mood and topic, rotating so the same ones don’t repeat. They show the voice; the model is told never to reuse their wording. Keep them different from each other and free of props.'),
    add, filter, list);
  draw();
}

const SRC = { auto: 'drafted', reference: 'from reference', edit: 'your edit', revoice: 're-voiced', manual: 'added by you' };
function lineRow(l, redraw) {
  const row = h('div.line-row');
  const view = () => {
    clear(row);
    row.append(h('div.lr-text', { html: renderRP(l.text) }),
      h('div.lr-meta', ...l.moods.map((m) => h('span.mood', m)), l.situation ? h('span.muted.small', l.situation) : null, h('span.src', SRC[l.source] || l.source), l.uses ? h('span.muted.small', `used ${l.uses}×`) : null,
        h('span.grow'),
        h('button.icon-btn.sm', { title: 'Edit', on: { click: edit } }, icon('edit', 13)),
        h('button.icon-btn.sm', { title: 'Delete', on: { click: async () => { await del(`/api/lines/${l.id}`); C.lines = C.lines.filter((x) => x.id !== l.id); redraw(); } } }, icon('trash', 13))));
  };
  const edit = () => {
    clear(row);
    const t = h('textarea.field', { rows: 2 }); t.value = l.text;
    const mo = h('input.field', { value: l.moods.join(', ') });
    const si = h('input.field', { value: l.situation });
    row.append(t, h('div.two', mo, si), h('div.row.end', h('button.btn.ghost', { on: { click: view } }, 'Cancel'), h('button.btn.primary', { on: { click: async () => {
      Object.assign(l, await patch(`/api/lines/${l.id}`, { text: t.value, moods: mo.value.split(',').map((x) => x.trim()).filter(Boolean), situation: si.value })); view();
    } } }, 'Save')));
  };
  view();
  return row;
}

// ---------------------------------------------------------------- test bench
const SITUATIONS = ['Someone asks them for a favour they don’t want to do.', 'They get good news they didn’t expect.', 'A stranger insults their work.', 'They have to admit they were wrong.', 'Someone they care about is leaving for a long time.'];
function benchTab(body) {
  const saved = C.voice;
  const current = draft || C.voice;
  const situation = h('input.field', { placeholder: 'A situation, e.g. “tell her the bridge is out”', value: SITUATIONS[Math.floor(Math.random() * SITUATIONS.length)] });
  let model = C.model || '';
  const modelBtn = h('button.chip', { on: { click: async () => { const v = await pickModel({ current: model, allowEmpty: true, emptyLabel: 'Default model' }); if (v !== null) { model = v; modelBtn.lastChild.textContent = shortModel(model || S.settings.gen?.defaultModel); } } } }, icon('bolt', 12), h('span', shortModel(model || S.settings.gen?.defaultModel)));
  const left = h('div.bench-col'); const right = h('div.bench-col');
  const compare = !!draft;
  const go = h('button.btn.primary', { on: { click: run } }, icon('play', 14), compare ? 'Compare' : 'Try it');
  async function one(col, profile, label) {
    clear(col).append(h('div.bench-label', label), h('div.bench-out', h('span.thinking', h('i'), h('i'), h('i'))));
    try {
      const r = await post(`/api/characters/${C.id}/test`, { profile, situation: situation.value, model });
      const t = targets(profile);
      clear(col).append(h('div.bench-label', label, h('span.muted.small', ` · ${shortModel(r.model)} · ${money(r.cost || 0)}`)),
        h('div.bench-out.msg-body', { html: renderRP(r.text) }), featureTable(r.features, t));
      return r.cost || 0;
    } catch (e) { clear(col).append(h('div.bench-label', label), h('p.err', e.message)); return 0; }
  }
  async function run() {
    if (!situation.value.trim()) return;
    go.disabled = true;
    await Promise.all([one(left, saved, compare ? 'Saved voice' : 'Current voice'), compare ? one(right, current, 'Your unsaved changes') : Promise.resolve()]);
    go.disabled = false;
    refresh();
  }
  situation.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
  body.append(h('p.hint', compare ? 'You have unsaved voice changes: the bench runs the saved voice and your draft side by side on the same situation.' : 'Type a situation and see how the character says it. Change the voice (without saving) and come back to compare side by side.'),
    h('div.bench-bar', situation, modelBtn, go),
    h('div.chips', SITUATIONS.map((s) => h('button.chip.ghost', { on: { click: () => { situation.value = s; } } }, s))),
    h('div.bench' + (compare ? '.two' : ''), left, compare ? right : null));
}

function featureTable(f, t) {
  const row = (label, v, [a, b], pct) => {
    if (v == null) return null;
    const ok = v >= a && v <= b;
    const show = (x) => (pct ? `${Math.round(x * 100)}%` : Math.round(x * 10) / 10);
    return h('tr' + (ok ? '' : '.off'), h('td', label), h('td', show(v)), h('td.muted', `${show(a)}–${show(b)}`));
  };
  return h('table.feat',
    h('tr', h('th', ''), h('th', 'got'), h('th', 'target')),
    row('Words / sentence', f.sentenceWords, t.sentenceWords), row('Spoken words', f.speechWords, t.speechWords),
    row('Contractions', f.contractionRate, t.contractionRate, true), row('Long words', f.longWordShare, t.longWordShare, true),
    row('Swears / 100', f.profanityPer100, t.profanityPer100), row('Hedges / 100', f.hedgesPer100, t.hedgesPer100));
}

// ---------------------------------------------------------------- lore
async function loreTab(body) {
  body.append(h('p.hint', 'Character lorebooks travel with the character: their entries can trigger in any chat this character is in.'));
  const books = C.lorebooks;
  for (const b of books) body.append(h('a.lore-link', { href: `#/lore/${b.id}` }, icon('scroll', 15), b.name));
  body.append(h('div.row',
    h('button.chip', { on: { click: async () => { const r = await post('/api/lorebooks', { name: `${C.name} lore`, scope: 'character', owner_id: C.id }); await refresh(); navigate(`#/lore/${r.id}`); } } }, icon('plus', 12), 'New character lorebook'),
    h('button.chip', { on: { click: () => importLore() } }, icon('upload', 12), 'Import a lorebook JSON for this character')));
  function importLore() {
    const file = h('input', { type: 'file', accept: '.json,application/json' });
    file.addEventListener('change', async () => {
      const f = file.files[0]; if (!f) return;
      try { const r = await api('POST', `/api/lorebooks/import?scope=character&owner=${C.id}&name=${encodeURIComponent(f.name)}`, f); toast(`Imported ${r.entries} entries.`); await refresh(); navigate(`#/lore/${r.id}`); }
      catch (e) { toast(e.message, 'error'); }
    });
    file.click();
  }
}

// ---------------------------------------------------------------- portrait
async function portraitTab(body) {
  const cur = h('div.portrait-cur', C.avatar ? h('img', { src: avatarUrl(C.avatar), alt: '' }) : h('div.portrait.big', { style: { '--hue': (C.id * 47) % 360 } }, h('span.portrait-initial', C.name[0])));
  const upload = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true });
  upload.addEventListener('change', async () => {
    const f = upload.files[0]; if (!f) return;
    try { const r = await api('PUT', `/api/characters/${C.id}/avatar`, f); C.avatar = r.avatar; toast('Portrait updated.'); await refresh(); navigate(location.hash); }
    catch (e) { toast(e.message, 'error'); }
  });
  const prompt = h('textarea.field', { rows: 3, placeholder: 'Danbooru-style tags work best: 1girl, solo, red hair, braid, freckles, leather apron, forge, upper body, looking at viewer' });
  const count = h('select.field.inline-sel', [1, 2, 3, 4].map((n) => h('option', { value: n, selected: n === 4 }, `${n} candidate${n > 1 ? 's' : ''}`)));
  const status = h('p.muted.small', 'Checking the ComfyUI box…');
  const grid = h('div.cand-grid');
  const go = h('button.btn.primary', { disabled: true, on: { click: async () => {
    if (!prompt.value.trim()) { toast('Describe the portrait first.'); return; }
    go.disabled = true; clear(grid); status.textContent = 'Painting on the RTX 2060… (about 20–40 s per candidate)';
    try {
      const out = await post(`/api/characters/${C.id}/portraits`, { prompt: prompt.value, count: Number(count.value) });
      status.textContent = 'Pick one (candidates are kept for six hours).';
      status.textContent = 'Click one to use it as the portrait, or keep any in the gallery.';
      for (const o of out) {
        const keep = h('button.chip.ghost.sm-chip', { on: { click: async (e) => { e.stopPropagation(); await post(`/api/characters/${C.id}/portraits/pick`, { file: o.file, galleryOnly: true, caption: prompt.value.slice(0, 200) }); keep.disabled = true; keep.lastChild.textContent = ' In gallery'; refresh(); } } }, icon('image', 12), h('span', ' Keep in gallery'));
        grid.append(h('div.cand-wrap', h('button.cand', { on: { click: async () => { const r = await post(`/api/characters/${C.id}/portraits/pick`, { file: o.file, caption: prompt.value.slice(0, 200) }); C.avatar = r.avatar; toast('Portrait set (also kept in the gallery).'); await refresh(); navigate(location.hash); } } }, h('img', { src: `/api/media/${o.file}`, alt: '' }), h('span', `seed ${o.seed}`)), keep));
      }
    } catch (e) { status.textContent = e.message; }
    finally { go.disabled = false; }
  } } }, icon('image', 14), 'Paint');
  body.append(h('div.portrait-tab', h('div', cur, h('div.row', h('button.chip', { on: { click: () => upload.click() } }, icon('upload', 12), 'Upload an image'), upload)),
    h('div.grow', h('h3.side-h', icon('image', 14), 'Generate on ComfyUI'), prompt, h('div.row', count, go), status, grid)));
  try {
    const s = await get('/api/comfy/status');
    if (s.ok) { status.textContent = `ComfyUI is up (${s.checkpoints?.length || 0} checkpoints).`; go.disabled = false; }
    else status.textContent = 'ComfyUI is not reachable right now (CT 109). Upload an image instead, or start the box.';
  } catch { status.textContent = 'ComfyUI status unknown.'; }
}
