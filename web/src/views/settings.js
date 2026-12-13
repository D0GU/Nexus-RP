// Settings: look (per device), text, models & cost, prompt stack, account & data.
import { get, post, put, patch, del } from '../api.js';
import { h, clear, icon, toast, modal, confirmBox, ask } from '../dom.js';
import { popMenu } from './sidebar.js';
import { S, money } from '../state.js';
import { THEMES, FONTS, DEFAULT_APPEARANCE, activeTheme } from '../themes.js';
import { setAppearance, renderFooter, refresh } from '../main.js';
import { pickModel, shortModel } from './models.js';
import { renderRP } from './render.js';

const TABS = [['look', 'Look'], ['type', 'Text'], ['models', 'Models & cost'], ['stack', 'Prompt stack'], ['account', 'Account & data'], ['users', 'Users', true]];
let current = 'look';

export function openSettings(tab) {
  if (tab) current = tab;
  const nav = h('nav.set-nav');
  const body = h('div.set-body');
  const draw = () => {
    clear(nav); clear(body);
    for (const [k, label, adminOnly] of TABS) if (!adminOnly || S.user?.is_admin) nav.append(h('button' + (current === k ? '.on' : ''), { on: { click: () => { current = k; draw(); } } }, label));
    ({ look, type: typeTab, models: modelsTab, stack: stackTab, account, users: usersTab })[current](body);
  };
  draw();
  modal(h('div.settings', h('div.set-side', h('h2', 'Settings'), nav), body), { wide: true });
}

const seg = (options, value, onPick) => h('div.seg', options.map(([v, label]) => h('button' + (v === value ? '.on' : ''), { on: { click: (e) => {
  [...e.currentTarget.parentNode.children].forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); onPick(v); } } }, label)));
function slider(label, { min, max, step, value, fmt = (v) => v, onInput }) {
  const out = h('span.val', fmt(value));
  const input = h('input', { type: 'range', min, max, step, value });
  input.addEventListener('input', () => { out.textContent = fmt(Number(input.value)); onInput(Number(input.value)); });
  return h('label.ctl', h('span.ctl-label', label, out), input);
}
const toggle = (label, checked, onChange, hint) => {
  const input = h('input', { type: 'checkbox', checked });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label.switch', input, h('span.track'), h('span.sw-text', label, hint ? h('small', hint) : null));
};
const section = (title, ...kids) => h('section.set-sec', h('h3', title), ...kids);

// ---------------------------------------------------------------- look
function swatch(key, t, selected, onPick) {
  return h('button.swatch' + (selected ? '.on' : ''), { title: t.name, style: { background: t.bg }, on: { click: onPick } },
    h('span.sw-page', { style: { background: t.page, color: t.ink } }, h('span.sw-aa', 'Aa'), h('span.sw-line', { style: { background: t.muted } }), h('span.sw-line.short', { style: { background: t.muted } }), h('span.sw-dot', { style: { background: t.accent } }),
      h('span.sw-rp', { title: 'Speech and action colours' }, h('i', { style: { background: t.say || t.accent } }), h('i', { style: { background: t.act || t.muted } }))),
    h('span.sw-name', { style: { color: t.dark ? '#ddd' : '#333' } }, t.name));
}
function look(body) {
  const a = S.appearance;
  const lights = Object.entries(THEMES).filter(([, t]) => !t.dark && !t.eink);
  const darks = Object.entries(THEMES).filter(([, t]) => t.dark);
  const lightGrid = h('div.swatches'), darkGrid = h('div.swatches');
  const modeBox = h('div');
  const drawGrids = () => {
    clear(lightGrid); clear(darkGrid);
    const showing = () => activeTheme(S.appearance).dark;
    lights.forEach(([k, t]) => lightGrid.append(swatch(k, t, S.appearance.light === k, () => { setAppearance({ light: k, ...(showing() ? { mode: 'light' } : {}) }); drawGrids(); drawMode(); })));
    darks.forEach(([k, t]) => darkGrid.append(swatch(k, t, S.appearance.dark === k, () => { setAppearance({ dark: k, ...(!showing() ? { mode: 'dark' } : {}) }); drawGrids(); drawMode(); })));
  };
  const drawMode = () => { clear(modeBox); modeBox.append(seg([['auto', 'Follow this device'], ['light', 'Always light'], ['dark', 'Always dark']], S.appearance.mode, (v) => setAppearance({ mode: v }))); };
  drawGrids(); drawMode();
  body.append(section('Light or dark', modeBox, h('p.hint', 'Looks are saved per device; new devices start with your latest choice.')),
    section('Light theme', lightGrid), section('Dark theme', darkGrid),
    section('Speech & actions',
      toggle('Colour “speech” and *actions*', a.rpColor !== false, (v) => setAppearance({ rpColor: v }), 'Each theme has its own pair of reading colours (the two bars on each swatch).'),
      h('div.rp-sample', { html: renderRP('*She sets the mug down and leans on the counter.* "Closed, love. Unless you\'re here to fix the door." *A glance at the hinge.* "You\'re not, are you."') })),
    section('Surface', seg([['page', 'Floating page'], ['bleed', 'Full-bleed']], a.pageStyle, (v) => setAppearance({ pageStyle: v })),
      slider('Paper grain', { min: 0, max: 2, step: 0.1, value: a.grain ?? 1, fmt: (v) => (v === 0 ? 'off' : `${Math.round(v * 100)}%`), onInput: (v) => setAppearance({ grain: v }) }),
      toggle('Soft vignette at the edges', a.vignette !== false, (v) => setAppearance({ vignette: v }))));
}

