// Echo guard: a character repeating or rephrasing what the user just said
// ("A dead courier?" / "So you found a courier by the mill.") instead of answering it.
// Pure functions, Node built-ins only.
import { dialogueSpans } from "./slop.js";

/** How often a character may echo: never, very rarely (default) or unfiltered. */
export const ECHO_POLICIES = ["never", "rare", "allow"];
/** "rare": at most one kept echo per this many of the character's replies in a chat. */
export const RARE_GAP = 30;

const STOP = new Set(`a an the and or but if so of to in on at by for from with without into onto off up down out over under about
as is am are was were be been being do does did done have has had having i me my mine myself you your yours yourself we us our
he him his she her hers it its they them their this that these those there here then than what which who whom whose why how when
where not no yes just very really too also only even still yet all any some each every much many more most such own same can could
will would shall should may might must let lets oh ah um uh well like okay ok now one dont im ive youre its thats whats`.split(/\s+/));

const FRAME = new Set(["a", "an", "the", "your", "my", "his", "her", "their", "our", "this", "that", "these", "those"]);
const words = (t) => (String(t || "").toLowerCase().replace(/[’‘]/g, "'").match(/[a-z0-9]+(?:'[a-z]+)?/g) || []).map((w) => w.replace(/'/g, ""));
const isContent = (w) => w.length > 2 && !STOP.has(w);

/** Sentence-sized segments of a reply: inside each quote, and in the narration between quotes. */
export function segments(text) {
    const src = String(text || "");
    const spans = dialogueSpans(src);
    const regions = [];
    let pos = 0;
    for (const [a, b] of spans) { if (a > pos) regions.push([pos, a, false]); regions.push([a + 1, b - 1, true]); pos = b; }
    if (pos < src.length) regions.push([pos, src.length, false]);
    const out = [];
    for (const [rs, re, speech] of regions) {
        let s = rs;
        const region = src.slice(rs, re);
        const rx = /[.!?…]+(?=[\s*"”)\]]|$)|\n/g;
        let m;
        const push = (a, b) => {
            while (a < b && /[\s*"“”]/.test(src[a])) a++;
            while (b > a && /[\s*"“”]/.test(src[b - 1])) b--;
            if (b > a) out.push({ start: a, end: b, text: src.slice(a, b), speech });
        };
        while ((m = rx.exec(region))) { const e = rs + m.index + m[0].length; push(s, e); s = e; }
        push(s, re);
    }
    return out;
}

/**
 * Sentences of `reply` that echo `userText`. A sentence echoes when it
 *  - (speech) repeats a run of the user's words: 3 content words in a row, or 4 words with 2+ content words;
 *  - (narration) copies 7+ words in a row (a recap of the user's action; naming the same object is fine);
 *  - is a short question built mostly from the user's content words ("A dead courier?").
 * Returns [{ start, end, text, why }] (start/end = sentence bounds in reply).
 */
export function findEchoes(reply, userText) {
    const u = words(userText);
    if (u.length < 2) return [];
    const uContent = new Set(u.filter(isContent));
    const grams = new Set();
    for (let i = 0; i + 3 <= u.length; i++) {
        const g3 = u.slice(i, i + 3);
        if (g3.every(isContent)) grams.add(g3.join(" "));
        if (i + 4 <= u.length) { const g4 = u.slice(i, i + 4); if (g4.filter(isContent).length >= 2) grams.add(g4.join(" ")); }
    }
    const long = new Set();
    for (let i = 0; i + 7 <= u.length; i++) long.add(u.slice(i, i + 7).join(" "));
    const hits = [];
    for (const seg of segments(reply)) {
        const w = words(seg.text);
        let why = null;
        if (seg.speech) {
            for (let i = 0; i + 3 <= w.length && !why; i++) {
                if (grams.has(w.slice(i, i + 3).join(" ")) || (i + 4 <= w.length && grams.has(w.slice(i, i + 4).join(" ")))) why = "repeats";
            }
        } else {
            for (let i = 0; i + 7 <= w.length && !why; i++) if (long.has(w.slice(i, i + 7).join(" "))) why = "recaps";
        }
        const c = w.filter(isContent);
        const shared = c.filter((x) => uContent.has(x));
        if (!why && /\?\s*$/.test(seg.text) && w.length <= 12) {
            if (shared.length >= 2 && shared.length / c.length >= 0.6) why = "parrot-question";
            else if (c.length === 1 && shared.length === 1 && w.every((x) => isContent(x) || FRAME.has(x))) why = "parrot-question"; // "The mill?" but not "Which mill?"
        }
        // a flat repeat as its own sentence: "Patrol routes." / "A dead courier."
        if (!why && seg.speech && w.length <= 6 && c.length >= 2 && shared.length / c.length >= 0.8) why = "parrot";
        if (why) hits.push({ ...seg, why });
    }
    return hits;
}

/**
 * May this reply keep an echo? `gap` = the character's replies in this chat since the last kept echo
 * (Infinity if never). `roll` in [0,1) makes the rare case unpredictable.
 */
export function echoAllowed(policy, gap, roll = 0) {
    if (policy === "allow") return true;
    if (policy === "never") return false;
    return gap >= RARE_GAP && roll < 0.5;
}

/** Prompt line; empty when echoes are unfiltered. */
export function echoRule(policy, name, userName = "{{user}}") {
    if (policy === "allow") return "";
    return `${name} answers what ${userName} says; never repeats or rephrases ${userName}'s words back, not even as a question.`;
}
