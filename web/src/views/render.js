// Roleplay text → safe HTML: *actions* in italics, "speech" highlighted, light markdown.
import { esc } from '../dom.js';

function inline(s) {
  let t = esc(s);
  t = t.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em class="act">$2</em>');
  t = t.replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
  t = t.replace(/(&quot;[^&\n]*?(?:&(?!quot;)[^&\n]*?)*&quot;|“[^”\n]*”)/g, '<span class="say">$1</span>');
  t = t.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  return t;
}

export function renderRP(text) {
  const blocks = String(text || '').replace(/\r/g, '').split(/\n{2,}/);
  return blocks.map((b) => {
    if (/^\s*(---|\*\*\*|___)\s*$/.test(b)) return '<hr>';
    if (/^```/.test(b)) return `<pre>${esc(b.replace(/^```\w*\n?|```$/g, ''))}</pre>`;
    return `<p>${b.split('\n').map(inline).join('<br>')}</p>`;
  }).join('');
}

// Plain-text helpers for selections
export const stripMarks = (s) => String(s || '').replace(/[*_]/g, '');