// ---------------------------------------------------------------- text
function typeTab(body) {
  const a = S.appearance;
  const fonts = h('div.font-grid', Object.entries(FONTS).map(([k, f]) => h('button.font-opt' + (a.font === k ? '.on' : ''), { style: { fontFamily: f.stack }, on: { click: (e) => {
    setAppearance({ font: k }); [...e.currentTarget.parentNode.children].forEach((b) => b.classList.toggle('on', b === e.currentTarget)); } } },
  h('span.fo-sample', '“Not tonight,” she said.'), h('span.fo-name', f.name), h('span.fo-kind', f.kind))));
  body.append(section('Typeface for the story', fonts),
    section('Size & rhythm',
      slider('Text size', { min: 14, max: 26, step: 1, value: a.size, fmt: (v) => `${v}px`, onInput: (v) => setAppearance({ size: v }) }),
      slider('Line height', { min: 1.3, max: 2.1, step: 0.05, value: a.lineHeight, fmt: (v) => v.toFixed(2), onInput: (v) => setAppearance({ lineHeight: v }) }),
      slider('Line width', { min: 45, max: 110, step: 1, value: a.measure, fmt: (v) => `${v} characters`, onInput: (v) => setAppearance({ measure: v }) })),
    section('Reset', h('button.chip', { on: { click: () => { setAppearance({ ...DEFAULT_APPEARANCE }); typeTab(clear(body)); } } }, 'Restore default look')));
}

