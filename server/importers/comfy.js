// Portrait generation on the user's ComfyUI box (port of comfy_portrait.py). Node built-ins + fetch.
import crypto from 'node:crypto';

export const DEFAULT_CKPT = 'NoobAI-XL-v1.1.safetensors';
export const DEFAULT_NEGATIVE =
  'worst quality, low quality, normal quality, lowres, bad anatomy, bad hands, extra fingers, ' +
  'missing fingers, jpeg artifacts, signature, watermark, text, username, blurry, nsfw, nude, ' +
  'nipples, multiple girls, chibi, child, loli';
export const QUALITY_PREFIX = 'masterpiece, best quality, newest, absurdres, highres, very aesthetic, ';

const POLL_MS = 1500;
const MAX_WAIT_MS = 6 * 60 * 1000;

const trimBase = (u) => String(u || '').replace(/\/+$/, '');

export function buildWorkflow({ prompt, negative, seed, ckpt, prefix } = {}) {
  const pos = QUALITY_PREFIX + String(prompt || '').trim();
  const neg = negative && String(negative).trim() ? String(negative) : DEFAULT_NEGATIVE;
  const s = Number.isFinite(Number(seed)) ? Math.trunc(Number(seed)) : randomSeed();
  return {
    4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt || DEFAULT_CKPT } },
    5: { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216, batch_size: 1 } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: pos, clip: ['4', 1] } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: neg, clip: ['4', 1] } },
    3: {
      class_type: 'KSampler',
      inputs: {
        seed: s, steps: 28, cfg: 5.0, sampler_name: 'euler_ancestral', scheduler: 'normal', denoise: 1.0,
        model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0],
      },
    },
    8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: prefix || `nexus_${s}`, images: ['8', 0] } },
  };
}

export function randomSeed() {
  return crypto.randomInt(1, 2 ** 31 - 1);
}

function timeoutSignal(ms, outer) {
  const sigs = [AbortSignal.timeout(ms)];
  if (outer) sigs.push(outer);
  return AbortSignal.any(sigs);
}

async function getJson(url, ms, signal) {
  const r = await fetch(url, { signal: timeoutSignal(ms, signal) });
  if (!r.ok) throw new Error(`ComfyUI ${r.status} for ${new URL(url).pathname}`);
  return r.json();
}

export async function comfyStatus(baseUrl) {
  try {
    const j = await getJson(`${trimBase(baseUrl)}/object_info/CheckpointLoaderSimple`, 4000);
    const spec = j?.CheckpointLoaderSimple?.input?.required?.ckpt_name;
    // Older Comfy: [[names...]]; newer: ['COMBO', { options: [...] }]
    let list = [];
    if (Array.isArray(spec?.[0])) list = spec[0];
    else if (Array.isArray(spec?.[1]?.options)) list = spec[1].options;
    return { ok: true, checkpoints: list.map(String) };
  } catch (e) {
    return { ok: false, checkpoints: [], error: e?.name === 'TimeoutError' ? 'timed out' : String(e?.message || e) };
  }
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(signal.reason ?? new Error('aborted')); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

/**
 * generatePortraits(baseUrl, { prompt, negative, seeds, ckpt }, { signal, onProgress })
 *   -> [{ seed, png: Buffer }]  (seeds that failed are omitted; throws if all fail)
 */
export async function generatePortraits(baseUrl, { prompt, negative, seeds, ckpt } = {}, { signal, onProgress } = {}) {
  const base = trimBase(baseUrl);
  const list = Array.isArray(seeds) && seeds.length ? seeds.map((s) => Math.trunc(Number(s))) : [0, 1, 2, 3].map(randomSeed);
  const clientId = crypto.randomUUID();
  const progress = (ev) => { try { onProgress?.(ev); } catch { /* ignore */ } };

  // Queue every seed first so the GPU stays busy, then poll in order.
  const jobs = [];
  for (const seed of list) {
    const wf = buildWorkflow({ prompt, negative, seed, ckpt, prefix: `nexus_${seed}` });
    const r = await fetch(`${base}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: wf, client_id: clientId }),
      signal: timeoutSignal(30000, signal),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.prompt_id) {
      const why = body?.error?.message || body?.error || `HTTP ${r.status}`;
      throw new Error(`ComfyUI rejected the workflow: ${typeof why === 'string' ? why : JSON.stringify(why)}`);
    }
    jobs.push({ seed, id: body.prompt_id });
    progress({ stage: 'queued', seed, done: 0, total: list.length });
  }

  const results = [];
  const errors = [];
  for (const job of jobs) {
    const started = Date.now();
    let done = false;
    while (!done) {
      if (Date.now() - started > MAX_WAIT_MS) { errors.push(`seed ${job.seed}: timed out`); break; }
      await sleep(POLL_MS, signal);
      let h;
      try { h = (await getJson(`${base}/history/${job.id}`, 30000, signal))[job.id]; } catch (e) {
        if (signal?.aborted) throw e;
        continue; // transient; keep polling until the deadline
      }
      if (!h) continue;
      if (h.status?.status_str === 'error') {
        const msg = (h.status.messages || []).find((m) => m[0] === 'execution_error')?.[1]?.exception_message;
        errors.push(`seed ${job.seed}: ${msg || 'execution error'}`);
        break;
      }
      const imgs = h.outputs?.['9']?.images || Object.values(h.outputs || {}).find((o) => o.images?.length)?.images;
      if (imgs?.length) {
        const img = imgs[0];
        const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder || '', type: img.type || 'output' });
        const r = await fetch(`${base}/view?${q}`, { signal: timeoutSignal(60000, signal) });
        if (!r.ok) { errors.push(`seed ${job.seed}: view HTTP ${r.status}`); break; }
        results.push({ seed: job.seed, png: Buffer.from(await r.arrayBuffer()) });
        progress({ stage: 'done', seed: job.seed, done: results.length, total: list.length });
        done = true;
      }
    }
  }
  if (!results.length) throw new Error(`portrait generation failed: ${errors.join('; ') || 'no images'}`);
  return results;
}
