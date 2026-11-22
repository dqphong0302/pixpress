import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker/clearshot-redirect.mjs';

test('ClearShot opens PixPress metadata without forwarding the old URL parameters', async () => {
  const request = new Request('https://clearshot.phongdang.io.vn/old?file=private');
  const response = await worker.fetch(request);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), 'https://pixpress.classtools.vn/#metadata');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('ClearShot retains health checks and rejects unmatched API requests', async () => {
  const health = await worker.fetch(new Request('https://clearshot.phongdang.io.vn/api/health'));
  assert.equal(health.status, 200);
  assert.equal((await health.json()).service, 'clearshot');
  const missing = await worker.fetch(new Request('https://clearshot.phongdang.io.vn/api/missing'));
  assert.equal(missing.status, 404);
  const post = await worker.fetch(new Request('https://clearshot.phongdang.io.vn/', { method: 'POST' }));
  assert.equal(post.status, 405);
});
