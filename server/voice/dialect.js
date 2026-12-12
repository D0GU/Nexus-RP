// Deterministic dialect pass, applied ONLY inside quoted dialogue.
// Narration, *asterisk actions* inside quotes and <tags> are never touched.
import { dialogueSpans } from "./slop.js";

/** FNV-1a 32-bit. */
function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return h >>> 0;
}

function compileRule(rule) {
    if (!rule || typeof rule.from !== "string" || !rule.from) return null;
    let flags = typeof rule.flags === "string" ? rule.flags.replace(/[^gimsuy]/g, "") : "gi";
    if (!flags.includes("g")) flags += "g";
    flags = [...new Set(flags)].join("");
    try {
        // models mix straight and curly apostrophes: a ' in the rule matches both
        // (rules that already handle quotes in a [character class] are left alone)
        const src = String(rule.from);
        const rx = new RegExp(/\[[^\]]*['’][^\]]*\]/.test(src) ? src : src.replace(/(?<!\\)['’]/g, "['’]"), flags);
        if (rx.test("")) return null;            // empty matches would loop / insert junk
        rx.lastIndex = 0;
        return { rx, to: typeof rule.to === "string" ? rule.to : "" };
    } catch { return null; }
}

/** Expand $1, $&, $$, $<name> in a replacement template. */
function expand(to, match, groups, named) {
    return to.replace(/\$(\$|&|<([^>]+)>|\d{1,2})/g, (all, tok, name) => {
        if (tok === "$") return "$";
        if (tok === "&") return match;
        if (name !== undefined) return named?.[name] ?? "";
        let i = Number(tok);
        if (i >= 1 && i <= groups.length) return groups[i - 1] ?? "";
        if (tok.length === 2 && Number(tok[0]) >= 1 && Number(tok[0]) <= groups.length) return (groups[Number(tok[0]) - 1] ?? "") + tok[1];
        return all;
    });
}

/** Carry the match's capitalisation over to the replacement. */
function matchCase(match, rep) {
    const letters = match.replace(/[^A-Za-z]/g, "");
    if (letters.length >= 2 && letters === letters.toUpperCase()) return rep.toUpperCase();
    const first = match.match(/[A-Za-z]/);
    if (first && first[0] === first[0].toUpperCase()) {
        const i = rep.search(/[A-Za-z]/);
        if (i >= 0 && rep[i] === rep[i].toLowerCase()) return rep.slice(0, i) + rep[i].toUpperCase() + rep.slice(i + 1);
    }
    return rep;
}

