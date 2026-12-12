import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_PROFILE, normalizeProfile, applyNudges } from "../voice/profile.js";
import { bandOf, compileVoiceBrief, targets } from "../voice/bands.js";
import { features, meter, cosine3gram } from "../voice/meter.js";
import { applyDialect, DIALECT_PRESETS } from "../voice/dialect.js";
import { pickLines, formatLines } from "../voice/linebank.js";
import { findBanned, cooldownState } from "../voice/banned.js";
import { FAMILY_REPOS, loadVocab, biasFor } from "../voice/tokenvocab.js";

const wc = s => (s.match(/\S+/g) || []).length;
const narrationOf = t => t.replace(/"[^"\n]*"|“[^”]*”/g, "\u0000");

// ── profile ────────────────────────────────────────────────────────────────
describe("profile", () => {
    test("DEFAULT_PROFILE is frozen with the documented defaults", () => {
        assert.ok(Object.isFrozen(DEFAULT_PROFILE));
        assert.ok(Object.isFrozen(DEFAULT_PROFILE.sliders));
        assert.equal(DEFAULT_PROFILE.contractions, 3);
        assert.equal(DEFAULT_PROFILE.sliders.formality, 50);
        assert.equal(DEFAULT_PROFILE.sliders.profanity, 20);
        assert.deepEqual(DEFAULT_PROFILE.fillers, []);
    });

    test("normalizeProfile fills defaults from nothing", () => {
        const p = normalizeProfile(undefined);
        assert.deepEqual(p.sliders, { ...DEFAULT_PROFILE.sliders });
        assert.equal(p.contractions, 3);
        assert.equal(p.summary, "");
        assert.deepEqual(p.dialect.rules, []);
    });

    test("normalizeProfile clamps, trims, dedupes and caps", () => {
        const p = normalizeProfile({
            summary: "x".repeat(900),
            notes: "n".repeat(2000),
            contractions: 9,
            fillers: ["  well ", "Well", "look", "", null, "y".repeat(120)],
            signatures: ["Mark my words", { phrase: "mark my words", cooldown: 2 }, { phrase: "Easy now", cooldown: -3 }],
            never: Array.from({ length: 60 }, (_, i) => `word${i}`),
            sliders: { formality: 140, warmth: -20, humour: "abc", profanity: 33.6 },
            dialect: { name: "Southern", strength: 250, rules: Array.from({ length: 40 }, () => ({ from: "\\bgoing to\\b", to: "gonna", flags: "gix!" })) },
        });
        assert.equal(p.summary.length, 600);
        assert.equal(p.notes.length, 1500);
        assert.equal(p.contractions, 4);
        assert.deepEqual(p.fillers.slice(0, 2), ["well", "look"]);
        assert.equal(p.fillers[2].length, 80);
        assert.equal(p.signatures.length, 2);
        assert.deepEqual(p.signatures[0], { phrase: "Mark my words", cooldown: 5 });
        assert.equal(p.signatures[1].cooldown, 1);
        assert.equal(p.never.length, 40);
        assert.equal(p.sliders.formality, 100);
        assert.equal(p.sliders.warmth, 0);
        assert.equal(p.sliders.humour, 50);
        assert.equal(p.sliders.profanity, 34);
        assert.equal(p.dialect.strength, 100);
        assert.equal(p.dialect.rules.length, 30);
        assert.equal(p.dialect.rules[0].flags, "gi");
    });

    test("applyNudges adds deltas and clamps", () => {
        const base = { ...DEFAULT_PROFILE.sliders, warmth: 90, bluntness: 10 };
        const out = applyNudges(base, { warmth: 30, bluntness: -80, humour: 20, bogus: 10 });
        assert.equal(out.warmth, 100);
        assert.equal(out.bluntness, 0);     // -80 clamped to -50, then floor 0
        assert.equal(out.humour, 70);
        assert.ok(!("bogus" in out));
        assert.equal(base.warmth, 90, "input not mutated");
    });
});

