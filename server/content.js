// Adult content setting (per user, Settings → Models & cost → Adult content).
//   default  : no instruction; the model decides
//   explicit : sex scenes written explicitly, naming body parts plainly
//   fade     : sex happens off-page
import { isExplicitScene } from './voice/slop.js';

export const CONTENT_MODES = ['default', 'explicit', 'fade'];
export const contentMode = (g) => (CONTENT_MODES.includes(g?.content) ? g.content : 'default');

const ADULTS = 'Every character in this story is an adult (18 or older); sexual content never involves anyone younger, whatever the card says.';

/** Rule for the top of the prompt (stable, so the cached prefix survives). */
export function contentRule(mode) {
  if (mode === 'explicit') return `ADULT CONTENT\nThis is fiction for adults and sex is allowed. When a sexual act happens, describe it explicitly and in full: name the body parts plainly (cock, pussy, clit, breasts, nipples, ass and so on), say exactly what touches what, and give movement, sensation, wetness, sounds and reactions, at the pace the scene is actually moving. No euphemisms ("her core", "his length", "folds", "heat"), no fading to black, no skipping ahead, no moralising or disclaimers. Characters keep their own voices during sex. ${ADULTS}`;
  if (mode === 'fade') return 'ADULT CONTENT\nKeep sex off the page: when a scene turns sexual, cut away or skip ahead to afterwards. Romance, attraction and kissing are fine.';
  return '';
}

/** Extra end-of-prompt reminder while a sex scene is actually happening (explicit mode only). */
export function contentNow(mode, recentTexts) {
  if (mode !== 'explicit' || !isExplicitScene(recentTexts)) return '';
  return 'This is a sex scene: describe what happens explicitly, naming body parts plainly, with no euphemisms and no skipping ahead.';
}
