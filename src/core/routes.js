// Route comparison: which way of driving a regular trip costs the least fuel.
// Drives are grouped by where they start and end (same trip), then by the path taken (route variant).
// Pure functions: input is one summary per drive (see driveRoute), output is the grouped comparison.

const R = 6371000, rad = Math.PI / 180;
export function distM(a, b) {
  const x = (b[1] - a[1]) * rad * Math.cos((a[0] + b[0]) / 2 * rad), y = (b[0] - a[0]) * rad;
  return Math.hypot(x, y) * R;
}
const CELL = 75;                                   // metres: a path is the set of 75 m grid cells it crosses

const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
export function startFromName(name) {
  const m = /(\d{4})-([A-Z][a-z]{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})/.exec(name || '');
  return m && MON[m[2]] != null ? new Date(+m[1], MON[m[2]], +m[3], +m[4], +m[5], +m[6]).getTime() : null;
}

// One drive → { name, start, a, b, cells, km, L, min, idleMin, stops, pts } (null without enough GPS)
export function driveRoute({ name, start, lat, lon, t, speed, L, km, idleT }) {
  const pts = [];
  for (let i = 0; i < lat.length; i++) if (isFinite(lat[i]) && isFinite(lon[i]) && Math.abs(lat[i]) > 0.01) pts.push([lat[i], lon[i], t[i], speed?.[i]]);
  if (pts.length < 20) return null;
  const a = pts[0], b = pts[pts.length - 1], lat0 = a[0] * rad;
  const key = p => Math.floor(p[1] * rad * Math.cos(lat0) * R / CELL) + ':' + Math.floor(p[0] * rad * R / CELL);
  const cells = new Set();
  for (let i = 0; i < pts.length; i++) {
    cells.add(key(pts[i]));
    if (i) { const d = distM(pts[i - 1], pts[i]), n = Math.min(40, Math.floor(d / (CELL / 2))); for (let k = 1; k < n; k++) { const f = k / n; cells.add(key([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f])); } }
  }
  let stops = 0, moving = false;
  for (const p of pts) { const v = p[3]; if (!isFinite(v)) continue; if (v > 8) moving = true; else if (v < 1 && moving) { stops++; moving = false; } }
  const dur = (pts[pts.length - 1][2] - pts[0][2]) / 60;
  const step = Math.max(1, Math.floor(pts.length / 300));
  return { name, start, a: [a[0], a[1]], b: [b[0], b[1]], cells: [...cells], km, L, min: dur, idleMin: (idleT || 0) / 60, stops, pts: pts.filter((_, i) => i % step === 0).map(p => [p[0], p[1]]) };
}

// share of A's cells that B also crosses (allowing one cell of GPS wobble)
function cover(A, Bset) {
  let hit = 0;
  for (const c of A) { if (Bset.has(c)) { hit++; continue; } const [x, y] = c.split(':').map(Number); let near = false; for (let dx = -1; dx <= 1 && !near; dx++) for (let dy = -1; dy <= 1 && !near; dy++) if (Bset.has((x + dx) + ':' + (y + dy))) near = true; if (near) hit++; }
  return A.length ? hit / A.length : 0;
}
export const samePath = (A, B) => Math.min(cover(A.cells, new Set(B.cells)), cover(B.cells, new Set(A.cells))) >= 0.75;

const med = a => { const s = a.filter(isFinite).sort((x, y) => x - y); if (!s.length) return NaN; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// drives → trips (same start and end, within ~400 m) → variants (same path)
export function compareRoutes(drives, { price = 0, endpointM = 400, now = Date.now() } = {}) {
  const D = drives.filter(d => d && isFinite(d.L) && d.L > 0 && d.km > 0.3);
  const trips = [];
  for (const d of D) {
    let T = trips.find(t => distM(t.a, d.a) < endpointM && distM(t.b, d.b) < endpointM);
    if (!T) trips.push(T = { a: d.a, b: d.b, drives: [] });
    T.drives.push(d);
  }
  for (const T of trips) {
    T.loop = distM(T.a, T.b) < endpointM;
    const V = [];
    for (const d of T.drives.sort((x, y) => (x.start || 0) - (y.start || 0))) {
      let v = V.find(v => samePath(v.drives[0], d));
      if (!v) V.push(v = { drives: [] });
      v.drives.push(d);
    }
    for (const v of V) {
      const ds = v.drives;
      Object.assign(v, { n: ds.length, km: med(ds.map(d => d.km)), L: med(ds.map(d => d.L)), min: med(ds.map(d => d.min)), stops: med(ds.map(d => d.stops)), idleMin: med(ds.map(d => d.idleMin)) });
      v.kml = v.km / v.L; v.cost = price ? v.L * price : NaN;
      // the drive closest to the median fuel draws the line on the map
      v.pts = ds.slice().sort((x, y) => Math.abs(x.L - v.L) - Math.abs(y.L - v.L))[0].pts;
      // same route, different departure time: rush hour vs not
      const byHour = {};
      for (const d of ds) if (d.start) { const h = new Date(d.start).getHours(); (byHour[h] ||= []).push(d.L); }
      v.hours = Object.entries(byHour).map(([h, L]) => ({ h: +h, n: L.length, L: med(L) })).sort((x, y) => x.h - y.h);
    }
    V.sort((x, y) => x.L - y.L);
    T.variants = V;
    T.n = T.drives.length;
    T.recent = T.drives.filter(d => d.start && now - d.start < 30 * 864e5).length;
    if (V.length > 1) {
      const best = V[0], fastest = V.slice().sort((x, y) => x.min - y.min)[0], usual = V.slice().sort((x, y) => y.n - x.n)[0];
      T.best = best; T.fastest = fastest; T.usual = usual;
      T.savePerTrip = usual.L - best.L;                       // litres saved per trip by switching from your usual way
      T.extraMin = best.min - usual.min;
      T.savePerMonth = T.savePerTrip * Math.max(1, T.recent);
    }
  }
  return trips.sort((x, y) => y.n - x.n);
}