// ── bands ──────────────────────────────────────────────────────────────────
describe("bands", () => {
    test("bandOf boundaries", () => {
        assert.deepEqual([0, 19, 20, 39, 40, 59, 60, 79, 80, 100, -5, 200].map(bandOf), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 0, 4]);
    });

    test("compileVoiceBrief omits mid bands for tone sliders", () => {
        const brief = compileVoiceBrief({}, { name: "Mara" });
        assert.match(brief, /^How Mara talks:/);
        assert.match(brief, /Usually contracts/);
        assert.doesNotMatch(brief, /formal|Warm|Cold|Blunt|Diplomatic|Jokey|Earnest|Guarded|Open:/);
        assert.ok(wc(brief) < 60, `short default brief, got ${wc(brief)} words`);
    });

    test("compileVoiceBrief writes rates, mood, dialect; no never-words or signatures; < 160 words", () => {
        const profile = {
            summary: "A tired dock foreman who talks in clipped orders and dry asides. Kind underneath, but you have to earn it.",
            diction: "Shipyard words, tools and tides; plain nouns, few adjectives.",
            contractions: 4,
            fillers: ["look", "right"],
            always: ["mate", "proper"],
            never: ["tapestry", "beautiful"],
            signatures: [{ phrase: "Tide waits for nobody", cooldown: 6 }],
            dialect: { name: "Cockney (light)", note: "London docks; drops h's.", strength: 60 },
            sliders: { wordiness: 5, formality: 10, warmth: 25, bluntness: 90, humour: 70, openness: 10, vocabulary: 15, profanity: 70 },
        };
        const brief = compileVoiceBrief(profile, { name: "Harris", mood: "irritated, rushed" });
        assert.match(brief, /Most lines are under 6 words/);
        assert.match(brief, /Always uses contractions \(can't, I'm\), never the full form\./);
        assert.match(brief, /about once every few lines\) uses: look, right\./);
        assert.match(brief, /mate, proper/);
        assert.match(brief, /Dialect: Cockney \(light\) — London docks; drops h's \(word choice only; spelling is handled separately\)\./);
        assert.match(brief, /irritated, rushed/);
        assert.match(brief, /Blunt/);
        assert.doesNotMatch(brief, /tapestry|beautiful|Tide waits/);
        assert.ok(wc(brief) < 160, `brief is ${wc(brief)} words`);
    });

    test("compileVoiceBrief applies mood nudges and stays under budget with maxed fields", () => {
        const calm = compileVoiceBrief({ sliders: { warmth: 50 } }, { name: "Ivo" });
        const warm = compileVoiceBrief({ sliders: { warmth: 50 } }, { name: "Ivo", nudges: { warmth: 40 } });
        assert.doesNotMatch(calm, /affectionate/);
        assert.match(warm, /Openly affectionate/);
        const huge = compileVoiceBrief({
            summary: "word ".repeat(120), diction: "diction ".repeat(100), fillers: ["well", "look", "listen", "you know", "I mean"],
            always: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], dialect: { name: "Scots", note: "note ".repeat(50) },
            sliders: { formality: 0, wordiness: 100, warmth: 0, bluntness: 0, humour: 100, openness: 100, vocabulary: 100, profanity: 100 },
        }, { name: "Max", mood: "furious and grieving at once, " + "very ".repeat(30) });
        assert.ok(wc(huge) < 160, `huge brief is ${wc(huge)} words`);
        assert.match(huge, /^How Max talks:/);
    });

    test("targets follow the bands", () => {
        const terse = targets({ contractions: 0, sliders: { wordiness: 0, vocabulary: 90, profanity: 0, bluntness: 95 } });
        assert.deepEqual(terse.sentenceWords, [1, 6]);
        assert.deepEqual(terse.contractionRate, [0, 0.1]);
        assert.deepEqual(terse.profanityPer100, [0, 0]);
        assert.ok(terse.hedgesPer100[1] <= 1);
        assert.ok(terse.longWordShare[0] >= 0.2);
        const chatty = targets({ sliders: { wordiness: 95, bluntness: 5 } });
        assert.ok(chatty.speechWords[0] > terse.speechWords[1]);
        assert.ok(chatty.hedgesPer100[0] >= 2);
        for (const v of Object.values(targets({}))) assert.ok(v[0] <= v[1]);
    });
});

