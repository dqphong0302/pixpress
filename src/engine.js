/**
 * PixPress — client-side image pipeline
 * decode → xoay/lật → cắt → resize → encode → đo chất lượng
 * Designed by Quoc-Phong Dang, M.Sc. (phongdang.io.vn)
 */

import { measureQuality } from './quality.js';
import { exactPixels } from './crop.js';
import { isHeic, decodeHeic } from './heic.js';
import { stripLossless } from './metadata/strip.js';
import { addGaussianNoise } from './metadata/noise.js';
import { applyRedactions } from './redact.js';
import { replaceBackground } from './ai.js';
import { toneCanvas, sharpenCanvas, straighten } from './adjust.js';
import { drawWatermark } from './watermark.js';
import { fitToSize } from './output.js';

export const LIMITS = {
  maxFiles: 30,
  maxFileSize: 50 * 1024 * 1024,
  maxPixels: 80 * 1e6
};

export const FB_MAX_SIDE = 2048;

/**
 * Ảnh thẻ Việt Nam: JPG/JPEG, ≤ 2 MB, nhìn thẳng, không mũ, không kính, nền trắng.
 * Hồ sơ giấy (CCCD, hộ chiếu, bằng lái…) dùng 3×4 cm → tỷ lệ 0,75; cổng evisa.gov.vn dùng 4×6 cm → tỷ lệ 2:3.
 * Hai khổ khác tỷ lệ nên mỗi khổ có khung cắt riêng; phần căn mặt (mắt vạch 1/3, cằm ~62%) giống nhau.
 * Cổng không quy định số pixel; 600×800 và 600×900 (≈ 381 dpi) đủ nét cho bước nhận diện khuôn mặt và rất nhẹ.
 */
export const VISA_VN = { w: 600, h: 900, maxBytes: 2 * 1024 * 1024 };
export const VISA_3X4 = { w: 600, h: 800, maxBytes: 2 * 1024 * 1024 };

/** Khổ đang chọn theo tùy chọn resize (mỗi khổ một tỷ lệ: 3×4 = 0,75 · 4×6 = 2:3). */
export const visaSize = opt => (opt.visaSize === '3x4' ? VISA_3X4 : VISA_VN);
export const isVisaMode = opt => opt.resizeMode === 'visa' || opt.resizeMode === 'visa34';

/** Độ lệch chuẩn nhiễu Gauss (thang 0–255) cho chế độ khử watermark AI. */
export const NOISE_SIGMA = { light: 1.5, medium: 3, strong: 5 };

export const FORMATS = {
  jpeg: { mime: 'image/jpeg', ext: 'jpg', label: 'JPG', lossy: true },
  webp: { mime: 'image/webp', ext: 'webp', label: 'WebP', lossy: true },
  avif: { mime: 'image/avif', ext: 'avif', label: 'AVIF', lossy: true },
  png: { mime: 'image/png', ext: 'png', label: 'PNG', lossy: false }
};

/** Kiểm tra trình duyệt có mã hóa được định dạng này qua canvas không (AVIF thường chỉ có trên Safari/Firefox mới). */
export async function detectEncoders() {
  const c = document.createElement('canvas');
  c.width = c.height = 2;
  const out = {};
  for (const [key, f] of Object.entries(FORMATS)) {
    out[key] = await new Promise(res => c.toBlob(b => res(Boolean(b && b.type === f.mime)), f.mime, 0.8));
  }
  return out;
}

export async function decode(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // Chrome/Firefox không đọc được HEIC của iPhone → giải mã bằng libheif.
    if (await isHeic(file)) {
      try { return await decodeHeic(file); } catch { /* rơi xuống thông báo chung */ }
    }
    throw new Error('Không giải mã được ảnh (file hỏng hoặc trình duyệt không hỗ trợ định dạng này).');
  }
}

const LABEL_BY_MIME = { 'image/jpeg': ['JPG', 'jpg'], 'image/png': ['PNG', 'png'], 'image/webp': ['WebP', 'webp'] };

