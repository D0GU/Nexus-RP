// Story passage parsing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitStory, joinStory, beatsOf } from '../storyformat.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'nexus-story-'));
process.env.NEXUS_DATA = dir; process.env.NEXUS_CONFIG = dir; process.env.NEXUS_DB = path.join(dir, 't.sqlite');
const { breakBeats, looksLikeName } = await import('../story.js');

const passage = `Rain hammered the tin roof of the forge.

Bruen: He didn't look up from the anvil. "Shut the door. You're letting the wet in."

Amara Shadowscale: She leaned in the frame anyway. "Make me, old man."

A dog barked somewhere down the lane.

Old Tam: "Ferry's late," the old man said to nobody.

Note: this should stay narration`;

test('splitStory finds named beats, keeps narration, matches first names', () => {
  const s = splitStory(passage, ['Bruen Stonepike', 'Amara Shadowscale']);
  assert.deepEqual(s.map((x) => x.speaker), [null, 'Bruen Stonepike', 'Amara Shadowscale', null, 'Old Tam', null]);
  assert.match(s[1].text, /^He didn't look up/);
});

test('loose=false ignores unknown labels', () => {
  const s = splitStory(passage, ['Bruen Stonepike'], { loose: false });
  assert.equal(s[4].speaker, null);
});

test('joinStory round-trips and beatsOf collects one speaker', () => {
  const s = splitStory(passage, ['Bruen Stonepike', 'Amara Shadowscale']);
  assert.equal(splitStory(joinStory(s), ['Bruen Stonepike', 'Amara Shadowscale']).length, s.length);
  assert.deepEqual(beatsOf([passage, passage], 'Bruen Stonepike', ['Bruen Stonepike']).length, 2);
});

test('bold names from markdown-happy models still count', () => {
  const s = splitStory('**Amara:** "Hm."', ['Amara Shadowscale']);
  assert.equal(s[0].speaker, 'Amara Shadowscale');
  assert.equal(s[0].text, '"Hm."');
});

test('breakBeats moves a run-on beat into its own paragraph', () => {
  const out = breakBeats('It was old work. Bruen Stonepike: He did not touch it. "Where?"', ['Bruen Stonepike', 'Amara Shadowscale']);
  assert.equal(out, 'It was old work.\n\nBruen Stonepike: He did not touch it. "Where?"');
  assert.equal(breakBeats('He said Amara: no.', ['Amara Shadowscale']), 'He said Amara: no.');
});
test('looksLikeName: names yes, roles no', () => {
  for (const n of ['The Widow', 'Old Tam', 'Mira', 'Captain Vey']) assert.ok(looksLikeName(n), n);
  for (const n of ['The guard', 'A voice', 'Guard', 'Crowd', 'Vendor']) assert.ok(!looksLikeName(n), n);
});
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
