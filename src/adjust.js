/**
 * Chỉnh màu và ánh sáng. Mỗi thanh trượt đi từ -100 đến 100 (độ nét: 0 đến 100), 0 là giữ nguyên.
 * Các hàm trên mảng điểm ảnh không dùng DOM nên kiểm thử được bằng Node.
 */

export const ADJUST_KEYS = ['brightness', 'contrast', 'saturation', 'warmth', 'sharpen'];
export const NO_ADJUST = Object.freeze({ brightness: 0, contrast: 0, saturation: 0, warmth: 0, sharpen: 0 });

export const hasTone = a => Boolean(a && (a.brightness || a.contrast || a.saturation || a.warmth));
export const hasAdjust = a => hasTone(a) || Boolean(a?.sharpen);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Bảng tra cho một kênh: cân màu → độ sáng (gamma, không làm cháy điểm trắng) → tương phản. */
function toneTable({ brightness, contrast }, gain) {
  const gamma = 2 ** (-brightness / 100);
  const slope = contrast >= 0 ? 1 + contrast / 100 : 1 + contrast / 125;
  const table = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    const lit = clamp((i / 255) * gain, 0, 1) ** gamma;
    table[i] = Math.round(((lit - 0.5) * slope + 0.5) * 255);
  }
  return table;
}

/** Sửa trực tiếp mảng RGBA. */
export function applyTone(data, adjust) {
  if (!hasTone(adjust)) return data;
  const warm = adjust.warmth / 100;
  const red = toneTable(adjust, 1 + 0.2 * warm);
  const green = toneTable(adjust, 1);
  const blue = toneTable(adjust, 1 - 0.2 * warm);
  const sat = 1 + adjust.saturation / 100;
  for (let i = 0; i < data.length; i += 4) {
    const r = red[data[i]], g = green[data[i + 1]], b = blue[data[i + 2]];
    if (sat === 1) {
      data[i] = r; data[i + 1] = g; data[i + 2] = b;
    } else {
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      data[i] = Math.round(y + (r - y) * sat);
      data[i + 1] = Math.round(y + (g - y) * sat);
      data[i + 2] = Math.round(y + (b - y) * sat);
    }
  }
  return data;
}

/** Tăng nét bằng cách cộng phần chênh lệch độ sáng giữa điểm ảnh và 8 điểm lân cận. */
export function applySharpen(data, w, h, amount) {
  if (!amount || w < 3 || h < 3) return data;
  const k = (amount / 100) * 1.5;
  const luma = new Float32Array(w * h);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const mean = (luma[i - w - 1] + luma[i - w] + luma[i - w + 1] + luma[i - 1] + luma[i] + luma[i + 1]
        + luma[i + w - 1] + luma[i + w] + luma[i + w + 1]) / 9;
      const d = (luma[i] - mean) * k;
      const p = i * 4;
      data[p] = clamp(Math.round(data[p] + d), 0, 255);
      data[p + 1] = clamp(Math.round(data[p + 1] + d), 0, 255);
      data[p + 2] = clamp(Math.round(data[p + 2] + d), 0, 255);
    }
  }
  return data;
}

/** Tự cân bằng: kéo vùng tối/sáng về đủ dải, đưa trung vị gần mức giữa, giảm ám màu. Chỉ chỉnh vừa phải. */
export function autoAdjust(data) {
  const hist = new Uint32Array(256);
  let r = 0, b = 0, n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    hist[Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])]++;
    r += data[i]; b += data[i + 2]; n++;
  }
  if (!n) return { ...NO_ADJUST };
  const at = q => {
    let sum = 0;
    for (let i = 0; i < 256; i++) { sum += hist[i]; if (sum >= q * n) return i / 255; }
    return 1;
  };
  const mid = clamp(at(0.5), 0.05, 0.95);
  // Đi một nửa quãng đường tới mức giữa để giữ không khí của ảnh.
  const brightness = clamp(Math.round(-100 * Math.log2(Math.log(0.5) / Math.log(mid)) * 0.5), -40, 40);
  const gamma = 2 ** (-brightness / 100);
  const range = Math.max(0.05, at(0.99) ** gamma - at(0.01) ** gamma);
  const contrast = clamp(Math.round((0.95 / range - 1) * 60), 0, 35);
  const warmth = r + b ? clamp(Math.round(((b - r) / (r + b)) * 250), -25, 25) : 0;
  return { ...NO_ADJUST, brightness, contrast, warmth };
}

function editPixels(canvas, edit) {
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  edit(img.data);
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export const toneCanvas = (canvas, adjust) =>
  (hasTone(adjust) ? editPixels(canvas, data => applyTone(data, adjust)) : canvas);
export const sharpenCanvas = (canvas, adjust) =>
  (adjust?.sharpen ? editPixels(canvas, data => applySharpen(data, canvas.width, canvas.height, adjust.sharpen)) : canvas);

/* ---------------- Xoay nghiêng ---------------- */

/** Mức phóng tối thiểu để ảnh xoay `deg` độ vẫn phủ kín khung w×h. */
export function coverScale(w, h, deg) {
  const a = Math.abs((deg * Math.PI) / 180);
  const cos = Math.cos(a), sin = Math.sin(a);
  return Math.max((w * cos + h * sin) / w, (w * sin + h * cos) / h);
}

/** Xoay quanh tâm, giữ nguyên kích thước khung và không để lộ góc trống. */
export function straighten(canvas, deg) {
  if (!deg) return canvas;
  const { width: w, height: h } = canvas;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(w / 2, h / 2);
  ctx.rotate((deg * Math.PI) / 180);
  const k = coverScale(w, h, deg);
  ctx.scale(k, k);
  ctx.drawImage(canvas, -w / 2, -h / 2);
  return out;
}
