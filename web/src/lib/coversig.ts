/**
 * A small picture fingerprint for book covers, so a book can be found by holding its cover to the camera:
 * a colour histogram (8 hues × 3 saturations × 3 brightnesses = 72 bins, robust to angle and distance)
 * plus a 64-bit difference hash of the layout. Stored as text: "<72 bins as base64>.<16 hex>".
 */
export function coverSig(source: CanvasImageSource, sx: number, sy: number, sw: number, sh: number): string {
  const W = 36, H = 50;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, W, H);
  const px = ctx.getImageData(0, 0, W, H).data;
  const bins = new Array(72).fill(0);
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d > 0) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const s = max ? d / max : 0;
    const hb = Math.min(7, Math.floor(h / 6 * 8)), sb = s < 0.2 ? 0 : s < 0.55 ? 1 : 2, vb = max < 0.3 ? 0 : max < 0.7 ? 1 : 2;
    bins[(hb * 3 + sb) * 3 + vb]++;
  }
  const total = W * H;
  const hist = Uint8Array.from(bins.map((n) => Math.min(255, Math.round((n / total) * 255))));
  // Layout: 9×8 grey, each pixel brighter or darker than its right neighbour.
  const g = document.createElement('canvas');
  g.width = 9; g.height = 8;
  const gx = g.getContext('2d', { willReadFrequently: true })!;
  gx.drawImage(c, 0, 0, 9, 8);
  const gp = gx.getImageData(0, 0, 9, 8).data;
  const lum = (x: number, y: number) => { const i = (y * 9 + x) * 4; return gp[i] * 0.299 + gp[i + 1] * 0.587 + gp[i + 2] * 0.114; };
  let hex = '';
  for (let y = 0; y < 8; y++) {
    let byte = 0;
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (lum(x, y) < lum(x + 1, y) ? 1 : 0);
    hex += byte.toString(16).padStart(2, '0');
  }
  return `${btoa(String.fromCharCode(...hist))}.${hex}`;
}

/** The middle of what the camera sees, in book proportions (where the box on screen is). */
export function coverSigFromVideo(video: HTMLVideoElement): string | null {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return null;
  let h = vh * 0.8, w = h / 1.4;
  if (w > vw * 0.8) { w = vw * 0.8; h = w * 1.4; }
  return coverSig(video, (vw - w) / 2, (vh - h) / 2, w, h);
}
