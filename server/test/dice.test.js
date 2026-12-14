import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitRoll, parseDice, rollDice, rollText } from '../dice.js';

const seq = (...vals) => { let i = 0; return () => vals[i++ % vals.length]; };

test('splitRoll: expression vs label', () => {
  assert.deepEqual(splitRoll('2d6+1 lockpicking'), { expr: '2d6+1', label: 'lockpicking' });
  assert.deepEqual(splitRoll('2d6 + 3 for the door'), { expr: '2d6+3', label: 'the door' });
  assert.deepEqual(splitRoll('2d6 3 goblins'), { expr: '2d6', label: '3 goblins' });
  assert.deepEqual(splitRoll('d20'), { expr: 'd20', label: '' });
  assert.deepEqual(splitRoll('stealth'), { expr: '', label: 'stealth' });
});

test('rollDice: sums, keep highest/lowest, flat modifiers, minus', () => {
  let r = rollDice('2d6+1', seq(4, 3));
  assert.equal(r.total, 8); assert.equal(r.expr, '2d6+1'); assert.equal(r.detail, '[4, 3] + 1');
  r = rollDice('4d6kh3', seq(1, 5, 3, 6));
  assert.equal(r.total, 14); assert.equal(r.detail, '[~~1~~, 5, 3, 6]');
  r = rollDice('2d20kl1', seq(17, 4));
  assert.equal(r.total, 4);
  r = rollDice('d20-2', seq(10));
  assert.equal(r.total, 8); assert.equal(r.expr, '1d20-2');
  r = rollDice('d%', seq(42));
  assert.equal(r.total, 42); assert.equal(r.expr, '1d100');
  r = rollDice('3d8 + 1d4 - 1', seq(2, 3, 4, 1));
  assert.equal(r.total, 9);
});

test('rollDice: real randomness stays in range', () => {
  for (let i = 0; i < 200; i++) { const t = rollDice('3d6').total; assert.ok(t >= 3 && t <= 18); }
});

test('parseDice: clear errors', () => {
  assert.throws(() => parseDice(''), /Give dice/);
  assert.throws(() => parseDice('2x6'), /isn't dice/);
  assert.throws(() => parseDice('500d6'), /between 1 and 100 dice/);
  assert.throws(() => parseDice('2d1'), /2 to 1000 sides/);
  assert.throws(() => parseDice('2d6kh3'), /Keep between 1 and 2/);
  assert.throws(() => parseDice('5'), /at least one die/);
});

test('rollText: the line the model reads', () => {
  assert.equal(rollText('Dogu', rollDice('2d6+1', seq(4, 3)), 'lockpicking'), 'Dogu rolls 2d6+1 for lockpicking: 4 + 3 + 1 = 8.');
  assert.equal(rollText('Dogu', rollDice('4d6kh3', seq(1, 5, 3, 6))), 'Dogu rolls 4d6kh3: 5 + 3 + 6 = 14.');
  assert.equal(rollText('Kiki', rollDice('d20-2', seq(10))), 'Kiki rolls 1d20-2: 10 − 2 = 8.');
});
