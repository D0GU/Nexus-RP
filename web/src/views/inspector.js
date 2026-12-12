// Request inspector: the exact messages sent to the model, the blocks they came from, and the levers used.
import { get, post } from '../api.js';
import { h, clear, icon, modal, timeAgo } from '../dom.js';
import { shortModel, capBadges } from './models.js';

export function openInspector(chatId, members) {
  const body = h('div.insp-body');
  let mode = 'last';
  let speakerId = members[0]?.id;
  const tabs = h('div.seg');
  const drawTabs = () => {
    clear(tabs);
    tabs.append(h('button' + (mode === 'last' ? '.on' : ''), { on: { click: () => { mode = 'last'; drawTabs(); load(); } } }, 'Last request'),
      h('button' + (mode === 'preview' ? '.on' : ''), { on: { click: () => { mode = 'preview'; drawTabs(); load(); } } }, 'Preview next reply'));
    if (mode === 'preview' && members.length > 1) {
      const sel = h('select.field.inline-sel', members.map((m) => h('option', { value: m.id, selected: m.id === speakerId }, m.name)));
      sel.addEventListener('change', () => { speakerId = Number(sel.value); load(); });
      tabs.append(sel);
    }
  };
  const load = async () => {
    clear(body).append(h('p.muted', 'Loading…'));
    try {
      const d = mode === 'last' ? await get(`/api/chats/${chatId}/inspect`) : await post(`/api/chats/${chatId}/preview`, { speakerId });
      draw(d);
    } catch (e) { clear(body).append(h('p.err', e.message)); }
  };
  const draw = (d) => {
    clear(body);
    if (d.empty) { body.append(h('p.muted', 'Nothing sent from this chat since the server started. Try “Preview next reply”.')); return; }
    const msgs = d.body?.messages || [];
    const tokens = d.budget ? `${d.budget.used.toLocaleString()} of ${d.budget.context.toLocaleString()} tokens (estimated)` : '';
    body.append(h('div.insp-summary',
      h('div', h('strong', d.speaker || ''), ' · ', shortModel(d.model), d.mode ? ` · ${d.mode}` : '', d.at ? h('span.muted', ` · ${timeAgo(d.at)}`) : null),
      h('div.muted.small', tokens, d.budget ? ` · history: ${d.budget.historyKept} kept, ${d.budget.historyDropped} dropped (in the summary)` : ''),
      d.cap ? h('div', capBadges(d.cap)) : null,
      d.body?.temperature !== undefined ? h('div.muted.small', `temperature ${d.body.temperature}`, d.body.reasoning ? ` · reasoning ${d.body.reasoning.effort}` : '', d.body.max_tokens ? ` · max ${d.body.max_tokens} tokens` : '') : null,
      d.logitBias?.used?.length ? h('div.small', 'Token-banned: ', d.logitBias.used.join(', ')) : null,
      d.logitBias?.skipped?.length ? h('div.small.muted', 'Not token-bannable (prompt + line fix only): ', d.logitBias.skipped.map((s) => `${s.word} (${s.reason})`).join(', ')) : null,
      d.budget?.lore?.length ? h('div.small.muted', 'Lore entries in: ', d.budget.lore.map((e) => e.comment || `#${e.id}`).join(', ')) : null));
    if (d.blocks?.length) {
      body.append(h('h4.insp-h', 'Blocks'), h('div.insp-blocks', d.blocks.map((b) => h('div.insp-block', h('span.ib-label', b.label), h('span.ib-place', b.place === 'depth' ? `depth ${b.depth}` : b.place), h('span.ib-tok', `~${b.tokens} tok`)))));
    }
    body.append(h('h4.insp-h', `Messages sent (${msgs.length})`));
    for (const m of msgs) {
      const det = h('details.insp-msg', { open: m === msgs[0] || m === msgs[msgs.length - 1] },
        h('summary', h('span.role.' + m.role, m.role), h('span.muted.small', ` ~${Math.ceil(m.content.length / 3.6)} tok`), h('span.insp-peek', ' ' + m.content.slice(0, 90).replace(/\s+/g, ' '))),
        h('pre.insp-pre', m.content));
      body.append(det);
    }
  };
  modal(h('div.inspector', h('div.insp-head', h('h3', icon('layers', 18), 'What the model sees'), tabs), body), { wide: true });
  drawTabs();
  load();
}
