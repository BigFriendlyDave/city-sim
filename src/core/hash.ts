import type { City } from '../model/types';
// Stable, engine-independent hashing (integer maths only).

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** 32-bit FNV-1a over UTF-16 code units. `h` chains a previous hash. */
export function fnv1a32(s: string, h: number = FNV_OFFSET): number {
  let x = h >>> 0;
  for (let i = 0; i < s.length; i++) {
    x ^= s.charCodeAt(i);
    x = Math.imul(x, FNV_PRIME) >>> 0;
  }
  return x >>> 0;
}

function mixWord(h: number, w: number): number {
  let x = h;
  for (let i = 0; i < 4; i++) {
    x ^= (w >>> (i * 8)) & 0xff;
    x = Math.imul(x, FNV_PRIME) >>> 0;
  }
  return x;
}

/** Hash numbers after quantising each to 1e-3, so float noise below that is ignored. */
export function hashNumbers(a: ArrayLike<number>, h: number = FNV_OFFSET): number {
  let x = h >>> 0;
  for (let i = 0; i < a.length; i++) {
    const q = Math.round(a[i] * 1000);
    if (!Number.isFinite(q)) { x = mixWord(x, 0x7fc00000); continue; }
    x = mixWord(x, q | 0);
    x = mixWord(x, Math.floor(q / 4294967296) | 0);
  }
  return x >>> 0;
}

/**
 * Canonical digest of a city: its name and universities, roads, rail, water bodies (id, kind, name, centreline, width),
 * water graph, districts, streets, plots (id, footprint, type, address, units, campus, station entrance), open spaces, shopping, transfers, businesses, transit (when built), in id
 * order. stats.genMs is excluded. Coordinates are quantised to 1e-3 by hashNumbers.
 */
export function hashCity(c: City): number {
  let h = FNV_OFFSET;
  const str = (s: string | undefined): void => { h = fnv1a32(s === undefined ? '\u0000' : `${s}\u0001`, h); };
  const nums = (a: number[]): void => { h = hashNumbers(a, h); };
  nums([c.version, c.seed, c.size, c.centre.x, c.centre.y]);
  str(c.name);
  nums([c.universities.length]);
  for (const u of c.universities) {
    str(u.id); str(u.name); str(u.kind); nums([u.cores.length]);
    for (const k of u.cores) { str(k.name); nums([k.at.x, k.at.y, k.node]); }
  }
  nums([c.roads.nodes.length]);
  for (const n of c.roads.nodes) nums([n.id, n.x, n.y]);
  nums([c.roads.edges.length]);
  for (const e of c.roads.edges) {
    nums([e.id, e.a, e.b, e.width, e.bridge ? 1 : 0, e.pts.length]);
    str(e.cls); str(e.streetId);
    for (const p of e.pts) nums([p.x, p.y]);
  }
  nums([c.rail.nodes.length]);
  for (const n of c.rail.nodes) {
    nums([n.id, n.x, n.y]); str(n.station?.name);
    nums([n.station ? (n.station.terminus ? 2 : 1) : 0, n.station?.underground ? 1 : 0, n.junction ? 1 : 0, n.portal ? 1 : 0]);
  }
  for (const e of c.rail.edges) {
    nums([e.id, e.a, e.b, e.bridge ? 1 : 0, e.tunnel ? 1 : 0, e.pts.length]); for (const p of e.pts) nums([p.x, p.y]);
    for (const id of e.lineIds) str(id);
  }
  nums([c.rail.lines.length]);
  for (const l of c.rail.lines) { str(l.id); str(l.kind); nums([l.nodeIds.length]); nums(l.nodeIds); }
  nums([c.water.length]);
  for (const b of c.water) {
    str(b.id); str(b.kind); str(b.name);
    nums([b.centreline.length]); for (const p of b.centreline) nums([p.x, p.y]);
    nums([b.width.length]); nums(b.width);
    nums([b.level ? b.level.length : -1]); if (b.level) nums(b.level);
  }
  for (const n of c.waterGraph.nodes) { nums([n.id, n.x, n.y]); str(n.kind); }
  for (const e of c.waterGraph.edges) { nums([e.id, e.a, e.b]); str(e.kind); for (const p of e.pts) nums([p.x, p.y]); }
  for (const d of c.districts) {
    nums([d.id, d.area, d.polygon.length]); str(d.name); str(d.type); str(d.lean);
    for (const p of d.polygon) nums([p.x, p.y]);
  }
  for (const s of c.streets) {
    nums([s.length, s.districtId, s.scale, s.skip13 ? 1 : 0, s.edgeIds.length, ...s.edgeIds]);
    str(s.id); str(s.name); str(s.word); str(s.cls);
  }
  nums([c.plots.length]);
  // Plots in id order (ids are unique), so the digest does not depend on array order.
  const plots = c.plots.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const p of plots) {
    str(p.id); str(p.streetId); str(p.type);
    nums([p.side, p.s0, p.s1, p.districtId, p.dwellings, p.businessUnits, p.seed, p.footprint.length]);
    for (const f of p.footprint) nums([f.x, f.y]);
    const a = p.address;
    str(a.street); str(a.name);
    nums([a.number ?? -1, a.numberTo ?? -1]);
    nums([a.subUnits ? a.subUnits.length : -1]);
    if (a.subUnits) for (const u of a.subUnits) str(u);
    const cp = p.campus;
    str(cp?.universityId);
    if (cp) { str(cp.use); nums([cp.beds, cp.departments.length]); for (const d of cp.departments) str(d); }
    const en = p.entrance;
    if (en) { str(en.stop); str(en.line); nums([en.door.x, en.door.y]); }
  }
  for (const o of c.openSpaces) { str(o.id); str(o.kind); str(o.name); for (const p of o.polygon) nums([p.x, p.y]); }
  for (const s of c.shopping) { str(s.id); str(s.kind); str(s.name); nums([s.districtId]); for (const id of s.streetIds) str(id); }
  for (const t of c.transfers) { str(t.id); str(t.kind); nums([t.roadNode, t.railNode ?? -1, t.waterNode ?? -1]); }
  nums([c.businesses.length]);
  for (const b of c.businesses) { str(b.id); str(b.name); str(b.trade); str(b.kind); nums([b.unit, b.size]); }
  if (c.transit) {
    const t = c.transit;
    nums([t.routes.length]);
    for (const r of t.routes) {
      str(r.id); str(r.mode); str(r.name); str(r.colour);
      nums([r.loop ? 1 : 0, r.headway, r.stopIds.length]); for (const id of r.stopIds) str(id);
      nums([r.track.length]); for (const p of r.track) nums([p.x, p.y]);
      nums(r.minutes);
    }
    nums([t.stops.length]);
    for (const s of t.stops) {
      str(s.id); str(s.name); nums([s.at.x, s.at.y, s.entrance, s.railNode ?? -1, s.routeIds.length]);
      for (const id of s.routeIds) str(id);
    }
    nums([t.interchanges.length]);
    for (const i of t.interchanges) { str(i.a); str(i.b); nums([i.metres, i.minutes]); }
  }
  nums([c.stats.dwellings, c.stats.residents, c.stats.businessUnits, c.stats.plots]);
  return h >>> 0;
}