// ---------------------------------------------------------------- models & cost
async function modelsTab(body) {
  const g = { ...(S.settings.gen || {}) };
  const save = async (patchObj) => {
    Object.assign(g, patchObj);
    try { const r = await put('/api/settings/gen', { value: patchObj }); S.settings.gen = { ...S.settings.gen, ...r.value }; if ('softCap' in patchObj) { S.spend.cap = r.value.softCap; renderFooter(); } }
    catch (e) { toast(e.message, 'error'); }
  };
  const keyIn = h('input.field', { type: 'password', placeholder: g.hasKey ? 'A key is saved — paste to replace' : 'sk-or-…', autocomplete: 'off' });
  const keyState = h('span.muted.small', g.hasKey ? 'Checking the key…' : 'No key saved.');
  const checkKey = () => get('/api/key').then((k) => { keyState.textContent = !k.hasKey ? 'No key saved.' : k.ok ? `Key works${k.label ? ` (${k.label})` : ''}${k.limit ? ` · limit $${k.limit}` : ''}${k.usage != null ? ` · lifetime usage $${Number(k.usage).toFixed(2)}` : ''}.` : `Key saved but OpenRouter says no${k.error ? `: ${k.error}` : ''}.`; }).catch(() => {});
  if (g.hasKey) checkKey();
  const keyBtn = h('button.chip', { on: { click: async () => {
    const r = await post('/api/secrets', { openrouter_key: keyIn.value.trim() }); keyIn.value = '';
    S.settings.gen.hasKey = r.hasKey; keyIn.placeholder = r.hasKey ? 'A key is saved — paste to replace' : 'sk-or-…'; toast(r.hasKey ? 'Key saved on the server.' : 'Key removed.'); checkKey();
  } } }, 'Save key');
  const modelBtn = (key, label, allowEmpty) => {
    const b = h('button.chip', { on: { click: async () => {
      const v = await pickModel({ current: g[key], allowEmpty, emptyLabel: 'Same as the chat model', title: label });
      if (v === null) return; await save({ [key]: v }); b.lastChild.textContent = v ? shortModel(v) : 'same as the chat model';
    } } }, icon('bolt', 12), h('span', g[key] ? shortModel(g[key]) : allowEmpty ? 'same as the chat model' : '—'));
    return b;
  };
  const cap = h('input.field.num', { type: 'number', min: 0, step: 1, value: g.softCap ?? 25 });
  cap.addEventListener('change', () => save({ softCap: Number(cap.value) }));
  const ctx = h('input.field.num', { type: 'number', min: 4096, step: 1024, value: g.maxContext });
  ctx.addEventListener('change', () => save({ maxContext: Number(ctx.value) }));
  const maxTok = h('input.field.num', { type: 'number', min: 100, max: 8000, step: 50, value: g.maxTokens });
  maxTok.addEventListener('change', () => save({ maxTokens: Number(maxTok.value) }));
  const spendBox = h('div.spend-box', h('p.muted', 'Loading spend…'));
  const keyLine = h('p.muted.small');
  get('/api/key').then((k) => { if (k.usageDaily != null) keyLine.textContent = `OpenRouter itself shows ${money(k.usageDaily)} today and ${money(k.usageMonthly)} this month for this key. That includes everything else using the same key (SillyTavern shares it).`; }).catch(() => {});
  get('/api/spend').then((s) => {
    clear(spendBox);
    spendBox.append(...[h('p', h('strong', money(s.total)), ` this month across ${s.calls} calls`, s.cap ? h('span.muted', ` · soft cap $${s.cap}`) : null),
      keyLine,
      s.promptTokens ? h('p.muted.small', `Prompt cache: ${Math.round((s.cachedTokens / s.promptTokens) * 100)}% of prompt tokens billed at the cheaper cache-read rate.`) : null,
      s.byKind.length ? h('table.keys', ...s.byKind.map((k) => h('tr', h('td', k.kind), h('td', money(k.cost)), h('td.muted', `${k.n} calls`)))) : null,
      s.byModel.length ? h('table.keys', ...s.byModel.map((k) => h('tr', h('td', shortModel(k.model)), h('td', money(k.cost)), h('td.muted', `${k.n} calls`)))) : null].filter(Boolean));
  }).catch(() => {});
  body.append(
    S.user?.is_admin ? section('OpenRouter key', h('div.row', keyIn, keyBtn), keyState, h('p.hint', 'Kept on the server in ~/.config/nexus/secrets.json, never sent back to the browser. Every user shares this key; their spend is tracked separately (Users tab).'))
      : section('OpenRouter', h('p.hint', `The admin's OpenRouter key is shared by every user.${S.spend?.hard ? ` Your monthly limit is $${S.spend.cap}; replies stop once it is used up.` : ''}`)),
    section('Models',
      h('div.row', h('span.ctl-label.grow', 'Default model for new chats'), modelBtn('defaultModel', 'Default model', false)),
      h('div.row', h('span.ctl-label.grow', 'Helper model (summaries, speaker pick, voice drafts, forge, re-voice)'), modelBtn('helperModel', 'Helper model', true)),
      h('p.hint', 'Each chat can pick its own model in the top bar, and each character can override it (character page → ⋯).')),
    section('Saving credits',
      h('div.ctl', h('span.ctl-label', 'Provider'), seg([['cheap', 'Cheapest for chat'], ['default', 'OpenRouter default']], g.providerRouting || 'cheap', (v) => save({ providerRouting: v })),
        h('p.hint', 'Each model is sold by several providers at very different prices. “Cheapest for chat” ranks them by the cost of a typical turn (long, mostly cached prompt, short reply) and sticks to the winner, which also keeps the prompt cache warm.')),
      toggle('Cache-friendly prompt order', g.cacheFriendly !== false, (v) => save({ cacheFriendly: v }), 'Lore and codex entries change from turn to turn, so they go after the chat history. Everything before them is identical to the last turn and billed at the cache-read rate (7-50× cheaper).')),
    section('Adult content',
      h('div.ctl', h('span.ctl-label', 'Sex scenes'), seg([['default', 'Model decides'], ['explicit', 'Explicit'], ['fade', 'Fade to black']], g.content || 'default', (v) => save({ content: v })),
        h('p.hint', 'Explicit: when a sexual act happens it is written out in full, naming body parts plainly, with no euphemisms and no skipping ahead (all characters are adults). Fade to black: the story cuts away. Applies to all your chats and stories. Some models refuse explicit content; DeepSeek, Kimi and most open models follow it.'))),
    section('Story codex',
      h('div.ctl', h('span.ctl-label', 'Update the codex'), seg([['batch', 'Every 4 replies'], ['every', 'After every reply'], ['manual', 'Only when I scan']], g.codexMode || 'batch', (v) => save({ codexMode: v })),
        toggle('Stories can create characters', g.storyCreates !== false, (v) => save({ storyCreates: v }), 'When the narrator names a new person who speaks, Nexus writes them a character card in the story’s world and drafts their voice (about $0.002 each, once).'),
        h('p.hint', 'The helper model notes new people, places, objects, ideas and events in each chat. One pass reads everything since the last one, so every 4 replies costs about a quarter of every reply. Events stay in their chat; anything else can be made world-wide from the Story panel.'))),
    section('Reply',
      slider('Temperature', { min: 0, max: 1.6, step: 0.05, value: g.temperature, fmt: (v) => v.toFixed(2), onInput: (v) => { clearTimeout(modelsTab._t); modelsTab._t = setTimeout(() => save({ temperature: v }), 300); } }),
      h('label.ctl.inline', h('span.ctl-label', 'Reply length limit (tokens)'), maxTok),
      h('label.ctl.inline', h('span.ctl-label', 'Context cap (tokens)'), ctx),
      h('p.hint', 'The context cap bounds cost: old messages beyond it are folded into the chat summary. Temperature is ignored by models that don’t accept it (Claude 4.7+).'),
      h('div.ctl', h('span.ctl-label', 'Reasoning'), seg([['none', 'Off'], ['minimal', 'Minimal'], ['low', 'Low'], ['medium', 'Medium']], g.reasoning || 'none', (v) => save({ reasoning: v })),
        h('p.hint', 'Off is best for roleplay: thinking spends tokens planning lines and makes speech tactical.'))),
    section('Voice levers',
      toggle('Drift reminders', g.drift !== false, (v) => save({ drift: v }), 'When the voice meter shows a character running out of range, the next reply gets a one-line note (“recent replies ran long…”). Never edits a reply.'),
      toggle('Token bans (logit_bias)', g.logitBias !== false, (v) => save({ logitBias: v }), 'Ban single-token never-says words on models that support it (DeepSeek, Qwen, GLM).')),
    section('Spend', h('label.ctl.inline', h('span.ctl-label', 'Monthly soft cap ($, warning only)'), cap), spendBox));
}

