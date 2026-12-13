import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutRunaway, runawayStops } from '../runaway.js';

const leak = `"...soup's warm." She doesn't move yet. "Don't get the wrong idea. I'm just cold." <｜begin▁of▁sentence｜>\n<user name="Dogu">\nDogu gets up and gets her a bowl\n</user>`;
test('runaway: cuts a leaked DeepSeek BOS token and the user turn after it', () => {
  assert.equal(cutRunaway(leak, 'Dogu'), `"...soup's warm." She doesn't move yet. "Don't get the wrong idea. I'm just cold."`);
});
test('runaway: cuts copied prompt tags, ChatML tokens and "User:" lines', () => {
  assert.equal(cutRunaway('Fine. <user name="Dogu">\nhi', 'Dogu'), 'Fine.');
  assert.equal(cutRunaway('Fine.<|im_end|>\n<|im_start|>user', 'Dogu'), 'Fine.');
  assert.equal(cutRunaway('Fine.\n\n**Dogu:** I sit.', 'Dogu'), 'Fine.');
  assert.equal(cutRunaway('Fine.\nDogu: I sit.', 'Dogu'), 'Fine.');
});
test('runaway: leaves ordinary text alone (angle brackets, names mid-line)', () => {
  const ok = 'She writes <3 on the frost and says Dogu: was that his name?';
  assert.equal(cutRunaway(ok, 'Dogu'), ok);
});
test('runaway: stop list fits four slots, user line first', () => {
  const s = runawayStops('Dogu', ['Bruen', 'Amara']);
  assert.equal(s.length, 4); assert.equal(s[0], '\nDogu:'); assert.ok(s.includes('<｜begin▁of▁sentence｜>'));
});

test('story: "Narration:" / "Narrator:" labels are stripped from every paragraph', async () => {
  const { cleanPassage } = await import('../story.js');
  assert.equal(cleanPassage('Narration: Rain on the mill.\n\nAmara Shadowscale: "Well."\n\n**Narrator:** A boot scrapes.', 'Dogu'),
    'Rain on the mill.\n\nAmara Shadowscale: "Well."\n\nA boot scrapes.');
});
