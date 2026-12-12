// ─────────────────────────────────────────────────────────────────────────────
// Slop Meter rules. Pure functions, no DOM and no SillyTavern imports, so the
// same file runs in the browser and under `node --test`.
//
// analyze(text, { italics, rules, custom, monologueChars }) → hits[]
//   text     plain text of ONE reply (DOM text or raw mes with markup stripped)
//   italics  [[start, end], ...] spans that rendered as italics (thoughts)
// Each hit: { rule, start, end, text, ban } — `ban` is the phrase to hand to
// Megumin's ban list, or null when banning the literal text would be useless
// (caps, command stacks, monologue length).
// ─────────────────────────────────────────────────────────────────────────────

export const RULES = [
    { id: "phrase",    label: "Stock AI phrase",               weight: 1, hint: "Phrases every model overuses. Ban the ones you keep seeing." },
    { id: "quip",      label: "Writerly quip / meta comment",  weight: 2, hint: "Characters performing a bit, grading the exchange, or name-dropping props (memoirs, accounting) the story never set up." },
    { id: "fakerule",  label: "Invented rule / fake authority", weight: 2, hint: "\"Pancake rule number one\", \"it's the law\" — preferences dressed up as legislation." },
    { id: "clerk",     label: "Filing-cabinet talk",            weight: 2, hint: "People treated like records: filed, logged, catalogued, noted, \"kept forever\", counting systems, \"compliment received\". Obsession should sound like feeling, not data entry." },
    { id: "command",   label: "Command stack",                 weight: 2, hint: "Two or more bare orders in one line of dialogue (\"Eat. Sit. Come here.\")." },
    { id: "caps",      label: "CAPS emphasis in dialogue",     weight: 1, hint: "Shouted single words (\"you LAUGHED\")." },
    { id: "notxbuty",  label: "\"Not X, but Y\" construction",  weight: 1, hint: "The model's favorite way to sound profound." },
    { id: "aphorism",  label: "Coined aphorism / proverb chain", weight: 2, hint: "Fortune-cookie adages coined from the scene's own nouns (\"That's a story, and stories don't settle bills\") and \"each X is a Y, and each Y is a Z\" chains. Performing wisdom instead of talking." },
    { id: "verdict",   label: "Verdict tag on a line",          weight: 2, hint: "A character stamping their own line closed: \"That's the whole decision, I've made it\", \"That's the deal\", \"That's the rule\", \"That's settled\", \"I've decided you pay retroactively\". People just say the thing." },
    { id: "aside",     label: "Writerly narrator aside",         weight: 2, hint: "Dry meta-comment clauses that grade the line while telling it: \"which is not poetry\", \"which is more than can be said for\", \"its own kind of\", \"not that she cares\"." },
    { id: "subtext",   label: "Explained subtext / recap",       weight: 2, hint: "Characters narrating their own motives or replaying the player's moves back at him: \"I'm not asking, I'm telling you\", \"That's not me fishing, that's just what my head does\", \"That came out weirder than I meant\", \"You kissed my cheek and then looked at me to see what I'd do\". Real people leave this unsaid." },
    { id: "monologue", label: "Long inner monologue",          weight: 2, hint: "Italic thought passages longer than your limit." },
    { id: "repeat",    label: "Repeated tic",                  weight: 1, hint: "Openings, phrases, pet names and props this character keeps reusing from one reply to the next." },
    { id: "custom",    label: "Your own pattern",              weight: 1, hint: "Lines from the custom list in settings." },
];
export const RULE_BY_ID = Object.fromEntries(RULES.map(r => [r.id, r]));

// scope "any": narration or dialogue. scope "dialogue": only inside quotes.
const PHRASES = [
    String.raw`shivers? (?:ran |went |running |racing |sent )?(?:up and )?down (?:her|his|my|their|your) spines?`,
    String.raw`sen(?:t|d|ds|ding) (?:a )?shivers?`,
    String.raw`a (?:heady |strange |potent )?mix(?:ture)? of [\w-]+ and [\w-]+`,
    String.raw`couldn'?t help but`,
    String.raw`(?:a |as a )?testament to`,
    String.raw`barely above a whisper`,
    String.raw`ministrations`,
    String.raw`primal (?:need|hunger|desire|urge|instinct)`,
    String.raw`the air (?:was|grew|felt|hung) (?:thick|heavy|charged|electric)`,
    String.raw`(?:jolts?|sparks?|bolts?|waves?) of (?:electricity|pleasure|heat|desire)`,
    String.raw`a symphony of`,
    String.raw`pool(?:ed|ing|s)? (?:low )?(?:in (?:her|his) (?:belly|stomach|core)|with (?:heat|warmth|desire))`,
    String.raw`little did (?:she|he|they|i|you) know`,
    String.raw`(?:eyes?|gaze) (?:sparkl|glint|twinkl|danc)\w* with (?:mischief|amusement|mirth)`,
    String.raw`voice (?:dripping|laced|thick|heavy) with`,
    String.raw`(?:a )?wicked (?:grin|smile|glint|smirk)`,
    String.raw`(?:she|he) purred`,
    String.raw`padded (?:over|across|into|out)`,
    String.raw`something (?:shifted|changed|flickered|softened) (?:between them|in (?:her|his|their) (?:eyes|expression|gaze|chest))`,
    String.raw`maybe,? just maybe`,
    String.raw`the ghost of a smile`,
    String.raw`a breath (?:she|he|they|i) didn'?t (?:know|realize)`,
    String.raw`not unkindly`,
    String.raw`the weight of (?:the|his|her|their|those|it|that)`,
    String.raw`(?:an )?unspoken (?:promise|question|understanding|tension|words)`,
    String.raw`palpable`,
    String.raw`(?:her|his|my) (?:breath|breathing) hitch(?:ed|es|ing)?`,
    String.raw`a low chuckle`,
    String.raw`smirk(?:ed|ing|s)? (?:playfully|knowingly|mischievously)`,
    String.raw`(?:eyes|gaze) darken(?:ed|ing|s)? with (?:desire|lust|hunger|want)`,
    String.raw`(?:the )?world (?:fell|faded|narrowed|fall|fade|narrow)s? away`,
    String.raw`(?:and )?for (?:once|now),? (?:that|it) (?:was|is) enough`,
    String.raw`(?:something|a (?:spark|flicker) of) (?:like )?(?:amusement|mischief) (?:in|behind) (?:her|his) (?:eyes|gaze)`,
    String.raw`(?:her|his) voice (?:a|was a) (?:low )?(?:purr|husky whisper)`,
    String.raw`(?:with|in) (?:a )?(?:mock|feigned) (?:offense|indignation|seriousness)`,
];

