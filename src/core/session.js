// Live drive session: ELM327 protocol + automatic car detection + coach + new features + recording.
// Transport-agnostic and synchronous, so the very same code runs
//   · in the Android app's background service (QuickJS engine, the Kotlin side only moves bytes), and
//   · in the browser (Web Serial / Web Bluetooth, or the built-in simulator).
// The protocol is a generator: it yields operations and the host ("pump") resumes it with the reply.
//   { op:'cmd', c, ms }    send c + '\r', resume with the text before '>' (or throw on timeout)
//   { op:'monitor', ms }   send 'ATMA', collect for ms, send '\r', resume with the collected text
//   { op:'sleep', ms }     wait, resume with nothing
// The host also feeds GPS (gps), accelerometer (motion) and the clock (setNow) and drains events/CSV.
/* eslint-disable */
import { createCoach, normalizeProfile, validProfile } from './coach.js';
import { FeatureEngine } from './features.js';
import { PIDS, parse01, decode, addSupported, decodeVIN, decodeAsciiInfo, vinInfo, fingerprint, decodeDTCs, decodeReadiness } from './obd.js';
import { matchVehicle, guessVehicleFromRatios } from './store.js';
import { summarize } from './summary.js';
import { blendPrice, ethFromEcu, blend } from './fuelcalc.js';
import { createHeatWatch, heatLimits, heatText } from './heat.js';

// values the coach reads, by PID (same mapping as the original app)
const NAME = { '04': 'load', '05': 'ect', '0B': 'map', '0C': 'rpm', '0D': 'spd', '0F': 'iat', '10': 'maf', '11': 'tps', '42': 'vbat', '45': 'tps',
  '43': 'loadAbs', '5E': 'fuelRate', '44': 'lam', '06': 'stft', '07': 'ltft', '52': 'eth', '03': 'fs' };   // the last row feeds the live fuel estimate
// health/analysis PIDs recorded when the car supports them (slow rotation; batched on CAN)
const HEALTH = ['0B', '05', '06', '07', '14', '15', '42', '0F', '0E', '44', '52', '03', '43', '49', '2F', '33', '46', '5C', '1F', '31', 'A6'];

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const p2 = n => String(n).padStart(2, '0');
const tz = d => { const m = -d.getTimezoneOffset(), s = m >= 0 ? '+' : '-', a = Math.abs(m); return `GMT${s}${p2(a / 60 | 0)}:${p2(a % 60)}`; };
const vfmt = (x, d) => x == null || !isFinite(x) ? '-' : (+x).toFixed(d);
export const tripFileName = start => { const d = new Date(start); return `trackLog-${d.getFullYear()}-${MON[d.getMonth()]}-${p2(d.getDate())}_${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}.csv`; };