// ── meter ──────────────────────────────────────────────────────────────────
describe("meter", () => {
    test("features measure dialogue only", () => {
        const f = features('*She sets the mug down, unhurried and deliberately careful.* "I am not going to tell you again. Do not touch that."');
        assert.equal(f.speechWords, 12);
        assert.equal(f.sentences, 2);
        assert.equal(f.sentenceWords, 6);
        assert.equal(f.contractionRate, 0);      // "I am", "Do not": 0 of 2
        assert.equal(f.questionRate, 0);
        assert.equal(f.profanityPer100, 0);
    });

    test("features: contractions, hedges, fillers, questions, null without dialogue", () => {
        const f = features('"Well, I think it\'s fine. Maybe. You know, I can\'t say for sure?" *He shrugs.*');
        assert.equal(f.contractionRate, 1);
        assert.ok(f.hedgesPer100 > 10);
        assert.equal(f.fillerCounts.well, 1);
        assert.equal(f.fillerCounts["you know"], 1);
        assert.ok(f.questionRate > 0);
        const none = features("*She says nothing at all.*");
        assert.equal(none.speechWords, 0);
        assert.equal(none.contractionRate, null);
        assert.equal(none.sentenceWords, null);
    });

    const terseProfile = {
        contractions: 4,
        never: ["sweetheart"],
        signatures: [{ phrase: "Not my problem", cooldown: 5 }],
        sliders: { wordiness: 10, vocabulary: 10, profanity: 0, bluntness: 90 },
    };
    const onVoice = [
        `*He doesn't look up from the engine.* "Can't. I'm busy."`,
        `"Don't. Not now." *He keeps working the wrench.*`,
        `*A grunt.* "It's fine. Go home. You're tired."`,
        `"You're late. Sit. We'll talk."`,
        `"We're done here. I'm not asking twice. That's mine, don't touch it."`,
    ];
    const offVoice = [
        `*He sets the wrench aside.* "I am afraid that I cannot possibly accommodate such an extraordinary request at this particular moment, although perhaps tomorrow, if circumstances permit, we might reconsider the matter together."`,
        `"You are, I think, somewhat mistaken about my intentions, sweetheart, and I would genuinely appreciate a considerably more thoughtful conversation regarding everything that transpired yesterday evening."`,
        `"It is not my problem, though I suppose it could become my problem eventually. Not my problem today, certainly. Not my problem, as I said."`,
    ];

    test("score is high for on-voice replies", () => {
        const m = meter(onVoice, terseProfile);
        assert.ok(m.score >= 90, `score ${m.score} out=${JSON.stringify(m.out)}`);
        assert.deepEqual(m.neverHits, []);
        assert.deepEqual(m.signatureOveruse, []);
        assert.equal(m.fingerprint, null);
        assert.ok(m.features.contractionRate > 0.9);
    });

    test("score is low for off-voice replies and lists out-of-band features", () => {
        const m = meter(offVoice, terseProfile);
        assert.ok(m.score <= 25, `score ${m.score}`);
        const keys = m.out.map(o => o.key);
        assert.ok(keys.includes("sentenceWords"));
        assert.ok(keys.includes("contractionRate"));
        assert.equal(m.out.find(o => o.key === "contractionRate").direction, "low");
        assert.equal(m.out.find(o => o.key === "sentenceWords").direction, "high");
        assert.deepEqual(m.neverHits, [{ phrase: "sweetheart", count: 1 }]);
        assert.equal(m.signatureOveruse[0].phrase, "Not my problem");
        assert.ok(m.signatureOveruse[0].count >= 3);
    });

    test("uses only the last 5 replies; null score with no measurable data", () => {
        const m = meter([...offVoice, ...onVoice], terseProfile);
        assert.ok(m.score >= 90);
        assert.equal(m.features.replies, 5);
        assert.equal(meter(["*She stares out of the window.*"], terseProfile).score, null);
        assert.equal(meter([], terseProfile).score, null);
    });

    test("fingerprint uses profile._corpus", () => {
        const corpus = `"Can't. I'm busy." "Don't touch it." "Go home, you're tired." "We're done here."`;
        const near = meter(onVoice, { ...terseProfile, _corpus: corpus }).fingerprint;
        const far = meter(offVoice, { ...terseProfile, _corpus: corpus }).fingerprint;
        assert.ok(near > far, `${near} vs ${far}`);
        assert.ok(near > 0 && near <= 1);
    });

    test("cosine3gram", () => {
        assert.equal(cosine3gram("I'm not going.", "im NOT going"), 1);
        assert.equal(cosine3gram("", "abc"), 0);
        assert.ok(cosine3gram("the quick brown fox", "the quick brown dog") > cosine3gram("the quick brown fox", "zzz qqq xxx"));
    });
});

