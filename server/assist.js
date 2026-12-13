// "Help me write": the helper model fills the fields of something new (world, character card, persona,
// lore entry, codex entry, story opening, scene note) from a short request plus what is already written.
import { contentMode, BODY_RULE } from './content.js';
import { q, one, J } from './db.js';
import { complete, parseJson } from './openrouter.js';
import { genSettings, chatRow, personaOf, visibleHistory } from './generate.js';
import { worldOfChat } from './codex.js';

const CARD_STYLE = 'Plain, specific prose; wants, fears and a situation rather than a list of quirks. No mandated pet names or tics.';

export const KINDS = {
  world: {
    what: 'a world (a themed setting that characters and stories live in)',
    fields: {
      name: 'string, 1-4 words, evocative but plain',
      theme: 'string, 2-4 word genre label (e.g. "Grimdark fantasy", "Cozy space opera")',
      description: 'string, 120-250 words of reference notes for a narrator: place and era, technology, magic (or none), who holds power, daily life, tone, and how people talk. No story plot.',
    },
  },
  character: {
    what: 'a roleplay character card (SillyTavern style)',
    fields: {
      name: 'string, the character\'s name',
      description: `string, 150-300 words: appearance, background, what they want right now. ${CARD_STYLE}`,
      personality: 'string, 1-3 sentences',
      scenario: 'string, 1-3 sentences: the situation; the direction belongs to {{user}}',
      first_mes: 'string, greeting of 80-180 words in an ordinary moment, *actions* in asterisks and "speech" in quotes, leaving the next move to {{user}}',
      cast_note: 'string, what a stranger sees at first sight, 1-2 sentences',
      tags: 'array of 3-6 short tags',
    },
  },
  persona: {
    what: "the user's own persona (the character they play)",
    fields: {
      name: 'string',
      description: 'string, 60-150 words in third person: looks, role, situation, what others would notice. Nothing the user\'s character thinks or decides.',
    },
  },
  lore_entry: {
    what: 'a lorebook entry (text that is added to the prompt when one of its keywords comes up)',
    fields: {
      comment: 'string, a short title',
      keys: 'array of 2-6 trigger keywords: the name plus common variants and nicknames, lower case',
      content: 'string, 50-200 words, standalone facts written for the model to read (no "this entry", no second person)',
    },
  },
  codex_entry: {
    what: 'a story codex entry (a person, place, object, concept, faction or event in an ongoing roleplay)',
    fields: {
      kind: 'one of "person", "place", "object", "concept", "faction", "event"',
      name: 'string',
      aliases: 'array of other names (may be empty)',
      summary: 'string, 1-2 sentences, present tense (past tense for events)',
      details: 'string, 2-6 facts, one per line, each starting with "- "',
    },
  },
  story_opening: {
    what: 'the opening situation of a new story',
    fields: { premise: 'string, 1-3 sentences: where and when it starts, what is going on, what is at stake. Leave what {{user}} does open.' },
  },
  scene: {
    what: 'the current scene settings of a roleplay chat',
    fields: {
      mood: 'string, a few words (e.g. "tense, rain on the windows")',
      note: 'string, 1-3 sentences: what is happening right now and who knows what',
    },
  },
};

function worldText(id) {
  const w = id ? one('SELECT * FROM worlds WHERE id = ?', id) : null;
  return w ? `World: ${w.name}${w.theme ? ` (${w.theme})` : ''}.${w.description ? ` ${w.description}` : ''}` : '';
}

