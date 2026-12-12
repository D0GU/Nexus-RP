// The voice editor: profile fields, sliders, lists, signature cooldowns, dialect rules, and a live preview
// of exactly what the model reads. Shared by characters and personas.
import { get } from '../api.js';
import { h, clear, icon, toast } from '../dom.js';
import { normalizeProfile } from '../../../server/voice/profile.js';
import { compileVoiceBrief, targets, bandOf } from '../../../server/voice/bands.js';
import { applyDialect } from '../../../server/voice/dialect.js';

export const SLIDERS = [
  { key: 'formality', label: 'Formality', lo: 'casual', hi: 'formal' },
  { key: 'wordiness', label: 'Wordiness', lo: 'terse', hi: 'rambling' },
  { key: 'warmth', label: 'Warmth', lo: 'cold', hi: 'affectionate' },
  { key: 'bluntness', label: 'Bluntness', lo: 'hedging', hi: 'blunt' },
  { key: 'humour', label: 'Humour', lo: 'earnest', hi: 'jokey' },
  { key: 'openness', label: 'Emotional openness', lo: 'guarded', hi: 'open' },
  { key: 'vocabulary', label: 'Vocabulary', lo: 'plain', hi: 'ornate' },
  { key: 'profanity', label: 'Profanity', lo: 'never', hi: 'constant' },
];
const CONTRACTIONS = ['Never', 'Rarely', 'Sometimes', 'Usually', 'Always'];
const BAND = ['very low', 'low', 'middle', 'high', 'very high'];

let dialectPresets = null;

/**
 * voiceEditor({ profile, name, onChange(profile), extra }) -> { el, get() }
 * onChange fires on every edit with the normalised draft.
 */
