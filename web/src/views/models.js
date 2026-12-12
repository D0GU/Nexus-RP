// Model picker: OpenRouter models with price, context and which voice levers work on them.
import { get } from '../api.js';
import { h, clear, icon, modal } from '../dom.js';
import { S } from '../state.js';

export async function loadModels(force = false) {
  if (!S.models || force) S.models = await get(`/api/models${force ? '?refresh=1' : ''}`);
  return S.models;
}

const price = (v) => (v === 0 ? 'free' : v < 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(v < 10 ? 2 : 1)}`);

export function capBadges(cap) {
  return h('span.caps',
    cap?.logitBias ? h('span.cap.on', { title: 'Token bans (logit_bias) work on this model' }, 'bans') : h('span.cap', { title: 'No logit_bias: never-says is enforced by prompt + line fix only' }, 'bans'),
    cap?.prefill ? h('span.cap.on', { title: 'Continue uses a real prefill' }, 'prefill') : h('span.cap', { title: 'No prefill (Claude 4.6+)' }, 'prefill'),
    cap?.temperature ? h('span.cap.on', { title: 'Temperature is honoured' }, 'temp') : h('span.cap', { title: 'Temperature is ignored on this model' }, 'temp'));
}

/** pickModel({ current, allowEmpty, emptyLabel }) -> Promise<string|null> (null = cancelled, '' = use default) */
export function pickModel({ current = '', allowEmpty = false, emptyLabel = 'Use the default', title = 'Choose a model' } = {}) {
  return new Promise(async (resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    const search = h('input.field', { type: 'search', placeholder: 'Search models (e.g. deepseek, claude, kimi, mimo)', value: '' });
    const list = h('div.model-list', h('p.muted', 'Loading models…'));
    const custom = h('input.field', { placeholder: 'or type a model id: provider/model', value: current });
    const m = modal(h('div.ask.model-picker', h('h3', title), search, list,
      h('form.row', { on: { submit: (e) => { e.preventDefault(); if (custom.value.trim()) finish(custom.value.trim()); } } }, custom, h('button.chip', { type: 'submit' }, 'Use')),
      h('div.row.end', allowEmpty ? h('button.btn.ghost', { on: { click: () => finish('') } }, emptyLabel) : null, h('button.btn.ghost', { on: { click: () => finish(null) } }, 'Cancel'))),
    { onClose: () => { if (!done) { done = true; resolve(null); } } });
    m.box.classList.add('wide-ish');
    let models = [];
    try { models = await loadModels(); } catch (e) { clear(list).append(h('p.muted', e.message)); }
    const draw = () => {
      clear(list);
      const t = search.value.trim().toLowerCase();
      const items = models.filter((x) => !t || x.id.toLowerCase().includes(t) || (x.name || '').toLowerCase().includes(t))
        .sort((a, b) => (b.id === current) - (a.id === current)).slice(0, 80);
      for (const x of items) {
        list.append(h('button.model-row' + (x.id === current ? '.on' : ''), { on: { click: () => finish(x.id) } },
          h('span.mr-main', h('span.mr-name', x.name || x.id), h('span.mr-id', x.id)),
          h('span.mr-side', h('span.mr-price', `${price(x.prompt)} / ${price(x.completion)}`, h('small', ' per M in/out')), h('span.mr-ctx', `${Math.round(x.context / 1000)}k ctx`), capBadges(x.cap))));
      }
      if (!items.length) list.append(h('p.muted', 'No match. Type the id below.'));
    };
    search.addEventListener('input', draw);
    draw();
    setTimeout(() => search.focus(), 30);
  });
}

export const shortModel = (id) => String(id || '').split('/').pop().replace(/:.*$/, '');
export { icon };
