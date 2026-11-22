/**
 * PixPress — UI controller
 * Designed by Quoc-Phong Dang, M.Sc. (phongdang.io.vn)
 */

import JSZip from 'jszip';
import { LIMITS, BG_COLORS, visaSize, isVisaMode, decode, orient, render, processImage, processLossless, detectEncoders } from './engine.js';
import { inspectMetadata } from './metadata/inspect.js';
import { renderMetadataReport } from './ui/metadata-report.js';
import { createRedactor, transformShapes, applyRedactions } from './redact.js';
import { openCollage } from './collage.js';

import { analyzeFace, findFaces, personMask, visaCrop } from './ai.js';
import { qualityGrade } from './quality.js';
import { createCropper } from './crop.js';

const $ = id => document.getElementById(id);
const toast = (msg, type = 'success') => window.PDUI?.Toast.show(msg, type, 3000);

/* ---------------- Settings ---------------- */

const PRESETS = {
  none: { format: 'keep', quality: 92, resizeMode: 'none' },
  fb: { format: 'jpeg', quality: 92, resizeMode: 'fb' },
  web: { format: 'webp', quality: 80, resizeMode: 'max', maxSide: 1600 },
  tiny: { format: 'webp', quality: 65, resizeMode: 'max', maxSide: 1280 }
};

// Mặc định: không dùng mẫu — giữ định dạng và kích thước gốc.
const DEFAULTS = { privacy: 'lossless', noise: 'light', privacyFormat: 'keep', privacyQuality: 92, removeIcc: false, bg: 'none', format: 'keep', quality: 92, resizeMode: 'none', visaSize: '4x6', maxSide: 1920, percent: 50, exactW: 1200, exactH: 630, keepRatio: true };

const STORE_KEY = 'pixpress_settings';

let settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(localStorage.getItem(STORE_KEY) || '{}')); } catch {}
// Ảnh visa giờ là tab riêng; bỏ lựa chọn cũ đã lưu.
if (settings.resizeMode === 'visa') settings.resizeMode = 'none';
if (settings.visaSize !== '3x4' && settings.visaSize !== '4x6') settings.visaSize = '4x6';
if (settings.bg !== 'none' && !BG_COLORS[settings.bg]) settings.bg = 'none';

/** Màu nền đang chọn; `null` khi giữ nguyên nền ảnh gốc. */
const bgColor = () => BG_COLORS[settings.bg] ?? null;

function saveSettings() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch {}
}

/* ---------------- Tab công cụ ---------------- */

const MODES = { edit: '', privacy: 'metadata', visa: 'visa', redact: 'che-vung' };
let mode = Object.keys(MODES).find(m => MODES[m] && `#${MODES[m]}` === location.hash) || 'edit';

/** Tùy chọn thực tế theo tab: tab visa luôn xuất JPG đúng khổ thẻ ≤ 2 MB, không phụ thuộc tùy chọn nén. */
function opts() {
  if (mode === 'privacy') {
    return {
      ...settings,
      format: settings.privacyFormat,
      quality: settings.privacyQuality,
      resizeMode: 'none',
      removeIcc: settings.privacy === 'lossless' && settings.removeIcc
    };
  }
  const common = { ...settings, privacy: 'clean', removeIcc: false };
  if (mode !== 'visa') return common;
  return { ...common, format: 'jpeg', quality: 92, resizeMode: settings.visaSize === '3x4' ? 'visa34' : 'visa' };
}

/** Khổ thẻ đang chọn (mỗi khổ một tỷ lệ riêng: 3×4 = 0,75 · 4×6 = 2:3). */
const visaRatio = () => { const s = visaSize(settings); return s.w / s.h; };

function setVisaSize(size) {
  changeSettings({ visaSize: size }, 0);
  if (cropping && mode === 'visa') cropper.setAspect(visaRatio());
}

function engineOptions() {
  const o = opts();
  return { ...o, quality: o.quality / 100 };
}

let encoders = { jpeg: true, png: true, webp: true, avif: false };

/* ---------------- State ---------------- */

/** @type {Array<{id:number,file:File,name:string,bitmap:ImageBitmap|null,preview:ImageBitmap|null,thumb:string,edit:{rotate:number,flipH:boolean,crop:null|object},result:any,url:string|null,status:string,error?:string,runs:number}>} */
let items = [];
let active = null;
let nextId = 1;

