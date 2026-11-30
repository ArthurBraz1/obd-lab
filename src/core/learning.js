// Long-term learning, always per vehicle (callers pass only that vehicle's sessions/items).
// Sessions are the objects produced by analysis.makeSession (grid, masks, fuel, profile, dt).
import { fuelArr, shiftSheet, gearEconomy, hillParams, detectShifts, habits, pctl, clamp, crossings } from './analysis.js';

const sum = a => a.reduce((x, y) => x + y, 0);
const median = a => { const b = a.filter(isFinite).sort((x, y) => x - y); return b.length ? b[b.length >> 1] : NaN; };
const startOf = S => S.start || S.created || 0;
// usable data for learning: engine running and at least 60 °C (many engines here never reach 'warm')
export const usable = (G, M, i) => M.running[i] && !M.decel[i] && (!G.ect || G.ect[i] >= 60);

// ---------- (10) self-tuning coach ----------
// Looks at every steady stretch in gear: fuel per km for each (load band × rpm band), finds the rpm band
// with the lowest consumption per load band, and proposes the upshift floors from it.
// Guard-rails: needs ≥ 3 min of data in at least two rpm bands of a load band, moves ≤ 150 rpm per update,
// keeps floors ordered light < med < heavy and inside 1200–3200 rpm. Every change is written to a changelog.
const RPM_BANDS = [[1000, 1500], [1500, 1800], [1800, 2100], [2100, 2400], [2400, 2800], [2800, 3400]];
const LOAD_BANDS = { light: [0, 40], med: [40, 70], heavy: [70, 101] };
export function rpmLoadTable(sessions) {
  const T = {};
  for (const S of sessions) {
    const G = S.grid, M = S.masks, FR = fuelArr(S), ld = G.load;
    if (!G.rpm || !G.speed || !FR || !ld || !G.gear) continue;
    for (let i = 0; i < G.t.length; i++) {
      if (!usable(G, M, i) || !(G.speed[i] > 15) || !isFinite(G.gear[i])) continue;
      if (G.grade && Math.abs(G.grade[i]) > 2) continue;
      const lb = Object.entries(LOAD_BANDS).find(([, [a, b]]) => ld[i] >= a && ld[i] < b)?.[0];
      const rb = RPM_BANDS.findIndex(([a, b]) => G.rpm[i] >= a && G.rpm[i] < b);
      if (!lb || rb < 0) continue;
      const o = (T[lb] = T[lb] || {})[rb] = T[lb][rb] || { t: 0, km: 0, L: 0 };
      o.t += S.dt; o.km += G.speed[i] * S.dt / 3600; o.L += (FR[i] || 0) * S.dt / 3600;
    }
  }
  return T;
}
export function selfTune(sessions, current, { minMinutes = 3, maxStep = 150 } = {}) {
  const T = rpmLoadTable(sessions), next = { ...current, floor: { ...current.floor } }, log = [];
  for (const band of ['light', 'med', 'heavy']) {
    const rows = Object.entries(T[band] || {}).filter(([, o]) => o.t >= minMinutes * 60 && o.km > 0.3).map(([k, o]) => ({ k: +k, l100: o.L / o.km * 100, min: o.t / 60 }));
    if (rows.length < 2) continue;
    rows.sort((a, b) => a.l100 - b.l100);
    const best = rows[0], target = RPM_BANDS[best.k][0];
    const cur = current.floor[band];
    const step = clamp(target - cur, -maxStep, maxStep);
    if (Math.abs(step) < 50) continue;
    const val = Math.round(clamp(cur + step, 1200, 3200) / 50) * 50;
    next.floor[band] = val;
    const worst = rows[rows.length - 1];
    log.push({ at: Date.now(), band, from: cur, to: val, reason: `${band} throttle: ${RPM_BANDS[best.k][0]}–${RPM_BANDS[best.k][1]} rpm used ${best.l100.toFixed(1)} L/100 km vs ${worst.l100.toFixed(1)} at ${RPM_BANDS[worst.k][0]}–${RPM_BANDS[worst.k][1]} rpm`, data: `${rows.reduce((a, r) => a + r.min, 0).toFixed(0)} min in ${sessions.length} drive${sessions.length > 1 ? 's' : ''}` });
  }
  // keep the order light ≤ med ≤ heavy with a 150 rpm gap
  if (next.floor.med < next.floor.light + 150) next.floor.med = next.floor.light + 150;
  if (next.floor.heavy < next.floor.med + 200) next.floor.heavy = next.floor.med + 200;
  return { profile: next, changes: log, table: T };
}

