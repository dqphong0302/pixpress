import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { inspectMetadata } from '../src/metadata/inspect.js';
import { stripLossless } from '../src/metadata/strip.js';

const asBlob = (...parts) => new Blob(parts);
const bytes = async blob => Buffer.from(await blob.arrayBuffer());

function pngChunk(type, data = Buffer.alloc(0)) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

test('PNG audit lists provenance even when it finds a prompt, and lossless export retains image chunks', async () => {
  const signature = Buffer.from('89504e470d0a1a0a', 'hex');
  const header = pngChunk('IHDR', Buffer.from('00000001000000010802000000', 'hex'));
  const pixels = pngChunk('IDAT', Buffer.from('789c63606060000000040001', 'hex'));
  const end = pngChunk('IEND');
  const profile = pngChunk('iCCP', Buffer.from('color profile'));
  const file = asBlob(signature, header, profile,
    pngChunk('tEXt', Buffer.from('prompt\0a portrait')),
    pngChunk('caBX', Buffer.from('manifest')),
    pngChunk('vpAg', Buffer.from('private chunk')),
    pixels, end
  );
  const report = await inspectMetadata(file);
  assert.ok(report.findings.some(f => f.group === 'ai' && f.detail === 'a portrait'));
  assert.ok(report.findings.some(f => f.group === 'credentials'));
  assert.ok(report.findings.some(f => f.label === 'Khối PNG vpAg'));
  assert.deepEqual(await bytes(await stripLossless(file)), Buffer.concat([signature, header, profile, pixels, end]));
  assert.deepEqual(await bytes(await stripLossless(file, { removeIcc: true })), Buffer.concat([signature, header, pixels, end]));
});

function jpegSegment(marker, data) {
  const header = Buffer.from([0xff, marker, 0, 0]);
  header.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([header, data]);
}

test('JPEG cleaning preserves each scan and removes comments between scans and data after EOI', async () => {
  const start = Buffer.from('ffd8', 'hex');
  const end = Buffer.from('ffd9', 'hex');
  const scanHeader = jpegSegment(0xda, Buffer.from('010100003f00', 'hex'));
  const entropy = Buffer.from('01ff0002ffd003', 'hex');
  const comment = jpegSegment(0xfe, Buffer.from('private comment'));
  const adobe = jpegSegment(0xee, Buffer.concat([Buffer.from('Adobe'), Buffer.alloc(7)]));
  const file = asBlob(start, adobe, scanHeader, entropy, comment, scanHeader, entropy, end, 'trailing data');
  assert.ok((await inspectMetadata(file)).findings.some(f => f.detail === 'private comment'));
  assert.deepEqual(await bytes(await stripLossless(file)), Buffer.concat([start, adobe, scanHeader, entropy, scanHeader, entropy, end]));
});

function webpFile(...chunks) {
  const head = Buffer.from('RIFF0000WEBP');
  head.writeUInt32LE(chunks.reduce((size, chunk) => size + chunk.length, 4), 4);
  return asBlob(head, ...chunks);
}

function webpChunk(type, data) {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  return Buffer.concat([Buffer.from(type), size, data, Buffer.alloc(data.length % 2)]);
}

test('WebP reads EXIF orientation and updates metadata flags while preserving pixel data', async () => {
  const flags = Buffer.alloc(10);
  flags[0] = 0x2c;
  const pixels = webpChunk('VP8 ', Buffer.from([1, 2, 3]));
  const icc = webpChunk('ICCP', Buffer.from('profile'));
  const exif = Buffer.from('45786966000049492a0008000000010012010300010000000600000000000000', 'hex');
  const body = Buffer.concat([
    webpChunk('VP8X', flags), icc, pixels, webpChunk('EXIF', exif), webpChunk('XMP ', Buffer.from('Midjourney'))
  ]);
  const head = Buffer.from('RIFF0000WEBP');
  head.writeUInt32LE(body.length + 4, 4);
  const file = asBlob(head, body);
  assert.equal((await inspectMetadata(file)).orientation, 6);
  const clean = await bytes(await stripLossless(file));
  assert.equal(clean.readUInt32LE(4), clean.length - 8);
  assert.equal(clean[20], 0x20);
  assert.deepEqual(clean.subarray(30), Buffer.concat([icc, pixels]));
  const withoutIcc = await bytes(await stripLossless(file, { removeIcc: true }));
  assert.equal(withoutIcc[20], 0);
  assert.deepEqual(withoutIcc.subarray(30), pixels);
});