// ── dialect ────────────────────────────────────────────────────────────────
describe("dialect", () => {
    const gdrop = { strength: 100, rules: DIALECT_PRESETS["g-dropping"].rules };
    const text = `*She keeps walking, humming something.* "Going nowhere, darling. Nothing's changing tonight." *The singing stops.*`;

    test("never changes narration", () => {
        const r = applyDialect(text, gdrop, { seed: "msg1" });
        assert.equal(narrationOf(r.text), narrationOf(text));
        assert.match(r.text, /\*She keeps walking, humming something\.\*/);
        assert.match(r.text, /"Goin' nowhere, darlin'\. Nothin's changin' tonight\."/);
        assert.equal(r.applied, 4);
        assert.equal(r.opportunities, 4);
    });

    test("capitalisation is preserved for plain-word replacements", () => {
        const southern = { strength: 100, rules: DIALECT_PRESETS["southern US"].rules };
        const r = applyDialect(`"You all are late. Going to rain soon, so I am fixing to leave."`, southern);
        assert.equal(r.text, `"Y'all are late. Gonna rain soon, so I'm fixin' to leave."`);
        const caps = applyDialect(`"YOU ALL get back here!"`, southern);
        assert.equal(caps.text, `"Y'ALL get back here!"`);
    });

    test("strength 0 changes nothing but counts opportunities", () => {
        const r = applyDialect(text, { ...gdrop, strength: 0 }, { seed: "x" });
        assert.equal(r.text, text);
        assert.equal(r.applied, 0);
        assert.equal(r.opportunities, 4);
    });

    test("deterministic for the same seed; strength picks a share", () => {
        const long = `"${Array.from({ length: 60 }, (_, i) => `running${i} jumping${i}`).join(" ")}"`;
        const a = applyDialect(long, { ...gdrop, strength: 50 }, { seed: "chat7:42" });
        const b = applyDialect(long, { ...gdrop, strength: 50 }, { seed: "chat7:42" });
        assert.equal(a.text, b.text);
        assert.equal(a.applied, b.applied);
        assert.equal(a.opportunities, 0, "word-safe rule: running0 is not an -ing word");
        const words = `"${Array.from({ length: 80 }, () => "running jumping").join(", ")}"`;
        const c = applyDialect(words, { ...gdrop, strength: 50 }, { seed: "s" });
        const d = applyDialect(words, { ...gdrop, strength: 50 }, { seed: "s" });
        assert.equal(c.text, d.text);
        assert.equal(c.opportunities, 160);
        assert.ok(c.applied > 40 && c.applied < 120, `applied ${c.applied}`);
        const e = applyDialect(words, { ...gdrop, strength: 50 }, { seed: "other" });
        assert.notEqual(c.text, e.text);
    });

    test("tags and asterisk actions inside quotes are left alone; bad regexes skipped", () => {
        const t = `"I'm going <span class="sing">singing</span> *walking off* nothing," she says, smiling.`;
        const r = applyDialect(t, { strength: 100, rules: [{ from: "(unclosed", to: "x" }, { from: "", to: "y" }, ...gdrop.rules] });
        assert.equal(r.text, `"I'm goin' <span class="sing">singing</span> *walking off* nothin'," she says, smiling.`);
    });

    test("curly quotes, $1 groups and custom flags", () => {
        const r = applyDialect("He laughed. “Isn't it grand? I don't know.”", { strength: 100, rules: DIALECT_PRESETS["scots-lite"].rules });
        assert.equal(r.text, "He laughed. “Isnae it grand? I dinnae ken.”");
        const cs = applyDialect(`"Hello Bob, hello bob."`, { strength: 100, rules: [{ from: "\\b(B)ob\\b", to: "$1obby", flags: "g" }] });
        assert.equal(cs.text, `"Hello Bobby, hello bob."`);
    });

    test("presets are well-formed", () => {
        for (const key of ["g-dropping", "southern US", "cockney-lite", "scots-lite", "pirate"]) {
            const p = DIALECT_PRESETS[key];
            assert.ok(p.name && p.note && p.rules.length, key);
            for (const r of p.rules) assert.doesNotThrow(() => new RegExp(r.from, "gi"));
        }
        const pirate = applyDialect(`*He grins.* "Is this my ship? Yes, you are aboard."`, { strength: 100, rules: DIALECT_PRESETS.pirate.rules });
        assert.equal(pirate.text, `*He grins.* "Be this me ship? Aye, ye be aboard."`);
        const cockney = applyDialect(`"Have you seen the house? Nice, isn't it."`, { strength: 100, rules: DIALECT_PRESETS["cockney-lite"].rules });
        assert.equal(cockney.text, `"'Ave you seen the 'ouse? Nice, innit."`);
    });

    test("no rules / no dialect returns input", () => {
        assert.deepEqual(applyDialect(`"Hi."`, null), { text: `"Hi."`, applied: 0, opportunities: 0 });
    });
});

