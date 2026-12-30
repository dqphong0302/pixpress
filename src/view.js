/**
 * Khung xem ảnh: vừa khung, phóng to/thu nhỏ quanh con trỏ, kéo để di chuyển, chụm hai ngón.
 * Phần trăm là tỷ lệ giữa điểm ảnh CSS và điểm ảnh của ảnh xuất.
 */
const MAX = 8;
const PAD = 16;

export function createViewer(stage, view, { onZoom, enabled }) {
  let size = { w: 0, h: 0 };
  let zoom = null; // null = vừa khung
  let x = 0, y = 0;
  const pointers = new Map();
  let pinch = null;

  const fitScale = () => (size.w ? Math.min(1, Math.max(0.01, (stage.clientWidth - PAD * 2) / size.w), Math.max(0.01, (stage.clientHeight - PAD * 2) / size.h)) : 1);
  const scale = () => zoom ?? fitScale();

  function layout() {
    const k = scale();
    const w = size.w * k, h = size.h * k;
    const limX = Math.max(0, (w - stage.clientWidth) / 2 + PAD);
    const limY = Math.max(0, (h - stage.clientHeight) / 2 + PAD);
    if (zoom == null) x = y = 0;
    x = Math.min(limX, Math.max(-limX, x));
    y = Math.min(limY, Math.max(-limY, y));
    view.style.width = `${w}px`;
    view.style.height = `${h}px`;
    view.style.transform = `translate(${x}px, ${y}px)`;
    stage.classList.toggle('px-stage--zoomed', zoom != null && zoom > fitScale() && enabled());
    onZoom(k, zoom == null);
  }

  /** Tọa độ con trỏ tính từ tâm khung. */
  function fromCenter(cx, cy) {
    const r = stage.getBoundingClientRect();
    return [cx - r.left - r.width / 2, cy - r.top - r.height / 2];
  }

  function zoomTo(next, px = 0, py = 0) {
    if (!size.w) return;
    const old = scale();
    const k = Math.min(MAX, next);
    if (k <= fitScale()) zoom = null;
    else {
      x = px - (px - x) * (k / old);
      y = py - (py - y) * (k / old);
      zoom = k;
    }
    layout();
  }

  stage.addEventListener('wheel', e => {
    if (!enabled()) return;
    // Trang xếp dọc cần cuộn được, nên ở đó chỉ phóng to khi giữ Ctrl/⌘ (chụm trên trackpad cũng gửi Ctrl).
    if (!e.ctrlKey && !e.metaKey && !matchMedia('(min-width: 981px)').matches) return;
    e.preventDefault();
    const lines = e.deltaMode === 1 ? 16 : 1;
    zoomTo(scale() * Math.exp(-Math.max(-120, Math.min(120, e.deltaY * lines)) * (e.ctrlKey ? 0.01 : 0.002)), ...fromCenter(e.clientX, e.clientY));
  }, { passive: false });

  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  };
  stage.addEventListener('pointerdown', e => {
    if (!enabled() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) pinch = { ...spread(), k: scale() };
    if (zoom != null || pointers.size === 2) stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', e => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pinch && pointers.size === 2) {
      const now = spread();
      zoomTo(pinch.k * (now.d / Math.max(1, pinch.d)), ...fromCenter(now.cx, now.cy));
    } else if (zoom != null) {
      x += dx; y += dy;
      layout();
    }
  });
  for (const type of ['pointerup', 'pointercancel']) {
    stage.addEventListener(type, e => { pointers.delete(e.pointerId); pinch = null; });
  }
  stage.addEventListener('dblclick', e => {
    if (enabled()) toggle(...fromCenter(e.clientX, e.clientY));
  });
  new ResizeObserver(layout).observe(stage);

  function toggle(px, py) {
    if (zoom == null && fitScale() < 1) zoomTo(1, px, py);
    else if (zoom == null) zoomTo(2, px, py);
    else { zoom = null; layout(); }
  }

  return {
    setSize(w, h) {
      if (w === size.w && h === size.h) return;
      size = { w, h };
      layout();
    },
    fit() { zoom = null; layout(); },
    actual() { zoomTo(1); },
    toggle,
    by(factor) { zoomTo(scale() * factor); },
    refresh: layout
  };
}
