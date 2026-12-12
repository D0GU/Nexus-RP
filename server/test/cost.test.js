// Cost levers: history trimming that keeps the prompt prefix stable, and provider ranking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'nexus-cost-'));
process.env.NEXUS_DATA = dir; process.env.NEXUS_CONFIG = dir; process.env.NEXUS_DB = path.join(dir, 't.sqlite');
const { fitHistory } = await import('../prompt.js');
const { rankEndpoints } = await import('../openrouter.js');

const msgs = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, content: 'x'.repeat(360) })); // ~104 tokens each

test('fitHistory keeps everything when it fits', () => {
  assert.equal(fitHistory(msgs(10), 5000).length, 10);
});

test('fitHistory cuts on 8-message boundaries so the first kept message holds for several turns', () => {
  const firsts = new Set();
  for (let n = 40; n < 48; n++) firsts.add(fitHistory(msgs(n), 2000)[0].id);
  assert.ok(firsts.size <= 2, `first kept message changed ${firsts.size} times in 8 turns`);
  for (let n = 40; n < 48; n++) assert.ok(fitHistory(msgs(n), 2000).length * 108 <= 2000 + 108);
});

test('fitHistory always keeps the last two messages', () => {
  assert.equal(fitHistory(msgs(5), 10).length, 2);
});

test('rankEndpoints prefers cheap cache reads for long cached prompts and honours required params', () => {
  const ep = (tag, prompt, completion, cacheRead, params = []) => ({ tag, prompt, completion, cacheRead, params: new Set(params), context: 1e6 });
  const list = [ep('cheapin', 0.02, 0.84, 0.019), ep('cachey', 0.09, 0.36, 0.0018), ep('bias', 0.112, 0.336, 0.00336, ['logit_bias'])];
  assert.equal(rankEndpoints(list, { promptTokens: 6000, completionTokens: 300, cachedShare: 0.85 })[0].tag, 'cachey');
  assert.equal(rankEndpoints(list, { promptTokens: 6000, completionTokens: 0, cachedShare: 0 })[0].tag, 'cheapin');
  assert.deepEqual(rankEndpoints(list, { need: ['logit_bias'] }).map((e) => e.tag), ['bias']);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
