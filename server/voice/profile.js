// Voice profile: defaults, normalisation and per-scene slider nudges.
// Pure functions, Node built-ins only.
import { ECHO_POLICIES } from "./echo.js";

const SLIDER_DEFAULTS = {
    formality: 50, wordiness: 50, warmth: 50, bluntness: 50,
    humour: 50, openness: 50, vocabulary: 50, profanity: 20,
};

const deepFreeze = o => {
    for (const v of Object.values(o)) if (v && typeof v === "object") deepFreeze(v);
    return Object.freeze(o);
};

/** Defaults for every voice-profile field. */
export const DEFAULT_PROFILE = deepFreeze({
    summary: "",
    diction: "",
    contractions: 3,
    fillers: [],
    signatures: [],
    never: [],
    always: [],
    dialect: { name: "", note: "", strength: 70, rules: [] },
    sliders: { ...SLIDER_DEFAULTS },
    notes: "",
    echo: "rare",
});

const MAX_ITEMS = 40, MAX_PHRASE = 80, MAX_RULES = 30;

const clamp = (v, lo, hi, dflt) => {
    const n = Number(v);
    if (v === null || v === "" || !Number.isFinite(n)) return dflt;
    return Math.min(hi, Math.max(lo, Math.round(n)));
};
const str = (v, max) => (typeof v === "string" ? v : v == null ? "" : String(v)).replace(/\r\n?/g, "\n").trim().slice(0, max);
const phrase = v => str(v, 400).replace(/\s+/g, " ").slice(0, MAX_PHRASE).trim();

function phraseList(list) {
    const out = [], seen = new Set();
    for (const raw of Array.isArray(list) ? list : typeof list === "string" ? list.split(/[\n,]/) : []) {
        const p = phrase(raw);
        if (!p || seen.has(p.toLowerCase())) continue;
        seen.add(p.toLowerCase());
        out.push(p);
        if (out.length >= MAX_ITEMS) break;
    }
    return out;
}

function signatureList(list) {
    const out = [], seen = new Set();
    for (const raw of Array.isArray(list) ? list : []) {
        const p = phrase(typeof raw === "string" ? raw : raw?.phrase);
        if (!p || seen.has(p.toLowerCase())) continue;
        seen.add(p.toLowerCase());
        out.push({ phrase: p, cooldown: clamp(raw?.cooldown, 1, 100, 5) });
        if (out.length >= MAX_ITEMS) break;
    }
    return out;
}

function ruleList(list) {
    const out = [];
    for (const r of Array.isArray(list) ? list : []) {
        if (!r || typeof r !== "object") continue;
        const from = str(r.from, 300);
        if (!from) continue;
        const rule = { from, to: str(r.to, MAX_PHRASE) };
        if (r.flags != null) rule.flags = [...new Set(String(r.flags).replace(/[^gimsuy]/g, ""))].join("");
        out.push(rule);
        if (out.length >= MAX_RULES) break;
    }
    return out;
}

/** Full profile with defaults filled, numbers clamped, lists trimmed/deduped, strings capped. */
export function normalizeProfile(p) {
    const src = p && typeof p === "object" ? p : {};
    const d = src.dialect && typeof src.dialect === "object" ? src.dialect : {};
    const s = src.sliders && typeof src.sliders === "object" ? src.sliders : {};
    const sliders = {};
    for (const [k, def] of Object.entries(SLIDER_DEFAULTS)) sliders[k] = clamp(s[k], 0, 100, def);
    return {
        summary: str(src.summary, 600),
        diction: str(src.diction, 600),
        contractions: clamp(src.contractions, 0, 4, 3),
        fillers: phraseList(src.fillers),
        signatures: signatureList(src.signatures),
        never: phraseList(src.never),
        always: phraseList(src.always),
        dialect: {
            name: phrase(d.name),
            note: str(d.note, 300),
            strength: clamp(d.strength, 0, 100, 70),
            rules: ruleList(d.rules),
        },
        sliders,
        notes: str(src.notes, 1500),
        echo: ECHO_POLICIES.includes(src.echo) ? src.echo : "rare",
    };
}

/** New sliders with mood nudges ({slider: -50..50}) added, clamped 0..100. */
export function applyNudges(sliders, nudges) {
    const base = normalizeProfile({ sliders }).sliders;
    const out = { ...base };
    for (const [k, delta] of Object.entries(nudges && typeof nudges === "object" ? nudges : {})) {
        if (!(k in out)) continue;
        const dlt = clamp(delta, -50, 50, 0);
        out[k] = Math.min(100, Math.max(0, out[k] + dlt));
    }
    return out;
}
