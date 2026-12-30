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
import { ADJUST_KEYS, NO_ADJUST, hasAdjust, toneCanvas, autoAdjust, straighten } from './adjust.js';
import { hasWatermark } from './watermark.js';
import { DEFAULT_NAME, outputName, uniqueName } from './output.js';
import { createHistory } from './history.js';
import { createViewer } from './view.js';

const $ = id => document.getElementById(id);
const toast = (msg, type = 'success') => window.PDUI?.Toast.show(msg, type, 3000);

/* ---------------- Settings ---------------- */

const PRESETS = {
  none: { lossless: false, sizeMode: 'quality', format: 'keep', quality: 92, resizeMode: 'none', noiseLevel: 'none', wmKind: 'none' },
  fb: { lossless: false, sizeMode: 'quality', format: 'jpeg', quality: 92, resizeMode: 'fb' },
  web: { lossless: false, sizeMode: 'quality', format: 'webp', quality: 80, resizeMode: 'max', maxSide: 1600 },
  tiny: { lossless: false, sizeMode: 'quality', format: 'webp', quality: 65, resizeMode: 'max', maxSide: 1280 }
};

// Mặc định: không dùng mẫu — giữ định dạng và kích thước gốc.
const DEFAULTS = { lossless: false, noiseLevel: 'none', removeIcc: false, bg: 'none', format: 'keep', quality: 92, resizeMode: 'none', visaSize: '4x6', maxSide: 1920, percent: 50, exactW: 1200, exactH: 630, keepRatio: true,
  sizeMode: 'quality', targetKB: 200, namePattern: DEFAULT_NAME,
  wmKind: 'none', wmText: '', wmColor: 'white', wmPos: 'br', wmSize: 5, wmOpacity: 70 };

/** Các thiết lập được lưu trong một mẫu xuất. */
const PRESET_KEYS = ['lossless', 'removeIcc', 'sizeMode', 'targetKB', 'format', 'quality', 'resizeMode', 'maxSide', 'percent', 'exactW', 'exactH', 'keepRatio',
  'noiseLevel', 'namePattern', 'wmKind', 'wmText', 'wmColor', 'wmPos', 'wmSize', 'wmOpacity'];
const PRESET_STORE = 'pixpress_presets';
const LOGO_STORE = 'pixpress_logo';

let userPresets = [];
try {
  const saved = JSON.parse(localStorage.getItem(PRESET_STORE) || '[]');
  if (Array.isArray(saved)) userPresets = saved.filter(p => typeof p?.name === 'string' && p.values && typeof p.values === 'object');
} catch {}

const STORE_KEY = 'pixpress_settings';

let settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(localStorage.getItem(STORE_KEY) || '{}')); } catch {}
// Ảnh thẻ chọn ở "Loại ảnh"; bỏ lựa chọn cũ đã lưu.
if (settings.resizeMode === 'visa') settings.resizeMode = 'none';
if (settings.visaSize !== '3x4' && settings.visaSize !== '4x6') settings.visaSize = '4x6';
if (settings.bg !== 'none' && !BG_COLORS[settings.bg]) settings.bg = 'none';

/** Màu nền đang chọn; `null` khi giữ nguyên nền ảnh gốc. */
const bgColor = () => BG_COLORS[settings.bg] ?? null;

function saveSettings() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch {}
}

/* ---------------- Loại ảnh & liên kết tắt ---------------- */

/** Đang xuất ảnh thẻ? Không lưu lại, để lần mở sau luôn bắt đầu với ảnh thường. */
let card = false;
/** Mở sẵn công cụ che vùng cho ảnh đầu tiên (vào từ liên kết #che-vung). */
let redactFirst = false;
let revealMeta = false;

/** Liên kết cũ của từng tab vẫn dùng được: mở đúng công cụ trên trang chung. */
function applyHash() {
  if (location.hash === '#metadata') {
    settings.lossless = true;
    $('metaPanel').open = true;
    // Chờ khung cuộn có kích thước rồi mới đưa mục Metadata vào tầm nhìn.
    revealMeta = true;
  } else if (location.hash === '#visa') {
    setCard(true);
  } else if (location.hash === '#che-vung') {
    redactFirst = true;
  }
}

/** Mọi thiết lập cùng áp vào một lần xuất. Ảnh thẻ luôn là JPG đúng khổ, ≤ 2 MB. */
function opts() {
  const lossless = settings.lossless && !card;
  const common = {
    ...settings,
    lossless,
    privacy: settings.noiseLevel === 'none' ? 'clean' : 'paranoid',
    noise: settings.noiseLevel,
    targetBytes: settings.sizeMode === 'target' && !lossless && !card ? settings.targetKB * 1024 : 0,
    watermark: card ? null : watermark(),
    removeIcc: lossless && settings.removeIcc
  };
  if (card) return { ...common, format: 'jpeg', quality: 92, resizeMode: settings.visaSize === '3x4' ? 'visa34' : 'visa' };
  // Khi buộc phải mã hóa lại (có chỉnh sửa) vẫn giữ định dạng và chất lượng cao.
  return lossless ? { ...common, format: 'keep', quality: 95 } : common;
}