/** Editable [start, end) ranges: inside quotes, minus <tags> and *actions*. */
function editableRanges(text) {
    const masked = text
        .replace(/<([A-Za-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1\s*>/g, m => "\u0001".repeat(m.length)) // paired tag + contents
        .replace(/<[^>\n]*>/g, m => "\u0001".repeat(m.length));
    const out = [];
    for (const [a, b] of dialogueSpans(masked)) {
        const inner = masked.slice(a + 1, b - 1);
        const rx = /\u0001+|\*[^*\n]*\*/g;
        let last = 0, m;
        while ((m = rx.exec(inner))) {
            if (m.index > last) out.push([a + 1 + last, a + 1 + m.index]);
            last = m.index + m[0].length;
        }
        if (inner.length > last) out.push([a + 1 + last, b - 1]);
    }
    return out;
}

/**
 * Apply dialect rules to dialogue only. strength 0..100 = share of
 * opportunities applied, picked by hash(seed, position, match) so reruns match.
 * Returns { text, applied, opportunities }.
 */
export function applyDialect(text, dialect, { seed = "" } = {}) {
    const src = String(text ?? "");
    const rules = (Array.isArray(dialect?.rules) ? dialect.rules : []).map(compileRule).filter(Boolean);
    if (!rules.length || !src) return { text: src, applied: 0, opportunities: 0 };
    const sNum = Number(dialect?.strength);
    const strength = Number.isFinite(sNum) ? Math.min(100, Math.max(0, sNum)) : 70;
    let applied = 0, opportunities = 0, out = "", cursor = 0;
    for (const [start, end] of editableRanges(src)) {
        out += src.slice(cursor, start);
        let seg = src.slice(start, end);
        for (const { rx, to } of rules) {
            rx.lastIndex = 0;
            seg = seg.replace(rx, (...args) => {
                const match = args[0];
                const hasNamed = typeof args[args.length - 1] === "object" && args[args.length - 1] !== null;
                const named = hasNamed ? args[args.length - 1] : undefined;
                const pos = args[hasNamed ? args.length - 3 : args.length - 2];
                const groups = args.slice(1, hasNamed ? -3 : -2);
                opportunities++;
                if (hash(`${seed}|${start + pos}|${match}`) % 100 >= strength) return match;
                applied++;
                return matchCase(match, expand(to, match, groups, named));
            });
        }
        out += seg;
        cursor = end;
    }
    out += src.slice(cursor);
    return { text: out, applied, opportunities };
}

const AP = "['’]";

/** Ready-made rule sets the UI can offer. */
export const DIALECT_PRESETS = Object.freeze({
    "g-dropping": {
        name: "g-dropping",
        note: "Drops the g in -ing words (goin', nothin').",
        rules: [
            { from: String.raw`\b([a-z]*[aeiouy][a-z]*?)ing(['’]s)\b`, to: "$1in$2" },
            { from: String.raw`\b([a-z]*[aeiouy][a-z]*?)ing\b(?!['’])`, to: "$1in'" },
        ],
    },
    "southern US": {
        name: "Southern US",
        note: "Relaxed Southern speech: y'all, fixin' to, ain't.",
        rules: [
            { from: String.raw`\bI am fixing to\b`, to: "I'm fixin' to" },
            { from: String.raw`\bfixing to\b`, to: "fixin' to" },
            { from: String.raw`\byou all\b`, to: "y'all" },
            { from: String.raw`\bgoing to\b(?= [a-z])`, to: "gonna" },
            { from: String.raw`\bwant to\b`, to: "wanna" },
            { from: String.raw`\b(?:isn${AP}t|aren${AP}t)\b`, to: "ain't" },
            { from: String.raw`\bthem\b`, to: "'em" },
        ],
    },
    "cockney-lite": {
        name: "Cockney (light)",
        note: "London working-class: dropped h's, innit.",
        rules: [
            { from: String.raw`\bisn${AP}t it\b`, to: "innit" },
            { from: String.raw`\bh(ave|as|ad|ere|im|er|is|ouse|ome|appy|ello|ell|ead|and|eart|orrible)\b`, to: "'$1" },
            { from: String.raw`\bthink\b`, to: "fink" },
            { from: String.raw`\bnothing\b`, to: "nuffin'" },
        ],
    },
    "scots-lite": {
        name: "Scots (light)",
        note: "Lowland Scots touches: wee, ken, cannae.",
        rules: [
            { from: String.raw`\bdon${AP}t\b`, to: "dinnae" },
            { from: String.raw`\bcan${AP}t\b`, to: "cannae" },
            { from: String.raw`\bdidn${AP}t\b`, to: "didnae" },
            { from: String.raw`\bisn${AP}t\b`, to: "isnae" },
            { from: String.raw`\bno\b`, to: "nae" },
            { from: String.raw`\bknow\b`, to: "ken" },
            { from: String.raw`\bsmall\b`, to: "wee" },
        ],
    },
    pirate: {
        name: "Pirate",
        note: "Light pirate talk: ye, aye, me hearty.",
        rules: [
            { from: String.raw`\bmy\b`, to: "me" },
            { from: String.raw`\byou\b`, to: "ye" },
            { from: String.raw`\b(?:is|are)\b`, to: "be" },
            { from: String.raw`\byes\b`, to: "aye" },
            { from: String.raw`\b(?:hello|hi)\b`, to: "ahoy" },
        ],
    },
});
