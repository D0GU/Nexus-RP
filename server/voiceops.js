// Voice jobs: draft a voice profile + line bank from the card or a reference, forge a character from an
// idea, and the test bench.
import { BODY_RULE } from './content.js';
import { q, one, run, now, tx, J } from './db.js';
import { complete, parseJson, readSecrets } from './openrouter.js';
import { genSettings } from './generate.js';
import { normalizeProfile, DEFAULT_PROFILE } from './voice/profile.js';
import { compileVoiceBrief } from './voice/bands.js';
import { applyDialect } from './voice/dialect.js';
import { features, meter } from './voice/meter.js';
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

// ---------------------------------------------------------------- voice advisor
// The user asks for a change ("drier, swears when cornered") or a diagnosis ("why does she sound flat?").
// The advisor sees the card, the voice (including unsaved edits), the example lines and how the character
// actually sounded lately (last replies + the voice meter), and proposes a revised profile plus line-bank
// changes. Nothing is saved here: applyVoice() does that, and the client keeps the inverse for Undo.

/** The model's profile laid over the current one, so anything it leaves out keeps its current value. */
export function mergeProfile(base, proposed) {
  const b = normalizeProfile(base);
  if (!proposed || typeof proposed !== 'object') return null;
  return normalizeProfile({ ...b, ...proposed, sliders: { ...b.sliders, ...(proposed.sliders || {}) }, dialect: { ...b.dialect, ...(proposed.dialect || {}) },
    echo: proposed.echo || b.echo });
}

export async function adviseVoice(characterId, { profile = null, request = '', history = [] } = {}) {
  const c = one('SELECT * FROM characters WHERE id = ?', characterId);
  if (!c) throw new Error('character not found');
  if (!request.trim()) throw new Error('Tell the advisor what to change or ask it something.');
  const p = normalizeProfile(profile || J(c.voice, {}));
  const lines = q('SELECT id, text, moods, situation, source FROM lines WHERE character_id = ? ORDER BY id DESC LIMIT 40', c.id);
  const recent = q("SELECT content FROM messages WHERE character_id = ? AND role = 'char' AND hidden = 0 ORDER BY id DESC LIMIT 6", c.id).map((r) => r.content).reverse();
  let diag = 'No chat replies from this character yet.';
  if (recent.length) {
    const m = recent.length >= 2 ? meter(recent, p) : null;
    diag = `HOW ${c.name.toUpperCase()} ACTUALLY SOUNDED IN RECENT REPLIES (newest last):\n${recent.map((t, i) => `[${i + 1}] ${t.slice(0, 700)}`).join('\n')}`;
    if (m && m.score != null) {
      diag += `\n\nVOICE METER on those replies: ${m.score}% of measurable features inside the profile's targets.`;
      if (m.out?.length) diag += `\nOut of range: ${m.out.map((o) => `${o.label} ${typeof o.value === 'number' ? Math.round(o.value * 100) / 100 : o.value} (target ${o.target.join('-')}, running ${o.direction})`).join('; ')}.`;
      if (m.signatureOveruse?.length) diag += `\nOverused signature phrases: ${m.signatureOveruse.map((s) => `"${s.phrase}" x${s.count}`).join(', ')}.`;
      if (m.neverHits?.length) diag += `\nNever-says that slipped through: ${m.neverHits.map((s) => `"${s.phrase}" x${s.count}`).join(', ')}.`;
    }
  }
  const convo = (Array.isArray(history) ? history : []).slice(-6).map((t) => `${t.role === 'assistant' ? 'Advisor' : 'User'}: ${String(t.content || '').slice(0, 800)}`).join('\n');
  const r = await complete({
    model: helper(), temperature: 0.4, maxTokens: 3000, json: true,
    messages: [
      { role: 'system', content: `You are the voice advisor in a roleplay app: a dialogue coach who tunes how a fictional character TALKS. A voice is a structured profile that becomes instructions for the model that writes the character. The user asks for a change or asks a question. For a change, change only what the request needs and keep every other field exactly as it is. For a question, answer it from the evidence (the card, the profile, recent replies, the meter) and propose a fix only if one is clearly needed. Describe speech as concrete habits (sentence length, contractions, word choice, what they leave unsaid), never as personality adjectives. Personality stays in the card; the voice is how it sounds. ${SLIDER_HELP} New example lines must sound like the NEW voice, each from a different everyday situation. Return only JSON.` },
      { role: 'user', content: `CHARACTER CARD:\n${cardText(c)}\n\nCURRENT VOICE PROFILE:\n${JSON.stringify(p, null, 1)}\n\nEXAMPLE LINES (id: text [moods; situation]):\n${lines.map((l) => `${l.id}: ${l.text} [${J(l.moods, []).join(', ')}; ${l.situation}]`).join('\n') || '(none)'}\n\n${diag}${convo ? `\n\nEARLIER IN THIS CONVERSATION:\n${convo}` : ''}\n\nREQUEST: ${request.trim().slice(0, 2000)}\n\nReturn JSON:\n{"reply": "2-4 plain sentences to the user: what you changed and why, or the answer",\n "changes": ["one short line per change, e.g. \\"Warmth 70 → 45: she keeps people at arm's length\\""],\n "profile": the FULL revised profile in this schema, or null if nothing should change: ${PROFILE_SCHEMA},\n "add_lines": [0-6 new example lines in the new voice, ${LINE_RULES.replace(/^Lines: [^.]*\.\s*/, '').replace(/\{\{user\}\}/g, 'the user')}],\n "remove_line_ids": [ids of existing example lines that clash with the new voice],\n "test_situation": "one everyday situation in a sentence that would show the difference"}` },
    ],
  }, { kind: 'voice-advisor' });
  const j = parseJson(r.text);
  if (!j || typeof j !== 'object') throw new Error('The advisor did not return a usable answer. Try again or pick another helper model.');
  const revised = mergeProfile(p, j.profile);
  const changed = revised && JSON.stringify(revised) !== JSON.stringify(p) ? revised : null;
  const ids = new Set(lines.map((l) => l.id));
  const removeLines = (Array.isArray(j.remove_line_ids) ? j.remove_line_ids : []).map(Number).filter((id) => ids.has(id)).map((id) => ({ id, text: lines.find((l) => l.id === id).text }));
  return {
    reply: String(j.reply || '').trim().slice(0, 2000) || (changed ? 'Here is a revised voice.' : 'No change needed.'),
    changes: (Array.isArray(j.changes) ? j.changes : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 14),
    based: p, profile: changed, addLines: cleanLines(j.add_lines).slice(0, 6), removeLines,
    testSituation: String(j.test_situation || '').trim().slice(0, 300), cost: r.cost, model: helper(),
  };
}