/** Background the model should respect, built on the server from ids (never trusting client text for more than hints). */
function contextFor(kind, ctx = {}) {
  const parts = [];
  if (ctx.worldId) parts.push(worldText(Number(ctx.worldId)));
  if (kind === 'world') {
    const names = q('SELECT name, theme FROM worlds ORDER BY id').map((w) => `${w.name}${w.theme ? ` (${w.theme})` : ''}`);
    if (names.length) parts.push(`Worlds that already exist (make something different unless asked): ${names.join('; ')}`);
  }
  if (kind === 'character' && ctx.worldId) {
    const others = q('SELECT name, cast_note FROM characters WHERE world_id = ? AND id != ? LIMIT 12', Number(ctx.worldId), Number(ctx.characterId || 0));
    if (others.length) parts.push(`Others in this world: ${others.map((c) => `${c.name}${c.cast_note ? ` (${c.cast_note.slice(0, 100)})` : ''}`).join('; ')}`);
  }
  if (kind === 'lore_entry' && ctx.lorebookId) {
    const b = one('SELECT * FROM lorebooks WHERE id = ?', Number(ctx.lorebookId));
    if (b) {
      parts.push(`Lorebook: ${b.name}`);
      const owner = b.scope === 'character' ? one('SELECT name, description FROM characters WHERE id = ?', b.owner_id) : null;
      if (owner) parts.push(`It belongs to the character ${owner.name}: ${owner.description.slice(0, 600)}`);
      const titles = q('SELECT comment, keys FROM entries WHERE lorebook_id = ? AND id != ? LIMIT 30', b.id, Number(ctx.entryId || 0))
        .map((e) => e.comment || J(e.keys, [])[0]).filter(Boolean);
      if (titles.length) parts.push(`Other entries in the book: ${titles.join(', ')}`);
    }
  }
  if (ctx.chatId && ['codex_entry', 'scene', 'story_opening', 'lore_entry'].includes(kind)) {
    const chat = chatRow(Number(ctx.chatId));
    if (chat) {
      if (!ctx.worldId) parts.push(worldText(worldOfChat(chat)));
      const persona = personaOf(chat);
      const recent = visibleHistory(chat.id).slice(-8).map((m) => `${m.role === 'user' ? (persona?.name || 'User') : m.name}: ${m.content.slice(0, 700)}`).join('\n\n');
      if (recent) parts.push(`Recent chat:\n${recent}`);
    }
  }
  if (kind === 'story_opening' && Array.isArray(ctx.cast) && ctx.cast.length) {
    const cast = ctx.cast.slice(0, 8).map((id) => one('SELECT name, cast_note, description FROM characters WHERE id = ?', Number(id))).filter(Boolean);
    parts.push(`Cast: ${cast.map((c) => `${c.name} — ${(c.cast_note || c.description).slice(0, 160)}`).join('; ')}`);
  }
  return parts.filter(Boolean).join('\n\n');
}

export async function assist({ kind, prompt = '', current = {}, keep = true, context = {} }) {
  const spec = KINDS[kind];
  if (!spec) throw new Error('Unknown kind.');
  const have = Object.entries(current).filter(([k, v]) => spec.fields[k] && (Array.isArray(v) ? v.length : String(v ?? '').trim()));
  const schema = Object.entries(spec.fields).map(([k, d]) => `  "${k}": ${d}`).join(',\n');
  const bg = contextFor(kind, context);
  const r = await complete({
    model: genSettings().helperModel || genSettings().defaultModel, temperature: 0.85, maxTokens: 1400, json: true,
    messages: [
      { role: 'system', content: `${['character', 'persona', 'story_opening', 'scene'].includes(kind) && contentMode(genSettings()) === 'explicit' ? `Adult content is allowed. ${BODY_RULE}\n` : ''}You help someone write ${spec.what} for a roleplay app. Follow their request; where it is vague, make confident, specific choices that fit the background. Use {{user}} for the user's character where needed. Return only a JSON object with these keys:\n{\n${schema}\n}` },
      { role: 'user', content: [
        bg ? `BACKGROUND\n${bg}` : '',
        have.length ? `ALREADY WRITTEN${keep ? ' (keep these as they are and make everything else fit them)' : ' (rewrite freely)'}:\n${have.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join('\n')}` : '',
        `REQUEST: ${String(prompt).trim() || 'Surprise me with something that fits.'}`,
      ].filter(Boolean).join('\n\n') },
    ],
  }, { chatId: context.chatId ? Number(context.chatId) : null, kind: `assist-${kind}` });
  const j = parseJson(r.text);
  if (!j || typeof j !== 'object') throw new Error('The model did not return anything usable. Try again.');
  const fields = {};
  for (const k of Object.keys(spec.fields)) {
    if (!(k in j)) continue;
    const v = j[k];
    fields[k] = Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 12) : String(v ?? '').trim();
  }
  if (keep) for (const [k] of have) delete fields[k];
  return { fields, cost: r.cost };
}
