export function addGaussianNoise(canvas, sigma = 1.5) {
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const u1 = Math.random() || 1e-6;
      const z = sigma * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * Math.random());
      d[i + c] = Math.min(255, Math.max(0, Math.round(d[i + c] + z)));
    }
  }
  ctx.putImageData(img, 0, 0);
}
