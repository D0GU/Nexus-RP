// Plain-text extraction from uploaded reference files: txt/md, html, epub, docx, ST chat json/jsonl.
import { readZip } from './zip.js';
import { normalizeCard } from './stcard.js';

export const MAX_TEXT = 3_000_000;
const PDF_MSG = 'PDF is not supported yet — paste the text or upload TXT/EPUB/DOCX';

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', middot: '·',
  copy: '©', reg: '®', trade: '™', deg: '°', shy: '', zwj: '', zwnj: '', thinsp: ' ', ensp: ' ', emsp: ' ',
  eacute: 'é', egrave: 'è', ecirc: 'ê', aacute: 'á', agrave: 'à', acirc: 'â', iacute: 'í', oacute: 'ó',
  uacute: 'ú', ntilde: 'ñ', ccedil: 'ç', ouml: 'ö', uuml: 'ü', auml: 'ä', szlig: 'ß', times: '×', minus: '−',
};

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : m; } catch { return m; }
    }
    const v = NAMED[e.toLowerCase()] ?? NAMED[e];
    return v ?? m;
  });
}

function tidy(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function htmlToText(html) {
  let s = String(html);
  s = s.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|title|svg|nav)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/\s+/g, ' ') // source line wrapping is just whitespace in HTML
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|h[1-6]|li|ul|ol|blockquote|section|article|tr|table|pre|hr|header|footer|aside|figure|dd|dt)\b[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  // Block tags became blank lines; raw newlines inside a block are source wrapping (or <br>).
  const blocks = s.split(/\n[ \t\r]*\n/).map((b) => decodeEntities(b.replace(/[ \t\r]*\n[ \t\r]*/g, '\n').replace(/[ \t\r\f\v]+/g, ' ')).trim());
  return tidy(blocks.filter(Boolean).join('\n\n'));
}

function stripBom(s) { return s.replace(/^\uFEFF/, ''); }

function dirOf(p) { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i + 1); }
function resolvePath(base, rel) {
  const parts = (base + rel).split('/');
  const out = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return m ? decodeEntities(m[2] ?? m[3]) : null;
};

function getEntry(zip, name) {
  if (zip.has(name)) return zip.get(name);
  let dec = name;
  try { dec = decodeURIComponent(name); } catch { /* keep */ }
  if (zip.has(dec)) return zip.get(dec);
  const lower = dec.toLowerCase();
  for (const [k, v] of zip) if (k.toLowerCase() === lower) return v;
  return null;
}

export function epubToText(buf) {
  const zip = readZip(buf);
  const container = getEntry(zip, 'META-INF/container.xml');
  let opfPath = null;
  if (container) {
    const m = container.data().toString('utf8').match(/<rootfile\b[^>]*>/i);
    if (m) opfPath = attr(m[0], 'full-path');
  }
  if (!opfPath) opfPath = [...zip.keys()].find((k) => k.toLowerCase().endsWith('.opf'));
  const opfEntry = opfPath && getEntry(zip, opfPath);
  if (!opfEntry) throw new Error('EPUB has no package (OPF) file');
  const opf = opfEntry.data().toString('utf8');
  const base = dirOf(opfPath);
  const manifest = new Map();
  for (const m of opf.matchAll(/<(?:opf:)?item\b[^>]*>/gi)) {
    const id = attr(m[0], 'id');
    const href = attr(m[0], 'href');
    if (id && href) manifest.set(id, { href: href.split('#')[0], type: attr(m[0], 'media-type') || '' });
  }
  let files = [];
  for (const m of opf.matchAll(/<(?:opf:)?itemref\b[^>]*>/gi)) {
    const it = manifest.get(attr(m[0], 'idref'));
    if (it) files.push(resolvePath(base, it.href));
  }
  if (!files.length) {
    files = [...manifest.values()].filter((it) => /x?html/i.test(it.type) || /\.x?html?$/i.test(it.href)).map((it) => resolvePath(base, it.href));
  }
  const parts = [];
  let total = 0;
  for (const f of files) {
    const e = getEntry(zip, f);
    if (!e) continue;
    const html = e.data().toString('utf8');
    const body = html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i);
    const t = htmlToText(body ? body[1] : html);
    if (t) { parts.push(t); total += t.length; }
    if (total > MAX_TEXT) break;
  }
  return parts.join('\n\n');
}

