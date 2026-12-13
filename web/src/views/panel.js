// Right panel in a chat: scene mood + per-character slider nudges, summary & memory, voice meter.
import { tonePicker } from './tone.js';
import { get, post, patch } from '../api.js';
import { h, $, clear, icon, toast } from '../dom.js';
import { S, emit } from '../state.js';
import { avatar } from './sidebar.js';
import { SLIDERS } from './voiceeditor.js';
import { renderStory } from './story.js';
import { assistButton } from './assist.js';

export function toggleRightPanel(name) { S.rightPanel = name; emit('panel'); }

export function renderRightPanel(force = false) {
  const el = $('#rightpanel');
  if (!el) return;
  const shell = $('#shell');
  const open = S.route.view === 'chat' && !!S.rightPanel && !!S.chat;
  shell.classList.toggle('panel-open', open);
  if (!open) { clear(el); delete el.dataset.kind; return; }
  if (!force && el.dataset.kind === S.rightPanel && el.dataset.chat === String(S.chat.id) && el.firstChild) return;
  clear(el);
  el.dataset.kind = S.rightPanel; el.dataset.chat = String(S.chat.id);
  const tabs = h('div.rp-tabs',
    ...[['story', 'Story', 'book'], ['scene', 'Scene', 'sliders'], ['memory', 'Memory', 'notes'], ['meter', 'Meter', 'wave']].map(([k, label, ic]) =>
      h('button.rp-tab' + (S.rightPanel === k ? '.on' : ''), { on: { click: () => toggleRightPanel(k) } }, icon(ic, 15), label)),
    h('button.icon-btn.rp-close', { title: 'Close panel', on: { click: () => toggleRightPanel(null) } }, icon('x', 16)));
  const body = h('div.rp-body');
  el.append(tabs, body);
  ({ story: renderStory, scene: renderScene, memory: renderMemory, meter: renderMeter })[S.rightPanel]?.(body);
}

// ---------------------------------------------------------------- scene
let sceneTimer = null;
function saveScene(scene) {
  clearTimeout(sceneTimer);
  sceneTimer = setTimeout(async () => {
    try { const r = await patch(`/api/chats/${S.chat.id}`, { scene }); S.chat.scene = r.scene; } catch (e) { toast(e.message, 'error'); }
  }, 500);
}

const isStoryChat = () => S.chat?.kind === 'story';
function renderScene(body) {
  const scene = { mood: '', note: '', nudges: {}, ...(S.chat.scene || {}) };
  const mood = h('input.field', { placeholder: 'e.g. tense, rain on the windows, everyone tired', value: scene.mood || '' });
  const note = h('textarea.field', { rows: 3, placeholder: 'What is happening right now, who knows what. Sent a couple of messages from the end.' });
  note.value = scene.note || '';
  mood.addEventListener('input', () => { scene.mood = mood.value; saveScene({ mood: scene.mood, note: scene.note, nudges: scene.nudges }); });
  note.addEventListener('input', () => { scene.note = note.value; saveScene({ mood: scene.mood, note: scene.note, nudges: scene.nudges }); });
  // tone of the whole chat / story
  let toneTimer = null;
  const last = scene.toneLast;
  body.append(h('div.lbl-row', h('span.muted.small', isStoryChat() ? 'Tone of this story' : 'Tone of this chat')),
    tonePicker(scene.tone, (v) => {
      clearTimeout(toneTimer);
      toneTimer = setTimeout(async () => { try { const r = await patch(`/api/chats/${S.chat.id}`, { scene: { tone: v } }); S.chat.scene = r.scene; } catch (e) { toast(e.message, 'error'); } }, 400);
    }, { compact: true }),
    last && scene.tone ? h('p.tone-last' + (last.score <= 2 ? '.bad' : last.score === 3 ? '.meh' : ''), `Last check: ${last.score}/5 on tone${last.drift ? ` · ${last.drift}` : ''}`) : null,
    h('hr.soft'));
  body.append(h('div.lbl-row', h('span.muted.small', 'Set the scene'), assistButton({ kind: 'scene', small: true, label: 'Suggest', fields: { mood, note }, context: () => ({ chatId: S.chat.id }) })),
    h('label.lbl', 'Mood', mood), h('label.lbl', 'Scene note', note),
    h('p.hint', 'The mood also steers which example lines are picked for each character.'));
  for (const mem of S.chat.members) {
    const full = S.characters.find((c) => c.id === mem.id);
    const nudges = { ...(scene.nudges?.[mem.id] || {}) };
    const box = h('div.nudge-box');
    const head = h('div.nudge-head', avatar(mem, 26), h('span.nudge-name', mem.name), h('span.grow'),
      h('button.chip.ghost', { title: 'Back to the character’s baseline', on: { click: () => { scene.nudges = { ...scene.nudges, [mem.id]: {} }; saveScene({ mood: scene.mood, note: scene.note, nudges: scene.nudges }); draw({}); } } }, 'Reset'));
    const rows = h('div.nudges');
    const draw = (n) => {
      clear(rows);
      get(`/api/characters/${mem.id}`).then((c) => {
        clear(rows);
        for (const s of SLIDERS) {
          const base = c.voice.sliders[s.key] ?? 50;
          const delta = n[s.key] || 0;
          const val = h('span.val', delta ? `${delta > 0 ? '+' : ''}${delta}` : '±0');
          const input = h('input', { type: 'range', min: -50, max: 50, step: 5, value: delta });
          const eff = h('span.nudge-eff', { style: { '--base': `${base}%`, '--eff': `${Math.max(0, Math.min(100, base + delta))}%` } });
          input.addEventListener('input', () => {
            const v = Number(input.value); n[s.key] = v; val.textContent = v ? `${v > 0 ? '+' : ''}${v}` : '±0';
            eff.style.setProperty('--eff', `${Math.max(0, Math.min(100, base + v))}%`);
            scene.nudges = { ...scene.nudges, [mem.id]: { ...n } };
            saveScene({ mood: scene.mood, note: scene.note, nudges: scene.nudges });
          });
          rows.append(h('label.nudge', h('span.ctl-label', h('span', s.label, h('small.muted', ` ${s.lo} ↔ ${s.hi}`)), val), input, eff));
        }
      }).catch(() => rows.append(h('p.muted.small', 'Could not load the voice.')));
    };
    draw(nudges);
    box.append(head, rows);
    body.append(box);
    void full;
  }
}

