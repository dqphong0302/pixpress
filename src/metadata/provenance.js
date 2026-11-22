import { SaxesParser } from 'saxes';
import { ascii } from './container.js';

export const MAX_PACKET_BYTES = 1024 * 1024;
const decoder = new TextDecoder();
const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const iptc = 'http://iptc.org/std/Iptc4xmpExt/2008-02-29/';
const terms = 'http://purl.org/dc/terms/';
const labels = new Map([
  ['AIPromptInformation', 'Prompt AI (IPTC)'],
  ['AIPromptWriterName', 'Người viết prompt (IPTC)'],
  ['AISystemUsed', 'Hệ thống AI (IPTC)'],
  ['AISystemVersionUsed', 'Phiên bản hệ thống AI (IPTC)'],
]);
const aiTypes = new Map([
  ['trainedAlgorithmicMedia', 'Khai báo tạo bằng AI'],
  ['compositeWithTrainedAlgorithmicMedia', 'Khai báo chỉnh sửa bằng AI tạo sinh'],
]);

export const credentials = {
  group: 'credentials', label: 'C2PA / Content Credentials', detail: 'Có khối nguồn gốc · chưa xác minh chữ ký'
};

function xmpProperty({ uri, local }) {
  if (uri === iptc && (labels.has(local) || local === 'DigitalSourceType')) return local;
  if (uri === terms && local === 'provenance') return local;
}

function xmpFinding(property, value) {
  if (property === 'provenance') {
    if (!/^(?:https?:\/\/[^\s]+|data:application\/c2pa[;,][^\s]+|[^\s]+\.c2pa(?:[?#][^\s]*)?)$/i.test(value)) return;
    // Metadata-supplied references are never resolved or linked by the app.
    return { group: 'credentials', label: 'Tham chiếu nguồn gốc (XMP)', detail: 'Có liên kết trong tệp · chưa kiểm tra đích' };
  }
  if (property === 'DigitalSourceType') {
    const match = value.match(/^https?:\/\/cv\.iptc\.org\/newscodes\/digitalsourcetype\/([\w]+)\/?$/);
    const code = match?.[1] ?? value;
    const classification = aiTypes.get(code);
    return {
      group: classification ? 'ai' : 'other',
      label: 'Nguồn ảnh khai báo (IPTC)',
      detail: classification ? `${classification} (${code})` : code.slice(0, 120),
    };
  }
  return { group: 'ai', label: labels.get(property), detail: value.slice(0, 120) };
}

export function readXmp(bytes) {
  if (!bytes.length || bytes.length > MAX_PACKET_BYTES) throw new Error('Kích thước XMP không hợp lệ.');
  const findings = [];
  const parser = new SaxesParser({ xmlns: true });
  const stack = [];
  let field;
  let listItem;
  const add = (property, value) => {
    const text = value.trim();
    if (text) {
      const finding = xmpFinding(property, text);
      if (finding) findings.push(finding);
    }
  };
  parser.on('doctype', () => { throw new Error('XMP không hỗ trợ DTD.'); });
  parser.on('opentag', tag => {
    const parent = stack.at(-1);
    stack.push(tag);
    const attributes = Object.values(tag.attributes);
    const resource = attributes.find(attr => attr.uri === rdf && attr.local === 'resource')?.value;
    if (tag.uri === rdf && tag.local === 'Description') {
      for (const attr of attributes) {
        const property = xmpProperty(attr);
        if (property) add(property, attr.value);
      }
    }
    if (field) {
      if (tag.uri === rdf && tag.local === 'li') {
        listItem = { tag, text: resource ?? '', preferred: tag.attributes['xml:lang']?.value === 'x-default' };
      }
    } else if (parent?.uri === rdf && parent.local === 'Description') {
      const property = xmpProperty(tag);
      if (property) field = { tag, property, text: resource ?? '', alternate: '' };
    }
  });
  const append = text => {
    if (listItem) listItem.text += text;
    else if (field && stack.at(-1) === field.tag) field.text += text;
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', tag => {
    if (listItem?.tag === tag) {
      if (!field.alternate || listItem.preferred) field.alternate = listItem.text.trim();
      listItem = undefined;
    }
    if (field?.tag === tag) {
      add(field.property, field.alternate || field.text);
      field = undefined;
    }
    stack.pop();
  });
  parser.write(decoder.decode(bytes).replace(/\0+$/, '')).close();
  return findings;
}

const storeUuid = [0x63, 0x32, 0x70, 0x61, 0x00, 0x11, 0x00, 0x10, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];
const bmffUuid = [0xd8, 0xfe, 0xc3, 0xd6, 0x1b, 0x0e, 0x48, 0x3c, 0x92, 0x97, 0x58, 0x28, 0x87, 0x7e, 0xc4, 0x81];
const hasUuid = (bytes, start, uuid) => uuid.every((value, i) => bytes[start + i] === value);

export function isJpegCredential(bytes, { data, end }) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const content = data + 8;
  if (content + 8 > end || view.getUint32(data + 4) !== 1 || ascii(bytes, content + 4, 4) !== 'jumb') return false;
  const description = content + (view.getUint32(content) === 1 ? 16 : 8);
  const uuid = description + 8;
  if (uuid + 22 > end || ascii(bytes, description + 4, 4) !== 'jumd') return false;
  const minimumSize = 30;
  return view.getUint32(description) >= minimumSize
    && hasUuid(bytes, uuid, storeUuid) && (bytes[uuid + 16] & 2) !== 0
    && ascii(bytes, uuid + 17, 5) === 'c2pa\0';
}

const imageBrands = new Set(['avif', 'avis', 'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

function* bmffBoxes(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let start = 0; start < bytes.length;) {
    if (start + 8 > bytes.length) throw new Error('Thiếu đầu khối BMFF.');
    const size = view.getUint32(start);
    const type = ascii(bytes, start + 4, 4);
    const data = start + (size === 1 ? 16 : 8);
    if (data > bytes.length) throw new Error('Thiếu kích thước khối BMFF.');
    const length = size === 1 ? Number(view.getBigUint64(start + 8)) : size || bytes.length - start;
    const end = start + length;
    if (end < data || end > bytes.length) throw new Error('Kích thước khối BMFF không hợp lệ.');
    yield { type, data, end };
    start = end;
  }
}

export function* scanBmffCredentials(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ascii(bytes, 4, 4) !== 'ftyp') return;
  let isImage = false;
  for (const { type, data, end } of bmffBoxes(bytes)) {
    if (type === 'ftyp' && data + 8 <= end) {
      isImage = imageBrands.has(ascii(bytes, data, 4));
      for (let brand = data + 8; brand + 4 <= end && !isImage; brand += 4) {
        isImage = imageBrands.has(ascii(bytes, brand, 4));
      }
      if (!isImage) return;
    }
    if (!isImage || type !== 'uuid' || data + 27 > end || !hasUuid(bytes, data, bmffUuid)) continue;
    if (view.getUint32(data + 16) !== 0) continue;
    const purpose = ascii(bytes, data + 20, Math.min(9, end - data - 20));
    if ((purpose === 'manifest\0' || purpose === 'original\0') && data + 37 < end) yield credentials;
    else if (purpose.startsWith('update\0') && data + 27 < end) yield credentials;
  }
}