/** Chế độ "Chỉ xóa metadata": bỏ khối metadata trên byte, không giải mã/nén lại. Trả null nếu định dạng không hỗ trợ. */
export async function processLossless(file, bitmap, { removeIcc } = {}) {
  const blob = await stripLossless(file, { removeIcc });
  if (!blob) return null;
  const [formatLabel, ext] = LABEL_BY_MIME[blob.type];
  return {
    blob, mime: blob.type, ext, formatLabel,
    w: bitmap.width, h: bitmap.height, origW: bitmap.width, origH: bitmap.height,
    origSize: file.size, newSize: blob.size,
    deltaPct: file.size > 0 ? ((file.size - blob.size) / file.size) * 100 : 0,
    ssim: 1, psnr: Infinity, lossless: true
  };
}

export function formatKeyFromMime(mime) {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/avif') return 'avif';
  return 'jpeg';
}

/** Vẽ bitmap: xoay (0/90/180/270) trước, rồi lật ngang ảnh đã xoay. */
export function orient(bitmap, rotate = 0, flipH = false) {
  const rot = ((rotate % 360) + 360) % 360;
  const swap = rot % 180 !== 0;
  const w = swap ? bitmap.height : bitmap.width;
  const h = swap ? bitmap.width : bitmap.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.translate(w / 2, h / 2);
  if (flipH) ctx.scale(-1, 1);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  ctx.setTransform(1, 0, 0, 1, 0, 0); // người vẽ tiếp (vd. vùng che) dùng tọa độ gốc
  return canvas;
}

/** Tính kích thước đích theo chế độ resize (không bao giờ phóng to trừ chế độ "exact"). */
export function targetSize(w, h, opt) {
  const mode = opt.resizeMode;
  if (isVisaMode(opt)) { const s = visaSize(opt); return { w: s.w, h: s.h }; }
  let limit = 0;
  if (mode === 'fb') limit = FB_MAX_SIDE;
  else if (mode === 'max') limit = Math.max(16, opt.maxSide | 0);
  if (limit) {
    const long = Math.max(w, h);
    if (long <= limit) return { w, h };
    const k = limit / long;
    return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
  }
  if (mode === 'exact') {
    let tw = Math.max(1, opt.exactW | 0);
    let th = Math.max(1, opt.exactH | 0);
    if (opt.keepRatio) th = Math.max(1, Math.round((tw * h) / w));
    return { w: tw, h: th };
  }
  if (mode === 'percent') {
    const k = Math.min(100, Math.max(1, opt.percent | 0)) / 100;
    return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
  }
  return { w, h };
}

/** Cắt vùng (sx,sy,sw,sh) rồi thu nhỏ từng nấc ×0.5 để tránh răng cưa khi giảm mạnh. */
function cropAndResize(src, sx, sy, sw, sh, tw, th) {
  let cur = src;
  let cx = sx, cy = sy, cw = sw, ch = sh;
  while (cw / 2 >= tw && ch / 2 >= th) {
    const nw = Math.round(cw / 2);
    const nh = Math.round(ch / 2);
    const step = document.createElement('canvas');
    step.width = nw;
    step.height = nh;
    const sctx = step.getContext('2d');
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(cur, cx, cy, cw, ch, 0, 0, nw, nh);
    cur = step;
    cx = 0; cy = 0; cw = nw; ch = nh;
  }
  const out = document.createElement('canvas');
  out.width = tw;
  out.height = th;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, cx, cy, cw, ch, 0, 0, tw, th);
  return out;
}

