// Pick the passages of a reference text that show how ONE named character talks.
// pickPassages(text, name, { aliases, maxChars }) -> { passages, quotes, total }
//   passages: merged runs of selected paragraphs, in original order
//   quotes:   number of dialogue paragraphs attributed to the character (whole text)
//   total:    number of paragraphs in the text

const SPEECH_VERBS = [
  'said', 'says', 'say', 'asked', 'asks', 'ask', 'replied', 'replies', 'answered', 'answers', 'added', 'adds',
  'whispered', 'whispers', 'muttered', 'mutters', 'murmured', 'murmurs', 'shouted', 'shouts', 'yelled', 'yells',
  'cried', 'cries', 'called', 'calls', 'snapped', 'snaps', 'growled', 'growls', 'hissed', 'hisses', 'laughed',
  'laughs', 'sighed', 'sighs', 'continued', 'continues', 'went on', 'began', 'begins', 'exclaimed', 'exclaims',
  'insisted', 'insists', 'demanded', 'demands', 'told', 'tells', 'declared', 'declares', 'admitted', 'admits',
  'explained', 'explains', 'remarked', 'remarks', 'retorted', 'retorts', 'responded', 'responds', 'spoke', 'speaks',
  'grumbled', 'grumbles', 'stammered', 'stammers', 'breathed', 'breathes', 'drawled', 'drawls', 'purred', 'purrs',
  'teased', 'teases', 'protested', 'protests', 'agreed', 'agrees', 'interrupted', 'interrupts', 'offered', 'offers',
  'observed', 'observes', 'noted', 'notes', 'repeated', 'repeats', 'wondered', 'wonders', 'mused', 'muses',
];
const VERB_RE = new RegExp(`\\b(${SPEECH_VERBS.join('|').replace(/ /g, '\\s+')})\\b`, 'i');
const QUOTE_RE = /["“”«»„]|(?:^|[\s(—–-])['‘][A-Za-z]/;
const QUOTED_SEG_RE = /"[^"]*"?|“[^”]*”?|«[^»]*»?|„[^“”]*[“”]?|(?:^|(?<=[\s(—–-]))['‘][^'’]*['’](?=[\s,.!?;:—–-]|$)/g;
const SCRIPT_RE = /^\s*\**\s*([^\n:]{1,40}?)\s*\**\s*:\s*\S/;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function splitParagraphs(text) {
  const blocks = String(text || '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/);
  const out = [];
  for (let b of blocks) {
    b = b.trim();
    if (!b) continue;
    const lines = b.split('\n').map((l) => l.trim()).filter(Boolean);
    // Split blocks of script lines ("Name: ...") or very long hard-wrapped blocks into lines.
    const scriptish = lines.length > 1 && lines.filter((l) => SCRIPT_RE.test(l)).length >= lines.length / 2;
    const quoteLines = lines.length > 1 && lines.filter((l) => QUOTE_RE.test(l)).length >= lines.length / 2;
    if (scriptish || (quoteLines && b.length > 600)) out.push(...lines);
    else out.push(lines.join(' '));
  }
  return out;
}

function narration(p) { return p.replace(QUOTED_SEG_RE, ' '); }

function nameForms(name, aliases) {
  const forms = new Set();
  for (const n of [name, ...aliases]) {
    const t = String(n || '').trim();
    if (!t) continue;
    forms.add(t);
    const first = t.split(/\s+/)[0].replace(/[^\p{L}\p{N}'-]/gu, '');
    if (first.length >= 3 && first !== t && !/^(mr|mrs|ms|miss|dr|sir|lady|lord|the|captain|professor)$/i.test(first)) forms.add(first);
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

export function pickPassages(text, name, { aliases = [], maxChars = 24000 } = {}) {
  const paras = splitParagraphs(text);
  const total = paras.length;
  const forms = nameForms(name, aliases);
  if (!total) return { passages: [], quotes: 0, total: 0 };
  const nameRe = forms.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${forms.map(esc).join('|')})(?![\\p{L}\\p{N}])`, 'u') : null;
  const lowerForms = forms.map((f) => f.toLowerCase());
  const verbNear = forms.length
    ? new RegExp(`(?<![\\p{L}])(${forms.map(esc).join('|')})(?![\\p{L}])[^.!?"“”]{0,30}?${VERB_RE.source}|${VERB_RE.source}[^.!?"“”]{0,15}?(?<![\\p{L}])(${forms.map(esc).join('|')})(?![\\p{L}])`, 'iu')
    : null;

  const scores = new Array(total).fill(0);
  for (let i = 0; i < total; i++) {
    const p = paras[i];
    const script = p.match(SCRIPT_RE);
    if (script) {
      const speaker = script[1].replace(/[*_]/g, '').trim().toLowerCase();
      if (lowerForms.includes(speaker)) { scores[i] = 4; continue; }
      if (!QUOTE_RE.test(p)) continue; // someone else's script line
    }
    if (!QUOTE_RE.test(p) || !nameRe) continue;
    const narr = narration(p);
    if (nameRe.test(narr)) {
      scores[i] = verbNear && verbNear.test(narr) ? 3 : 2;
      continue;
    }
    // Quote paragraph right after a paragraph that names the character with a speech verb
    // (e.g. "Then Mara spoke, slowly:" followed by the bare quote).
    if (i > 0 && narr.replace(/[\s,.;:!?—–-]/g, '').length < 40) {
      const prev = narration(paras[i - 1]);
      if (nameRe.test(prev) && (VERB_RE.test(prev) || /:\s*$/.test(paras[i - 1]))) scores[i] = 1;
    }
  }

  const attributed = scores.map((s, i) => [s, i]).filter(([s]) => s > 0);
  const chosen = new Set();
  let used = 0;
  const fits = (i) => used + paras[i].length + 2 <= maxChars;
  const take = (i) => { chosen.add(i); used += paras[i].length + 2; };

  if (attributed.length) {
    attributed.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (const [, i] of attributed) {
      if (chosen.has(i)) continue;
      if (!fits(i)) { if (used >= maxChars * 0.98) break; continue; }
      take(i);
      const c = i - 1;
      if (c >= 0 && !chosen.has(c) && paras[c].length <= 1500 && fits(c)) take(c);
    }
    return { passages: merge(paras, chosen), quotes: attributed.length, total };
  }

  // Nothing attributed: fall back to quoted lines, else the start of the text.
  const quoted = paras.map((p, i) => i).filter((i) => QUOTE_RE.test(paras[i]) || SCRIPT_RE.test(paras[i]));
  const pool = quoted.length ? quoted : paras.map((p, i) => i);
  for (const i of pool) {
    if (fits(i)) take(i);
    else if (!chosen.size) { // a single huge paragraph: cut it
      return { passages: [paras[i].slice(0, maxChars)], quotes: 0, total };
    } else break;
  }
  return { passages: merge(paras, chosen), quotes: 0, total };
}

function merge(paras, chosen) {
  const idx = [...chosen].sort((a, b) => a - b);
  const out = [];
  let run = [];
  let last = -2;
  for (const i of idx) {
    if (i !== last + 1 && run.length) { out.push(run.join('\n\n')); run = []; }
    run.push(paras[i]);
    last = i;
  }
  if (run.length) out.push(run.join('\n\n'));
  return out;
}