// ---------------------------------------------------------------- prompt stack
async function stackTab(body) {
  const { stack, help } = await get('/api/stack');
  let items = stack.map((b) => ({ ...b }));
  const list = h('div.stack');
  const PLACES = [['top', 'Top (system)'], ['depth', 'At depth'], ['end', 'End (reply notes)']];
  const draw = () => {
    clear(list);
    items.forEach((b, i) => {
      const enabled = h('input', { type: 'checkbox', checked: b.enabled !== false });
      enabled.addEventListener('change', () => { b.enabled = enabled.checked; });
      const place = b.id === 'history' ? h('span.muted.small', 'the chat') : h('select.field.inline-sel', PLACES.map(([v, l]) => h('option', { value: v, selected: b.place === v }, l)));
      const depth = h('input.field.num.sm', { type: 'number', min: 0, max: 50, value: b.depth || 0, title: 'Messages from the end' });
      depth.hidden = b.place !== 'depth';
      if (place.tagName === 'SELECT') place.addEventListener('change', () => { b.place = place.value; depth.hidden = b.place !== 'depth'; });
      depth.addEventListener('change', () => { b.depth = Number(depth.value); });
      const row = h('div.stack-row' + (b.kind === 'marker' ? '.marker' : ''),
        h('div.sr-head', h('span.sr-order', String(i + 1)), h('label.switch.tiny', enabled, h('span.track')),
          h('span.sr-label', b.label, h('small.muted', b.kind === 'marker' ? ' · filled at send time' : ' · your text')),
          h('span.grow'), place, depth,
          h('button.icon-btn.sm', { title: 'Move up', disabled: i === 0, on: { click: () => { [items[i - 1], items[i]] = [items[i], items[i - 1]]; draw(); } } }, icon('left', 13)),
          h('button.icon-btn.sm', { title: 'Move down', disabled: i === items.length - 1, on: { click: () => { [items[i + 1], items[i]] = [items[i], items[i + 1]]; draw(); } } }, icon('right', 13)),
          b.id.startsWith('custom') ? h('button.icon-btn.sm', { title: 'Remove', on: { click: () => { items.splice(i, 1); draw(); } } }, icon('x', 13)) : null),
        help[b.id] ? h('p.hint', help[b.id]) : null);
      if (b.kind === 'text') {
        const ta = h('textarea.field.mono', { rows: b.id === 'main' ? 10 : 3 });
        ta.value = b.content || '';
        ta.addEventListener('input', () => { b.content = ta.value; });
        row.append(ta);
      }
      list.append(row);
    });
  };
  draw();
  body.append(section('How a reply is built',
    h('p.hint', 'The order here is the order sent. Top blocks form the system prompt, depth blocks are slipped into the chat a few messages from the end, end blocks are appended to your last message as reply notes (the strongest spot). Macros: {{char}}, {{user}}. Open a chat and press the layers icon to see the exact request.'),
    list,
    h('div.row', h('button.chip', { on: { click: () => { items.push({ id: `custom${Date.now().toString(36)}`, kind: 'text', label: 'Custom block', place: 'top', enabled: true, content: '' }); draw(); } } }, icon('plus', 12), 'Add custom block'),
      h('span.grow'),
      h('button.chip.ghost', { on: { click: async () => { if (!await confirmBox('Reset the prompt stack?', 'Your edits are replaced by the tuned default.', { ok: 'Reset', danger: false })) return; const r = await post('/api/stack/reset'); items = r.stack.map((b) => ({ ...b })); draw(); toast('Stack reset.'); } } }, 'Reset to default'),
      h('button.btn.primary', { on: { click: async () => { try { const r = await put('/api/stack', { stack: items }); items = r.stack; draw(); toast('Prompt stack saved.'); } catch (e) { toast(e.message, 'error'); } } } }, 'Save stack'))));
}

