import type { BBox } from './geom';

/** Uniform-grid spatial index over [0,size]^2. Boxes outside are clamped to the edge cells. */
export class SpatialGrid<T> {
  private readonly n: number;
  private readonly inv: number;
  private readonly cells: number[][];
  private readonly items: T[] = [];
  private stamp: Int32Array = new Int32Array(1024);
  private epoch = 0;
  private hits: number[] = [];

  constructor(size: number, cell: number) {
    this.n = Math.max(1, Math.ceil(size / cell));
    this.inv = 1 / cell;
    this.cells = new Array(this.n * this.n);
  }

  private idx(v: number): number {
    const i = Math.floor(v * this.inv);
    return i < 0 ? 0 : i >= this.n ? this.n - 1 : i;
  }

  insert(item: T, box: BBox): void {
    const id = this.items.length;
    this.items.push(item);
    const x0 = this.idx(box.minX), x1 = this.idx(box.maxX);
    const y0 = this.idx(box.minY), y1 = this.idx(box.maxY);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const k = y * this.n + x;
        const c = this.cells[k];
        if (c) c.push(id); else this.cells[k] = [id];
      }
    }
  }

  /** Items whose cells overlap box (candidate set), each once, in insertion order. */
  query(box: BBox): T[] {
    if (this.stamp.length < this.items.length) {
      const s = new Int32Array(Math.max(this.items.length, this.stamp.length * 2));
      s.set(this.stamp);
      this.stamp = s;
    }
    this.epoch++;
    const hits = this.hits;
    hits.length = 0;
    const x0 = this.idx(box.minX), x1 = this.idx(box.maxX);
    const y0 = this.idx(box.minY), y1 = this.idx(box.maxY);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = this.cells[y * this.n + x];
        if (!c) continue;
        for (let i = 0; i < c.length; i++) {
          const id = c[i];
          if (this.stamp[id] !== this.epoch) {
            this.stamp[id] = this.epoch;
            hits.push(id);
          }
        }
      }
    }
    hits.sort((a, b) => a - b);
    const out = new Array<T>(hits.length);
    for (let i = 0; i < hits.length; i++) out[i] = this.items[hits[i]];
    return out;
  }
}