export function docxToText(buf) {
  const zip = readZip(buf);
  const doc = getEntry(zip, 'word/document.xml');
  if (!doc) throw new Error('DOCX has no word/document.xml');
  let xml = doc.data().toString('utf8');
  xml = xml.replace(/<w:pPr\b[\s\S]*?<\/w:pPr>/g, '').replace(/<w:rPr\b[\s\S]*?<\/w:rPr>/g, '');
  const paras = [];
  for (const m of xml.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
    const inner = m[1] || '';
    let line = '';
    for (const t of inner.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:t\s*\/>|<w:(tab)\b[^>]*\/>|<w:(br|cr)\b[^>]*\/>/g)) {
      if (t[1] !== undefined) line += decodeEntities(t[1]);
      else if (t[2]) line += '\t';
      else if (t[3]) line += '\n';
    }
    line = line.replace(/[ \u00a0]+$/g, '').trim();
    if (line) paras.push(line);
  }
  return paras.join('\n\n');
}

function chatLines(objs) {
  const lines = [];
  for (const o of objs) {
    if (!o || typeof o !== 'object' || typeof o.mes !== 'string') continue;
    const mes = o.mes.trim();
    if (!mes) continue;
    lines.push(o.name ? `${o.name}: ${mes}` : mes);
  }
  return lines;
}

function parseJsonl(s) {
  const objs = [];
  for (const line of s.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try { objs.push(JSON.parse(t)); } catch { /* skip bad line */ }
  }
  return objs;
}

function cardText(json) {
  const { card } = normalizeCard(json);
  const out = [];
  const add = (label, v) => { if (v && String(v).trim()) out.push(`${label}:\n${String(v).trim()}`); };
  add('Name', card.name);
  add('Description', card.description);
  add('Personality', card.personality);
  add('Scenario', card.scenario);
  add('First message', card.first_mes);
  card.alternate_greetings.forEach((g, i) => add(`Alternate greeting ${i + 1}`, g));
  add('Example dialogue', card.mes_example);
  return out.join('\n\n');
}

function looksLikeText(buf) {
  const sample = buf.subarray(0, 8192);
  if (sample.includes(0)) return false;
  const s = sample.toString('utf8');
  const bad = (s.match(/\uFFFD/g) || []).length;
  const ctrl = (s.match(/[\x01-\x08\x0e-\x1f]/g) || []).length;
  return bad + ctrl <= Math.max(2, s.length * 0.01);
}

const cap = (text) => (text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text);

/** extractText(buf, filename) -> { text, kind } */
export function extractText(buf, filename = '') {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  const name = String(filename).toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  const head = buf.subarray(0, 5).toString('latin1');
  if (ext === 'pdf' || head === '%PDF-') throw new Error(PDF_MSG);
  const utf8 = () => stripBom(buf.toString('utf8'));
  let text;
  let kind;
  switch (ext) {
    case 'txt': case 'text': case 'md': case 'markdown':
      text = tidyKeepLines(utf8()); kind = ext === 'md' || ext === 'markdown' ? 'md' : 'txt'; break;
    case 'html': case 'htm': case 'xhtml':
      text = htmlToText(utf8()); kind = 'html'; break;
    case 'epub':
      text = epubToText(buf); kind = 'epub'; break;
    case 'docx':
      text = docxToText(buf); kind = 'docx'; break;
    case 'jsonl':
      text = chatLines(parseJsonl(utf8())).join('\n'); kind = 'jsonl'; break;
    case 'json': {
      const s = utf8().trim();
      let json = null;
      try { json = JSON.parse(s); } catch { /* maybe jsonl saved as .json */ }
      if (json === null) { text = chatLines(parseJsonl(s)).join('\n'); kind = 'jsonl'; }
      else if (Array.isArray(json) && json.some((o) => o && typeof o.mes === 'string')) { text = chatLines(json).join('\n'); kind = 'jsonl'; }
      else if (json && typeof json === 'object' && (json.spec?.startsWith?.('chara_card') || (json.name && ('first_mes' in json || 'description' in json)) || json.data?.first_mes !== undefined)) {
        text = cardText(json); kind = 'card';
      } else if (json && typeof json === 'object' && typeof json.mes === 'string') { text = chatLines([json]).join('\n'); kind = 'jsonl'; }
      else { text = s; kind = 'json'; }
      break;
    }
    default: {
      if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) {
        // Unknown zip: try docx then epub by content.
        const zip = readZip(buf);
        if (zip.has('word/document.xml')) { text = docxToText(buf); kind = 'docx'; break; }
        if (zip.has('META-INF/container.xml')) { text = epubToText(buf); kind = 'epub'; break; }
        throw new Error('unsupported archive — upload TXT, EPUB or DOCX');
      }
      if (!looksLikeText(buf)) throw new Error('unsupported file type — upload TXT, MD, HTML, EPUB or DOCX');
      const s = utf8();
      if (/^\s*<(!doctype html|html)\b/i.test(s)) { text = htmlToText(s); kind = 'html'; } else { text = tidyKeepLines(s); kind = 'text'; }
    }
  }
  return { text: cap(text || ''), kind };
}

function tidyKeepLines(s) {
  return s.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}
