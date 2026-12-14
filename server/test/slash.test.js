import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSlash, findCommand, matchCommands, findPerson, splitName } from '../../web/src/slashcore.js';

const people = [{ id: 1, name: 'Kiki Delgado' }, { id: 2, name: 'Georgia Mavros' }, { id: 3, name: 'Kiki' }];
const CMDS = [{ name: 'roll', aliases: ['r'], help: 'Roll dice' }, { name: 'regen', aliases: ['retry'], help: 'New version' }, { name: 'mute', help: 'Quiet', when: (x) => x.isGroup }];

test('parseSlash', () => {
  assert.deepEqual(parseSlash('/as Kiki hi there'), { name: 'as', args: 'Kiki hi there' });
  assert.deepEqual(parseSlash('/HELP'), { name: 'help', args: '' });
  assert.deepEqual(parseSlash('/sys line one\nline two'), { name: 'sys', args: 'line one\nline two' });
  assert.equal(parseSlash('//not a command'), null);
  assert.equal(parseSlash('hello /roll'), null);
});

test('findCommand and matchCommands', () => {
  assert.equal(findCommand(CMDS, 'r').name, 'roll');
  assert.equal(findCommand(CMDS, 'nope'), null);
  assert.deepEqual(matchCommands(CMDS, 're', {}).map((c) => c.name), ['regen']);
  assert.deepEqual(matchCommands(CMDS, '', {}).map((c) => c.name), ['roll', 'regen'], 'group-only command hidden');
  assert.deepEqual(matchCommands(CMDS, 'mu', { isGroup: true }).map((c) => c.name), ['mute']);
  assert.deepEqual(matchCommands(CMDS, 'dice', {}).map((c) => c.name), ['roll'], 'help text matches too');
  assert.deepEqual(matchCommands([...CMDS, { name: 'title', help: 'Rename this chat' }], 'r', {}).map((c) => c.name), ['roll', 'regen'], 'one letter: prefix matches only');
});

test('findPerson and splitName', () => {
  assert.equal(findPerson('kiki', people).id, 3, 'exact name beats first name');
  assert.equal(findPerson('geo', people).id, 2);
  assert.equal(findPerson('Delgado', people).id, 1);
  assert.deepEqual(splitName('Kiki Delgado: hello there', people), { who: people[0], rest: 'hello there' });
  assert.deepEqual(splitName('Georgia hands over the map', people), { who: people[1], rest: 'hands over the map' });
  assert.deepEqual(splitName('"Kiki Delgado" waves', people), { who: people[0], rest: 'waves' });
  assert.equal(splitName('nobody here', people).who, null);
});
