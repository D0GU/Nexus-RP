// Voice meter: stylometry of dialogue spans vs the profile's band targets.
// Read-only gauge; never edits text.
import { dialogueSpans, plainFromRaw } from "./slop.js";
import { normalizeProfile } from "./profile.js";
import { targets } from "./bands.js";

const WORD_RX = /[A-Za-z]+(?:['’][A-Za-z]+)*/g;
const CONTRACTION_RX = /^(?:[a-z]+n['’]t|[a-z]+['’](?:re|ve|ll|d|m)|(?:it|that|there|what|who|he|she|here|where|how|let|this|everything|nothing|something|someone|everyone)['’]s|y['’]all|ma['’]am)$/i;
const FULL_FORM_RX = new RegExp([
    String.raw`\b(?:do|does|did|is|are|was|were|has|have|had|could|would|should|must|need) not\b`,
    String.raw`\bcannot\b`, String.raw`\bwill not\b`, String.raw`\bI am\b`,
    String.raw`\b(?:you|we|they) are\b`,
    String.raw`\b(?:it|that|there|what|who|he|she|here|where) is\b`,
    String.raw`\b(?:I|you|we|they|he|she|it) will\b`,
    String.raw`\b(?:I|you|we|they) have (?:been|got|done|seen|had|never|always|to|made|said)\b`,
    String.raw`\b(?:I|you|we|they|he|she) would\b`,
    String.raw`\blet us\b`,
].join("|"), "gi");
const PROFANITY_RX = /\b(?:fuck\w*|shit\w*|damn\w*|goddamn\w*|hell|bitch\w*|bastard\w*|ass|asshole\w*|arse\w*|crap\w*|bloody|piss\w*|dick\w*|cunt\w*|bollocks|bugger\w*|wank\w*|motherfuck\w*)\b/gi;
const HEDGE_RX = /\b(?:maybe|perhaps|probably|possibly|i think|i guess|i suppose|sort of|kind of|kinda|sorta|might|somewhat|i feel like|it seems|seems like|a bit|a little|i'?m not sure)\b/gi;
const DEFAULT_FILLERS = ["well", "like", "um", "uh", "er", "i mean", "you know", "look", "listen", "right", "so", "okay", "anyway"];

const escapeRx = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phraseRx = (p, flags = "gi") => new RegExp(
    String.raw`(?<![A-Za-z0-9_])` + escapeRx(String(p).trim()).replace(/\s+/g, String.raw`\s+`).replace(/['’]/g, "['’]") + String.raw`(?!['’]?[A-Za-z0-9_])`, flags);
const countRx = (text, rx) => (text.match(rx) || []).length;
const round = (v, d = 2) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

/** Inner text of each quoted span (quote marks stripped). */
function dialogueOf(text) {
    return dialogueSpans(text).map(([a, b]) => text.slice(a + 1, b - 1));
}

/**
 * Dialogue-only stylometry of ONE reply. `extraFillers` adds profile fillers
 * to the default discourse-marker lexicon.
 */
export function features(text, extraFillers = []) {
    const quotes = dialogueOf(String(text || ""));
    const joined = quotes.join("\n");
    const words = joined.match(WORD_RX) || [];
    const sentenceLens = [];
    let questions = 0;
    for (const q of quotes) {
        for (const m of q.matchAll(/[^.!?…]+(?:[.!?…]+|$)/g)) {
            const n = (m[0].match(WORD_RX) || []).length;
            if (!n) continue;
            sentenceLens.push(n);
            if (/\?/.test(m[0])) questions++;
        }
    }
    const contractions = words.filter(w => CONTRACTION_RX.test(w)).length;
    const fullForms = countRx(joined, FULL_FORM_RX);
    const long = words.filter(w => w.replace(/[^A-Za-z]/g, "").length >= 7).length;
    const profanity = countRx(joined, PROFANITY_RX);
    const hedges = countRx(joined, HEDGE_RX);
    const fillerCounts = {};
    const fillers = [...new Set([...DEFAULT_FILLERS, ...(extraFillers || []).map(f => String(f).toLowerCase().trim())].filter(Boolean))];
    for (const f of fillers) {
        // discourse-marker position: clause start, or followed by a comma
        const core = escapeRx(f).replace(/\s+/g, String.raw`\s+`).replace(/['’]/g, "['’]");
        const rx = new RegExp(String.raw`(?:(?:^|[.!?…,;:—–-]\s*)${core}(?![A-Za-z'’])|(?<![A-Za-z'’])${core}\s*,)`, "gi");
        const n = quotes.reduce((s, q) => s + countRx(q, rx), 0);
        if (n) fillerCounts[f] = n;
    }
    const n = words.length, sw = sentenceLens.reduce((a, b) => a + b, 0);
    return {
        speechWords: n,
        sentences: sentenceLens.length,
        sentenceWords: sentenceLens.length ? sw / sentenceLens.length : null,
        contractionRate: contractions + fullForms ? contractions / (contractions + fullForms) : null,
        longWordShare: n ? long / n : null,
        profanityPer100: n ? (profanity * 100) / n : null,
        hedgesPer100: n ? (hedges * 100) / n : null,
        questionRate: sentenceLens.length ? questions / sentenceLens.length : null,
        fillerCounts,
        counts: { words: n, sentenceWordsTotal: sw, contractions, fullForms, long, profanity, hedges, questions },
    };
}

/** Cosine similarity (0..1) of character 3-gram counts; lowercase, punctuation stripped. */
export function cosine3gram(a, b) {
    const grams = s => {
        const t = String(s || "").toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, "").replace(/\s+/g, " ").trim();
        const m = new Map();
        for (let i = 0; i + 3 <= t.length; i++) { const g = t.slice(i, i + 3); m.set(g, (m.get(g) || 0) + 1); }
        return m;
    };
    const A = grams(a), B = grams(b);
    if (!A.size || !B.size) return 0;
    let dot = 0, na = 0, nb = 0;
    for (const [g, v] of A) { na += v * v; const w = B.get(g); if (w) dot += v * w; }
    for (const v of B.values()) nb += v * v;
    return dot / Math.sqrt(na * nb);
}

// key, label, weight, minimum data needed to score it
const SPECS = [
    { key: "speechWords", label: "Dialogue words per reply", weight: 1.5 },
    { key: "sentenceWords", label: "Words per sentence", weight: 1.5 },
    { key: "contractionRate", label: "Contraction rate", weight: 1.5 },
    { key: "longWordShare", label: "Long-word share (7+ letters)", weight: 1 },
    { key: "profanityPer100", label: "Swears per 100 words", weight: 1 },
    { key: "hedgesPer100", label: "Hedges per 100 words", weight: 0.75 },
];

/**
 * Voice score for the last ≤5 replies by ONE character (oldest first).
 * score is null when no feature has enough data to judge.
 */
export function meter(texts, profile) {
    const p = normalizeProfile(profile);
    const recent = (texts || []).filter(t => typeof t === "string" && t.trim()).slice(-5).map(t => plainFromRaw(t).text);
    const per = recent.map(t => features(t, p.fillers));
    const sum = k => per.reduce((s, f) => s + f.counts[k], 0);
    const W = sum("words"), S = per.reduce((s, f) => s + f.sentences, 0);
    const spoken = per.filter(f => f.speechWords > 0);
    const C = sum("contractions"), F = sum("fullForms");
    const fillerCounts = {};
    for (const f of per) for (const [k, v] of Object.entries(f.fillerCounts)) fillerCounts[k] = (fillerCounts[k] || 0) + v;
    const agg = {
        replies: per.length,
        speechWords: spoken.length ? W / spoken.length : null,
        sentences: S,
        sentenceWords: S ? sum("sentenceWordsTotal") / S : null,
        contractionRate: C + F ? C / (C + F) : null,
        longWordShare: W ? sum("long") / W : null,
        profanityPer100: W ? (sum("profanity") * 100) / W : null,
        hedgesPer100: W ? (sum("hedges") * 100) / W : null,
        questionRate: S ? sum("questions") / S : null,
        fillerCounts,
    };
    const enough = {
        speechWords: spoken.length >= 1,
        sentenceWords: S >= 3,
        contractionRate: C + F >= 3,
        longWordShare: W >= 25,
        profanityPer100: W >= 25,
        hedgesPer100: W >= 40,
    };
    const tg = targets(p);
    let got = 0, total = 0;
    const out = [];
    for (const spec of SPECS) {
        const v = agg[spec.key];
        if (v == null || !enough[spec.key]) continue;
        const [lo, hi] = tg[spec.key];
        total += spec.weight;
        const eps = 1e-9;
        if (v >= lo - eps && v <= hi + eps) { got += spec.weight; continue; }
        out.push({ key: spec.key, label: spec.label, value: round(v), target: [lo, hi], direction: v > hi ? "high" : "low" });
    }

    const n = recent.length;
    const signatureOveruse = [];
    for (const { phrase, cooldown } of p.signatures) {
        const rx = phraseRx(phrase);
        const count = recent.reduce((s, t) => s + countRx(t, rx), 0);
        if (count > Math.max(1, Math.ceil(n / cooldown))) signatureOveruse.push({ phrase, count, cooldown });
    }
    const neverHits = [];
    for (const phrase of p.never) {
        const count = recent.reduce((s, t) => s + countRx(t, phraseRx(phrase)), 0);
        if (count) neverHits.push({ phrase, count });
    }
    const corpus = profile && typeof profile._corpus === "string" ? profile._corpus : "";
    const said = recent.flatMap(dialogueOf).join(" ");
    const fingerprint = corpus.trim() && said.trim() ? round(cosine3gram(said, corpus), 3) : null;

    const rounded = { ...agg };
    for (const k of Object.keys(rounded)) if (typeof rounded[k] === "number") rounded[k] = round(rounded[k], 3);
    return {
        score: total ? Math.round((100 * got) / total) : null,
        features: rounded,
        out,
        signatureOveruse,
        neverHits,
        fingerprint,
    };
}