// ---------------------------------------------------------------- account & data
function account(body) {
  const oldPw = h('input.field', { type: 'password', placeholder: 'Current password', autocomplete: 'current-password' });
  const newPw = h('input.field', { type: 'password', placeholder: 'New password (8+ characters)', autocomplete: 'new-password' });
  const backups = h('div.muted.small', 'Loading…');
  get('/api/backups').then((b) => {
    clear(backups);
    backups.append(h('p', `Every night at 3:40 a backup goes to ${b.dir} (the “nexus-backups” folder in Nextcloud): every chat as readable Markdown, the whole database and the portraits. 30 nights are kept.`),
      h('p', b.last ? `Last nightly run: ${new Date(b.last.at).toLocaleString()}${b.last.backupError ? ' — failed: ' + b.last.backupError : ''}` : 'No nightly run yet.'));
  }).catch(() => { backups.textContent = 'Could not load backup status.'; });
  body.append(
    section('Signed in', h('p', 'You are ', h('strong', S.user?.username || '?'), S.user?.is_admin ? h('span.badge', 'admin') : null), h('p.hint', 'Your characters, worlds, chats, personas, lorebooks and settings are yours alone; other users can’t see them.')),
    section('Password', h('form.pw-form', { on: { submit: async (e) => {
      e.preventDefault();
      try { await post('/api/password', { old: oldPw.value, new: newPw.value }); oldPw.value = newPw.value = ''; toast('Password changed. Other devices are logged out.'); }
      catch (x) { toast(x.message, 'error'); }
    } } }, oldPw, newPw, h('button.btn.primary', { type: 'submit' }, 'Change password'))),
    section('Devices', h('div.row', h('button.chip', { on: { click: async () => { await post('/api/logout'); location.reload(); } } }, icon('logout', 13), 'Log out here'),
      h('button.chip', { on: { click: async () => { if (await confirmBox('Log out every device?', 'Including this one.', { ok: 'Log out all', danger: false })) { await post('/api/logout-all'); location.reload(); } } } }, 'Log out everywhere'))),
    section('Backups', backups, !S.user?.is_admin ? null : h('button.chip', { on: { click: async () => { try { const r = await post('/api/backups/run'); toast(`Backup written to ${r.dest}`); } catch (e) { toast(e.message, 'error'); } } } }, 'Back up now')),
    section('About', h('p.hint', 'Nexus — roleplay with control over how each character talks. Voice research: docs/research.md. Slop rules from your RP Toolkit. Fonts under the SIL Open Font License.')));
}

