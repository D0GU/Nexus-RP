// Global app state + a tiny event bus.
export const S = {
  characters: [],        // summaries
  personas: [],
  chats: [],             // summaries
  lorebooks: [],
  worlds: [],
  settings: {},          // { appearance, gen, last }
  appearance: null,
  spend: { month: 0, cap: 25 },
  route: { view: 'home' },
  chat: null,            // the open chat (full)
  rightPanel: null,      // null | 'scene' | 'memory' | 'meter'
  sidebar: true,
  models: null,          // cached model list
};

const listeners = {};
export const on = (ev, fn) => { (listeners[ev] ||= new Set()).add(fn); return () => listeners[ev].delete(fn); };
export const emit = (ev, data) => { for (const fn of listeners[ev] || []) fn(data); };

export const findCharacter = (id) => S.characters.find((c) => c.id === id) || null;
export const findChat = (id) => S.chats.find((c) => c.id === id) || null;
export const findPersona = (id) => S.personas.find((p) => p.id === id) || null;

export function localGet(key, def) { try { const v = localStorage.getItem('nexus:' + key); return v == null ? def : JSON.parse(v); } catch { return def; } }
export function localSet(key, v) { localStorage.setItem('nexus:' + key, JSON.stringify(v)); }

export const avatarUrl = (file) => (file ? `/api/media/${encodeURIComponent(file)}` : '');
export const money = (v) => (v >= 1 ? `$${v.toFixed(2)}` : v >= 0.01 ? `${(v * 100).toFixed(1)}¢` : v > 0 ? `${(v * 100).toFixed(2)}¢` : '0¢');
