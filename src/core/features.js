// New coaching features: stop ahead, idle timer, route ghost, eco cruising speed, warm-up guide,
// tyre check and A/C detection. Each has a learner (runs on past drives, per vehicle or shared road
// knowledge) and a live part (FeatureEngine.tick, called after each coach tick).
import { fuelArr, gearEconomy, geo } from './analysis.js';

const median = a => { const b = a.filter(isFinite).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
const pctl = (a, f) => { const b = a.filter(isFinite).sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(f * b.length))] : NaN; };
export const cellKey = (lat, lon, size = 25) => Math.round(lon * Math.cos(lat * Math.PI / 180) * 111320 / size) + ',' + Math.round(lat * 110540 / size);
const sector = h => (((Math.round(h / 45) % 8) + 8) % 8);
const dist = (a, b) => Math.hypot((a.lat - b.lat) * 110540, (a.lon - b.lon) * 111320 * Math.cos(a.lat * Math.PI / 180));
const bearing = (a, b) => (Math.atan2((b.lon - a.lon) * Math.cos(a.lat * Math.PI / 180), b.lat - a.lat) * 180 / Math.PI + 360) % 360;

// ---------- learners (run on analysed sessions) ----------
// Stop points (shared road knowledge): where the car came to a halt, keyed by cell + approach direction.
export function learnStops(sessions, cells = {}) {
  for (const S of sessions) {
    const G = S.grid; if (!G.lat || !G.lon || !G.speed) continue;
    let still = 0;
    for (let i = 5; i < G.t.length; i++) {
      if (G.speed[i] < 2) still += S.dt; else still = 0;
      if (Math.abs(still - 3) < S.dt / 2 && isFinite(G.lat[i])) {
        // approach direction from ~50 m before
        let j = i; while (j > 0 && dist({ lat: G.lat[j], lon: G.lon[j] }, { lat: G.lat[i], lon: G.lon[i] }) < 50) j--;
        if (!isFinite(G.lat[j]) || j === i) continue;
        const k = cellKey(G.lat[i], G.lon[i]) + ',' + sector(bearing({ lat: G.lat[j], lon: G.lon[j] }, { lat: G.lat[i], lon: G.lon[i] }));
        const o = cells[k] || [0, 0]; cells[k] = [o[0] + 1, Math.min(o[1] + 1, 40)];
      }
    }
  }
  return cells;
}
// How fast this car slows down when you lift off in gear (fuel cut, no brakes): gentle decelerations only.
export function learnCoastDecel(sessions) {
  const d = [];
  for (const S of sessions) { const G = S.grid, M = S.masks; if (!G.accel) continue; for (let i = 0; i < G.t.length; i++) if (M.decel[i] && G.accel[i] < -0.15 && G.accel[i] > -1.5 && G.speed[i] > 25) d.push(-G.accel[i]); }
  const a = pctl(d, 0.35);
  return isFinite(a) ? a : 0.55;      // m/s², typical small car in gear
}
// Eco cruising speed band from the best-gear-per-speed table (flat, steady driving).
export function learnEcoBand(vid) {
  const { B } = gearEconomy(vid), by = {};
  for (const o of Object.values(B)) { if (o.km < 0.3 || o.t < 20) continue; const v = o.L / o.km * 100; if (!(by[o.bin] < v)) by[o.bin] = v; }
  const bins = Object.entries(by).map(([b, v]) => [+b, v]).filter(([b]) => b >= 30);
  if (bins.length < 3) return null;
  const best = Math.min(...bins.map(x => x[1])), ok = bins.filter(([, v]) => v <= best * 1.06).map(([b]) => b);
  return { lo: Math.min(...ok), hi: Math.max(...ok) + 5, bestL100: best };
}
// Warm idle baseline (for A/C detection): load and rpm at warm idle in the quietest 30 % of samples.
export function learnIdleBaseline(sessions) {
  const ld = [], rpm = [];
  for (const S of sessions) { const G = S.grid, M = S.masks; for (let i = 0; i < G.t.length; i++) if (M.idle[i] && (!G.ect || G.ect[i] >= 60)) { if (G.load) ld.push(G.load[i]); if (G.rpm) rpm.push(G.rpm[i]); } }
  return { load: pctl(ld, 0.3), rpm: pctl(rpm, 0.3) };
}
// OBD speed / GPS speed on steady stretches. A rise means a smaller rolling radius (low tyres or worn tread).
export function tyreRatio(S) {
  const G = S.grid; if (!G.gps_speed || !G.speed) return NaN;
  const r = [];
  for (let i = 0; i < G.t.length; i++) if (G.speed[i] > 35 && G.gps_speed[i] > 35 && (!G.accel || Math.abs(G.accel[i]) < 0.3) && (!G.hdop || G.hdop[i] < 3)) r.push(G.speed[i] / G.gps_speed[i]);
  return r.length > 60 ? median(r) : NaN;
}
export function tyreCheck(sessions, { baselineDrives = 5, threshold = 0.015 } = {}) {
  const rows = sessions.map(S => ({ at: S.start || S.created, ratio: tyreRatio(S) })).filter(r => isFinite(r.ratio)).sort((a, b) => a.at - b.at);
  if (rows.length < baselineDrives + 1) return { rows, baseline: NaN, alert: false };
  const baseline = median(rows.slice(0, baselineDrives).map(r => r.ratio)), last = rows[rows.length - 1].ratio;
  return { rows, baseline, last, change: last / baseline - 1, alert: last / baseline - 1 > threshold };
}
// Routes: a drive's path as a list of 100 m cells + cumulative fuel by distance (for the ghost).
export function routeTrace(S) {
  const g = geo(S); const G = S.grid, FR = fuelArr(S);
  if (!g || !G.speed || !FR) return null;
  const pts = []; let d = 0, L = 0, lastCell = null;
  for (let i = 0; i < G.t.length; i++) {
    d += (G.speed[i] || 0) / 3.6 * S.dt; L += (FR[i] || 0) * S.dt / 3600;
    const la = g.lat?.[i] ?? G.lat?.[i], lo = g.lon?.[i] ?? G.lon?.[i];
    if (!isFinite(la) || !isFinite(lo)) continue;
    const c = cellKey(la, lo, 100);
    if (c !== lastCell) { pts.push({ c, d: Math.round(d), L: +L.toFixed(4) }); lastCell = c; }
  }
  if (pts.length < 10 || d < 1500) return null;
  return { start: pts[0].c, end: pts[pts.length - 1].c, cells: pts, km: d / 1000, L, kml: L > 0 ? d / 1000 / L : NaN };
}
export const routeId = tr => tr.start + '>' + tr.end;
export function bestRuns(sessions) {             // per vehicle: route → best trace
  const best = {};
  for (const S of sessions) { const tr = routeTrace(S); if (!tr || !isFinite(tr.kml)) continue; const id = routeId(tr); if (!best[id] || tr.kml > best[id].kml) best[id] = { ...tr, name: S.name, at: S.start || S.created }; }
  return best;
}

