import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentRule, contentNow, contentMode } from '../content.js';

test('content: explicit rule names body parts, bans euphemism and fade-out, keeps characters adult', () => {
  const r = contentRule('explicit');
  assert.match(r, /name the body parts plainly/); assert.match(r, /cock, pussy/);
  assert.match(r, /No euphemisms/); assert.match(r, /no fading to black/); assert.match(r, /18 or older/);
});
test('content: fade keeps sex off the page, default adds nothing', () => {
  assert.match(contentRule('fade'), /off the page/);
  assert.equal(contentRule('default'), '');
  assert.equal(contentMode({ content: 'weird' }), 'default');
  assert.equal(contentMode({ content: 'explicit' }), 'explicit');
});
test('content: in-scene reminder only during a sex scene in explicit mode', () => {
  const sexy = ['She pulls him onto the bed.', 'He moans as she wraps her hand around his cock.'];
  assert.match(contentNow('explicit', sexy), /sex scene/);
  assert.equal(contentNow('explicit', ['They share a pot of tea.']), '');
  assert.equal(contentNow('fade', sexy), '');
});
