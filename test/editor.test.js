import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_ADJUST, applySharpen, applyTone, autoAdjust, coverScale } from '../src/adjust.js';
import { createHistory } from '../src/history.js';
import { fitToSize, outputName, uniqueName } from '../src/output.js';
import { placeMark } from '../src/watermark.js';

const px = (...rgb) => Uint8ClampedArray.from([...rgb, 255]);

test('tone controls move pixels in the expected direction and keep black, white and alpha', () => {
  assert.deepEqual([...applyTone(px(10, 120, 200), NO_ADJUST)], [10, 120, 200, 255]);
  assert.ok(applyTone(px(100, 100, 100), { ...NO_ADJUST, brightness: 50 })[0] > 100);
  assert.deepEqual([...applyTone(px(0, 255, 0), { ...NO_ADJUST, brightness: 50 })], [0, 255, 0, 255]);
  assert.ok(applyTone(px(60, 60, 60), { ...NO_ADJUST, contrast: 50 })[0] < 60);
  const [r, , b] = applyTone(px(120, 120, 120), { ...NO_ADJUST, warmth: 60 });
  assert.ok(r > 120 && b < 120);
  const gray = applyTone(px(200, 50, 50), { ...NO_ADJUST, saturation: -100 });
  assert.ok(gray[0] === gray[1] && gray[1] === gray[2]);
});

test('sharpen leaves flat areas alone and strengthens an edge', () => {
  const flat = new Uint8ClampedArray(5 * 5 * 4).fill(90);
  assert.ok(applySharpen(flat.slice(), 5, 5, 100).every(v => v === 90));
  const edge = new Uint8ClampedArray(5 * 5 * 4).fill(255);
  for (let i = 0; i < 25; i++) edge.fill(i % 5 < 2 ? 80 : 160, i * 4, i * 4 + 3);
  const out = applySharpen(edge.slice(), 5, 5, 100);
  assert.ok(out[(2 * 5 + 1) * 4] < 80 && out[(2 * 5 + 2) * 4] > 160);
});

test('auto adjust brightens a dark image and corrects a blue cast', () => {
  const data = new Uint8ClampedArray(400);
  for (let i = 0; i < 100; i++) data.set([20 + i * 0.4, 25 + i * 0.4, 50 + i * 0.4, 255], i * 4);
  const a = autoAdjust(data);
  assert.ok(a.brightness > 0 && a.contrast > 0 && a.warmth > 0);
});

test('straightening scale covers every corner', () => {
  assert.equal(coverScale(400, 300, 0), 1);
  for (const [w, h, deg] of [[400, 300, 10], [300, 900, -15]]) {
    const k = coverScale(w, h, deg), a = (deg * Math.PI) / 180;
    for (const [x, y] of [[w / 2, h / 2], [-w / 2, h / 2]]) {
      const u = (x * Math.cos(a) + y * Math.sin(a)) / k, v = (-x * Math.sin(a) + y * Math.cos(a)) / k;
      assert.ok(Math.abs(u) <= w / 2 + 1e-6 && Math.abs(v) <= h / 2 + 1e-6);
    }
  }
});

test('fitToSize uses the best quality, shrinks when needed and reports a miss', async () => {
  const encode = async (q, s) => ({ size: Math.round(1000 * q * s * s) });
  const easy = await fitToSize(encode, 2000);
  assert.deepEqual([easy.quality, easy.scale], [0.95, 1]);
  const mid = await fitToSize(encode, 700);
  assert.ok(mid.blob.size <= 700 && mid.blob.size > 670 && mid.scale === 1);
  const small = await fitToSize(encode, 100);
  assert.ok(small.hit && small.blob.size <= 100 && small.scale < 1);
  assert.equal((await fitToSize(async () => ({ size: 500 }), 10)).hit, false);
});

test('file names fill variables, drop unsafe characters and stay unique', () => {
  const info = { name: 'a/b.photo.jpg', index: 3, w: 800, h: 600, tag: 'pixpress', ext: 'webp', date: new Date(2026, 0, 5) };
  assert.equal(outputName('{so}_{ten}_{rong}x{cao}_{ngay}', info), '03_a-b.photo_800x600_2026-01-05.webp');
  assert.equal(outputName('  ', info), 'a-b.photo-pixpress.webp');
  assert.equal(outputName('...', info), 'a-b.photo-pixpress.webp');
  const used = new Set();
  assert.deepEqual(['x.jpg', 'X.jpg', 'x.jpg'].map(n => uniqueName(n, used)), ['x.jpg', 'X-2.jpg', 'x-3.jpg']);
});

test('history restores several targets in one step and forgets removed ones', () => {
  const state = { a: 1, b: 1 };
  const h = createHistory(list => list.forEach(({ target, state: s }) => { state[target] = s; }));
  h.push([{ target: 'a', before: 1, after: 2 }, { target: 'b', before: 1, after: 2 }]);
  h.undo();
  assert.deepEqual(state, { a: 1, b: 1 });
  h.redo();
  assert.deepEqual(state, { a: 2, b: 2 });
  h.forget('a'); h.forget('b');
  assert.equal(h.canUndo, false);
});

test('watermark positions stay inside the margin', () => {
  assert.deepEqual(placeMark('tl', 100, 80, 20, 10, 4), { x: 4, y: 4 });
  assert.deepEqual(placeMark('br', 100, 80, 20, 10, 4), { x: 76, y: 66 });
  assert.deepEqual(placeMark('mc', 100, 80, 20, 10, 4), { x: 40, y: 35 });
});
