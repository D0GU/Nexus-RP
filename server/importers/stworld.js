// SillyTavern World Info / character_book <-> internal lorebook ENTRY.
// ENTRY: { keys, secondary, logic, content, comment, constant, enabled, position, depth, order, probability,
//          sticky, cooldown, delay, no_recurse, no_chain, chain_only, grp, grp_weight, grp_first }
// Timing counts messages, as in SillyTavern. no_recurse = excludeRecursion (other entries can't trigger it),
// no_chain = preventRecursion (its text triggers nothing), chain_only = delayUntilRecursion, grp_first = groupOverride.

const LOGIC = ['and_any', 'not_all', 'not_any', 'and_all'];
const POS_FROM_ST = { 0: 'before_char', 1: 'after_char', 2: 'before_char', 3: 'before_char', 4: 'depth', 5: 'after_char', 6: 'after_char' };
const POS_TO_ST = { before_char: 0, after_char: 1, depth: 4 };

const strList = (v) => {
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
};
const int = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : d;
};
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function mapLogic(v) {
  if (typeof v === 'string' && LOGIC.includes(v.toLowerCase())) return v.toLowerCase();
  const n = int(v, 0);
  return LOGIC[n] || 'and_any';
}

function mapPosition(v) {
  if (typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v))) return POS_FROM_ST[Number(v)] || 'before_char';
  if (v === 'after_char' || v === 'depth' || v === 'before_char') return v;
  return 'before_char';
}

function probability(prob, useProb) {
  if (useProb === false) return 100;
  return clamp(int(prob, 100), 0, 100);
}

// Timing, recursion and inclusion-group fields; `src` holds them camelCase (world files) or snake_case (V2 card extensions).
function extras(src = {}) {
  const pick = (...keys) => keys.map((k) => src[k]).find((v) => v !== undefined && v !== null);
  return {
    sticky: clamp(int(pick('sticky'), 0), 0, 999),
    cooldown: clamp(int(pick('cooldown'), 0), 0, 999),
    delay: clamp(int(pick('delay'), 0), 0, 9999),
    no_recurse: !!pick('excludeRecursion', 'exclude_recursion', 'no_recurse'),
    no_chain: !!pick('preventRecursion', 'prevent_recursion', 'no_chain'),
    chain_only: !!pick('delayUntilRecursion', 'delay_until_recursion', 'chain_only'),
    grp: String(pick('group', 'grp') ?? '').trim().slice(0, 120),
    grp_weight: clamp(int(pick('groupWeight', 'group_weight', 'grp_weight'), 100), 1, 1000),
    grp_first: !!pick('groupOverride', 'group_override', 'grp_first'),
  };
}

/** Normalize one entry from either ST world format or V2 character_book format. */
export function normalizeEntry(e = {}) {
  const ext = e.extensions && typeof e.extensions === 'object' ? e.extensions : {};
  const isWorld = 'key' in e || 'keysecondary' in e || 'disable' in e || 'uid' in e;
  if (isWorld) {
    return {
      keys: strList(e.key),
      secondary: strList(e.keysecondary),
      logic: mapLogic(e.selectiveLogic),
      content: String(e.content ?? ''),
      comment: String(e.comment ?? ''),
      constant: !!e.constant,
      enabled: !e.disable,
      position: mapPosition(e.position ?? 0),
      depth: int(e.depth, 4),
      order: int(e.order, 100),
      probability: probability(e.probability, e.useProbability),
      ...extras(e),
    };
  }
  // V2 character_book: ST stores its numeric position in extensions.position, which is more precise.
  const pos = typeof ext.position === 'number' ? mapPosition(ext.position) : mapPosition(e.position);
  return {
    keys: strList(e.keys),
    secondary: strList(e.secondary_keys),
    logic: mapLogic(ext.selectiveLogic ?? e.selectiveLogic),
    content: String(e.content ?? ''),
    comment: String(e.comment ?? e.name ?? ''),
    constant: !!e.constant,
    enabled: e.enabled !== false,
    position: pos,
    depth: int(ext.depth ?? e.depth, 4),
    order: int(e.insertion_order ?? e.order, 100),
    probability: probability(ext.probability ?? e.probability, ext.useProbability ?? e.useProbability),
    ...extras({ ...e, ...ext }),
  };
}

