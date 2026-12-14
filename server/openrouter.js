// OpenRouter transport: streaming chat completions with a full message array, one-shot helper calls,
// the cached model list (capabilities + prices), and spend accounting.
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, CACHE_DIR, OPENROUTER_API } from './config.js';
import { run, q, one, now, getSetting, migrate, currentUser } from './db.js';

const SECRETS = path.join(CONFIG_DIR, 'secrets.json');
export function readSecrets() { try { return JSON.parse(fs.readFileSync(SECRETS, 'utf8')); } catch { return {}; } }
export function writeSecrets(patch) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const s = { ...readSecrets(), ...patch };
  for (const k of Object.keys(s)) if (s[k] === '' || s[k] == null) delete s[k];
  fs.writeFileSync(SECRETS + '.tmp', JSON.stringify(s), { mode: 0o600 });
  fs.renameSync(SECRETS + '.tmp', SECRETS);
}

const API = OPENROUTER_API;
const HEADERS = { 'X-Title': 'Nexus', 'HTTP-Referer': 'https://nexus.kdash.site' };

// ---------------------------------------------------------------- models (cached 6 h)
let modelsMem = null;
const MODELS_FILE = () => path.join(CACHE_DIR, 'models.json');
export async function listModels({ force = false } = {}) {
  if (!force && modelsMem && now() - modelsMem.at < 6 * 3600e3) return modelsMem.models;
  if (!force) {
    try {
      const c = JSON.parse(fs.readFileSync(MODELS_FILE(), 'utf8'));
      if (now() - c.at < 6 * 3600e3) { modelsMem = c; return c.models; }
    } catch { /* fetch below */ }
  }
  try {
    const res = await fetch(`${API}/models`, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`models ${res.status}`);
    const j = await res.json();
    const models = (j.data || []).map((m) => ({
      id: m.id, name: m.name, context: m.context_length || m.top_provider?.context_length || 0,
      prompt: Number(m.pricing?.prompt || 0) * 1e6, completion: Number(m.pricing?.completion || 0) * 1e6,
      params: m.supported_parameters || [], reasoning: m.reasoning || null,
      modality: m.architecture?.modality || '',
    })).filter((m) => !m.modality || m.modality.endsWith('->text'));
    modelsMem = { at: now(), models };
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(MODELS_FILE(), JSON.stringify(modelsMem));
    return models;
  } catch (e) {
    if (modelsMem) return modelsMem.models;
    try { modelsMem = JSON.parse(fs.readFileSync(MODELS_FILE(), 'utf8')); return modelsMem.models; } catch { /* none */ }
    console.error('models', e.message);
    return [];
  }
}

export async function modelInfo(id) {
  const models = await listModels();
  return models.find((m) => m.id === id) || { id, name: id, context: 32768, prompt: 0, completion: 0, params: [], reasoning: null };
}

// What each lever can do on this model.
export function capabilities(info) {
  const p = new Set(info.params || []);
  // Continue-with-prefill only where providers are known to continue a trailing assistant turn.
  const prefillFamilies = ['deepseek/', 'moonshotai/', 'z-ai/', 'qwen/', 'mistralai/', 'xiaomi/', 'minimax/', 'thedrummer/', 'nousresearch/', 'sao10k/'];
  return {
    temperature: p.has('temperature'),
    logitBias: p.has('logit_bias'),
    stop: p.has('stop'),
    reasoning: p.has('reasoning') || p.has('include_reasoning') || !!info.reasoning,
    reasoningMandatory: !!info.reasoning?.mandatory,
    prefill: prefillFamilies.some((f) => info.id.startsWith(f)), // Claude 4.6+ rejects it; OpenAI ignores it
    responseFormat: p.has('response_format') || p.has('structured_outputs'),
  };
}

// ---------------------------------------------------------------- spend
export const monthOf = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);
for (const sql of ['ALTER TABLE spend ADD COLUMN cached_tokens INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE spend ADD COLUMN gen_id TEXT']) migrate((d) => d.exec(sql));
export function recordSpend({ chatId = null, kind, model, usage, genId = null }) {
  const cost = Number(usage?.cost || 0);
  if (genId && one('SELECT id FROM spend WHERE gen_id = ?', genId)) return cost; // already recorded (stopped stream)
  run('INSERT INTO spend(at, month, chat_id, kind, model, cost, prompt_tokens, completion_tokens, cached_tokens, gen_id) VALUES(?,?,?,?,?,?,?,?,?,?)',
    now(), monthOf(), chatId, kind, model, cost, usage?.prompt_tokens || 0, usage?.completion_tokens || 0, usage?.prompt_tokens_details?.cached_tokens || 0, genId);
  return cost;
}
/**
 * A stream that was stopped or failed never delivers its usage, but OpenRouter still bills it.
 * Look the generation up a little later and record what was actually charged.
 */