// ---------- (11) engine efficiency map ----------
// Fuel per unit of engine work, relative: rate / (rpm × load). 1.00 = the best cell seen; higher = less efficient.
export function efficiencyMap(sessions, { rpmStep = 500, loadStep = 10, minSeconds = 20 } = {}) {
  const cells = {};
  for (const S of sessions) {
    const G = S.grid, M = S.masks, FR = fuelArr(S);
    if (!G.rpm || !G.load || !FR) continue;
    for (let i = 0; i < G.t.length; i++) {
      if (!usable(G, M, i) || !(G.rpm[i] > 900) || !(G.load[i] > 5) || !isFinite(FR[i])) continue;
      const r = Math.floor(G.rpm[i] / rpmStep) * rpmStep, l = Math.floor(G.load[i] / loadStep) * loadStep;
      const k = r + '|' + l, o = cells[k] || (cells[k] = { rpm: r, load: l, t: 0, fuel: 0, work: 0 });
      o.t += S.dt; o.fuel += FR[i] * S.dt; o.work += G.rpm[i] * G.load[i] * S.dt;
    }
  }
  const list = Object.values(cells).filter(c => c.t >= minSeconds).map(c => ({ ...c, spec: c.fuel / c.work }));
  const best = Math.min(...list.map(c => c.spec));
  list.forEach(c => { c.rel = c.spec / best; });
  const sweet = list.slice().sort((a, b) => a.rel - b.rel)[0] || null;
  return { cells: list, sweet, rpmStep, loadStep };
}

// ---------- (13) health trends ----------
// One row of metrics per drive; drift = latest compared with the median of the previous ones.
export function healthMetrics(S) {
  const G = S.grid, M = S.masks, dt = S.dt, n = G.t.length;
  const sel = (arr, mask) => { const o = []; if (arr) for (let i = 0; i < n; i++) if (mask[i] && isFinite(arr[i])) o.push(arr[i]); return o; };
  const m = { at: startOf(S), name: S.name };
  m.ltft = median(sel(G.ltft1, M.warm)); m.stft = median(sel(G.stft1, M.closed));
  m.idleTrim = median(sel(G.trim_total, M.warmidle));
  if (G.ect) {
    let t80 = NaN; for (let i = 0; i < n; i++) if (G.ect[i] >= 80) { t80 = G.t[i]; break; }
    m.warmupMin = isFinite(t80) ? t80 / 60 : NaN;
    m.maxEct = Math.max(...Array.from(G.ect).filter(isFinite));
    const half = Array.from(G.ect).slice(n >> 1).filter(isFinite); m.ectSecondHalf = median(half);
  }
  if (G.o2s1) {
    const v = sel(G.o2s1, M.closed), mins = v.length * dt / 60;
    let cr = 0; for (let i = 1; i < v.length; i++) if ((v[i - 1] - 0.45) * (v[i] - 0.45) < 0) cr++;
    m.o2SwitchPerMin = mins > 1 ? cr / mins : NaN;
  }
  if (G.vbat) { const run = sel(G.vbat, M.running); m.vbatRun = median(run); m.vbatStart = run.length ? Math.min(...run.slice(0, Math.max(1, Math.round(5 / dt)))) : NaN; }
  if (G.rpm) { const id = sel(G.rpm, M.warmidle); m.idleRpm = median(id); if (id.length > 10) { const mu = sum(id) / id.length; m.idleRpmSd = Math.sqrt(sum(id.map(x => (x - mu) ** 2)) / id.length); } }
  m.kml = S.fuel?.kml; m.km = S.fuel?.km;
  return m;
}
const DRIFT = { // metric: [absolute change that matters, direction note]
  ltft: [5, 'Long-term fuel trim moved: possible vacuum leak, air or fuel delivery change'],
  idleTrim: [6, 'Idle fuel trim moved: check for vacuum leaks'],
  warmupMin: [3, 'Engine takes longer to warm up: thermostat / coolant sensor'],
  maxEct: [-6, 'Engine running colder than before: thermostat'],
  o2SwitchPerMin: [-8, 'Upstream O2 sensor switching slower: sensor ageing'],
  vbatStart: [-0.4, 'Battery voltage at start dropped: battery or charging'],
  idleRpmSd: [25, 'Idle less stable than before'],
  kml: [-1.2, 'Fuel economy dropped'],
};
export function healthTrends(sessions, { previous = 5 } = {}) {
  const rows = sessions.slice().sort((a, b) => startOf(a) - startOf(b)).map(healthMetrics);
  const alerts = [];
  if (rows.length >= 3) {
    const last = rows[rows.length - 1], prev = rows.slice(-1 - previous, -1);
    for (const [k, [thr, msg]] of Object.entries(DRIFT)) {
      const base = median(prev.map(r => r[k])), d = last[k] - base;
      if (!isFinite(d)) continue;
      if ((thr > 0 && d >= thr) || (thr < 0 && d <= thr)) alerts.push({ metric: k, base, now: last[k], delta: d, msg });
    }
  }
  return { rows, alerts };
}