/** Dựng canvas tham chiếu (đã xoay, cắt, resize) — chưa nén. */
export function render(bitmap, edit, opt) {
  let oriented = orient(bitmap, edit.rotate, edit.flipH);
  // Chỉnh màu trước khi thay nền/che vùng để màu nền và vùng tô đen giữ đúng; còn lại chỉnh ở cỡ xuất cho nhanh.
  const toneFirst = Boolean(opt.bgColor || edit.redact?.length);
  if (toneFirst) toneCanvas(oriented, edit.adjust);
  // Nền bằng AI (ảnh thẻ): mặt nạ người đã tính sẵn cho đúng hướng xoay/lật hiện tại.
  if (opt.bgColor && edit.bgMask) replaceBackground(oriented, edit.bgMask, opt.bgColor);
  // Che vùng nhạy cảm trên ảnh đủ độ phân giải, trước khi cắt/thu nhỏ.
  applyRedactions(oriented, edit.redact);
  // Xoay nghiêng sau khi che để vùng che luôn bám đúng nội dung.
  oriented = straighten(oriented, edit.straighten);
  const crop = edit.crop || { x: 0, y: 0, w: 1, h: 1 };
  let { w: sw, h: sh } = exactPixels(crop, oriented.width, oriented.height);
  let sx = Math.min(oriented.width - sw, Math.max(0, Math.round(crop.x * oriented.width)));
  let sy = Math.min(oriented.height - sh, Math.max(0, Math.round(crop.y * oriented.height)));
  if (isVisaMode(opt)) {
    // Vùng chọn chưa đúng tỷ lệ khổ thẻ → cắt giữa cho đúng tỷ lệ, không kéo méo khuôn mặt.
    const ratio = visaSize(opt).w / visaSize(opt).h;
    if (Math.abs(sw / sh - ratio) > 0.005) {
      const nw = Math.min(sw, Math.round(sh * ratio));
      const nh = Math.round(nw / ratio);
      sx += Math.round((sw - nw) / 2);
      sy += Math.round((sh - nh) / 2);
      sw = nw;
      sh = nh;
    }
  }
  const t = targetSize(sw, sh, opt);
  const canvas = cropAndResize(oriented, sx, sy, sw, sh, t.w, t.h);
  if (!toneFirst) toneCanvas(canvas, edit.adjust);
  sharpenCanvas(canvas, edit.adjust);
  drawWatermark(canvas, opt.watermark);
  return { canvas, cropW: sw, cropH: sh };
}

/**
 * Nền phổ biến ở VN: trắng cho giấy tờ quốc tế (hộ chiếu, CCCD, visa điện tử evisa),
 * xanh dương cho hồ sơ nội địa (xin việc, học sinh – sinh viên, bằng lái, bảo hiểm).
 * `none` = giữ nguyên nền ảnh gốc.
 */
export const BG_COLORS = { none: null, trang: '#ffffff', xanh: '#004792', xanhdam: '#003366' };
const ALLOWED_BG = Object.values(BG_COLORS).filter(Boolean);

/**
 * Ước lượng nền có phải một màu trơn hợp lệ không, xét riêng hai mép bên (nửa trên ảnh, nơi
 * thường là phông) và dải trên cùng (chạm tóc nếu ảnh chụp quá sát). Đạt khi màu trung bình
 * của vùng đo lệch không quá 30/255 ở mọi kênh so với MỘT trong các màu cho phép.
 * Truyền một màu khi người dùng đã chọn nền, truyền cả bảng màu khi giữ nguyên nền ảnh gốc.
 */
export function checkBackground(canvas, colors = ALLOWED_BG) {
  const W = canvas.width, H = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const side = Math.max(1, Math.round(W * 0.07));
  const targets = colors.map(c => {
    const hex = c.replace('#', '');
    return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  });
  const measure = regions => {
    let r = 0, g = 0, b = 0, n = 0;
    for (const [x, y, w, h] of regions) {
      const d = ctx.getImageData(x, y, w, h).data;
      for (let i = 0; i < d.length; i += 16) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    }
    const m = [r / n, g / n, b / n];
    return targets.some(t => Math.max(...m.map((v, i) => Math.abs(v - t[i]))) <= 30);
  };
  const sides = measure([[0, 0, side, Math.round(H * 0.5)], [W - side, 0, side, Math.round(H * 0.5)]]);
  const top = measure([[0, 0, W, Math.max(1, Math.round(H * 0.04))]]);
  return { ok: sides && top, sides, top };
}

