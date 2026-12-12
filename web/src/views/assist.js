// "Help me write" button: ask the helper model to fill a form's fields from a short request.
// fields: { key: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | { get(), set(v) } }
import { post } from '../api.js';
import { h, icon, toast, modal } from '../dom.js';
import { setSpend } from '../main.js';

const PLACEHOLDER = {
  world: 'e.g. a drowned coastline of salt mines and gallows towns, grim but with dark humour',
  character: 'e.g. a retired smuggler who now runs a lighthouse and lies about her past; dry, tired, secretly kind',
  persona: 'e.g. a young courier new to the city, quick-tongued, scar over one eye',
  lore_entry: 'e.g. the Crow Court: who they are, how they punish smugglers, their seal',
  codex_entry: 'e.g. the old ferryman who keeps coming up',
  story_opening: 'e.g. start at the night market, someone has just been robbed',
  scene: 'e.g. storm outside, everyone is suspicious of the stranger',
};
const TITLE = { world: 'Help me write this world', character: 'Help me write this character', persona: 'Help me write this persona', lore_entry: 'Help me write this entry',
  codex_entry: 'Help me write this codex entry', story_opening: 'Help me write the opening', scene: 'Help me set the scene' };

const isField = (f) => f instanceof HTMLElement;
const read = (f) => (isField(f) ? f.value : f.get());
const write = (f, v) => {
  if (isField(f)) {
    if (f.tagName === 'SELECT' && ![...f.options].some((o) => o.value === v)) return false;
    f.value = Array.isArray(v) ? v.join(', ') : v;
    f.dispatchEvent(new Event('input', { bubbles: true }));
    f.dispatchEvent(new Event('change', { bubbles: true }));
  } else f.set(v);
  return true;
};
const empty = (v) => (Array.isArray(v) ? !v.length : !String(v ?? '').trim());

export function assistButton({ kind, fields: fieldsArg, context = () => ({}), label = 'Help me write', small = false, after = null }) {
  // fields may be a function, for forms whose inputs are created after the button
  const F = () => (typeof fieldsArg === 'function' ? fieldsArg() : fieldsArg);
  const undo = h('button.link.assist-undo', { type: 'button', hidden: true }, 'Undo');
  let before = null;
  undo.addEventListener('click', () => {
    if (!before) return;
    const fields = F();
    for (const [k, v] of Object.entries(before)) write(fields[k], v);
    before = null; undo.hidden = true; after?.();
    toast('Back to what you had.');
  });
  const btn = h('button' + (small ? '.chip.ghost.assist-btn' : '.chip.assist-btn'), { type: 'button', title: 'Describe what you want; the model fills the fields', on: { click: () => open() } }, icon('sparkle', 13), label);

  function open() {
    const fields = F();
    const current = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, read(f)]));
    const hasText = Object.values(current).some((v) => !empty(v));
    const prompt = h('textarea.field', { rows: 3, placeholder: PLACEHOLDER[kind] || 'What should it be?' });
    const keep = h('input', { type: 'checkbox', checked: true });
    const status = h('p.muted.small');
    const go = h('button.btn.primary', { type: 'submit' }, icon('sparkle', 14), 'Write it');
    const form = h('form.ask', { on: { submit: async (e) => {
      e.preventDefault();
      go.disabled = true; status.textContent = 'Writing…';
      try {
        const r = await post('/api/assist', { kind, prompt: prompt.value, current, keep: hasText && keep.checked, context: context() });
        before = {}; let n = 0;
        for (const [k, v] of Object.entries(r.fields || {})) {
          if (!fields[k] || empty(v)) continue;
          if (hasText && keep.checked && !empty(current[k])) continue;
          const prev = read(fields[k]);
          if (write(fields[k], v)) { before[k] = prev; n++; }
        }
        if (r.spend !== undefined) setSpend(r.spend);
        m.close();
        after?.();
        if (n) { undo.hidden = false; toast(`Filled ${n} field${n > 1 ? 's' : ''}. Edit anything you like${typeof r.cost === 'number' ? ` (cost ${(r.cost * 100).toFixed(3)}¢)` : ''}.`); }
        else toast('Nothing new to fill: every field already had text. Untick “keep” to rewrite.');
      } catch (x) { status.textContent = x.message; go.disabled = false; }
    } } },
    h('h3', TITLE[kind] || 'Help me write'),
    h('p.muted.small', hasText ? 'Describe what you want. What you have already written is used as a starting point.' : 'Describe what you want, in a line or two. Leave it empty for a surprise.'),
    prompt,
    hasText ? h('label.check', keep, h('span', 'Keep what I wrote; only fill the empty fields')) : null,
    status,
    h('div.row.end', h('button.btn.ghost', { type: 'button', on: { click: () => m.close() } }, 'Cancel'), go));
    const m = modal(form);
    setTimeout(() => prompt.focus(), 30);
    prompt.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit(); });
  }
  return h('span.assist', btn, undo);
}
