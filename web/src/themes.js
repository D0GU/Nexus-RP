// Theme palettes and the appearance model. Appearance lives per device (localStorage) and the last
// choice is synced to the server as the default for new devices.
export const THEMES = {
  // light
  paper:     { name: 'Paper',          dark: false, bg: '#ebe4d6', page: '#f9f5ec', ink: '#2b2622', muted: '#7a6f64', accent: '#b5603f', line: '#ddd3c2', grain: 0.10, say: '#8c3b1e', act: '#55697d' },
  sepia:     { name: 'Sepia',          dark: false, bg: '#e3d5bb', page: '#f3e8d2', ink: '#3b2e21', muted: '#80694f', accent: '#8f5a2a', line: '#d7c6a7', grain: 0.12, say: '#7a3412', act: '#4b6449' },
  linen:     { name: 'Linen',          dark: false, bg: '#e7e9e4', page: '#fbfbf8', ink: '#24272a', muted: '#6e747a', accent: '#4f7a68', line: '#dadcd6', grain: 0.06, say: '#2b6a52', act: '#6a5f86' },
  solarlight:{ name: 'Solarized Light',dark: false, bg: '#eee8d5', page: '#fdf6e3', ink: '#3f4f55', muted: '#839496', accent: '#268bd2', line: '#e2dbc5', grain: 0.06, say: '#b03f0c', act: '#2a72ad' },
  gruvlight: { name: 'Gruvbox Light',  dark: false, bg: '#ebdbb2', page: '#fbf1c7', ink: '#3c3836', muted: '#7c6f64', accent: '#af3a03', line: '#dfcfa6', grain: 0.08, say: '#9d0006', act: '#076678' },
  dawn:      { name: 'Rosé Pine Dawn', dark: false, bg: '#f2e9e1', page: '#fffaf3', ink: '#575279', muted: '#9893a5', accent: '#d7827e', line: '#ebe0d8', grain: 0.05, say: '#a8546b', act: '#286983' },
  snow:      { name: 'Snow',           dark: false, bg: '#f1f1ef', page: '#ffffff', ink: '#1d1d1f', muted: '#86868b', accent: '#3d6cf0', line: '#e5e5e3', grain: 0, say: '#a13c18', act: '#4f5f78' },
  eink:      { name: 'E-ink',          dark: false, bg: '#ffffff', page: '#ffffff', ink: '#000000', muted: '#333333', accent: '#000000', line: '#000000', grain: 0, say: '#000000', act: '#000000', eink: true },
  // dark
  dungeon:   { name: 'Dungeon',        dark: true,  bg: '#121419', page: '#1a1d23', ink: '#dcd6c8', muted: '#857f72', accent: '#e3a63d', line: '#2b2f37', grain: 0.07, say: '#f0c674', act: '#8fa6bd' },
  ink:       { name: 'Ink',            dark: true,  bg: '#000000', page: '#000000', ink: '#cdc8be', muted: '#6f6b64', accent: '#8fa7c9', line: '#1d1d1d', grain: 0, say: '#e2b874', act: '#8495ad' },
  midnight:  { name: 'Midnight',       dark: true,  bg: '#0e1320', page: '#141a2a', ink: '#d5dae6', muted: '#7a849c', accent: '#7aa2f7', line: '#222a3d', grain: 0.05, say: '#e6c384', act: '#9aa5ce' },
  nord:      { name: 'Nord',           dark: true,  bg: '#262b35', page: '#2e3440', ink: '#d8dee9', muted: '#8892a5', accent: '#88c0d0', line: '#3b4252', grain: 0.04, say: '#ebcb8b', act: '#88a9c9' },
  gruvdark:  { name: 'Gruvbox Dark',   dark: true,  bg: '#1d2021', page: '#282828', ink: '#ebdbb2', muted: '#928374', accent: '#fabd2f', line: '#3c3836', grain: 0.06, say: '#fabd2f', act: '#83a598' },
  solardark: { name: 'Solarized Dark', dark: true,  bg: '#00212b', page: '#002b36', ink: '#a3b1b1', muted: '#657b83', accent: '#b58900', line: '#0b3a47', grain: 0.04, say: '#d6a524', act: '#6aa4d0' },
  rosepine:  { name: 'Rosé Pine',      dark: true,  bg: '#191724', page: '#1f1d2e', ink: '#e0def4', muted: '#908caa', accent: '#ebbcba', line: '#2a273f', grain: 0.05, say: '#f6c177', act: '#c4a7e7' },
  forest:    { name: 'Forest',         dark: true,  bg: '#141a16', page: '#1a221d', ink: '#d6dccf', muted: '#7d8a7b', accent: '#9ccf8a', line: '#26302a', grain: 0.07, say: '#e5c07b', act: '#8fb8a6' },
};

