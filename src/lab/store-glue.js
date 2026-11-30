// Connects the Lab UI to the per-car store and Google Drive sync.
import { Store, indexedDbLocal, guessVehicleFromRatios } from '../core/store.js';
import { driveRemote } from '../drive.js';
import { getToken } from '../auth.js';
import { gearSpeeds, GENERIC, parseText, makeSession } from '../core/analysis.js';
import { repairCsv, idleMap, scaleMapColumn } from '../core/repair.js';
import { currentPrices } from '../core/fuelcalc.js';

export const store = new Store({ local: indexedDbLocal(), remote: driveRemote() });

// vehicle docs in the store <-> the Lab's garage objects (same fields as before, plus identity)
export async function loadGarage() {
  const vs = await store.vehicles();
  const G = {};
  for (const v of vs) G[v.id] = { ...JSON.parse(JSON.stringify(GENERIC)), ...v };
  return G;
}
const timers = {};
export function saveVehicleSoon(v) {
  clearTimeout(timers[v.id]);
  timers[v.id] = setTimeout(() => { const o = JSON.parse(JSON.stringify(v)); o.kmh1000 = gearSpeeds(v) || o.kmh1000 || []; store.saveVehicle(o); }, 700);
}
// Import a vehicle profile file (JSON exported earlier, or the private profiles handed over at setup).
export async function importVehicleFile(text) {
  const o = JSON.parse(text);
  const list = Array.isArray(o) ? o : o.id ? [o] : Object.values(o);
  const out = [];
  for (const v of list) {
    if (!v || typeof v !== 'object' || !v.name) continue;
    const doc = { ...v, id: v.id || undefined, builtin: 0 };
    doc.kmh1000 = gearSpeeds({ ...GENERIC, ...doc }) || [];
    out.push(await store.saveVehicle(doc));
  }
  return out;
}

// logs: store keeps the original CSV text; per-log settings (fuel blend, column mapping) as items
export async function saveLog(S, text) {
  await store.addLog(S.vid, S.name.endsWith('.csv') ? S.name : S.name + '.csv', text, { start: S.created, durationMin: S.duration / 60, km: S.fuel?.km, kml: S.fuel?.kml });
}
export async function saveLogSettings(S) {
  await store.addItem(S.vid, 'logsettings', { id: S.name, eth: S.eth, ethSrc: S.ethSrc, map: S.map, chat: (S.chat || []).slice(-16) });
}
export async function logSettings(vid) {
  const m = {}; for (const it of await store.items(vid, 'logsettings')) m[it.id] = it; return m;
}

// Which car does a freshly imported log belong to? Use gear-ratio clusters when the file name doesn't say.
export function guessCar(S, garage) {
  const G = S.grid, v = G?.speed, n = G?.rpm; if (!v || !n) return null;
  const sample = []; for (let i = 0; i < v.length; i += 4) if (v[i] > 15 && n[i] > 1100 && (G.load ? G.load[i] > 15 : true)) sample.push(v[i] / n[i] * 1000);
  if (sample.length < 30) return null;
  const vs = Object.values(garage).map(v => ({ id: v.id, kmh1000: gearSpeeds(v) || [] })).filter(v => v.kmh1000.length);
  return vs.length > 1 ? guessVehicleFromRatios(sample, vs) : null;
}

// Drive connection state for the header button
let connected = false;
export const isConnected = () => connected;
export async function connectDrive(interactive = true) { await getToken({ interactive }); connected = true; return true; }
let syncing = false;
export const isSyncing = () => syncing;
export async function syncNow(onProgress) { if (!connected) await connectDrive(true); syncing = true; try { return await store.sync({ onProgress }); } finally { syncing = false; } }

// When did a log start? Torque names files trackLog-YYYY-Mon-DD_HH-MM-SS (month in the phone's language);
// otherwise use the file's modification time minus its duration.
const MON = { jan: 0, feb: 1, fev: 1, mar: 2, apr: 3, abr: 3, may: 4, mai: 4, jun: 5, jul: 6, aug: 7, ago: 7, sep: 8, set: 8, oct: 9, out: 9, nov: 10, dec: 11, dez: 11 };
export function logStart(name, lastModified, durationS) {
  const m = /(\d{4})-([A-Za-zçÇ]{3})[a-z.]*-(\d{1,2})_(\d{2})-(\d{2})-(\d{2})/.exec(name);
  if (m && MON[m[2].toLowerCase()] != null) return new Date(+m[1], MON[m[2].toLowerCase()], +m[3], +m[4], +m[5], +m[6]).getTime();
  const d = /(\d{4})-(\d{2})-(\d{2})[ _T-](\d{2})[-:.](\d{2})/.exec(name);
  if (d) return new Date(+d[1], +d[2] - 1, +d[3], +d[4], +d[5]).getTime();
  return lastModified ? lastModified - (durationS || 0) * 1000 : Date.now();
}

