import exifr from 'exifr';
import {
  ascii, imageContainer, jpegSegments, pngChunks, webpChunks,
  isJpegIcc, isJpegApp, isJpegJfif, isJpegColorMarker, PNG_IMAGE_CHUNKS, WEBP_IMAGE_CHUNKS
} from './container.js';
import { pngTextKey, pngTextValue } from './png-text.js';
import { credentials, isJpegCredential, MAX_PACKET_BYTES, readXmp, scanBmffCredentials } from './provenance.js';

/* ---------------- Phát hiện ---------------- */

const AI_TEXT_KEYS = {
  parameters: 'Tham số tạo ảnh (PNG)',
  fooocus_scheme: 'Định dạng metadata Fooocus (PNG)',
  prompt: 'Prompt / node graph (PNG)',
  workflow: 'Workflow (PNG)',
  invokeai_metadata: 'Metadata InvokeAI',
  invokeai_graph: 'Graph InvokeAI',
  'sd-metadata': 'Metadata Stable Diffusion',
  dream: 'Chuỗi dream InvokeAI'
};

/** Nhóm hiển thị: ai (dấu vết AI) · location · device · other */
function tagsToFindings(tags, container) {
  const f = [];
  if (tags.latitude !== undefined || tags.GPSLatitude !== undefined) {
    const lat = Number(tags.latitude ?? tags.GPSLatitude);
    const lon = Number(tags.longitude ?? tags.GPSLongitude);
    f.push({ group: 'location', label: 'Tọa độ GPS', detail: Number.isFinite(lat) && Number.isFinite(lon) ? `${lat.toFixed(5)}, ${lon.toFixed(5)}` : 'Có' });
  }
  const camera = [tags.Make, tags.Model].filter(value => {
    if (!value) return false;
    const match = container === 'webp' && String(value).match(/^(prompt|workflow):\s*([\[{][\s\S]*)$/);
    if (!match) return true;
    f.push({ group: 'ai', label: match[1] === 'prompt' ? 'Prompt ComfyUI (WebP)' : 'Workflow ComfyUI (WebP)', detail: match[2].slice(0, 120) });
    return false;
  });
  if (camera.length) f.push({ group: 'device', label: 'Thiết bị chụp', detail: camera.join(' ') });
  if (tags.LensModel) f.push({ group: 'device', label: 'Ống kính', detail: String(tags.LensModel) });
  if (tags.BodySerialNumber || tags.LensSerialNumber || tags.SerialNumber) f.push({ group: 'device', label: 'Số serial thiết bị / ống kính', detail: [tags.BodySerialNumber ?? tags.SerialNumber, tags.LensSerialNumber].filter(Boolean).join(' / ') });
  if (tags.DateTimeOriginal || tags.CreateDate) {
    const d = tags.DateTimeOriginal || tags.CreateDate;
    f.push({ group: 'other', label: 'Thời điểm chụp', detail: d instanceof Date ? d.toLocaleString('vi-VN') : String(d) });
  }
  const fooocus = /^Fooocus v[\d.]+$/i.test(tags.Software ?? '');
  if (tags.Software) f.push({ group: fooocus ? 'ai' : 'other', label: 'Phần mềm', detail: String(tags.Software).slice(0, 60) });
  const desc = tags.ImageDescription || tags.Description;
  if (desc) f.push({ group: 'other', label: 'Mô tả ảnh', detail: String(desc).slice(0, 60) });
  if (tags.Artist || tags.Creator || tags.Copyright || tags.Rights) {
    f.push({ group: 'other', label: 'Tác giả / bản quyền', detail: [tags.Artist || tags.Creator, tags.Copyright || tags.Rights].filter(Boolean).join(' · ').slice(0, 100) });
  }
  const comment = tags.userComment ?? tags.UserComment;
  if (comment) {
    const text = decodeExifComment(comment);
    const parameters = text.split(/\r?\n/).at(-1);
    if (fooocus && text) f.push({ group: 'ai', label: 'Tham số Fooocus (EXIF)', detail: text.slice(0, 120) });
    else if (/^Steps:\s*\d+,/.test(parameters) && /,\s*Sampler:/.test(parameters) && /,\s*Seed:/.test(parameters)) {
      f.push({ group: 'ai', label: 'Tham số Stable Diffusion (EXIF)', detail: text.slice(0, 120) });
    } else f.push({ group: 'other', label: 'Chú thích ẩn (UserComment)' });
  }
  return f;
}

const decoder = new TextDecoder();
const latinDecoder = new TextDecoder('iso-8859-1');
const textAt = (bytes, { data, size }, max = 1024) => decoder.decode(bytes.subarray(data, data + Math.min(size, max)));
const icc = { group: 'color', label: 'Hồ sơ màu ICC' };
const block = (label, size, group = 'other') => ({ group, label, detail: `${size} byte` });

function decodeExifComment(value) {
  if (typeof value === 'string') return value.trim();
  if (!(value instanceof Uint8Array)) return '';
  const prefix = ascii(value, 0, 8);
  if (prefix === 'ASCII\0\0\0') return decoder.decode(value.subarray(8)).replace(/\0+$/, '').trim();
  if (prefix !== 'UNICODE\0') return '';
  const body = value.subarray(8);
  // A1111 writes UTF-16BE. For other writers, honor a little-endian BOM.
  const encoding = body[0] === 0xff && body[1] === 0xfe ? 'utf-16le' : 'utf-16be';
  return new TextDecoder(encoding).decode(body).replace(/\0+$/, '').trim();
}

const unreadable = { incomplete: true };
const xmpHeader = 'http://ns.adobe.com/xap/1.0/\0';
const extendedXmpHeader = 'http://ns.adobe.com/xmp/extension/\0';

function* xmpFindings(packet) {
  try {
    yield* readXmp(packet);
  } catch {
    yield unreadable;
  }
}

function* readExtendedXmp(fragments) {
  for (const parts of fragments.values()) {
    parts.sort((a, b) => a.offset - b.offset);
    const length = parts[0].length;
    let end = 0;
    const contiguous = parts.every(({ offset, content, length: total }) => {
      if (!content.length || total !== length || offset !== end) return false;
      end += content.length;
      return end <= length;
    });
    if (!contiguous || end !== length || length > MAX_PACKET_BYTES) {
      yield unreadable;
      continue;
    }
    const packet = new Uint8Array(length);
    for (const { offset, content } of parts) packet.set(content, offset);
    yield* xmpFindings(packet);
  }
}

function* scanJpeg(bytes) {
  const fragments = new Map();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const segment of jpegSegments(bytes)) {
    const { marker, size, data, end } = segment;
    if (isJpegIcc(bytes, segment)) yield icc;
    else if (marker === 0xe1 && ascii(bytes, data, 6) === 'Exif\0\0') yield block('Khối EXIF', size);
    else if (marker === 0xe1 && size >= xmpHeader.length && ascii(bytes, data, xmpHeader.length) === xmpHeader) {
      yield block('Khối XMP', size);
      yield* xmpFindings(bytes.subarray(data + xmpHeader.length, end));
    } else if (marker === 0xe1 && size >= extendedXmpHeader.length && ascii(bytes, data, extendedXmpHeader.length) === extendedXmpHeader) {
      yield block('Khối XMP mở rộng', size);
      const header = data + extendedXmpHeader.length;
      const id = ascii(bytes, header, 32);
      if (header + 40 > end || !/^[0-9a-f]{32}$/i.test(id)) {
        yield unreadable;
        continue;
      }
      if (!fragments.has(id)) fragments.set(id, []);
      fragments.get(id).push({
        length: view.getUint32(header + 32), offset: view.getUint32(header + 36), content: bytes.subarray(header + 40, end)
      });
    } else if (marker === 0xeb && size >= 8 && ascii(bytes, data, 2) === 'JP') {
      yield isJpegCredential(bytes, segment) ? credentials : block('Khối JUMBF (APP11)', size);
    } else if (marker === 0xed && textAt(bytes, segment, 14).startsWith('Photoshop 3.0')) {
      yield block('Photoshop IRB / IPTC (APP13)', size);
    } else if (marker === 0xfe) {
      yield { group: 'other', label: 'Chú thích JPEG (COM)', detail: textAt(bytes, segment).slice(0, 100) };
    } else if (isJpegJfif(bytes, segment) && size > 14) {
      yield block('Ảnh thu nhỏ JFIF', size - 14);
    } else if (isJpegApp(marker) && !isJpegJfif(bytes, segment) && !isJpegColorMarker(bytes, segment)) {
      yield block(`Khối JPEG APP${marker - 0xe0}`, size);
    }
  }
  yield* readExtendedXmp(fragments);
}

async function* scanPng(bytes) {
  for (const chunk of pngChunks(bytes)) {
    const { type, size } = chunk;
    if (type === 'caBX') yield credentials;
    else if (type === 'iCCP') yield icc;
    else if (type === 'eXIf') yield block('Khối EXIF', size);
    else if (type === 'tIME') yield block('Thời điểm chỉnh sửa (tIME)', size);
    else if (['tEXt', 'iTXt', 'zTXt', 'comf'].includes(type)) {
      const key = pngTextKey(bytes, chunk);
      if (type !== 'comf' && key === 'XML:com.adobe.xmp') {
        yield block('Khối XMP', size);
        try {
          yield* xmpFindings(await pngTextValue(bytes, chunk, key));
        } catch {
          yield unreadable;
        }
      } else if (Object.hasOwn(AI_TEXT_KEYS, key)) {
        const label = type === 'comf' ? `${key === 'workflow' ? 'Workflow' : 'Prompt / metadata'} ComfyUI (APNG)` : AI_TEXT_KEYS[key];
        try {
          const value = await pngTextValue(bytes, chunk, key);
          yield { group: 'ai', label, detail: (type === 'iTXt' ? decoder : latinDecoder).decode(value.subarray(0, 512)).slice(0, 120) };
        } catch {
          yield { group: 'ai', label };
          yield unreadable;
        }
      } else yield { group: 'other', label: `Văn bản PNG (${type})`, detail: key };
    } else if (!PNG_IMAGE_CHUNKS.has(type)) yield block(`Khối PNG ${type}`, size);
  }
}

function* scanWebp(bytes) {
  for (const { type, data, size } of webpChunks(bytes)) {
    if (type === 'C2PA') yield credentials;
    else if (type === 'ICCP') yield icc;
    else if (type.trim().toUpperCase() === 'EXIF') yield block('Khối EXIF', size);
    else if (type.trim().toUpperCase() === 'XMP') {
      yield block('Khối XMP', size);
      yield* xmpFindings(bytes.subarray(data, data + size));
    } else if (!WEBP_IMAGE_CHUNKS.has(type)) yield block(`Khối WebP ${type}`, size);
  }
}

const scanners = { jpeg: scanJpeg, png: scanPng, webp: scanWebp };

async function readTags(bytes, buf, container) {
  const options = { xmp: true, iptc: true, jfif: false, ihdr: false, userComment: true, translateValues: false, silentErrors: false };
  if (container !== 'webp') return exifr.parse(buf, options);
  for (const { type, data, size } of webpChunks(bytes)) {
    if (type.trim().toUpperCase() !== 'EXIF') continue;
    const start = ascii(bytes, data, 6) === 'Exif\0\0' ? data + 6 : data;
    return exifr.parse(bytes.subarray(start, data + size), options);
  }
}

export async function inspectMetadata(file) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const container = imageContainer(bytes);
  const findings = [];
  let orientation = 1;
  let partial = !container;
  let readExif = true;
  try {
    const tags = await readTags(bytes, buf, container);
    if (tags) {
      findings.push(...tagsToFindings(tags, container));
      if (tags.Orientation !== undefined) orientation = Number(tags.Orientation) || 0;
    }
  } catch {
    readExif = false;
  }
  try {
    const scanner = scanners[container] ?? scanBmffCredentials;
    for await (const finding of scanner(bytes)) {
      if (finding.incomplete) partial = true;
      else findings.push(finding);
    }
  } catch {
    partial = true;
  }
  // An unreadable EXIF block may still determine the displayed orientation.
  if (!readExif && findings.some(f => f.label === 'Khối EXIF')) {
    partial = true;
    orientation = 0;
  }
  const seen = new Set();
  const detailedLabels = new Set(findings.filter(f => f.detail).map(f => f.label));
  const unique = findings.filter(({ label, detail }) => {
    const key = label + '\0' + (detail || '');
    if (seen.has(key) || (!detail && detailedLabels.has(label))) return false;
    seen.add(key);
    return true;
  }).map(f => ({ ...f, detail: f.detail?.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() }));
  // Prefer the parsed prompt value over the container's duplicate label.
  return {
    findings: unique,
    orientation, partial
  };
}
