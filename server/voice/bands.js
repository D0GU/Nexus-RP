// Sliders -> concrete rate prose (research technique #3: rates, not adjectives)
// and the numeric targets the voice meter scores against. Same bands feed both.
import { normalizeProfile, applyNudges } from "./profile.js";

/** Slider value -> band 0..4 (0-19, 20-39, 40-59, 60-79, 80-100). */
export function bandOf(value) {
    const v = Math.min(100, Math.max(0, Number(value) || 0));
    return v < 20 ? 0 : v < 40 ? 1 : v < 60 ? 2 : v < 80 ? 3 : 4;
}

// null = no line for that band (mid bands stay silent to keep the brief short).
const PROSE = {
    wordiness: [
        "Most lines are under 6 words; often a single short line of speech.",
        "Keeps it short: one or two sentences a turn, 5-9 words each.",
        "Two or three sentences a turn, about 8-14 words each.",
        "Talks freely: about three sentences a turn, 12-18 words each.",
        "Talks at length: run-on sentences, tangents, 3+ sentences per turn.",
    ],
    formality: [
        "Very casual: slang, clipped words, fragments.",
        "Casual; some slang, rarely formal.",
        null,
        "Fairly formal: full sentences, polite address, little slang.",
        "Stiffly formal: complete sentences, titles, no slang.",
    ],
    warmth: [
        "Cold: no endearments; one kind word in ten lines at most.",
        "Cool: warmth shows maybe once a scene.",
        null,
        "Warm: friendly or reassuring most turns.",
        "Openly affectionate: warm words or endearments most turns.",
    ],
    bluntness: [
        "Diplomatic: about two softeners (maybe, I think) a turn.",
        "Tactful: about one softener (maybe, I guess) a turn.",
        null,
        "Direct: a hedge once every few turns at most.",
        "Blunt: states things flat, almost never hedges.",
    ],
    humour: [
        "Earnest: no jokes.",
        "Mostly serious; a dry remark now and then.",
        null,
        "Playful: a joke or tease every other turn.",
        "Jokey: a quip or tease nearly every turn.",
    ],
    openness: [
        "Guarded: rarely names own feelings; deflects personal questions.",
        "Reserved: admits a feeling only when pushed.",
        null,
        "Open: says plainly how they feel when it comes up.",
        "Heart on sleeve: names feelings most turns.",
    ],
    vocabulary: [
        "Plain everyday words; rarely over two syllables.",
        "Simple words; a longer one now and then.",
        null,
        "Educated: precise, longer words in most sentences.",
        "Ornate: rare, Latinate words nearly every sentence.",
    ],
    profanity: [
        "Never swears.",
        "Rarely swears; a mild curse only under real stress.",
        "Swears about once every couple of turns.",
        "Swears casually, once or twice a turn.",
        "Swears constantly, nearly every sentence.",
    ],
};

const CONTRACTIONS = [
    "Never uses contractions: always \"do not\", \"I am\", \"cannot\".",
    "Rarely contracts: mostly full forms (do not, I am).",
    "Mixes contractions and full forms about half and half.",
    "Usually contracts (can't, I'm); full forms only for emphasis.",
    "Always uses contractions (can't, I'm), never the full form.",
];

const words = s => (String(s).match(/\S+/g) || []).length;
const clipWords = (s, n) => {
    const w = String(s).trim().split(/\s+/).filter(Boolean);
    return w.length <= n ? w.join(" ") : w.slice(0, n).join(" ").replace(/[,;:]$/, "") + "…";
};
const sentence = s => { s = s.trim(); return !s ? "" : /[.!?…]$/.test(s) ? s : s + "."; };

const BUDGET = 140; // words; lowest-priority lines are dropped past this

/**
 * Compact rate-prose brief describing how NAME talks. Excludes `never` words
 * (pink-elephant effect) and signature phrases (sent separately, on cooldown).
 */