const QUIPS = [
    // meta-comment on the exchange itself
    String.raw`(?:put(?:ting)?|writ(?:e|ing)|add(?:ing)?) (?:that|this|it) (?:in|into|down in|on) (?:my|the|your) (?:memoirs?|diary|journal|notes|resume|list|book|will|autobiography)`,
    String.raw`(?:which|that) means (?:it'?s|it was|you'?re|you were) (?:good|working|a yes|funny)`,
    String.raw`write that down`,
    String.raw`for the record`,
    String.raw`(?:i'?ll|we'?ll) allow it`,
    String.raw`(?:ten|10|eleven|11|twelve) out of (?:ten|10)`,
    String.raw`(?:bonus )?points for`,
    String.raw`gold star`,
    String.raw`(?:a|the) (?:real|actual|genuine) (?:laugh|smile)`,
    String.raw`not the polite (?:one|laugh|chew|smile|nod)`,
    String.raw`the polite (?:chew|laugh|smile|nod|one)`,
    String.raw`(?:i'?m|i am) (?:counting|taking) that as a (?:yes|win|compliment)`,
    String.raw`(?:in|for) my defen[cs]e`,
    String.raw`(?:i|we) (?:don'?t|do not) make the rules`,
    String.raw`(?:you|that) (?:did|do) the (?:thing|laugh|face|voice)`,
    String.raw`(?:that'?s|this is) (?:going|gonna) (?:in|on) (?:the|my) `,
    String.raw`(?:that'?s|that is) (?:a|my) (?:bit|callback)`,
    String.raw`(?:i'?m|i am) (?:just )?the (?:legs|talent|brains|muscle)`,
    // narrator wit about the character ("which for Kiki is a season", "the longest silence she has produced")
    String.raw`,? which (?:for|in|by) [\w' ]{1,25} (?:is|was|counts as|amounts to) (?:a |an |the )?[\w' -]{1,30}`,
    String.raw`\b(?:the )?longest (?:silence|pause|quiet|stretch) [\w' ]{0,30}(?:has|had|have) (?:ever )?(?:produced|managed|gone|lasted|held)`,
    String.raw`\bcry for help\b`,
    String.raw`\b(?:out of|on a scale of) (?:ten|10)\b`,
    // out-of-nowhere props: only inside dialogue, where they read as a bit
    String.raw`\b(?:accounting|accountants?|spreadsheets?|paperwork|tax(?:es| forms?| returns?)|bureaucra\w+|invoices?|ledgers?|audits?|memoirs?|cover letters?|lawyers?|subpoena\w*|notarized)\b`,
];

const FAKE_RULES = [
    String.raw`(?:number|#) ?(?:one|1|two|2|three|3) rule`,
    String.raw`rule (?:number |no\.? ?|#)?(?:one|two|three|four|five|six|\d+)\b`,
    String.raw`(?:first|second|third|golden|only|cardinal) rule of`,
    String.raw`(?:that'?s|it'?s|this is|that is|it is) (?:a|the|an?) [\w'-]+ (?:rule|law|fact)\b`,
    String.raw`\b(?:house|family|kitchen|pancake|beach|car|road[- ]trip|friendship|bestie|sleepover|cuddle|snack|breakfast|movie|pizza|girl|bro) (?:rules?|law|code|commandments?)\b`,
    String.raw`(?:it'?s|that'?s|that is|it is) (?:the )?law\b`,
    String.raw`\bnew (?:[\w-]+ )?rules?\b`,
    String.raw`\b(?:relationship|couple|girlfriend|boyfriend|roommate|apartment|guild|dungeon|date|bed|couch|shower) rules?\b`,
    String.raw`(?:official(?:ly)?|legally) (?:a |the )?(?:rule|policy|binding|required|tradition)`,
    String.raw`(?:those are|that'?s|them'?s|them are) the rules`,
    String.raw`(?:by|under|according to) (?:the )?(?:rules|laws?|code) of`,
    String.raw`(?:known|scientific|proven) (?:\w+ )?fact`,
];

