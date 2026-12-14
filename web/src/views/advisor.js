// Voice advisor on a character's Voice tab: ask for a change ("drier, swears when cornered") or a diagnosis
// ("why does she sound flat lately?"). The advisor proposes a revised voice and line-bank changes; nothing is
// saved until Apply, and Apply keeps an Undo. /voice <name>: <request> opens this with the request asked.
import { post } from '../api.js';
import { h, clear, icon, toast } from '../dom.js';
import { money } from '../state.js';
import { SLIDERS } from './voiceeditor.js';
import { renderRP } from './render.js';

const logs = new Map(); // character id -> turns (kept while the app is open, so re-renders keep the conversation)
const CONTRACTIONS = ['never', 'rarely', 'sometimes', 'usually', 'always'];
const EXAMPLES = ['Why does she sound flat lately?', 'Make the voice drier and more sarcastic', 'Less formal, more contractions', 'Give them a light Scottish accent', 'They swear when cornered, never otherwise', 'Fewer fillers, shorter lines'];

/** Field-by-field differences between two profiles, for the "exact changes" list. */
export function diffProfiles(a, b) {
  const out = [];
  for (const s of SLIDERS) if (a.sliders[s.key] !== b.sliders[s.key]) out.push(`${s.label} ${a.sliders[s.key]} → ${b.sliders[s.key]}`);
  if (a.contractions !== b.contractions) out.push(`Contractions: ${CONTRACTIONS[a.contractions]} → ${CONTRACTIONS[b.contractions]}`);
  if (a.echo !== b.echo) out.push(`Echoing: ${a.echo} → ${b.echo}`);
  for (const [k, label] of [['summary', 'Voice summary'], ['diction', 'Word choice'], ['notes', 'Notes']]) if ((a[k] || '') !== (b[k] || '')) out.push(`${label}: “${b[k] || '(cleared)'}”`);
  for (const [k, label] of [['fillers', 'Fillers'], ['always', 'Always says'], ['never', 'Never says']]) {
    const low = (x) => x.map((y) => y.toLowerCase());
    const add = b[k].filter((x) => !low(a[k]).includes(x.toLowerCase())); const rem = a[k].filter((x) => !low(b[k]).includes(x.toLowerCase()));
    if (add.length || rem.length) out.push(`${label}: ${[...add.map((x) => `+ “${x}”`), ...rem.map((x) => `− “${x}”`)].join(', ')}`);
  }
  const sig = (p) => p.signatures.map((x) => `${x.phrase} (every ${x.cooldown})`);
  const sa = sig(a); const sb = sig(b);
  if (sa.join('|') !== sb.join('|')) out.push(`Signature phrases: ${sb.join(', ') || '(none)'}`);
  const d = (k) => (a.dialect[k] ?? '') !== (b.dialect[k] ?? '');
  if (d('name') || d('note') || d('strength') || JSON.stringify(a.dialect.rules) !== JSON.stringify(b.dialect.rules)) {
    out.push(`Dialect: ${b.dialect.name || '(none)'}${b.dialect.rules.length ? ` · ${b.dialect.rules.length} spelling rule${b.dialect.rules.length === 1 ? '' : 's'}` : ''} · strength ${b.dialect.strength}%`);
  }
  return out;
}

/**
 * voiceAdvisor({ C, getProfile, isDirty, onApplied(character) }) -> element.
 * getProfile() is the editor's current draft (unsaved edits included); onApplied re-renders the tab.
 */
