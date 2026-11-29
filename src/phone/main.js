// OBD Lab · phone screens (drive coach, recorder, diagnostics, setup).
// In the Android app the drive runs in the background service (same JS core in QuickJS) and this page only
// displays it; in a browser (Chrome on Android) the same session runs here over Web Serial / Web Bluetooth.
/* eslint-disable */
import { Capacitor, registerPlugin } from '@capacitor/core';
import { createSession, pumpJs } from '../core/session.js';
import { createSimLink } from '../core/sim.js';
import { createCoach, normalizeProfile, validProfile, memoryStore } from '../core/coach.js';
import { parseLog, replaySteps } from '../core/replay.js';
import { webConnect, pickSerial, pickBle, webKind } from './weblink.js';
import { store, connectDrive, syncNow, isConnected, importVehicleFile } from '../lab/store-glue.js';
import { gearSpeeds, GENERIC, parseText, makeSession, setGarage } from '../core/analysis.js';
import { rememberIdentity } from '../core/store.js';
import { describeDtc } from '../core/dtc.js';
import { routeTrace, routeId } from '../core/features.js';
import { variantFor } from '../core/learning.js';

const NATIVE = Capacitor.isNativePlatform();
const Obd = registerPlugin('Obd');
const Updater = registerPlugin('Updater');
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const fmt = (x, d = 0) => isFinite(x) ? (+x).toFixed(d) : '–';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let toastT; const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3500); };
const LS = { get: (k, d) => { try { const v = localStorage.getItem('coach.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set: (k, v) => { try { localStorage.setItem('coach.' + k, JSON.stringify(v)); } catch {} } };
const show = id => { $$('.screen').forEach(s => s.hidden = s.id !== id); };
const RPMMAX = 5000;

/* ================= CARS & PROFILES (per car, synced with the computer) ================= */
let CARS = [], CURVID = LS.get('vid', null), PROF = normalizeProfile({ type: 'obd-coach-profile', v: 1, kmh1000: [7, 12.8, 20.3, 27.6, 33.2] });
async function loadCars() {
  const vs = await store.vehicles(); CARS = [];
  const G = {};
  for (const v of vs) {
    const full = { ...JSON.parse(JSON.stringify(GENERIC)), ...v }; G[v.id] = full;
    const kmh1000 = gearSpeeds(full) || v.kmh1000 || [];
    const coach = await store.getDoc(v.id, 'coach'), learning = await store.getDoc(v.id, 'learning');
    const exps = (await store.items(v.id, 'experiments')).filter(e => !e.done);
    CARS.push({ exps, id: v.id, name: v.name, identity: v.identity || { vins: [], fingerprints: [] }, kmh1000, cc: v.cc, ve: v.ve, coach: coach && validProfile({ ...coach, kmh1000: coach.kmh1000 || kmh1000 }) ? { ...coach, kmh1000: coach.kmh1000 || kmh1000 } : null, learning: learning || {} });
  }
  setGarage(G);
  if (!CARS.find(c => c.id === CURVID)) CURVID = CARS[0]?.id || null;
  PROF = profileOf(CURVID);
}
function profileOf(vid) {
  const c = CARS.find(x => x.id === vid);
  if (!c) return PROF;
  const p = c.coach || { type: 'obd-coach-profile', v: 1, kmh1000: c.kmh1000 };
  return normalizeProfile({ ...p, vehicle: c.name });
}
// A/B experiment: each drive uses the next variant's shift floors (runs on the experiment's route are counted)
function experimentFor(c) { const e = c.exps?.[0]; if (!e) return null; const v = variantFor(e, (e.runs || []).length + (LS.get('expTick.' + e.id, 0))); return { id: e.id, variant: v.name, floor: v.floor }; }
function withVariant(c) { const x = experimentFor(c); if (!x || !c.coach && !c.kmh1000) return c.coach; const base = c.coach || { type: 'obd-coach-profile', v: 1, kmh1000: c.kmh1000 }; return { ...base, floor: { ...(base.floor || {}), ...x.floor }, experiment: x }; }
const sessionConfig = () => ({
  vehicles: CARS.map(c => ({ id: c.id, name: c.name, identity: c.identity, kmh1000: c.kmh1000, cc: c.cc, ve: c.ve, coach: withVariant(c) })),
  learned: Object.fromEntries(CARS.map(c => [c.id, c.learning || {}])),
  settings: { listen: !!SET.listen, listenCal: LS.get('listen', null), gps: SET.gps, hillHints: !!SET.hillHints },
});
async function pushConfig() { if (NATIVE) await Obd.setConfig({ config: sessionConfig() }); }

/* ================= SHIFT SHEET & PROFILE SCREEN ================= */
function sheetRows() { const c = createCoach({ profile: PROF, store: memoryStore() }); return c.sheetRows(); }
function renderSheet(el) {
  const R = sheetRows();
  el.innerHTML = `<table><thead><tr><th>Shift</th><th>gentle</th><th>medium</th><th>heavy</th></tr></thead><tbody>${R.map(r => `<tr><td><b>${r.g}→${r.g + 1}</b></td>${['light', 'med', 'heavy'].map(b => `<td>${Math.round(r[b].spd)} km/h<br><span class="muted">${Math.round(r[b].rpm / 50) * 50} rpm</span></td>`).join('')}</tr>`).join('')}</tbody></table>
 <p class="muted" style="margin:8px 0 0">Downshift when below ${PROF.lug.rpm} rpm with the pedal down.${Object.keys(PROF.cross || {}).length ? ' Gentle upshifts also wait for the speed your logs found cheapest in the next gear.' : ''}</p>`;
}
function renderProf() {
  $('#profCar').textContent = PROF.vehicle || 'this car';
  $('#fLight').value = PROF.floor.light; $('#fMed').value = PROF.floor.med; $('#fHeavy').value = PROF.floor.heavy; $('#fLug').value = PROF.lug.rpm;
  $('#profInfo').innerHTML = `<b>${esc(PROF.vehicle || '')}</b><div class="small muted">${PROF.made ? `From OBD Lab ${new Date(PROF.made).toLocaleString()}${PROF.logs ? ` · learned from ${PROF.logs} log${PROF.logs > 1 ? 's' : ''}` : ''}.` : 'Built from the gear ratios (open OBD Lab on the computer to learn from your logs).'}<br>Gears (km/h per 1000 rpm): ${PROF.kmh1000.map(x => fmt(x, 1)).join(' · ')}<br>Fuel: ${esc(PROF.fuel.label || '')} (AFR ${PROF.fuel.afr})${Object.keys(PROF.yourShiftRpm || {}).length ? '<br>Your usual upshift rpm: ' + Object.entries(PROF.yourShiftRpm).map(([g, r]) => `${g}→${+g + 1} ${r}`).join(' · ') : ''}</div>`;
}
async function saveProfile(P) {
  if (!CURVID) { toast('Add your cars first (sync with Google Drive).'); return; }
  const old = await store.getDoc(CURVID, 'coach') || {}, doc = { ...old, ...P, phoneEdited: Date.now() };
  if (!old.phoneEdited && old.floor) doc.labFloor = old.floor;
  delete doc.vehicle; await store.putDoc(CURVID, 'coach', doc);
  await loadCars(); await pushConfig(); renderHome();
}
function importText(t) { try { const P = JSON.parse(t.trim()); if (!validProfile(P)) throw new Error('not a coach profile'); saveProfile(P); toast('Profile loaded: ' + (P.vehicle || '')); return true; } catch (e) { toast('Could not read that profile (' + e.message + ').'); return false; } }
$('#btnProf').onclick = () => { renderProf(); show('prof'); };
$('#btnProfBack').onclick = () => { renderHome(); show('home'); };
$('#btnProfPaste').onclick = async () => { try { const t = await navigator.clipboard.readText(); $('#profText').value = t; importText(t); } catch { toast('Clipboard blocked: long-press the box and paste instead.'); } };
let scanStream = null;
async function stopScan() { scanStream?.getTracks().forEach(t => t.stop()); scanStream = null; $('#scanBox').hidden = true; $('#btnScan').textContent = 'Scan QR code'; }
$('#btnScan').onclick = async () => {
  if (scanStream) { stopScan(); return; }
  if (!('BarcodeDetector' in window)) { toast('This phone cannot read QR codes here: use Paste or Load file.'); return; }
  try {
    const det = new BarcodeDetector({ formats: ['qr_code'] }); scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); const v = $('#scanVid'); v.srcObject = scanStream; await v.play(); $('#scanBox').hidden = false; $('#btnScan').textContent = 'Stop scanning';
    const tick = async () => { if (!scanStream) return; try { const r = await det.detect(v); const hit = r.find(x => x.rawValue && x.rawValue.includes('obd-coach-profile')); if (hit) { stopScan(); importText(hit.rawValue); return; } } catch {} setTimeout(tick, 250); }; tick();
  } catch (e) { stopScan(); toast('Camera unavailable: ' + (e.message || e.name)); }
};
$('#btnProfBack').addEventListener('click', stopScan);
$('#btnProfApply').onclick = () => importText($('#profText').value);
$('#profFile').onchange = async e => { const f = e.target.files[0]; if (f) importText(await f.text()); e.target.value = ''; };
$('#btnProfReset').onclick = async () => { if (!CURVID) return; const d = await store.getDoc(CURVID, 'coach'); if (d?.phoneEdited) { delete d.phoneEdited; d.floor = d.labFloor || d.floor; await store.putDoc(CURVID, 'coach', d); } await syncSafe(); await loadCars(); renderProf(); toast('Using the profile from OBD Lab.'); };
for (const [id, fn] of [['fLight', (P, v) => P.floor.light = v], ['fMed', (P, v) => P.floor.med = v], ['fHeavy', (P, v) => P.floor.heavy = v], ['fLug', (P, v) => P.lug.rpm = v]])
  $('#' + id).onchange = e => { const v = +e.target.value; if (v > 0) { const P = JSON.parse(JSON.stringify(PROF)); fn(P, v); saveProfile({ floor: P.floor, lug: P.lug }); } };

/* ================= SETTINGS ================= */
const SET = Object.assign({ night: 'auto', gps: true, sound: 'tone', hillHints: false, auto: true, listen: false }, LS.get('settings', {}));
$('#setNight').value = SET.night; $('#setGps').checked = SET.gps; $('#setSound').value = SET.sound; $('#setHills').checked = SET.hillHints; $('#setAuto').checked = SET.auto;
const saveSet = () => { SET.night = $('#setNight').value; SET.gps = $('#setGps').checked; SET.sound = $('#setSound').value; SET.hillHints = $('#setHills').checked; if (NATIVE) Obd.setSound({ mode: SET.sound }); SET.auto = $('#setAuto').checked; LS.set('settings', SET); applyNight(); pushConfig(); };
['#setNight', '#setGps', '#setSound', '#setHills', '#setAuto'].forEach(s => $(s).onchange = saveSet);
$('#btnTestSound').onclick = () => { if (NATIVE) Obd.testSound({ mode: SET.sound === 'off' ? 'tone' : SET.sound, up: true, to: 3 }); else cueSound('up', 3, true); };
function applyNight() { const h = new Date().getHours(); document.body.classList.toggle('night', SET.night === 'on' || (SET.night === 'auto' && (h >= 19 || h < 6))); }
applyNight(); setInterval(applyNight, 60000);
$('#setBubble').onchange = async e => {
  if (!NATIVE) return;
  if (e.target.checked) { const s = await Obd.status(); if (!s.overlay) { toast('Allow “display over other apps” for OBD Lab, then come back.'); await Obd.requestOverlay(); e.target.checked = false; return; } }
  await Obd.setBubble({ on: e.target.checked }); toast(e.target.checked ? 'The floating coach appears on the next drive.' : 'Floating coach off.');
};

/* ================= DRIVE SCREEN ================= */
let CUR = null, RS = { t0: 0, r0: NaN, t1: 0, r1: NaN, shown: 0, tLocal: 0 }, lastPromptKey = '';
const ORD = ['', 'primeira', 'segunda', 'terceira', 'quarta', 'quinta', 'sexta'];
let lastCueAt = 0;
function cueSound(dir, to, force) {
  if (!force && (SET.sound === 'off' || Date.now() - lastCueAt < 2500)) return; lastCueAt = Date.now();
  if (SET.sound === 'voice' && 'speechSynthesis' in window) { const u = new SpeechSynthesisUtterance((dir === 'up' ? 'Sobe, ' : 'Reduz, ') + (ORD[to] || '')); u.lang = 'pt-BR'; u.rate = 1.15; speechSynthesis.cancel(); speechSynthesis.speak(u); return; }
  try { AC = AC || new AudioContext(); const t0 = AC.currentTime, f = dir === 'up' ? [660, 990] : [990, 660];
    f.forEach((fr, i) => { const o = AC.createOscillator(), gn = AC.createGain(), st = t0 + i * 0.17; o.frequency.value = fr; gn.gain.setValueAtTime(0, st); gn.gain.linearRampToValueAtTime(0.12, st + 0.012); gn.gain.setValueAtTime(0.12, st + 0.118); gn.gain.linearRampToValueAtTime(0, st + 0.13); o.connect(gn).connect(AC.destination); o.start(st); o.stop(st + 0.14); });
  } catch {}
}
let AC = null; function beep(dir) { try { AC = AC || new AudioContext(); const o = AC.createOscillator(), gn = AC.createGain(); o.frequency.value = dir === 'up' ? 880 : 440; gn.gain.value = 0.08; o.connect(gn).connect(AC.destination); o.start(); o.stop(AC.currentTime + 0.12); } catch {} }
function renderDrive(o) {
  CUR = o; const V = o.V || {}, P = o.P, g = o.g;
  $('#gear').textContent = g || (V.spd > 3 ? 'N' : '–'); $('#gear').className = g ? '' : 'none';
  $('#aUp').classList.toggle('on', P?.dir === 'up'); $('#aDown').classList.toggle('on', P?.dir === 'down');
  $('#aUpT').textContent = P?.dir === 'up' ? P.to : ''; $('#aDownT').textContent = P?.dir === 'down' ? P.to : '';
  const d = $('#drive'); d.classList.toggle('glow-up', P?.dir === 'up'); d.classList.toggle('glow-down', P?.dir === 'down');
  const key = P ? P.dir + P.to : '';
  if (key !== lastPromptKey) {
    if (key && !REPLAY && (!NATIVE || WEB)) cueSound(P.dir, P.to);     // in the app the background service plays it
    floodCue(P, g, lastPromptKey);
  }
  lastPromptKey = key;
  const pct = x => clamp(x / RPMMAX * 100, 0, 100) + '%';
  $('#rbLow').style.left = '0'; $('#rbLow').style.width = g ? pct(o.lo) : '0';
  if (g) { const lo = o.lo, hi = o.hi; $('#rbBand').style.left = pct(lo); $('#rbBand').style.width = `calc(${pct(Math.min(hi, RPMMAX))} - ${pct(lo)})`; } else $('#rbBand').style.width = '0';
  $('#rpmNum').textContent = isFinite(V.rpm) ? Math.round(V.rpm / 10) * 10 + ' rpm' : '– rpm';
  $('#bCut').classList.toggle('on', !!o.cut); $('#bNeutral').classList.toggle('on', !!o.showNeutral); $('#bLug').classList.toggle('on', o.lug && !P);
  $('#sSpd').textContent = fmt(V.spd, 0); $('#sKml').textContent = o.kml >= 60 ? '∞' : fmt(o.kml, 1);
  $('#sTrip').textContent = o.L > 0.005 && o.km > 0.05 ? fmt(o.km / o.L, 1) : '–';
  const e = $('#sEct'); e.textContent = fmt(V.ect, 0); const er = o.ectRange || [88, 105], mins = ((o.wall || Date.now()) - (o.tripStart || Date.now())) / 60000;
  e.className = V.ect < 70 ? (mins > 15 ? 'warnc' : 'cold') : V.ect < er[0] - 8 && mins > 15 ? 'warnc' : '';
  HOT = V.ect > er[1] + 3 ? HOT + 1 : 0; $('#bHot').classList.toggle('on', HOT > 10);
  $('#bLift').classList.toggle('on', o.lift && !P); $('#bEb').classList.toggle('on', o.ebrake && !P);
  const hb = $('#bHill'); hb.classList.toggle('on', !!o.ahead && !P && !o.lift); if (o.ahead) hb.textContent = o.ahead.up ? `HILL ↗ ${Math.round(o.ahead.pct)}%${o.ahead.use ? ` · ${o.ahead.use}ª` : ''}` : `DOWNHILL ↘ ${Math.round(-o.ahead.pct)}% · lift early`;
  $('#grade').textContent = o.grSrc ? `${o.G > 1 ? '↗' : o.G < -1 ? '↘' : '→'} ${Math.abs(o.G).toFixed(0)}%${o.grSrc === 'gps' ? ' (gps)' : ''}` : 'road: learning…';
  // new coaching features
  const f = o.f || {};
  const bs = $('#bStop'); bs.classList.toggle('on', !!f.stopAhead && !P); if (f.stopAhead) bs.textContent = `STOP IN ${Math.round(f.stopAhead.dist)} m · LIFT`;
  const bi = $('#bIdle'); bi.classList.toggle('on', f.idleSecs > 20); if (f.idleSecs > 20) bi.textContent = f.idleSecs > 60 ? `IDLE ${Math.round(f.idleSecs)} s · switch off?` : `IDLE ${Math.round(f.idleSecs)} s`;
  const be = $('#bEco'); be.classList.toggle('on', !!f.eco && !P && !o.cut); if (f.eco) be.textContent = `ECO ${f.eco.lo}–${f.eco.hi} km/h`;
  const bw = $('#bWarm'); bw.classList.toggle('on', !!f.warmup); if (f.warmup) bw.textContent = f.warmup.over ? `WARM-UP · keep < ${f.warmup.rpmCap}` : 'WARM-UP · gentle';
  const bg = $('#bGhost'); bg.classList.toggle('on', !!f.ghost && !P); if (f.ghost) bg.textContent = `BEST RUN ${f.ghost.pct > 0 ? '+' : ''}${fmt(f.ghost.pct, 0)}% fuel`;
  $('#bAc').classList.toggle('on', !!f.ac);
  if (o.rs && o.rs.t1 !== RS.t1) { RS.t0 = o.rs.t0; RS.r0 = o.rs.r0; RS.t1 = o.rs.t1; RS.r1 = o.rs.r1; RS.tLocal = performance.now(); }
  document.body.classList.toggle('moving', V.spd > 5 && !REPLAY);
}
let HOT = 0;
// full-screen shift cue: floods until the shift is done (or 4 s), then a short ✓ if the shift was the one asked for
let floodT = 0;
function floodCue(P, g, prevKey) {
  const f = $('#flood'); clearTimeout(floodT);
  if (P) { f.className = 'on ' + P.dir; f.querySelector('.fa').textContent = P.dir === 'up' ? '▲' : '▼'; f.querySelector('.ft').textContent = P.to; floodT = setTimeout(() => { f.className = ''; }, 4000); return; }
  const want = prevKey && +prevKey.replace(/\D/g, '');
  if (want && g === want) { f.className = 'on done'; f.querySelector('.fa').textContent = '✓'; f.querySelector('.ft').textContent = ''; floodT = setTimeout(() => { f.className = ''; }, 600); }
  else f.className = '';
}
// smooth RPM needle: extrapolate the trend between samples (max one sample interval), then ease
function needleFrame() {
  if (DRIVING && isFinite(RS.r1)) {
    const dt = RS.t1 - RS.t0; let target = RS.r1;
    if (isFinite(RS.r0) && dt > 20 && dt < 1500) { const slope = (RS.r1 - RS.r0) / dt; target = RS.r1 + slope * Math.min(performance.now() - RS.tLocal, dt); }
    target = clamp(target, 0, 7000); RS.shown += (target - RS.shown) * 0.35; $('#rbNeedle').style.left = clamp(RS.shown / RPMMAX * 100, 0, 100) + '%';
  }
  requestAnimationFrame(needleFrame);
}
requestAnimationFrame(needleFrame);
const status = (t, c = '') => { $('#status').textContent = t; $('#status').className = 'pill ' + c; };

/* ================= RUNNING A DRIVE ================= */
let DRIVING = false, REPLAY = null, WEB = null, wake = null;
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch {} }
function handleEvent(e) {
  if (e.type === 'status') status(e.text, e.level === 'bad' ? 'bad' : e.level === 'warn' ? 'warn' : 'ok');
  else if (e.type === 'vehicle') { CURVID = e.vid; LS.set('vid', e.vid); PROF = profileOf(e.vid); toast(`${e.name} (${e.why})`); renderCarSel(); }
  else if (e.type === 'stopped' && DRIVING && !REPLAY) finishNativeDrive();
  if (['identity', 'learnIdentity', 'codes', 'cleared', 'freeze', 'listenCal'].includes(e.type) && !WEB?.demo) storeEvent(e);
}
// events the drive produced → per-car store (synced with the computer)
async function storeEvent(e) {
  try {
    if (e.type === 'identity') { LS.set('lastIdentity', { ...e, at: Date.now() }); renderVinfo(); }
    if (e.type === 'learnIdentity') { const v = await store.vehicle(e.vid); if (v) { v.identity = rememberIdentity(v.identity, e.identity); await store.saveVehicle(v); } }
    if (e.type === 'codes' && e.vid) { await store.addItem(e.vid, 'codes', { at: e.at, stored: e.stored, pending: e.pending, permanent: e.permanent, mil: e.mil, readiness: e.readiness }); renderCodes(); }
    if (e.type === 'cleared' && e.vid) { await store.addItem(e.vid, 'codes', { at: e.at, cleared: true, ok: e.ok, stored: [], pending: [] }); toast(e.ok ? 'Codes cleared.' : 'The car did not confirm the clear.'); }
    if (e.type === 'freeze' && e.vid) { await store.addItem(e.vid, 'codes', { at: e.at, freeze: e.frame, stored: [], pending: [] }); toast('Freeze frame saved: ' + Object.entries(e.frame).slice(0, 4).map(([k, v]) => `${k} ${typeof v === 'number' ? fmt(v, 1) : v}`).join(' · ')); }
    if (e.type === 'listenCal') { LS.set('listen', e.cal); SET.listen = true; LS.set('settings', SET); lsInfo(); }
  } catch (err) { console.warn(err); }
}

async function startDrive(kind) {
  if (DRIVING) return;
  if (!CARS.length && kind !== 'demo') { toast('First add your cars: connect Google Drive (cars set up on the computer come from there).'); return; }
  show('drive'); status('connecting…', 'warn'); DRIVING = true; keepAwake();
  if (NATIVE && kind !== 'demo') {
    const s = await Obd.status();
    if (!s.adapter) { DRIVING = false; show('home'); toast('Choose your adapter first.'); return; }
    await pushConfig();
    try { await Obd.start({ mode: 'drive' }); } catch (e) { DRIVING = false; show('home'); toast(e.message); }
    return;
  }
  // browser (or demo): run the session on this page
  const demo = kind === 'demo';
  const cfg = sessionConfig(), demoCar = cfg.vehicles.find(v => v.id === CURVID) || { id: 'demo', name: 'Demo car', kmh1000: PROF.kmh1000 };
  const sess = createSession({ ...cfg, vehicles: demo ? [demoCar] : cfg.vehicles, store: demo ? memoryStore() : localKv, simulated: demo });
  let link;
  try { link = demo ? createSimLink({ kmh1000: () => PROF.kmh1000, onMotion: (x, y, z, t) => sess.motion(x, y, z, t), onGps: g => sess.gps(g) }) : await webConnect(kind); }
  catch (e) { DRIVING = false; show('home'); toast(e.message); return; }
  if (!demo && SET.gps && navigator.geolocation) WEBGPS = navigator.geolocation.watchPosition(p => sess.gps({ ...p.coords, latitude: p.coords.latitude, longitude: p.coords.longitude, altitude: p.coords.altitude, altitudeAccuracy: p.coords.altitudeAccuracy, heading: p.coords.heading, speed: p.coords.speed, accuracy: p.coords.accuracy }), () => {}, { enableHighAccuracy: true, maximumAge: 1000 });
  if (!demo) addEventListener('devicemotion', onMotion);
  function onMotion(e) { const a = e.accelerationIncludingGravity; if (a) sess.motion(a.x, a.y, a.z, performance.now()); }
  const csv = [];
  const pump = pumpJs(sess.drive(demo ? 'demo' : link.kind), link, {
    onYield: () => { sess.setNow(performance.now()); },
    onError: (e) => { if (e && DRIVING) { status(e.message, 'bad'); toast(e.message); } },
  });
  const timer = setInterval(() => { const st = sess.state(); if (st) renderDrive(st); for (const e of sess.drainEvents()) handleEvent(e); const c = sess.drainCsv(); if (c) csv.push(c); }, 120);
  WEB = { sess, link, csv, demo, stop: async () => { pump.stop(); clearInterval(timer); removeEventListener('devicemotion', onMotion); if (WEBGPS != null) navigator.geolocation.clearWatch(WEBGPS); WEBGPS = null; try { await link.close?.(); } catch {} } };
}
let WEBGPS = null;
const localKv = { get: (k, d) => LS.get('kv.' + k, d), set: (k, v) => LS.set('kv.' + k, v) };

async function endDrive() {
  if (REPLAY) { REPLAY.stop = true; return; }
  if (NATIVE && !WEB) { await Obd.stop(); return; }    // the service reports 'stopped', then finishNativeDrive
  if (!WEB) { DRIVING = false; show('home'); return; }
  const W = WEB; WEB = null; DRIVING = false; await W.stop(); try { await wake?.release(); } catch {} wake = null;
  const info = W.sess.endTrip(); W.csv.push(W.sess.drainCsv()); for (const e of W.sess.drainEvents()) handleEvent(e);
  const text = W.csv.join('');
  if (!W.demo && info.rows >= 25 && info.vid) await saveTrip(info.vid, info.file, text, info);
  openSummary(info.summary, (Date.now() - (info.start || Date.now())) / 60000, { vid: info.vid, file: info.file, text, demo: W.demo });
}
async function finishNativeDrive() {
  DRIVING = false; try { await wake?.release(); } catch {} wake = null;
  const imported = await importNativeTrips();
  const last = imported[0];
  if (last) openSummary(last.meta.summary, (Date.now() - last.meta.start) / 60000, { vid: last.meta.vid, file: last.file });
  else { renderHome(); show('home'); }
}
async function saveTrip(vid, file, text, info) {
  const P = parseText(text), S = makeSession(file.replace(/\.csv$/, ''), P.format, P.sigs, { vid });
  await store.addLog(vid, file, text, { start: info.start, durationMin: S.duration / 60, km: info.km, kml: info.L > 0.01 ? info.km / info.L : null, source: 'phone' });
  const car = CARS.find(c => c.id === vid), x = car && experimentFor(car);
  if (x) {
    LS.set('expTick.' + x.id, LS.get('expTick.' + x.id, 0) + 1);
    const tr = routeTrace(S), e = car.exps[0];
    if (tr && routeId(tr) === e.route && isFinite(tr.kml)) { await store.addItem(vid, 'experiments', { ...e, runs: [...(e.runs || []), { variant: x.variant, km: tr.km, kml: tr.kml, at: info.start }] }); toast(`Experiment run recorded: variant ${x.variant}, ${fmt(tr.kml, 1)} km/L.`); }
    await loadCars(); await pushConfig();
  }
  syncSafe();
}
// finished drives recorded by the background service → per-car logs (then uploaded)
async function importNativeTrips() {
  if (!NATIVE) return [];
  const out = [];
  const ev = await Obd.takeEvents(); for (const e of ev.events || []) await storeEvent(e);
  const { trips } = await Obd.trips();
  for (const t of trips) {
    if (!t.finished) continue;
    try {
      const vid = t.meta?.vid || CURVID;
      if (vid) { const { text } = await Obd.readTrip({ file: t.file }); await saveTrip(vid, t.file, text, t.meta); }
      await Obd.deleteTrip({ file: t.file }); out.push(t);
    } catch (e) { console.warn('trip import', e); }
  }
  return out;
}
async function syncSafe() { if (!isConnected()) { try { await connectDrive(false); } catch { return; } } try { await syncNow(); } catch (e) { console.warn(e); } }

/* ================= SUMMARY ================= */
let SUMT = null;
function openSummary(T, mins, ctx = {}) {
  SUMT = { T, ctx };
  if (!T) { renderHome(); show('home'); return; }
  $('#sumWhen').textContent = `${new Date(T.start || Date.now()).toLocaleString()} · ${fmt(mins, 0)} min · ${CARS.find(c => c.id === ctx.vid)?.name || T.vehicle || ''}`;
  $('#sumReplay').hidden = !ctx.replay; if (ctx.replay) $('#sumReplay').textContent = `Replay of ${ctx.replay}: what the coach would have shown on that drive. Prompt counts are approximate: Torque logs update each value only every few seconds. “Prompts followed” = you changed gear that way within 8 s anyway.`;
  const pc = (a, b) => b > 5 ? fmt(a / b * 100, 0) + ' %' : '–';
  const fo = T.followed || { up: 0, down: 0 }, pr = T.prompts || { up: 0, down: 0 };
  const cells = [[fmt(T.km, 1) + ' km', 'distance'], [T.L > 0.01 ? fmt(T.km / T.L, 1) + ' km/L' : '–', 'average (estimated)'], [pc(T.greenT, T.inGearT), 'time in the green band'],
    [`${fo.up + fo.down} / ${pr.up + pr.down}`, 'prompts followed'], [fmt(T.cutT, 0) + ' s', 'coasting with fuel cut'], [fmt(T.neutralT, 0) + ' s', 'rolling in neutral'],
    [fmt(T.idleT / 60, 1) + ' min', `idling (${fmt(T.idleL * 1000, 0)} mL)`], [T.maxEct > -99 ? fmt(T.maxEct, 0) + ' °C' : '–', 'max coolant']];
  const gk = T.gradeKm || {}, kl = o => o && o.L > 0.005 && o.km > 0.1 ? fmt(o.km / o.L, 1) + ' km/L' : '–'; if (gk.up || gk.down) cells.push([kl(gk.up), `climbing (${fmt(gk.up?.km || 0, 1)} km)`], [kl(gk.down), `descending (${fmt(gk.down?.km || 0, 1)} km)`]);
  $('#sumGrid').innerHTML = cells.map(([v, l]) => `<div class="card"><div class="big-n" style="font-size:24px">${v}</div><div class="small muted">${l}</div></div>`).join('');
  const tips = [];
  if (pr.up >= 3 && fo.up / pr.up < 0.5) tips.push('Most upshift prompts were not followed. Try changing up as soon as the ▲ appears: small engines are cheapest at low rpm with firm throttle.');
  if (T.neutralT > 20) tips.push(`You rolled ${fmt(T.neutralT, 0)} s in neutral or with the clutch down. Stay in gear when slowing: above ~1,200 rpm the fuel is cut completely.`);
  if (T.idleT > 180) tips.push(`${fmt(T.idleT / 60, 1)} min of idling burned about ${fmt(T.idleL * 1000, 0)} mL for 0 km.`);
  if (T.lugT > 15) tips.push(`${fmt(T.lugT, 0)} s lugging below ${PROF.lug.rpm} rpm with the pedal down. Change down one gear instead.`);
  const er = PROF.ect || [88, 105]; if (mins > 12 && T.maxEct > -99 && T.maxEct < er[0] - 5) tips.push(`Coolant never reached ${er[0]} °C (max ${fmt(T.maxEct, 0)} °C). The engine stays in warm-up mode and uses more fuel: check the thermostat / coolant sensor.`);
  if (!tips.length) tips.push('Nice drive: nothing stood out. Open OBD Lab on the computer to keep refining your shift points.');
  $('#sumTips').innerHTML = '<b>What to work on</b>' + tips.map(t => `<div class="small">• ${t}</div>`).join('');
  $('#btnShare').hidden = !!ctx.demo || !!ctx.replay;
  show('sum');
}
$('#btnShare').onclick = async () => { $('#btnShare').disabled = true; try { await connectDrive(true); await syncNow(); toast('Synced with Google Drive.'); } catch (e) { toast('Sync failed: ' + (e.message || e)); } $('#btnShare').disabled = false; };
$('#btnSave').onclick = async () => {
  const c = SUMT?.ctx; if (!c) return; let text = c.text;
  if (!text && c.vid && c.file) text = await store.logText(c.vid, c.file);
  if (!text) { toast('Nothing to save for this drive.'); return; }
  const name = c.file || 'obd-drive.csv', f = new File([text], name, { type: 'text/csv' });
  if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
};
$('#btnSumDone').onclick = () => { renderHome(); show('home'); };

/* ================= REPLAY (what the coach would have said on a recorded log) ================= */
async function startReplay(file) {
  let L; try { L = parseLog(await file.text()); } catch (e) { toast('Cannot replay this file: ' + e.message); return; }
  const speed = +$('#replaySpeed').value || 5, coach = createCoach({ profile: PROF, store: memoryStore(), simulatedMotion: true });
  REPLAY = { name: file.name.replace(/\.csv$/i, ''), stop: false }; DRIVING = true; show('drive'); keepAwake();
  const fmtT = x => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`; let first = true;
  for (const st of replaySteps(coach, L, { tick: 100 })) {
    if (REPLAY.stop) break;
    if (first) { first = false; if (!st.useAcc) toast(`Speed updates every ~${(st.medGap / 1000).toFixed(1)} s in this log: road grade from GPS altitude only.`); }
    const T = coach.TRIP, o = st.o, V = coach.V;
    RS.t0 = RS.t1; RS.r0 = RS.r1; RS.t1 = st.vt; RS.r1 = V.rpm; RS.tLocal = performance.now();
    renderDrive({ ...o, V: { ...V }, P: coach.C.prompt, grSrc: coach.GR.src, km: T.km, L: T.L, tripStart: T.start, ectRange: coach.profile.ect, wall: L.t0 + st.vt, f: {} });
    if (st.vt % 1000 < 100) status(`replay ${speed}× · ${fmtT(st.vt / 1000)} / ${fmtT(st.duration)}`, 'ok');
    await new Promise(r => setTimeout(r, 100 / speed));
  }
  const T = coach.TRIP, mins = T.rows.length ? (T.rows[T.rows.length - 1][0] - T.start) / 60000 : 0;
  DRIVING = false; try { await wake?.release(); } catch {} const name = REPLAY.name; REPLAY = null;
  openSummary(T, mins, { replay: name, demo: true });
}
$('#replayFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) startReplay(f); };

/* ================= LISTEN MODE DISCOVERY ================= */
function lsInfo() { const L = LS.get('listen', null); $('#lsInfo').innerHTML = L ? `Found: ID <b>${L.id}</b>, ${L.kind === 'u8' ? 'byte' : 'bytes'} ${L.i}${L.kind === 'u8' ? '' : '–' + (L.i + 1)} × ${L.k}${L.c ? ` ${L.c > 0 ? '+' : '−'} ${Math.abs(L.c)}` : ''} (match ${L.r}).` : '<span class="muted">Not found yet.</span>'; $('#setListen').disabled = !L; $('#setListen').checked = !!(L && SET.listen); }
$('#setListen').onchange = e => { SET.listen = e.target.checked; LS.set('settings', SET); pushConfig(); };
$('#btnDisc').onclick = () => show('disc');
$('#btnDiscBack').onclick = () => { lsInfo(); show('home'); };
$('#btnDiscGo').onclick = async () => {
  $('#btnDiscGo').disabled = true; $('#discStat').textContent = 'Connecting…';
  const done = (ok, msg) => { $('#discStat').innerHTML = ok ? `<b style="color:var(--up)">Found it.</b> ${msg} Listen mode is on for the next drive.` : `<b style="color:var(--bad)">Not found:</b> ${esc(msg)}`; $('#btnDiscGo').disabled = false; };
  if (NATIVE) {
    const h1 = await Obd.addListener('event', e => {
      if (e.type === 'discover') { $('#discRpm').textContent = Math.round(e.rpm) + ' rpm'; $('#discStat').textContent = `Listening… ${Math.max(0, 20 - e.t).toFixed(0)} s left. Rev between idle and ~3,000 rpm.`; }
      if (e.type === 'listenCal') { storeEvent(e); done(true, `ID ${e.cal.id} (${e.cal.frames} frames, match ${e.cal.r}).`); h1.remove(); }
      if (e.type === 'status' && e.level === 'bad') { done(false, e.text); }
      if (e.type === 'stopped') h1.remove();
    });
    await pushConfig(); await Obd.setConfig({ config: { ...sessionConfig(), discoverSecs: 20 } });
    try { await Obd.start({ mode: 'discover' }); } catch (e) { done(false, e.message); }
    return;
  }
  const k = webKind(); if (!k) { done(false, 'choose your adapter first'); return; }
  let link; try { link = await webConnect(k); } catch (e) { done(false, e.message); return; }
  const sess = createSession({ store: localKv });
  const gen = sess.discover(20);
  const t = setInterval(() => { for (const e of sess.drainEvents()) { if (e.type === 'discover') { $('#discRpm').textContent = Math.round(e.rpm) + ' rpm'; $('#discStat').textContent = `Listening… ${Math.max(0, 20 - e.t).toFixed(0)} s left. Rev between idle and ~3,000 rpm.`; } if (e.type === 'listenCal') storeEvent(e); } }, 200);
  pumpJs(gen, link, { onYield: () => sess.setNow(performance.now()), onError: (e, best) => { clearInterval(t); for (const ev of sess.drainEvents()) if (ev.type === 'listenCal') storeEvent(ev); link.close?.(); if (e) done(false, e.message); else done(true, `ID ${best.id} (${best.frames} frames, match ${best.r}).`); } });
};

/* ================= DIAGNOSTICS ================= */
async function renderCodes() {
  if (!CURVID) return;
  const items = (await store.items(CURVID, 'codes')).sort((a, b) => b.at - a.at), last = items.find(x => !x.freeze && !x.cleared) || items[0];
  if (!last) { $('#milPill').textContent = '–'; return; }
  const codes = [...(last.stored || []).map(c => [c, 'stored']), ...(last.pending || []).map(c => [c, 'pending']), ...(last.permanent || []).map(c => [c, 'permanent'])];
  $('#milPill').textContent = last.mil ? 'check-engine ON' : codes.length ? codes.length + ' code' + (codes.length > 1 ? 's' : '') : 'no codes'; $('#milPill').className = 'pill ' + (last.mil ? 'bad' : codes.length ? 'warn' : 'ok');
  const rd = last.readiness ? `<div style="margin-top:6px">Readiness: ${last.readiness.map(m => `${m.complete ? '✓' : '…'} ${esc(m.name)}`).join(' · ')}</div>` : '';
  $('#codesBox').innerHTML = `<div>Last read ${new Date(last.at).toLocaleString()}</div>` + (codes.length ? codes.map(([c, k]) => `<div><span class="code">${c}</span> <span class="pill">${k}</span> ${esc(describeDtc(c))}</div>`).join('') : '<div>No trouble codes.</div>') + rd;
}
async function liveRequest(kind) {
  if (NATIVE) { try { await Obd.request({ kind }); toast('Asked the car…'); } catch { toast('Start a drive (connect to the car) first.'); } return; }
  if (!WEB) { toast('Start a drive (connect to the car) first.'); return; }
  WEB.sess.request(kind); toast('Asked the car…');
}
$('#btnReadCodes').onclick = () => liveRequest('codes');
$('#btnFreeze').onclick = () => liveRequest('freeze');
$('#btnClear').onclick = () => {
  if (!confirmClear()) return; liveRequest('clear');
};
function confirmClear() {
  const b = $('#btnClear');
  if (b.dataset.armed) { delete b.dataset.armed; b.textContent = 'Clear codes…'; return true; }
  b.dataset.armed = 1; b.textContent = 'Tap again to clear (turns the light off, resets readiness)';
  setTimeout(() => { delete b.dataset.armed; b.textContent = 'Clear codes…'; }, 6000);
  toast('Only clear after a repair: it also erases readiness monitors and freeze frame.');
  return false;
}

/* ================= HOME ================= */
function renderCarSel() {
  $('#carSel').innerHTML = CARS.length ? CARS.map(c => `<option value="${esc(c.id)}"${c.id === CURVID ? ' selected' : ''}>${esc(c.name)}</option>`).join('') : '<option>no car yet</option>';
}
$('#carSel').onchange = async e => {
  const vid = e.target.value; if (!CARS.find(c => c.id === vid)) return;
  CURVID = vid; LS.set('vid', vid); PROF = profileOf(vid); renderHome();
  // while connected: tell the session (it also remembers this car's VIN/fingerprint for next time)
  if (NATIVE && (await Obd.status()).running) Obd.request({ kind: 'vehicle', arg: vid }).catch(() => {});
  else if (WEB && !WEB.demo) WEB.sess.request('vehicle', vid);
  toast('Car: ' + CARS.find(c => c.id === vid).name);
};
function renderVinfo() {
  const id = LS.get('lastIdentity', null); if (!id) return;
  const L = id.link || {}, i = id.info || {};
  $('#vinfo').innerHTML = [
    ['VIN', id.vin || 'not reported by this car'], ['Make / year (from VIN)', [i.make, i.modelYear].filter(Boolean).join(' · ') || '–'], ['ECU name', id.ecuName || '–'],
    ['Calibration IDs', (id.calIds || []).join(', ') || '–'], ['Protocol', id.protocol || '–'], ['Supported PIDs', (id.supported || []).length + ''],
    ['Adapter link', [L.kind, L.mode].filter(Boolean).join(' · ') || '–'], ['Fast PIDs', (L.fast || []).join(' ') || '–'], ['Slow PIDs', (L.slow || []).join(' ') || '–'],
    ['Read', new Date(id.at || Date.now()).toLocaleString()],
  ].map(([k, v]) => `<div><b>${k}:</b> ${esc(v)}</div>`).join('');
}
async function renderTrips() {
  if (!CARS.length) { $('#trips').textContent = 'No cars yet.'; return; }
  const rows = [];
  for (const c of CARS) for (const m of (await store.logs(c.id)).slice(0, 5)) rows.push({ ...m, car: c.name });
  rows.sort((a, b) => (b.start || b.addedAt || 0) - (a.start || a.addedAt || 0));
  $('#trips').innerHTML = rows.length ? `<table><tr><th>When</th><th>car</th><th>km</th><th>km/L</th></tr>${rows.slice(0, 8).map(r => `<tr><td>${new Date(r.start || r.addedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</td><td>${esc(r.car)}</td><td>${fmt(r.km, 1)}</td><td>${fmt(r.kml, 1)}</td></tr>`).join('')}</table>` : 'No drives yet.';
}
function renderHome() {
  const car = CARS.find(c => c.id === CURVID);
  renderCarSel(); renderVinfo();
  $('#sheetCar').textContent = car ? car.name : 'demo';
  renderSheet($('#sheet')); renderTrips(); renderCodes(); lsInfo();
  const x = car && experimentFor(car); $('#liveNote').hidden = !x; if (x) $('#liveNote').textContent = `A/B experiment running: the next drive uses variant ${x.variant} (gentle upshift floor ${x.floor.light} rpm).`;
}
async function adapterUi() {
  $('#nativeAdapter').hidden = !NATIVE; $('#webAdapter').hidden = NATIVE; $('#rowBubble').hidden = !NATIVE; $('#rowTrig').hidden = !NATIVE;
  if (NATIVE) {
    const s = await Obd.status(); $('#setBubble').checked = s.bubble && s.overlay;
    let list = [];
    try { const p = await Obd.checkPermissions(); if (p.bluetooth === 'granted') list = (await Obd.devices()).devices; } catch {}
    const sel = $('#adapterSel');
    sel.innerHTML = list.length ? list.sort((a, b) => b.likelyObd - a.likelyObd).map(d => `<option value="${esc(d.address)}"${d.address === s.adapter ? ' selected' : ''}>${esc(d.name || d.address)}${d.likelyObd ? ' · OBD' : ''}</option>`).join('') : '<option value="">(pair the adapter in Bluetooth settings)</option>';
    if (list.length && !s.adapter) { const d = list[0]; await Obd.setAdapter({ address: d.address, name: d.name }); }
    $('#trigDev').innerHTML = '<option value="">(off)</option>' + list.filter(d => !d.likelyObd).map(d => `<option value="${esc(d.address)}"${d.address === s.triggerDevice ? ' selected' : ''}>${esc(d.name || d.address)}</option>`).join('');
    $('#trigChg').checked = !!s.triggerCharging;
    $('#adapterNote').textContent = 'Pair the ELM327 in Android\'s Bluetooth settings first and close Torque. The drive keeps running with the screen off or in another app; stop it here or from the notification.';
  } else {
    const k = webKind();
    $('#adapterNote').textContent = k ? `Adapter type: ${k === 'serial' ? 'classic Bluetooth' : 'BLE'}. Start drive reconnects to it.` : 'Pair the ELM327 in Android\'s Bluetooth settings first, close Torque, then choose it once below.';
    $('#btnPickSerial').disabled = !('serial' in navigator); $('#btnPickBle').disabled = !('bluetooth' in navigator);
    if (!('serial' in navigator) && !('bluetooth' in navigator)) $('#adapterNote').textContent = 'This browser has no Bluetooth access: use the Android app or Chrome on Android. The demo works anywhere.';
  }
}
$('#adapterSel').onchange = async e => { const o = e.target.selectedOptions[0]; if (o?.value) await Obd.setAdapter({ address: o.value, name: o.textContent }); };
$('#btnRefreshDev').onclick = adapterUi;
const saveTrig = async () => { await Obd.setAutoStart({ device: $('#trigDev').value || null, charging: $('#trigChg').checked }); toast($('#trigDev').value || $('#trigChg').checked ? 'Auto-start on: the drive starts and stops by itself (needs battery “Unrestricted”).' : 'Auto-start off.'); };
$('#trigDev').onchange = saveTrig; $('#trigChg').onchange = saveTrig;
$('#btnStart').onclick = () => { if (NATIVE) startDrive('native'); else { const k = webKind(); if (!k) { toast('Choose your adapter first (classic BT or BLE).'); return; } startDrive(k); } };
$('#btnPickSerial').onclick = async () => { try { await pickSerial(); adapterUi(); startDrive('serial'); } catch (e) { toast(e.name === 'NotFoundError' ? 'No adapter chosen.' : e.message); } };
$('#btnPickBle').onclick = async () => { try { await pickBle(); adapterUi(); startDrive('ble'); } catch (e) { toast(e.name === 'NotFoundError' ? 'No adapter chosen.' : e.message); } };
$('#btnDemo').onclick = () => startDrive('demo');
$('#btnStop').onclick = () => endDrive();
$('#btnSync').onclick = async () => { $('#btnSync').disabled = true; try { await connectDrive(true); const st = await syncNow(); await loadCars(); await pushConfig(); renderHome(); toast(`Synced · ${st.up} sent, ${st.down} received`); } catch (e) { toast('Sync failed: ' + (e.message || e)); } $('#btnSync').disabled = false; };

/* ================= FIRST-RUN SETUP (permissions, battery, overlay, adapter, Drive) ================= */
async function renderSetup() {
  const s = NATIVE ? await Obd.status() : {}, p = NATIVE ? await Obd.checkPermissions() : {};
  const items = NATIVE ? [
    ['perm', 'Bluetooth, location and notifications', 'To talk to the adapter, record the route (and road grade), and show the drive notification.', p.bluetooth === 'granted' && p.location === 'granted' && (p.notifications === 'granted' || s.sdk < 33)],
    ['battery', 'Let it run in the background', 'Battery → Unrestricted, so Android doesn\'t stop the recording with the screen off.', s.batteryUnrestricted],
    ...(s.samsung ? [['samsung', 'Samsung: add to “Never sleeping apps”', 'Battery → Background usage limits → Never sleeping apps → add OBD Lab. (Samsung puts apps to sleep even when unrestricted.)', LS.get('samsungDone', false)]] : []),
    ['overlay', 'Floating coach over Waze / Maps (optional)', 'Allow “display over other apps”.', s.overlay],
    ['bgloc', 'GPS on drives that start by themselves (optional)', 'Location → “Allow all the time”, so auto-started drives also record the route and road grade.', p.backgroundLocation === 'granted'],
    ['adapter', 'Choose the OBD adapter', s.adapterName ? 'Using ' + s.adapterName : 'Pair it in Bluetooth settings first.', !!s.adapter],
    ['drive', 'Connect Google Drive', 'Your cars and logs sync with the computer through your own Drive.', isConnected()],
    ['cars', 'Your cars', CARS.length ? CARS.map(c => c.name).join(' · ') : 'Import the car profile file below, or sync with Drive after importing it on the computer.', CARS.length > 0],
  ] : [['drive', 'Connect Google Drive', 'Your cars and logs sync with the computer through your own Drive.', isConnected() || CARS.length > 0]];
  $('#setupList').innerHTML = items.map(([k, t, d, ok]) => `<div class="chk"><span class="${ok ? 'okm' : 'nom'}">${ok ? '✓' : '•'}</span><div class="grow"><b>${t}</b><div class="small muted">${d}</div></div>${ok && k !== 'samsung' ? '' : `<button class="small" data-k="${k}">${ok ? 'Again' : 'Do it'}</button>`}</div>`).join('');
  return items.every(i => i[3] || i[0] === 'overlay' || i[0] === 'bgloc');
}
$('#setupList').onclick = async e => {
  const b = e.target.closest('button[data-k]'); if (!b) return; const k = b.dataset.k;
  try {
    if (k === 'perm') await Obd.requestPermissions({ permissions: ['bluetooth', 'location', 'notifications'] });
    if (k === 'battery') await Obd.requestBatteryUnrestricted();
    if (k === 'samsung') { await Obd.openSamsungBattery(); LS.set('samsungDone', true); }
    if (k === 'overlay') await Obd.requestOverlay();
    if (k === 'bgloc') await Obd.requestPermissions({ permissions: ['backgroundLocation'] });
    if (k === 'cars') { $('#carFile2').click(); return; }
    if (k === 'adapter') { await adapterUi(); show('home'); $('#adapterSel').focus(); return; }
    if (k === 'drive') { await connectDrive(true); await syncNow(); await loadCars(); await pushConfig(); }
  } catch (err) { toast(err.message || String(err)); }
  setTimeout(renderSetup, 600);
};
async function importCars(e) {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const added = await importVehicleFile(await f.text()); await loadCars(); await pushConfig(); renderHome(); renderSetup(); toast('Added ' + added.map(v => v.name).join(', ') + (isConnected() ? '' : ' · connect Google Drive to sync them')); if (isConnected()) syncSafe(); }
  catch (err) { toast('Not a car profile file: ' + (err.message || err)); }
}
$('#carFile').onchange = importCars; $('#carFile2').onchange = importCars;
$('#btnSetup').onclick = async () => { await renderSetup(); show('setup'); };
$('#btnSetupDone').onclick = async () => { LS.set('setupSeen', true); await adapterUi(); renderHome(); show('home'); };
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#setup').hidden) renderSetup(); });

/* ================= IN-APP UPDATES (from the GitHub release; Android asks to confirm the install) ================= */
let UPD = null;
async function checkUpdate(force) {
  if (!NATIVE || DRIVING) return;
  const last = LS.get('updCheckAt', 0); if (!force && Date.now() - last < 3 * 3600e3) { if (UPD) showUpd(); return; }
  try { const r = await Updater.check(); LS.set('updCheckAt', Date.now()); UPD = r.available ? r : null; if (UPD && LS.get('updSkip', 0) !== UPD.latest) showUpd(); else $('#updBox').hidden = true; } catch (e) { console.warn(e); }
}
function showUpd() { $('#updVer').textContent = `build ${UPD.installed} → ${UPD.latest}`; $('#updNotes').textContent = (UPD.notes || '') + (UPD.size ? ` · ${(UPD.size / 1048576).toFixed(1)} MB` : ''); $('#updBox').hidden = false; }
$('#btnUpdLater').onclick = () => { if (UPD) LS.set('updSkip', UPD.latest); $('#updBox').hidden = true; };
$('#btnUpdate').onclick = async () => {
  if (!UPD) return; const b = $('#btnUpdate'); b.disabled = true; b.textContent = 'Downloading…';
  const h = await Updater.addListener('progress', p => { b.textContent = `Downloading… ${p.pct}%`; });
  try { await Updater.install({ sha256: UPD.sha256 }); b.textContent = 'Confirm in the Android installer'; }
  catch (e) { toast(e.message || String(e)); b.textContent = 'Update now'; }
  h.remove(); b.disabled = false;
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });

/* ================= START ================= */
(async () => {
  await loadCars();
  try { await connectDrive(false); } catch {}
  if (NATIVE) {
    await Obd.addListener('state', o => { if (!REPLAY && !WEB) { if (!DRIVING) { DRIVING = true; show('drive'); } renderDrive(o); } });
    await Obd.addListener('event', e => { if (!REPLAY && !WEB) handleEvent(e); });
    await importNativeTrips();
  }
  if (isConnected()) { syncSafe().then(async () => { await loadCars(); await pushConfig(); renderHome(); }); }
  await adapterUi(); renderHome(); checkUpdate();
  const ready = await renderSetup();
  const st = NATIVE ? await Obd.status() : {};
  if (st.running) { DRIVING = true; show('drive'); status(st.status, 'ok'); if (st.state) renderDrive(st.state); }
  else if (!ready && !LS.get('setupSeen', false)) show('setup');
  else {
    show('home');
    if (SET.auto && !new URLSearchParams(location.search).has('noauto') && CARS.length) {
      if (NATIVE && st.adapter) { toast('Connecting automatically…'); startDrive('native'); }
      else if (!NATIVE) { const k = webKind(); let ok = false; try { if (k === 'serial' && 'serial' in navigator) ok = (await navigator.serial.getPorts()).length > 0; else if (k === 'ble' && navigator.bluetooth?.getDevices) ok = (await navigator.bluetooth.getDevices()).length > 0; } catch {} if (ok) { toast('Connecting automatically…'); startDrive(k); } }
    }
  }
})();
// hooks for automated tests
window.__phone = { renderDrive, openSummary, startDrive, endDrive, get CARS() { return CARS; } };
