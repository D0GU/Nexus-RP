// Per-character banned phrases and signature-phrase cooldowns.
// Anatomy words are never banned (banning them pushes models into euphemism).
import { dialogueSpans, ANATOMY_RX } from "./slop.js";

const escapeRx = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phraseRx = p => new RegExp(
    String.raw`(?<![A-Za-z0-9_]['’]?)` +
    escapeRx(String(p).trim()).replace(/\s+/g, String.raw`\s+`).replace(/['’]/g, "['’]") +
    String.raw`(?!['’]?[A-Za-z0-9_])`, "gi");
const phraseOf = p => (typeof p === "string" ? p : p?.phrase ?? "").replace(/\s+/g, " ").trim();

/** Bounds of the sentence holding [s, e) within region [rs, re). */
function sentenceIn(text, rs, re, s, e) {
    // a newline inside the region also ends a sentence
    for (let i = s - 1; i >= rs; i--) if (text[i] === "\n") { rs = i + 1; break; }
    for (let i = e; i < re; i++) if (text[i] === "\n") { re = i; break; }
    const region = text.slice(rs, re);
    const breaks = [];
    for (const m of region.matchAll(/[.!?…]+(?=[\s*"”)\]]|$)/g)) breaks.push(rs + m.index + m[0].length);
    let a = rs, b = re;
    for (const br of breaks) { if (br <= s) a = br; else if (br >= e) { b = br; break; } }
    while (a < b && /[\s*"“”]/.test(text[a])) a++;
    while (b > a && /[\s*"“”]/.test(text[b - 1])) b--;
    return [a, b];
}

/**
 * Case-insensitive, word-safe hits of banned phrases. Each hit carries the
 * bounds of its sentence (the sentence inside the quote when in dialogue).
 * Phrases matching ANATOMY_RX are returned in `skipped`, never as hits.
 */
export function findBanned(text, phrases) {
    const src = String(text ?? "");
    const hits = [], skipped = [];
    const spans = dialogueSpans(src);
    const seen = new Set();
    for (const raw of Array.isArray(phrases) ? phrases : []) {
        const phrase = phraseOf(raw);
        if (!phrase || seen.has(phrase.toLowerCase())) continue;
        seen.add(phrase.toLowerCase());
        if (ANATOMY_RX.test(phrase)) { skipped.push(phrase); continue; }
        let rx;
        try { rx = phraseRx(phrase); } catch { continue; }
        for (const m of src.matchAll(rx)) {
            const start = m.index, end = m.index + m[0].length;
            const q = spans.find(([a, b]) => start > a && end < b);
            let rs, re;
            if (q) { rs = q[0] + 1; re = q[1] - 1; }
            else {
                // narration: the gap between the neighbouring quotes
                rs = 0; re = src.length;
                for (const [a, b] of spans) { if (b <= start) rs = b; else if (a >= end) { re = a; break; } }
            }
            const [sentenceStart, sentenceEnd] = sentenceIn(src, rs, re, start, end);
            hits.push({ phrase, start, end, sentenceStart, sentenceEnd });
        }
    }
    hits.sort((x, y) => x.start - y.start || y.end - x.end);
    return { hits, skipped };
}

/**
 * Cooldown status per signature phrase. recentTexts = this character's replies,
 * newest last. lastAgo = replies since the last use (0 = used in the newest),
 * null = not seen. Max once per `cooldown` replies, so the next reply may use
 * it when lastAgo >= cooldown - 1.
 */
export function cooldownState(phrases, recentTexts) {
    const texts = (Array.isArray(recentTexts) ? recentTexts : []).map(t => String(t ?? ""));
    const out = [];
    for (const raw of Array.isArray(phrases) ? phrases : []) {
        const phrase = phraseOf(raw);
        if (!phrase) continue;
        const cd = Number(raw?.cooldown);
        const cooldown = Number.isFinite(cd) && cd >= 1 ? Math.round(cd) : 5;
        let lastAgo = null;
        try {
            const rx = phraseRx(phrase);
            for (let i = texts.length - 1; i >= 0; i--) {
                rx.lastIndex = 0;
                if (rx.test(texts[i])) { lastAgo = texts.length - 1 - i; break; }
            }
        } catch { /* unmatchable phrase: treat as unused */ }
        out.push({ phrase, cooldown, lastAgo, allowed: lastAgo === null || lastAgo >= cooldown - 1 });
    }
    return out;
}