// ---------------------------------------------------------------- users (admin)
function usersTab(body) {
  const list = h('div.user-list', h('p.muted', 'Loading…'));
  const draw = (users) => {
    clear(list);
    for (const u of users) {
      const me = u.id === S.user.id;
      list.append(h('div.user-row' + (u.disabled ? '.off' : ''),
        h('div.user-main', h('strong', u.username), u.is_admin ? h('span.badge', 'admin') : null, u.disabled ? h('span.badge', 'disabled') : null, me ? h('span.muted.small', ' (you)') : null,
          h('div.muted.small', `${money(u.month)} this month${u.monthly_cap != null ? ` of $${u.monthly_cap} limit` : ' · no limit'}${u.last_login ? ` · last login ${new Date(u.last_login).toLocaleDateString()}` : ' · never logged in'}`)),
        h('button.chip.ghost', { on: { click: async () => {
          const v = await ask(`Monthly limit for ${u.username} (USD)`, { value: u.monthly_cap ?? '', placeholder: 'Empty = no limit, e.g. 2' });
          if (v === null) return;
          try { await patch(`/api/users/${u.id}`, { monthly_cap: v === '' ? null : Number(v) }); load(); } catch (e) { toast(e.message, 'error'); }
        } } }, 'Limit'),
        h('button.chip.ghost', { on: { click: async () => {
          const v = await ask(`New password for ${u.username}`, { placeholder: '8+ characters' });
          if (!v) return;
          try { await patch(`/api/users/${u.id}`, { password: v }); toast(`Password set. ${u.username} has to log in again.`); } catch (e) { toast(e.message, 'error'); }
        } } }, 'Password'),
        me ? null : h('button.icon-btn.sm', { title: 'More', on: { click: (e) => popMenu(e.currentTarget, [
          { label: u.is_admin ? 'Remove admin rights' : 'Make admin', icon: 'user', run: async () => { await patch(`/api/users/${u.id}`, { is_admin: !u.is_admin }); load(); } },
          { label: u.disabled ? 'Enable' : 'Disable (logs them out)', icon: 'hide', run: async () => { await patch(`/api/users/${u.id}`, { disabled: !u.disabled }); load(); } },
          '-',
          { label: 'Delete user', icon: 'trash', danger: true, run: async () => {
            if (!await confirmBox(`Delete ${u.username}?`, 'Their account goes. Their data file is kept on the server (renamed .deleted-<date>) in case you need it back.')) return;
            await del(`/api/users/${u.id}`); load();
          } },
        ]) } }, icon('dots', 14))));
    }
  };
  const load = () => get('/api/users').then(draw).catch((e) => { clear(list); list.append(h('p.err', e.message)); });
  const name = h('input.field', { placeholder: 'Username', autocomplete: 'off' });
  const pw = h('input.field', { type: 'password', placeholder: 'Password (8+ characters)', autocomplete: 'new-password' });
  const cap = h('input.field', { type: 'number', min: 0, step: 0.5, placeholder: 'Monthly limit $ (optional)' });
  const admin = h('input', { type: 'checkbox' });
  const add = h('form.user-add', { on: { submit: async (e) => {
    e.preventDefault();
    try {
      await post('/api/users', { username: name.value.trim(), password: pw.value, monthly_cap: cap.value === '' ? null : Number(cap.value), is_admin: admin.checked });
      toast(`Added ${name.value.trim()}.`); name.value = pw.value = cap.value = ''; admin.checked = false; load();
    } catch (x) { toast(x.message, 'error'); }
  } } }, h('div.two', name, pw), h('div.two', cap, h('label.check', admin, h('span', 'Admin (can manage users and the key)'))), h('div.row.end', h('button.btn.primary', { type: 'submit' }, icon('plus', 14), 'Add user')));
  body.append(section('Users', h('p.hint', 'Each user has their own characters, worlds, chats, personas, lorebooks and settings. Everyone shares the OpenRouter key; a monthly limit stops a user’s replies once their spend reaches it.'), list),
    section('Add a user', add));
  load();
}

export { refresh };