const iptcNs = 'http://iptc.org/std/Iptc4xmpExt/2008-02-29/';
const sourceType = 'https://cv.iptc.org/newscodes/digitalsourcetype/';
const xmp = (attributes, elements = '') => Buffer.from(
  `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description
    xmlns:photo="${iptcNs}" xmlns:dcTerms="http://purl.org/dc/terms/"
    xmlns:unrelated="https://example.org/vocab/" ${attributes}>${elements}</rdf:Description></rdf:RDF>`
);

test('PNG audit reads compressed IPTC XMP and generator text, including UTF-8 prompts', async () => {
  const metadata = xmp('photo:AISystemUsed="Mô hình thử" photo:AIPromptWriterName="Linh" photo:AISystemVersionUsed="2.1"',
    '<photo:AIPromptInformation><rdf:Alt><rdf:li xml:lang="en">A photo</rdf:li><rdf:li xml:lang="x-default">Ảnh phong cảnh &amp; núi</rdf:li></rdf:Alt></photo:AIPromptInformation>');
  const file = asBlob(
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('iTXt', Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\x01\0\0\0'), deflateSync(metadata)])),
    pngChunk('iTXt', Buffer.from('prompt\0\0\0vi\0Prompt\0Một con mèo')),
    pngChunk('zTXt', Buffer.concat([Buffer.from('fooocus_scheme\0\0'), deflateSync('fooocus')])),
    pngChunk('comf', Buffer.from('workflow\0{"nodes":[]}')),
    pngChunk('IEND')
  );
  const report = await inspectMetadata(file);
  assert.equal(report.partial, false);
  assert.deepEqual(report.findings.filter(f => f.group === 'ai').map(f => f.detail),
    ['Mô hình thử', 'Linh', '2.1', 'Ảnh phong cảnh & núi', 'Một con mèo', 'fooocus', '{"nodes":[]}']);
});

test('WebP reports embedded and referenced credentials separately from declared generative AI edits', async () => {
  const file = webpFile(
    webpChunk('C2PA', Buffer.from('manifest payload')),
    webpChunk('XMP ', xmp(
      'unrelated:AISystemUsed="Spoof" dcTerms:provenance="https://example.org/image.c2pa"',
      `<photo:DigitalSourceType rdf:resource="${sourceType}compositeWithTrainedAlgorithmicMedia"/>`
    ))
  );
  const { findings, partial } = await inspectMetadata(file);
  assert.equal(partial, false);
  assert.equal(findings.filter(f => f.group === 'credentials').length, 2);
  assert.deepEqual(findings.filter(f => f.group === 'ai').map(f => f.label), ['Nguồn ảnh khai báo (IPTC)']);
  assert.ok(findings.some(f => f.detail?.includes('chỉnh sửa bằng AI tạo sinh')));
  assert.ok(!findings.some(f => f.detail?.includes('example.org')));
  const cleaned = await stripLossless(file);
  assert.deepEqual((await inspectMetadata(cleaned)).findings, []);
});

test('JPEG audit ignores AI names in free text and generic composites, and checks the exact JUMBF type', async () => {
  const start = Buffer.from('ffd8', 'hex');
  const end = Buffer.from('ffd9', 'hex');
  const standard = jpegSegment(0xe1, Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0'),
    xmp(`photo:DigitalSourceType="${sourceType}compositeCapture"`)
  ]));
  const jumbf = Buffer.from('4a50000100000001000000266a756d620000001e6a756d646332706100110010800000aa00389b71036332706100', 'hex');
  const unrelated = Buffer.from(jumbf);
  unrelated[24] = 0;
  const ordinary = asBlob(start, standard, jpegSegment(0xeb, unrelated), jpegSegment(0xfe, Buffer.from('Midjourney and DALL-E lecture')), end);
  const { findings } = await inspectMetadata(ordinary);
  assert.ok(findings.some(f => f.detail === 'compositeCapture'));
  assert.ok(findings.every(f => f.group !== 'ai' && f.group !== 'credentials'));
  const marked = await inspectMetadata(asBlob(start, jpegSegment(0xeb, jumbf), end));
  assert.ok(marked.findings.some(f => f.group === 'credentials'));
});

