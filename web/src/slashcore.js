// Slash-command parsing for the chat composer. No DOM here, so the server's test runner can check it.

/** "/as Kiki hi" -> { name: 'as', args: 'Kiki hi' }; null for ordinary text and for "//escaped" text. */
export function parseSlash(text) {
  const t = String(text || '').trimStart();
  if (!t.startsWith('/') || t.startsWith('//')) return null;
  const m = t.slice(1).match(/^(\S*)\s*([\s\S]*)$/);
  return { name: (m?.[1] || '').toLowerCase(), args: (m?.[2] || '').trim() };
}

export function findCommand(list, name) {
  const n = String(name || '').toLowerCase();
  return list.find((c) => c.name === n || (c.aliases || []).includes(n)) || null;
}

/** Commands for the popup: name/alias prefix matches first, then ones whose name or help mentions the text. */
export function matchCommands(list, partial, ctx = {}) {
  const p = String(partial || '').toLowerCase();
  const ok = list.filter((c) => !c.when || c.when(ctx));
  const starts = ok.filter((c) => c.name.startsWith(p) || (c.aliases || []).some((a) => a.startsWith(p)));
  // matching inside names and help text starts at 3 letters ("/r" should list /regen /roll /remember, not everything)
  const more = p.length >= 3 ? ok.filter((c) => !starts.includes(c) && (c.name.includes(p) || c.help.toLowerCase().includes(p))) : [];
  return [...starts, ...more];
}

/** A person by name: exact full name, exact first name, then prefix, then anywhere in the name. */
export function findPerson(query, people = []) {
  const q = String(query || '').trim().toLowerCase().replace(/^["“]|["”]$/g, '');
  if (!q) return null;
  const first = (p) => p.name.toLowerCase().split(/\s+/)[0];
  return people.find((p) => p.name.toLowerCase() === q) || people.find((p) => first(p) === q)
    || people.find((p) => p.name.toLowerCase().startsWith(q)) || people.find((p) => p.name.toLowerCase().includes(q)) || null;
}

/**
 * Split a leading name off the arguments: "Kiki Delgado: hello" / "Kiki hello" / "\"Kiki Delgado\" hello".
 * The longest matching name wins (full name over first name). { who: null } when nobody matches.
 */
export function splitName(args, people = []) {
  const a = String(args || '').trim();
  const quoted = a.match(/^["“]([^"”]+)["”]\s*[:,]?\s*([\s\S]*)$/);
  if (quoted) { const who = findPerson(quoted[1], people); return who ? { who, rest: quoted[2].trim() } : { who: null, rest: a }; }
  const low = a.toLowerCase();
  let best = null;
  for (const p of people) {
    const full = p.name.toLowerCase();
    for (const cand of new Set([full, full.split(/\s+/)[0]])) {
      if (low === cand || [' ', ':', ','].some((sep) => low.startsWith(cand + sep))) {
        if (!best || cand.length > best.len) best = { who: p, len: cand.length };
      }
    }
  }
  if (!best) return { who: null, rest: a };
  return { who: best.who, rest: a.slice(best.len).replace(/^[\s:,]+/, '') };
}
