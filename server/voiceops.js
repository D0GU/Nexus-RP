// Voice jobs: draft a voice profile + line bank from the card or a reference, forge a character from an
// idea, and the test bench.
import { BODY_RULE } from './content.js';
import { q, one, run, now, tx, J } from './db.js';
import { complete, parseJson, readSecrets } from './openrouter.js';
import { genSettings } from './generate.js';
import { normalizeProfile, DEFAULT_PROFILE } from './voice/profile.js';
import { compileVoiceBrief } from './voice/bands.js';
import { applyDialect } from './voice/dialect.js';
import { features } from './voice/meter.js';
import { pickLines, formatLines } from './voice/linebank.js';
import { pickPassages } from './importers/refpick.js';
import { macros, NARRATION } from './prompt.js';

const SLIDERS = ['formality', 'wordiness', 'warmth', 'bluntness', 'humour', 'openness', 'vocabulary', 'profanity'];
const helper = () => genSettings().helperModel || genSettings().defaultModel;

const PROFILE_SCHEMA = `{
  "summary": "1-3 sentences: how they talk, positive phrasing (what their speech IS)",
  "diction": "word choice: the kind of words they reach for, slang, register",
  "contractions": 0-4 (0 never, 1 rarely, 2 sometimes, 3 usually, 4 always),
  "fillers": ["discourse markers they actually use, 0-3 items"],
  "signatures": [{"phrase": "a catchphrase they really have", "cooldown": 5}],   // 0-2 items, empty if none
  "never": ["words/phrases this person would never say"],                      // 0-6 items
  "always": ["words they reach for when natural"],                             // 0-6 items
  "dialect": {"name": "", "note": "", "strength": 0-100, "rules": [{"from": "regex", "to": "replacement"}]},  // rules only for spelling dialects (e.g. \\\\b(\\\\w+)ing\\\\b -> $1in'), else empty
  "sliders": {${SLIDERS.map((s) => `"${s}": 0-100`).join(', ')}},
  "notes": "anything else about how they talk (when they go quiet, what makes them swear, etc.)"
}`;

const SLIDER_HELP = 'Slider meanings: formality casual->formal, wordiness terse->rambling, warmth cold->affectionate, bluntness hedging->blunt, humour earnest->jokey, openness guarded->emotionally open, vocabulary plain->ornate, profanity never swears->swears constantly. 50 = average person.';

const LINE_RULES = `Lines: 8-12 short example lines of the character SPEAKING (dialogue only, in double quotes, an *action* is allowed but optional), each from a DIFFERENT everyday situation and mood. Plain, natural speech; no catchphrase in more than one line; no recurring props; no lines about {{user}} specifically; nothing that reveals secrets. Each: {"text": "\\"...\\"", "moods": ["1-3 mood words"], "situation": "a few words"}.`;

function cardText(c) {
  return [`Name: ${c.name}`, c.description && `Description: ${c.description}`, c.personality && `Personality: ${c.personality}`,
    c.scenario && `Scenario: ${c.scenario}`, c.first_mes && `First message: ${c.first_mes}`, c.mes_example && `Example dialogue: ${c.mes_example}`]
    .filter(Boolean).join('\n\n').slice(0, 16000);
}

function cleanLines(arr) {
  return (Array.isArray(arr) ? arr : []).map((l) => ({
    text: String(l?.text || l || '').trim().slice(0, 400),
    moods: (Array.isArray(l?.moods) ? l.moods : []).map((m) => String(m).toLowerCase().trim()).filter(Boolean).slice(0, 4),
    situation: String(l?.situation || '').trim().slice(0, 120),
  })).filter((l) => l.text.length > 2).slice(0, 16);
}

function saveLines(characterId, lines, source, { replaceSources = [] } = {}) {
  tx(() => {
    for (const s of replaceSources) run('DELETE FROM lines WHERE character_id = ? AND source = ?', characterId, s);
    for (const l of lines) run('INSERT INTO lines(character_id, text, moods, situation, source, created) VALUES(?,?,?,?,?,?)', characterId, l.text, JSON.stringify(l.moods), l.situation, source, now());
  });
}

