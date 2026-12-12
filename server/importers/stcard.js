// SillyTavern character cards (V1 / V2 / V3) from PNG or JSON, and V2 export.
import { readPngText } from './png.js';
import { parseWorld, toCharacterBook } from './stworld.js';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const str = (v) => (v == null ? '' : typeof v === 'string' ? v : String(v));
const strArr = (v) => {
  if (Array.isArray(v)) return v.map(str).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
};

function decodePayload(text) {
  const t = text.trim();
  if (t.startsWith('{')) return JSON.parse(t); // some tools store raw JSON
  return JSON.parse(Buffer.from(t, 'base64').toString('utf8'));
}

/** Normalize any card JSON (V1/V2/V3) into the internal card + optional lorebook. */
export function normalizeCard(json) {
  if (!json || typeof json !== 'object') throw new Error('card is not a JSON object');
  const spec = json.spec;
  const isWrapped = (spec === 'chara_card_v2' || spec === 'chara_card_v3' || (json.data && typeof json.data === 'object' && 'name' in json.data));
  const d = isWrapped ? json.data || {} : json;
  const card = {
    name: str(d.name ?? json.name).trim(),
    description: str(d.description),
    personality: str(d.personality),
    scenario: str(d.scenario),
    first_mes: str(d.first_mes),
    alternate_greetings: Array.isArray(d.alternate_greetings) ? d.alternate_greetings.map(str).filter((s) => s.trim()) : [],
    mes_example: str(d.mes_example),
    system_prompt: str(d.system_prompt),
    post_history_instructions: str(d.post_history_instructions),
    creator_notes: str(d.creator_notes ?? json.creatorcomment),
    tags: strArr(d.tags ?? json.tags),
    creator: str(d.creator),
    character_version: str(d.character_version),
    extensions: d.extensions && typeof d.extensions === 'object' && !Array.isArray(d.extensions) ? d.extensions : {},
  };
  if (!card.name) throw new Error('card has no name');
  let lorebook = null;
  const book = d.character_book;
  if (book && typeof book === 'object' && book.entries) {
    const w = parseWorld(book);
    if (w.entries.length) lorebook = { name: w.name || `${card.name} lorebook`, entries: w.entries };
  }
  return { card, lorebook };
}

/** Parse a card file (PNG with ccv3/chara text chunk, or JSON). */
export function parseCardFile(buf, filename = '') {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  const isPng = buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG);
  if (isPng) {
    const text = readPngText(buf);
    const keys = Object.keys(text);
    const find = (k) => keys.find((x) => x.toLowerCase() === k);
    let json = null;
    let lastErr = null;
    for (const k of ['ccv3', 'chara']) {
      const key = find(k);
      if (!key) continue;
      try { json = decodePayload(text[key]); break; } catch (e) { lastErr = e; }
    }
    if (!json) throw new Error(lastErr ? `card data in PNG is unreadable: ${lastErr.message}` : 'PNG has no character card data');
    return { ...normalizeCard(json), avatar: buf };
  }
  const lower = String(filename).toLowerCase();
  const s = buf.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (lower.endsWith('.json') || s.startsWith('{')) {
    let json;
    try { json = JSON.parse(s); } catch (e) { throw new Error('invalid card JSON: ' + e.message); }
    return { ...normalizeCard(json), avatar: null };
  }
  throw new Error('unsupported card file (expected PNG or JSON)');
}

/** Internal character (+ lorebook entries) -> V2 card JSON for export. */
export function toCardV2(char, lorebookEntries = []) {
  const c = char || {};
  const data = {
    name: str(c.name),
    description: str(c.description),
    personality: str(c.personality),
    scenario: str(c.scenario),
    first_mes: str(c.first_mes),
    mes_example: str(c.mes_example),
    creator_notes: str(c.creator_notes),
    system_prompt: str(c.system_prompt),
    post_history_instructions: str(c.post_history_instructions),
    alternate_greetings: Array.isArray(c.alternate_greetings) ? c.alternate_greetings.map(str) : [],
    tags: strArr(c.tags),
    creator: str(c.creator),
    character_version: str(c.character_version),
    extensions: c.extensions && typeof c.extensions === 'object' ? c.extensions : {},
  };
  if (Array.isArray(lorebookEntries) && lorebookEntries.length) {
    data.character_book = toCharacterBook(`${data.name} lorebook`, lorebookEntries);
  }
  return { spec: 'chara_card_v2', spec_version: '2.0', data };
}