export function parseWorld(json) {
  if (typeof json === 'string' || Buffer.isBuffer(json)) json = JSON.parse(String(json).replace(/^\uFEFF/, ''));
  if (!json || typeof json !== 'object') throw new Error('not a lorebook');
  // Some exports wrap the book: { data: { character_book } } or { character_book }.
  if (!json.entries && json.data?.character_book) json = json.data.character_book;
  else if (!json.entries && json.character_book) json = json.character_book;
  const raw = json.entries;
  if (!raw || typeof raw !== 'object') throw new Error('lorebook has no entries');
  let list;
  if (Array.isArray(raw)) list = raw;
  else {
    list = Object.entries(raw)
      .sort((a, b) => {
        const da = a[1]?.displayIndex ?? a[1]?.uid ?? Number(a[0]);
        const db = b[1]?.displayIndex ?? b[1]?.uid ?? Number(b[0]);
        return (Number(da) || 0) - (Number(db) || 0);
      })
      .map(([, v]) => v);
  }
  return {
    name: String(json.name ?? json.originalData?.name ?? ''),
    entries: list.filter((e) => e && typeof e === 'object').map(normalizeEntry),
  };
}

function fill(e) {
  return normalizeEntry({
    key: e.keys, keysecondary: e.secondary, selectiveLogic: LOGIC.indexOf(e.logic ?? 'and_any'),
    content: e.content, comment: e.comment, constant: e.constant, disable: e.enabled === false,
    position: POS_TO_ST[e.position] ?? 0, depth: e.depth, order: e.order, probability: e.probability,
    sticky: e.sticky, cooldown: e.cooldown, delay: e.delay, excludeRecursion: !!e.no_recurse, preventRecursion: !!e.no_chain,
    delayUntilRecursion: !!e.chain_only, group: e.grp, groupWeight: e.grp_weight, groupOverride: !!e.grp_first,
  });
}

/** Internal entries -> SillyTavern world file JSON. */
export function toWorld(name, entries = []) {
  const out = {};
  entries.map(fill).forEach((e, i) => {
    out[String(i)] = {
      uid: i,
      key: e.keys,
      keysecondary: e.secondary,
      comment: e.comment,
      content: e.content,
      constant: e.constant,
      vectorized: false,
      selective: true,
      selectiveLogic: Math.max(0, LOGIC.indexOf(e.logic)),
      addMemo: true,
      order: e.order,
      position: POS_TO_ST[e.position] ?? 0,
      disable: !e.enabled,
      excludeRecursion: e.no_recurse,
      preventRecursion: e.no_chain,
      delayUntilRecursion: e.chain_only,
      probability: e.probability,
      useProbability: true,
      depth: e.depth,
      group: e.grp,
      groupOverride: e.grp_first,
      groupWeight: e.grp_weight,
      scanDepth: null,
      caseSensitive: null,
      matchWholeWords: null,
      useGroupScoring: null,
      automationId: '',
      role: null,
      sticky: e.sticky,
      cooldown: e.cooldown,
      delay: e.delay,
      displayIndex: i,
    };
  });
  return { name: String(name ?? ''), entries: out };
}

/** Internal entries -> V2 character_book object. */
export function toCharacterBook(name, entries = []) {
  return {
    name: String(name ?? ''),
    extensions: {},
    entries: entries.map(fill).map((e, i) => ({
      id: i,
      keys: e.keys,
      secondary_keys: e.secondary,
      comment: e.comment,
      content: e.content,
      constant: e.constant,
      selective: true,
      insertion_order: e.order,
      enabled: e.enabled,
      position: e.position === 'after_char' ? 'after_char' : 'before_char',
      case_sensitive: false,
      name: e.comment,
      priority: 10,
      extensions: {
        position: POS_TO_ST[e.position] ?? 0,
        depth: e.depth,
        probability: e.probability,
        useProbability: true,
        selectiveLogic: Math.max(0, LOGIC.indexOf(e.logic)),
        display_index: i,
        sticky: e.sticky,
        cooldown: e.cooldown,
        delay: e.delay,
        exclude_recursion: e.no_recurse,
        prevent_recursion: e.no_chain,
        delay_until_recursion: e.chain_only,
        group: e.grp,
        group_override: e.grp_first,
        group_weight: e.grp_weight,
      },
    })),
  };
}
