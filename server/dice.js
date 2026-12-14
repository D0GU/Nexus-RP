// Dice for /roll: "2d6+3", "d20", "4d6kh3" (keep highest 3), "2d20kl1", "3d8+1d4-1", "d%". Real randomness
// (crypto), so a roll in the chat is a roll. The text after the expression is what the roll is for.
import crypto from 'node:crypto';

const TERM = /^([+-]?)(?:(\d*)d(\d+|%)(?:(kh|kl)(\d+))?|(\d+))$/i;
const LIMITS = { dice: 100, sides: 1000, terms: 10 };

/** Split "/roll" arguments into the dice expression and the label ("2d6 + 3 lockpicking" -> "2d6+3", "lockpicking"). */
export function splitRoll(args) {
  const tokens = String(args || '').trim().split(/\s+/).filter(Boolean);
  let expr = '';
  let i = 0;
  for (; i < tokens.length; i++) {
    const t = tokens[i];
    if (!/^[0-9dkhl%+-]+$/i.test(t)) break;
    // a later token joins only across an operator ("2d6 + 3"), so "2d6 3 goblins" keeps "3 goblins" as the label
    if (expr && !/[+-]$/.test(expr) && !/^[+-]/.test(t)) break;
    expr += t;
  }
  return { expr, label: tokens.slice(i).join(' ').replace(/^for\s+/i, '').slice(0, 120) };
}

/** Parse an expression into terms, or throw with a message the user can act on. */
export function parseDice(expr) {
  const src = String(expr || '').replace(/\s+/g, '').toLowerCase();
  if (!src) throw new Error('Give dice to roll, e.g. /roll 2d6+1 or /roll d20 stealth.');
  const parts = src.match(/[+-]?[^+-]+/g) || [];
  if (parts.length > LIMITS.terms) throw new Error(`At most ${LIMITS.terms} terms.`);
  const terms = parts.map((p) => {
    const m = p.match(TERM);
    if (!m) throw new Error(`“${p.replace(/^[+-]/, '')}” isn't dice. Try 2d6, d20, 4d6kh3 or a plain number.`);
    const sign = m[1] === '-' ? -1 : 1;
    if (m[6] !== undefined) return { sign, flat: Number(m[6]) };
    const n = m[2] === '' ? 1 : Number(m[2]);
    const sides = m[3] === '%' ? 100 : Number(m[3]);
    if (n < 1 || n > LIMITS.dice) throw new Error(`Roll between 1 and ${LIMITS.dice} dice at a time.`);
    if (sides < 2 || sides > LIMITS.sides) throw new Error(`Dice need 2 to ${LIMITS.sides} sides.`);
    const keep = m[4] ? { mode: m[4], count: Number(m[5]) } : null;
    if (keep && (keep.count < 1 || keep.count > n)) throw new Error(`Keep between 1 and ${n} of ${n}d${sides}.`);
    return { sign, n, sides, keep };
  });
  if (!terms.some((t) => t.n)) throw new Error('Include at least one die, e.g. d20.');
  return terms;
}

/** Roll parsed terms. rng(sides) returns 1..sides (crypto by default; tests pass their own). */
export function rollDice(expr, rng = (s) => crypto.randomInt(1, s + 1)) {
  const terms = parseDice(expr);
  let total = 0;
  const shown = [];
  const out = terms.map((t) => {
    if (t.flat !== undefined) { total += t.sign * t.flat; shown.push(`${t.sign < 0 ? '− ' : shown.length ? '+ ' : ''}${t.flat}`); return { ...t }; }
    const rolls = Array.from({ length: t.n }, () => rng(t.sides));
    let kept = rolls.map((_, i) => i);
    if (t.keep) {
      const order = rolls.map((v, i) => [v, i]).sort((a, b) => (t.keep.mode === 'kh' ? b[0] - a[0] : a[0] - b[0]) || a[1] - b[1]);
      kept = order.slice(0, t.keep.count).map(([, i]) => i).sort((a, b) => a - b);
    }
    const sum = kept.reduce((s, i) => s + rolls[i], 0);
    total += t.sign * sum;
    const list = rolls.map((v, i) => (kept.includes(i) ? String(v) : `~~${v}~~`)).join(', ');
    shown.push(`${t.sign < 0 ? '− ' : shown.length ? '+ ' : ''}[${list}]`);
    return { ...t, rolls, kept };
  });
  const norm = terms.map((t, i) => `${t.sign < 0 ? '-' : i ? '+' : ''}${t.flat !== undefined ? t.flat : `${t.n}d${t.sides}${t.keep ? t.keep.mode + t.keep.count : ''}`}`).join('');
  return { expr: norm, terms: out, total, detail: shown.join(' ') };
}

/** The line the model reads, e.g. "Dogu rolls 2d6+1 for lockpicking: 4 + 3 + 1 = 8." */
export function rollText(who, r, label = '') {
  const plain = r.detail.replace(/~~\d+~~(, )?/g, '').replace(/, (?=\])/g, '').replace(/\[([^\]]*)\]/g, (_, s) => s.split(', ').join(' + '));
  return `${who} rolls ${r.expr}${label ? ` for ${label}` : ''}: ${plain} = ${r.total}.`;
}
