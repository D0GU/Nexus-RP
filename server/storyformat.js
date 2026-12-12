// Story passages: narration paragraphs plus character beats that start with "Name:".
// Pure functions, shared by the server (dialect, banned lines, meter) and the browser (rendering).

const NAME_RX = /^\s*(?:\*\*)?([A-Z\u00C0-\u024F][\p{L}\p{M}'’.\-]*(?:[ \u00A0][A-Z\u00C0-\u024F][\p{L}\p{M}'’.\-]*){0,3})(?:\*\*)?\s*:(?:\*\*)?\s+(?=\S)/u;
const NOT_NAMES = new Set(['note', 'later', 'then', 'meanwhile', 'chapter', 'scene', 'part', 'narrator', 'ooc', 'p.s', 'ps']);

/**
 * Split a passage into segments: [{ speaker: 'Name' | null, text }].
 * known: names that count as speakers (characters, persona, codex people). Unknown capitalised labels
 * still count when `loose` is true (minor people the narrator invents).
 */
export function splitStory(text, known = [], { loose = true } = {}) {
  const lookup = new Map();
  for (const n of known) {
    if (!n) continue;
    lookup.set(n.toLowerCase(), n);
    const first = n.split(/\s+/)[0];
    if (first.length > 2 && !lookup.has(first.toLowerCase())) lookup.set(first.toLowerCase(), n);
  }
  const paras = String(text || '').replace(/\r/g, '').split(/\n\s*\n/);
  const out = [];
  for (const raw of paras) {
    const p = raw.trim();
    if (!p) continue;
    const m = p.match(NAME_RX);
    let speaker = null; let body = p;
    if (m) {
      const label = m[1].trim();
      const hit = lookup.get(label.toLowerCase());
      if (hit) speaker = hit;
      else if (loose && !NOT_NAMES.has(label.toLowerCase()) && label.length <= 40) speaker = label;
      if (speaker) body = p.slice(m[0].length);
    }
    // a beat continues over following paragraphs only when they open with a quote of the same speaker
    out.push({ speaker, text: body });
  }
  return out;
}

export function joinStory(segments) {
  return segments.map((s) => (s.speaker ? `${s.speaker}: ${s.text}` : s.text)).join('\n\n');
}

/** Everything one speaker said or did across passages (for the meter). */
export function beatsOf(texts, name, known = []) {
  const out = [];
  for (const t of texts) for (const s of splitStory(t, known)) if (s.speaker === name) out.push(s.text);
  return out;
}