// Record-keeping language applied to people and moments — the "robot yandere".
const RECORD_VERBS = String.raw`(?:fil(?:ed|ing|es)|logg(?:ed|ing)|logs|catalogu?(?:ed|ing|es)|catalog(?:ed|ing|s)|archiv(?:ed|ing|es)|record(?:ed|ing|s)|tall(?:ied|ying|ies)|inventor(?:ied|ying)|index(?:ed|ing)|noted|noting)`;
const PLACE = String.raw`(?:away|for later|somewhere(?: \w+)?|under [\w' -]{1,30}|(?:in|into) (?:her|his|my|their|the) (?:head|memory|mind|heart|brain|records?|files?))`;
const RECORD_OBJECT = String.raw`(?:(?:it|that|this|them|him|her|you|the \w+) ${PLACE}|${PLACE}|him|her|you|them|the (?:moment|look|sound|detail|words?|compliment|feeling|smile|date|number|way \w+)|every (?:one|time|word|detail|minute|morning|day|look|smile)|each (?:one|time))`;
const CLERK = [
    // "filing the moment somewhere permanent", "logged him choosing to stand", "noted every one"
    String.raw`\b${RECORD_VERBS} ${RECORD_OBJECT}`,
    // one-word verdict sentences: "Logged." "Filed." "Noted."
    String.raw`(?:^|[.!?"“]\s*)(?:filed|logged|noted|catalogu?ed|cataloged|archived|recorded)(?: and \w+)?[.!]`,
    String.raw`kept forever`,
    String.raw`committed (?:it |that |this |him |her )?to memory`,
    String.raw`\b(?:compliment|information|data|request|feedback|message) (?:received|acknowledged|noted|logged|filed)`,
    String.raw`for (?:my|her|his|the|future) (?:records|files|reference|collection)`,
    String.raw`\b(?:mental|internal|private) (?:note|file|ledger|catalogu?e|catalog|list|tally|archive|spreadsheet|record|log)s?\b`,
    String.raw`\b(?:counting|filing|ranking|scoring|tally|tracking|logging) system\b`,
    String.raw`\b(?:add(?:ed|ing)?|put(?:ting)?) (?:it|that|this|him|her|you) (?:to|on|in) (?:the|my|her|his) (?:list|collection|file|tally|records?|ledger|log)\b`,
    String.raw`\b(?:counted|kept count of|kept track of|tracked) (?:every|each|all)\b`,
    String.raw`\b(?:\d{3,}|\d{1,3},\d{3}) (?:good )?(?:mornings|days|workdays|nights|times|smiles|minutes)\b`,
    String.raw`\b(?:filing|clerical|bureaucratic|paperwork) (?:error|correction|cabinet|system|precision)\b`,
    String.raw`\b(?:fil(?:ed|ing)|logg(?:ed|ing)) (?:a |the )?correction\b`,
];

const NOT_X_BUT_Y = [
    String.raw`\bnot (?:just |merely |only |simply )?(?:a |an |the )?[\w'-]+(?: [\w'-]+){0,4},? but (?:a |an |the )?[\w'-]+`,
    String.raw`\b(?:it|this|that|she|he) (?:wasn'?t|isn'?t|was not|is not) [^.!?\n]{1,60}[.;—–-]+ ?(?:it|this|that|she|he) (?:was|is)\b`,
];

const IMPERATIVES = new Set(("eat drink sit stand come go stay look listen stop get take give hold put keep tell say " +
    "open close lie lay turn move try relax breathe kiss touch show follow answer hurry finish pick grab sleep rest " +
    "shut quit move drop leave bring sit-down c'mere hush shush focus calm chill wear strip undress kneel bend spread " +
    "climb lean watch be do don't dont").split(/\s+/));
// Words that sit first in a sentence but do not make it a command.
const CAPS_OK = new Set(["I", "OK", "TV", "ID", "AM", "PM", "USA", "UK", "DJ", "CEO", "FBI", "CIA", "ATM", "DVD", "PC",
    "AI", "UFO", "BBQ", "ASAP", "PS", "VIP", "HR", "ER", "ICU", "II", "III", "IV", "VI", "XL", "XXL", "LOL", "OMG", "MC", "RPG"]);

const compile = list => list.map(src => new RegExp(src, "gi"));
const PHRASE_RX = compile(PHRASES);
const QUIP_RX = compile(QUIPS);
const FAKE_RX = compile(FAKE_RULES);
const CLERK_RX = compile(CLERK);
const NXBY_RX = compile(NOT_X_BUT_Y);
const QUOTE_RX = /"[^"\n]{1,2000}"|“[^”]{1,2000}”/g;

/** Spans of spoken dialogue (quote marks included). */
export function dialogueSpans(text) {
    const out = [];
    QUOTE_RX.lastIndex = 0;
    let m;
    while ((m = QUOTE_RX.exec(text))) out.push([m.index, m.index + m[0].length]);
    return out;
}

const inside = (spans, s, e) => spans.some(([a, b]) => s >= a && e <= b);