export function compileVoiceBrief(profile, { name, nudges, mood } = {}) {
    const p = normalizeProfile(profile);
    const s = applyNudges(p.sliders, nudges);
    const who = String(name || "").trim() || "This character";
    const lines = []; // [priority (higher = keep longer), text]
    const add = (pri, text) => { if (text) lines.push([pri, text]); };

    add(100, `How ${who} talks:${p.summary ? " " + sentence(clipWords(p.summary, 45)) : ""}`);
    add(90, PROSE.wordiness[bandOf(s.wordiness)]);
    add(85, CONTRACTIONS[p.contractions]);
    if (mood) add(95, `Mood now: ${clipWords(String(mood), 10).replace(/[.\s]+$/, "")} (tone only; same voice).`);
    add(80, PROSE.formality[bandOf(s.formality)]);
    add(78, PROSE.bluntness[bandOf(s.bluntness)]);
    add(76, PROSE.vocabulary[bandOf(s.vocabulary)]);
    add(74, PROSE.profanity[bandOf(s.profanity)]);
    add(67, PROSE.warmth[bandOf(s.warmth)]);
    add(65, PROSE.openness[bandOf(s.openness)]);
    add(64, PROSE.humour[bandOf(s.humour)]);
    if (p.fillers.length) add(71, `Now and then (about once every few lines) uses: ${p.fillers.slice(0, 5).join(", ")}.`);
    if (p.always.length) add(69, `Reaches for these when natural: ${p.always.slice(0, 6).join(", ")}.`);
    if (p.diction) add(58, `Word choice: ${sentence(clipWords(p.diction, 25))}`);
    if (p.dialect.name || p.dialect.note) {
        const label = [p.dialect.name, p.dialect.note && clipWords(p.dialect.note, 14)].filter(Boolean).join(" — ");
        add(72, `Dialect: ${label.replace(/[.\s]+$/, "")} (word choice only; spelling is handled separately).`);
    }

    const keep = lines.map((l, i) => ({ pri: l[0], text: l[1], n: words(l[1]) + (i ? 1 : 0), i })); // +1 = "- " bullet
    let total = keep.reduce((n, l) => n + l.n, 0);
    while (total > BUDGET && keep.length > 1) {
        let lo = 0;
        for (let i = 1; i < keep.length; i++) if (keep[i].pri < keep[lo].pri) lo = i;
        total -= keep[lo].n;
        keep.splice(lo, 1);
    }
    const [head, ...rest] = keep;
    return [head.text, ...rest.map(l => "- " + l.text)].join("\n");
}

/*
 * Meter targets per band (index = band 0..4).
 *
 * | target            | source slider  | band 0   | band 1    | band 2    | band 3    | band 4    |
 * |-------------------|----------------|----------|-----------|-----------|-----------|-----------|
 * | sentenceWords     | wordiness      | 1-6      | 3-10      | 6-15      | 9-20      | 13-40     |
 * | speechWords/reply | wordiness      | 1-15     | 4-30      | 12-60     | 30-110    | 60-400    |
 * | contractionRate   | contractions   | 0-0.1    | 0-0.35    | 0.3-0.75  | 0.65-1    | 0.85-1    |
 * | longWordShare     | vocabulary     | 0-0.12   | 0.03-0.16 | 0.07-0.22 | 0.14-0.32 | 0.2-0.6   |
 * | profanityPer100   | profanity      | 0-0      | 0-1.5     | 0.3-4     | 1.5-8     | 4-30      |
 * | hedgesPer100      | bluntness      | 2-12     | 1-7       | 0-4       | 0-2       | 0-1       |
 * (bluntness is inverted: blunt = few hedges)
 */
const T = {
    sentenceWords: [[1, 6], [3, 10], [6, 15], [9, 20], [13, 40]],
    speechWords: [[1, 15], [4, 30], [12, 60], [30, 110], [60, 400]],
    contractionRate: [[0, 0.1], [0, 0.35], [0.3, 0.75], [0.65, 1], [0.85, 1]],
    longWordShare: [[0, 0.12], [0.03, 0.16], [0.07, 0.22], [0.14, 0.32], [0.2, 0.6]],
    profanityPer100: [[0, 0], [0, 1.5], [0.3, 4], [1.5, 8], [4, 30]],
    hedgesPer100: [[2, 12], [1, 7], [0, 4], [0, 2], [0, 1]],
};

/** Numeric meter targets [min, max] derived from the bands. */
export function targets(profile) {
    const p = normalizeProfile(profile);
    const s = p.sliders;
    const w = bandOf(s.wordiness);
    return {
        sentenceWords: [...T.sentenceWords[w]],
        speechWords: [...T.speechWords[w]],
        contractionRate: [...T.contractionRate[p.contractions]],
        longWordShare: [...T.longWordShare[bandOf(s.vocabulary)]],
        profanityPer100: [...T.profanityPer100[bandOf(s.profanity)]],
        hedgesPer100: [...T.hedgesPer100[bandOf(s.bluntness)]],
    };
}
