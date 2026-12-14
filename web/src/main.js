// Nexus frontend entry: login, shell, router.
import { maybeShowGuide } from './views/guide.js';
import './fonts.css';
import './styles.css';
import { get, post, put, setUnauthorizedHandler } from './api.js';
import { h, $, clear, icon, toast } from './dom.js';
import { S, on, emit, localGet, localSet, money } from './state.js';
import { DEFAULT_APPEARANCE, loadLocalAppearance, saveLocalAppearance, applyAppearance } from './themes.js';
import { renderSidebar } from './views/sidebar.js';
import { renderHome } from './views/home.js';
import { openChat, closeChat, chatTopbar } from './views/chat.js';
import { renderCharacter } from './views/character.js';
import { renderPersonas } from './views/personas.js';
import { renderLore } from './views/lore.js';
import { renderWorlds } from './views/worlds.js';
import { renderRightPanel, toggleRightPanel } from './views/panel.js';
import { syncViewers } from './views/viewer.js';
import { openSettings } from './views/settings.js';

const app = $('#app');

// ---------------------------------------------------------------- appearance (per device)
export function setAppearance(patch, { sync = true } = {}) {
  S.appearance = { ...S.appearance, ...patch };
  saveLocalAppearance(S.appearance);
  applyAppearance(S.appearance, {});
  if (sync) put('/api/settings/appearance', { value: S.appearance }).catch(() => {});
  emit('appearance');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => S.appearance && applyAppearance(S.appearance, {}));
applyAppearance({ ...DEFAULT_APPEARANCE, ...(loadLocalAppearance() || {}) });

// ---------------------------------------------------------------- login
function renderLogin(hasUsers) {
  clear(app);
  document.title = 'Nexus';
  const user = h('input.field', { type: 'text', autocomplete: 'username', placeholder: 'Username', required: true, autocapitalize: 'none', spellcheck: false });
  user.value = localGet('lastUser', '');
  const pw = h('input.field', { type: 'password', autocomplete: 'current-password', placeholder: 'Password', required: true });
  const remember = h('input', { type: 'checkbox', checked: true });
  const err = h('p.login-error');
  const btn = h('button.btn.primary.wide', { type: 'submit' }, 'Step inside');
  const form = h('form.login-card', {
    on: {
      submit: async (e) => {
        e.preventDefault();
        err.textContent = ''; btn.disabled = true;
        try { await post('/api/login', { username: user.value.trim(), password: pw.value, remember: remember.checked }); localSet('lastUser', user.value.trim()); boot(); }
        catch (x) { err.textContent = x.message; pw.select(); }
        finally { btn.disabled = false; }
      },
    },
  },
  h('div.login-mark', icon('voice', 26)),
  h('h1.login-title', 'Nexus'),
  h('p.login-sub', hasUsers ? 'Every voice its own.' : 'No users yet. Run scripts/add-user.js on the server.'),
  user, pw,
  h('label.check', remember, h('span', 'Remember this device for 90 days')),
  btn, err);
  app.append(h('div.login', form, h('div.login-quote', '“The voice is the character.”')));
  setTimeout(() => (user.value ? pw : user).focus(), 50);
}

// ---------------------------------------------------------------- shell
function renderShell() {
  clear(app);
  app.append(h('div#shell', h('aside#sidebar'), h('div#stage', h('header#topbar'), h('main#main'), h('footer#footer')), h('aside#rightpanel')),
    h('div#grain', { 'aria-hidden': 'true' }), h('div#vignette', { 'aria-hidden': 'true' }));
}

export function renderTopbar() {
  const bar = $('#topbar');
  if (!bar) return;
  clear(bar);
  const crumbs = h('nav.crumbs', h('a.crumb.home', { href: '#/', title: 'Home' }, icon('users', 17)));
  const left = h('div.tb-left', h('button.icon-btn', { title: 'Toggle sidebar (Ctrl+\\)', on: { click: toggleSidebar } }, icon('menu')), crumbs);
  const right = h('div.tb-right');
  const r = S.route;
  if (r.view === 'chat' && S.chat) { crumbs.append(h('span.sep', '/'), h('span.crumb.current', S.chat.title)); chatTopbar(right); }
  else if (r.view === 'character') { const c = S.characters.find((x) => x.id === r.id); crumbs.append(h('span.sep', '/'), h('span.crumb.current', c?.name || 'Character')); }
  else if (r.view === 'personas') crumbs.append(h('span.sep', '/'), h('span.crumb.current', 'Personas'));
  else if (r.view === 'lore') crumbs.append(h('span.sep', '/'), h('span.crumb.current', 'Lorebooks'));
  else if (r.view === 'worlds') { crumbs.append(h('span.sep', '/'), r.id ? h('a.crumb', { href: '#/w' }, 'Worlds') : h('span.crumb.current', 'Worlds')); if (r.id) crumbs.append(h('span.sep', '/'), h('span.crumb.current', S.worlds.find((w) => w.id === r.id)?.name || 'World')); }
  right.append(h('button.icon-btn', { title: 'Settings (Ctrl+,)', on: { click: () => openSettings() } }, icon('settings')));
  bar.append(left, right);
}