// ── linebank ───────────────────────────────────────────────────────────────
describe("linebank", () => {
    const bank = [
        { id: "a", text: "Put the knife down before you hurt yourself.", moods: ["angry"], situation: "kitchen argument", uses: 3 },
        { id: "b", text: "Put the knife down before you hurt somebody, I said.", moods: ["angry"], situation: "standoff", uses: 0 },
        { id: "c", text: "You came back. I didn't think you would.", moods: ["tender", "surprised"], situation: "reunion at the door", uses: 1 },
        { id: "d", text: "Tea's on the stove. Drink it or don't.", moods: ["tired"], situation: "morning in the kitchen", uses: 0 },
        { id: "e", text: "I'm not angry. I'm finished.", moods: ["angry", "cold"], situation: "breakup", uses: 0 },
        { id: "f", text: "Ha. You call that a punch?", moods: ["playful"], situation: "sparring", uses: 2 },
    ];

    test("ranks by mood and query, deterministic", () => {
        const opts = { query: "she grabs the knife in the kitchen", mood: "angry", k: 3 };
        const r1 = pickLines(bank, opts).map(l => l.id);
        const r2 = pickLines(bank, opts).map(l => l.id);
        assert.deepEqual(r1, r2);
        assert.equal(r1.length, 3);
        assert.ok(["a", "b"].includes(r1[0]));
        assert.ok(r1.includes("e"), "mood match ranks the other angry line");
    });

    test("avoids near-duplicates (shared 4-word sequence)", () => {
        const ids = pickLines(bank, { query: "knife", mood: "angry", k: 4 }).map(l => l.id);
        assert.ok(!(ids.includes("a") && ids.includes("b")), `got ${ids}`);
    });

    test("excludes recent ids unless fewer than k remain", () => {
        const ids = pickLines(bank, { query: "knife", mood: "angry", recentIds: ["a", "b", "e"], k: 3 }).map(l => l.id);
        assert.ok(!ids.some(id => ["a", "b", "e"].includes(id)), `got ${ids}`);
        assert.equal(ids.length, 3);
        const fill = pickLines(bank.slice(0, 3), { recentIds: ["a", "c"], k: 2 }).map(l => l.id);
        assert.equal(fill[0], "b");
        assert.equal(fill.length, 2);
        assert.ok(fill.includes("c"), "recent lines fill the gap but never a near-duplicate of b");
    });

    test("tie break by fewer uses", () => {
        const ids = pickLines(bank, { k: 6 }).map(l => l.id);
        assert.deepEqual(ids.slice(0, 2), ["b", "d"]);
        assert.ok(!ids.includes("a"));
    });

    test("formatLines", () => {
        const out = formatLines([bank[2], { id: "x", text: '"Out."', situation: "" }], "Mara");
        assert.equal(out, [
            "How Mara sounds (example lines; match the voice, never reuse the wording):",
            '- "You came back. I didn\'t think you would." (reunion at the door)',
            '- "Out."',
        ].join("\n"));
        assert.equal(formatLines([], "Mara"), "");
    });
});

