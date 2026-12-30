/** Đóng dấu chữ hoặc logo lên ảnh xuất. Cỡ tính theo cạnh ngắn để dấu cân đối trên mọi kích thước. */

export const WM_POSITIONS = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];

/** Góc trên-trái của dấu kích thước w×h trong khung W×H. */
export function placeMark(pos, W, H, w, h, margin) {
  const x = { l: margin, c: (W - w) / 2, r: W - w - margin }[pos[1]];
  const y = { t: margin, m: (H - h) / 2, b: H - h - margin }[pos[0]];
  return { x, y };
}

/** Có dấu để vẽ không (chữ rỗng hoặc chưa có logo thì không). */
export const hasWatermark = wm => Boolean(wm && (wm.kind === 'text' ? wm.text?.trim() : wm.kind === 'logo' && wm.logo));

/** @param {{kind:'text'|'logo', text:string, color:string, logo:ImageBitmap|null, pos:string, size:number, opacity:number}} wm */
export function drawWatermark(canvas, wm) {
  if (!hasWatermark(wm)) return canvas;
  const { width: W, height: H } = canvas;
  const ctx = canvas.getContext('2d');
  const short = Math.min(W, H);
  const margin = Math.round(short * 0.035);
  const maxW = W - margin * 2;
  ctx.save();
  ctx.globalAlpha = wm.opacity / 100;
  if (wm.kind === 'logo') {
    const k = Math.min((short * wm.size * 2.5) / 100 / Math.max(wm.logo.width, wm.logo.height), maxW / wm.logo.width);
    const w = wm.logo.width * k, h = wm.logo.height * k;
    const { x, y } = placeMark(wm.pos, W, H, w, h, margin);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(wm.logo, x, y, w, h);
  } else {
    const text = wm.text.trim();
    let px = Math.max(8, (short * wm.size) / 100);
    const setFont = () => { ctx.font = `600 ${px}px Inter, system-ui, sans-serif`; };
    setFont();
    const wide = ctx.measureText(text).width;
    if (wide > maxW) { px *= maxW / wide; setFont(); }
    const w = ctx.measureText(text).width;
    const { x, y } = placeMark(wm.pos, W, H, w, px, margin);
    // Viền mờ khác tông để chữ đọc được trên cả nền sáng lẫn nền tối.
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, px * 0.08);
    ctx.strokeStyle = wm.color === 'black' ? 'rgba(255,255,255,.55)' : 'rgba(0,0,0,.45)';
    ctx.strokeText(text, x, y + px / 2);
    ctx.fillStyle = wm.color === 'black' ? '#111111' : '#ffffff';
    ctx.fillText(text, x, y + px / 2);
  }
  ctx.restore();
  return canvas;
}