test('JPEG audit reassembles out-of-order Extended XMP and flags missing fragments', async () => {
  const packet = xmp('photo:AISystemUsed="Extended XMP model"');
  const split = 100;
  const fragment = (offset, value) => {
    const numbers = Buffer.alloc(8);
    numbers.writeUInt32BE(packet.length);
    numbers.writeUInt32BE(offset, 4);
    return jpegSegment(0xe1, Buffer.concat([
      Buffer.from('http://ns.adobe.com/xmp/extension/\0' + 'A'.repeat(32)), numbers, value
    ]));
  };
  const start = Buffer.from('ffd8', 'hex');
  const end = Buffer.from('ffd9', 'hex');
  const last = fragment(split, packet.subarray(split));
  const complete = await inspectMetadata(asBlob(start, last, fragment(0, packet.subarray(0, split)), end));
  assert.equal(complete.partial, false);
  assert.ok(complete.findings.some(f => f.detail === 'Extended XMP model'));
  assert.equal((await inspectMetadata(asBlob(start, last, end))).partial, true);
});

test('BMFF audit detects C2PA manifest boxes in AVIF and HEIC and ignores Merkle auxiliary boxes', async () => {
  const box = (type, content, extended = false) => {
    const header = Buffer.alloc(extended ? 16 : 8);
    header.writeUInt32BE(extended ? 1 : header.length + content.length);
    header.write(type, 4);
    if (extended) header.writeBigUInt64BE(BigInt(header.length + content.length), 8);
    return Buffer.concat([header, content]);
  };
  const uuid = Buffer.from('d8fec3d61b0e483c92975828877ec48100000000', 'hex');
  const provenance = (purpose, extended) => box('uuid', Buffer.concat([uuid, Buffer.from(purpose + '\0'), Buffer.alloc(9)]), extended);
  for (const brand of ['avif', 'heic']) {
    const ftyp = box('ftyp', Buffer.from(brand + '\0\0\0\0'));
    const report = await inspectMetadata(asBlob(ftyp, provenance('manifest', true)));
    assert.ok(report.findings.some(f => f.group === 'credentials'));
    assert.equal(report.partial, true);
    for (const purpose of ['original', 'update']) {
      assert.ok((await inspectMetadata(asBlob(ftyp, provenance(purpose)))).findings.some(f => f.group === 'credentials'));
    }
    assert.ok((await inspectMetadata(asBlob(ftyp, provenance('merkle')))).findings.every(f => f.group !== 'credentials'));
  }
});

test('JPEG audit recognizes an A1111 Unicode UserComment', async () => {
  const text = 'Mèo bên cửa sổ\nSteps: 20, Sampler: Euler, CFG scale: 7, Seed: 123';
  const comment = Buffer.concat([Buffer.from('UNICODE\0'), Buffer.from(text, 'utf16le').swap16()]);
  const tiff = Buffer.from('4d4d002a00000008000187690004000000010000001a00000000000192860007000000000000002c00000000', 'hex');
  tiff.writeUInt32BE(comment.length, 32);
  const exif = jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), tiff, comment]));
  const { findings } = await inspectMetadata(asBlob(Buffer.from('ffd8', 'hex'), exif, Buffer.from('ffd9', 'hex')));
  assert.ok(findings.some(f => f.label === 'Tham số Stable Diffusion (EXIF)' && f.detail.startsWith('Mèo bên cửa sổ')));
});

test('WebP audit reads ComfyUI prompt and workflow without showing them as camera fields', async () => {
  const make = Buffer.from('workflow:{"nodes":[]}\0');
  const model = Buffer.from('prompt:{"1":{"class_type":"KSampler"}}\0');
  const tiff = Buffer.from('4d4d002a000000080002010f0002000000000000002601100002000000000000000000000000', 'hex');
  tiff.writeUInt32BE(make.length, 14);
  tiff.writeUInt32BE(model.length, 26);
  tiff.writeUInt32BE(38 + make.length, 30);
  const { findings } = await inspectMetadata(webpFile(webpChunk('EXIF', Buffer.concat([tiff, make, model]))));
  assert.deepEqual(findings.filter(f => f.group === 'ai').map(f => f.label), ['Workflow ComfyUI (WebP)', 'Prompt ComfyUI (WebP)']);
  assert.ok(findings.every(f => f.group !== 'device'));
});

test('PNG audit leaves oversized compressed metadata partial and continues checking later chunks', async () => {
  const file = asBlob(
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('zTXt', Buffer.concat([Buffer.from('parameters\0\0'), deflateSync(Buffer.alloc(1024 * 1024 + 1, 32))])),
    pngChunk('caBX', Buffer.from('manifest')),
    pngChunk('IEND')
  );
  const { findings, partial } = await inspectMetadata(file);
  assert.equal(partial, true);
  assert.ok(findings.some(f => f.group === 'credentials'));
});