export function voiceEditor({ profile, name, onChange }) {
  let p = normalizeProfile(profile);
  const el = h('div.voice-ed');
  const preview = h('pre.brief');
  const targetsEl = h('div.targets');
  const changed = () => { p = normalizeProfile(p); drawPreview(); onChange?.(p); };

  const drawPreview = () => {
    preview.textContent = compileVoiceBrief(p, { name });
    const t = targets(p);
    clear(targetsEl).append(
      tgt('Words per sentence', t.sentenceWords), tgt('Spoken words per reply', t.speechWords), tgt('Contractions', t.contractionRate, true),
      tgt('Long words', t.longWordShare, true), tgt('Swears per 100 words', t.profanityPer100), tgt('Hedges per 100 words', t.hedgesPer100));
  };
  const tgt = (label, [a, b], pct = false) => h('span.tgt', h('span.muted', label), ' ', pct ? `${Math.round(a * 100)}–${Math.round(b * 100)}%` : `${a}–${b}`);

  // --- summary / diction
  const summary = area('How they talk, in a sentence or two', p.summary, 3, (v) => { p.summary = v; changed(); });
  const diction = area('Word choice (slang, register, what words they reach for)', p.diction, 2, (v) => { p.diction = v; changed(); });

  // --- sliders
  const sliders = h('div.sliders');
  for (const s of SLIDERS) {
    const val = h('span.val', `${p.sliders[s.key]} · ${BAND[bandOf(p.sliders[s.key])]}`);
    const input = h('input', { type: 'range', min: 0, max: 100, step: 1, value: p.sliders[s.key] });
    input.addEventListener('input', () => { p.sliders[s.key] = Number(input.value); val.textContent = `${input.value} · ${BAND[bandOf(Number(input.value))]}`; changed(); });
    sliders.append(h('label.vslider', h('span.ctl-label', h('span', s.label), val), input, h('span.vs-ends', h('span', s.lo), h('span', s.hi))));
  }

  // --- echoing
  const ECHO = [['never', 'Never'], ['rare', 'Very rarely'], ['allow', 'Don’t filter']];
  if (!p.echo) p.echo = 'rare';
  const echoSeg = h('div.seg', ECHO.map(([v, label]) => h('button' + (p.echo === v ? '.on' : ''), { type: 'button', title: v === 'rare' ? 'At most once in about 30 replies' : '', on: { click: (e) => {
    p.echo = v; [...e.currentTarget.parentNode.children].forEach((b, j) => b.classList.toggle('on', ECHO[j][0] === v)); changed(); } } }, label)));

  // --- contractions
  const contr = h('div.seg', CONTRACTIONS.map((label, i) => h('button' + (p.contractions === i ? '.on' : ''), { type: 'button', on: { click: (e) => {
    p.contractions = i; [...e.currentTarget.parentNode.children].forEach((b, j) => b.classList.toggle('on', j === i)); changed(); } } }, label)));

  // --- lists
  const fillers = chipList(p.fillers, 'Add a filler (well, look, I mean)', (v) => { p.fillers = v; changed(); });
  const always = chipList(p.always, 'Add a word they reach for', (v) => { p.always = v; changed(); });
  const never = chipList(p.never, 'Add a word or phrase they never say', (v) => { p.never = v; changed(); });

  // --- signatures with cooldown
  const sigBox = h('div.sigs');
  const drawSigs = () => {
    clear(sigBox);
    p.signatures.forEach((s, i) => {
      const phrase = h('input.field', { value: s.phrase });
      const cd = h('input.field.num.sm', { type: 'number', min: 1, max: 100, value: s.cooldown });
      phrase.addEventListener('change', () => { p.signatures[i].phrase = phrase.value; changed(); });
      cd.addEventListener('change', () => { p.signatures[i].cooldown = Number(cd.value) || 5; changed(); });
      sigBox.append(h('div.sig-row', phrase, h('span.muted.small', 'at most once every'), cd, h('span.muted.small', 'replies'),
        h('button.icon-btn.sm', { type: 'button', title: 'Remove', on: { click: () => { p.signatures.splice(i, 1); drawSigs(); changed(); } } }, icon('x', 13))));
    });
    sigBox.append(h('button.chip', { type: 'button', on: { click: () => { p.signatures.push({ phrase: '', cooldown: 5 }); drawSigs(); sigBox.querySelector('.sig-row:last-of-type input')?.focus(); } } }, icon('plus', 12), 'Add signature phrase'));
  };
  drawSigs();

  // --- dialect
  const dName = h('input.field', { placeholder: 'e.g. Glaswegian, Southern US', value: p.dialect.name });
  const dNote = h('input.field', { placeholder: 'Word-choice note for the model (spelling is applied by the rules below)', value: p.dialect.note });
  dName.addEventListener('input', () => { p.dialect.name = dName.value; changed(); drawSample(); });
  dNote.addEventListener('input', () => { p.dialect.note = dNote.value; changed(); });
  const dStrVal = h('span.val', `${p.dialect.strength}%`);
  const dStr = h('input', { type: 'range', min: 0, max: 100, step: 5, value: p.dialect.strength });
  dStr.addEventListener('input', () => { p.dialect.strength = Number(dStr.value); dStrVal.textContent = `${dStr.value}%`; changed(); drawSample(); });
  const rules = h('div.rules');
  const drawRules = () => {
    clear(rules);
    p.dialect.rules.forEach((r, i) => {
      const from = h('input.field.mono', { value: r.from, placeholder: 'regex, e.g. \\b(\\w+)ing\\b' });
      const to = h('input.field.mono', { value: r.to, placeholder: "replacement, e.g. $1in'" });
      from.addEventListener('change', () => { p.dialect.rules[i].from = from.value; changed(); drawSample(); });
      to.addEventListener('change', () => { p.dialect.rules[i].to = to.value; changed(); drawSample(); });
      rules.append(h('div.rule-row', from, h('span.muted', '→'), to, h('button.icon-btn.sm', { type: 'button', title: 'Remove rule', on: { click: () => { p.dialect.rules.splice(i, 1); drawRules(); changed(); drawSample(); } } }, icon('x', 13))));
    });
  };
  drawRules();
  const presetSel = h('select.field.inline-sel', h('option', { value: '' }, 'Add a preset…'));
  (dialectPresets ? Promise.resolve(dialectPresets) : get('/api/dialects').then((d) => (dialectPresets = d))).then((presets) => {
    for (const [k, v] of Object.entries(presets)) presetSel.append(h('option', { value: k }, v.name || k));
  }).catch(() => {});
  presetSel.addEventListener('change', () => {
    const pr = dialectPresets?.[presetSel.value];
    if (!pr) return;
    p.dialect.rules = [...p.dialect.rules, ...pr.rules.filter((r) => !p.dialect.rules.some((x) => x.from === r.from))];
    if (!p.dialect.name) { p.dialect.name = pr.name; dName.value = pr.name; }
    if (!p.dialect.note && pr.note) { p.dialect.note = pr.note; dNote.value = pr.note; }
    presetSel.value = ''; drawRules(); changed(); drawSample();
  });
  const sampleIn = h('input.field', { value: '*He leans on the bar.* "I am going to tell you something, and you are not going to like it. Nothing is working tonight."' });
  const sampleOut = h('div.dialect-out');
  const drawSample = () => {
    const r = applyDialect(sampleIn.value, p.dialect, { seed: 'preview' });
    sampleOut.textContent = r.text;
    sampleOut.title = `${r.applied} of ${r.opportunities} spots changed`;
  };
  sampleIn.addEventListener('input', drawSample);
  drawSample();

  const notes = area('Anything else (when they go quiet, what makes them swear, how they talk to strangers vs friends)', p.notes, 3, (v) => { p.notes = v; changed(); });

  el.append(
    h('div.ve-grid',
      h('div.ve-main',
        section('Voice', summary, diction),
        section('Sliders', h('p.hint', 'Each slider becomes a concrete rate the model can follow (“most lines under 6 words”), and the same numbers are the voice meter’s targets.'), sliders),
        section('Contractions', contr),
        section('Echoing', h('p.hint', 'Repeating or rephrasing what you just said (“A dead courier?”) instead of answering. Caught after the model writes; only that line is rewritten.'), echoSeg),
        section('Fillers', h('p.hint', 'Discourse markers they actually use. Sent as “now and then”, never as a quota.'), fillers),
        section('Signature phrases', h('p.hint', 'Catchphrases on a cooldown: left out of the prompt until enough replies have passed, so they never turn into a tic.'), sigBox),
        section('Always says', h('p.hint', 'Words they reach for when it fits.'), always),
        section('Never says', h('p.hint', 'Listed in the prompt, token-banned on models that support it (single-token words), and if one still slips through only that line is rewritten. Anatomy words are never token-banned.'), never),
        section('Dialect', h('div.two', dName, dNote), h('label.ctl', h('span.ctl-label', 'Strength (share of matches respelled)', dStrVal), dStr), rules,
          h('div.row', presetSel, h('button.chip', { type: 'button', on: { click: () => { p.dialect.rules.push({ from: '', to: '' }); drawRules(); } } }, icon('plus', 12), 'Add rule')),
          h('label.lbl', 'Try it', sampleIn), sampleOut, h('p.hint', 'Rules only touch speech inside quotes, applied after the model writes, so the accent is consistent instead of “only on the words in the examples”.')),
        section('Notes', notes)),
      h('aside.ve-side', h('div.ve-sticky',
        h('h3.side-h', icon('eye', 14), 'What the model reads'), preview,
        h('h3.side-h', icon('wave', 14), 'Meter targets'), targetsEl,
        h('p.hint', 'Plus the example lines picked for the scene, any signature phrase off cooldown, and the never-says list.')))));
  drawPreview();
  return { el, get: () => normalizeProfile(p) };
}

function section(title, ...kids) { return h('section.set-sec', h('h3', title), ...kids); }

function area(placeholder, value, rows, onInput) {
  const t = h('textarea.field', { rows, placeholder });
  t.value = value || '';
  t.addEventListener('input', () => onInput(t.value));
  return t;
}

export function chipList(items, placeholder, onChange) {
  const list = [...items];
  const box = h('div.chiplist');
  const chips = h('div.chips');
  const input = h('input.field', { placeholder });
  const draw = () => {
    clear(chips);
    list.forEach((w, i) => chips.append(h('span.chip.word', w, h('button', { type: 'button', title: 'Remove', on: { click: () => { list.splice(i, 1); draw(); onChange([...list]); } } }, '×'))));
  };
  const add = () => {
    for (const v of input.value.split(',').map((x) => x.trim()).filter(Boolean)) if (!list.some((x) => x.toLowerCase() === v.toLowerCase())) list.push(v);
    input.value = ''; draw(); onChange([...list]);
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  input.addEventListener('blur', () => { if (input.value.trim()) add(); });
  draw();
  box.append(chips, input);
  return box;
}

export { toast };
