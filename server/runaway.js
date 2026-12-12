// Cut a reply where the model ran past its own turn: leaked special tokens
// (DeepSeek's <｜begin▁of▁sentence｜>, ChatML <|im_start|>, Llama <|eot_id|>), prompt tags it copied
// (<user name="…">, <voice>, notes blocks) or the start of the user's next line.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const SPECIAL = /<[｜|][^<>\n]{0,40}[｜|]>|<\/?(?:s|bos|eos)>(?=\s|$)|\[\/?INST\]/;
const TAGS = /<\/?(?:user|voice|reply_notes|passage_notes|scene_notes|system|assistant|char|persona|world|lore|codex)\b[^>\n]{0,80}>/i;

/** Text up to the first runaway marker (trailing space trimmed). */
export function cutRunaway(text, userName) {
  let t = String(text || '');
  let cut = t.length;
  for (const rx of [SPECIAL, TAGS]) { const i = t.search(rx); if (i >= 0 && i < cut) cut = i; }
  if (userName) {
    const m = t.search(new RegExp(`\\n\\s*(?:\\*\\*)?${esc(userName)}(?:\\*\\*)?\\s*:`, 'i'));
    if (m > 0 && m < cut) cut = m;
  }
  return cut < t.length ? t.slice(0, cut).trimEnd() : t;
}

/** Stop sequences worth spending the provider's (usually 4) slots on, most useful first. */
export function runawayStops(userName, others = []) {
  return [`\n${userName}:`, '<｜begin▁of▁sentence｜>', '<user name=', ...others.map((n) => `\n${n}:`), '<|im_start|>'].slice(0, 4);
}