// One pass over the stored drives recorded before a fix (scaled manifold pressure, empty Gear column, baro 0):
// rewrites the CSV, recomputes km/L for the lists, and marks it to replace the copy in Drive at the next sync.
// Only drives already on this device; each is checked once. Needs the analysis garage set (setGarage). Returns how many were fixed.
export const REPAIR_V = 2;   // 2: manifold scale from the ECU (or this car's healthy logs) instead of a generic idle value
export async function repairOldLogs() {
  let fixed = 0;
  for (const v of await store.vehicles()) {
    const K = gearSpeeds({ ...JSON.parse(JSON.stringify(GENERIC)), ...v }) || v.kmh1000 || [];
    const logs = await store.logs(v.id);
    // this car's real warm-idle MAP, from logs recorded correctly (e.g. after the app read the ECU's scale)
    const refs = [];
    for (const m of logs) { if (m.remoteOnly || m.repaired?.some(x => /manifold/.test(x))) continue; const t = await store.local.get(`log:${v.id}:${m.name}`); const i = t && /Coach prompt/.test(t.slice(0, 2000)) ? idleMap(t) : null; if (i >= 15) refs.push(i); }
    refs.sort((a, b) => a - b); const idleRef = refs.length ? refs[refs.length >> 1] : 0;
    const basis = v.mapScale > 1 ? 'ecu' : idleRef ? 'car' : 'generic';
    for (const m of logs) {
      if (m.remoteOnly) continue;
      const old = (m.repaired || []).map(x => /manifold pressure ×([\d.]+)/.exec(x)).find(Boolean);
      const generic = old && (m.mapBasis || 'generic') === 'generic';
      if ((m.repairV || 0) >= REPAIR_V && !(generic && basis !== 'generic')) continue;
      try {
        let text = await store.local.get(`log:${v.id}:${m.name}`); if (text == null) continue;
        // corrected before with a generic factor and now this car's own is known: undo and redo
        if (old) { if (basis === 'generic') continue; text = scaleMapColumn(text, 1 / +old[1]); }
        const r = repairCsv(text, { kmh1000: K, mapScale: v.mapScale || 0, idleRef });
        if (!r.changed) { await store.setLogMeta(v.id, m.name, { repairV: REPAIR_V }); continue; }
        const P = parseText(r.text), S = makeSession(m.name.replace(/\.csv$/i, ''), P.format, P.sigs, { vid: v.id }), F = S.fuel || {};
        const kml = isFinite(F.kml) ? F.kml : null, km = m.km || F.km;
        const meta = { repairV: REPAIR_V, repaired: [...new Set([...(m.repaired || []).filter(x => !/manifold/.test(x)), ...r.fixes])], kml };
        if (r.fixes.some(x => /manifold/.test(x))) meta.mapBasis = basis;
        if (m.sum) meta.sum = { ...m.sum, kml: kml ?? m.sum.kml, L: kml ? km / kml : m.sum.L, cost: isFinite(F.cost) && F.cost > 0 ? F.cost : m.sum.cost };
        if (m.summary && kml) meta.summary = { ...m.summary, L: km / kml };
        if (meta.sum?.cost != null) meta.cost = meta.sum.cost;
        await store.replaceLog(v.id, m.name, r.text, meta); fixed++;
      } catch (e) { console.warn('repair', m.name, e); }
    }
  }
  return fixed;
}

// ---------- fuel prices (shared by both cars, synced as road/prices.json) ----------
// The newest of the price typed in and the price on a logged fill-up wins, per fuel.
export async function loadPrices() {
  const doc = await store.getDoc('road', 'prices'), fills = [];
  for (const v of await store.vehicles()) fills.push(...await store.items(v.id, 'fillups'));
  return { ...currentPrices(doc, fills), gasEth: doc?.gasEth > 0 ? +doc.gasEth : 30 };   // gasEth: % ethanol in the owner's gasolina C
}
/** p: {gasolina?, etanol?} in R$/L and/or gasEth (% ethanol in the gasolina); only what's given is changed. */
export async function savePrices(p) {
  const doc = (await store.getDoc('road', 'prices')) || {}, at = Date.now();
  for (const k of ['gasolina', 'etanol']) if (k in p) doc[k] = p[k] > 0 ? { price: +(+p[k]).toFixed(3), at } : null;
  if (p.gasEth > 0) doc.gasEth = +p.gasEth;
  await store.putDoc('road', 'prices', doc);
}

// The km/L, litres and cost kept with each drive (for the lists) are computed once, when the drive is stored.
// When the fuel estimate improves (FUEL_V), recompute them from the CSV so lists and summaries agree.
// Needs the analysis garage, prices and fill-ups set. Local drives only (Drive-only ones are done when downloaded).
export const FUEL_V = 1;   // 1: trims, absolute load, blend from fill-ups instead of the ECU's ethanol %, gasolina E%
export async function refreshFuelMeta(onProgress) {
  let n = 0;
  for (const v of await store.vehicles()) for (const m of await store.logs(v.id)) {
    if (m.remoteOnly || (m.fuelV || 0) >= FUEL_V) continue;
    try {
      const text = await store.local.get(`log:${v.id}:${m.name}`); if (text == null) continue;
      const P = parseText(text), S = makeSession(m.name.replace(/\.csv$/i, ''), P.format, P.sigs, { vid: v.id, start: m.start || undefined }), F = S.fuel || {};
      const meta = { fuelV: FUEL_V };
      if (F.ok && F.L > 0.005) {
        const km = m.km > 0 ? m.km : F.km, kml = F.kml, L = km / kml;
        Object.assign(meta, { kml, cost: isFinite(F.cost) ? km / kml * F.price : null });
        if (m.sum) meta.sum = { ...m.sum, kml, L, cost: isFinite(F.price) ? L * F.price : m.sum.cost };
        if (m.summary) meta.summary = { ...m.summary, L, idleL: m.summary.idleL };
      }
      await store.setLogMeta(v.id, m.name, meta); n++; onProgress?.(n);
    } catch (e) { console.warn('fuel meta', m.name, e); await store.setLogMeta(v.id, m.name, { fuelV: FUEL_V }); }
  }
  return n;
}