function scan(text, rx, rule, spans, { dialogueOnly = false, ban = true } = {}) {
    const hits = [];
    rx.lastIndex = 0;
    let m;
    while ((m = rx.exec(text))) {
        if (!m[0]) { rx.lastIndex++; continue; }
        // A leading delimiter from the (?:^|[\s"]) group is not part of the hit.
        let s = m.index, e = m.index + m[0].length;
        while (s < e && /[\s"“]/.test(text[s])) s++;
        if (dialogueOnly && !inside(spans, s, e)) continue;
        const t = text.slice(s, e);
        hits.push({ rule, start: s, end: e, text: t, ban: ban ? t.toLowerCase().trim() : null });
    }
    return hits;
}

/** Parse the user's custom list: one pattern per line, /regex/ or a plain phrase. */
export function compileCustom(src) {
    return String(src || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
        const m = line.match(/^\/(.+)\/([a-z]*)$/);
        try {
            if (m) return new RegExp(m[1], m[2].includes("g") ? m[2] : m[2] + "g");
            return new RegExp(line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
        } catch { return null; }
    }).filter(Boolean);
}

function commandHits(text, spans) {
    const hits = [];
    for (const [a, b] of spans) {
        const quote = text.slice(a, b);
        // Split into sentences, keeping offsets.
        const sentRx = /[^.!?…]+[.!?…]*/g;
        let m; const cmds = [];
        while ((m = sentRx.exec(quote))) {
            const raw = m[0];
            const lead = raw.match(/^[\s"“”—–-]*/)[0].length;
            const body = raw.slice(lead).replace(/["“”]+$/, "").trim();
            if (!body || /\?\s*$/.test(body)) continue;   // a question is not an order
            const words = body.split(/\s+/);
            let first = words[0].toLowerCase().replace(/[^a-z'-]/g, "");
            if (first === "please" && words[1]) first = words[1].toLowerCase().replace(/[^a-z'-]/g, "");
            if (first === "now" && words[1]) first = words[1].toLowerCase().replace(/[^a-z'-]/g, "");
            // "Eat it while it's hot, that's the rule" — judge the first clause, not the run-on.
            const clause = body.split(/[,;:—–]/)[0].trim();
            if (clause.split(/\s+/).length <= 8 && IMPERATIVES.has(first)) {
                const s = a + m.index + lead;
                cmds.push([s, s + clause.length]);
            }
        }
        if (cmds.length >= 2) {
            for (const [s, e] of cmds) hits.push({ rule: "command", start: s, end: e, text: text.slice(s, e), ban: null });
        }
    }
    return hits;
}

function capsHits(text, spans) {
    const hits = [];
    for (const [a, b] of spans) {
        const quote = text.slice(a, b);
        const letters = quote.replace(/[^A-Za-z]/g, "");
        // A whole line in caps is shouting, which is fine once in a while; the
        // tell is a single stressed word inside an ordinary sentence.
        if (letters && letters === letters.toUpperCase()) continue;
        const rx = /\b[A-Z]{2,}(?:'[A-Z]+)?\b/g;
        let m;
        while ((m = rx.exec(quote))) {
            if (CAPS_OK.has(m[0])) continue;
            const s = a + m.index;
            hits.push({ rule: "caps", start: s, end: s + m[0].length, text: m[0], ban: null });
        }
    }
    return hits;
}

// ── Coined aphorism / proverb chain ─────────────────────────────────────────
// Two shapes the models reach for when a character wants to sound wise:
//   1. The noun-echo proverb: "That's a story, and stories don't settle bills."
//      "It was a dream, and dreams fade." A defining clause (X is/are a Y,
//      that's a Y) followed by an "and" clause whose subject is the SAME noun
//      pluralised — the coinage that makes the line feel like a fortune cookie.
//   2. The anadiplosis chain: "each word is a thread, and each thread is a
//      promise, and each promise is a vow" — each link repeats the previous
//      noun. Two or more links read as a wisdom performance.
function stemOf(w) {
    w = w.toLowerCase();
    if (/ies$/.test(w)) return w.slice(0, -3) + "y";
    if (/(?:sses|ches|shes|xes|zes)$/.test(w)) return w.slice(0, -2);
    if (/ves$/.test(w)) return w.slice(0, -3) + "f";
    if (/s$/.test(w) && !/ss$/.test(w)) return w.slice(0, -1);
    return w;
}

const HEAD_RX = new RegExp(
    String.raw`(?:(?:that|this|it|he|she)['’]?s|\b([\w'-]+)\s+(?:is|are|was|were))\s+(?:a|an|the|just|only)\s+([\w'-]+)`, "gi");
const ECHO_RX = new RegExp(
    String.raw`,?\s+and\s+(?:(?:the|a|an|your|his|her|their|its)\s+)?([\w'-]+s)\s+[a-z'-]{2,}`, "gi");
const CHAIN_RX = new RegExp(
    String.raw`\b([\w'-]+)\s+(?:is|was|are|were)\s+(?:a|an|the)\s+([\w'-]+),?\s+and\s+(?:each\s+|the\s+|a\s+|an\s+|your\s+|his\s+|her\s+|their\s+)*\2\s+(?:is|was|are|were)\s+(?:a|an|the)\s+[\w'-]+`, "gi");

function aphorismHits(text) {
    const hits = [];
    const sentRx = /[^.!?…]+[.!?…]*/g;
    let m;
    while ((m = sentRx.exec(text))) {
        const base = m.index;
        const sent = m[0];
        // 1. noun-echo proverb
        HEAD_RX.lastIndex = 0;
        const heads = [];
        let hm;
        while ((hm = HEAD_RX.exec(sent))) heads.push({ stem: stemOf(hm[2]), s: hm.index, e: hm.index + hm[0].length });
        ECHO_RX.lastIndex = 0;
        let em;
        while ((em = ECHO_RX.exec(sent))) {
            const stem = stemOf(em[1]);
            const head = heads.find(h => h.stem === stem && h.e <= em.index);
            if (!head) continue;
            const s = base + head.s, e = base + em.index + em[0].length;
            hits.push({ rule: "aphorism", start: s, end: e, text: text.slice(s, e), ban: null });
        }
        // 2. anadiplosis chain
        CHAIN_RX.lastIndex = 0;
        let cm;
        while ((cm = CHAIN_RX.exec(sent))) {
            const s = base + cm.index, e = base + cm.index + cm[0].length;
            hits.push({ rule: "aphorism", start: s, end: e, text: text.slice(s, e), ban: null });
        }
    }
    return hits;
}

function monologueHits(text, italics, limit) {
    const hits = [];
    for (const [s, e] of italics || []) {
        const t = text.slice(s, e);
        if (t.trim().length > limit) hits.push({ rule: "monologue", start: s, end: e, text: t, ban: null });
    }
    return hits;
}

export function analyze(text, opts = {}) {
    const { italics = [], rules = {}, custom = [], monologueChars = 140 } = opts;
    const on = id => rules[id] !== false;
    const spans = dialogueSpans(text);
    let hits = [];
    if (on("phrase")) for (const rx of PHRASE_RX) hits.push(...scan(text, rx, "phrase", spans));
    if (on("quip")) {
        QUIP_RX.forEach((rx, i) => {
            const propList = i === QUIP_RX.length - 1;   // the props pattern is dialogue-only
            hits.push(...scan(text, rx, "quip", spans, { dialogueOnly: propList }));
        });
    }
    if (on("fakerule")) for (const rx of FAKE_RX) hits.push(...scan(text, rx, "fakerule", spans, { dialogueOnly: true }));
    if (on("clerk")) for (const rx of CLERK_RX) hits.push(...scan(text, rx, "clerk", spans));
    if (on("notxbuty")) for (const rx of NXBY_RX) hits.push(...scan(text, rx, "notxbuty", spans, { ban: false }));
    if (on("aside")) hits.push(...asideHits(text));
    if (on("aphorism")) hits.push(...aphorismHits(text));
    if (on("verdict")) hits.push(...verdictHits(text, spans));
    if (on("subtext")) hits.push(...subtextHits(text, spans));
    if (on("command")) hits.push(...commandHits(text, spans));
    if (on("caps")) hits.push(...capsHits(text, spans));
    if (on("monologue")) hits.push(...monologueHits(text, italics, monologueChars));
    if (on("custom")) for (const rx of custom) hits.push(...scan(text, rx, "custom", spans));

    // Drop exact duplicates and hits wholly inside a longer hit of the same rule.
    hits.sort((x, y) => x.start - y.start || (y.end - y.start) - (x.end - x.start));
    const kept = [];
    for (const h of hits) {
        if (kept.some(k => k.rule === h.rule && h.start >= k.start && h.end <= k.end)) continue;
        kept.push(h);
    }
    return kept;
}

// ── Cross-reply tics ───────────────────────────────────────────────────────
// A character reusing the same opening, the same 4-word phrase, the same pet
// name or the same prop reply after reply reads as hardcoded, even when each
// reply alone is fine. These need the character's previous replies.
const STOP = new Set(("a an the and or but so if then than that this these those it its it's is are was were be been being " +
    "i i'm i'd i'll i've you you're your he she him her his hers they them their we us our me my mine to of in on at for with " +
    "from by up down out over into onto off as just not no yes do does did don't didn't have has had can can't could would should " +
    "will what who how when where why there here one all some very too also okay ok oh yeah um like").split(" "));
const PET_NAMES = new Set(("hon honey babe baby sweetie sweetheart darling dear kiddo sugar princess champ buddy pal mister missy " +
    "cutie handsome gorgeous sunshine boss doll toots sport kid").split(" "));
const PROPS = ["cigarette", "lighter", "smirk", "smirked", "smirking", "crooked smile", "crooked grin", "wink", "winked",
    "eyebrow", "raised a brow", "tongue click", "clicked her tongue", "clicked his tongue", "knuckles", "head tilt", "tilted her head",
    "tilts her head", "tucked a strand", "tucks a strand", "bit her lip", "bites her lip", "chewed her lip", "pigtail"];

function tokens(text) {
    const out = [];
    const rx = /[A-Za-z0-9'’]+/g;
    let m;
    while ((m = rx.exec(text))) out.push({ w: m[0].toLowerCase().replace(/’/g, "'"), s: m.index, e: m.index + m[0].length });
    return out;
}
const grams = (toks, n) => {
    const set = new Set();
    for (let i = 0; i + n <= toks.length; i++) set.add(toks.slice(i, i + n).map(t => t.w).join(" "));
    return set;
};
const opener = toks => toks.slice(0, 3).map(t => t.w).join(" ");

/**
 * Tics in `text` relative to `previous` (older → newer replies by the SAME
 * character). Returns hits like analyze(), rule "repeat".
 */
export function repeatHits(text, previous = []) {
    const prev = previous.filter(Boolean).slice(-4);
    if (!prev.length) return [];
    const toks = tokens(text);
    const prevToks = prev.map(tokens);
    const hits = [];

    // 1. Same opening three words as one of the last two replies.
    const op = opener(toks);
    if (toks.length >= 3 && prevToks.slice(-2).some(p => p.length >= 3 && opener(p) === op)) {
        hits.push({ rule: "repeat", start: toks[0].s, end: toks[2].e, text: text.slice(toks[0].s, toks[2].e), ban: null, why: "same opening as a recent reply" });
    }

    // 2. 4-word phrases echoed from the previous reply, or recurring in 2+ recent replies.
    const prev4 = prevToks.map(p => grams(p, 4));
    const marked = new Array(toks.length).fill(false);
    for (let i = 0; i + 4 <= toks.length; i++) {
        const slice = toks.slice(i, i + 4);
        const g = slice.map(t => t.w).join(" ");
        const n = prev4.filter(set => set.has(g)).length;
        const contentful = slice.some(t => t.w.length >= 4 && !STOP.has(t.w));
        if (n >= 2 || (n >= 1 && contentful)) for (let k = i; k < i + 4; k++) marked[k] = true;
    }
    for (let i = 0; i < toks.length;) {
        if (!marked[i]) { i++; continue; }
        let j = i;
        while (j + 1 < toks.length && marked[j + 1]) j++;
        const s = toks[i].s, e = toks[j].e;
        if (!(hits[0] && s <= hits[0].end && e >= hits[0].start)) {
            hits.push({ rule: "repeat", start: s, end: e, text: text.slice(s, e), ban: null, why: "phrase reused from recent replies" });
        }
        i = j + 1;
    }

    // 3. Pet names and props that show up in this reply and 2+ of the recent ones.
    const lower = text.toLowerCase();
    const prevLower = prev.map(p => p.toLowerCase());
    const recurring = word => prevLower.filter(p => new RegExp(`\\b${word}\\b`).test(p)).length >= 2;
    for (const t of toks) {
        if (PET_NAMES.has(t.w) && recurring(t.w)) {
            hits.push({ rule: "repeat", start: t.s, end: t.e, text: text.slice(t.s, t.e), ban: null, why: "same pet name every reply" });
        }
    }
    for (const prop of PROPS) {
        const rx = new RegExp(`\\b${prop}\\b`, "g");
        let m;
        if (!recurring(prop)) continue;
        while ((m = rx.exec(lower))) hits.push({ rule: "repeat", start: m.index, end: m.index + prop.length, text: text.slice(m.index, m.index + prop.length), ban: null, why: "same prop/gesture every reply" });
    }

    // 4. Stale-fact recital: the same time/age fact ("nine years", "three
    //    hundred years", "twenty winters") retold across replies. The fact is
    //    old news to the character — dialogue that keeps reciting it sounds
    //    like a briefing. Fires when the current reply names a duration and
    //    2+ of the recent ones already did.
    const staleRx = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|\d+)\s+(?:hundred\s+|thousand\s+)?(?:years?|winters?|decades?|centuries?|autumns?|moons?)\b|\b\d+\s+years?\s+old\b/gi;
    const staleNow = [...lower.matchAll(staleRx)];
    if (staleNow.length && prevLower.filter(p => { staleRx.lastIndex = 0; return staleRx.test(p); }).length >= 2) {
        for (const m of staleNow) hits.push({ rule: "repeat", start: m.index, end: m.index + m[0].length, text: text.slice(m.index, m.index + m[0].length), ban: null, why: "stale fact recited — already known, think it or show it, don't say it" });
    }
    return hits;
}

// ── Verdict tags ────────────────────────────────────────────────────────────
// A character capping their own line with a ruling on it: "That's the whole
// decision, I've made it." / "That's the deal." / "That's settled." /
// "I've decided you pay retroactively." Measured 2026-12: ~40 in 486 replies
// across models. Dialogue only; "I've decided to <verb>" (a plain plan) and
// "that's the plan?" (a question) stay clean.
const APOS = "(?:'|\u2019)";
const VERDICT_RX = [
    new RegExp(String.raw`\bthat${APOS}s the whole (?:of it|thing|plan|point|decision|list|story|reason|deal|job|trick|secret|answer|offer|idea|catch|problem|rule|price)\b(?!\s*\?)`, "gi"),
    new RegExp(String.raw`\bthat${APOS}s (?:the|my) (?:deal|rule|plan|job|price|trade|offer|answer|decision|verdict|condition|terms)(?=\s*(?:[.!,;\u2014\u2013-]|$|"|\u201d))`, "gi"),
    new RegExp(String.raw`\b(?:that${APOS}s|it${APOS}s|this is) (?:settled|decided|final|non-negotiable)\b`, "gi"),
    new RegExp(String.raw`\b(?:decision|deal)(?: is)? (?:made|done)\b`, "gi"),
    new RegExp(String.raw`\bend of (?:story|discussion|debate|conversation)\b`, "gi"),
    new RegExp(String.raw`\bI(?:${APOS}ve| have) (?:made it|made my decision|made up my mind|decided(?! to\b| not to\b| on\b| against\b))(?=\s*(?:[.!,;\u2014\u2013-]|$|"|\u201d|that\b|you\b|it\b|the\b|this\b|we\b|I\b))`, "gi"),
];

function verdictHits(text, spans) {
    return VERDICT_RX.flatMap(rx => scan(text, rx, "verdict", spans, { dialogueOnly: true, ban: false }));
}

// ── Explicit scenes ─────────────────────────────────────────────────────────
// Plain anatomy words. Used to (1) keep the voice guard from banning a
// repeated phrase just because it names a body part — that pushed models into
// euphemism ("slick heat", "the little peak") — and (2) detect an explicit
// scene so the guard can ask for plain words at the end of the prompt.
export const ANATOMY_RX = /\b(cock\w*|dicks?|balls|pussy|pussies|cunts?|clit\w*|nipples?|tits?|breasts?|ass(?:hole)?|cum\w*|come[sd]?|coming|fuck\w*|womb|labia)\b/i;
export const mentionsAnatomy = t => ANATOMY_RX.test(String(t || ""));

/** True when the recent window (oldest → newest, any speaker) is an explicit scene. */
export function isExplicitScene(texts) {
    const t = (texts || []).filter(Boolean);
    if (!t.length) return false;
    const now = t.slice(-2).join("\n").toLowerCase();
    const last = (t[t.length - 1] || "").toLowerCase();
    return countRx(now, INTIMACY_RX) >= 2 || countRx(last, INTIMACY_RX) >= 1;
}

// ── Writerly narrator asides ────────────────────────────────────────────────
// Dry meta-comment clauses that grade the line while telling it — the narrator
// winking at its own prose. High-precision patterns only: plain ", which is"
// clauses (", which is why she left") are ordinary English and must not match.
const ASIDE_RX = [
    /,\s*which is (?:not |hardly |barely )?(?:poetry|a poem|art|literature|lyricism)\b/gi,
    /,\s*which is (?:more|less) than can be said for\b/gi,
    /\bnot that (?:she|he|they|it|anyone)(?:'|'|\u2019)?\s*(?:(?:would|'|d|ll|has|had)\s+)?(?:cares?|cared|admit\w*|notic\w*|let on|say)\b/gi,
    /\b(?:its|it's|it\u2019s) own kind of\b/gi,
    /\bif that(?:'|\u2019)?s (?:even )?the (?:right )?word\b/gi,
    /,\s*which is (?:fine|good|enough) with\b/gi,
];

function asideHits(text) {
    return ASIDE_RX.flatMap(rx => scan(text, rx, "aside", null, { ban: false }));
}

// ── Explained subtext / recap ───────────────────────────────────────────────
// Dialogue that does the reader's job: a character framing her own motive
// ("I'm not asking. I'm telling you why…", "That's not me fishing, that's just
// what my head does"), apologising for her own phrasing as a beat ("That came
// out weirder than I meant"), or replaying the player's moves back at him
// ("You kissed my cheek and then looked at me to see what I'd do"). Dialogue
// only; narration may say what she thinks.
const SUBTEXT_RX = [
    new RegExp(String.raw`\bI${APOS}?m not (?:asking|saying|telling|fishing|complaining|blaming|mad|upset|angry|trying to [a-z]+)\b[^.!?"\u201d]{0,70}[.!?,;\u2014-]+\s*I${APOS}?m (?:just )?(?:saying|telling|asking|letting|trying)\b`, "gi"),
    new RegExp(String.raw`\bthat${APOS}?s not me [a-z]+ing\b`, "gi"),
    new RegExp(String.raw`\bthat${APOS}?s (?:just )?(?:what|how) my (?:head|brain|mind|heart) (?:does|works|goes|is)\b`, "gi"),
    new RegExp(String.raw`\bthat${APOS}?s the real reason\b`, "gi"),
    new RegExp(String.raw`\bthat came out (?:weird|weirder|wrong|worse|bad|harsher|meaner|wrong)(?: than I (?:meant|wanted)(?: it)?)?`, "gi"),
    new RegExp(String.raw`\bI${APOS}?m (?:just )?saying it (?:out loud|so)\b`, "gi"),
    new RegExp(String.raw`\bI${APOS}?m telling you (?:this |that )?(?:so|because|why)\b`, "gi"),
    new RegExp(String.raw`\bI noticed[,.]\s*(?:that${APOS}?s all|that${APOS}?s it)\b`, "gi"),
    // hedging disclaimers: the character pre-defending her own line instead of saying it
    new RegExp(String.raw`\bI${APOS}?m not (?:judging(?: you)?(?!\s+(?:the|a|an|this|that|it|him|her|them)\b)|making fun of you|pitching (?:you )?anything|selling (?:you )?anything|chasing you|gonna (?:hold you|drag you|chase you|push you))\b`, "gi"),
    new RegExp(String.raw`\bno judg(?:e)?ment(?: here)?\b`, "gi"),
    new RegExp(String.raw`\bthat${APOS}?s not an insult\b`, "gi"),
    new RegExp(String.raw`\bit${APOS}?s not a (?:sales|pity|charity) thing\b`, "gi"),
    new RegExp(String.raw`\byou don${APOS}?t have to (?:answer that|decide anything|say anything)\b`, "gi"),
    // recap of the player's own moves: "You kissed my cheek and then looked at me…"
    new RegExp(String.raw`\byou (?:just )?(?:said|kissed|asked|told me|looked at me|called me|touched|grabbed|did|put|leaned|laughed|smiled)\b[^.!?"\u201d]{0,60}?\b(?:and then|then) (?:you )?(?:looked|said|did|asked|waited|watched|smiled|laughed|went)\b`, "gi"),
];

function subtextHits(text, spans) {
    return SUBTEXT_RX.flatMap(rx => scan(text, rx, "subtext", spans, { dialogueOnly: true, ban: false }));
}

// ── Scene technique picker ─────────────────────────────────────────────────
// Reads measured features of the recent chat window (any speaker, oldest →
// newest) and names which palette techniques this scene plays for. Pure text
// heuristics, no API calls. Returns [] when no signal — the baseline needs no
// overlay. Names + glosses pair with the palette in the skill's
// cozy-progression-style reference.
const DANGER_RX = /\b(sword|(?<!shoulder )blades?|arrows?|blood|wound\w*|attack\w*|kills?|killed|dying|screams?|chase|knives?|fight\w*|battle|ambush|drew steel|corpse|strike|purge)\b/g;
const DOMESTIC_RX = /\b(soup|bread|tea|kettle|market|coins?|price|kitchen|garden|fields?|harvest|roof|stall|barley|stew|pantry|laundry|chore\w*|bargain|trade\w*|inventory|stock\w*)\b/g;
const GRAND_RX = /\b(heavenly|sacred|divine|eternal|courted death|destiny|descendant|fate|abomination|desecrat\w*|wicked)\b/g;
const SOCIAL_RX = /\b(awkward|embarrass\w*|blush\w*|stammer\w*|fumbled|misstep|didn'?t mean to|sorry about that)\b/g;
const CARE_RX = /\b(gift\w*|thank you|keep you warm|mend\w*|patch\w*|wrapped a blanket|poured (?:a )?tea|made you (?:some|something)|left a plate|looked away for a second)\b/g;
// Intimacy scenes: overlays are suppressed there. Technique notes pressing a
// comedic or texture register onto an explicit scene is tone-breaking — and
// the one thing this must never do is fight the scene the user is in.
const INTIMACY_RX = /\b(cock|cunt|pussy|womb|cum\b|orgasm\w*|nipple\w*|fuck\w*|moan\w*|arousal)\b/g;

const countRx = (text, rx) => { rx.lastIndex = 0; let n = 0; while (rx.exec(text)) n++; return n; };

/**
 * Picks ≤2 technique names for the scene the last messages are in.
 * `texts` = recent messages, oldest → newest, any speaker (non-system).
 * The last two messages are "now" and weigh most; the rest give context.
 */
export function techniqueFor(texts) {
    const t = (texts || []).filter(Boolean);
    if (!t.length) return [];
    const now = t.slice(-2).join("\n").toLowerCase();
    const win = t.slice(-4).join("\n").toLowerCase();
    if (now.length < 40 && win.length < 40) return [];

    const danger = countRx(now, DANGER_RX);
    const domestic = countRx(now, DOMESTIC_RX);
    const grand = countRx(now, GRAND_RX);
    const social = countRx(now, SOCIAL_RX);
    const care = countRx(win, CARE_RX);
    // Explicit scene: stand down entirely — no tone overlays on intimacy.
    // The user's current line naming it directly is enough; so are two markers
    // in the recent exchange.
    if (isExplicitScene(t)) return [];

    const picks = [];
    if (social >= 1 && danger === 0) picks.push("deflation");
    if (grand >= 1 && domestic >= 1) picks.push("irony");
    if (danger >= 2) picks.push("calm");
    if (care >= 2) picks.push("warm");
    if (!picks.length && domestic >= 2) picks.push("texture");
    return picks.slice(0, 2);
}

// ── Closing-beat helpers ──────────────────────────────────────────────────────
// How replies END, for tracking the sign-off-hook habit: a closing line
// addressed at the user as a turn marker ("Well, river man. You came to
// talk.") used reply after reply.
export function closers(texts) {
    return (texts || []).map(t => {
        const parts = String(t).trim().split(/(?<=[.!?…])\s+/);
        return (parts[parts.length - 1] || "").trim();
    }).filter(Boolean);
}

export function questionEndings(texts) {
    return closers(texts).filter(s => /\?["\u201d']?\s*$/.test(s)).length;
}

export function scoreOf(hits) {
    // Some repetition is normal; cap what tics can add so they flag a habit without drowning the score.
    let repeat = 0, rest = 0;
    for (const h of hits) {
        if (h.rule === "repeat") repeat += 1;
        else rest += RULE_BY_ID[h.rule]?.weight || 1;
    }
    return rest + Math.min(repeat, 2);
}

export function levelOf(score) {
    if (score <= 0) return "clean";
    if (score <= 2) return "mild";
    if (score <= 5) return "heavy";
    return "awful";
}

/**
 * Raw `mes` → plain text + italic spans, for messages that are not on screen
 * (the chat-wide trend). Strips Megumin's <Tag>…</Tag> blocks and HTML.
 */
export function plainFromRaw(mes) {
    let t = String(mes || "");
    t = t.replace(/<think>[\s\S]*?<\/think>/gi, "");
    t = t.replace(/<([A-Z][\w-]*)>[\s\S]*?<\/\1>/g, "");        // Megumin blocks
    t = t.replace(/^[ \t]*(?:<Blocks>|Blocks:)[\s\S]*$/m, "");   // an envelope the model left unclosed or untagged
    t = t.replace(/<details[\s\S]*?<\/details>/gi, "");
    t = t.replace(/<[^>]+>/g, "");
    t = t.replace(/```[\s\S]*?```/g, "");
    const italics = [];
    let out = "";
    let last = 0;
    const rx = /\*([^*\n]+)\*/g;
    let m;
    while ((m = rx.exec(t))) {
        out += t.slice(last, m.index);
        const s = out.length;
        out += m[1];
        italics.push([s, out.length]);
        last = m.index + m[0].length;
    }
    out += t.slice(last);
    return { text: out, italics };
}

export function wordCount(text) {
    return (String(text).match(/[A-Za-z'’-]+/g) || []).length;
}