let logo = null;
const watermark = () => (settings.wmKind === 'none' ? null : {
  kind: settings.wmKind, text: settings.wmText, color: settings.wmColor, logo,
  pos: settings.wmPos, size: settings.wmSize, opacity: settings.wmOpacity
});

/** Khổ thẻ đang chọn (mỗi khổ một tỷ lệ riêng: 3×4 = 0,75 · 4×6 = 2:3). */
const visaRatio = () => { const s = visaSize(settings); return s.w / s.h; };

/** Ảnh thường và ảnh thẻ có khung cắt riêng, nên đổi qua lại không mất khung đã chọn. */
function setCard(next) {
  if (next === card) return;
  card = next;
  for (const { edit } of items) [edit.crop, edit.otherCrop] = [edit.otherCrop ?? null, edit.crop];
}

/** Đổi loại ảnh: 'photo' · '3x4' · '4x6'. Giữ các vùng đã che và chỉnh sửa khác. */
async function setKind(kind) {
  const next = kind !== 'photo';
  if (next === card && (!next || kind === settings.visaSize)) return;
  if (redacting) exitRedact(true);
  if (cropping) exitCrop(false);
  setCard(next);
  changeSettings(card ? { visaSize: kind } : {}, 0);
  drawLive();
  if (card) await openCardTool(active);
}

const cropFitsCard = it => Math.abs((it.edit.crop?.aspect ?? 0) - visaRatio()) < 0.002;