// ---------- maintenance events: before/after ----------
export function beforeAfter(sessions, event, { days = 30 } = {}) {
  const t = event.at, w = days * 864e5;
  const pick = (a, b) => sessions.filter(S => startOf(S) >= a && startOf(S) < b);
  const agg = list => { const rows = list.map(healthMetrics); const km = sum(rows.map(r => r.km || 0)), L = sum(list.map(S => S.fuel?.L || 0)); return { drives: list.length, km, kml: L > 0 ? km / L : NaN, warmupMin: median(rows.map(r => r.warmupMin)), maxEct: median(rows.map(r => r.maxEct)), ltft: median(rows.map(r => r.ltft)) }; };
  return { before: agg(pick(t - w, t)), after: agg(pick(t, t + w)) };
}

// ---------- (14) fill-ups ----------
// items: {at, odometer, litres, price (R$/L), fuel:'gasolina'|'etanol', full:true}
// Between two full tanks: real km/L. Compared with what the logs estimated over the same distance → calibration.
export function fillupStats(fillups, sessions = []) {
  const f = fillups.filter(x => !x.deleted).slice().sort((a, b) => a.at - b.at);
  const legs = [];
  for (let i = 1; i < f.length; i++) {
    if (!f[i].full || !f[i - 1].full || !(f[i].odometer > f[i - 1].odometer)) continue;
    const km = f[i].odometer - f[i - 1].odometer, L = f[i].litres;
    const logs = sessions.filter(S => startOf(S) >= f[i - 1].at && startOf(S) < f[i].at && S.fuel?.ok);
    // uncalibrated litres: the factor is always relative to the raw estimate, so applying it again never compounds
    const logKm = sum(logs.map(S => S.fuel.km)), logL = sum(logs.map(S => S.fuel.Lraw ?? S.fuel.L / (S.fuel.cal || 1)));
    legs.push({ from: f[i - 1].at, to: f[i].at, km, L, kml: km / L, fuel: f[i].fuel, cost: L * (f[i].price || 0), rsPerKm: (f[i].price || 0) * L / km,
      logKml: logL > 0 ? logKm / logL : NaN, coverage: km > 0 ? logKm / km : 0 });
  }
  // calibration factor for the fuel estimate: real litres / raw estimated litres, only where logs cover ≥ 60 % of the distance
  const good = legs.filter(l => l.coverage >= 0.6 && isFinite(l.logKml));
  const cal = good.length ? median(good.map(l => l.logKml / l.kml)) : null;
  const byFuel = k => { const L = legs.filter(l => l.fuel === k); return L.length ? sum(L.map(l => l.km)) / sum(L.map(l => l.L)) : NaN; };
  const kmlG = byFuel('gasolina'), kmlE = byFuel('etanol');
  const ratio = isFinite(kmlG) && isFinite(kmlE) ? kmlE / kmlG : NaN;     // ethanol worth it if price_E / price_G < ratio
  const totL = sum(legs.map(l => l.L)), totKm = sum(legs.map(l => l.km)), totCost = sum(legs.map(l => l.cost));
  return { legs, cal, kmlG, kmlE, breakEven: ratio, kml: totL ? totKm / totL : NaN, rsPerKm: totKm ? totCost / totKm : NaN };
}

