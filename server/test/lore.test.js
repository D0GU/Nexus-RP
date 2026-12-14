import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectEntries, timerState, groupsOf } from '../lore.js';

let nextId = 1;
const E = (o) => ({ id: nextId++, keys: '[]', secondary: '[]', logic: 'and_any', content: '', comment: '', constant: 0, enabled: 1, position: 'before_char', depth: 4, ord: 100,
  probability: 100, sticky: 0, cooldown: 0, delay: 0, no_recurse: 0, no_chain: 0, chain_only: 0, grp: '', grp_weight: 100, grp_first: 0, scan: '', recursive: true, ...o,
  keys: JSON.stringify(o.keys || []) });
const ids = (r) => r.picked.map((e) => e.id).sort((a, b) => a - b);
const why = (r, e) => r.picked.find((x) => x.id === e.id)?.why;

test('recursion: an entry\'s text triggers another; both opt-outs and chain-only work', () => {
  const scan = 'We saw a dragon.';
  const dragon = E({ keys: ['dragon'], content: 'Dragons nest on Ember Peak.', scan });
  const peak = E({ keys: ['Ember Peak'], content: 'Ember Peak smokes at dawn.', scan });
  const dawn = E({ keys: ['dawn'], content: 'Dawn bells ring.', scan, chain_only: 1 });
  let r = selectEntries([dragon, peak, dawn], { turn: 4 });
  assert.deepEqual(ids(r), [dragon.id, peak.id, dawn.id]);
  assert.equal(why(r, dragon), 'keyword'); assert.equal(why(r, peak), 'recursion'); assert.equal(why(r, dawn), 'recursion');
  // chain-only never fires from the chat itself
  r = selectEntries([E({ keys: ['dragon'], content: 'x', scan, chain_only: 1 })], { turn: 4 });
  assert.equal(r.picked.length, 0);
  // other entries can't trigger it
  r = selectEntries([dragon, { ...peak, no_recurse: 1 }], { turn: 4 });
  assert.deepEqual(ids(r), [dragon.id]);
  // its text triggers nothing
  r = selectEntries([{ ...dragon, no_chain: 1 }, peak], { turn: 4 });
  assert.deepEqual(ids(r), [dragon.id]);
  // the book turned recursion off
  r = selectEntries([dragon, { ...peak, recursive: false }], { turn: 4 });
  assert.deepEqual(ids(r), [dragon.id]);
  // depth limit
  r = selectEntries([dragon, peak, dawn], { turn: 4, maxRecursion: 1 });
  assert.deepEqual(ids(r), [dragon.id, peak.id]);
});

test('timers: sticky keeps an entry in, cooldown keeps it out, both counted in messages', () => {
  assert.deepEqual(timerState({ sticky: 2, cooldown: 2 }, 4, 4), { stickyLeft: 0, cooldownLeft: 0 }, 'only starts before this turn count');
  assert.deepEqual([5, 6, 7, 8, 9].map((t) => timerState({ sticky: 2, cooldown: 2 }, 4, t)),
    [{ stickyLeft: 2, cooldownLeft: 0 }, { stickyLeft: 1, cooldownLeft: 0 }, { stickyLeft: 0, cooldownLeft: 2 }, { stickyLeft: 0, cooldownLeft: 1 }, { stickyLeft: 0, cooldownLeft: 0 }]);
  const storm = E({ keys: ['storm'], content: 'A storm rolls in.', sticky: 2, cooldown: 2 });
  const starts = new Map([[storm.id, 4]]);
  const at = (turn, scan) => selectEntries([{ ...storm, scan }], { turn, starts });
  assert.equal(why(at(5, 'calm'), storm), 'sticky', 'sticky without the keyword');
  assert.equal(at(6, 'calm').picked[0].stickyLeft, 1);
  assert.equal(at(7, 'the storm again').picked.length, 0, 'cooldown blocks the keyword');
  assert.equal(at(7, 'the storm again').dropped[0].why, 'cooldown');
  assert.equal(why(at(9, 'the storm again'), storm), 'keyword', 'free again');
});

test('delay: an entry waits until the chat has enough messages', () => {
  const late = E({ keys: ['crown'], content: 'The crown is fake.', delay: 6, scan: 'the crown' });
  assert.equal(selectEntries([late], { turn: 5 }).picked.length, 0);
  assert.equal(selectEntries([late], { turn: 5 }).dropped[0].why, 'delay');
  assert.equal(selectEntries([late], { turn: 6 }).picked.length, 1);
});

test('inclusion groups: one per group, "wins its group" first, sticky keeps its place, weights tilt the pick', () => {
  const scan = 'rain and fog';
  const rain = E({ keys: ['rain'], content: 'Rain.', grp: 'Weather', scan });
  const fog = E({ keys: ['fog'], content: 'Fog.', grp: 'weather, mood', scan });
  let r = selectEntries([rain, fog], { turn: 3, seed: 's1' });
  assert.equal(r.picked.length, 1);
  assert.match(r.dropped[0].why, /group/);
  assert.deepEqual(ids(selectEntries([rain, fog], { turn: 3, seed: 's1' })), ids(r), 'same seed, same pick');
  r = selectEntries([rain, { ...fog, grp_first: 1 }], { turn: 3, seed: 's1' });
  assert.deepEqual(ids(r), [fog.id]);
  const stickyRain = { ...rain, sticky: 3 };
  r = selectEntries([stickyRain, { ...fog, grp_first: 1 }], { turn: 5, starts: new Map([[rain.id, 4]]), seed: 's1' });
  assert.deepEqual(ids(r), [rain.id], 'the sticky one stays');
  let heavy = 0;
  for (let i = 0; i < 400; i++) if (selectEntries([{ ...rain, grp_weight: 900 }, { ...fog, grp_weight: 100 }], { turn: 3, seed: `w${i}` }).picked[0].id === rain.id) heavy++;
  assert.ok(heavy > 300 && heavy < 395, `weight 900 vs 100 picked ${heavy}/400`);
  assert.deepEqual(groupsOf({ grp: ' A, b ,,c' }), ['a', 'b', 'c']);
});

test('constants and blocked entries', () => {
  const always = E({ constant: 1, content: 'Always.', cooldown: 5 });
  const r = selectEntries([always], { turn: 9, starts: new Map([[always.id, 7]]) });
  assert.equal(r.picked.length, 0, 'a constant with a cooldown also waits');
  assert.equal(selectEntries([always], { turn: 13, starts: new Map([[always.id, 7]]) }).picked.length, 1);
});
