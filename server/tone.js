// Chat / story tone: a preset (concrete rules, like the voice sliders) plus the user's own words,
// at three strengths. Firm and strict also check replies on the cheap helper model; a drift note
// steers the next reply back, and strict regenerates a reply that is clearly off tone (once).
import { complete, parseJson } from './openrouter.js';
import { one, run, J, migrate } from './db.js';

migrate((d) => { try { d.exec("ALTER TABLE worlds ADD COLUMN tone TEXT NOT NULL DEFAULT ''"); } catch { /* already there */ } });

export const TONES = {
  comedic: { label: 'Comedic & light-hearted', rules: 'Find the funny side of every beat: banter, misunderstandings, plans that go sideways, absurd details, good comic timing. Characters tease, bicker and laugh, including at themselves. Stakes stay low; danger turns out ridiculous or is over fast. No gore, cruelty, despair or long brooding.' },
  cozy: { label: 'Cozy & warm', rules: 'Small comforts, kindness, food, weather and friendship. Conflicts are gentle and get resolved. Unhurried pace, warm sensory detail, nothing truly dangerous.' },
  adventure: { label: 'Adventurous & upbeat', rules: 'Momentum, discovery and wonder. Danger is real but fun; daring escapes, clever tricks, characters who are brave and quick with a quip. Keep things moving.' },
  romance: { label: 'Romantic', rules: 'Attraction and tension: small gestures, lingering looks, warm teasing, what is almost said. Feelings matter more than plot; let moments breathe.' },
  mystery: { label: 'Mysterious', rules: 'Clues, secrets and questions. Things are not what they seem; characters hold something back. End beats on a small hook.' },
  tense: { label: 'Tense thriller', rules: 'Pressure and suspicion. Time runs short, trust is thin, consequences are real. Short, sharp sentences when things move.' },
  dark: { label: 'Dark & grim', rules: 'Hard choices with a cost. Danger and violence carry weight and do not reset. Humour is dry and rare.' },
  epic: { label: 'Epic & heroic', rules: 'High stakes, grand places, oaths and courage. Vivid, sweeping description and earned moments of triumph.' },
  slice: { label: 'Slice of life', rules: 'Everyday moments, routines, chatter and small problems. Grounded and low-key; no sudden plot twists.' },
};
export const STRENGTHS = ['gentle', 'firm', 'strict'];
const CHECK_EVERY = { gentle: 0, firm: 3, strict: 1 };

const s = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** { preset, custom, strength } with junk removed; null when no tone is set. */
export function normalizeTone(t) {
  if (!t || typeof t !== 'object') return null;
  const preset = TONES[t.preset] ? t.preset : '';
  const custom = s(t.custom, 400);
  if (!preset && !custom) return null;
  return { preset, custom, strength: STRENGTHS.includes(t.strength) ? t.strength : 'firm' };
}

export const toneLabel = (t) => [t?.preset ? TONES[t.preset].label : '', t?.custom].filter(Boolean).join('; ');

/** The tone block (near the end of the prompt), with a drift note when the last check found one. */
export function toneBlock(t, drift = '', kind = 'roleplay') {
  t = normalizeTone(t);
  if (!t) return '';
  const parts = [`Tone of this ${kind}: ${t.preset ? TONES[t.preset].label : t.custom}.`];
  if (t.preset) parts.push(TONES[t.preset].rules);
  if (t.preset && t.custom) parts.push(`Also: ${t.custom}.`.replace(/\.\.$/, '.'));
  if (t.strength !== 'gentle') parts.push('Keep to this tone in every reply, whatever happens in the story; if events pull the other way, play them in this tone.');
  if (drift) parts.push(`The last reply drifted off tone (${drift}); steer back now.`);
  return parts.join(' ');
}

/** One line for the very end of the prompt (firm / strict only). */
export function toneReminder(t) {
  t = normalizeTone(t);
  if (!t || t.strength === 'gentle') return '';
  return `Remember the tone: ${toneLabel(t)}.`;
}

/** Is a check due for this reply? n = replies since the last check. */
export function checkDue(t, n) {
  t = normalizeTone(t);
  const every = t ? CHECK_EVERY[t.strength] : 0;
  return every > 0 && n + 1 >= every;
}

/** Rate one reply against the tone (cheap helper model). → { score 1-5, drift } */
export async function checkTone({ model, chatId, text, tone }) {
  const t = normalizeTone(tone);
  const r = await complete({
    model, temperature: 0.1, maxTokens: 80, json: true,
    messages: [
      { role: 'system', content: 'You check whether a roleplay passage fits the tone the user asked for. Reply only with JSON: {"score": 1-5, "drift": "..."}. 5 = clearly in tone, 3 = neutral or mixed, 1 = the opposite. drift: when score < 4, at most 12 words naming what pulls it off tone; else "".' },
      { role: 'user', content: `Wanted tone: ${toneLabel(t)}.${t.preset ? ` (${TONES[t.preset].rules})` : ''}\n\nPassage:\n${String(text || '').slice(0, 2400)}` },
    ],
  }, { chatId, kind: 'tone-check' });
  const j = parseJson(r.text) || {};
  const score = Math.max(1, Math.min(5, Math.round(Number(j.score) || 3)));
  return { score, drift: score < 4 ? s(j.drift, 120) : '', cost: r.cost };
}

/** Read-modify-write a chat's scene in one synchronous step (other jobs write it too). */
export function patchScene(chatId, fn) {
  const scene = J(one('SELECT scene FROM chats WHERE id = ?', chatId)?.scene, {});
  fn(scene);
  run('UPDATE chats SET scene = ? WHERE id = ?', JSON.stringify(scene), chatId);
  return scene;
}

/**
 * After a reply: count it, and when a check is due rate it. Returns the check result or null.
 * The drift note is kept for the next prompt; the score goes on the message.
 */
export async function afterReplyTone({ chatId, messageId, model }) {
  const scene = J(one('SELECT scene FROM chats WHERE id = ?', chatId)?.scene, {});
  const tone = normalizeTone(scene.tone);
  if (!tone) return null;
  if (!checkDue(tone, scene.toneSince || 0)) { patchScene(chatId, (sc) => { sc.toneSince = (sc.toneSince || 0) + 1; }); return null; }
  const msg = one('SELECT content FROM messages WHERE id = ?', messageId);
  if (!msg) return null;
  const r = await checkTone({ model, chatId, text: msg.content, tone });
  patchScene(chatId, (sc) => { sc.toneSince = 0; sc.toneDrift = r.drift; sc.toneLast = { score: r.score, drift: r.drift, at: Date.now() }; });
  const meta = J(one('SELECT meta FROM messages WHERE id = ?', messageId)?.meta, {});
  meta.tone = { score: r.score, drift: r.drift };
  run('UPDATE messages SET meta = ? WHERE id = ?', JSON.stringify(meta), messageId);
  return r;
}
