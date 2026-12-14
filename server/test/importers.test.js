import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import { readPngText, writePngText, pngSize, crc32, pngChunk } from '../importers/png.js';
import { parseCardFile, toCardV2 } from '../importers/stcard.js';
import { parseWorld, toWorld } from '../importers/stworld.js';
import { readZip } from '../importers/zip.js';

// timing / recursion / group fields every normalized entry carries (all off by default)
const EXTRAS = { sticky: 0, cooldown: 0, delay: 0, no_recurse: false, no_chain: false, chain_only: false, grp: '', grp_weight: 100, grp_first: false };
import { extractText } from '../importers/textextract.js';
import { pickPassages } from '../importers/refpick.js';
import { buildWorkflow, comfyStatus, DEFAULT_CKPT, DEFAULT_NEGATIVE, QUALITY_PREFIX } from '../importers/comfy.js';

// ---------- fixtures ----------
function tinyPng(w = 2, h = 3) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const raw = Buffer.alloc(h * (1 + w * 3), 0x7f);
  for (let y = 0; y < h; y++) raw[y * (1 + w * 3)] = 0; // filter byte
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

function chunkList(buf) {
  const out = [];
  let off = 8;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const crc = buf.readUInt32BE(off + 8 + len);
    out.push({ type, ok: crc === crc32(buf.subarray(off + 4, off + 8 + len)) });
    off += 12 + len;
  }
  return out;
}

// Minimal stored-entry ZIP writer (test only).
function makeZip(files) {
  const locals = [];
  const cens = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0); loc.writeUInt16LE(20, 4); loc.writeUInt16LE(0x800, 6); loc.writeUInt16LE(0, 8);
    loc.writeUInt32LE(crc, 14); loc.writeUInt32LE(data.length, 18); loc.writeUInt32LE(data.length, 22);
    loc.writeUInt16LE(nameBuf.length, 26); loc.writeUInt16LE(0, 28);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x800, 8);
    cen.writeUInt16LE(0, 10); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(off, 42);
    locals.push(loc, nameBuf, data);
    cens.push(cen, nameBuf);
    off += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(cens);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const b64 = (o) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');

const V2_CARD = {
  spec: 'chara_card_v2', spec_version: '2.0',
  data: {
    name: 'Mara Vell', description: 'A smuggler with a soft spot — café owner.', personality: 'dry, loyal',
    scenario: 'A dockside bar.', first_mes: 'You again?', alternate_greetings: ['Back so soon?', ''],
    mes_example: '<START>\n{{char}}: Fine.', system_prompt: 'sys', post_history_instructions: 'phi',
    creator_notes: 'notes', tags: ['smuggler', 'noir'], creator: 'tester', character_version: '1.2',
    extensions: { talkativeness: '0.5', depth_prompt: { prompt: 'x', depth: 4 } },
    character_book: {
      name: 'Mara book',
      entries: [
        { keys: ['dock', 'harbor'], secondary_keys: ['night'], content: 'The docks are dangerous.', enabled: true,
          insertion_order: 50, case_sensitive: false, constant: false, position: 'after_char', comment: 'Docks',
          extensions: { depth: 2, position: 4, probability: 70, useProbability: true, selectiveLogic: 3 } },
        { keys: ['ship'], content: 'The Gull is her ship.', enabled: false, insertion_order: 10, constant: true,
          position: 'before_char', name: 'Ship' },
      ],
    },
  },
};