export const FONTS = {
  literata:   { name: 'Literata',          stack: "'Literata Variable', Georgia, serif", kind: 'Book serif' },
  newsreader: { name: 'Newsreader',        stack: "'Newsreader Variable', Georgia, serif", kind: 'Book serif' },
  garamond:   { name: 'EB Garamond',       stack: "'EB Garamond Variable', Garamond, serif", kind: 'Book serif', scale: 1.08 },
  crimson:    { name: 'Crimson Pro',       stack: "'Crimson Pro Variable', Georgia, serif", kind: 'Book serif', scale: 1.1 },
  quattro:    { name: 'iA Writer Quattro', stack: "'iA Writer Quattro', system-ui, sans-serif", kind: 'Writer', scale: 0.92 },
  duo:        { name: 'iA Writer Duo',     stack: "'iA Writer Duo', ui-monospace, monospace", kind: 'Writer', scale: 0.9 },
  mono:       { name: 'iA Writer Mono',    stack: "'iA Writer Mono', ui-monospace, monospace", kind: 'Writer', scale: 0.9 },
  courier:    { name: 'Courier Prime',     stack: "'Courier Prime', 'Courier New', monospace", kind: 'Typewriter', scale: 0.95 },
  atkinson:   { name: 'Atkinson Hyperlegible Next', stack: "'Atkinson Hyperlegible Next Variable', system-ui, sans-serif", kind: 'Legible', scale: 0.95 },
};

export const DEFAULT_APPEARANCE = {
  mode: 'dark',            // auto | light | dark
  light: 'paper',
  dark: 'dungeon',
  font: 'literata',
  size: 18,                // px
  lineHeight: 1.65,
  measure: 72,             // ch
  paragraph: 'spaced',     // indent | spaced
  pageStyle: 'page',       // page | bleed
  grain: 1,                // multiplier 0..2
  caret: 'accent',         // accent | ink
  caretWidth: 2,
  justify: false,
  useBackground: false,
  vignette: true,
  rpColor: true,          // colour speech and *actions* in chats
};

const LS_KEY = 'nexus:appearance';

export function loadLocalAppearance() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch { return null; }
}
export function saveLocalAppearance(a) { localStorage.setItem(LS_KEY, JSON.stringify(a)); }

export const isEinkDevice = () => matchMedia('(update: slow)').matches || /BOOX|Onyx/i.test(navigator.userAgent);

export function activeTheme(a) {
  const prefersDark = matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = a.mode === 'dark' || (a.mode === 'auto' && prefersDark);
  const key = dark ? a.dark : a.light;
  return { key, ...(THEMES[key] || THEMES.paper) };
}

function mix(hexA, hexB, t) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = p(hexA), b = p(hexB);
  return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

export function applyAppearance(a, { hasBackground } = {}) {
  const t = activeTheme(a);
  const f = FONTS[a.font] || FONTS.literata;
  const r = document.documentElement;
  const set = (k, v) => r.style.setProperty(k, v);
  set('--bg', t.bg); set('--page', t.page); set('--ink', t.ink); set('--muted', t.muted); set('--accent', t.accent); set('--line', t.line);
  set('--faint', mix(t.page, t.ink, 0.07));
  set('--soft', mix(t.page, t.ink, 0.035));
  set('--panel', t.dark ? mix(t.bg, t.page, 0.6) : mix(t.page, t.bg, 0.35));
  set('--sel', mix(t.page, t.accent, t.dark ? 0.32 : 0.22));
  set('--note', mix(t.page, t.accent, t.dark ? 0.2 : 0.16));
  set('--box', mix(t.page, t.accent, t.dark ? 0.08 : 0.06));
  set('--spell', t.eink ? '#000' : (t.dark ? '#e06c75' : '#c8433a'));
  set('--grammar', t.eink ? '#000' : (t.dark ? '#61afef' : '#2f6fd6'));
  set('--caret', a.caret === 'ink' ? t.ink : t.accent);
  set('--caret-w', `${a.caretWidth || 2}px`);
  set('--font', f.stack);
  set('--size', `${(a.size || 20) * (f.scale || 1)}px`);
  set('--lh', String(a.lineHeight || 1.65));
  set('--measure', `${a.measure || 66}ch`);
  set('--grain', String(t.eink ? 0 : (t.grain || 0) * (a.grain ?? 1)));
  set('--say', t.say || t.accent);
  set('--act', t.act || t.muted);
  r.dataset.theme = t.key;
  r.dataset.dark = t.dark ? '1' : '0';
  r.dataset.eink = t.eink ? '1' : '0';
  r.dataset.paragraph = a.paragraph;
  r.dataset.page = a.pageStyle;
  r.dataset.justify = a.justify ? '1' : '0';
  r.dataset.vignette = a.vignette && !t.eink ? '1' : '0';
  r.dataset.rpcolor = a.rpColor !== false && !t.eink ? '1' : '0';
  r.dataset.bgimage = a.useBackground && hasBackground && !t.eink ? '1' : '0';
  r.style.colorScheme = t.dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.bg);
}