function encode(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Mã hóa ảnh thất bại.'))), mime, mime === 'image/png' ? undefined : quality);
  });
}

/** JPG không có kênh alpha → lót nền trắng để vùng trong suốt không thành màu đen. */
function flatten(canvas) {
  const c = document.createElement('canvas');
  c.width = canvas.width;
  c.height = canvas.height;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(canvas, 0, 0);
  return c;
}

/**
 * Xử lý trọn gói 1 ảnh.
 * @param {File} file
 * @param {ImageBitmap} bitmap
 * @param {{rotate:number, flipH:boolean, crop:null|{x,y,w,h}}} edit
 * @param {{format:string, quality:number, resizeMode:string, maxSide:number, exactW:number, exactH:number, keepRatio:boolean, percent:number}} opt
 */
export async function processImage(file, bitmap, edit, opt) {
  const fmtKey = opt.format === 'keep' ? formatKeyFromMime(file.type) : opt.format;
  const fmt = FORMATS[fmtKey] || FORMATS.jpeg;

  const { canvas } = render(bitmap, edit, opt);
  const full = fmt.mime === 'image/jpeg' ? flatten(canvas) : canvas;
  // Thêm nhiễu vào bản sao để đo chất lượng so với ảnh chưa thêm nhiễu.
  let noisy = full;
  if (opt.privacy === 'paranoid') {
    noisy = document.createElement('canvas');
    noisy.width = full.width;
    noisy.height = full.height;
    noisy.getContext('2d').drawImage(full, 0, 0);
    addGaussianNoise(noisy, NOISE_SIGMA[opt.noise] ?? NOISE_SIGMA.light);
  }
  let source = full;
  let target = noisy;
  let blob;
  let fit = null;
  if (opt.targetBytes && fmt.lossy) {
    const scaled = (canvas, k) => (k === 1 ? canvas
      : cropAndResize(canvas, 0, 0, canvas.width, canvas.height, Math.max(1, Math.round(canvas.width * k)), Math.max(1, Math.round(canvas.height * k))));
    fit = await fitToSize((q, k) => encode(scaled(noisy, k), fmt.mime, q), opt.targetBytes);
    blob = fit.blob;
    source = scaled(full, fit.scale);
    target = full === noisy ? source : scaled(noisy, fit.scale);
  } else {
    blob = await encode(target, fmt.mime, opt.quality);
  }
  // Some encoders attach an ICC profile or write container metadata of their own.
  if (opt.removeIcc) blob = await stripLossless(blob, { removeIcc: true }) ?? blob;
  let visa = null;
  if (isVisaMode(opt)) {
    const lim = visaSize(opt).maxBytes;
    // Bảo đảm ≤ 2 MB (thực tế 600×900 chỉ vài trăm KB) và báo các điểm cổng evisa hay từ chối.
    for (let q = opt.quality; blob.size > lim && q > 0.5 && fmt.lossy; q -= 0.08) blob = await encode(target, fmt.mime, q);
    visa = { background: checkBackground(source, opt.bgColor ? [opt.bgColor] : undefined), jpeg: fmt.mime === 'image/jpeg', sizeOk: blob.size <= lim };
  }

  const output = FORMATS[formatKeyFromMime(blob.type)];
  const quality = output.lossy || target !== source ? await measureQuality(source, blob) : { ssim: 1, psnr: Infinity };

  const origSize = file.size;
  const newSize = blob.size;
  return {
    blob,
    mime: blob.type,
    ext: output.ext,
    formatLabel: output.label,
    w: source.width,
    h: source.height,
    origW: bitmap.width,
    origH: bitmap.height,
    origSize,
    newSize,
    deltaPct: origSize > 0 ? ((origSize - newSize) / origSize) * 100 : 0,
    visa,
    // Kết quả nén theo dung lượng: đã thu nhỏ? có đạt không?
    fit: opt.targetBytes ? { hit: newSize <= opt.targetBytes, scaled: Boolean(fit && fit.scale < 1), lossy: fmt.lossy } : null,
    ...quality
  };
}