/** Draft a voice from the card, or from a reference text when given. Saves profile + lines. */
export async function draftVoice(characterId, { reference = '', referenceName = '' } = {}) {
  const c = one('SELECT * FROM characters WHERE id = ?', characterId);
  if (!c) throw new Error('character not found');
  // no key yet: leave the status empty so the draft runs once a key is saved and the card is touched
  if (!readSecrets().openrouter_key) throw new Error('No OpenRouter key saved yet (Settings → Models & cost).');
  run("UPDATE characters SET voice_status = 'drafting', updated = ? WHERE id = ?", now(), c.id);
  try {
    let refBlock = '';
    if (reference.trim()) {
      const aliases = c.name.split(/\s+/).filter((w) => w.length > 2);
      const pick = pickPassages(reference, c.name, { aliases, maxChars: 22000 });
      refBlock = `REFERENCE (${referenceName || 'text'}): passages showing how ${c.name} talks. Base the voice on THIS, the card only fills gaps.\n<<<REF\n${pick.passages.join('\n\n')}\nREF>>>`;
    }
    const r = await complete({
      model: helper(), temperature: 0.5, maxTokens: 2600, json: true,
      messages: [
        { role: 'system', content: `You are a dialogue coach who captures how a fictional character TALKS, as a precise voice profile plus example lines. Describe speech patterns as concrete habits (sentence length, contractions, word choice), not personality adjectives. ${SLIDER_HELP} Return only JSON.` },
        { role: 'user', content: `${refBlock ? refBlock + '\n\n' : ''}CHARACTER CARD:\n${cardText(c)}\n\nReturn JSON:\n{"profile": ${PROFILE_SCHEMA},\n "lines": [ ... ]}\n\n${LINE_RULES.replace(/\{\{user\}\}/g, 'the user')}` },
      ],
    }, { kind: reference ? 'voice-reference' : 'voice-draft' });
    const j = parseJson(r.text);
    if (!j?.profile) throw new Error('The model did not return a usable voice profile. Try again or pick another helper model.');
    const profile = normalizeProfile(j.profile);
    const lines = cleanLines(j.lines);
    tx(() => {
      run("UPDATE characters SET voice = ?, voice_source = ?, voice_status = 'ready', updated = ? WHERE id = ?",
        JSON.stringify(profile), reference ? `reference: ${referenceName || 'pasted text'}` : 'card', now(), c.id);
    });
    saveLines(c.id, lines, reference ? 'reference' : 'auto', { replaceSources: ['auto', 'reference'] });
    return { profile, lines: lines.length, cost: r.cost };
  } catch (e) {
    run("UPDATE characters SET voice_status = 'error', updated = ? WHERE id = ?", now(), c.id);
    throw e;
  }
}

/** Persona voices: same extraction, saved on the persona. */
export async function draftPersonaVoice(personaId, { reference = '' } = {}) {
  const p = one('SELECT * FROM personas WHERE id = ?', personaId);
  if (!p) throw new Error('persona not found');
  const r = await complete({
    model: helper(), temperature: 0.5, maxTokens: 2000, json: true,
    messages: [
      { role: 'system', content: `You capture how a person TALKS as a voice profile plus example lines. Concrete habits, not adjectives. ${SLIDER_HELP} Return only JSON.` },
      { role: 'user', content: `PERSONA: ${p.name}\n${p.description}\n${reference ? `\nSAMPLES OF HOW THEY WRITE/TALK:\n${reference.slice(0, 20000)}\n` : ''}\nReturn JSON {"profile": ${PROFILE_SCHEMA}, "lines": [...]}\n${LINE_RULES.replace(/\{\{user\}\}/g, 'the other character')}` },
    ],
  }, { kind: 'voice-persona' });
  const j = parseJson(r.text);
  if (!j?.profile) throw new Error('No usable profile came back.');
  const profile = normalizeProfile(j.profile);
  run('UPDATE personas SET voice = ?, updated = ? WHERE id = ?', JSON.stringify(profile), now(), p.id);
  run("DELETE FROM lines WHERE persona_id = ? AND source IN ('auto','reference')", p.id);
  for (const l of cleanLines(j.lines)) run('INSERT INTO lines(persona_id, text, moods, situation, source, created) VALUES(?,?,?,?,?,?)', p.id, l.text, JSON.stringify(l.moods), l.situation, reference ? 'reference' : 'auto', now());
  return { profile };
}