// ---------------------------------------------------------------- memory
function renderMemory(body) {
  const save = (field) => (e) => {
    clearTimeout(e.target._t);
    e.target._t = setTimeout(() => patch(`/api/chats/${S.chat.id}`, { [field]: e.target.value }).then((r) => { S.chat[field] = r[field]; }).catch((x) => toast(x.message, 'error')), 600);
  };
  const summary = h('textarea.field', { rows: 10, placeholder: 'Written automatically once old messages no longer fit in the context. You can edit it.', on: { input: save('summary') } });
  summary.value = S.chat.summary || '';
  const notes = h('textarea.field', { rows: 8, placeholder: 'Facts the characters must never forget: names, promises, injuries, who knows what.', on: { input: save('memory') } });
  notes.value = S.chat.memory || '';
  const btn = h('button.chip', { on: { click: async () => {
    btn.disabled = true; btn.lastChild.textContent = ' Summarizing…';
    try { const r = await post(`/api/chats/${S.chat.id}/summarize`); summary.value = r.summary || ''; S.chat.summary = r.summary; toast('Summary updated.'); }
    catch (e) { toast(e.message, 'error'); }
    finally { btn.disabled = false; btn.lastChild.textContent = ' Summarize now'; }
  } } }, icon('refresh', 13), h('span', ' Summarize now'));
  body.append(h('label.lbl', 'Story so far (auto summary)', summary), h('div.row', btn, h('span.muted.small', 'Folds every message so far into the summary.')),
    h('label.lbl', 'Memory notes', notes), h('p.hint', 'Both are sent with every reply, near the top of the prompt.'));
}

// ---------------------------------------------------------------- meter
const FMT = { sentenceWords: (v) => v.toFixed(1), speechWords: (v) => Math.round(v), contractionRate: (v) => `${Math.round(v * 100)}%`, longWordShare: (v) => `${Math.round(v * 100)}%`,
  profanityPer100: (v) => v.toFixed(1), hedgesPer100: (v) => v.toFixed(1) };
const fmt = (k, v) => (v == null ? '—' : (FMT[k] || ((x) => (Math.round(x * 100) / 100)))(v));

function renderMeter(body) {
  const meters = S.chat.meters || [];
  body.append(h('p.hint', 'How the last five replies of each character compare with the targets their sliders set. Read-only: it never edits a reply. When something runs out of range, the next reply gets a one-line reminder (Settings → Models & cost → drift reminders).'));
  if (!meters.length) { body.append(h('div.coach-empty', icon('wave', 22), h('p', 'No replies to measure yet.'))); return; }
  for (const m of meters) {
    const mem = S.chat.members.find((x) => x.id === m.characterId) || { name: m.name, id: m.characterId };
    if (m.score == null) { body.append(h('div.meter-card', h('div.meter-head', avatar(mem, 30), h('span.nudge-name', mem.name)), h('p.muted.small', 'Not enough speech yet to measure (needs a few sentences).'))); continue; }
    const score = Math.round(m.score);
    const card = h('div.meter-card',
      h('div.meter-head', avatar(mem, 30), h('span.nudge-name', mem.name), h('span.grow'),
        h('span.meter-score' + (score >= 80 ? '.good' : score >= 55 ? '.mid' : '.bad'), { title: 'Share of measurable features inside their target range' }, h('span.ring', { style: { '--p': score / 100 } }), `${score}`)),
      m.out?.length ? h('ul.meter-out', m.out.map((o) => h('li', h('span', o.label), h('span.muted', ` ${fmt(o.key, o.value)} (wants ${fmt(o.key, o.target[0])}–${fmt(o.key, o.target[1])})`), h('span.dir', o.direction === 'high' ? ' ↑' : ' ↓')))) : h('p.muted.small', 'Everything measurable is in range.'),
      m.signatureOveruse?.length ? h('p.small', 'Overused: ', m.signatureOveruse.map((s) => `“${s.phrase}” ×${s.count}`).join(', ')) : null,
      m.neverHits?.length ? h('p.small.err', 'Never-says that got through: ', m.neverHits.map((s) => `“${s.phrase}” ×${s.count}`).join(', ')) : null,
      m.fingerprint != null ? h('p.small.muted', `Sounds like the line bank: ${Math.round(m.fingerprint * 100)}% similar`) : null,
      h('a.link', { href: `#/ch/${mem.id}/voice` }, 'Open voice editor'));
    body.append(card);
  }
}