/** Mở khung ảnh thẻ và tự căn mặt nếu ảnh chưa được cắt đúng khổ. */
async function openCardTool(it) {
  if (!it || cropFitsCard(it)) return;
  await enterCrop();
  if (cropping && card && active === it) alignFace();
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
    if (options.lossless) {
      if (options.resizeMode !== 'none' || options.privacy === 'paranoid' || hasWatermark(options.watermark)
        || it.edit.straighten || hasAdjust(it.edit.adjust)
        || it.edit.rotate || it.edit.flipH || it.edit.crop || it.edit.redact?.length) {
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
    res ??= await processImage(it.file, it.bitmap, { ...it.edit }, { ...options, bgColor: color });
    if (current()) res.outputMeta = await scanMetadata(res.blob);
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
    const it = { id: nextId++, file, name: file.name || `pasted-${Date.now()}.png`, bitmap: null, preview: null, thumb: '', edit: blankEdit(), saved: snapshot(blankEdit()), result: null, url: null, status: 'pending', runs: 0 };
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
  edits.forget(it);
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
  edits.clear();
  active = null;
  hideLive();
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
  $('adjustAll').hidden = !multiple;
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
  $('originalBtn').disabled = !it.preview || editing;
  $('zoomGroup').hidden = editing;
  syncHistory();
  syncNameSample();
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
  hideLive();
  viewer.fit();
  renderActive();
  syncAdjustUI();
  $('queue').querySelector('.px-q.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (revealMeta) {
    revealMeta = false;
    requestAnimationFrame(() => { $('exportOptions').scrollTop = $('metaPanel').offsetTop - $('exportOptions').offsetTop; });
  }
  openStartTool();
}

/** Ảnh thẻ mở sẵn khung cắt (tự căn mặt một lần mỗi ảnh). */
async function openStartTool() {
  const it = active;
  if (!it) return;
  if (card && !it.edit.crop && !it.cardOpened) {
    it.cardOpened = true;
    await openCardTool(it);
  } else if (redactFirst) {
    redactFirst = false;
    enterRedact();
  }
}

function renderActive() {
  const it = active;
  if (!it) return;
  const img = $('previewImg');
  const r = it.result;
  if (it.url && img.src !== it.url) img.src = it.url;
  if (it.status === 'done') {
    // Giữ bản xem nhanh tới khi ảnh mới giải mã xong để không nháy ảnh cũ.
    const url = it.url;
    img.decode().catch(() => {}).then(() => {
      if (active !== it || it.url !== url || it.status !== 'done' || dragging || holding) return;
      viewer.setSize(it.result.w, it.result.h);
      hideLive();
    });
  }
  syncAdjustEnabled();
  $('busy').hidden = it.status !== 'pending' && it.status !== 'busy';
  renderExport(it);
  renderMetadataReport(it);
  if (!r) img.removeAttribute('src');
  const warn = $('warnNote');
  warn.hidden = true;

  if (it.status !== 'done') {
    if (it.status === 'error') {
      warn.textContent = it.error;
      warn.hidden = false;
      img.removeAttribute('src');
      hideLive();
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
  if (r.fit && !r.fit.lossy) notes.push('PNG không nén theo dung lượng được. Hãy chọn JPG hoặc WebP.');
  else if (r.fit && !r.fit.hit) notes.push(`Không đạt được ${settings.targetKB} KB với ảnh này.`);
  else if (r.fit?.scaled) notes.push(`Đã thu nhỏ còn ${r.w} × ${r.h} px để đạt dung lượng.`);
  if (!card && !settings.lossless && !r.fit && r.deltaPct < 0) notes.push('Ảnh xuất nặng hơn. Thử giảm chất lượng hoặc chọn WebP.');

  if (notes.length) { warn.textContent = notes.join(' '); warn.hidden = false; }
}

/* ---------------- Chỉnh sửa & lịch sử ---------------- */

function blankEdit() {
  return { rotate: 0, flipH: false, straighten: 0, crop: null, otherCrop: null, redact: null, adjust: null };
}

/** Trạng thái chỉnh sửa để so sánh và hoàn tác; tách riêng khung cắt ảnh thường và ảnh thẻ. */
function snapshot(e) {
  return structuredClone({
    rotate: e.rotate, flipH: e.flipH, straighten: e.straighten, redact: e.redact?.length ? e.redact : null,
    adjust: hasAdjust(e.adjust) ? e.adjust : null,
    photo: (card ? e.otherCrop : e.crop) ?? null, card: (card ? e.crop : e.otherCrop) ?? null
  });
}

const sameState = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const edits = createHistory(changes => {
  for (const { target: it, state } of changes) {
    const { photo, card: cardCrop, ...rest } = structuredClone(state);
    it.edit = { ...rest, crop: card ? cardCrop : photo, otherCrop: card ? photo : cardCrop, bgMask: it.edit.bgMask };
    it.saved = state;
  }
  const targets = changes.map(c => c.target);
  if (!targets.includes(active)) select(targets[0]);
  enqueue(targets);
  syncAdjustUI();
  drawLive();
}, () => syncHistory());

/** Ghi thay đổi vào lịch sử và xuất lại các ảnh thật sự đổi. */
function commitEdits(list) {
  const changes = [];
  for (const it of list) {
    const after = snapshot(it.edit);
    if (sameState(it.saved, after)) continue;
    changes.push({ target: it, before: it.saved, after });
    it.saved = after;
  }
  if (!changes.length) { if (list.includes(active)) renderActive(); return; }
  edits.push(changes);
  enqueue(changes.map(c => c.target));
  if (changes.some(c => c.target === active)) drawLive();
}

function undo() {
  if (redacting) redactor.undo();
  else if (!cropping) edits.undo();
}

function redo() {
  if (!cropping && !redacting) edits.redo();
}

function resetEdits() {
  if (!active || cropping || redacting) return;
  active.edit = { ...blankEdit(), bgMask: active.edit.bgMask };
  commitEdits([active]);
  syncAdjustUI();
}

function syncHistory() {
  const tool = cropping || redacting;
  $('undoBtn').disabled = redacting ? false : tool || !edits.canUndo;
  $('redoBtn').disabled = tool || !edits.canRedo;
  $('resetBtn').disabled = tool || !active || sameState(active.saved, snapshot(blankEdit()));
}

/* ---------------- Xem nhanh & thu phóng ---------------- */

let dragging = false;   // đang kéo một thanh trượt
let holding = false;    // đang giữ nút xem ảnh trước khi chỉnh
let liveFrame = 0;

const viewer = createViewer($('stage'), $('view'), {
  onZoom: k => { $('zoomPct').textContent = `${Math.round(k * 100)}%`; },
  enabled: () => Boolean(active?.preview) && !cropping && !redacting
});

function hideLive() {
  cancelAnimationFrame(liveFrame);
  $('liveCanvas').hidden = true;
  $('originalBadge').hidden = true;
}

/** Vẽ ngay kết quả từ bản xem trước thu nhỏ, không chờ xuất ảnh đủ độ phân giải. */
function drawLive() {
  cancelAnimationFrame(liveFrame);
  liveFrame = requestAnimationFrame(() => {
    const it = active;
    if (!it?.preview || cropping || redacting) return;
    const base = engineOptions();
    const options = {
      ...base,
      ...(card ? {} : { resizeMode: 'max', maxSide: 1200 }),
      bgColor: card && !holding ? bgColor() : null,
      watermark: holding ? null : base.watermark
    };
    const edit = holding ? { ...it.edit, adjust: null, redact: null } : it.edit;
    const { canvas } = render(it.preview, edit, options);
    const live = $('liveCanvas');
    live.width = canvas.width;
    live.height = canvas.height;
    live.getContext('2d').drawImage(canvas, 0, 0);
    live.hidden = false;
    $('originalBadge').hidden = !holding;
    const r = it.result;
    const same = r && Math.abs(r.w / r.h - canvas.width / canvas.height) < 0.01;
    // Xem ảnh gốc thì giữ nguyên khung; đổi hình dạng thì ước lượng cỡ theo cạnh dài của lần xuất trước.
    if (!holding && !same) {
      const k = (r ? Math.max(r.w, r.h) : Math.max(it.bitmap.width, it.bitmap.height)) / Math.max(canvas.width, canvas.height);
      viewer.setSize(canvas.width * k, canvas.height * k);
    }
  });
}

function holdOriginal(on) {
  if (on === holding || (on && $('originalBtn').disabled)) return;
  holding = on;
  $('originalBtn').classList.toggle('on', on);
  if (on || active?.status !== 'done') drawLive();
  else hideLive();
}

/* ---------------- Màu và ánh sáng ---------------- */

const adjustInputs = Object.fromEntries(ADJUST_KEYS.map(k => [k, document.querySelector(`[data-adjust="${k}"] input`)]));

function fillRange(el) {
  const at = v => ((v - el.min) / (el.max - el.min)) * 100;
  const zero = Number(el.min) < 0 ? at(0) : 0;
  const now = at(el.value);
  el.style.setProperty('--from', `${Math.min(zero, now)}%`);
  el.style.setProperty('--fill', `${Math.max(zero, now)}%`);
}

function syncAdjustUI() {
  const a = active?.edit.adjust || NO_ADJUST;
  for (const k of ADJUST_KEYS) {
    adjustInputs[k].value = a[k];
    adjustInputs[k].previousElementSibling.textContent = a[k] > 0 ? `+${a[k]}` : a[k];
    fillRange(adjustInputs[k]);
  }
  $('adjustReset').disabled = !hasAdjust(a);
}

function syncAdjustEnabled() {
  const on = Boolean(active?.preview);
  for (const k of ADJUST_KEYS) adjustInputs[k].disabled = !on;
  $('autoBtn').disabled = !on;
}

function setAdjust(patch, { commit = false } = {}) {
  const it = active;
  if (!it?.preview) return;
  const next = { ...NO_ADJUST, ...it.edit.adjust, ...patch };
  it.edit.adjust = hasAdjust(next) ? next : null;
  syncAdjustUI();
  if (cropping || redacting) refreshTool();      // ghi lịch sử khi đóng công cụ
  else if (commit) commitEdits([it]);
  else drawLive();
}

function autoTone() {
  const it = active;
  if (!it?.preview) return;
  const k = Math.min(1, 400 / Math.max(it.preview.width, it.preview.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(it.preview.width * k));
  c.height = Math.max(1, Math.round(it.preview.height * k));
  const ctx = c.getContext('2d');
  ctx.drawImage(it.preview, 0, 0, c.width, c.height);
  const { brightness, contrast, warmth } = autoAdjust(ctx.getImageData(0, 0, c.width, c.height).data);
  setAdjust({ brightness, contrast, warmth }, { commit: true });
}

function adjustAllItems() {
  if (!active || cropping || redacting) return;
  for (const it of items) it.edit.adjust = active.edit.adjust && { ...active.edit.adjust };
  commitEdits(items);
  toast(`Đã áp dụng cho ${items.length} ảnh.`);
}

function bindEditing() {
  for (const k of ADJUST_KEYS) {
    const el = adjustInputs[k];
    el.addEventListener('input', () => { dragging = true; setAdjust({ [k]: Number(el.value) }); });
    el.addEventListener('change', () => { dragging = false; setAdjust({ [k]: Number(el.value) }, { commit: true }); });
    el.addEventListener('dblclick', () => setAdjust({ [k]: 0 }, { commit: true }));
  }
  $('autoBtn').addEventListener('click', autoTone);
  $('adjustReset').addEventListener('click', () => setAdjust(NO_ADJUST, { commit: true }));
  $('adjustAll').addEventListener('click', adjustAllItems);
  $('undoBtn').addEventListener('click', undo);
  $('redoBtn').addEventListener('click', redo);
  $('resetBtn').addEventListener('click', resetEdits);
  $('zoomIn').addEventListener('click', () => viewer.by(1.25));
  $('zoomOut').addEventListener('click', () => viewer.by(0.8));
  $('zoomPct').addEventListener('click', () => viewer.toggle());
  const eye = $('originalBtn');
  eye.addEventListener('pointerdown', () => holdOriginal(true));
  for (const type of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) eye.addEventListener(type, () => holdOriginal(false));
  eye.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); holdOriginal(true); } });
  eye.addEventListener('keyup', () => holdOriginal(false));
  eye.addEventListener('contextmenu', e => e.preventDefault());
  window.addEventListener('blur', () => holdOriginal(false));
  $('straighten').addEventListener('input', e => {
    if (!cropping || !active) return;
    active.edit.straighten = Number(e.target.value);
    refreshTool();
  });
  const keys = $('keysModal');
  $('keysBtn').addEventListener('click', () => keys.showModal());
  $('keysClose').addEventListener('click', () => keys.close());
  keys.addEventListener('click', e => { if (e.target === keys) keys.close(); });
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
  if (!it?.preview) return;
  const live = cropping && !cropper.isFull ? rotateCrop(cropper.get(), cw) : null;
  // orient() xoay trước rồi lật, nên khi đang lật phải xoay ngược chiều để ảnh hiển thị quay đúng hướng.
  const d = cw ? 90 : -90;
  it.edit.rotate = (it.edit.rotate + (it.edit.flipH ? -d : d) + 360) % 360;
  it.edit.crop = rotateCrop(it.edit.crop, cw);
  it.edit.otherCrop = rotateCrop(it.edit.otherCrop, cw);
  it.edit.redact = transformShapes(redacting ? redactor.shapes : it.edit.redact, cw ? 'cw' : 'ccw');
  afterEdit(it, live);
}

function flip() {
  const it = active;
  if (!it?.preview) return;
  const c0 = cropping && !cropper.isFull ? cropper.get() : null;
  it.edit.flipH = !it.edit.flipH;
  // Lật gương thì góc nghiêng cũng đổi chiều.
  it.edit.straighten = -it.edit.straighten || 0;
  for (const key of ['crop', 'otherCrop']) {
    const c = it.edit[key];
    if (c) it.edit[key] = { ...c, x: 1 - c.x - c.w };
  }
  it.edit.redact = transformShapes(redacting ? redactor.shapes : it.edit.redact, 'flip');
  afterEdit(it, c0 && { ...c0, x: 1 - c0.x - c0.w });
}

/** @param crop khung đang kéo dở, đã xoay/lật theo ảnh */
function afterEdit(it, crop) {
  if (redacting) loadRedactor(it);
  else if (cropping) {
    // Ảnh thẻ luôn giữ tỷ lệ dọc của khổ thẻ, nên xoay ảnh thì đặt lại khung.
    loadCropper(it, card && crop && Math.abs(crop.aspect - visaRatio()) > 0.002 ? null : crop);
  } else commitEdits([it]);
}

/** Vẽ lại ảnh nền của công cụ đang mở, giữ khung cắt hoặc vùng che đang làm dở. */
function refreshTool() {
  if (redacting) loadRedactor(active, redactor.shapes);
  else if (cropping) loadCropper(active, cropper.isFull ? null : cropper.get());
}

/** Bản xem trước đã xoay/lật và chỉnh màu; tùy chọn thêm vùng che và xoay nghiêng. */
function toolImage(it, { redact = false, angle = false } = {}) {
  const c = toneCanvas(orient(it.preview, it.edit.rotate, it.edit.flipH), it.edit.adjust);
  if (redact) applyRedactions(c, it.edit.redact);
  return angle ? straighten(c, it.edit.straighten) : c;
}

/** Hủy công cụ: trả lại hình học và vùng che, giữ phần chỉnh màu làm trong lúc mở công cụ. */
function restoreGeometry(it, backup) {
  for (const k of ['rotate', 'flipH', 'straighten', 'crop', 'otherCrop', 'redact']) it.edit[k] = backup[k];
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
  cropper?.setGuide(card);
  $('aiAlignBtn').hidden = !card;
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
    const angle = it.edit.straighten;
    const face = await analyzeFace(straighten(orient(it.preview, it.edit.rotate, it.edit.flipH), angle));
    if (active !== it || !cropping || angle !== it.edit.straighten) return;
    status.hidden = false;
    if (!face) {
      status.textContent = 'Không thấy khuôn mặt. Bạn có thể tự căn khung.';
      return;
    }
    it.faceCheck = face;
    const real = realOriented(it);
    const crop = visaCrop(face, real.w, real.h, visaRatio());
    cropper.load(toolImage(it, { redact: true, angle: true }), crop, crop.aspect, real.w, real.h);
    syncFaceGuide();
    it.faceTight = crop.fitted;
    status.textContent = crop.fitted ? 'Ảnh chụp gần. Hãy chừa khoảng trống trên đầu.' : 'Đã căn mặt. Kiểm tra rồi bấm Áp dụng.';
  });
}

