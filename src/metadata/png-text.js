import { ascii } from './container.js';
import { MAX_PACKET_BYTES } from './provenance.js';

export function pngTextKey(bytes, { data, size }) {
  const keyEnd = bytes.subarray(data, data + Math.min(size, 80)).indexOf(0);
  if (keyEnd > 0) return ascii(bytes, data, keyEnd);
}

async function inflateText(bytes) {
  if (bytes.length > MAX_PACKET_BYTES) throw new Error('Khối văn bản PNG quá lớn.');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const parts = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_PACKET_BYTES) {
        await reader.cancel();
        throw new Error('Khối văn bản PNG quá lớn sau khi giải nén.');
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const text = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    text.set(part, offset);
    offset += part.length;
  }
  return text;
}

export async function pngTextValue(bytes, { type, data, size }, key) {
  const payload = bytes.subarray(data + key.length + 1, data + size);
  if (type === 'tEXt' || type === 'comf') return payload;
  if (type === 'zTXt' && payload[0] === 0) return inflateText(payload.subarray(1));
  if (type === 'iTXt' && (payload[0] === 0 || payload[0] === 1) && payload[1] === 0) {
    const langEnd = payload.indexOf(0, 2);
    const titleEnd = langEnd < 0 ? -1 : payload.indexOf(0, langEnd + 1);
    if (titleEnd >= 0) {
      const text = payload.subarray(titleEnd + 1);
      return payload[0] === 1 ? inflateText(text) : text;
    }
  }
  throw new Error('Khối văn bản PNG không hợp lệ.');
}