// ---------- png ----------
test('png: signature check, size, text round trip with valid CRCs', () => {
  assert.throws(() => readPngText(Buffer.from('hello world')), /not a PNG/);
  const png = tinyPng(2, 3);
  assert.deepEqual(pngSize(png), { width: 2, height: 3 });
  assert.deepEqual(readPngText(png), {});
  const a = writePngText(png, { chara: 'abc', Title: 'x' });
  assert.deepEqual(readPngText(a), { chara: 'abc', Title: 'x' });
  const b = writePngText(a, { chara: 'def' });
  assert.deepEqual(readPngText(b), { Title: 'x', chara: 'def' });
  const types = chunkList(b);
  assert.ok(types.every((c) => c.ok), 'all CRCs valid');
  assert.equal(types.at(-1).type, 'IEND');
  assert.equal(types.filter((c) => c.type === 'tEXt').length, 2);
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('png: zTXt and iTXt are read and replaced', () => {
  const png = tinyPng();
  const z = pngChunk('zTXt', Buffer.concat([Buffer.from('chara\0\0'), zlib.deflateSync(Buffer.from('zipped'))]));
  const it = pngChunk('iTXt', Buffer.concat([Buffer.from('ccv3\0\0\0en\0\0', 'latin1'), Buffer.from('ünï', 'utf8')]));
  const itc = pngChunk('iTXt', Buffer.concat([Buffer.from('comp\0\x01\0\0\0', 'latin1'), zlib.deflateSync(Buffer.from('packed ✓'))]));
  const withText = Buffer.concat([png.subarray(0, png.length - 12), z, it, itc, png.subarray(png.length - 12)]);
  assert.deepEqual(readPngText(withText), { chara: 'zipped', ccv3: 'ünï', comp: 'packed ✓' });
  const replaced = writePngText(withText, { chara: 'plain', ccv3: 'new' });
  assert.deepEqual(readPngText(replaced), { comp: 'packed ✓', chara: 'plain', ccv3: 'new' });
});

// ---------- cards ----------
test('stcard: V2 PNG card with character_book', () => {
  const png = writePngText(tinyPng(), { chara: b64(V2_CARD) });
  const { card, lorebook, avatar } = parseCardFile(png, 'mara.png');
  assert.equal(avatar, png);
  assert.equal(card.name, 'Mara Vell');
  assert.equal(card.description, V2_CARD.data.description);
  assert.deepEqual(card.alternate_greetings, ['Back so soon?']);
  assert.deepEqual(card.tags, ['smuggler', 'noir']);
  assert.equal(card.post_history_instructions, 'phi');
  assert.equal(card.character_version, '1.2');
  assert.equal(card.extensions.talkativeness, '0.5');
  assert.equal(lorebook.name, 'Mara book');
  assert.equal(lorebook.entries.length, 2);
  assert.deepEqual(lorebook.entries[0], { ...EXTRAS,
    keys: ['dock', 'harbor'], secondary: ['night'], logic: 'and_all', content: 'The docks are dangerous.', comment: 'Docks',
    constant: false, enabled: true, position: 'depth', depth: 2, order: 50, probability: 70,
  });
  assert.equal(lorebook.entries[1].enabled, false);
  assert.equal(lorebook.entries[1].constant, true);
  assert.equal(lorebook.entries[1].comment, 'Ship');
  assert.equal(lorebook.entries[1].position, 'before_char');
  assert.equal(lorebook.entries[1].depth, 4);
  assert.equal(lorebook.entries[1].probability, 100);
});

test('stcard: V3 ccv3 preferred over chara, assets ignored', () => {
  const v3 = { spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Nova', description: 'v3 desc', first_mes: 'Hi', tags: [], assets: [{ type: 'icon', uri: 'ccdefault:', name: 'main', ext: 'png' }], extensions: {} } };
  const v2 = { spec: 'chara_card_v2', data: { name: 'Old Nova', description: 'v2' } };
  const png = writePngText(tinyPng(), { chara: b64(v2), ccv3: b64(v3) });
  const { card, lorebook } = parseCardFile(png, 'nova.png');
  assert.equal(card.name, 'Nova');
  assert.equal(card.description, 'v3 desc');
  assert.equal(lorebook, null);
  assert.equal(card.assets, undefined);
  // broken ccv3 falls back to chara
  const png2 = writePngText(tinyPng(), { ccv3: '!!!notbase64json', chara: b64(v2) });
  assert.equal(parseCardFile(png2, 'x.png').card.name, 'Old Nova');
  assert.throws(() => parseCardFile(tinyPng(), 'empty.png'), /no character card/);
});

test('stcard: V1 JSON and V2 JSON files; toCardV2 export round trip', () => {
  const v1 = { name: 'Flat', description: 'd', personality: 'p', scenario: 's', first_mes: 'f', mes_example: 'm' };
  const r1 = parseCardFile(Buffer.from(JSON.stringify(v1)), 'flat.json');
  assert.equal(r1.card.name, 'Flat');
  assert.equal(r1.card.personality, 'p');
  assert.equal(r1.avatar, null);
  assert.deepEqual(r1.card.alternate_greetings, []);
  const r2 = parseCardFile(Buffer.from('\uFEFF' + JSON.stringify(V2_CARD)), 'mara.json');
  assert.equal(r2.lorebook.entries.length, 2);

  const out = toCardV2(r2.card, r2.lorebook.entries);
  assert.equal(out.spec, 'chara_card_v2');
  assert.equal(out.spec_version, '2.0');
  assert.equal(out.data.character_book.entries.length, 2);
  const again = parseCardFile(writePngText(tinyPng(), { chara: b64(out) }), 'again.png');
  assert.deepEqual(again.card, r2.card);
  assert.deepEqual(again.lorebook.entries, r2.lorebook.entries);
  assert.equal(toCardV2(r2.card, []).data.character_book, undefined);
});

// ---------- worlds ----------
test('stworld: ST world file format and toWorld round trip', () => {
  const world = {
    entries: {
      1: { uid: 1, key: ['castle'], keysecondary: [], comment: 'Castle', content: 'Old castle.', constant: false, selective: true, selectiveLogic: 2, order: 200, position: 1, depth: 4, disable: false, probability: 100, useProbability: true },
      0: { uid: 0, key: ['king', 'crown'], keysecondary: ['gold'], comment: 'King', content: 'The king is ill.', constant: true, selective: true, selectiveLogic: 1, order: 100, position: 4, depth: 6, disable: true, probability: 30, useProbability: true, role: 0 },
      2: { uid: 2, key: ['ex'], content: 'example', position: 6, probability: 10, useProbability: false },
      3: { uid: 3, key: 'a, b', content: 'top AN', position: 2 },
    },
  };
  const w = parseWorld(world);
  assert.equal(w.entries.length, 4);
  assert.deepEqual(w.entries[0], { ...EXTRAS,
    keys: ['king', 'crown'], secondary: ['gold'], logic: 'not_all', content: 'The king is ill.', comment: 'King',
    constant: true, enabled: false, position: 'depth', depth: 6, order: 100, probability: 30,
  });
  assert.equal(w.entries[1].position, 'after_char');
  assert.equal(w.entries[1].logic, 'not_any');
  assert.equal(w.entries[2].position, 'after_char');
  assert.equal(w.entries[2].probability, 100);
  assert.deepEqual(w.entries[3].keys, ['a', 'b']);
  assert.equal(w.entries[3].position, 'before_char');

  const exported = toWorld('Kingdom', w.entries);
  assert.equal(exported.entries['0'].position, 4);
  assert.equal(exported.entries['0'].disable, true);
  assert.equal(exported.entries['0'].selectiveLogic, 1);
  const back = parseWorld(JSON.stringify(exported));
  assert.equal(back.name, 'Kingdom');
  assert.deepEqual(back.entries, w.entries);
});

test('stworld: V2 character_book format', () => {
  const w = parseWorld(V2_CARD.data.character_book);
  assert.equal(w.name, 'Mara book');
  assert.equal(w.entries[0].position, 'depth');
  assert.equal(w.entries[0].logic, 'and_all');
  const noExt = parseWorld({ entries: [{ keys: ['k'], content: 'c', position: 'after_char', insertion_order: 7 }] });
  assert.deepEqual(noExt.entries[0], { ...EXTRAS,
    keys: ['k'], secondary: [], logic: 'and_any', content: 'c', comment: '', constant: false, enabled: true,
    position: 'after_char', depth: 4, order: 7, probability: 100,
  });
  assert.throws(() => parseWorld({ foo: 1 }), /no entries/);
});

// ---------- zip ----------
test('zip: stored and deflated entries', () => {
  const z = makeZip({ 'a.txt': 'alpha', 'dir/b.txt': 'beta ✓' });
  const m = readZip(z);
  assert.equal(m.get('a.txt').data().toString(), 'alpha');
  assert.equal(m.get('dir/b.txt').data().toString(), 'beta ✓');
  // patch a deflate entry in by hand
  const data = Buffer.from('deflated text '.repeat(20));
  const comp = zlib.deflateRawSync(data);
  const stored = makeZip({ 'c.txt': comp });
  // set method 8 + uncompressed size in local and central headers
  stored.writeUInt16LE(8, 8); stored.writeUInt32LE(crc32(data), 14); stored.writeUInt32LE(data.length, 22);
  const cen = stored.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  stored.writeUInt16LE(8, cen + 10); stored.writeUInt32LE(data.length, cen + 24);
  assert.equal(readZip(stored).get('c.txt').data().toString(), data.toString());
  assert.throws(() => readZip(Buffer.alloc(100)), /not a ZIP/);
});

// ---------- text extraction ----------
test('extractText: txt, md, html', () => {
  assert.deepEqual(extractText(Buffer.from('\uFEFFHello\r\n\r\n\r\nWorld  \n'), 'a.txt'), { text: 'Hello\n\nWorld', kind: 'txt' });
  assert.equal(extractText(Buffer.from('# T\n\nbody'), 'a.md').kind, 'md');
  const html = '<html><head><title>x</title><style>p{}</style></head><body><h1>Title</h1><p>One &amp; two\n wrapped</p><p>&ldquo;Hi,&rdquo; she said&#8212;<br>new line &#x263A;</p><script>bad()</script></body></html>';
  const r = extractText(Buffer.from(html), 'page.html');
  assert.equal(r.kind, 'html');
  assert.equal(r.text, 'Title\n\nOne & two wrapped\n\n“Hi,” she said—\nnew line ☺');
});

test('extractText: epub follows spine order', () => {
  const epub = makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'OEBPS/content.opf': `<package><manifest>
      <item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
      <item id="c1" href="text/ch%201.xhtml" media-type="application/xhtml+xml"/>
      <item id="css" href="s.css" media-type="text/css"/>
    </manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
    'OEBPS/text/ch2.xhtml': '<html><body><p>Second chapter.</p></body></html>',
    'OEBPS/text/ch 1.xhtml': '<html><head><title>No</title></head><body><h2>Chapter 1</h2><p>“Run,” said Mara.</p><p>He ran.</p></body></html>',
  });
  const r = extractText(epub, 'book.epub');
  assert.equal(r.kind, 'epub');
  assert.equal(r.text, 'Chapter 1\n\n“Run,” said Mara.\n\nHe ran.\n\nSecond chapter.');
});

test('extractText: docx paragraphs, tabs, breaks', () => {
  const xml = `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>
    <w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> world &amp; co</w:t></w:r></w:p>
    <w:p/>
    <w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t><w:br/><w:t>C</w:t></w:r></w:p>
  </w:body></w:document>`;
  const r = extractText(makeZip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': xml }), 'doc.docx');
  assert.deepEqual(r, { text: 'Hello world & co\n\nA\tB\nC', kind: 'docx' });
});

test('extractText: ST chat jsonl/json, card json, pdf, binary, cap', () => {
  const chat = [
    JSON.stringify({ user_name: 'You', character_name: 'Mara', create_date: 'x' }),
    JSON.stringify({ name: 'Mara', is_user: false, mes: 'Evening.' }),
    JSON.stringify({ name: 'You', is_user: true, mes: 'Hi.' }),
  ].join('\n');
  assert.deepEqual(extractText(Buffer.from(chat), 'chat.jsonl'), { text: 'Mara: Evening.\nYou: Hi.', kind: 'jsonl' });
  assert.equal(extractText(Buffer.from(chat), 'chat.json').text, 'Mara: Evening.\nYou: Hi.');
  const card = extractText(Buffer.from(JSON.stringify(V2_CARD)), 'card.json');
  assert.equal(card.kind, 'card');
  assert.match(card.text, /First message:\nYou again\?/);
  assert.match(card.text, /Alternate greeting 1:\nBack so soon\?/);
  assert.throws(() => extractText(Buffer.from('%PDF-1.4 ...'), 'x.bin'), /PDF is not supported yet/);
  assert.throws(() => extractText(Buffer.from('abc'), 'x.pdf'), /PDF is not supported yet/);
  assert.throws(() => extractText(Buffer.from([0, 1, 2, 3, 255, 254, 0, 0]), 'x.bin'), /unsupported/);
  assert.equal(extractText(Buffer.from('plain words'), 'notes').kind, 'text');
  const big = extractText(Buffer.alloc(3_100_000, 'a'), 'big.txt');
  assert.equal(big.text.length, 3_000_000);
});

// ---------- refpick ----------
test('refpick: attributed dialogue ranked first with context, order kept', () => {
  const paras = [
    'The rain had not stopped for three days.',
    '“We should go,” said Tom. “Before the tide.”',
    'Mara looked at the harbor for a long time.',
    '“Not yet,” Mara said quietly. “The Gull needs another hour.”',
    'Tom shrugged and lit a cigarette.',
    'Then Mara spoke, almost to herself:',
    '“I have lost ships before. I will not lose this one.”',
    'Filler paragraph about the weather and the boats. '.repeat(3),
    '“Fine,” Tom replied.',
    'MARA: Get the ropes.',
    'Tom: Aye.',
  ];
  const r = pickPassages(paras.join('\n\n'), 'Mara Vell', { aliases: ['MARA'] });
  assert.equal(r.total, paras.length);
  assert.equal(r.quotes, 3);
  const joined = r.passages.join('\n\n');
  assert.match(joined, /Not yet/);
  assert.match(joined, /I have lost ships before/);
  assert.match(joined, /MARA: Get the ropes/);
  assert.match(joined, /Mara looked at the harbor/); // context before
  assert.match(joined, /Fine,” Tom replied/); // context line before "MARA: Get the ropes."
  assert.doesNotMatch(joined, /Tom: Aye/);
  assert.doesNotMatch(joined, /Filler paragraph/);
  assert.doesNotMatch(joined, /We should go/);
  assert.ok(joined.indexOf('Not yet') < joined.indexOf('I have lost ships'), 'original order');

  // budget: tiny maxChars keeps the best-ranked lines only
  const small = pickPassages(paras.join('\n\n'), 'Mara', { maxChars: 70 });
  assert.equal(small.passages.length, 1);
  assert.match(small.passages[0], /MARA: Get the ropes/); // script lines rank highest
  assert.doesNotMatch(small.passages[0], /lost ships/);
});

test('refpick: unattributed text falls back to quoted lines, then raw text', () => {
  const lines = '“I never lie.”\n\n“Except to myself.”\n\nA gull cried somewhere.\n\n“Coffee first.”';
  const r = pickPassages(lines, 'Mara');
  assert.equal(r.quotes, 0);
  assert.deepEqual(r.passages, ['“I never lie.”\n\n“Except to myself.”', '“Coffee first.”']);
  const plain = pickPassages('No dialogue at all here.\n\nJust prose.', 'Mara', { maxChars: 30 });
  assert.deepEqual(plain.passages, ['No dialogue at all here.']);
  const huge = pickPassages('x'.repeat(500), 'Mara', { maxChars: 100 });
  assert.equal(huge.passages[0].length, 100);
  assert.deepEqual(pickPassages('', 'Mara'), { passages: [], quotes: 0, total: 0 });
});

// ---------- comfy ----------
test('comfy: workflow builder matches the portrait script', () => {
  const wf = buildWorkflow({ prompt: '1girl, red hair', seed: 1234 });
  assert.equal(wf[4].inputs.ckpt_name, DEFAULT_CKPT);
  assert.equal(DEFAULT_CKPT, 'NoobAI-XL-v1.1.safetensors');
  assert.deepEqual(wf[5].inputs, { width: 832, height: 1216, batch_size: 1 });
  assert.equal(wf[6].inputs.text, QUALITY_PREFIX + '1girl, red hair');
  assert.equal(wf[7].inputs.text, DEFAULT_NEGATIVE);
  assert.match(DEFAULT_NEGATIVE, /^worst quality, low quality/);
  const k = wf[3].inputs;
  assert.equal(k.seed, 1234); assert.equal(k.steps, 28); assert.equal(k.cfg, 5);
  assert.equal(k.sampler_name, 'euler_ancestral'); assert.equal(k.scheduler, 'normal');
  assert.deepEqual(k.model, ['4', 0]); assert.deepEqual(k.latent_image, ['5', 0]);
  assert.deepEqual(wf[8].inputs, { samples: ['3', 0], vae: ['4', 2] });
  assert.equal(wf[9].class_type, 'SaveImage');
  const custom = buildWorkflow({ prompt: 'x', negative: 'bad', seed: 1, ckpt: 'other.safetensors' });
  assert.equal(custom[7].inputs.text, 'bad');
  assert.equal(custom[4].inputs.ckpt_name, 'other.safetensors');
  assert.ok(Number.isInteger(buildWorkflow({ prompt: 'x' })[3].inputs.seed));
});

test('comfy: status reports ok=false for unreachable host', async () => {
  const s = await comfyStatus('http://127.0.0.1:9');
  assert.equal(s.ok, false);
  assert.deepEqual(s.checkpoints, []);
});

test('stworld: timing, recursion and inclusion groups survive import and both exports', async () => {
  const { toCharacterBook } = await import('../importers/stworld.js');
  const world = { entries: { 0: { uid: 0, key: ['storm'], content: 'A storm.', sticky: 3, cooldown: 4, delay: 6, excludeRecursion: true, preventRecursion: true,
    delayUntilRecursion: false, group: 'weather', groupWeight: 30, groupOverride: true } } };
  const w = parseWorld(world);
  assert.deepEqual({ ...w.entries[0], keys: undefined, content: undefined }, { ...w.entries[0], keys: undefined, content: undefined,
    sticky: 3, cooldown: 4, delay: 6, no_recurse: true, no_chain: true, chain_only: false, grp: 'weather', grp_weight: 30, grp_first: true });
  assert.deepEqual(parseWorld(toWorld('x', w.entries)).entries, w.entries);
  assert.deepEqual(parseWorld(toCharacterBook('x', w.entries)).entries, w.entries);
  // V2 card books keep them snake_case in extensions
  const v2 = parseWorld({ entries: [{ keys: ['a'], content: 'b', extensions: { sticky: 2, delay_until_recursion: true, group: 'g', group_weight: 7 } }] });
  assert.equal(v2.entries[0].sticky, 2); assert.equal(v2.entries[0].chain_only, true); assert.equal(v2.entries[0].grp, 'g'); assert.equal(v2.entries[0].grp_weight, 7);
});
