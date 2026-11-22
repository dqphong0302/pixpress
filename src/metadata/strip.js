import {
  imageContainer, jpegSegments, pngChunks, webpChunks,
  isJpegIcc, isJpegApp, isJpegJfif, isJpegColorMarker, PNG_IMAGE_CHUNKS, WEBP_IMAGE_CHUNKS
} from './container.js';

function stripJpeg(bytes, removeIcc) {
  const parts = [bytes.subarray(0, 2)];
  for (const segment of jpegSegments(bytes)) {
    const { marker, start, data, end } = segment;
    if (isJpegJfif(bytes, segment)) {
      // Keep density and color interpretation, dropping any embedded thumbnail.
      const jfif = bytes.slice(data - 4, data + 14);
      jfif.set([0, 16], 2);
      jfif.fill(0, 16);
      parts.push(jfif);
    } else if (
      (!isJpegApp(marker) && marker !== 0xfe)
      || isJpegColorMarker(bytes, segment)
      || (!removeIcc && isJpegIcc(bytes, segment))
    ) {
      parts.push(bytes.subarray(start, end));
    }
  }
  return new Blob(parts, { type: 'image/jpeg' });
}

function stripPng(bytes, removeIcc) {
  const parts = [bytes.subarray(0, 8)];
  for (const { type, start, end } of pngChunks(bytes)) {
    if (PNG_IMAGE_CHUNKS.has(type) || (!removeIcc && type === 'iCCP')) {
      parts.push(bytes.subarray(start, end));
    }
  }
  return new Blob(parts, { type: 'image/png' });
}

function stripWebp(bytes, removeIcc) {
  const header = bytes.slice(0, 12);
  const parts = [header];
  let size = 4;
  for (const { type, start, end } of webpChunks(bytes)) {
    if (!WEBP_IMAGE_CHUNKS.has(type) && (removeIcc || type !== 'ICCP')) continue;
    let chunk = bytes.subarray(start, end);
    if (type === 'VP8X') {
      chunk = chunk.slice();
      const flagsToClear = 0x08 | 0x04 | (removeIcc ? 0x20 : 0);
      chunk[8] &= ~flagsToClear;
    }
    size += chunk.length;
    parts.push(chunk);
  }
  new DataView(header.buffer).setUint32(4, size, true);
  return new Blob(parts, { type: 'image/webp' });
}

export async function stripLossless(file, { removeIcc = false } = {}) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  switch (imageContainer(bytes)) {
    case 'jpeg': return stripJpeg(bytes, removeIcc);
    case 'png': return stripPng(bytes, removeIcc);
    case 'webp': return stripWebp(bytes, removeIcc);
    default: return null;
  }
}