function loadCropper(it, crop) {
  // Hiện luôn các vùng đã che để khung cắt khớp với ảnh xuất.
  const prev = toolImage(it, { redact: true, angle: true });
  const real = realOriented(it);
  let aspect = card ? visaRatio() : aspectValue($('aspectChips').querySelector('.on')?.dataset.a || 'free', real);
  if (crop?.aspect) {
    // Giữ khóa tỷ lệ của lần cắt trước và đánh dấu đúng nút tỷ lệ.
    aspect = crop.aspect;
    const match = [...$('aspectChips').querySelectorAll('button')].find(b => Math.abs(aspectValue(b.dataset.a, real) - aspect) < 0.002);
    $('aspectChips').querySelectorAll('button').forEach(b => b.classList.toggle('on', b === match));
  }
  cropper.load(prev, crop, aspect, real.w, real.h);
  $('straighten').value = it.edit.straighten;
  $('straightenOut').textContent = `${it.edit.straighten.toFixed(1).replace('.0', '').replace('.', ',')}°`;
  fillRange($('straighten'));
  syncFaceGuide();
}

function aspectValue(a, real) {
  if (a === 'free') return null;
  if (a === 'orig') return real.w / real.h;
  return Number(a);
}

async function enterCrop() {
  const it = active;
  if (!it || cropping) return;
  if (redacting) exitRedact(true);
  const requestedCard = card;
  if (!it.preview) {
    try { await loadBitmap(it); } catch { return; }
  }
  if (active !== it || card !== requestedCard || cropping) return;
  cropping = true;
  cropBackup = { ...it.edit, crop: it.edit.crop && { ...it.edit.crop } };
  cropper ??= createCropper($('cropHost'));
  // Ảnh thẻ chọn sẵn khổ đang xuất (3×4 hoặc 4×6) kèm hướng dẫn vị trí khuôn mặt.
  $('aspectChips').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.a === 'free'));
  $('faceAlignStatus').hidden = true;
  $('cropHost').hidden = false;
  hideLive();
  $('view').hidden = true;
  $('cropBar').hidden = false;
  $('cropBtn').classList.add('on');
  $('stage').classList.add('px-stage--crop');
  viewer.refresh();
  const keep = !card || cropFitsCard(it);
  loadCropper(it, keep ? it.edit.crop : null);
  renderExport(it);
  updateSummary();
}

