// Tone picker: a preset (concrete rules on the server), the user's own words, and how hard it is enforced.
// Used in the chat's Scene panel, the new chat / story dialog and the world dialog (default for new chats).
import { h, icon } from '../dom.js';
import { S } from '../state.js';

const STRENGTH = [
  ['gentle', 'Gentle', 'In the scene note only. The story can wander.'],
  ['firm', 'Firm', 'Repeated at the end of every prompt. Every third reply is checked on the cheap model, and a drift note steers the next one back.'],
  ['strict', 'Strict', 'Every reply is checked; a reply that is clearly off tone is regenerated once with a direction to fix it.'],
];

/** value: { preset, custom, strength } | null. onChange(value|null) on every edit. */
export function tonePicker(value, onChange, { compact = false } = {}) {
  const t = { preset: '', custom: '', strength: 'firm', ...(value || {}) };
  const out = () => (t.preset || t.custom.trim() ? { preset: t.preset, custom: t.custom.trim(), strength: t.strength } : null);
  const chips = h('div.tone-chips');
  const custom = h('input.field', { placeholder: 'Anything specific (optional), e.g. slapstick; the Amazons are proud but hapless', value: t.custom, maxlength: 400 });
  const strength = h('div.seg.tone-strength');
  const hint = h('p.hint.tone-hint');
  const draw = () => {
    chips.replaceChildren(
      h('button.tone-chip' + (!t.preset ? '.on' : ''), { type: 'button', on: { click: () => { t.preset = ''; draw(); onChange(out()); } } }, 'None'),
      ...(S.tones || []).map((x) => h('button.tone-chip' + (t.preset === x.id ? '.on' : ''), { type: 'button', title: x.rules, on: { click: () => { t.preset = x.id; draw(); onChange(out()); } } }, x.label)));
    strength.replaceChildren(...STRENGTH.map(([k, label]) => h('button' + (t.strength === k ? '.on' : ''), { type: 'button', on: { click: () => { t.strength = k; draw(); onChange(out()); } } }, label)));
    const p = (S.tones || []).find((x) => x.id === t.preset);
    hint.textContent = (p ? p.rules + ' ' : '') + (STRENGTH.find((s) => s[0] === t.strength)?.[2] || '');
    strength.parentElement && (strength.parentElement.hidden = !out());
  };
  custom.addEventListener('input', () => { t.custom = custom.value; strengthRow.hidden = !out(); onChange(out()); });
  const strengthRow = h('div.tone-row', h('span.muted.small', 'Enforce'), strength);
  const el = h('div.tone-picker' + (compact ? '.compact' : ''), chips, custom, strengthRow, hint);
  draw();
  strengthRow.hidden = !out();
  return el;
}
