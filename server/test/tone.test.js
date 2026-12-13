import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTone, toneBlock, toneReminder, checkDue, toneLabel } from '../tone.js';

test('tone: normalise drops junk, defaults to firm, null when empty', () => {
  assert.equal(normalizeTone({}), null);
  assert.equal(normalizeTone({ preset: 'nope' }), null);
  assert.deepEqual(normalizeTone({ preset: 'comedic' }), { preset: 'comedic', custom: '', strength: 'firm' });
  assert.deepEqual(normalizeTone({ custom: ' silly  ', strength: 'strict' }), { preset: '', custom: 'silly', strength: 'strict' });
});
test('tone: block has the label, concrete rules, extras and a drift note', () => {
  const b = toneBlock({ preset: 'comedic', custom: 'the Amazons are proud but hapless' }, 'lingers on the wound', 'story');
  assert.match(b, /^Tone of this story: Comedic & light-hearted\./);
  assert.match(b, /banter/); assert.match(b, /Also: the Amazons are proud but hapless\./);
  assert.match(b, /Keep to this tone in every reply/); assert.match(b, /drifted off tone \(lingers on the wound\)/);
  assert.doesNotMatch(toneBlock({ preset: 'cozy', strength: 'gentle' }), /Keep to this tone/);
});
test('tone: reminder only when firm or strict', () => {
  assert.equal(toneReminder({ preset: 'cozy', strength: 'gentle' }), '');
  assert.equal(toneReminder({ preset: 'comedic', custom: 'slapstick' }), 'Remember the tone: Comedic & light-hearted; slapstick.');
  assert.equal(toneLabel({ custom: 'whimsical' }), 'whimsical');
});
test('tone: checks every reply when strict, every third when firm, never when gentle', () => {
  assert.equal(checkDue({ preset: 'comedic', strength: 'strict' }, 0), true);
  assert.equal(checkDue({ preset: 'comedic', strength: 'firm' }, 0), false);
  assert.equal(checkDue({ preset: 'comedic', strength: 'firm' }, 2), true);
  assert.equal(checkDue({ preset: 'comedic', strength: 'gentle' }, 9), false);
  assert.equal(checkDue(null, 9), false);
});
