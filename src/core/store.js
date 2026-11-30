// Data model + offline-first sync between this device and the "OBD Lab" folder in the owner's Google Drive.
//
// Drive layout (one folder per car; road knowledge shared):
//   OBD Lab/
//     vehicles/<vid>/vehicle.json      profile + identity (VINs, fingerprints)
//     vehicles/<vid>/logs/<name>.csv   drives (immutable)
//     vehicles/<vid>/<doc>.json        learning, health, fillups, maintenance, codes, experiments, routebests
//     road/hills.json, road/stops.json, road/routes.json, road/prices.json (fuel prices, both cars)
//
// Car data never crosses cars: every per-car doc lives under its vehicle folder and every API takes a vid.

export const CAR_DOCS = ['learning', 'health', 'fillups', 'maintenance', 'codes', 'experiments', 'routebests', 'coach', 'logsettings', 'goals', 'changelog'];
export const ROAD_DOCS = ['hills', 'stops', 'routes', 'prices'];
// How two copies of a document are merged when both sides changed.
const MERGE = {
  vehicle: 'lww', learning: 'lww', health: 'items', fillups: 'items', maintenance: 'items', codes: 'items',
  experiments: 'items', routebests: 'items', coach: 'lww', logsettings: 'items', goals: 'items', changelog: 'items', hills: 'cells', stops: 'cells', routes: 'items', prices: 'lww',
};

export const now = () => Date.now();

// ---------- merge rules ----------
// lww   : whole document, newest updatedAt wins
// items : {items:[{id, updatedAt, deleted?}]} union by id, newest item wins (deletions are tombstones)
// cells : {cells:{key:[value, count]}} count-weighted average per key (learned maps from several devices)
export function mergeDocs(kind, a, b) {
  if (!a) return b; if (!b) return a;
  const mode = MERGE[kind] || 'lww';
  if (mode === 'lww') return (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a;
  if (mode === 'items') {
    const by = new Map();
    for (const it of [...(a.items || []), ...(b.items || [])]) {
      const o = by.get(it.id);
      if (!o || (it.updatedAt || 0) > (o.updatedAt || 0)) by.set(it.id, it);
    }
    return { ...a, ...b, items: [...by.values()].sort((x, y) => (x.at || x.updatedAt || 0) - (y.at || y.updatedAt || 0)), updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0) };
  }
  if (mode === 'cells') {
    const out = { ...(a.cells || {}) };
    for (const [k, v] of Object.entries(b.cells || {})) {
      const o = out[k];
      if (!o) { out[k] = v; continue; }
      if (JSON.stringify(o) === JSON.stringify(v)) continue;
      const n = o[1] + v[1]; out[k] = [+((o[0] * o[1] + v[0] * v[1]) / n).toFixed(2), Math.min(n, 40)];
    }
    return { ...a, ...b, cells: out, updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0) };
  }
  return b;
}