const fmtBytes = b => {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`;
  return `${(b / 1024 / 1024).toFixed(2)} MB`;
};
const baseName = n => n.replace(/\.[^.]+$/, '') || 'image';
const pctText = p => `${p >= 0 ? '−' : '+'}${Math.abs(p).toFixed(Math.abs(p) < 10 ? 1 : 0)}%`;

/* ---------------- Processing queue ---------------- */

const pending = new Set();
let pumping = false;

function enqueue(list) {
  list.forEach(it => { pending.add(it); markPending(it); });
  if (list.includes(active)) renderActive();
  updateSummary();
  pump();
}

function markPending(it) {
  it.runs++;
  it.status = 'pending';
  renderQueueItem(it);
}

async function pump() {
  if (pumping) return;
  pumping = true;
  while (pending.size) {
    const it = pending.has(active) ? active : pending.values().next().value;
    pending.delete(it);
    if (!items.includes(it)) continue;
    await runItem(it);
  }
  pumping = false;
  updateSummary();
}

async function runItem(it) {
  it.status = 'busy';
  const run = it.runs;
  const audit = mode === 'privacy';
  const options = engineOptions();
  const color = isVisaMode(options) ? bgColor() : null;
  const current = () => run === it.runs && items.includes(it);
  renderQueueItem(it);
  if (it === active) renderActive();
  try {
    if (!it.preview) await loadBitmap(it);
    if (!current()) return;
    let res;
    let fallback = '';
    if (options.privacy === 'lossless') {
      if (it.edit.rotate || it.edit.flipH || it.edit.crop || it.edit.redact?.length) {
        fallback = 'Đã xuất lại ảnh để áp dụng chỉnh sửa.';
      } else if (it.meta.orientation !== 1) {
        fallback = 'Đã xuất lại ảnh để giữ đúng hướng.';
      } else {
        try {
          res = await processLossless(it.file, it.bitmap, options);
          if (!res) fallback = 'Đã đổi cách xuất để làm sạch định dạng này.';
        } catch {
          fallback = 'Đã xuất lại ảnh để xóa metadata.';
        }
      }
    }
    if (color) await ensureBgMask(it);
    if (!current()) return;
    res ??= await processImage(it.file, it.bitmap, { ...it.edit }, options.privacy === 'lossless'
      ? { ...options, format: 'keep', resizeMode: 'none', quality: 0.95, privacy: 'clean' }
      : { ...options, bgColor: color });
    if (audit && current()) res.outputMeta = await scanMetadata(res.blob);
    if (!current()) return;
    if (it.url) URL.revokeObjectURL(it.url);
    it.result = res;
    it.fallback = fallback;
    it.url = URL.createObjectURL(res.blob);
    it.status = 'done';
  } catch (err) {
    if (!current()) return;
    it.status = 'error';
    it.error = err.message || String(err);
  }
  renderQueueItem(it);
  if (it === active) renderActive();
  updateSummary();
}

/** Mặt nạ người để thay nền; tính lại khi ảnh đổi hướng xoay/lật. */
async function ensureBgMask(it) {
  const key = `${it.edit.rotate}|${it.edit.flipH}`;
  if (it.bgMaskKey === key) return;
  try {
    it.edit.bgMask = await personMask(orient(it.preview, it.edit.rotate, it.edit.flipH));
    it.bgMaskKey = key;
    it.aiError = '';
  } catch (err) {
    it.edit.bgMask = null;
    it.aiError = 'Không tải được AI đổi nền (kiểm tra kết nối mạng ở lần dùng đầu).';
    console.warn(err);
  }
}

const scanMetadata = file => inspectMetadata(file).catch(() => ({ findings: [], orientation: 0, partial: true }));

/** Giải mã một lần dù được gọi song song (hàng đợi và công cụ của tab cùng cần ảnh). */
function loadBitmap(it) {
  it.loading ??= decodeItem(it).catch(err => { it.loading = null; throw err; });
  return it.loading;
}

async function decodeItem(it) {
  const metaTask = scanMetadata(it.file);
  it.bitmap = await decode(it.file);
  it.meta = await metaTask;
  if (!items.includes(it)) {
    it.bitmap.close();
    return;
  }
  if (it.bitmap.width * it.bitmap.height > LIMITS.maxPixels) {
    it.bitmap.close();
    it.bitmap = null;
    throw new Error('Ảnh quá lớn (> 80 megapixel).');
  }
  const long = Math.max(it.bitmap.width, it.bitmap.height);
  const k = Math.min(1, 1600 / long);
  it.preview = await createImageBitmap(it.bitmap, {
    resizeWidth: Math.max(1, Math.round(it.bitmap.width * k)),
    resizeHeight: Math.max(1, Math.round(it.bitmap.height * k)),
    resizeQuality: 'high'
  });
  const tk = Math.min(1, 160 / long);
  const tc = document.createElement('canvas');
  tc.width = Math.max(1, Math.round(it.bitmap.width * tk));
  tc.height = Math.max(1, Math.round(it.bitmap.height * tk));
  tc.getContext('2d').drawImage(it.preview, 0, 0, tc.width, tc.height);
  it.thumb = tc.toDataURL('image/jpeg', 0.7);
  if (!items.includes(it)) it.preview.close();
}

/* ---------------- Adding files ---------------- */

function addFiles(fileList, { select: focus = false } = {}) {
  const files = [...fileList].filter(f => f.type.startsWith('image/') || /\.(heic|heif|avif)$/i.test(f.name));
  if (!files.length) return toast('Không tìm thấy file ảnh hợp lệ.', 'warning');
  const room = LIMITS.maxFiles - items.length;
  if (room <= 0) return toast(`Tối đa ${LIMITS.maxFiles} ảnh mỗi lượt.`, 'warning');
  const accepted = [];
  for (const file of files.slice(0, room)) {
    if (file.size > LIMITS.maxFileSize) { toast(`${file.name} vượt quá 50 MB.`, 'warning'); continue; }
    const it = { id: nextId++, file, name: file.name || `pasted-${Date.now()}.png`, bitmap: null, preview: null, thumb: '', edit: { rotate: 0, flipH: false, crop: null }, result: null, url: null, status: 'pending', runs: 0 };
    items.push(it);
    accepted.push(it);
  }
  if (files.length > room) toast(`Chỉ nhận thêm ${room} ảnh (giới hạn ${LIMITS.maxFiles}).`, 'warning');
  if (!accepted.length) return;
  $('drop').hidden = true;
  $('work').hidden = false;
  $('batch').hidden = false;
  $('exportBar').hidden = false;
  document.body.classList.add('px-has-items');
  accepted.forEach(it => $('queue').appendChild(buildQueueItem(it)));
  if (!active || focus) {
    select(accepted[0]);
    $('queue').querySelector('.px-q.active .px-q-main')?.focus({ preventScroll: true });
  }
  enqueue(accepted);
}

/* ---------------- Queue UI ---------------- */

function buildQueueItem(it) {
  const li = document.createElement('li');
  li.className = 'px-q';
  li.dataset.id = it.id;
  li.innerHTML = `
    <button type="button" class="px-q-main">
      <span class="px-q-thumb"></span>
      <span class="px-q-info">
        <span class="px-q-name"></span>
        <span class="px-q-meta"></span>
      </span>
    </button>
    <button type="button" class="px-q-del" title="Bỏ khỏi danh sách"><svg class="px-ico"><use href="#i-x"/></svg></button>`;
  const name = li.querySelector('.px-q-name');
  name.textContent = it.name;
  name.title = it.name;
  li.querySelector('.px-q-main').addEventListener('click', () => { if (active !== it) select(it); });
  const remove = li.querySelector('.px-q-del');
  remove.setAttribute('aria-label', `Bỏ ảnh ${it.name}`);
  remove.addEventListener('click', () => removeItem(it, { moveFocus: true }));
  return li;
}

function renderQueueItem(it) {
  const li = $('queue').querySelector(`[data-id="${it.id}"]`);
  if (!li) return;
  li.classList.toggle('active', it === active);
  li.classList.toggle('busy', it.status === 'busy' || it.status === 'pending');
  const thumb = li.querySelector('.px-q-thumb');
  if (it.thumb && !thumb.firstChild) {
    const img = new Image();
    img.src = it.thumb;
    img.alt = '';
    thumb.appendChild(img);
  }
  const meta = li.querySelector('.px-q-meta');
  li.querySelector('.px-q-main').setAttribute('aria-pressed', String(it === active));
  meta.textContent = it.status === 'done'
    ? `${it.result.formatLabel} · ${fmtBytes(it.result.newSize)}`
    : it.status === 'error' ? 'Lỗi xử lý' : 'Đang xử lý…';
}

function removeItem(it, { moveFocus = false } = {}) {
  items = items.filter(x => x !== it);
  pending.delete(it);
  if (it.url) URL.revokeObjectURL(it.url);
  it.bitmap?.close();
  it.preview?.close();
  $('queue').querySelector(`[data-id="${it.id}"]`)?.remove();
  if (active === it) {
    if (cropping) exitCrop(false);
    if (redacting) exitRedact(false);
    active = null;
    if (items.length) select(items[0]);
  }
  if (!items.length) clearAll();
  if (moveFocus && active) $('queue').querySelector('.px-q.active .px-q-main')?.focus();
  updateSummary();
}

function clearAll() {
  if (cropping) exitCrop(false);
  if (redacting) exitRedact(false);
  items.forEach(it => { if (it.url) URL.revokeObjectURL(it.url); it.bitmap?.close(); it.preview?.close(); });
  items = [];
  pending.clear();
  active = null;
  $('queue').innerHTML = '';
  $('work').hidden = true;
  $('batch').hidden = true;
  $('exportBar').hidden = true;
  $('drop').hidden = false;
  $('previewImg').removeAttribute('src');
  document.body.classList.remove('px-has-items');
  $('chooseBtn').focus();
}

let zipDownloading = false;

function updateSummary() {
  const ready = items.filter(it => it.status === 'done').length;
  const processing = items.some(it => it.status === 'pending' || it.status === 'busy');
  const multiple = items.length > 1;
  $('batchTitle').textContent = `${items.length} ảnh`;
  const status = processing && multiple ? `${ready}/${items.length} đã xử lý`
    : ready < items.length && !processing ? `${items.length - ready} ảnh lỗi` : '';
  if ($('sumCount').textContent !== status) $('sumCount').textContent = status;
  $('clearBtn').hidden = !multiple;
  $('zipBtn').hidden = !multiple;
  $('zipBtn').disabled = zipDownloading || !ready || processing || cropping || redacting;
  $('collageBtn').disabled = ready < 2 || cropping || redacting;
  $('collageBtn').title = items.length < 2 ? 'Thêm ảnh để ghép' : '';
}

function renderExport(it) {
  const editing = cropping || redacting;
  $('exportBar').dataset.editing = String(editing);
  const ready = it.status === 'done' && !editing;
  const r = it.result;
  $('dlOneBtn').disabled = !ready;
  $('dlOneBtn').setAttribute('aria-label', `Tải ảnh ${it.name}`);
  $('compareBtn').disabled = !ready;
  $('exportTitle').textContent = it.name;
  $('exportTitle').title = it.name;
  $('exportInfo').textContent = ready
    ? `${r.formatLabel} · ${r.w} × ${r.h} px · ${fmtBytes(r.newSize)}${r.deltaPct ? ` (${pctText(r.deltaPct)})` : ''}`
    : editing ? 'Áp dụng hoặc hủy chỉnh sửa để tải ảnh.' : it.status === 'error' ? 'Không xuất được ảnh' : 'Đang xử lý…';
}

/* ---------------- Active image ---------------- */

function select(it) {
  if (cropping) exitCrop(false);
  if (redacting) exitRedact(false);
  const prev = active;
  active = it;
  if (prev) renderQueueItem(prev);
  renderQueueItem(it);
  renderActive();
  openModeTool();
}

/** Mỗi tab mở sẵn công cụ của nó: visa → khung 4×6 (tự căn mặt lần đầu), che vùng → lớp vẽ. */
async function openModeTool() {
  const it = active;
  if (!it) return;
  if (mode === 'visa' && !it.edit.crop) {
    await enterCrop();
    if (cropping && active === it && !it.autoAligned) { it.autoAligned = true; alignFace(); }
  } else if (mode === 'redact' && !it.edit.redact) {
    enterRedact();
  }
}

function renderActive() {
  const it = active;
  if (!it) return;
  const img = $('previewImg');
  if (it.url && img.src !== it.url) img.src = it.url;
  const r = it.result;
  $('busy').hidden = it.status !== 'pending' && it.status !== 'busy';
  renderExport(it);
  if (mode === 'privacy') renderMetadataReport(it);
  if (!r) img.removeAttribute('src');
  const warn = $('warnNote');
  warn.hidden = true;

  if (it.status !== 'done') {
    if (it.status === 'error') {
      warn.textContent = it.error;
      warn.hidden = false;
      img.removeAttribute('src');
    }
    return;
  }

  const notes = [];
  if (it.fallback) notes.push(it.fallback);
  if (it.aiError && isVisaMode(opts())) notes.push(it.aiError);
  if (r.visa) {
    const f = it.faceCheck;
    if (f) {
      if (f.faces > 1) notes.push('Ảnh chỉ nên có một người.');
      if (Math.abs(f.yaw) > 10 || Math.abs(f.pitch) > 12 || Math.abs(f.roll) > 6) notes.push('Hãy nhìn thẳng và giữ đầu thẳng.');
      if (!f.eyesOpen) notes.push('Mắt có vẻ đang nhắm.');
    }
    if (it.faceTight || (r.visa.background.sides && !r.visa.background.top)) {
      notes.push('Chừa thêm khoảng trống phía trên đầu.');
    }
    if (!r.visa.background.sides) notes.push('Kiểm tra lại màu nền ở hai bên.');
    if (!r.visa.sizeOk) notes.push('Ảnh vượt 2 MB.');
    if (Math.min(r.origW, r.origH) < 600) notes.push('Ảnh gốc nhỏ, ảnh xuất có thể mờ.');
  }
  if (mode === 'edit' && r.deltaPct < 0) notes.push('Ảnh xuất nặng hơn. Thử giảm chất lượng hoặc chọn WebP.');

  if (notes.length) { warn.textContent = notes.join(' '); warn.hidden = false; }
}

/* ---------------- Rotate / flip ---------------- */

function rotateCrop(c, cw) {
  if (!c) return null;
  const r = cw ? { x: 1 - (c.y + c.h), y: c.x, w: c.h, h: c.w } : { x: c.y, y: 1 - (c.x + c.w), w: c.h, h: c.w };
  if (c.aspect) r.aspect = 1 / c.aspect;
  return r;
}

function rotate(cw) {
  const it = active;
  if (!it) return;
  // orient() xoay trước rồi lật, nên khi đang lật phải xoay ngược chiều để ảnh hiển thị quay đúng hướng.
  const d = cw ? 90 : -90;
  it.edit.rotate = (it.edit.rotate + (it.edit.flipH ? -d : d) + 360) % 360;
  it.edit.crop = rotateCrop(it.edit.crop, cw);
  it.edit.redact = transformShapes(redacting ? redactor.shapes : it.edit.redact, cw ? 'cw' : 'ccw');
  afterEdit(it);
}

function flip() {
  const it = active;
  if (!it) return;
  it.edit.flipH = !it.edit.flipH;
  const c = it.edit.crop;
  if (c) it.edit.crop = { ...c, x: 1 - c.x - c.w };
  it.edit.redact = transformShapes(redacting ? redactor.shapes : it.edit.redact, 'flip');
  afterEdit(it);
}

function afterEdit(it) {
  if (redacting) {
    loadRedactor(it);
  } else if (cropping) {
    const pendingCrop = cropper.isFull ? null : cropper.get();
    loadCropper(it, pendingCrop);
  } else {
    enqueue([it]);
  }
}

/* ---------------- Crop ---------------- */

let cropping = false;
let cropper = null;
let cropBackup = null;

function realOriented(it) {
  const swap = it.edit.rotate % 180 !== 0;
  return swap ? { w: it.bitmap.height, h: it.bitmap.width } : { w: it.bitmap.width, h: it.bitmap.height };
}

function syncFaceGuide() {
  cropper?.setGuide(mode === 'visa');
  $('aiAlignBtn').hidden = mode !== 'visa';
}

/** Nút AI: bật trạng thái đang chạy, báo lỗi dễ hiểu (lần đầu cần tải ~12 MB). */
async function runAi(btn, label, job) {
  const text = btn.lastChild;
  btn.disabled = true;
  text.textContent = ' Đang chạy AI…';
  try {
    return await job();
  } catch (err) {
    console.warn(err);
    toast('Không chạy được AI. Bạn vẫn có thể chỉnh ảnh bằng tay.', 'error');
    return null;
  } finally {
    btn.disabled = false;
    text.textContent = label;
  }
}

async function alignFace() {
  const it = active;
  if (!it || !cropping) return;
  const status = $('faceAlignStatus');
  status.hidden = true;
  await runAi($('aiAlignBtn'), 'Tự căn mặt', async () => {
    const prev = orient(it.preview, it.edit.rotate, it.edit.flipH);
    const face = await analyzeFace(prev);
    if (active !== it || !cropping) return;
    status.hidden = false;
    if (!face) {
      status.textContent = 'Không thấy khuôn mặt. Bạn có thể tự căn khung.';
      return;
    }
    it.faceCheck = face;
    const real = realOriented(it);
    const crop = visaCrop(face, real.w, real.h, visaRatio());
    cropper.load(applyRedactions(prev, it.edit.redact), crop, crop.aspect, real.w, real.h);
    syncFaceGuide();
    it.faceTight = crop.fitted;
    status.textContent = crop.fitted ? 'Ảnh chụp gần. Hãy chừa khoảng trống trên đầu.' : 'Đã căn mặt. Kiểm tra rồi bấm Áp dụng.';
  });
}

function loadCropper(it, crop) {
  // Hiện luôn các vùng đã che để khung cắt khớp với ảnh xuất.
  const prev = applyRedactions(orient(it.preview, it.edit.rotate, it.edit.flipH), it.edit.redact);
  const real = realOriented(it);
  let aspect = mode === 'visa' ? visaRatio() : aspectValue($('aspectChips').querySelector('.on')?.dataset.a || 'free', real);
  if (crop?.aspect) {
    // Giữ khóa tỷ lệ của lần cắt trước và đánh dấu đúng nút tỷ lệ.
    aspect = crop.aspect;
    const match = [...$('aspectChips').querySelectorAll('button')].find(b => Math.abs(aspectValue(b.dataset.a, real) - aspect) < 0.002);
    $('aspectChips').querySelectorAll('button').forEach(b => b.classList.toggle('on', b === match));
  }
  cropper.load(prev, crop, aspect, real.w, real.h);
  syncFaceGuide();
}

function aspectValue(a, real) {
  if (a === 'free') return null;
  if (a === 'orig') return real.w / real.h;
  return Number(a);
}

async function enterCrop() {
  const it = active;
  if (!it || cropping || mode === 'privacy') return;
  if (redacting) exitRedact(true);
  const requestedMode = mode;
  if (!it.preview) {
    try { await loadBitmap(it); } catch { return; }
  }
  if (active !== it || mode !== requestedMode || cropping) return;
  cropping = true;
  cropBackup = { ...it.edit, crop: it.edit.crop && { ...it.edit.crop } };
  cropper ??= createCropper($('cropHost'));
  // Tab ảnh thẻ chọn sẵn khổ đang xuất (3×4 hoặc 4×6) kèm hướng dẫn vị trí khuôn mặt.
  $('aspectChips').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.a === 'free'));
  $('faceAlignStatus').hidden = true;
  $('cropHost').hidden = false;
  $('previewImg').hidden = true;
  $('cropBar').hidden = false;
  $('cropBtn').classList.add('on');
  $('stage').classList.add('px-stage--crop');
  const keep = mode !== 'visa' || Math.abs((it.edit.crop?.aspect ?? 0) - visaRatio()) < 0.002;
  loadCropper(it, keep ? it.edit.crop : null);
  renderExport(it);
  updateSummary();
}

function exitCrop(apply) {
  if (!cropping) return;
  const it = active;
  cropping = false;
  $('cropHost').hidden = true;
  $('previewImg').hidden = false;
  $('cropBar').hidden = true;
  $('cropBtn').classList.remove('on');
  $('stage').classList.remove('px-stage--crop');
  if (!it) return;
  if (apply) {
    it.edit.crop = cropper.isFull ? null : cropper.get();
    enqueue([it]);
  } else if (cropBackup) {
    const changed = cropBackup.rotate !== it.edit.rotate || cropBackup.flipH !== it.edit.flipH;
    it.edit = cropBackup;
    if (changed) enqueue([it]);
  }
  cropBackup = null;
  renderExport(it);
  updateSummary();
}

/* ---------------- Che vùng nhạy cảm ---------------- */

let redacting = false;
let redactor = null;
let redactBackup = null;
const redactTool = { tool: 'rect', effect: 'blur', brush: 0.04 };

function loadRedactor(it, shapes = it.edit.redact) {
  redactor.load(orient(it.preview, it.edit.rotate, it.edit.flipH), shapes);
}

async function enterRedact() {
  const it = active;
  if (!it || redacting || mode !== 'redact') return;
  if (cropping) exitCrop(true);
  if (!it.preview) {
    try { await loadBitmap(it); } catch { return; }
  }
  if (active !== it || mode !== 'redact' || redacting) return;
  redacting = true;
  redactBackup = { ...it.edit };
  redactor ??= createRedactor($('redactHost'), () => redactTool);
  $('redactHost').hidden = false;
  $('previewImg').hidden = true;
  $('redactBar').hidden = false;
  $('redactBtn').classList.add('on');
  $('stage').classList.add('px-stage--crop');
  syncRedactBar();
  loadRedactor(it);
  renderExport(it);
  updateSummary();
}

function exitRedact(apply) {
  if (!redacting) return;
  const it = active;
  redacting = false;
  $('redactHost').hidden = true;
  $('previewImg').hidden = false;
  $('redactBar').hidden = true;
  $('redactBtn').classList.remove('on');
  $('stage').classList.remove('px-stage--crop');
  if (!it) return;
  if (apply) {
    const shapes = redactor.shapes;
    it.edit.redact = shapes.length ? shapes : null;
    enqueue([it]);
  } else if (redactBackup) {
    const changed = redactBackup.rotate !== it.edit.rotate || redactBackup.flipH !== it.edit.flipH;
    it.edit = redactBackup;
    if (changed) enqueue([it]);
  }
  redactBackup = null;
  renderExport(it);
  updateSummary();
}

async function blurFaces() {
  const it = active;
  if (!it || !redacting) return;
  await runAi($('aiFacesBtn'), 'Tìm khuôn mặt', async () => {
    const faces = await findFaces(orient(it.preview, it.edit.rotate, it.edit.flipH));
    if (active !== it || !redacting) return;
    if (!faces.length) { toast('AI không tìm thấy khuôn mặt nào.', 'info'); return; }
    // Nới rộng khung ~35% để che cả tóc, tai, cằm.
    const effect = redactTool.effect;
    redactor.add(faces.map(f => {
      const w = f.w * 1.35, h = f.h * 1.5;
      return { kind: 'ellipse', effect, x: f.x + f.w / 2 - w / 2, y: f.y + f.h * 0.45 - h / 2, w, h };
    }));
    toast(`Đã chọn ${faces.length} khuôn mặt. Kiểm tra rồi bấm Áp dụng.`, 'success');
  });
}

function syncRedactBar() {
  for (const [id, key] of [['redactToolSeg', 'tool'], ['redactEffectSeg', 'effect']]) {
    $(id).querySelectorAll('button').forEach(b => {
      b.classList.toggle('on', b.dataset.v === redactTool[key]);
      b.setAttribute('aria-pressed', String(b.dataset.v === redactTool[key]));
    });
  }
  $('brushRow').hidden = redactTool.tool !== 'brush';
  $('redactNote').hidden = redactTool.effect === 'black';
}

/* ---------------- Settings UI ---------------- */

const PRIVACY_HINT = {
  clean: 'Giữ kích thước, có thể đổi định dạng và chất lượng.',
  lossless: 'Giữ chất lượng ảnh JPG, PNG và WebP khi có thể.',
  paranoid: 'Thêm hạt vào điểm ảnh. Mức cao làm ảnh sần hơn.'
};

/** Ảnh mẫu 3×4 / 4×6: cùng cao 300, khác bề ngang — co giãn ngang để mắt vẫn nằm ở vạch 1/3. */
function syncVisaSample() {
  const size = visaSize(settings);
  const is34 = size.w / size.h > 0.7;      // 0,75 = 3×4; 2:3 ≈ 0,667 = 4×6 (mẫu gốc 200×300)
  const k = (size.w / size.h) / (4 / 6);
  $('visaSample').setAttribute('viewBox', `0 0 ${200 * k} 300`);
  $('visaSampleArt').setAttribute('transform', `scale(${k}, 1)`);
  $('visaSampleEye').setAttribute('x', (200 * k - 4) / k);
  $('visaSampleLabel').textContent = `${size.w} × ${size.h} px · JPG · tối đa 2 MB`;
  $('visaSampleBg').setAttribute('fill', bgColor() || '#ffffff');
  $('visaSampleTitle').textContent = `Ảnh mẫu ${is34 ? '3×4' : '4×6'}, mắt ngang vạch hướng dẫn`;
}

function syncSettingsUI() {
  $('privacySeg').querySelectorAll('button').forEach(b => {
    b.classList.toggle('on', b.dataset.v === settings.privacy);
    b.setAttribute('aria-pressed', String(b.dataset.v === settings.privacy));
  });
  $('privacyHint').textContent = PRIVACY_HINT[settings.privacy] || PRIVACY_HINT.clean;
  $('noiseRow').hidden = settings.privacy !== 'paranoid';
  $('noiseSeg').querySelectorAll('button').forEach(b => {
    b.classList.toggle('on', b.dataset.v === settings.noise);
    b.setAttribute('aria-pressed', String(b.dataset.v === settings.noise));
  });
  const lossless = mode === 'privacy' && settings.privacy === 'lossless';
  $('iccRow').hidden = !lossless;
  $('removeIcc').checked = settings.removeIcc;
  $('groupFormat').hidden = lossless;
  $('qualityGroup').hidden = lossless;
  const { format, quality } = opts();
  $('fmtSeg').querySelectorAll('button').forEach(b => {
    b.classList.toggle('on', b.dataset.v === format);
    b.setAttribute('aria-pressed', String(b.dataset.v === format));
  });
  $('quality').value = quality;
  syncRangeFill();
  $('qualityOut').textContent = `${quality}%`;
  $('qualityGroup').classList.toggle('px-dim', format === 'png');
  $('quality').disabled = format === 'png';
  $('resizeMode').value = settings.resizeMode;
  document.querySelectorAll('.px-sub').forEach(el => { el.hidden = el.dataset.for !== settings.resizeMode; });
  $('fbTip').hidden = settings.resizeMode !== 'fb';
  $('bgSeg').querySelectorAll('button').forEach(b => {
    b.classList.toggle('on', b.dataset.b === settings.bg);
    b.setAttribute('aria-pressed', String(b.dataset.b === settings.bg));
    const c = BG_COLORS[b.dataset.b];
    b.style.setProperty('--dot', c || 'transparent');
  });
  $('visaSizeSeg').querySelectorAll('button').forEach(b => {
    b.classList.toggle('on', b.dataset.v === settings.visaSize);
    b.setAttribute('aria-pressed', String(b.dataset.v === settings.visaSize));
  });
  syncVisaSample();
  $('cropBtn').dataset.tip = mode === 'visa' ? `Căn khung ${settings.visaSize === '3x4' ? '3×4' : '4×6'} · C` : 'Cắt · C';
  $('maxSide').value = settings.maxSide;
  $('percent').value = settings.percent;
  $('exactW').value = settings.exactW;
  $('exactH').value = settings.exactH;
  $('exactH').disabled = settings.keepRatio;
  $('keepRatio').checked = settings.keepRatio;

  const match = Object.entries(PRESETS).find(([, preset]) => Object.entries(preset).every(([k, v]) => settings[k] === v));
  $('presets').value = match?.[0] ?? 'custom';
}

function syncRangeFill() {
  const el = $('quality');
  const pct = ((el.value - el.min) / (el.max - el.min)) * 100;
  el.style.setProperty('--fill', `${pct}%`);
}

let debounce = null;
function changeSettings(patch, delay = 250) {
  Object.assign(settings, patch);
  saveSettings();
  syncSettingsUI();
  clearTimeout(debounce);
  items.forEach(markPending);
  if (active) renderActive();
  updateSummary();
  debounce = setTimeout(() => items.length && enqueue([...items]), delay);
}

function bindSettings() {
  $('removeIcc').addEventListener('change', e => changeSettings({ removeIcc: e.target.checked }, 0));
  $('privacySeg').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) changeSettings({ privacy: b.dataset.v }, 0);
  });
  $('noiseSeg').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) changeSettings({ noise: b.dataset.v }, 0);
  });
  $('presets').addEventListener('change', e => {
    const preset = PRESETS[e.target.value];
    if (preset) changeSettings(preset, 0);
  });
  $('fmtSeg').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b && !b.disabled) changeSettings({ [mode === 'privacy' ? 'privacyFormat' : 'format']: b.dataset.v }, 0);
  });
  $('quality').addEventListener('input', e => {
    $('qualityOut').textContent = `${e.target.value}%`;
    syncRangeFill();
    changeSettings({ [mode === 'privacy' ? 'privacyQuality' : 'quality']: Number(e.target.value) }, 350);
  });
  $('resizeMode').addEventListener('change', e => changeSettings({ resizeMode: e.target.value }, 0));
  $('visaSizeSeg').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) setVisaSize(b.dataset.v);
  });
  const num = (id, key, min, max) => $(id).addEventListener('change', e => {
    const v = Math.min(max, Math.max(min, Math.round(Number(e.target.value) || min)));
    changeSettings({ [key]: v });
  });
  num('maxSide', 'maxSide', 16, 16000);
  num('percent', 'percent', 1, 100);
  num('exactW', 'exactW', 1, 16000);
  num('exactH', 'exactH', 1, 16000);
  $('keepRatio').addEventListener('change', e => changeSettings({ keepRatio: e.target.checked }));
}

/* ---------------- Downloads ---------------- */

function outName(it) {
  const tag = it.result.visa ? `the-${settings.visaSize}` : mode === 'privacy' ? 'sach-metadata' : 'pixpress';
  return `${baseName(it.name)}-${tag}.${it.result.ext}`;
}

function downloadBlob(blob, name) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function downloadOne(it) {
  if (!it || it.status !== 'done' || cropping || redacting) return;
  downloadBlob(it.result.blob, outName(it));
}

async function downloadZip() {
  const done = items.filter(i => i.status === 'done');
  if ($('zipBtn').disabled || !done.length) return;
  const revisions = done.map(it => it.runs);
  zipDownloading = true;
  updateSummary();
  try {
    const zip = new JSZip();
    const used = new Set();
    for (const it of done) {
      let name = outName(it);
      for (let n = 2; used.has(name); n++) name = `${baseName(it.name)}-pixpress-${n}.${it.result.ext}`;
      used.add(name);
      zip.file(name, it.result.blob);
    }
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    if (done.some((it, index) => !items.includes(it) || it.runs !== revisions[index])) return;
    downloadBlob(blob, 'pixpress-images.zip');
    toast(`Đã tải ZIP (${done.length} ảnh).`);
  } catch {
    toast('Không tạo được file .zip.', 'error');
  } finally {
    zipDownloading = false;
    updateSummary();
  }
}

/* ---------------- Compare modal ---------------- */

let cmpBeforeUrl = null;

async function openCompare() {
  const it = active;
  const button = $('compareBtn');
  if (!it || button.disabled || $('cmpModal').open) return;
  const { result, runs } = it;
  button.disabled = true;
  try {
    const { canvas } = render(it.bitmap, it.edit, engineOptions());
    const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
    if (active !== it || it.runs !== runs || cropping || redacting) return;
    if (!blob) throw new Error('Không tạo được ảnh so sánh');
    cmpBeforeUrl = URL.createObjectURL(blob);
    $('cmpBefore').src = cmpBeforeUrl;
    $('cmpAfter').src = it.url;
    $('cmpSub').textContent = `${fmtBytes(result.origSize)} → ${fmtBytes(result.newSize)} · ${result.formatLabel}`;
    const score = qualityGrade(result.ssim);
    $('cmpTechnical').textContent = `Độ giống ảnh tham chiếu: ${score.score ?? '—'}/100 (SSIM)`
      + (Number.isFinite(result.psnr) ? ` · PSNR ${result.psnr.toFixed(1)} dB` : '');
    $('cmpBox').style.aspectRatio = `${result.w} / ${result.h}`;
    setSplit(50);
    $('cmpModal').showModal();
    document.body.style.overflow = 'hidden';
    $('cmpHandle').focus();
  } catch {
    toast('Không mở được ảnh so sánh.', 'error');
  } finally {
    if (active) renderExport(active);
  }
}

let split = 50;
function setSplit(p) {
  split = Math.min(100, Math.max(0, p));
  $('cmpAfterWrap').style.clipPath = `inset(0 0 0 ${split}%)`;
  $('cmpHandle').style.left = `${split}%`;
  $('cmpHandle').setAttribute('aria-valuenow', String(Math.round(split)));
}

function bindCompare() {
  const box = $('cmpBox');
  const handle = $('cmpHandle');
  handle.tabIndex = 0;
  handle.setAttribute('role', 'slider');
  handle.setAttribute('aria-label', 'Vị trí so sánh');
  handle.setAttribute('aria-valuemin', '0');
  handle.setAttribute('aria-valuemax', '100');
  let dragging = false;
  const move = e => {
    const rect = box.getBoundingClientRect();
    setSplit(((e.clientX - rect.left) / rect.width) * 100);
  };
  box.addEventListener('pointerdown', e => { dragging = true; box.setPointerCapture(e.pointerId); move(e); });
  box.addEventListener('pointermove', e => dragging && move(e));
  box.addEventListener('lostpointercapture', () => { dragging = false; });
  handle.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') { setSplit(split - 5); e.preventDefault(); }
    if (e.key === 'ArrowRight') { setSplit(split + 5); e.preventDefault(); }
  });
  const modal = $('cmpModal');
  $('cmpClose').addEventListener('click', () => modal.close());
  modal.addEventListener('click', e => { if (e.target === modal) modal.close(); });
  modal.addEventListener('close', () => {
    document.body.style.overflow = '';
    URL.revokeObjectURL(cmpBeforeUrl);
    cmpBeforeUrl = null;
    $('cmpBefore').removeAttribute('src');
    $('cmpAfter').removeAttribute('src');
    $('compareBtn').focus({ preventScroll: true });
  });
}

/* ---------------- Wiring ---------------- */

function bindInput() {
  const drop = $('drop');
  const input = $('fileInput');
  $('chooseBtn').addEventListener('click', () => input.click());
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    (drop.hidden ? $('batch') : drop).classList.add('over');
  }));
  ['dragleave', 'drop'].forEach(t => document.addEventListener(t, e => {
    e.preventDefault();
    if (t === 'drop' || !e.relatedTarget) {
      drop.classList.remove('over');
      $('batch').classList.remove('over');
    }
  }));
  document.addEventListener('drop', e => {
    if (!document.querySelector('.px-modal[open]') && e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
  });
  document.addEventListener('paste', e => {
    if (document.querySelector('.px-modal[open]')) return;
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
}

function bindTools() {
  $('cropBtn').addEventListener('click', () => (cropping ? exitCrop(true) : enterCrop()));
  $('rotLBtn').addEventListener('click', () => rotate(false));
  $('rotRBtn').addEventListener('click', () => rotate(true));
  $('flipBtn').addEventListener('click', flip);
  $('compareBtn').addEventListener('click', openCompare);
  $('dlOneBtn').addEventListener('click', () => downloadOne(active));
  $('exportOptionsBtn').addEventListener('click', () => {
    const target = $('exportOptions');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start' });
  });
  $('addMoreBtn').addEventListener('click', () => $('fileInput').click());
  $('cropApply').addEventListener('click', () => exitCrop(true));
  $('cropCancel').addEventListener('click', () => exitCrop(false));
  $('cropReset').addEventListener('click', () => {
    $('aspectChips').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.a === 'free'));
    cropper.reset();
  });
  $('aspectChips').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || !active) return;
    $('aspectChips').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    cropper.setAspect(aspectValue(b.dataset.a, realOriented(active)));
    syncFaceGuide();
  });
  $('redactBtn').addEventListener('click', () => (redacting ? exitRedact(true) : enterRedact()));
  $('redactApply').addEventListener('click', () => exitRedact(true));
  $('redactCancel').addEventListener('click', () => exitRedact(false));
  $('redactUndo').addEventListener('click', () => redactor?.undo());
  $('redactClear').addEventListener('click', () => redactor?.clear());
  for (const [id, key] of [['redactToolSeg', 'tool'], ['redactEffectSeg', 'effect']]) {
    $(id).addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      redactTool[key] = b.dataset.v;
      syncRedactBar();
    });
  }
  $('brushSize').addEventListener('input', e => { redactTool.brush = Number(e.target.value) / 1000; });
  $('collageBtn').addEventListener('click', async () => {
    // Ghép cần ảnh đã giải mã; giải mã những ảnh còn đang chờ.
    await Promise.all(items.filter(it => !it.bitmap).map(it => loadBitmap(it).catch(() => {})));
    const ok = openCollage(items, file => addFiles([file], { select: true }));
    if (!ok) toast('Cần ít nhất 2 ảnh để ghép.', 'info');
  });
  $('aspectChips').addEventListener('click', syncFaceGuide);
  $('aiAlignBtn').addEventListener('click', alignFace);
  $('aiFacesBtn').addEventListener('click', blurFaces);
  $('bgSeg').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) changeSettings({ bg: b.dataset.b }, 0);
  });
  $('zipBtn').addEventListener('click', downloadZip);
  $('clearBtn').addEventListener('click', clearAll);

  document.addEventListener('keydown', e => {
    if (document.querySelector('.px-modal[open]')) return;
    if (e.defaultPrevented || e.target.closest?.('input, select, textarea, [contenteditable]')) return;
    if (e.key === 'Enter' && e.target.closest?.('button, summary, a')) return;
    if (redacting && e.key === 'Escape') return exitRedact(false);
    if (redacting && e.key === 'Enter') return exitRedact(true);
    if (cropping && e.key === 'Escape') return exitCrop(false);
    if (!cropping && !redacting && active && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); return removeItem(active); }
    if (cropping && e.key === 'Enter') return exitCrop(true);
    if (!active || e.metaKey || e.ctrlKey || e.altKey) return;
    if ((e.key === 'c' || e.key === 'C') && (mode === 'edit' || mode === 'visa')) cropping ? exitCrop(true) : enterCrop();
    if ((e.key === 'b' || e.key === 'B') && mode === 'redact') redacting ? exitRedact(true) : enterRedact();
  });
}

const MODE_COPY = {
  edit: ['Nén và chỉnh ảnh', 'Giảm dung lượng, cắt hoặc ghép ảnh, đổi kích thước và định dạng.'],
  privacy: ['Xóa metadata', 'Kiểm tra và xóa vị trí, thông tin thiết bị và dữ liệu tạo ảnh.'],
  visa: ['Ảnh thẻ', 'Tạo ảnh thẻ 3×4 hoặc visa 4×6 từ ảnh chân dung.'],
  redact: ['Che vùng nhạy cảm', 'Vẽ vùng cần che hoặc tìm khuôn mặt tự động.']
};

function setMode(next, { initial = false } = {}) {
  if (!MODE_COPY[next]) next = 'edit';
  if (!initial && next === mode) return;
  if (cropping) exitCrop(false);
  if (redacting) exitRedact(false);
  mode = next;
  for (const m of Object.keys(MODES)) document.body.classList.toggle(`px-mode-${m}`, m === mode);
  $('workspace').setAttribute('aria-labelledby', `tab-${mode}`);
  $('modeTabs').querySelectorAll('[role="tab"]').forEach(b => {
    const on = b.dataset.mode === mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  const [title, lead] = MODE_COPY[mode];
  $('heroTitle').textContent = title;
  $('heroLead').textContent = lead;
  $('cropLabel').textContent = mode === 'visa' ? 'Căn khung' : 'Cắt';
  $('cropBtn').setAttribute('aria-label', mode === 'visa' ? 'Căn khung ảnh thẻ' : 'Cắt ảnh');
  if (!initial) {
    history.replaceState(null, '', location.pathname + location.search + (MODES[mode] ? `#${MODES[mode]}` : ''));
    syncSettingsUI();
    if (items.length) enqueue([...items]);
    openModeTool();
  }
}