export function createSession({ vehicles = [], store, clock = () => Date.now(), settings = {}, learned = {}, simulated = false } = {}) {
  const SET = { listen: false, gps: true, ...settings };
  let now = 0;                                    // monotonic ms, set by the host before resuming
  const events = [];
  const emit = e => { events.push(e); if (events.length > 500) events.splice(0, events.length - 500); };
  const status = (text, level = '') => emit({ type: 'status', text, level });

  // ---- car & coach ----
  let vid = null, vehicle = null;
  const learnedK = {};          // gear speeds learned from this car's driving, for cars whose gearing isn't known
  let askOpen = false;          // "which car is this?" waiting for the driver
  const coachProfileOf = v => {
    const known = v?.kmh1000?.length ? v.kmh1000 : (v && learnedK[v.id]) || [];
    const p = v?.coach && validProfile(v.coach) ? v.coach : { type: 'obd-coach-profile', v: 1, kmh1000: known, ...(v?.coach || {}), ...(v?.coach?.kmh1000?.length ? {} : { kmh1000: known }) };
    if (v) { p.vehicle = v.name; if (!p.cc && v.cc) p.cc = v.cc; if (!p.ve && v.ve) p.ve = v.ve; p.cal = v.cal > 0 ? v.cal : 1;
      // what's in the tank now (from the fill-ups, else the car's usual fuel); the ECU's ethanol % only if the car is marked reliable
      p.gasEth = v.gasEth > 0 ? v.gasEth : 30; p.trustEcuEth = !!v.trustEcuEth;
      if (isFinite(v.eth)) { const b = blend(v.eth, p.gasEth); p.fuel = { afr: +b.afr.toFixed(2), dens: Math.round(b.dens), label: v.eth ? `${v.eth} % etanol` : `Gasolina C (E${p.gasEth})`, eth: v.eth }; } }
    // this car's speedometer/tyre offset, learned while identifying it (gears are detected against the real ratios)
    const sc = v && store?.get ? store.get('gearscale:' + v.id, 1) : 1;
    if (sc !== 1 && p.kmh1000?.length) p.kmh1000 = p.kmh1000.map(k => +(k * sc).toFixed(3));
    return normalizeProfile(p);
  };
  const coach = createCoach({ profile: coachProfileOf(null), store, clock, simulatedMotion: simulated, options: { hillHints: !!SET.hillHints }, onPrompt: w => emit({ type: 'prompt', dir: w.dir, to: w.to }) });
  coach.resetTrip();
  // overheat alarm: limits from the car's healthy coolant range, or the driver's own setting
  const HEAT = createHeatWatch(heatLimits(coach.profile.ect, SET));
  let FE = new FeatureEngine(learned.global || {});
  let provisional = false;     // car assumed from the app's selection until the VIN or the gear ratios confirm it
  function useVehicle(id, why, prov = false) {
    const v = vehicles.find(x => x.id === id); if (!v) return;
    provisional = prov; vid = id; vehicle = v; coach.setProfile(coachProfileOf(v)); HEAT.setLimits(heatLimits(coach.profile.ect, SET));
    if (!prov && askOpen) { askOpen = false; emit({ type: 'askVehicle', open: false }); }
    FE = new FeatureEngine({ ...(learned.global || {}), ...(learned[id] || {}) });
    emit({ type: 'vehicle', vid: id, name: v.name, why, confirmed: !prov });
  }
  if (vehicles.length === 1) useVehicle(vehicles[0].id, 'only car');
  else if (settings.preferred && vehicles.some(v => v.id === settings.preferred)) useVehicle(settings.preferred, 'selected in the app', true);

  // ---- live values ----
  const V = coach.V, X = {};                       // X: every decoded PID by code (for the log)
  const RS = { t0: 0, r0: NaN, t1: 0, r1: NaN };   // last two rpm samples, for smooth needle interpolation
  // Some ECUs send manifold pressure in larger units and publish the factor in PID 4F (byte D = max MAP / 10 kPa).
  let mapScale = 1, mapEst = false; const idleMap = [];
  const setPid = (p, bytes) => {
    let v = decode(p, bytes); if (v == null || !isFinite(v)) return;
    if (p === '0B') {
      v *= mapScale;
      // no 4F: a running engine never has under ~15 kPa in the manifold; if a warm idle reads like that, it's ×10 units
      // without 4F: a warm idle reads ~25–40 kPa on any running engine; a raw value under 15 means scaled units
      if (mapScale === 1 && !mapEst && V.spd < 1 && V.rpm > 500 && V.rpm < 1100 && V.ect > 60) {
        idleMap.push(v);
        if (idleMap.length >= 15) { const m = idleMap.slice().sort((a, b) => a - b)[7]; idleMap.length = 0; mapEst = true;
          if (m > 0 && m < 15) { mapScale = +(30 / m).toFixed(2); v *= mapScale; if (vid && store?.set) store.set('mapscale:' + vid, mapScale); status(`manifold pressure reads too low at idle: estimated scale ×${mapScale}`, 'warn'); } }
      }
    }
    if (p === '33' && v === 0) return;            // barometric 0 kPa = not really supported
    X[p] = v; if (NAME[p]) V[NAME[p]] = v;
    if (p === '05') heatCheck(v);
    if (p === '0C') { RS.t0 = RS.t1; RS.r0 = RS.r1; RS.t1 = now; RS.r1 = v; }
  };

  // coolant → ok / hot / danger; a change is an event (the phone sounds it, even with the screen off)
  function heatCheck(ect) {
    const h = HEAT.update(now, ect); if (!h) return;
    const tx = heatText(h);
    emit({ type: 'heat', vid, level: h.level, from: h.from, ect: h.ect, rate: h.rate, warn: h.warn, danger: h.danger, at: clock(),
      text: tx ? tx.screen : `Coolant back to ${Math.round(h.ect)} °C`, voice: tx ? tx.voice : null });
  }

  // ---- identity / supported PIDs ----
  let linkInfo = null;
  let SUP = new Set(), MULTI = 0, SUFFIX = '', FAST = [], SLOW = [], LOGGED = [], protocol = '', identity = null, FUELSRC = '';
  const ratioSamples = [];

  // ---- recording (Torque-compatible CSV, streamed out with drainCsv) ----
  let rows = [], header = null, start = null, lastRec = -1e9, csvOut = '';
  const COLS = () => ['Engine RPM(rpm)', 'Speed (OBD)(km/h)', 'Throttle Position(Manifold)(%)', 'Engine Load(%)', 'Mass Air Flow Rate(g/s)', 'Intake Manifold Pressure(kPa)', 'Engine Coolant Temperature(°C)', 'Intake Air Temperature(°C)', 'Voltage (Control Module)(V)'];
  const BASEP = ['0C', '0D', null, '04', '10', '0B', '05', '0F', '42'];
  let extraP = [];
  // accelerometer averaged over the last 200 ms, in g (Torque's unit)
  const accNow = () => { const B = coach.GR.buf, t1 = B.length ? B[B.length - 1][0] : 0, R = B.filter(b => t1 - b[0] <= 200); if (!R.length) return ['-', '-', '-']; return [1, 2, 3].map(i => vfmt(R.reduce((a, b) => a + b[i], 0) / R.length / 9.81, 4)); };
  function record(o) {
    if (now - lastRec < 200) return; lastRec = now;          // ≤ 5 rows/s, like Torque's fast logging
    if (!header) {
      start = clock(); extraP = LOGGED.filter(p => !BASEP.includes(p) && p !== '11' && p !== '45');
      header = ['GPS Time', 'Device Time', 'Longitude', 'Latitude', 'GPS Speed (Meters/second)', 'Altitude', 'Bearing', 'GPS Accuracy(m)', ...COLS(), 'Gear', 'Coach prompt', 'Road grade(%)', 'A/C', 'Acceleration Sensor(X axis)(g)', 'Acceleration Sensor(Y axis)(g)', 'Acceleration Sensor(Z axis)(g)', 'Gyro X(rad/s)', 'Gyro Y(rad/s)', 'Gyro Z(rad/s)', 'Grade trusted', 'Grade raw(%)', ...extraP.map(p => PIDS[p].name)].join(',');
      csvOut += header + '\n'; emit({ type: 'trip', start, file: tripFileName(start) });
    }
    const g = GEO, d = new Date(clock());
    const gt = `${DAY[d.getDay()]} ${MON[d.getMonth()]} ${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())} ${tz(d)} ${d.getFullYear()}`;
    const dv = `${p2(d.getDate())}-${MON[d.getMonth()]}-${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
    const C = coach.C, GR = coach.GR;
    csvOut += [gt, dv, vfmt(g?.longitude, 7), vfmt(g?.latitude, 7), vfmt(g?.speed, 2), vfmt(g?.altitude, 1), vfmt(g?.heading, 0), vfmt(g?.accuracy, 0),
      vfmt(V.rpm, 0), vfmt(V.spd, 0), vfmt(V.tps, 1), vfmt(V.load, 1), vfmt(V.maf, 2), vfmt(V.map, 0), vfmt(V.ect, 0), vfmt(V.iat, 0), vfmt(V.vbat, 2),
      o.g || '-', C.prompt ? C.prompt.dir + C.prompt.to : '-', GR.src ? vfmt(o.G, 1) : '-', lastF.ac ? 1 : 0, ...accNow(), ...(GYRO ? GYRO.map(v => vfmt(v, 3)) : ['-', '-', '-']), GR.ok ? 1 : 0, vfmt(GR.raw, 1), ...extraP.map(p => vfmt(X[p], 3))].join(',') + '\n';
    rows.push(1);
  }

  // ---- GPS / motion from the host ----
  let GEO = null;
  const api = {};
  api.gps = c => { GEO = c && isFinite(c.latitude) ? c : null; coach.setGeo(GEO); };
  api.motion = (x, y, z, t) => coach.motion(x, y, z, t ?? now);
  let GYRO = null;
  api.gyro = (x, y, z, t) => { GYRO = [x, y, z]; coach.gyro(x, y, z, t ?? now); };
  api.setNow = t => { now = t; };

  // ---- learning the gearing of a car added without it (from steady speed/rpm ratios) ----
  const GH = {}; let ghPrev = NaN, ghN = 0, ghLast = 0;
  const ghMerge = (a, b) => { const o = { ...a }; for (const k in b) o[k] = (o[k] || 0) + b[k]; return o; };
  function learnGearsTick() {
    if (!(V.spd > 5 && V.rpm > 900)) { ghPrev = NaN; return; }
    const r = V.spd / V.rpm * 1000;
    if (Math.abs(r - ghPrev) / r < 0.02 && r > 3 && r < 60) { const b = Math.round(Math.log(r) / Math.log(1.015)); GH[b] = (GH[b] || 0) + 1; ghN++; }
    ghPrev = r;
    // cars without known gearing: refresh the learned gears every ~30 s of driving
    if (vehicle && (!vehicle.kmh1000?.length || vehicle.gearsLearned) && !provisional && now - ghLast > 30000 && ghN > 150) {
      ghLast = now;
      const k = gearClusters(ghMerge(store?.get ? store.get('gearhist:' + vid, {}) : {}, GH));
      const old = learnedK[vid] || vehicle.kmh1000 || [];
      if (k.length >= 3 && (k.length !== old.length || k.some((x, i) => Math.abs(x - old[i]) / x > 0.02))) {
        learnedK[vid] = k; if (!vehicle.kmh1000?.length) coach.setProfile(coachProfileOf(vehicle));
        emit({ type: 'learnGears', vid, kmh1000: k });
      }
    }
  }

  // ---- coach tick (after each fresh rpm/speed) ----
  let lastO = null, lastF = {};
  function tick() {
    const o = coach.tick(now);
    const T = coach.TRIP;
    lastF = FE.tick({ now, V, geo: GEO, tripKm: T.km, tripL: T.L });
    // auto vehicle by gear ratios when the identity was unknown
    learnGearsTick();
    if ((!vid || provisional) && vehicles.length >= 1 && V.spd > 15 && V.rpm > 1100) {
      ratioSamples.push(V.spd / V.rpm * 1000);
      if (ratioSamples.length >= 40 && ratioSamples.length % 20 === 0) {
        const g = guessVehicleFromRatios(ratioSamples, vehicles.filter(v => v.kmh1000?.length).map(v => ({ id: v.id, kmh1000: v.kmh1000 })));
        if (g?.confident) {
          if (store?.set && g.scale) store.set('gearscale:' + g.vid, g.scale);
          useVehicle(g.vid, g.vid === vid ? 'confirmed by gear ratios' : 'gear ratios');
          if (identity) emit({ type: 'learnIdentity', vid: g.vid, identity });
        }
      }
    }
    record(o);
    lastO = { ...o, ask: askOpen, f: lastF, rs: { ...RS }, vid, car: vehicle?.name || null, km: T.km, L: T.L, now, V: { ...V }, P: coach.C.prompt ? { dir: coach.C.prompt.dir, to: coach.C.prompt.to } : null, grSrc: coach.GR.src || null, grOk: !!coach.GR.ok, lastG: coach.C.lastG || null, lastGAt: coach.C.lastGAt || 0, tripStart: T.start, ectRange: coach.profile.ect, heat: HEAT.state(now), wall: clock() };
    return lastO;
  }

  // ---- requests from the UI (handled between polls) ----
  const queue = [];
  api.request = (kind, arg) => queue.push({ kind, arg });

  // ---- the protocol ----
  const sleep = ms => ({ op: 'sleep', ms });
  const cmd = (c, ms = 2500) => ({ op: 'cmd', c, ms });
  function* tryCmd(c, ms) { try { return yield cmd(c, ms); } catch { return ''; } }

  function* readIdentity() {
    protocol = (yield* tryCmd('ATDPN', 1500)).replace(/[^0-9A-F]/gi, '');
    const vin = decodeVIN(yield* tryCmd('0902', 4000));
    const calIds = decodeAsciiInfo(yield* tryCmd('0904', 4000), 0x04);
    const ecuName = decodeAsciiInfo(yield* tryCmd('090A', 3000), 0x0A).join(' ').trim() || null;
    const fp = fingerprint({ protocol, supported: [...SUP], calIds });
    identity = { vin: vin || null, fingerprint: fp, calIds, protocol, info: vin ? vinInfo(vin) : null };
    emit({ type: 'identity', ...identity, ecuName, supported: [...SUP], link: linkInfo });
    const m = matchVehicle(vehicles, identity);
    const knownIds = v => (v.identity?.vins?.length || 0) + (v.identity?.fingerprints?.length || 0) > 0;
    if (m) useVehicle(m, vin ? 'VIN' : 'fingerprint');
    else if (vehicles.length === 1 && !knownIds(vehicles[0])) emit({ type: 'learnIdentity', vid: vehicles[0].id, identity });   // first drive with the only car
    else {
      // not recognised: keep the likeliest car for now, ask the driver, and keep checking the gear ratios meanwhile
      if (vid) provisional = true;
      askOpen = true;
      emit({ type: 'askVehicle', open: true, vin: vin || null, guess: vid, cars: vehicles.map(v => ({ id: v.id, name: v.name })) });
      status(`car not recognised (${vin ? 'VIN …' + vin.slice(-6) : 'no VIN'}) · which car is this?`, 'warn');
    }
  }
  function* readCodes() {
    const stored = decodeDTCs(yield* tryCmd('03', 4000), 3), pending = decodeDTCs(yield* tryCmd('07', 4000), 7), permanent = decodeDTCs(yield* tryCmd('0A', 4000), 10);
    const rd = decodeReadiness(yield* tryCmd('0101', 2500));
    emit({ type: 'codes', vid, at: clock(), stored, pending, permanent, mil: rd?.mil ?? null, dtcCount: rd?.dtcCount ?? null, readiness: rd?.monitors || null });
  }
  function* freezeFrame() {
    const out = {};
    for (const p of ['02', '04', '05', '06', '07', '0B', '0C', '0D', '0F', '11']) {
      const r = yield* tryCmd('02' + p + '00', 2500), msgs = r.replace(/\s/g, '').toUpperCase(), k = msgs.indexOf('42' + p);
      if (k >= 0 && p !== '02') { const n = PIDS[p]?.n || 1, b = []; for (let j = 0; j < n; j++) b.push(parseInt(msgs.substr(k + 6 + j * 2, 2), 16)); if (!b.some(isNaN)) out[PIDS[p]?.name || p] = decode(p, b); }
      if (p === '02' && k >= 0) out.dtc = msgs.substr(k + 6, 4);
    }
    emit({ type: 'freeze', vid, at: clock(), frame: out });
  }
  function* handleQueue() {
    while (queue.length) {
      const q = queue.shift();
      if (q.kind === 'codes') yield* readCodes();
      else if (q.kind === 'clear') { const r = yield* tryCmd('04', 6000); emit({ type: 'cleared', vid, at: clock(), ok: /44/.test(r) }); yield* readCodes(); }
      else if (q.kind === 'freeze') yield* freezeFrame();
      else if (q.kind === 'vehicle') { useVehicle(q.arg, 'chosen'); if (identity) emit({ type: 'learnIdentity', vid: q.arg, identity }); }
      else if (q.kind === 'askDismiss') { if (askOpen) { askOpen = false; emit({ type: 'askVehicle', open: false, dismissed: true }); } }
    }
  }

  function* initElm() {
    try { yield cmd('ATZ', 5000); } catch {}
    yield sleep(700);
    for (const c of ['ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATAT2', 'ATSP0']) { try { yield cmd(c); } catch { yield cmd(c); } }
    const s0 = yield cmd('0100', 12000);
    if (!/41\s*00/i.test(s0)) throw new Error(/UNABLE|ERROR|NO DATA/i.test(s0) ? 'the car does not answer (ignition on?)' : 'unexpected reply: ' + s0);
    SUP = new Set();
    if (addSupported(s0, 1, 0x00, SUP)) { const s1 = yield* tryCmd('0120'); if (addSupported(s1, 1, 0x20, SUP)) { const s2 = yield* tryCmd('0140'); if (addSupported(s2, 1, 0x40, SUP)) { const s3 = yield* tryCmd('0160'); if (addSupported(s3, 1, 0x60, SUP)) { const s4 = yield* tryCmd('0180'); if (addSupported(s4, 1, 0x80, SUP)) { const s5 = yield* tryCmd('01A0'); addSupported(s5, 1, 0xA0, SUP); } } } } }
    const tp = SUP.has('11') ? '11' : SUP.has('45') ? '45' : null;
    // fast cycle: the best air source the car has (MAF > absolute load = the ECU's own air mass > MAP), plus the ECU fuel rate if offered
    FAST = ['0C', '0D', tp, SUP.has('04') ? '04' : null, SUP.has('10') ? '10' : SUP.has('43') ? '43' : SUP.has('0B') ? '0B' : null, SUP.has('5E') ? '5E' : null].filter(Boolean);
    SLOW = HEALTH.filter(p => SUP.has(p) && PIDS[p] && !FAST.includes(p) && p !== '05');   // coolant has its own 3 s slot (overheat alarm)
    if (!SUP.has('10') && SUP.has('0B') && !SLOW.includes('0F')) SLOW.push('0F');
    FUELSRC = (SUP.has('5E') ? 'ECU fuel rate' : SUP.has('10') ? 'MAF' : SUP.has('43') ? 'absolute load' : SUP.has('0B') ? 'MAP estimate' : 'none') + (SUP.has('44') ? ' + λ' : '') + (SUP.has('06') ? ' + trims' : '') + (SUP.has('52') ? ' + ethanol %' : '');
    LOGGED = [...FAST, ...SLOW, ...(SUP.has('05') ? ['05'] : [])];
    mapScale = 1;
    idleMap.length = 0;
    mapEst = false;
    if (SUP.has('0B')) {   // asked even when 4F isn't advertised: some ECUs answer it anyway, the rest say NO DATA
      const m = (yield* tryCmd('014F', 2000)).replace(/\s/g, '').toUpperCase(), k = m.indexOf('414F');
      if (k >= 0) { const D = parseInt(m.substr(k + 10, 2), 16); if (D > 0 && D * 10 > 255) { mapScale = D * 10 / 255; status(`manifold pressure scale from the ECU: ×${mapScale.toFixed(2)}`, 'ok'); } }
      if (mapScale === 1 && vid && store?.get) { const k2 = store.get('mapscale:' + vid, 1); if (k2 > 1) { mapScale = k2; mapEst = true; } }
    }
    // probe: several PIDs in one request (CAN allows up to 6)
    MULTI = 0; try { const r = parse01(yield cmd('01' + FAST.join(''), 3000)); if (FAST.every(p => r[p])) MULTI = FAST.length; } catch {}
    // probe: "expect 1 reply" suffix makes clones answer without waiting for a timeout
    SUFFIX = ''; if (!MULTI) { try { const t0 = now; const r = parse01(yield cmd('010C1', 1500)); if (r['0C'] && now - t0 < 400) SUFFIX = '1'; } catch {} }
    // probe: shortest reply timeout that still answers every time (ATST n = n×4 ms)
    const probe = MULTI ? '01' + FAST.join('') : '010C' + SUFFIX; let best = null;
    for (const st of ['32', '19', '10']) { try { yield cmd('ATST' + st); let ok = 0; const t0 = now; for (let i = 0; i < 6; i++) { const r = parse01(yield cmd(probe, 1500)); if (r['0C']) ok++; } const ms = (now - t0) / 6; if (ok === 6 && (!best || ms < best.ms - 3)) best = { st, ms }; } catch {} }
    try { yield cmd('ATST' + (best ? best.st : '32')); } catch {}
    return { mode: (MULTI ? `${MULTI} PIDs per request` : SUFFIX ? 'single PID, fast' : 'single PID') + (best ? ` · ${best.ms.toFixed(0)} ms/request` : '') };
  }

  // listen mode: RPM read straight off the CAN bus (calibrated once with discoverRpm)
  const rpmFromFrame = (L, b) => { const x = L.kind === 'u8' ? b[L.i] : L.kind === 'be' ? b[L.i] * 256 + b[L.i + 1] : b[L.i + 1] * 256 + b[L.i]; return L.k * x + L.c; };
  const frames = txt => txt.split(/[\r\n]+/).map(l => l.trim()).filter(l => /^[0-9A-F ]{5,}$/i.test(l));

  api.drive = function* drive(linkKind = '') {
    status('initialising…', 'warn');
    const info = yield* initElm(); linkInfo = { kind: linkKind, mode: info.mode, multi: MULTI, suffix: SUFFIX, fast: FAST, slow: SLOW, fuel: FUELSRC };
    status(`${linkKind} · ${info.mode} · fuel from ${FUELSRC}`, 'ok');
    yield* readIdentity();
    yield* readCodes();
    let slowAt = 0, rot = 0, si = 0, repl = 0, replT = now, ectAt = 0;
    for (;;) {
      if (queue.length) yield* handleQueue();
      let pids;
      if (SUP.has('05') && now > ectAt) { pids = ['05']; ectAt = now + 3000; }      // coolant every 3 s, whatever else is polled
      else if (now > slowAt && SLOW.length) {
        if (MULTI) { pids = []; for (let k = 0; k < Math.min(6, SLOW.length); k++) pids.push(SLOW[si++ % SLOW.length]); slowAt = now + 1000; }
        else { pids = [SLOW[si++ % SLOW.length]]; slowAt = now + (SLOW.length > 6 ? 900 : 2500); }
      } else if (MULTI) pids = FAST;
      else { const extra = FAST.slice(2), w = extra.length ? [extra[0], ...extra] : []; pids = ['0C', '0D', '0C']; if (w.length) pids.push(w[rot++ % w.length]); }   // RPM twice per cycle, throttle twice as often as load/airflow
      let got;
      const LC = SET.listen && SET.listenCal;
      if (LC && !pids.some(p => SLOW.includes(p) || p === '05')) {
        yield cmd('ATCRA' + LC.id); const t0 = now; const L = frames(yield { op: 'monitor', ms: 250 }); yield cmd('ATAR');
        const vals = L.map(l => l.split(/\s+/).map(x => parseInt(x, 16))).filter(b => b.length >= 2 && !b.some(isNaN)).map(b => rpmFromFrame(LC, b)).filter(v => v >= 0 && v < 9000);
        if (vals.length) { vals.forEach((v, j) => { RS.t0 = RS.t1; RS.r0 = RS.r1; RS.t1 = t0 + 250 * (j + 1) / vals.length; RS.r1 = v; }); V.rpm = X['0C'] = vals[vals.length - 1]; repl += vals.length; coach.C.listenN = vals.length; }
        const rest = FAST.filter(p => p !== '0C'); got = MULTI && rest.length > 1 ? parse01(yield cmd('01' + rest.join(''), 2000)) : {};
        if (!MULTI) for (const p of rest.slice(0, 2)) Object.assign(got, parse01(yield cmd('01' + p + SUFFIX, 2000)));
        for (const p in got) { setPid(p, got[p]); repl++; }
        if (vals.length || got['0D']) tick();
      } else {
        if (MULTI && pids.length > 1) { got = parse01(yield cmd('01' + pids.join(''), 2000)); for (const p in got) { setPid(p, got[p]); repl++; } if (got['0C'] || got['0D']) tick(); }
        else for (const p of pids) {      // one PID per request: update the coach after every RPM reading, not once per cycle
          const r = parse01(yield cmd('01' + p + SUFFIX, 2000));
          for (const q in r) { setPid(q, r[q]); repl++; }
          if (r['0C']) tick();
          if (queue.length) break;
        }
      }
      if (now - replT > 3000) { const rps = repl / ((now - replT) / 1000); repl = 0; replT = now; status(`${linkKind} · ${LC ? 'listen · ' : ''}${rps.toFixed(rps < 10 ? 1 : 0)} values/s${vehicle ? ' · ' + vehicle.name : ''}`, 'ok'); }
    }
  };

  // one-off: find which CAN message carries RPM (rev the engine while it listens)
  api.discoverRpm = function* discoverRpm(secs = 12) {
    yield cmd('ATS1'); const S = [], F = []; const t0 = now;
    while (now - t0 < secs * 1000) {
      yield cmd('ATH0'); const r = parse01(yield* tryCmd('010C', 1500)); if (r['0C']) { const v = decode('0C', r['0C']); S.push([now, v]); emit({ type: 'discover', rpm: v, t: (now - t0) / 1000 }); }
      yield cmd('ATH1'); const ta = now, L = frames(yield { op: 'monitor', ms: 350 }), tb = now;
      L.forEach((l, i) => { const b = l.split(/\s+/); if (b[0].length !== 3) return; F.push([ta + (tb - ta) * (i + 0.5) / L.length, b[0].toUpperCase(), b.slice(1).map(x => parseInt(x, 16))]); });
    }
    yield cmd('ATH0'); yield cmd('ATS0');
    if (S.length < 8) throw new Error('RPM did not answer');
    const rpmAt = t => { if (t <= S[0][0]) return S[0][1]; for (let i = 1; i < S.length; i++) if (t <= S[i][0]) { const [a, va] = S[i - 1], [b2, vb] = S[i]; return va + (vb - va) * (t - a) / (b2 - a); } return S[S.length - 1][1]; };
    const ys = S.map(x => x[1]), spread = Math.max(...ys) - Math.min(...ys); if (spread < 600) throw new Error('rev the engine more (RPM barely changed)');
    const by = {}; F.forEach(f => (by[f[1]] = by[f[1]] || []).push(f)); let best = null;
    for (const id in by) {
      const fr = by[id]; if (fr.length < 15) continue; const n = Math.min(...fr.map(f => f[2].length));
      const cands = []; for (let i = 0; i < n; i++) cands.push(['u8', i]); for (let i = 0; i + 1 < n; i++) cands.push(['be', i], ['le', i]);
      for (const [kind, i] of cands) {
        const xs = fr.map(f => kind === 'u8' ? f[2][i] : kind === 'be' ? f[2][i] * 256 + f[2][i + 1] : f[2][i + 1] * 256 + f[2][i]), y = fr.map(f => rpmAt(f[0]));
        const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = y.reduce((a, b) => a + b, 0) / y.length; let sxy = 0, sxx = 0, syy = 0; xs.forEach((x, j) => { sxy += (x - mx) * (y[j] - my); sxx += (x - mx) ** 2; syy += (y[j] - my) ** 2; });
        if (!sxx || !syy) continue; const r = sxy / Math.sqrt(sxx * syy), k = sxy / sxx, c = my - k * mx; const uniq = new Set(xs).size; let kk = k, cc = c; for (const nk of [0.125, 0.25, 0.5, 1, 2, 4]) if (Math.abs(k / nk - 1) < 0.04) { kk = nk; cc = my - nk * mx; }
        if (r > 0.97 && k > 0 && (!best || r > best.r + 0.002 || (Math.abs(r - best.r) <= 0.002 && uniq > best.uniq))) best = { id, kind, i, k: +kk.toPrecision(4), c: Math.round(cc), r: +r.toFixed(4), frames: fr.length, uniq };
      }
    }
    if (!best) throw new Error(`no message matched RPM (${Object.keys(by).length} IDs heard${F.length < 30 ? ', very few frames: this adapter may not support listening' : ''})`);
    emit({ type: 'listenCal', cal: best });
    return best;
  };

  api.discover = function* discover(secs = 20) { status('initialising…', 'warn'); yield* initElm(); status('listening…', 'ok'); return yield* api.discoverRpm(secs); };
  api.state = () => lastO;
  api.drainEvents = () => events.splice(0, events.length);
  api.drainCsv = () => { const s = csvOut; csvOut = ''; return s; };
  api.tripInfo = () => ({ start, rows: rows.length, vid, file: start ? tripFileName(start) : null, km: coach.TRIP.km, L: coach.TRIP.L, summary: { ...coach.TRIP, rows: undefined } });
  api.setSettings = s => { Object.assign(SET, s); coach.setOptions({ hillHints: !!SET.hillHints }); HEAT.setLimits(heatLimits(coach.profile.ect, SET)); };
  api.heat = () => HEAT.state(now);
  api.setVehicles = list => { vehicles = list; if (vid) useVehicle(vid, 'refresh', provisional); };
  api.vehicle = () => vid;
  api.learnedGears = () => gearClusters(GH);
  api.coach = coach;
  api.values = () => ({ ...X });
  // end of drive: summary (score, cost, tips) + this car's recent coolant history for the cold-engine check
  api.endTrip = () => {
    coach.hillSave(); const info = api.tripInfo();
    if (start && vid) {
      const mins = (clock() - start) / 60000, hk = 'drivehist:' + vid, hist = store?.get ? store.get(hk, []) : [];
      const car = vehicles.find(v => v.id === vid) || {};
      // cost: the shared fuel prices for the blend the ECU reported on this drive (else the car's usual fuel)
      const T = coach.TRIP, eth = car.trustEcuEth && T.ethN ? ethFromEcu(T.ethSum / T.ethN, car.gasEth) : (car.eth ?? 0), bp = blendPrice(car.prices, eth);
      info.sum = summarize(T, mins, { lug: coach.profile.lug?.rpm, ect: coach.profile.ect, price: isFinite(bp) ? bp : (car.price || 0), history: hist });
      info.sum.eth = eth;
      if (mins > 3 && store?.set) store.set(hk, [...hist, { at: start, mins, maxEct: coach.TRIP.maxEct }].slice(-12));
      info.car = car.name || null;
      if (store?.set && ghN > 50) store.set('gearhist:' + vid, ghMerge(store.get('gearhist:' + vid, {}), GH));
    }
    info.provisional = provisional;
    if (mapScale > 1 && !mapEst) info.mapScale = +mapScale.toFixed(3);   // the ECU's own manifold-pressure factor (PID 4F)
    return info;
  };
  return api;
}

// Host helper for JavaScript transports (browser): runs a generator against a link {write, onText}.
// Returns { stop }. The Android service implements the same loop in Kotlin.
export function pumpJs(gen, link, { onError, nowFn = () => performance.now(), onYield } = {}) {
  let buf = '', waiter = null, mon = null, stopped = false, timer = null;
  link.onText = t => {
    if (mon) { mon.buf += t; if (mon.stopped && mon.buf.includes('>')) mon.done(); return; }
    buf += t; const i = buf.indexOf('>'); if (i >= 0 && waiter) { const r = buf.slice(0, i); buf = buf.slice(i + 1); const w = waiter; waiter = null; w(r); }
  };
  const step = (method, val) => {
    if (stopped) return;
    let res;
    try { onYield?.(); res = gen[method](val); } catch (e) { stopped = true; onError?.(e); return; }
    if (res.done) { stopped = true; onError?.(null, res.value); return; }
    const op = res.value;
    if (op.op === 'sleep') { timer = setTimeout(() => step('next'), op.ms); return; }
    if (op.op === 'cmd') {
      const to = setTimeout(() => { waiter = null; step('throw', new Error('timeout ' + op.c)); }, op.ms);
      waiter = r => { clearTimeout(to); setTimeout(() => step('next', r.replace(/SEARCHING\.\.\./g, '').trim()), 0); };
      Promise.resolve(link.write(op.c + '\r')).catch(e => { clearTimeout(to); waiter = null; step('throw', e); });
      return;
    }
    if (op.op === 'monitor') {
      let fin = false; const m = { buf: '', stopped: false, done: () => { if (fin) return; fin = true; mon = null; buf = ''; step('next', m.buf); } }; mon = m;
      Promise.resolve(link.write('ATMA\r')).then(() => setTimeout(() => { m.stopped = true; Promise.resolve(link.write('\r')).catch(() => {}); setTimeout(m.done, 900); }, op.ms)).catch(() => m.done());
    }
  };
  setTimeout(() => step('next'), 0);
  return { stop() { stopped = true; clearTimeout(timer); waiter = null; } };
}

// Gear speeds (km/h per 1000 rpm) from a histogram of steady speed/rpm ratios: bins are 1.5 % wide in log space.
// Each gear shows up as a peak; peaks closer than 12 % are the same gear.
export function gearClusters(H) {
  const bins = Object.keys(H).map(Number).sort((a, b) => a - b); if (!bins.length) return [];
  const tot = bins.reduce((a, b) => a + H[b], 0), sm = b => (H[b - 1] || 0) * 0.5 + (H[b] || 0) + (H[b + 1] || 0) * 0.5;
  const floor = Math.max(10, tot * 0.04), peaks = [];
  for (let b = bins[0]; b <= bins[bins.length - 1]; b++) { const v = sm(b); if (v >= floor && v >= sm(b - 1) && v > sm(b + 1)) peaks.push(b); }
  const val = b => { let w = 0, s = 0; for (let k = b - 2; k <= b + 2; k++) { const c = H[k] || 0; w += c; s += c * Math.pow(1.015, k); } return s / w; };
  const out = [];
  for (const b of peaks) { const r = val(b); if (out.length && r / out[out.length - 1].r < 1.12) { if (sm(b) > out[out.length - 1].n) out[out.length - 1] = { r, n: sm(b) }; } else out.push({ r, n: sm(b) }); }
  const k = out.map(x => x.r);
  // low gears are often never held steady above 5 km/h; a first gear is almost always under 9 km/h per 1000 rpm,
  // so fill the missing low gears from the step between the lowest two (steps widen ~15 % per gear going down)
  if (k.length >= 2) { let step = k[1] / k[0]; while (k[0] > 9 && k.length < 7) { step *= 1.15; k.unshift(k[0] / step); } }
  return k.map(x => +x.toFixed(2));
}