/**
 * Save an advisor proposal (or undo one): profile, lines to add, lines to remove, in one transaction.
 * Returns the inverse, so applying `undo` restores the voice and line bank as they were.
 */
export function applyVoice(characterId, { profile = null, addLines = [], removeLineIds = [], source = 'advisor' } = {}) {
  const c = one('SELECT * FROM characters WHERE id = ?', characterId);
  if (!c) throw new Error('character not found');
  return tx(() => {
    const undo = { profile: null, addLines: [], removeLineIds: [], source: c.voice_source || '' };
    if (profile) {
      undo.profile = normalizeProfile(J(c.voice, {}));
      run("UPDATE characters SET voice = ?, voice_source = ?, voice_status = 'ready', updated = ? WHERE id = ?", JSON.stringify(normalizeProfile(profile)), String(source || 'advisor').slice(0, 120), now(), c.id);
    }
    for (const id of (Array.isArray(removeLineIds) ? removeLineIds : []).map(Number)) {
      const l = one('SELECT * FROM lines WHERE id = ? AND character_id = ?', id, c.id);
      if (!l) continue;
      undo.addLines.push({ text: l.text, moods: J(l.moods, []), situation: l.situation, source: l.source });
      run('DELETE FROM lines WHERE id = ?', l.id);
    }
    for (const l of cleanLines(addLines).map((x, i) => ({ ...x, source: String(addLines[i]?.source || 'advisor').slice(0, 40) }))) {
      const ins = run('INSERT INTO lines(character_id, text, moods, situation, source, created) VALUES(?,?,?,?,?,?)', c.id, l.text, JSON.stringify(l.moods), l.situation, l.source, now());
      undo.removeLineIds.push(Number(ins.lastInsertRowid));
    }
    run('UPDATE characters SET updated = ? WHERE id = ?', now(), c.id);
    return undo;
  });
}

export { DEFAULT_PROFILE, SLIDERS };
