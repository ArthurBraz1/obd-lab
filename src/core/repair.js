// Repairs logs recorded by the app before a fix, so old drives read like new ones.
//  · manifold pressure logged in scaled units (ECUs that publish the scale in PID 4F): rescaled from a warm idle
//  · Gear column empty because the car wasn't identified: filled from the car's gearing
//  · barometric pressure of 0 (not really supported): blanked
// Returns { text, changed, fixes } — text is unchanged when nothing needed fixing (safe to run repeatedly).
import { bestGearFit } from './store.js';

export const IDLE_MAP_KPA = 28;   // typical warm-idle manifold pressure of a small petrol engine

const cols = text => { const lines = text.split(/\r?\n/), H = (lines[0] || '').split(','); return { lines, H, col: re => H.findIndex(h => re.test(h)) }; };
// median manifold pressure at a warm idle (null if the log has too little idle)
export function idleMap(text) {
  const { lines, col } = cols(text), iMap = col(/^Intake Manifold Pressure/), iRpm = col(/^Engine RPM/), iSpd = col(/^Speed \(OBD\)/), iEct = col(/^Engine Coolant Temperature/);
  if (iMap < 0 || iRpm < 0 || iSpd < 0) return null;
  const v = [];
  for (const l of lines.slice(1)) { const r = l.split(','), m = parseFloat(r[iMap]), n = parseFloat(r[iRpm]), s = parseFloat(r[iSpd]), e = parseFloat(r[iEct]); if (s === 0 && n > 500 && n < 1100 && !(e <= 60) && isFinite(m)) v.push(m); }
  if (v.length < 10) return null; v.sort((a, b) => a - b); return v[v.length >> 1];
}
// multiply the MAP column (used to undo an earlier correction)
export function scaleMapColumn(text, f) {
  const { lines, col } = cols(text), i = col(/^Intake Manifold Pressure/); if (i < 0) return text;
  return lines.map((l, k) => { if (!k || !l) return l; const r = l.split(','), v = parseFloat(r[i]); if (isFinite(v)) r[i] = String(+(v * f).toFixed(3)); return r.join(','); }).join('\n');
}

// mapScale: the ECU's own factor (PID 4F), when known · idleRef: this car's warm-idle MAP from logs that were right
export function repairCsv(text, { kmh1000 = [], mapScale = 0, idleRef = 0 } = {}) {
  const lines = text.split(/\r?\n/); const head = lines[0] || '';
  if (!/Coach prompt/.test(head)) return { text, changed: false, fixes: [] };   // only the app's own logs
  const H = head.split(','), col = re => H.findIndex(h => re.test(h));
  const iMap = col(/^Intake Manifold Pressure/), iRpm = col(/^Engine RPM/), iSpd = col(/^Speed \(OBD\)/), iEct = col(/^Engine Coolant Temperature/), iBaro = col(/^Barometric pressure/), iGear = col(/^Gear$/);
  const rows = lines.slice(1).map(l => l.split(',')); const num = (r, i) => { const v = i >= 0 ? parseFloat(r[i]) : NaN; return isFinite(v) ? v : NaN; };
  const fixes = [];
  // manifold pressure
  let k = 1;
  if (iMap >= 0 && iRpm >= 0 && iSpd >= 0) {
    const idle = rows.filter(r => num(r, iSpd) === 0 && num(r, iRpm) > 500 && num(r, iRpm) < 1100 && !(num(r, iEct) <= 60)).map(r => num(r, iMap)).filter(isFinite).sort((a, b) => a - b);
    const m = idle[idle.length >> 1];
    if (idle.length >= 10 && m > 0 && m < 15) { k = mapScale > 1 ? mapScale : (idleRef >= 15 ? idleRef : IDLE_MAP_KPA) / m; fixes.push(`manifold pressure ×${k.toFixed(2)}`); }
  }
  // gears: only when the whole column is empty (the car wasn't known), and the gearing is
  let K = null;
  if (iGear >= 0 && kmh1000.length >= 3 && rows.every(r => !r[iGear] || r[iGear] === '-')) {
    const ratios = rows.filter(r => num(r, iSpd) > 15 && num(r, iRpm) > 1100).map(r => num(r, iSpd) / num(r, iRpm) * 1000);
    const fit = bestGearFit(ratios, kmh1000);
    if (fit.score > 0.3) { K = kmh1000.map(x => x * fit.scale); fixes.push('gears'); }
  }
  const baroDead = iBaro >= 0 && rows.some(r => r[iBaro] !== undefined && parseFloat(r[iBaro]) === 0);
  if (baroDead) fixes.push('barometric 0 removed');
  if (!fixes.length) return { text, changed: false, fixes };
  for (const r of rows) {
    if (r.length < 2) continue;
    if (k !== 1 && isFinite(num(r, iMap))) r[iMap] = (num(r, iMap) * k).toFixed(1);
    if (baroDead && parseFloat(r[iBaro]) === 0) r[iBaro] = '-';
    if (K) {
      const s = num(r, iSpd), n = num(r, iRpm); let g = '-';
      if (s > 3 && n > 700) { const x = s / n * 1000; let best = -1, e = 1; K.forEach((y, j) => { const d = Math.abs(x - y) / y; if (d < e) { e = d; best = j; } }); if (e < 0.07) g = String(best + 1); }
      r[iGear] = g;
    }
  }
  return { text: [head, ...rows.map(r => r.join(','))].join('\n'), changed: true, fixes, mapScale: k };
}