// ---------- live ----------
export class FeatureEngine {
  constructor({ stops = {}, coastDecel = 0.55, ecoBand = null, idleBaseline = null, bestRuns = {}, warmupEct = 70 } = {}) {
    Object.assign(this, { stops, coastDecel, ecoBand, idleBaseline, bestRuns, warmupEct });
    this.idleSince = null; this.cruiseSince = null; this.ac = false; this.trace = []; this.lastCell = null; this.ghostCands = null; this.start = null;
  }
  // s = {now, V:{rpm,spd,load,ect}, p (pedal %), gear, dv (km/h/s), geo:{latitude,longitude,heading}, tripKm, tripL}
  tick(s) {
    const out = {}, V = s.V;
    if (this.start == null) this.start = s.now;
    // idle timer
    if (V.spd < 1 && V.rpm > 400) { if (this.idleSince == null) this.idleSince = s.now; out.idleSecs = (s.now - this.idleSince) / 1000; } else this.idleSince = null;
    // A/C (at warm idle only; the state is kept while moving)
    if (this.idleBaseline && V.spd < 1 && V.ect > 60 && isFinite(V.load) && isFinite(this.idleBaseline.load)) this.ac = V.load > this.idleBaseline.load + 8;
    out.ac = this.ac;
    // warm-up guide
    const mins = (s.now - this.start) / 60000;
    if (isFinite(V.ect) && V.ect < this.warmupEct && mins < 20) out.warmup = { rpmCap: 2500, over: V.rpm > 2500 };
    // eco cruising speed
    if (this.ecoBand && V.spd > 35 && Math.abs(s.dv) < 1) { if (this.cruiseSince == null) this.cruiseSince = s.now; } else this.cruiseSince = null;
    if (this.cruiseSince != null && s.now - this.cruiseSince > 10000 && (V.spd < this.ecoBand.lo - 3 || V.spd > this.ecoBand.hi + 3)) out.eco = { lo: this.ecoBand.lo, hi: this.ecoBand.hi };
    // stop ahead: known stop within the distance the car needs to coast down to ~15 km/h
    const g = s.geo;
    if (g && isFinite(g.heading) && V.spd > 25 && s.p > 5) {
      const v = V.spd / 3.6, v2 = 15 / 3.6, need = (v * v - v2 * v2) / (2 * this.coastDecel), r = g.heading * Math.PI / 180, sec = sector(g.heading);
      for (let d = 25; d <= Math.min(450, need + v * 2); d += 25) {
        const lat = g.latitude + d * Math.cos(r) / 110540, lon = g.longitude + d * Math.sin(r) / (111320 * Math.cos(g.latitude * Math.PI / 180));
        const o = this.stops[cellKey(lat, lon) + ',' + sec];
        if (o && o[0] >= 3) { if (d <= need + v * 1.5) out.stopAhead = { dist: d, need: Math.round(need) }; break; }
      }
    }
    // route ghost: compare fuel used so far with the best run that shares this path
    if (g) {
      const c = cellKey(g.latitude, g.longitude, 100);
      if (c !== this.lastCell) { this.trace.push(c); this.lastCell = c; }
      if (!this.ghostCands) this.ghostCands = Object.values(this.bestRuns).filter(b => b.start === this.trace[0]);
      if (this.ghostCands.length && this.trace.length > 5) {
        const seen = new Set(this.trace);
        const best = this.ghostCands.map(b => ({ b, ov: b.cells.filter(x => seen.has(x.c)).length / this.trace.length })).filter(x => x.ov > 0.75).sort((a, b) => b.ov - a.ov)[0];
        if (best) {
          const dm = s.tripKm * 1000, pt = best.b.cells.reduce((a, x) => Math.abs(x.d - dm) < Math.abs(a.d - dm) ? x : a, best.b.cells[0]);
          if (pt.L > 0.02 && s.tripL > 0.02) out.ghost = { pct: (s.tripL / pt.L - 1) * 100, bestKml: best.b.kml, name: best.b.name };
        }
      }
    }
    return out;
  }
}