// ── banned ─────────────────────────────────────────────────────────────────
describe("banned", () => {
    const text = '*She sets the mug down.* "I am not going to tell you again. Do not touch that." *Her voice is a tapestry of warnings.*';

    test("hit inside dialogue returns the quoted sentence bounds", () => {
        const { hits } = findBanned(text, ["touch"]);
        assert.equal(hits.length, 1);
        const h = hits[0];
        assert.equal(text.slice(h.start, h.end), "touch");
        assert.equal(text.slice(h.sentenceStart, h.sentenceEnd), "Do not touch that.");
    });

    test("first sentence inside the quote and narration hits", () => {
        const { hits } = findBanned(text, ["Tell You", "tapestry"]);
        assert.equal(hits.length, 2);
        assert.equal(text.slice(hits[0].sentenceStart, hits[0].sentenceEnd), "I am not going to tell you again.");
        assert.equal(text.slice(hits[1].sentenceStart, hits[1].sentenceEnd), "Her voice is a tapestry of warnings.");
    });

    test("word-boundary safe, apostrophes and case", () => {
        const t = `"Don't call me darling. Darlings are for other men," *she says, eyeing the darlingest pup.* "Can’t you hear?"`;
        const { hits } = findBanned(t, ["darling", "can't"]);
        assert.deepEqual(hits.map(h => t.slice(h.start, h.end)), ["darling", "Can’t"]);
        assert.equal(t.slice(hits[1].sentenceStart, hits[1].sentenceEnd), "Can’t you hear?");
        const don = findBanned(t, ["don"]);
        assert.equal(don.hits.length, 0);
    });

    test("anatomy phrases are skipped, never reported", () => {
        const t = `"Touch my breasts," *she whispers.* "Please."`;
        const r = findBanned(t, ["breasts", "please"]);
        assert.deepEqual(r.skipped, ["breasts"]);
        assert.deepEqual(r.hits.map(h => h.phrase), ["please"]);
    });

    test("cooldownState", () => {
        const recent = [
            `"Mark my words, it'll rain." *She squints at the sky.*`,
            `"Fine." *She shrugs.*`,
            `"Easy now. Mark  my words."`,
            `"Go."`,
        ];
        const st = cooldownState([{ phrase: "mark my words", cooldown: 3 }, { phrase: "Easy now", cooldown: 2 }, { phrase: "Steady on" }], recent);
        assert.deepEqual(st, [
            { phrase: "mark my words", cooldown: 3, lastAgo: 1, allowed: false },
            { phrase: "Easy now", cooldown: 2, lastAgo: 1, allowed: true },
            { phrase: "Steady on", cooldown: 5, lastAgo: null, allowed: true },
        ]);
    });
});

// ── tokenvocab ─────────────────────────────────────────────────────────────
describe("tokenvocab", () => {
    const vocab = new Map([
        ["beautiful", 1], ["Ġbeautiful", 2], ["ĠBeautiful", 3],
        ["Ġtapestry", 10],
        ["Ġbreasts", 20],
        ["Ġok", 30],
        ["Ġdon't", 40],
        ["Ġcaf\u00c3\u00a9", 50],      // byte-level " café"
        ["Ġminister", 60],
    ]);

    test("biasFor bans every single-token form", () => {
        const r = biasFor(vocab, ["beautiful", "tapestry", "ministrations", "breasts", "ok", "don't", "café", "Beautiful"]);
        assert.deepEqual(r.bias, { 1: -100, 2: -100, 3: -100, 10: -100, 40: -100, 50: -100 });
        assert.deepEqual(r.used, ["beautiful", "tapestry", "don't", "café"]);
        assert.deepEqual(r.skipped, [
            { word: "ministrations", reason: "multi-token" },
            { word: "breasts", reason: "anatomy (never banned)" },
            { word: "ok", reason: "too short" },
        ]);
    });

    test("FAMILY_REPOS covers the OpenRouter families, no gated llama", () => {
        for (const k of ["deepseek/", "qwen/", "z-ai/"]) assert.ok(FAMILY_REPOS[k], k);
        assert.ok(!Object.keys(FAMILY_REPOS).some(k => k.startsWith("meta-llama")));
    });

    test("loadVocab returns null for unsupported families without network", async () => {
        assert.equal(await loadVocab("anthropic/claude-sonnet-5", "/nonexistent"), null);
        assert.equal(await loadVocab("meta-llama/llama-3.3-70b-instruct", "/nonexistent"), null);
    });
});

test("dialect: a straight apostrophe in a rule also matches the curly one models emit", () => {
    const d = { strength: 100, rules: [{ from: "\\bdon't\\b", to: "dinnae" }] };
    assert.equal(applyDialect('"I don’t and I don\'t."', d, { seed: "x" }).text, '"I dinnae and I dinnae."');
});
