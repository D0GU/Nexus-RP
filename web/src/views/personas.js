// Personas: who you play. Each can carry its own voice profile, used by Impersonate.
import { get, post, patch, del, api } from '../api.js';
import { h, clear, icon, toast, confirmBox } from '../dom.js';
import { S } from '../state.js';
import { refresh, navigate } from '../main.js';
import { avatar } from './sidebar.js';
import { assistButton } from './assist.js';
import { voiceEditor } from './voiceeditor.js';

let openId = null;

export function renderPersonas(main) {
  const wrap = h('div.shelf.personas');
  wrap.append(h('header.shelf-head', h('div', h('h1.shelf-title', 'Personas'), h('p.shelf-sub', 'Who you play. Pick one per chat; give it a voice and Impersonate writes your lines the way that persona talks.'))),
    h('button.btn.primary', { on: { click: async () => { const p = await post('/api/personas', { name: 'New persona' }); openId = p.id; await refresh(); navigate('#/personas'); } } }, icon('plus', 14), 'New persona'));
  const list = h('div.persona-list');
  for (const p of S.personas) list.append(personaCard(p));
  wrap.append(list);
  main.append(wrap);
}

function personaCard(p) {
  const open = openId === p.id;
  const card = h('div.persona-card' + (open ? '.open' : ''));
  const head = h('button.pc-head', { on: { click: () => { openId = open ? null : p.id; navigate('#/personas'); } } }, avatar(p, 44),
    h('span.pc-name', p.name, p.is_default ? h('span.badge', 'default') : null, p.use_voice ? h('span.badge', icon('voice', 11), 'voice on') : null),
    h('span.muted.small.grow', (p.description || '').slice(0, 120)), icon(open ? 'down' : 'right', 16));
  card.append(head);
  if (!open) return card;
  const name = h('input.field', { value: p.name });
  const desc = h('textarea.field', { rows: 5, placeholder: 'What the characters can know about you: looks, role, situation.' });
  desc.value = p.description || '';
  const useVoice = h('input', { type: 'checkbox', checked: !!p.use_voice });
  let draft = p.voice;
  const ed = voiceEditor({ profile: p.voice, name: p.name, onChange: (v) => { draft = v; } });
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
  file.addEventListener('change', async () => { const f = file.files[0]; if (!f) return; await api('PUT', `/api/personas/${p.id}/avatar`, f); await refresh(); navigate('#/personas'); });
  const sample = h('textarea.field', { rows: 4, placeholder: 'Optional: paste a few of your own messages from past chats; the draft copies how you actually write.' });
  card.append(h('div.pc-body',
    h('div.lbl-row', h('span.muted.small', 'Who you play'), assistButton({ kind: 'persona', small: true, fields: { name, description: desc } })),
    h('div.two', h('label.lbl', 'Name', name), h('div.row', h('button.chip', { on: { click: () => file.click() } }, icon('image', 12), 'Avatar'), file,
      !p.is_default ? h('button.chip', { on: { click: async () => { await patch(`/api/personas/${p.id}`, { is_default: true }); await refresh(); navigate('#/personas'); } } }, 'Make default') : null)),
    h('label.lbl', 'Description', desc),
    h('label.switch', useVoice, h('span.track'), h('span.sw-text', 'Use this voice for Impersonate', h('small', 'Off: Impersonate writes plainly from the description.'))),
    h('details.adv', h('summary', 'Voice'),
      h('div.row', sample, h('button.chip', { on: { click: async (e) => {
        e.currentTarget.disabled = true; toast('Drafting your voice…');
        try { await post(`/api/personas/${p.id}/voice/draft`, { reference: sample.value }); await refresh(); toast('Voice drafted.'); navigate('#/personas'); } catch (x) { toast(x.message, 'error'); }
      } } }, icon('wand', 12), 'Draft voice')),
      ed.el),
    h('div.row.end',
      h('button.btn.ghost.danger-text', { on: { click: async () => { if (await confirmBox(`Delete ${p.name}?`, 'Chats using it fall back to your default persona.')) { await del(`/api/personas/${p.id}`); openId = null; await refresh(); navigate('#/personas'); } } } }, 'Delete'),
      h('button.btn.primary', { on: { click: async () => {
        await patch(`/api/personas/${p.id}`, { name: name.value, description: desc.value, use_voice: useVoice.checked, voice: ed.get() });
        await refresh(); toast('Persona saved.'); navigate('#/personas');
      } } }, 'Save'))));
  void draft;
  return card;
}
