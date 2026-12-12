// PNG text-chunk read/write (tEXt, zTXt, iTXt) with a table-driven CRC32. Node built-ins only.
import zlib from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_TYPES = new Set(['tEXt', 'zTXt', 'iTXt']);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf, crc = 0) {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function assertPng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('not a PNG');
}

// Yields { type, data, start, end } for each chunk (start/end = byte range of the full chunk).
function* chunks(buf) {
  assertPng(buf);
  let off = 8;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const end = off + 12 + len;
    if (end > buf.length) throw new Error('truncated PNG chunk ' + type);
    yield { type, data: buf.subarray(off + 8, off + 8 + len), start: off, end };
    off = end;
    if (type === 'IEND') break;
  }
}

function parseTextChunk(type, data) {
  const nul = data.indexOf(0);
  if (nul < 0) return null;
  const keyword = data.toString('latin1', 0, nul);
  if (type === 'tEXt') return { keyword, text: data.toString('latin1', nul + 1) };
  if (type === 'zTXt') {
    // keyword \0 method(1) compressed
    try { return { keyword, text: zlib.inflateSync(data.subarray(nul + 2)).toString('latin1') }; } catch { return null; }
  }
  // iTXt: keyword \0 compFlag compMethod langTag \0 translatedKeyword \0 text(utf8)
  const compFlag = data[nul + 1];
  let p = nul + 3;
  const langEnd = data.indexOf(0, p); if (langEnd < 0) return null;
  const transEnd = data.indexOf(0, langEnd + 1); if (transEnd < 0) return null;
  let body = data.subarray(transEnd + 1);
  if (compFlag === 1) { try { body = zlib.inflateSync(body); } catch { return null; } }
  return { keyword, text: body.toString('utf8') };
}

export function readPngText(buf) {
  const out = {};
  for (const c of chunks(buf)) {
    if (!TEXT_TYPES.has(c.type)) continue;
    const t = parseTextChunk(c.type, c.data);
    if (t && !(t.keyword in out)) out[t.keyword] = t.text;
  }
  return out;
}

function makeChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

export { makeChunk as pngChunk };

export function writePngText(buf, entries) {
  assertPng(buf);
  const keys = new Set(Object.keys(entries || {}));
  const parts = [SIG];
  let sawEnd = false;
  for (const c of chunks(buf)) {
    if (TEXT_TYPES.has(c.type)) {
      const nul = c.data.indexOf(0);
      const kw = nul >= 0 ? c.data.toString('latin1', 0, nul) : '';
      if (keys.has(kw)) continue;
    }
    if (c.type === 'IEND') {
      for (const [k, v] of Object.entries(entries)) {
        // tEXt is Latin-1; callers store base64/ASCII payloads (as SillyTavern does).
        parts.push(makeChunk('tEXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(String(v), 'latin1')])));
      }
      sawEnd = true;
    }
    parts.push(buf.subarray(c.start, c.end));
  }
  if (!sawEnd) throw new Error('PNG has no IEND chunk');
  return Buffer.concat(parts);
}

export function pngSize(buf) {
  assertPng(buf);
  if (buf.length < 24 || buf.toString('latin1', 12, 16) !== 'IHDR') throw new Error('PNG missing IHDR');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}
