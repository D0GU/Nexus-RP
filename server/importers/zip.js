// Minimal ZIP reader using the central directory. Stored (0) and deflate (8). Node built-ins only.
import zlib from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const Z64_LOC_SIG = 0x07064b50;
const Z64_EOCD_SIG = 0x06064b50;

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  throw new Error('not a ZIP file (no end of central directory)');
}

function readBig(buf, off) {
  const n = buf.readBigUInt64LE(off);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP64 value too large');
  return Number(n);
}

/** readZip(buf) -> Map(name -> { name, size, compressedSize, method, data(): Buffer }) */
export function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('not a ZIP file');
  const eocd = findEocd(buf);
  let count = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
    // ZIP64: locator sits 20 bytes before the EOCD.
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== Z64_LOC_SIG) throw new Error('ZIP64 archive without a ZIP64 locator is not supported');
    const z = readBig(buf, loc + 8);
    if (z + 56 > buf.length || buf.readUInt32LE(z) !== Z64_EOCD_SIG) throw new Error('ZIP64 end record is corrupt');
    count = readBig(buf, z + 32);
    cdSize = readBig(buf, z + 40);
    cdOff = readBig(buf, z + 48);
  }
  if (cdOff + cdSize > buf.length) throw new Error('ZIP central directory is out of range (truncated file?)');
  const out = new Map();
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) throw new Error('ZIP central directory is corrupt');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    let compSize = buf.readUInt32LE(p + 20);
    let size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let localOff = buf.readUInt32LE(p + 42);
    const nameBuf = buf.subarray(p + 46, p + 46 + nameLen);
    const name = nameBuf.toString(flags & 0x800 ? 'utf8' : 'latin1');
    // ZIP64 extra field (id 0x0001): values present only for fields set to 0xffffffff, in fixed order.
    if (size === 0xffffffff || compSize === 0xffffffff || localOff === 0xffffffff) {
      let e = p + 46 + nameLen;
      const eEnd = e + extraLen;
      let found = false;
      while (e + 4 <= eEnd) {
        const id = buf.readUInt16LE(e);
        const len = buf.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (size === 0xffffffff) { size = readBig(buf, q); q += 8; }
          if (compSize === 0xffffffff) { compSize = readBig(buf, q); q += 8; }
          if (localOff === 0xffffffff) { localOff = readBig(buf, q); q += 8; }
          found = true;
          break;
        }
        e += 4 + len;
      }
      if (!found) throw new Error(`ZIP64 entry ${name} has no ZIP64 extra field`);
    }
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue; // directory
    const entry = {
      name, size, compressedSize: compSize, method,
      data() {
        if (flags & 0x1) throw new Error(`ZIP entry ${name} is encrypted`);
        if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== LOC_SIG) throw new Error(`ZIP local header for ${name} is corrupt`);
        const start = localOff + 30 + buf.readUInt16LE(localOff + 26) + buf.readUInt16LE(localOff + 28);
        const raw = buf.subarray(start, start + compSize);
        if (raw.length < compSize) throw new Error(`ZIP entry ${name} is truncated`);
        if (method === 0) return Buffer.from(raw);
        if (method === 8) return zlib.inflateRawSync(raw);
        throw new Error(`ZIP entry ${name} uses unsupported compression method ${method}`);
      },
    };
    out.set(name, entry);
  }
  return out;
}
