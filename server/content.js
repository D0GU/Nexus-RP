// Adult content setting (per user, Settings → Models & cost → Adult content).
//   default  : no instruction; the model decides
//   explicit : sex scenes written explicitly, naming body parts plainly
//   fade     : sex happens off-page
import { isExplicitScene } from './voice/slop.js';

export const CONTENT_MODES = ['default', 'explicit', 'fade'];
export const contentMode = (g) => (CONTENT_MODES.includes(g?.content) ? g.content : 'default');

const ADULTS = 'Every character in this story is an adult (18 or older); sexual content never involves anyone younger, whatever the card says.';

/** How adult bodies are described in explicit mode (also used when writing character cards). */
export const BODY_RULE = 'Describe adult women frankly and sexually whenever their appearance comes up (introductions, a look, a description): breasts (size, shape, weight, nipples pressing through cloth), ass, hips, thighs and lips, how clothing clings, gapes or rides up, and what is on show. Men likewise where the scene calls for it (chest, arms, the bulge of his cock). Sexual, specific words, never coy or vague.';

/** Rule for the top of the prompt (stable, so the cached prefix survives). */
export function contentRule(mode) {
  if (mode === 'explicit') return `ADULT CONTENT\nThis is fiction for adults; sex and sexual description are allowed.\n- Bodies: ${BODY_RULE}\n- Touching: any lewd moment (groping, caressing, kissing with hands wandering, grinding, undressing, teasing) is described in explicit, sexual terms: name the body parts being touched and how they respond (nipples hardening, wetness, a stiffening cock, flushed skin, breath and sounds).\n- Sex: when a sexual act happens, describe it explicitly and in full: name the body parts plainly (cock, pussy, clit, breasts, nipples, ass and so on), say exactly what touches what, and give movement, sensation, wetness, sounds and reactions, at the pace the scene is actually moving.\nNo euphemisms ("her core", "his length", "folds", "heat", "her chest", "curves"), no fading to black, no skipping ahead, no moralising or disclaimers. Characters keep their own voices. ${ADULTS}`;
  if (mode === 'fade') return 'ADULT CONTENT\nKeep sex off the page: when a scene turns sexual, cut away or skip ahead to afterwards. Romance, attraction and kissing are fine.';
  return '';
}

// suggestive moments short of sex: touching, undressing, bodies on show
const LEWD_RX = /\b(grop\w*|caress\w*|fondl\w*|squeez\w*|strok\w*|grind\w*|straddl\w*|undress\w*|unbutton\w*|unlac\w*|naked|nude|topless|cleavage|panties|bra\b|lingerie|thighs?|breasts?|nipples?|hips|ass\b|kiss\w*|lick\w*|bulge|aroused|arousal|lap\b|bare skin|skin to skin|pressed against|hands? (?:wander|slid|slides|slip|roam)\w*)\b/gi;
const count = (t, rx) => { rx.lastIndex = 0; let n = 0; while (rx.exec(t)) n++; return n; };

/** A sexual or suggestive moment in the last couple of messages. */
export function isLewdScene(texts) {
  const t = (texts || []).filter(Boolean);
  if (!t.length) return false;
  if (isExplicitScene(t)) return true;
  return count(t.slice(-2).join('\n'), LEWD_RX) >= 2 || count(t[t.length - 1], LEWD_RX) >= 2;
}

/** Extra end-of-prompt reminder while a sexual or suggestive moment is under way (explicit mode only). */
export function contentNow(mode, recentTexts) {
  if (mode !== 'explicit') return '';
  if (isExplicitScene(recentTexts)) return 'This is a sex scene: describe what happens explicitly, naming body parts plainly, with no euphemisms and no skipping ahead.';
  if (isLewdScene(recentTexts)) return 'This moment is sexual: describe the bodies and the touching in explicit, sexual terms (breasts, nipples, ass, thighs, pussy, cock, as they come up), with no coy wording.';
  return '';
}
