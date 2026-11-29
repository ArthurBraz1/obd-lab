// Connects the Lab UI to the per-car store and Google Drive sync.
import { Store, indexedDbLocal, guessVehicleFromRatios } from '../core/store.js';
import { driveRemote } from '../drive.js';
import { getToken } from '../auth.js';
import { gearSpeeds, GENERIC } from '../core/analysis.js';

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
  await store.addItem(S.vid, 'logsettings', { id: S.name, eth: S.eth, map: S.map, chat: (S.chat || []).slice(-16) });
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
