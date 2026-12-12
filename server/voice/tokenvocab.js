// logit_bias support: ban single-token whole words for OpenRouter open models.
// Only byte-level BPE vocabularies (leading space = 'Ġ'). Never bans anatomy.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { ANATOMY_RX } from "./slop.js";

/**
 * OpenRouter model-id prefix -> public HF repo with tokenizer.json (longest
 * prefix wins). Verified 2026-12-12 without login (curl -sIL → 200).
 * meta-llama is gated (401) and therefore not supported.
 */
export const FAMILY_REPOS = Object.freeze({
    "deepseek/deepseek-v4": "deepseek-ai/DeepSeek-V4.1-Flash",
    "deepseek/": "deepseek-ai/DeepSeek-V3.1",
    "qwen/qwen3.5": "Qwen/Qwen3.5-9B",
    "qwen/": "Qwen/Qwen3-8B",
    "z-ai/glm-5": "zai-org/GLM-5",
    "z-ai/": "zai-org/GLM-4.6",
});

const memory = new Map(); // repo -> Promise<Map|null>

function repoFor(modelId) {
    const id = String(modelId || "").toLowerCase();
    let best = null;
    for (const prefix of Object.keys(FAMILY_REPOS)) {
        if (id.startsWith(prefix) && (!best || prefix.length > best.length)) best = prefix;
    }
    return best ? FAMILY_REPOS[best] : null;
}

async function fetchVocab(repo, file) {
    try {
        return JSON.parse(await readFile(file, "utf8"));
    } catch { /* not cached yet */ }
    const url = `https://huggingface.co/${repo}/resolve/main/tokenizer.json`;
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`tokenizer download failed: HTTP ${res.status}`);
    const json = await res.json();
    const vocab = json?.model?.vocab;
    if (!vocab || Array.isArray(vocab) || typeof vocab !== "object") return null; // not a BPE map
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(vocab));
    return vocab;
}

/**
 * Map(tokenString -> id) for the model's family, or null when the family is
 * unsupported or the download fails (failures are not memoised, so a later
 * call retries). Downloads once into cacheDir/<repo>.json, then serves from memory.
 */
export async function loadVocab(modelId, cacheDir) {
    const repo = repoFor(modelId);
    if (!repo) return null;
    if (!memory.has(repo)) {
        const file = path.join(String(cacheDir || "."), repo.replace(/[^\w.-]+/g, "_") + ".json");
        const p = fetchVocab(repo, file)
            .then(v => (v ? new Map(Object.entries(v)) : null))
            .catch(() => { memory.delete(repo); return null; });
        memory.set(repo, p);
    }
    return memory.get(repo);
}

// GPT-2 bytes_to_unicode: printable bytes map to themselves, the rest to U+0100+.
const BYTE_CHAR = (() => {
    const map = new Array(256);
    let n = 0;
    for (let b = 0; b < 256; b++) {
        const keep = (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || (b >= 174 && b <= 255);
        map[b] = String.fromCharCode(keep ? b : 256 + n++);
    }
    return map;
})();
const toByteLevel = s => [...new TextEncoder().encode(s)].map(b => BYTE_CHAR[b]).join("");

/**
 * logit_bias map banning each word's single-token forms (word, ' word',
 * Capitalised, ' Capitalised'). Multi-token words, short words and anatomy
 * words are skipped with a reason.
 */
export function biasFor(vocab, words) {
    const bias = {}, used = [], skipped = [];
    const seen = new Set();
    for (const raw of Array.isArray(words) ? words : []) {
        const word = String(raw ?? "").trim();
        if (!word || seen.has(word.toLowerCase())) continue;
        seen.add(word.toLowerCase());
        if (ANATOMY_RX.test(word)) { skipped.push({ word, reason: "anatomy (never banned)" }); continue; }
        if (word.replace(/[^\p{L}]/gu, "").length < 3) { skipped.push({ word, reason: "too short" }); continue; }
        const cap = word[0].toUpperCase() + word.slice(1);
        const forms = [...new Set([word, " " + word, cap, " " + cap])];
        let any = false;
        for (const f of forms) {
            const id = vocab?.get?.(toByteLevel(f));
            if (id === undefined || id === null) continue;
            bias[id] = -100;
            any = true;
        }
        if (any) used.push(word);
        else skipped.push({ word, reason: "multi-token" });
    }
    return { bias, used, skipped };
}