export function reconcileLater({ genId, chatId = null, kind, model }) {
  if (!genId) return;
  const delays = [4000, 12000, 40000, 120000];
  const attempt = async (i) => {
    if (one('SELECT id FROM spend WHERE gen_id = ?', genId)) return;
    try {
      const res = await fetch(`${API}/generation?id=${encodeURIComponent(genId)}`, { headers: { Authorization: `Bearer ${keyOrThrow()}` }, signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const g = (await res.json()).data || {};
        recordSpend({ chatId, kind: `${kind} (stopped)`, model, genId,
          usage: { cost: g.total_cost ?? g.usage ?? 0, prompt_tokens: g.native_tokens_prompt || 0, completion_tokens: g.native_tokens_completion || 0, prompt_tokens_details: { cached_tokens: g.native_tokens_cached || 0 } } });
        return;
      }
    } catch { /* retry */ }
    if (i + 1 < delays.length) setTimeout(() => attempt(i + 1), delays[i + 1]);
  };
  setTimeout(() => attempt(0), delays[0]);
}
export function spendSummary() {
  const month = monthOf();
  const total = one('SELECT COALESCE(SUM(cost),0) AS c, COUNT(*) AS n FROM spend WHERE month = ?', month);
  const byKind = q('SELECT kind, COALESCE(SUM(cost),0) AS cost, COUNT(*) AS n FROM spend WHERE month = ? GROUP BY kind ORDER BY cost DESC', month);
  const byModel = q('SELECT model, COALESCE(SUM(cost),0) AS cost, COUNT(*) AS n FROM spend WHERE month = ? GROUP BY model ORDER BY cost DESC', month);
  const days = q("SELECT strftime('%Y-%m-%d', at/1000, 'unixepoch', 'localtime') AS day, SUM(cost) AS cost FROM spend WHERE month = ? GROUP BY day ORDER BY day", month);
  const tok = one('SELECT COALESCE(SUM(prompt_tokens),0) AS p, COALESCE(SUM(cached_tokens),0) AS c FROM spend WHERE month = ?', month);
  return { month, total: total.c, calls: total.n, byKind, byModel, days, promptTokens: tok.p, cachedTokens: tok.c };
}

// ---------------------------------------------------------------- provider choice (cheapest for this workload)
// One model is served by many providers at very different prices (DeepSeek V4.1 Flash: $0.02-0.58/M in,
// $0.0018-0.03/M cache reads). Roleplay prompts are long, mostly cached and answered briefly, so rank
// endpoints by the expected cost of a typical turn and pin the order; a fixed provider also keeps the cache warm.
const epCache = new Map();
export async function endpointsOf(model) {
  const hit = epCache.get(model);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return hit.list;
  try {
    const res = await fetch(`${API}/models/${model}/endpoints`, { headers: HEADERS, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`endpoints ${res.status}`);
    const j = await res.json();
    const list = (j.data?.endpoints || []).filter((e) => e.status === undefined || e.status >= 0).map((e) => ({
      tag: e.tag || e.provider_name, provider: e.provider_name,
      prompt: Number(e.pricing?.prompt || 0) * 1e6, completion: Number(e.pricing?.completion || 0) * 1e6,
      cacheRead: Number(e.pricing?.input_cache_read || 0) * 1e6 || null,
      params: new Set(e.supported_parameters || []), context: e.context_length || 0,
    }));
    epCache.set(model, { at: Date.now(), list });
    return list;
  } catch (e) {
    console.error('endpoints', model, e.message);
    epCache.set(model, { at: Date.now() - 5.5 * 3600e3, list: [] }); // retry in 30 min
    return [];
  }
}
/** Expected cost (USD) of one call on an endpoint. cachedShare: fraction of the prompt likely read from cache. */
export const callCost = (e, { promptTokens, completionTokens, cachedShare }) =>
  (promptTokens * ((1 - cachedShare) * e.prompt + cachedShare * (e.cacheRead ?? e.prompt)) + completionTokens * e.completion) / 1e6;
export function rankEndpoints(list, { promptTokens = 5000, completionTokens = 350, cachedShare = 0.85, need = [], minContext = 0 } = {}) {
  return list.filter((e) => need.every((p) => e.params.has(p)) && (!e.context || e.context >= minContext))
    .map((e) => ({ ...e, est: callCost(e, { promptTokens, completionTokens, cachedShare }) }))
    .sort((a, b) => a.est - b.est);
}

// ---------------------------------------------------------------- request body
export async function buildBody({ model, messages, temperature, maxTokens, reasoning = 'none', logitBias, stop, stream, json, sessionId, routing = getSetting('gen', {})?.providerRouting || 'cheap', cachedShare }) {
  const info = await modelInfo(model);
  const cap = capabilities(info);
  const body = { model, messages, stream: !!stream };
  if (maxTokens) body.max_tokens = maxTokens;
  if (cap.temperature && temperature != null) body.temperature = temperature;
  if (cap.logitBias && logitBias && Object.keys(logitBias).length) body.logit_bias = logitBias;
  if (cap.stop && stop?.length) body.stop = stop.slice(0, 4);
  if (cap.reasoning) {
    if (reasoning === 'none' && !cap.reasoningMandatory) body.reasoning = { effort: 'none', exclude: true };
    else if (reasoning === 'none') body.reasoning = { effort: (info.reasoning?.supported_efforts || []).slice(-1)[0] || 'low', exclude: true };
    else body.reasoning = { effort: reasoning, exclude: true };
  }
  if (json && cap.responseFormat) body.response_format = { type: 'json_object' };
  // keeps every turn of a chat on the same provider so its prompt cache stays warm
  if (sessionId) body.session_id = String(sessionId).slice(0, 256);
  if (routing === 'cheap') {
    const promptTokens = Math.ceil(JSON.stringify(messages).length / 3.6);
    const need = body.logit_bias ? ['logit_bias'] : [];
    let ranked = rankEndpoints(await endpointsOf(model), { promptTokens, completionTokens: Math.min(maxTokens || 400, 400), cachedShare: cachedShare ?? (sessionId ? 0.85 : 0), need, minContext: promptTokens + (maxTokens || 0) });
    if (!ranked.length && need.length) ranked = rankEndpoints(await endpointsOf(model), { promptTokens, cachedShare: cachedShare ?? 0.85 });
    if (ranked.length > 1) body.provider = { order: ranked.slice(0, 3).map((e) => e.tag), allow_fallbacks: true };
  }
  return { body, info, cap };
}

function keyOrThrow() {
  const key = readSecrets().openrouter_key;
  if (!key) throw new Error('No OpenRouter key saved yet (Settings → Models & cost).');
  return key;
}

// A user with a monthly limit (set by the admin) can't start calls once it is used up.
function checkUserCap() {
  const u = currentUser();
  if (!u || u.monthly_cap == null) return;
  const spent = one('SELECT COALESCE(SUM(cost),0) AS c FROM spend WHERE month = ?', monthOf()).c;
  if (spent >= u.monthly_cap) throw new Error(`No credit left this month: you have used your $${u.monthly_cap} limit. Ask the admin to raise it.`);
}

async function post(body, signal) {
  checkUserCap();
  const res = await fetch(`${API}/chat/completions`, {
    method: 'POST', signal,
    headers: { Authorization: `Bearer ${keyOrThrow()}`, 'Content-Type': 'application/json', ...HEADERS },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = (await res.text()).slice(0, 600);
    try { const j = JSON.parse(msg); msg = j.error?.message || msg; if (j.error?.metadata?.raw) msg += ` — ${String(j.error.metadata.raw).slice(0, 300)}`; } catch { /* raw */ }
    throw new Error(`OpenRouter ${res.status}: ${msg}`);
  }
  return res;
}

// Streams text deltas. onUsage(usage, finishReason) is called once at the end.
export async function* streamChat(body, signal, onEnd, acct = null) {
  const res = await post({ ...body, stream: true }, signal);
  let genId = null;
  const dec = new TextDecoder();
  let buf = '';
  let usage = null;
  let finish = null;
  try {
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        genId = genId || j.id || null;
        if (j.error) throw new Error(`OpenRouter: ${j.error.message || 'error'}`);
        if (j.usage) usage = j.usage;
        const c = j.choices?.[0];
        if (c?.finish_reason) finish = c.finish_reason;
        const t = c?.delta?.content;
        if (t) yield t;
      }
    }
  } finally {
    if (usage) usage.genId = genId;
    else if (acct) reconcileLater({ genId, chatId: acct.chatId, kind: acct.kind, model: body.model });
    onEnd?.(usage, finish);
  }
}

// One-shot call for helper jobs (summaries, speaker pick, voice extraction, re-voice, forge).
export async function complete({ model, messages, temperature = 0.7, maxTokens = 1200, json = false, reasoning = 'none', logitBias, stop }, { chatId = null, kind = 'helper', signal } = {}) {
  const { body } = await buildBody({ model, messages, temperature, maxTokens, reasoning, json, logitBias, stop });
  const res = await post(body, signal);
  const j = await res.json();
  const text = j.choices?.[0]?.message?.content || '';
  const cost = recordSpend({ chatId, kind, model, usage: j.usage, genId: j.id });
  return { text, usage: j.usage, cost, finish: j.choices?.[0]?.finish_reason };
}

// Tolerant JSON extraction from a model reply.
export function parseJson(text) {
  const s = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(s); } catch { /* try a slice */ }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch { /* fallthrough */ } }
  const c = s.indexOf('['), d = s.lastIndexOf(']');
  if (c >= 0 && d > c) { try { return JSON.parse(s.slice(c, d + 1)); } catch { /* fallthrough */ } }
  return null;
}

export async function keyStatus() {
  const key = readSecrets().openrouter_key;
  if (!key) return { hasKey: false };
  try {
    const res = await fetch(`${API}/key`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
    const j = await res.json();
    return { hasKey: true, ok: res.ok, label: j.data?.label, usage: j.data?.usage, limit: j.data?.limit, usageDaily: j.data?.usage_daily, usageMonthly: j.data?.usage_monthly };
  } catch (e) { return { hasKey: true, ok: false, error: e.message }; }
}