export function renderFooter() {
  const f = $('#footer');
  if (!f) return;
  clear(f);
  const left = h('div.ft-left', h('span#ft-status', S.footerStatus || ''));
  const sp = S.spend || { month: 0, cap: 25 };
  const pct = sp.cap ? Math.min(1, sp.month / sp.cap) : 0;
  const right = h('button.ft-right.spend' + (sp.cap && sp.month >= sp.cap ? '.over' : pct > 0.8 ? '.near' : ''), { title: 'OpenRouter spend this month (Settings → Models & cost)', on: { click: () => openSettings('models') } },
    h('span.ring', { style: { '--p': pct } }), h('span', `${money(sp.month)} this month`), sp.cap ? h('span.muted', ` / $${sp.cap}`) : null);
  f.append(left, right);
}
export function setStatus(text) { S.footerStatus = text; const el = $('#ft-status'); if (el) el.textContent = text; }
export function setSpend(month) {
  const before = S.spend.month;
  S.spend.month = month;
  if (S.spend.cap && before < S.spend.cap && month >= S.spend.cap) toast(S.spend.hard ? `You have used your $${S.spend.cap} monthly limit. New replies are blocked until next month or until the admin raises it.` : `This month's OpenRouter spend passed your $${S.spend.cap} soft cap. Nothing is blocked; it's a heads-up.`, 'warn');
  renderFooter();
}

function toggleSidebar() {
  S.sidebar = !S.sidebar;
  if (innerWidth > 860) localSet('sidebar', S.sidebar);
  $('#shell')?.classList.toggle('no-sidebar', !S.sidebar);
}
export function closeSidebarOnMobile() { if (innerWidth <= 860 && S.sidebar) toggleSidebar(); }

// ---------------------------------------------------------------- router
function parseRoute() {
  const [a, b] = location.hash.replace(/^#\/?/, '').split('/');
  if (a === 'c' && b) return { view: 'chat', id: Number(b) };
  if (a === 'ch' && b) return { view: 'character', id: Number(b), tab: location.hash.split('/')[3] || null };
  if (a === 'personas') return { view: 'personas' };
  if (a === 'lore') return { view: 'lore', id: b ? Number(b) : null };
  if (a === 'w') return { view: 'worlds', id: b ? Number(b) : null };
  return { view: 'home' };
}

async function route() {
  const r = parseRoute();
  if (S.route.view === 'chat' && (r.view !== 'chat' || r.id !== S.route.id)) closeChat();
  S.route = r;
  const shell = $('#shell');
  shell.dataset.view = r.view;
  const main = $('#main');
  clear(main);
  main.scrollTop = 0;
  try {
    if (r.view === 'home') { document.title = 'Nexus'; S.rightPanel = null; renderHome(main); }
    else if (r.view === 'chat') { await openChat(main, r.id); localSet('lastChat', r.id); }
    else if (r.view === 'character') { S.rightPanel = null; await renderCharacter(main, r.id, r.tab); }
    else if (r.view === 'personas') { S.rightPanel = null; document.title = 'Personas · Nexus'; renderPersonas(main); }
    else if (r.view === 'lore') { S.rightPanel = null; document.title = 'Lorebooks · Nexus'; await renderLore(main, r.id); }
    else if (r.view === 'worlds') { S.rightPanel = null; await renderWorlds(main, r.id); }
  } catch (e) { toast(e.message, 'error'); if (e.status === 404) { location.hash = '#/'; return; } }
  renderSidebar();
  renderTopbar();
  renderFooter();
  renderRightPanel();
  syncViewers();
  closeSidebarOnMobile();
}

export async function refresh() {
  const b = await get('/api/bootstrap');
  S.user = b.user; S.characters = b.characters; S.personas = b.personas; S.chats = b.chats; S.lorebooks = b.lorebooks; S.worlds = b.worlds || []; S.spend = b.spend;
  S.settings = b.settings;
  renderSidebar();
  renderFooter();
  emit('refresh');
}

export const navigate = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

// ---------------------------------------------------------------- boot
async function boot() {
  let session;
  try { session = await get('/api/session'); }
  catch { clear(app); app.append(h('div.login', h('div.login-card', h('h1.login-title', 'Nexus'), h('p.login-sub', 'Can’t reach the server. Retrying…')))); setTimeout(boot, 4000); return; }
  if (!session.authed) return renderLogin(session.hasUsers);
  const b = await get('/api/bootstrap');
  Object.assign(S, { tones: b.tones || [], user: b.user, characters: b.characters, personas: b.personas, chats: b.chats, lorebooks: b.lorebooks, worlds: b.worlds || [], spend: b.spend, settings: b.settings });
  S.sidebar = innerWidth <= 860 ? false : localGet('sidebar', true);
  const local = loadLocalAppearance();
  S.appearance = { ...DEFAULT_APPEARANCE, ...(local || b.settings.appearance || {}) };
  saveLocalAppearance(S.appearance);
  applyAppearance(S.appearance, {});
  renderShell();
  $('#shell').classList.toggle('no-sidebar', !S.sidebar);
  window.addEventListener('hashchange', route);
  if (!b.settings.gen.hasKey) setTimeout(() => toast(b.user?.is_admin ? 'Add your OpenRouter key in Settings → Models & cost to start chatting.' : 'No OpenRouter key yet; ask the admin to add one.', 'warn'), 600);
  route();
  maybeShowGuide();
}

setUnauthorizedHandler(() => boot());
on('panel', () => { renderTopbar(); renderRightPanel(); });
on('topbar', renderTopbar);

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key === '\\') { e.preventDefault(); toggleSidebar(); }
  else if (mod && e.key === ',') { e.preventDefault(); openSettings(); }
  else if (mod && e.key === '.' && S.route.view === 'chat') { e.preventDefault(); toggleRightPanel(S.rightPanel ? null : 'scene'); }
});

boot();