/** Forge: a short idea -> full card + voice profile + starter lines. Returns the new character id. */
export async function forgeCharacter(idea, { name = '', explicit = false, world = null } = {}) {
  const r = await complete({
    model: helper(), temperature: 0.9, maxTokens: 4000, json: true,
    messages: [
      { role: 'system', content: `You design roleplay characters (SillyTavern cards). Write plainly and specifically; give the character wants, fears and a situation rather than a list of quirks. No mandated pet names, props in every scene or hardcoded tics. The greeting puts the character in an ordinary moment and leaves the next move to {{user}} (sandbox, no quest hooks). Use {{user}} for the user. ${explicit ? `Adult content is allowed. ${BODY_RULE}` : 'Keep it non-explicit.'} ${SLIDER_HELP} Return only JSON.` },
      { role: 'user', content: `Idea: ${idea}${name ? `\nName: ${name}` : ''}${world ? `\nWorld: ${world.name}${world.theme ? ` (${world.theme})` : ''}. ${world.description || ''}\nThe character, their name, background and greeting must belong to this world.` : ''}\n\nReturn JSON:\n{"card": {"name": "", "description": "appearance + background + what they want, 150-350 words", "personality": "1-3 sentences", "scenario": "the situation, 1-3 sentences, direction is {{user}}'s", "first_mes": "greeting, 80-200 words, *actions* in asterisks and \\"speech\\" in quotes", "alternate_greetings": ["a different scene, same format", "another"], "cast_note": "what a stranger sees at first sight, 1-2 sentences", "tags": ["3-6 tags"]},\n "profile": ${PROFILE_SCHEMA},\n "lines": [...]}\n${LINE_RULES}` },
    ],
  }, { kind: 'forge' });
  const j = parseJson(r.text);
  const card = j?.card;
  if (!card?.name) throw new Error('The forge did not return a usable card. Try again.');
  const profile = normalizeProfile(j.profile || {});
  const res = run(`INSERT INTO characters(name, description, personality, scenario, first_mes, alt_greetings, cast_note, tags, creator, voice, voice_source, voice_status, created, updated)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, String(card.name).slice(0, 120), String(card.description || ''), String(card.personality || ''), String(card.scenario || ''),
  String(card.first_mes || ''), JSON.stringify((card.alternate_greetings || []).map(String).slice(0, 6)), String(card.cast_note || ''),
  JSON.stringify((card.tags || []).map(String).slice(0, 10)), 'Nexus forge', JSON.stringify(profile), 'forge', 'ready', now(), now());
  const id = Number(res.lastInsertRowid);
  saveLines(id, cleanLines(j.lines), 'auto');
  return { id, cost: r.cost };
}

/** Test bench: how would NAME say this, with this (unsaved) profile? */
export async function testVoice(characterId, { profile, situation, model, narration = 'asterisk' }) {
  const c = one('SELECT * FROM characters WHERE id = ?', characterId);
  if (!c) throw new Error('character not found');
  const p = normalizeProfile(profile || J(c.voice, {}));
  const lines = q('SELECT * FROM lines WHERE character_id = ?', c.id).map((l) => ({ ...l, moods: J(l.moods, []) }));
  const chosen = pickLines(lines, { query: situation, k: 4 });
  const names = { char: c.name, user: 'User' };
  const g = genSettings();
  const usedModel = model || c.model || g.defaultModel;
  const r = await complete({
    model: usedModel, temperature: g.temperature, maxTokens: 400, reasoning: g.reasoning,
    messages: [
      { role: 'system', content: `You are ${c.name}. ${macros(NARRATION[narration] || NARRATION.asterisk, names)}\n\n<character name="${c.name}">\n${macros(c.description, names).slice(0, 6000)}\n${c.personality ? 'Personality: ' + macros(c.personality, names) : ''}\n</character>` },
      { role: 'user', content: `Situation: ${situation}\n\nWrite ${c.name}'s reply: a short paragraph, mostly what they say.\n\n<reply_notes>\n<voice name="${c.name}">\n${compileVoiceBrief(p, { name: c.name })}\n${p.never.length ? `${c.name} never says: ${p.never.map((x) => `"${x}"`).join(', ')}.\n` : ''}${chosen.length ? formatLines(chosen, c.name) : ''}\n</voice>\n</reply_notes>` },
    ],
  }, { kind: 'test-bench' });
  let text = r.text.trim().replace(new RegExp(`^${c.name}\\s*:\\s*`, 'i'), '');
  if (p.dialect?.rules?.length) text = applyDialect(text, p.dialect, { seed: situation }).text;
  return { text, model: usedModel, cost: r.cost, features: features(text) };
}

export { DEFAULT_PROFILE, SLIDERS };