function exitCrop(apply) {
  if (!cropping) return;
  const it = active;
  cropping = false;
  $('cropHost').hidden = true;
  $('view').hidden = false;
  viewer.refresh();
  $('cropBar').hidden = true;
  $('cropBtn').classList.remove('on');
  $('stage').classList.remove('px-stage--crop');
  if (!it) return;
  if (apply) it.edit.crop = cropper.isFull ? null : cropper.get();
  else if (cropBackup) restoreGeometry(it, cropBackup);
  commitEdits([it]);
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
  redactor.load(toolImage(it), shapes);
}

async function enterRedact() {
  const it = active;
  if (!it || redacting) return;
  if (cropping) exitCrop(true);
  if (!it.preview) {
    try { await loadBitmap(it); } catch { return; }
  }
  if (active !== it || redacting) return;
  redacting = true;
  redactBackup = { ...it.edit };
  redactor ??= createRedactor($('redactHost'), () => redactTool);
  $('redactHost').hidden = false;
  hideLive();
  $('view').hidden = true;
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
  $('view').hidden = false;
  viewer.refresh();
  $('redactBar').hidden = true;
  $('redactBtn').classList.remove('on');
  $('stage').classList.remove('px-stage--crop');
  if (!it) return;
  if (apply) it.edit.redact = redactor.shapes.length ? redactor.shapes : null;
  else if (redactBackup) restoreGeometry(it, redactBackup);
  commitEdits([it]);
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
  document.body.classList.toggle('px-card', card);
  const kind = card ? settings.visaSize : 'photo';
  for (const [id, value] of [['kindSeg', kind], ['noiseSeg', settings.noiseLevel], ['sizeModeSeg', settings.sizeMode],
    ['wmKindSeg', settings.wmKind], ['wmColorSeg', settings.wmColor], ['wmPosSeg', settings.wmPos]]) {
    $(id).querySelectorAll('button').forEach(b => {
      b.classList.toggle('on', b.dataset.v === value);
      b.setAttribute('aria-pressed', String(b.dataset.v === value));
    });
  }
  $('noiseHint').hidden = settings.noiseLevel === 'none';
  $('lossless').checked = settings.lossless;
  $('iccRow').hidden = !settings.lossless;
  $('removeIcc').checked = settings.removeIcc;
  $('groupFormat').hidden = settings.lossless;
  $('qualityGroup').hidden = settings.lossless;
  const { format, quality } = opts();
  $('fmtSeg').querySelectorAll('button').forEach(b => {
    b.classList.toggle('on', b.dataset.v === format);
    b.setAttribute('aria-pressed', String(b.dataset.v === format));
  });
  $('quality').value = quality;
  syncRangeFill();
  $('qualityOut').textContent = `${quality}%`;
  const byTarget = settings.sizeMode === 'target';
  $('qualityRow').hidden = byTarget;
  $('targetRow').hidden = !byTarget;
  $('targetKB').value = settings.targetKB;
  $('wmTextRow').hidden = settings.wmKind !== 'text';
  $('wmLogoRow').hidden = settings.wmKind !== 'logo';
  $('wmCommon').hidden = settings.wmKind === 'none';
  $('wmLogoStatus').textContent = logo ? 'Đã có logo.' : 'PNG nền trong cho kết quả đẹp nhất.';
  if (document.activeElement !== $('wmText')) $('wmText').value = settings.wmText;
  if (document.activeElement !== $('namePattern')) $('namePattern').value = settings.namePattern;
  for (const [id, key] of [['wmSize', 'wmSize'], ['wmOpacity', 'wmOpacity']]) {
    $(id).value = settings[key];
    $(`${id}Out`).textContent = `${settings[key]}%`;
    fillRange($(id));
  }
  // Mục thu gọn vẫn cho thấy thiết lập đang bật.
  $('sizeNote').textContent = { fb: '2048 px', max: `≤ ${settings.maxSide} px`, percent: `${settings.percent}%`, exact: settings.keepRatio ? `Rộng ${settings.exactW} px` : `${settings.exactW} × ${settings.exactH}` }[settings.resizeMode] || '';
  $('markNote').textContent = { text: settings.wmText.trim() ? 'Chữ' : 'Chưa nhập chữ', logo: logo ? 'Logo' : 'Chưa chọn logo' }[settings.wmKind] || '';
  $('noiseNote').textContent = { light: 'Nhẹ', medium: 'Vừa', strong: 'Mạnh' }[settings.noiseLevel] || '';
  syncNameSample();
  $('qualityRow').classList.toggle('px-dim', format === 'png');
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
  syncVisaSample();
  $('cropLabel').textContent = card ? 'Căn khung' : 'Cắt';
  $('cropBtn').setAttribute('aria-label', card ? 'Căn khung ảnh thẻ' : 'Cắt ảnh');
  $('cropBtn').title = card ? `Căn khung ${settings.visaSize === '3x4' ? '3×4' : '4×6'} (C)` : 'Cắt và xoay nghiêng (C)';
  $('maxSide').value = settings.maxSide;
  $('percent').value = settings.percent;
  $('exactW').value = settings.exactW;
  $('exactH').value = settings.exactH;
  $('exactH').disabled = settings.keepRatio;
  $('keepRatio').checked = settings.keepRatio;

  const own = userPresets.findIndex(p => PRESET_KEYS.every(k => (p.values[k] ?? DEFAULTS[k]) === settings[k]));
  const builtin = Object.entries(PRESETS).find(([, preset]) => Object.entries(preset).every(([k, v]) => settings[k] === v));
  $('presets').value = own >= 0 ? `user:${own}` : builtin?.[0] ?? 'custom';
  $('presetDelete').hidden = own < 0;
}

