import { seedFromInput } from './core/rng';
import { Camera } from './map/camera';
import { COLORS } from './map/style';
import { TileCache } from './map/tiles';
import { CityClient, type WorkerLike } from './worker/client';
import type { City } from './model/types';

declare global {
  interface Window { __cityReady?: boolean; __city?: City; __cam?: Camera; __tiles?: TileCache }
}

const params = new URLSearchParams(location.search);
const seed = seedFromInput(params.get('seed') ?? '1');
const sizeParam = Number(params.get('size'));
const size = sizeParam > 0 && isFinite(sizeParam) ? sizeParam : 15000;

const canvas = document.getElementById('map') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const progressEl = document.getElementById('progress')!;
const stageEl = document.getElementById('stage')!;
const fillEl = document.getElementById('fill')!;

const cam = new Camera(size);
let dpr = Math.max(1, window.devicePixelRatio || 1);
function resize() {
  dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = window.innerWidth, h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  cam.resize(w, h);
  dirty = true;
}
let dirty = true;
let fitted = false;
window.addEventListener('resize', resize);
resize();
cam.fit();
window.__cam = cam;

let cache: TileCache | null = null;
let drawnOnce = false;
let sig: number[] = [];

function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = COLORS.outside;
  ctx.fillRect(0, 0, cam.w, cam.h);
  if (!cache) return;
  const z = cam.zoomLevel(dpr);
  const n = 1 << z;
  const span = size / n;
  const a = cam.toWorld(0, 0), b = cam.toWorld(cam.w, cam.h);
  const tx0 = Math.max(0, Math.floor(a.x / span)), tx1 = Math.min(n - 1, Math.floor(b.x / span));
  const ty0 = Math.max(0, Math.floor(a.y / span)), ty1 = Math.min(n - 1, Math.floor(b.y / span));
  ctx.imageSmoothingEnabled = true;
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const dx0 = Math.floor((tx * span - cam.cx) / cam.mpp + cam.w / 2);
      const dy0 = Math.floor((ty * span - cam.cy) / cam.mpp + cam.h / 2);
      const dx1 = Math.ceil(((tx + 1) * span - cam.cx) / cam.mpp + cam.w / 2);
      const dy1 = Math.ceil(((ty + 1) * span - cam.cy) / cam.mpp + cam.h / 2);
      const img = cache.get(z, tx, ty);
      if (img) { ctx.drawImage(img, dx0, dy0, dx1 - dx0, dy1 - dy0); continue; }
      // Fall back to the nearest cached ancestor, scaled; else to cached children (zooming out).
      const T = cache.tileSize;
      let found = false;
      for (let d = 1; d <= z && !found; d++) {
        const p = cache.peek(z - d, tx >> d, ty >> d);
        if (!p) continue;
        const f = 1 << d;
        const sw = T / f;
        ctx.drawImage(p, (tx & (f - 1)) * sw, (ty & (f - 1)) * sw, sw, sw, dx0, dy0, dx1 - dx0, dy1 - dy0);
        found = true;
      }
      if (!found && z < 9) {
        const mx = (dx0 + dx1) / 2, my = (dy0 + dy1) / 2;
        for (let cy = 0; cy < 2; cy++) {
          for (let cx = 0; cx < 2; cx++) {
            const c = cache.peek(z + 1, tx * 2 + cx, ty * 2 + cy);
            if (!c) continue;
            const ax = cx ? mx : dx0, ay = cy ? my : dy0;
            ctx.drawImage(c, 0, 0, T, T, ax, ay, (cx ? dx1 : mx) - ax, (cy ? dy1 : my) - ay);
          }
        }
      }
    }
  }
}

function frame() {
  requestAnimationFrame(frame);
  if (cam.cx !== sig[0] || cam.cy !== sig[1] || cam.mpp !== sig[2] || cam.w !== sig[3] || cam.h !== sig[4]) {
    sig = [cam.cx, cam.cy, cam.mpp, cam.w, cam.h];
    dirty = true;
    cache?.clearPending(); // the draw below re-requests what is visible now
  }
  if (dirty) {
    dirty = false;
    draw();
    if (cache && !drawnOnce) { drawnOnce = true; window.__cityReady = true; }
  }
  if (cache && cache.renderPending(6) > 0) dirty = true;
  else if (cache?.hasPending()) dirty = true;
}
requestAnimationFrame(frame);

// ---- input ----
const pointers = new Map<number, { x: number; y: number }>();
let pinch = 0;
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  canvas.classList.add('drag');
  if (pointers.size === 2) { const [p, q] = [...pointers.values()]; pinch = Math.hypot(p.x - q.x, p.y - q.y); }
});
canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const nx = e.clientX, ny = e.clientY;
  if (pointers.size === 1) {
    cam.panBy(nx - p.x, ny - p.y);
  } else if (pointers.size === 2) {
    const before = [...pointers.values()];
    const cx0 = (before[0].x + before[1].x) / 2, cy0 = (before[0].y + before[1].y) / 2;
    p.x = nx; p.y = ny;
    const [u, v] = [...pointers.values()];
    const d = Math.hypot(u.x - v.x, u.y - v.y);
    const cx1 = (u.x + v.x) / 2, cy1 = (u.y + v.y) / 2;
    if (pinch > 0 && d > 0) cam.zoomAt(d / pinch, cx1, cy1);
    cam.panBy(cx1 - cx0, cy1 - cy0);
    pinch = d;
    dirty = true;
    return;
  }
  p.x = nx; p.y = ny;
  dirty = true;
});
const endPointer = (e: PointerEvent) => {
  pointers.delete(e.pointerId);
  pinch = 0;
  if (pointers.size === 0) canvas.classList.remove('drag');
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  cam.zoomAt(Math.exp(-dy * 0.0015), e.clientX, e.clientY);
  dirty = true;
}, { passive: false });

// ---- generation ----
const client = new CityClient(() => new Worker(new URL('./worker/genWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike);
client.generate(seed, size, (stage, frac) => {
  stageEl.textContent = `Generating city: ${stage}`;
  fillEl.style.width = `${Math.round(frac * 100)}%`;
}).then((city) => {
  progressEl.style.display = 'none';
  window.__city = city;
  cache = new TileCache(city);
  window.__tiles = cache;
  if (!fitted) { fitted = true; cam.fit(); }
  dirty = true;
}, (err) => {
  if (err instanceof Error && err.message === 'superseded') return;
  stageEl.textContent = `Generation failed: ${err?.message ?? err}`;
});