// ---------- (15) goals and weekly report ----------
export const GOAL_METRICS = {
  kml: { label: 'km/L', better: 'higher' }, idlePct: { label: 'idle share %', better: 'lower' },
  greenPct: { label: 'time in the green band %', better: 'higher' }, score: { label: 'eco score', better: 'higher' },
};
const weekKey = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
export function weekly(sessions) {
  const W = {};
  for (const S of sessions) {
    const k = weekKey(startOf(S)), w = W[k] || (W[k] = { week: k, drives: 0, km: 0, L: 0, idleT: 0, runT: 0, scores: [] });
    w.drives++; if (S.fuel?.ok) { w.km += S.fuel.km; w.L += S.fuel.L; w.idleT += S.fuel.idleT; w.runT += S.fuel.runT; }
    const h = habits(S); if (isFinite(h.score)) w.scores.push(h.score);
  }
  return Object.values(W).sort((a, b) => a.week - b.week).map(w => ({ ...w, kml: w.L ? w.km / w.L : NaN, idlePct: w.runT ? w.idleT / w.runT * 100 : NaN, score: median(w.scores) }));
}
export function goalProgress(goals, weeks) {
  const last = weeks[weeks.length - 1];
  return goals.filter(g => !g.deleted).map(g => {
    const v = last?.[g.metric], ok = GOAL_METRICS[g.metric]?.better === 'lower' ? v <= g.target : v >= g.target;
    return { ...g, value: v, met: isFinite(v) ? ok : null };
  });
}

// ---------- (18) car vs car ----------
export function vehicleSummary(sessions) {
  const km = sum(sessions.map(S => S.fuel?.ok ? S.fuel.km : 0)), L = sum(sessions.map(S => S.fuel?.ok ? S.fuel.L : 0));
  const idle = sum(sessions.map(S => S.fuel?.idleT || 0)), run = sum(sessions.map(S => S.fuel?.runT || 0));
  const scores = sessions.map(S => habits(S).score).filter(isFinite);
  const ups = sessions.flatMap(S => detectShifts(S).map(u => u.rpm));
  return { drives: sessions.length, km, kml: L ? km / L : NaN, idlePct: run ? idle / run * 100 : NaN, score: median(scores), medianUpshift: median(ups) };
}

// ---------- (12) A/B experiments ----------
// experiment: {id, route (route id), variants:[{name, floor:{light,med,heavy}}], start, minRuns}
// Variant for a run is chosen by alternation; results compare km/L of runs on that route.
export function variantFor(experiment, runIndex) { return experiment.variants[runIndex % experiment.variants.length]; }
export function experimentResult(experiment, runs) {     // runs: [{variant, kml, km}]
  const by = {};
  for (const r of runs) { const o = by[r.variant] || (by[r.variant] = { n: 0, km: 0, L: 0, kmls: [] }); o.n++; o.km += r.km; o.L += r.km / r.kml; o.kmls.push(r.kml); }
  const rows = Object.entries(by).map(([v, o]) => {
    const mu = o.km / o.L, sd = o.kmls.length > 1 ? Math.sqrt(sum(o.kmls.map(x => (x - median(o.kmls)) ** 2)) / (o.kmls.length - 1)) : NaN;
    return { variant: v, runs: o.n, kml: mu, sd };
  }).sort((a, b) => b.kml - a.kml);
  const enough = rows.length >= 2 && rows.every(r => r.runs >= (experiment.minRuns || 4));
  const diff = rows.length >= 2 ? (rows[0].kml - rows[1].kml) / rows[1].kml * 100 : NaN;
  // simple significance: difference larger than the combined run-to-run spread
  const noise = rows.length >= 2 ? Math.hypot((rows[0].sd || 0) / Math.sqrt(rows[0].runs), (rows[1].sd || 0) / Math.sqrt(rows[1].runs)) : NaN;
  return { rows, enough, winner: enough && rows[0].kml - rows[1].kml > noise ? rows[0].variant : null, diffPct: diff };
}

export { shiftSheet, gearEconomy, hillParams };