/* ---------------- Mẫu xuất, logo, tên file ---------------- */

function renderUserPresets() {
  $('userPresets').replaceChildren(...userPresets.map((p, i) => new Option(p.name, `user:${i}`)));
  $('userPresets').hidden = !userPresets.length;
}

function storeUserPresets(next) {
  try {
    localStorage.setItem(PRESET_STORE, JSON.stringify(next));
  } catch {
    toast('Trình duyệt không cho lưu mẫu.', 'error');
    return false;
  }
  userPresets = next;
  renderUserPresets();
  syncSettingsUI();
  return true;
}

function savePreset(name) {
  const values = Object.fromEntries(PRESET_KEYS.map(k => [k, settings[k]]));
  // Trùng tên thì cập nhật mẫu cũ; trùng thiết lập thì chỉ giữ tên mới.
  const rest = userPresets.filter(p => p.name !== name && !PRESET_KEYS.every(k => p.values[k] === values[k]));
  return storeUserPresets([...rest, { name, values }]);
}

/** Thu nhỏ logo về ≤ 512 px và lưu trên máy để lần sau dùng lại. */
async function setLogo(src, { save = false } = {}) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const k = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  logo = await createImageBitmap(c);
  if (save) {
    try { localStorage.setItem(LOGO_STORE, c.toDataURL('image/png')); } catch { toast('Logo dùng được trong lần này nhưng không lưu lại được.', 'info'); }
  }
}