export function voiceAdvisor({ C, getProfile, isDirty, onApplied }) {
  const turns = logs.get(C.id) || [];
  logs.set(C.id, turns);
  const log = h('div.adv-log');
  const input = h('textarea.field.adv-input', { rows: 2, placeholder: `What should change about how ${C.name} talks? Or ask why something sounds off.` });
  const askBtn = h('button.btn.primary', { type: 'submit' }, icon('sparkle', 14), 'Ask');
  const chips = h('div.adv-chips', EXAMPLES.map((t) => h('button.chip.ghost', { type: 'button', on: { click: () => { input.value = t; input.focus(); } } }, t)));
  const form = h('form.adv-ask', { on: { submit: (e) => { e.preventDefault(); ask(input.value); } } }, input, h('div.row', chips, h('span.grow'), askBtn));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input.value); } });
  const el = h('section.advisor',
    h('header.adv-head', h('span.adv-mark', icon('sparkle', 16)), h('div', h('h3', 'Voice advisor'),
      h('p.muted.small', 'Ask for a change or a diagnosis. It reads the card, this voice (with unsaved edits), the line bank and how they sounded in recent chats, then proposes a new voice. Nothing changes until you apply it.')),
      h('span.grow'), turns.length ? h('button.chip.ghost', { title: 'Start over', on: { click: () => { turns.length = 0; draw(); } } }, icon('refresh', 12), 'Clear') : null),
    log, form);

  async function ask(text) {
    text = String(text || '').trim();
    if (!text || askBtn.disabled) return;
    const based = getProfile();
    const turn = { request: text, dirty: isDirty(), pending: true };
    turns.push(turn);
    input.value = ''; askBtn.disabled = true; draw();
    try {
      const history = turns.slice(0, -1).flatMap((t) => [{ role: 'user', content: t.request }, ...(t.reply ? [{ role: 'assistant', content: `${t.reply}${t.applied ? ' (applied)' : t.discarded ? ' (discarded)' : ''}` }] : [])]);
      const r = await post(`/api/characters/${C.id}/voice/advise`, { profile: based, request: text, history });
      Object.assign(turn, r, { pending: false, diff: r.profile ? diffProfiles(r.based, r.profile) : [] });
    } catch (e) { Object.assign(turn, { pending: false, error: e.message }); }
    askBtn.disabled = false; draw();
  }

  async function apply(turn) {
    try {
      const r = await post(`/api/characters/${C.id}/voice/apply`, { profile: turn.profile, addLines: turn.addLines, removeLineIds: turn.removeLines.map((l) => l.id) });
      turn.applied = true; turn.undo = r.undo;
      toast('Voice updated.');
      onApplied(r.character);
    } catch (e) { toast(e.message, 'error'); }
  }
  async function undo(turn) {
    try {
      const u = turn.undo;
      const r = await post(`/api/characters/${C.id}/voice/apply`, { profile: u.profile, addLines: u.addLines, removeLineIds: u.removeLineIds, source: u.source || 'card' });
      turn.applied = false; turn.undone = true; turn.undo = null;
      toast('Back to the previous voice.');
      onApplied(r.character);
    } catch (e) { toast(e.message, 'error'); }
  }
  async function preview(turn, box, situation) {
    if (!situation.trim()) { toast('Describe a situation to try.'); return; }
    clear(box).append(h('span.thinking', h('i'), h('i'), h('i')));
    try {
      const [now, next] = await Promise.all([turn.based, turn.profile].map((profile) => post(`/api/characters/${C.id}/test`, { profile, situation })));
      clear(box).append(h('div.adv-compare',
        h('div', h('span.sel-label', 'Now'), h('div.msg-body', { html: renderRP(now.text) })),
        h('div', h('span.sel-label', 'Proposed'), h('div.msg-body', { html: renderRP(next.text) }))),
      h('p.muted.small', `${(now.model || '').split('/').pop()} · ${money((now.cost || 0) + (next.cost || 0))}`));
      box.closest('.adv-reply')?.querySelector('.adv-act')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); // keep Apply in sight
    } catch (e) { clear(box).append(h('p.err', e.message)); }
  }

  function turnEl(t) {
    const you = h('div.adv-you', t.request);
    if (t.pending) return h('div.adv-turn', you, h('div.adv-reply', h('span.thinking', h('i'), h('i'), h('i')), h('span.muted.small', ' thinking (10–30 seconds)…')));
    if (t.error) return h('div.adv-turn', you, h('div.adv-reply', h('p.err', t.error), h('button.chip', { on: { click: () => { turns.splice(turns.indexOf(t), 1); ask(t.request); } } }, icon('refresh', 12), 'Try again')));
    const reply = h('div.adv-reply', h('p', t.reply));
    const hasProposal = t.profile || t.addLines?.length || t.removeLines?.length;
    if (t.changes?.length) reply.append(h('ul.adv-changes', t.changes.map((c) => h('li', c))));
    if (hasProposal) {
      const exact = [...(t.diff || []), ...t.addLines.map((l) => `Line bank + ${l.text}`), ...t.removeLines.map((l) => `Line bank − ${l.text}`)];
      if (exact.length) reply.append(h('details.adv-exact', h('summary', `Exact changes (${exact.length})`), h('ul', exact.map((x) => h('li', x)))));
      const out = h('div.adv-preview');
      const sit = h('input.field', { value: t.testSituation || '', placeholder: 'A situation to try both voices on' });
      const tools = t.applied
        ? [h('span.badge', icon('check', 12), 'Applied'), h('button.chip', { on: { click: () => undo(t) } }, icon('refresh', 12), 'Undo')]
        : t.discarded || t.undone ? [h('span.muted.small', t.undone ? 'Undone.' : 'Discarded.'), t.undone ? null : h('button.chip.ghost', { on: { click: () => { t.discarded = false; draw(); } } }, 'Bring back')]
          : [h('button.btn.primary', { on: { click: () => apply(t) } }, icon('check', 14), 'Apply'), h('button.btn.ghost', { on: { click: () => { t.discarded = true; draw(); } } }, 'Discard')];
      reply.append(t.profile && !t.discarded ? h('div.adv-try', sit, h('button.chip', { on: { click: () => preview(t, out, sit.value) } }, icon('play', 12), 'Preview a line')) : null, out,
        h('div.row.adv-act', ...tools, h('span.grow'), t.dirty && !t.applied ? h('span.muted.small', 'Includes your unsaved edits.') : null, t.cost ? h('span.muted.small', money(t.cost)) : null));
    } else if (t.cost) reply.append(h('p.muted.small', `No change proposed · ${money(t.cost)}`));
    return h('div.adv-turn', you, reply);
  }

  function draw() {
    clear(log).append(...turns.map(turnEl));
    chips.hidden = turns.length > 0;
    log.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }
  draw();

  // handed over by /voice <name>: <request>
  try {
    const hand = JSON.parse(sessionStorage.getItem('nexus:advisor') || 'null');
    if (hand && hand.id === C.id && hand.text) { sessionStorage.removeItem('nexus:advisor'); setTimeout(() => ask(hand.text), 50); }
  } catch { /* ignore */ }
  return el;
}
