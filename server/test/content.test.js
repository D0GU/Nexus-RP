import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentRule, contentNow, contentMode, isLewdScene, BODY_RULE } from '../content.js';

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

test('content: explicit rule covers bodies and lewd touching, not only sex', () => {
  const r = contentRule('explicit');
  assert.match(r, /Bodies: Describe adult women frankly and sexually/); assert.match(r, /Touching: any lewd moment/);
  assert.match(BODY_RULE, /nipples pressing through cloth/);
});
test('content: lewd moments short of sex get the reminder too', () => {
  const t = ['She sits on his lap.', 'His hands wander over her hips and he squeezes her ass while they kiss.'];
  assert.equal(isLewdScene(t), true);
  assert.match(contentNow('explicit', t), /This moment is sexual/);
  assert.equal(isLewdScene(['She pours the tea and sits by the window.']), false);
});
