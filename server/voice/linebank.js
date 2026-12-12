// Line bank retrieval: pick a few example lines by mood + BM25-lite similarity,
// rotated (recent ids skipped) and de-duplicated. Deterministic, no randomness.

const STOP = new Set(("a an the and or but so if then than that this these those it its is are was were be been being " +
    "i im i'm id i'd ill i'll ive i've you you're your yours he she him her his hers they them their we us our me my mine " +
    "to of in on at for with from by up down out over into onto off as just not no yes do does did don't didnt didn't " +
    "have has had can can't cant could would should will what who how when where why there here all some very too also " +
    "okay ok oh yeah um uh like get got").split(" "));

const words = s => (String(s || "").toLowerCase().replace(/’/g, "'").match(/[a-z0-9]+(?:'[a-z]+)?/g) || []);
const stem = w => (w.length > 4 && w.endsWith("ing") ? w.slice(0, -3) : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const terms = s => words(s).filter(w => w.length >= 2 && !STOP.has(w)).map(stem);
const grams4 = s => {
    const w = words(s), out = new Set();
    for (let i = 0; i + 4 <= w.length; i++) out.add(w.slice(i, i + 4).join(" "));
    return out;
};

/**
 * Choose up to k lines for the prompt. Score = 2 × mood overlap + BM25-lite
 * (query vs text + situation); ties go to fewer uses, then older last_used.
 * Recent ids are skipped unless fewer than k others remain; no two picks share
 * a 4-word sequence.
 */
export function pickLines(lines, { query = "", mood = "", recentIds = [], k = 4 } = {}) {
    const list = (Array.isArray(lines) ? lines : []).filter(l => l && typeof l.text === "string" && l.text.trim());
    if (!list.length || k <= 0) return [];
    const moodTerms = new Set(terms(Array.isArray(mood) ? mood.join(" ") : mood));
    const qTerms = [...new Set(terms(query))];
    const docs = list.map(l => terms(`${l.text} ${l.situation || ""}`));
    const N = docs.length;
    const avgdl = docs.reduce((s, d) => s + d.length, 0) / N || 1;
    const df = new Map();
    for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) || 0) + 1);
    const k1 = 1.2, b = 0.75;

    const scored = list.map((line, i) => {
        const moodSet = new Set([...(Array.isArray(line.moods) ? line.moods : []).flatMap(m => terms(m)), ...terms(line.situation)]);
        let moodScore = 0;
        for (const m of moodTerms) if (moodSet.has(m)) moodScore++;
        const d = docs[i];
        let bm = 0;
        for (const q of qTerms) {
            const tf = d.filter(t => t === q).length;
            if (!tf) continue;
            const n = df.get(q) || 0;
            const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
            bm += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (d.length / avgdl)));
        }
        return { line, i, score: 2 * moodScore + bm };
    });
    const lastUsed = l => (l.last_used == null ? -Infinity : typeof l.last_used === "number" ? l.last_used : Date.parse(l.last_used) || -Infinity);
    scored.sort((x, y) => (y.score - x.score) || ((x.line.uses || 0) - (y.line.uses || 0)) ||
        (lastUsed(x.line) - lastUsed(y.line)) || (x.i - y.i));

    const recent = new Set((recentIds || []).map(String));
    const fresh = scored.filter(s => !recent.has(String(s.line.id)));
    const ordered = fresh.length >= k ? fresh : [...fresh, ...scored.filter(s => recent.has(String(s.line.id)))];

    const picked = [], seen = [];
    for (const s of ordered) {
        if (picked.length >= k) break;
        const g = grams4(s.line.text);
        if (seen.some(prev => [...g].some(x => prev.has(x)))) continue;
        picked.push(s.line);
        seen.push(g);
    }
    return picked;
}

/** Prompt block of example lines for NAME. Empty string when no lines. */
export function formatLines(lines, name) {
    const list = (Array.isArray(lines) ? lines : []).filter(l => l && String(l.text || "").trim());
    if (!list.length) return "";
    const who = String(name || "").trim() || "this character";
    const rows = list.map(l => {
        const t = String(l.text).trim().replace(/^["“]+|["”]+$/g, "").trim();
        const sit = String(l.situation || "").trim();
        return `- "${t}"${sit ? ` (${sit})` : ""}`;
    });
    return [`How ${who} sounds (example lines; match the voice, never reuse the wording):`, ...rows].join("\n");
}