const outTag = r => (r.visa ? `the-${settings.visaSize}` : r.lossless ? 'sach-metadata' : 'pixpress');

function syncNameSample() {
  const r = active?.status === 'done' ? active.result : null;
  $('nameSample').textContent = r ? outName(active) : outputName(settings.namePattern, { name: active?.name || 'anh.jpg', index: 1, w: 1200, h: 800, tag: 'pixpress', ext: 'jpg' });
}

function bindExtras() {
  $('presetSave').addEventListener('click', () => {
    $('presetForm').hidden = !$('presetForm').hidden;
    if (!$('presetForm').hidden) $('presetName').focus();
  });
  $('presetForm').addEventListener('submit', e => {
    e.preventDefault();
    const name = $('presetName').value.trim();
    if (!name || !savePreset(name)) return;
    $('presetName').value = '';
    $('presetForm').hidden = true;
    $('presets').focus();
    toast(`Đã lưu mẫu “${name}”.`);
  });
  $('presetDelete').addEventListener('click', () => {
    const [kind, i] = $('presets').value.split(':');
    if (kind === 'user') storeUserPresets(userPresets.filter((_, n) => n !== Number(i)));
  });

  const setMark = (patch, delay) => { changeSettings(patch, delay); drawLive(); };
  for (const [id, key] of [['wmKindSeg', 'wmKind'], ['wmColorSeg', 'wmColor'], ['wmPosSeg', 'wmPos']]) {
    $(id).addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) setMark({ [key]: b.dataset.v }, 0);
    });
  }
  $('wmText').addEventListener('input', e => setMark({ wmText: e.target.value }, 500));
  for (const id of ['wmSize', 'wmOpacity']) $(id).addEventListener('input', e => setMark({ [id]: Number(e.target.value) }, 350));
  $('wmLogoBtn').addEventListener('click', () => $('wmLogoInput').click());
  $('wmLogoInput').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      await setLogo(url, { save: true });
      setMark({}, 0);
    } catch {
      toast('Không đọc được logo này.', 'error');
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  $('namePattern').addEventListener('input', e => {
    settings.namePattern = e.target.value;
    saveSettings();
    syncSettingsUI();
  });
  $('namePattern').addEventListener('blur', () => {
    if (!settings.namePattern.trim()) { settings.namePattern = DEFAULT_NAME; saveSettings(); }
    syncSettingsUI();
  });
  $('nameTokens').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const el = $('namePattern');
    el.focus();
    el.setRangeText(b.dataset.token, el.selectionStart, el.selectionEnd, 'end');
    el.dispatchEvent(new Event('input'));
  });
}