function bindModes() {
  const tabs = [...$('modeTabs').querySelectorAll('[role="tab"]')];
  $('modeTabs').addEventListener('click', e => {
    const b = e.target.closest('[role="tab"]');
    if (b) setMode(b.dataset.mode);
  });
  $('modeTabs').addEventListener('keydown', e => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const i = tabs.findIndex(b => b.dataset.mode === mode);
    const offset = e.key === 'ArrowRight' ? 1 : -1;
    const index = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + offset + tabs.length) % tabs.length;
    const next = tabs[index];
    setMode(next.dataset.mode);
    next.focus();
  });
  window.addEventListener('hashchange', () => setMode(Object.keys(MODES).find(m => MODES[m] && `#${MODES[m]}` === location.hash) || 'edit'));
}

async function init() {
  encoders = await detectEncoders();
  const avifBtn = $('fmtSeg').querySelector('[data-v="avif"]');
  if (!encoders.avif) {
    avifBtn.disabled = true;
    avifBtn.title = 'Trình duyệt này chưa hỗ trợ xuất AVIF.';
  }
  if (!encoders.webp) {
    const b = $('fmtSeg').querySelector('[data-v="webp"]');
    b.disabled = true;
  }
  for (const key of ['format', 'privacyFormat']) {
    if (settings[key] === 'avif' && !encoders.avif) settings[key] = 'webp';
    if (settings[key] === 'webp' && !encoders.webp) settings[key] = 'jpeg';
  }
  setMode(mode, { initial: true });
  syncSettingsUI();
  bindSettings();
  bindModes();
  bindInput();
  bindTools();
  bindCompare();
}

init();
