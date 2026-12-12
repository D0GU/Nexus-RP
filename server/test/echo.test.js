import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findEchoes, echoAllowed, RARE_GAP, echoRule } from '../voice/echo.js';
import { normalizeProfile } from '../voice/profile.js';

const user = 'I found a dead courier by the old mill this morning.';
test('echo: parrot question is caught', () => {
  const h = findEchoes('"A dead courier?" She sets the hammer down. "Show me."', user);
  assert.equal(h.length, 1); assert.equal(h[0].text, 'A dead courier?'); assert.equal(h[0].why, 'parrot-question');
});
test('echo: restating a run of the user words is caught, in speech or narration', () => {
  assert.equal(findEchoes('"So you found a dead courier by the old mill." She frowns.', user).length, 1);
  assert.equal(findEchoes('*You found a dead courier by the old mill this morning, and she knows it.*', user).length, 1);
  // narration naming the same thing is not a recap
  assert.deepEqual(findEchoes('*She thinks about the dead courier by the old mill.*', user), []);
  assert.deepEqual(findEchoes('*She lifts the cracked sword off the anvil.*', '*I set the cracked sword on the anvil.*'), []);
});
test('echo: a real answer that shares a word or two is not an echo', () => {
  assert.deepEqual(findEchoes('"Whose colours was he wearing?" She is already reaching for her coat. "The mill road floods at night."', user), []);
  assert.deepEqual(findEchoes('"Morning to you too." She keeps hammering.', user), []);
});
test('echo: one-word repeat question is caught, curly apostrophes match', () => {
  assert.equal(findEchoes('"The mill?"', 'Meet me at the mill.').length, 1);
  assert.equal(findEchoes('"You don’t trust Bruen’s map?"', "I don't trust Bruen's map.").length, 1);
});
test('echo: flat repeats caught, clarifying questions are not', () => {
  assert.equal(findEchoes('"Patrol routes." She says it flat.', "I think someone is selling the guards' patrol routes.").length, 1);
  assert.deepEqual(findEchoes('"Which mill?"', user), []);
  assert.equal(findEchoes('"Bruen\'s map, is it?"', "You don't trust Bruen's map, do you?").length, 1);
});
test('echo: policy gate', () => {
  assert.equal(echoAllowed('never', 999, 0), false);
  assert.equal(echoAllowed('allow', 0, 0.9), true);
  assert.equal(echoAllowed('rare', RARE_GAP - 1, 0), false);
  assert.equal(echoAllowed('rare', RARE_GAP, 0.2), true);
  assert.equal(echoAllowed('rare', RARE_GAP, 0.7), false);
  assert.equal(echoRule('allow', 'Amara', 'Dogu'), '');
  assert.match(echoRule('rare', 'Amara', 'Dogu'), /never repeats or rephrases Dogu/);
});
test('echo: profile default is rare, junk falls back to rare', () => {
  assert.equal(normalizeProfile({}).echo, 'rare');
  assert.equal(normalizeProfile({ echo: 'never' }).echo, 'never');
  assert.equal(normalizeProfile({ echo: 'sometimes' }).echo, 'rare');
});