const syncRangeFill = () => fillRange($('quality'));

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
  $('lossless').addEventListener('change', e => changeSettings({ lossless: e.target.checked }, 0));
  $('noiseSeg').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) changeSettings({ noiseLevel: b.dataset.v }, 0);
  });
  $('presets').addEventListener('change', e => {
    const [kind, i] = e.target.value.split(':');
    const own = kind === 'user' && userPresets[Number(i)];
    const preset = own ? Object.fromEntries(PRESET_KEYS.map(k => [k, own.values[k] ?? DEFAULTS[k]])) : PRESETS[kind];
    if (preset) { changeSettings(preset, 0); drawLive(); }
  });
  $('fmtSeg').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b && !b.disabled) changeSettings({ format: b.dataset.v }, 0);
  });
  $('quality').addEventListener('input', e => {
    $('qualityOut').textContent = `${e.target.value}%`;
    syncRangeFill();
    changeSettings({ quality: Number(e.target.value) }, 350);
  });
  $('resizeMode').addEventListener('change', e => changeSettings({ resizeMode: e.target.value }, 0));
  $('kindSeg').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) setKind(b.dataset.v);
  });
  const num = (id, key, min, max) => $(id).addEventListener('change', e => {
    const v = Math.min(max, Math.max(min, Math.round(Number(e.target.value) || min)));
    changeSettings({ [key]: v });
  });
  num('targetKB', 'targetKB', 5, 20000);
  $('sizeModeSeg').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) changeSettings({ sizeMode: b.dataset.v }, 0);
  });
  num('maxSide', 'maxSide', 16, 16000);
  num('percent', 'percent', 1, 100);
  num('exactW', 'exactW', 1, 16000);
  num('exactH', 'exactH', 1, 16000);
  $('keepRatio').addEventListener('change', e => changeSettings({ keepRatio: e.target.checked }));
}

/* ---------------- Downloads ---------------- */

function outName(it) {
  const r = it.result;
  return outputName(settings.namePattern, { name: it.name, index: items.indexOf(it) + 1, w: r.w, h: r.h, tag: outTag(r), ext: r.ext });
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
      const name = uniqueName(outName(it), used);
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
  document.addEventListener('keyup', e => { if (e.key === '\\') holdOriginal(false); });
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
  fillRange($('brushSize'));
  $('brushSize').addEventListener('input', e => { redactTool.brush = Number(e.target.value) / 1000; fillRange(e.target); });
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
    if (b) { changeSettings({ bg: b.dataset.b }, 0); drawLive(); }
  });
  $('zipBtn').addEventListener('click', downloadZip);
  $('clearBtn').addEventListener('click', clearAll);

  document.addEventListener('keydown', e => {
    if (document.querySelector('.px-modal[open]')) return;
    if (e.defaultPrevented) return;
    const field = e.target.closest?.('input, select, textarea, [contenteditable]');
    const typing = field && !field.matches('[type="range"], [type="checkbox"], select');
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !typing) {
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') { e.preventDefault(); return k === 'y' || e.shiftKey ? redo() : undo(); }
    }
    if (field) return;
    if (e.key === 'Enter' && e.target.closest?.('button, summary, a')) return;
    if (redacting && e.key === 'Escape') return exitRedact(false);
    if (redacting && e.key === 'Enter') return exitRedact(true);
    if (cropping && e.key === 'Escape') return exitCrop(false);
    if (cropping && e.key === 'Enter') return exitCrop(true);
    if (!active || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'c') return void (cropping ? exitCrop(true) : enterCrop());
    if (k === 'b') return void (redacting ? exitRedact(true) : enterRedact());
    if (k === 'r') return rotate(!e.shiftKey);
    if (k === 'h') return flip();
    if (k === '?') return $('keysModal').showModal();
    if (cropping || redacting) return;
    if (k === 'delete' || k === 'backspace') { e.preventDefault(); return removeItem(active); }
    if (k === '+' || k === '=') return viewer.by(1.25);
    if (k === '-') return viewer.by(0.8);
    if (k === '0') return viewer.fit();
    if (k === '1') return viewer.actual();
    if (k === '\\') return holdOriginal(true);
    if (k === 'd') return downloadOne(active);
    if (k === 'arrowleft' || k === 'arrowright') {
      const next = items[items.indexOf(active) + (k === 'arrowright' ? 1 : -1)];
      if (next) { e.preventDefault(); select(next); }
    }
  });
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
  if (settings.format === 'avif' && !encoders.avif) settings.format = 'webp';
  if (settings.format === 'webp' && !encoders.webp) settings.format = 'jpeg';
  const savedLogo = (() => { try { return localStorage.getItem(LOGO_STORE); } catch { return null; } })();
  if (savedLogo) await setLogo(savedLogo).catch(() => {});
  applyHash();
  renderUserPresets();
  syncAdjustUI();
  syncSettingsUI();
  bindSettings();
  bindInput();
  bindTools();
  bindCompare();
  bindEditing();
  bindExtras();
  window.addEventListener('hashchange', () => {
    if (redacting) exitRedact(true);
    if (cropping) exitCrop(false);
    applyHash();
    changeSettings({}, 0);
    openStartTool();
  });
}

init();