// ---------- local storage adapters ----------
// Interface: get(key) / set(key, value) / del(key) / keys(prefix)
export function memoryLocal() {
  const m = new Map();
  return { async get(k) { return m.has(k) ? structuredClone(m.get(k)) : null }, async set(k, v) { m.set(k, structuredClone(v)) }, async del(k) { m.delete(k) }, async keys(p = '') { return [...m.keys()].filter(k => k.startsWith(p)) } };
}
export function indexedDbLocal(name = 'obdlab-store') {
  let db;
  const open = () => db || (db = new Promise((res, rej) => { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const tx = async (mode, fn) => { const d = await open(); return new Promise((res, rej) => { const t = d.transaction('kv', mode), q = fn(t.objectStore('kv')); t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); }); };
  return {
    get: k => tx('readonly', s => s.get(k)).then(v => v ?? null),
    set: (k, v) => tx('readwrite', s => s.put(v, k)),
    del: k => tx('readwrite', s => s.delete(k)),
    keys: p => tx('readonly', s => s.getAllKeys()).then(ks => ks.filter(k => String(k).startsWith(p || ''))),
  };
}

// ---------- remote (Drive) adapter interface ----------
// folder(pathArray) -> id (created if missing) · list(folderId) -> [{id,name,modifiedTime}]
// read(id) -> text · write(name, folderId, text, mime, existingId?) -> id
export function memoryRemote() {
  const files = new Map(); let n = 0; const folders = new Map();
  return {
    files, async folder(path) {
      let parent = null;
      for (let i = 1; i <= path.length; i++) {
        const k = path.slice(0, i).join('/');
        if (!folders.has(k)) { const id = 'f' + (++n); folders.set(k, id); files.set(id, { id, name: path[i - 1], parent, folder: true, modifiedTime: new Date(now()).toISOString() }); }
        parent = folders.get(k);
      }
      return parent;
    },
    async list(fid) { return [...files.values()].filter(f => f.parent === fid).map(({ id, name, modifiedTime }) => ({ id, name, modifiedTime })); },
    async read(id) { return files.get(id).text; },
    async write(name, fid, text, mime, existingId) { const id = existingId || 'x' + (++n); files.set(id, { id, name, parent: fid, text, mime, modifiedTime: new Date(now() + (++n)).toISOString() }); return id; },
  };
}

// ---------- the store ----------
export class Store {
  constructor({ local = memoryLocal(), remote = null } = {}) { this.local = local; this.remote = remote; this.listeners = new Set(); }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(e) { for (const f of this.listeners) try { f(e); } catch {} }

  // keys: doc:<vid|road>:<kind>  ·  log:<vid>:<name>  ·  logmeta:<vid>:<name>  ·  dirty:<key>
  async vehicles() {
    const ks = await this.local.keys('doc:');
    const out = [];
    for (const k of ks) if (k.endsWith(':vehicle')) { const v = await this.local.get(k); if (v && !v.deleted) out.push(v); }
    return out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }
  async vehicle(vid) { return this.local.get(`doc:${vid}:vehicle`); }
  async saveVehicle(v) {
    if (!v.id) v.id = 'car-' + Math.random().toString(36).slice(2, 8);
    v.updatedAt = now();
    v.identity = v.identity || { vins: [], fingerprints: [] };
    await this.putDoc(v.id, 'vehicle', v);
    return v;
  }
  async getDoc(scope, kind) { return (await this.local.get(`doc:${scope}:${kind}`)) || null; }
  async putDoc(scope, kind, doc) {
    doc.updatedAt = doc.updatedAt && doc.updatedAt > now() ? doc.updatedAt : now();
    await this.local.set(`doc:${scope}:${kind}`, doc);
    await this.local.set(`dirty:doc:${scope}:${kind}`, 1);
    this.emit({ type: 'doc', scope, kind });
  }
  // items-type helpers
  async addItem(scope, kind, item) {
    const d = (await this.getDoc(scope, kind)) || { items: [] };
    item.id = item.id || Math.random().toString(36).slice(2, 10); item.updatedAt = now();
    d.items = [...d.items.filter(x => x.id !== item.id), item];
    await this.putDoc(scope, kind, d); return item;
  }
  async removeItem(scope, kind, id) {
    const d = await this.getDoc(scope, kind); if (!d) return;
    d.items = d.items.map(x => x.id === id ? { id, deleted: true, updatedAt: now() } : x);
    await this.putDoc(scope, kind, d);
  }
  async items(scope, kind) { return ((await this.getDoc(scope, kind))?.items || []).filter(x => !x.deleted); }

  // logs (immutable CSV text + small metadata for lists)
  async addLog(vid, name, text, meta = {}) {
    if (!vid) throw new Error('a log needs a vehicle');
    await this.local.set(`log:${vid}:${name}`, text);
    await this.local.set(`logmeta:${vid}:${name}`, { name, vid, size: text.length, addedAt: now(), ...meta });
    await this.local.set(`dirty:log:${vid}:${name}`, 1);
    this.emit({ type: 'log', vid, name });
  }
  // replace a log's text (a repaired old log): the Drive copy is overwritten at the next sync
  async replaceLog(vid, name, text, meta = {}) {
    const m = (await this.local.get(`logmeta:${vid}:${name}`)) || { name, vid, addedAt: now() };
    await this.local.set(`log:${vid}:${name}`, text);
    await this.local.set(`logmeta:${vid}:${name}`, { ...m, ...meta, size: text.length, remoteOnly: false });
    await this.local.set(`dirty:log:${vid}:${name}`, 1); await this.local.set(`replace:log:${vid}:${name}`, 1);
    this.emit({ type: 'log', vid, name });
  }
  async setLogMeta(vid, name, meta) { const m = await this.local.get(`logmeta:${vid}:${name}`); if (m) await this.local.set(`logmeta:${vid}:${name}`, { ...m, ...meta }); }
  async logs(vid) {
    const ks = await this.local.keys(`logmeta:${vid}:`);
    const out = [];
    for (const k of ks) out.push(await this.local.get(k));
    return out.sort((a, b) => (b.start || b.addedAt) - (a.start || a.addedAt));
  }
  async logText(vid, name) {
    const t = await this.local.get(`log:${vid}:${name}`);
    if (t != null) return t;
    const m = await this.local.get(`logmeta:${vid}:${name}`);
    if (!m?.remoteId || !this.remote) return null;
    const txt = await this.remote.read(m.remoteId);
    await this.local.set(`log:${vid}:${name}`, txt);
    await this.local.set(`logmeta:${vid}:${name}`, { ...m, remoteOnly: false, downloadedAt: now() });
    return txt;
  }
  async moveLog(fromVid, toVid, name) {          // fix a wrong car assignment
    const t = await this.logText(fromVid, name), m = await this.local.get(`logmeta:${fromVid}:${name}`);
    await this.addLog(toVid, name, t, { ...m, vid: toVid, remoteId: undefined });
    await this.local.del(`log:${fromVid}:${name}`); await this.local.del(`logmeta:${fromVid}:${name}`);
    await this.addItem(fromVid, 'health', { id: 'moved:' + name, kind: 'log-moved', name, to: toVid });
  }

  // ---------- sync with Drive ----------
  async sync({ onProgress } = {}) {
    const R = this.remote; if (!R) return { skipped: true };
    const stats = { up: 0, down: 0, merged: 0 };
    const root = ['OBD Lab'];
    // 1) discover remote vehicles and road docs
    const vroot = await R.folder([...root, 'vehicles']);
    const remoteVehicles = (await R.list(vroot)).map(f => f.name);
    const localVehicles = (await this.vehicles()).map(v => v.id);
    const scopes = [...new Set([...remoteVehicles, ...localVehicles]), 'road'];
    for (const scope of scopes) {
      const isRoad = scope === 'road';
      const fid = await R.folder(isRoad ? [...root, 'road'] : [...root, 'vehicles', scope]);
      const remoteFiles = await R.list(fid);
      const kinds = isRoad ? ROAD_DOCS : ['vehicle', ...CAR_DOCS];
      for (const kind of kinds) {
        const rf = remoteFiles.find(f => f.name === kind + '.json');
        const key = `doc:${scope}:${kind}`;
        const local = await this.local.get(key);
        const dirty = await this.local.get('dirty:' + key);
        const seen = await this.local.get('seen:' + key);
        let remote = null;
        if (rf && rf.modifiedTime !== seen) { try { remote = JSON.parse(await R.read(rf.id)); } catch { remote = null; } }
        let merged = local;
        if (remote) { merged = mergeDocs(kind, local, remote); if (merged !== local) { await this.local.set(key, merged); stats.down++; this.emit({ type: 'doc', scope, kind }); } }
        if (dirty || (remote && merged !== remote && local)) {
          if (merged) {
            const id = await R.write(kind + '.json', fid, JSON.stringify(merged), 'application/json', rf?.id);
            const after = (await R.list(fid)).find(f => f.id === id);
            await this.local.set('seen:' + key, after?.modifiedTime || null);
            stats.up++;
          }
          await this.local.del('dirty:' + key);
        } else if (rf) await this.local.set('seen:' + key, rf.modifiedTime);
        if (remote && local && merged !== local && merged !== remote) stats.merged++;
      }
      if (isRoad) continue;
      // 2) logs: upload new local ones, list remote ones (downloaded lazily when opened)
      const lfid = await R.folder([...root, 'vehicles', scope, 'logs']);
      const remoteLogs = await R.list(lfid);
      const localMeta = await this.local.keys(`logmeta:${scope}:`);
      for (const k of localMeta) {
        const name = k.slice(`logmeta:${scope}:`.length);
        if (!(await this.local.get(`dirty:log:${scope}:${name}`))) continue;
        const rl = remoteLogs.find(f => f.name === name);
        if (!rl) {
          const id = await R.write(name, lfid, await this.local.get(`log:${scope}:${name}`), 'text/csv');
          const m = await this.local.get(k); await this.local.set(k, { ...m, remoteId: id }); stats.up++;
        } else if (await this.local.get(`replace:log:${scope}:${name}`)) {
          await R.write(name, lfid, await this.local.get(`log:${scope}:${name}`), 'text/csv', rl.id); stats.up++;
        }
        await this.local.del(`replace:log:${scope}:${name}`);
        await this.local.del(`dirty:log:${scope}:${name}`);
        onProgress?.(stats);
      }
      for (const f of remoteLogs) {
        const k = `logmeta:${scope}:${f.name}`;
        if (!(await this.local.get(k))) { await this.local.set(k, { name: f.name, vid: scope, remoteId: f.id, addedAt: Date.parse(f.modifiedTime) || now(), remoteOnly: true }); stats.down++; this.emit({ type: 'log', vid: scope, name: f.name }); }
      }
    }
    await this.local.set('meta:lastSync', now());
    return stats;
  }
}

// ---------- vehicle detection ----------
// identity = {vin?, fingerprint?}; returns the matching vehicle id or null (then the UI asks once).
export function matchVehicle(vehicles, identity) {
  if (identity?.vin) { const v = vehicles.find(x => x.identity?.vins?.includes(identity.vin)); if (v) return v.id; }
  if (identity?.fingerprint) { const v = vehicles.find(x => x.identity?.fingerprints?.includes(identity.fingerprint)); if (v) return v.id; }
  return null;
}
export function rememberIdentity(vehicle, identity) {
  const id = vehicle.identity = vehicle.identity || { vins: [], fingerprints: [] };
  if (identity.vin && !id.vins.includes(identity.vin)) id.vins.push(identity.vin);
  if (identity.fingerprint && !id.fingerprints.includes(identity.fingerprint)) id.fingerprints.push(identity.fingerprint);
  return vehicle;
}
// Old logs without identity: score each car by how well the log's speed/rpm ratio clusters match its gears.
// ratios = km/h per 1000 rpm samples (moving, engine loaded); vehicles carry kmh1000 (from gear ratios + tyre).
// share of speed/rpm samples that land on one of the car's gears (within tol)
export function scoreByGears(ratios, kmh1000, tol = 0.04) {
  if (!ratios.length || !kmh1000?.length) return 0;
  let hit = 0;
  for (const r of ratios) if (kmh1000.some(k => Math.abs(r - k) / k < tol)) hit++;
  return hit / ratios.length;
}
// best score allowing for a constant speedometer / tyre offset (real cars read a few % off the nominal gearing)
export function bestGearFit(ratios, kmh1000) {
  let best = { score: 0, scale: 1 };
  for (let s = 0.93; s <= 1.0701; s += 0.005) { const sc = scoreByGears(ratios, kmh1000.map(k => k * s), 0.03); if (sc > best.score) best = { score: sc, scale: +s.toFixed(3) }; }
  return best;
}
export function guessVehicleFromRatios(ratios, vehicles) {
  const scored = vehicles.map(v => ({ vid: v.id, ...bestGearFit(ratios, v.kmh1000 || []) })).sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  const [a, b] = scored;
  // confident when the best car explains a good share of the samples and clearly beats the others
  return { ...a, confident: a.score > 0.35 && (!b || a.score >= 2 * b.score + 0.1), scores: scored };
}
