/** Đặt tên file và nén theo dung lượng yêu cầu (không dùng DOM). */

export const DEFAULT_NAME = '{ten}-{loai}';

const pad = n => String(n).padStart(2, '0');

/** Thay các biến {ten} {so} {rong} {cao} {ngay} {loai}; bỏ ký tự mà hệ điều hành không cho dùng. */
export function outputName(pattern, { name, index, w, h, tag, ext, date = new Date() }) {
  const base = name.replace(/\.[^.]+$/, '') || 'image';
  const values = {
    ten: base,
    so: pad(index),
    rong: w,
    cao: h,
    loai: tag,
    ngay: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  };
  const fill = p => p.replace(/\{(\w+)\}/g, (all, key) => values[key] ?? all)
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 180);
  return `${fill(pattern.trim() || DEFAULT_NAME) || fill(DEFAULT_NAME)}.${ext}`;
}

/** Tránh trùng tên trong cùng một file ZIP. */
export function uniqueName(name, used) {
  let out = name;
  const dot = name.lastIndexOf('.');
  for (let n = 2; used.has(out.toLowerCase()); n++) out = `${name.slice(0, dot)}-${n}${name.slice(dot)}`;
  used.add(out.toLowerCase());
  return out;
}

/**
 * Tìm chất lượng cao nhất có dung lượng ≤ maxBytes. Nếu mức thấp nhất vẫn vượt thì thu nhỏ ảnh dần.
 * @param {(quality:number, scale:number) => Promise<Blob>} encode
 * @returns {Promise<{blob:Blob, quality:number, scale:number, hit:boolean}>}
 */
export async function fitToSize(encode, maxBytes, { min = 0.4, max = 0.95, steps = 6, minScale = 0.1 } = {}) {
  const top = await encode(max, 1);
  if (top.size <= maxBytes) return { blob: top, quality: max, scale: 1, hit: true };
  let scale = 1;
  let floor = await encode(min, 1);
  while (floor.size > maxBytes && scale > minScale) {
    scale = Math.max(minScale, scale * Math.min(0.9, Math.sqrt(maxBytes / floor.size) * 0.97));
    floor = await encode(min, scale);
  }
  if (floor.size > maxBytes) return { blob: floor, quality: min, scale, hit: false };
  let best = { blob: floor, quality: min };
  let lo = min, hi = max;
  for (let i = 0; i < steps; i++) {
    const quality = (lo + hi) / 2;
    const blob = await encode(quality, scale);
    if (blob.size <= maxBytes) { best = { blob, quality }; lo = quality; } else hi = quality;
  }
  return { ...best, scale, hit: true };
}
