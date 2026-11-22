// Read the same container boundaries for both the audit and the lossless export.
export const ascii = (bytes, offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));

export const PNG_IMAGE_CHUNKS = new Set([
  'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'pHYs',
  'sBIT', 'hIST', 'sPLT', 'bKGD', 'acTL', 'fcTL', 'fdAT'
]);
export const WEBP_IMAGE_CHUNKS = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF']);

export function imageContainer(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
  if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'webp';
  return null;
}

export function* pngChunks(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let start = 8; start + 12 <= bytes.length;) {
    const size = view.getUint32(start);
    const data = start + 8;
    const end = data + size + 4;
    if (end > bytes.length) break;
    const type = ascii(bytes, start + 4, 4);
    yield { type, start, data, size, end };
    if (type === 'IEND') return;
    start = end;
  }
  throw new Error('PNG thiếu khối kết thúc hoặc có khối dữ liệu hỏng.');
}

export function* webpChunks(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const limit = view.getUint32(4, true) + 8;
  let start = 12;
  while (limit <= bytes.length && start + 8 <= limit) {
    const size = view.getUint32(start + 4, true);
    const data = start + 8;
    const end = data + size + (size & 1);
    if (end > limit) break;
    yield { type: ascii(bytes, start, 4), start, data, size, end };
    start = end;
  }
  if (start !== limit) throw new Error('WebP có khối dữ liệu hỏng.');
}

export function* jpegSegments(bytes) {
  let offset = 2;
  while (offset < bytes.length && bytes[offset] === 0xff) {
    const start = offset;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      yield { marker, start, end: offset };
      return;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      yield { marker, start, end: offset };
      continue;
    }
    if (!marker || offset + 2 > bytes.length) break;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    const end = offset + length;
    if (length < 2 || end > bytes.length) break;
    yield { marker, start, data: offset + 2, size: length - 2, end };
    offset = end;
    if (marker !== 0xda) continue;

    // Progressive JPEG can have APP or COM segments between scans.
    while (offset < bytes.length) {
      const next = bytes.indexOf(0xff, offset);
      if (next < 0) break;
      let code = next + 1;
      while (bytes[code] === 0xff) code++;
      if (bytes[code] !== 0 && !(bytes[code] >= 0xd0 && bytes[code] <= 0xd7)) {
        yield { start: end, end: next };
        offset = next;
        break;
      }
      offset = code + 1;
    }
  }
  throw new Error('JPEG thiếu dấu kết thúc hoặc có đoạn dữ liệu hỏng.');
}

export const isJpegIcc = (bytes, segment) => segment.marker === 0xe2
  && segment.size >= 12 && ascii(bytes, segment.data, 12) === 'ICC_PROFILE\0';

export const isJpegApp = marker => marker >= 0xe0 && marker <= 0xef;
export const isJpegColorMarker = (bytes, { marker, data, size }) =>
  marker === 0xee && size === 12 && ascii(bytes, data, 5) === 'Adobe';

export const isJpegJfif = (bytes, { marker, data, size }) =>
  marker === 0xe0 && size >= 14 && ascii(bytes, data, 5) === 'JFIF\0';
