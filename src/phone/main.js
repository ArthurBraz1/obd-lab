// OBD Lab · phone screens (drive coach, recorder, diagnostics, setup).
// In the Android app the drive runs in the background service (same JS core in QuickJS) and this page only
// displays it; in a browser (Chrome on Android) the same session runs here over Web Serial / Web Bluetooth.
/* eslint-disable */
import { Capacitor, registerPlugin } from '@capacitor/core';
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import { summarize } from '../core/summary.js';
import { createSession, pumpJs } from '../core/session.js';
import { createSimLink } from '../core/sim.js';
import { createCoach, normalizeProfile, validProfile, memoryStore } from '../core/coach.js';
import { parseLog, replaySteps, summaryFromLog } from '../core/replay.js';
import { webConnect, pickSerial, pickBle, webKind } from './weblink.js';
import { store, connectDrive, syncNow, isConnected, importVehicleFile, repairOldLogs, refreshFuelMeta, loadPrices, savePrices } from '../lab/store-glue.js';
import { gearSpeeds, GENERIC, parseText, makeSession, setGarage, setPrices, setFillups } from '../core/analysis.js';
import { blendPrice, ethFromEcu, tankBlend, blend, airFromAbsLoad, airSpeedDensity, litresPerHour } from '../core/fuelcalc.js';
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
function section(id) { $$('.sect').forEach(x => x.classList.toggle('on', x.id === id)); $$('nav.bar button').forEach(b => b.setAttribute('aria-current', b.dataset.s === id ? 'page' : 'false')); scrollTo(0, 0); }
document.querySelector('nav.bar').addEventListener('click', e => { const b = e.target.closest('button[data-s]'); if (b) section(b.dataset.s); });
const RPMMAX = 5000;

/* ================= CARS & PROFILES (per car, synced with the computer) ================= */
let CARS = [], PRICES = {}, CURVID = LS.get('vid', null), PROF = normalizeProfile({ type: 'obd-coach-profile', v: 1, kmh1000: [7, 12.8, 20.3, 27.6, 33.2] });
async function loadCars() {
  const vs = await store.vehicles(); CARS = [];
  try { PRICES = await loadPrices(); } catch { PRICES = {}; } setPrices(PRICES); renderPrices();
  const G = {};
  for (const v of vs) {
    const full = { ...JSON.parse(JSON.stringify(GENERIC)), ...v }; G[v.id] = full;
    const kmh1000 = gearSpeeds(full) || v.kmh1000 || [];
    const coach = await store.getDoc(v.id, 'coach'), learning = await store.getDoc(v.id, 'learning');
    const exps = (await store.items(v.id, 'experiments')).filter(e => !e.done);
    const tb = tankBlend(await store.items(v.id, 'fillups'), Date.now(), v.tank), eth = tb ?? v.eth ?? 0, bp = blendPrice(PRICES, eth);
    CARS.push({ exps, prices: PRICES, price: isFinite(bp) ? bp : 0, cal: v.cal > 0 ? v.cal : 1, eth, trustEcuEth: !!v.trustEcuEth, gasEth: PRICES.gasEth || 30, id: v.id, name: v.name, gearsLearned: !!v.gearsLearned, identity: v.identity || { vins: [], fingerprints: [] }, kmh1000, cc: v.cc, ve: v.ve, coach: coach && validProfile({ ...coach, kmh1000: coach.kmh1000 || kmh1000 }) ? { ...coach, kmh1000: coach.kmh1000 || kmh1000 } : null, learning: learning || {} });
  }
  setGarage(G);
  { const F = {}; for (const c of CARS) F[c.id] = await store.items(c.id, 'fillups'); setFillups(F); }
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
  vehicles: CARS.map(c => ({ id: c.id, name: c.name, gearsLearned: c.gearsLearned, identity: c.identity, kmh1000: c.kmh1000, cc: c.cc, ve: c.ve, cal: c.cal, eth: c.eth, trustEcuEth: c.trustEcuEth, gasEth: c.gasEth, prices: c.prices, price: c.price, coach: withVariant(c) })),
  learned: Object.fromEntries(CARS.map(c => [c.id, c.learning || {}])),
  settings: { listen: !!SET.listen, listenCal: LS.get('listen', null), gps: SET.gps, hillHints: !!SET.hillHints, preferred: CURVID, ectWarn: +SET.ectWarn || null },
});
async function pushConfig() { if (NATIVE) await Obd.setConfig({ config: sessionConfig() }); else if (WEB && !WEB.demo) { const c = sessionConfig(); WEB.sess.setVehicles(c.vehicles); WEB.sess.setSettings(c.settings); } }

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
  // start from the full profile in use (built from the gear ratios if the computer hasn't sent one yet), so the saved doc is always complete
  const old = await store.getDoc(CURVID, 'coach') || {}, doc = { ...JSON.parse(JSON.stringify(PROF)), ...old, ...P, type: 'obd-coach-profile', phoneEdited: Date.now() };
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
const SET = Object.assign({ night: 'auto', gps: true, sound: 'tone', hillHints: false, auto: true, listen: false, ectWarn: '' }, LS.get('settings', {}));
$('#setEctWarn').value = SET.ectWarn || ''; $('#setNight').value = SET.night; $('#setGps').checked = SET.gps; $('#setSound').value = SET.sound; $('#setHills').checked = SET.hillHints; $('#setAuto').checked = SET.auto;
const saveSet = () => { SET.night = $('#setNight').value; SET.gps = $('#setGps').checked; SET.sound = $('#setSound').value; SET.hillHints = $('#setHills').checked; if (NATIVE) Obd.setSound({ mode: SET.sound }); SET.auto = $('#setAuto').checked; SET.ectWarn = $('#setEctWarn').value; LS.set('settings', SET); applyNight(); pushConfig(); };
['#setNight', '#setGps', '#setSound', '#setHills', '#setAuto', '#setEctWarn'].forEach(s => $(s).onchange = saveSet);
$('#btnTestHeat').onclick = () => { if (NATIVE) Obd.testHeat(); else heatSound('danger', 'Teste do alarme de temperatura.'); };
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
// RPM arc: 240° sweep, 0 → RPMMAX
const ARC = { cx: 100, cy: 100, r: 84, a0: 150, sweep: 240 };
const pt = a => { const r = a * Math.PI / 180; return [ARC.cx + ARC.r * Math.cos(r), ARC.cy + ARC.r * Math.sin(r)]; };
const angOf = rpm => ARC.a0 + ARC.sweep * clamp(rpm / RPMMAX, 0, 1);
function arcPath(r1, r2) { if (!(r2 > r1)) return ''; const a = angOf(r1), b = angOf(r2), [x1, y1] = pt(a), [x2, y2] = pt(b); return `M${x1.toFixed(1)} ${y1.toFixed(1)}A${ARC.r} ${ARC.r} 0 ${b - a > 180 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`; }
$('#arcBg').setAttribute('d', arcPath(0, RPMMAX));
$('#leds').innerHTML = '<b></b>'.repeat(12);
// one message at a time, most important first
function message(o, P) {
  const f = o.f || {}, V = o.V || {}, H = o.heat;
  if (H && H.level === 'danger') return ['k-bad k-alarm', `OVERHEATING · ${Math.round(V.ect)} °C · pull over`];
  if (H && H.level === 'hot') return ['k-bad', `Coolant high · ${Math.round(V.ect)} °C`];
  if (o.lug && !P) return ['k-bad', 'Lugging · shift down'];
  if (o.showNeutral) return ['k-warn', 'Rolling in neutral · stay in gear'];
  if (o.lift && !P) return ['k-warn', 'Downhill · lift off'];
  if (o.ebrake && !P) return ['k-warn', 'Downhill · use engine brake'];
  if (f.stopAhead && !P) return ['k-warn', `Stop in ${Math.round(f.stopAhead.dist)} m · lift now`];
  if (V.ect > (o.ectRange || [88, 105])[1] + 3) return ['k-bad', `Engine hot · ${Math.round(V.ect)} °C`];
  if (o.cut) return ['k-cut', 'Fuel cut · keep coasting'];
  if (f.idleSecs > 20) return [f.idleSecs > 60 ? 'k-bad' : 'k-warn', f.idleSecs > 60 ? `Idling ${Math.round(f.idleSecs)} s · switch off?` : `Idling ${Math.round(f.idleSecs)} s`];
  if (f.warmup) return ['k-info', f.warmup.over ? `Warm-up · keep below ${f.warmup.rpmCap}` : 'Warm-up · drive gently'];
  if (o.ahead && !P) return ['k-info', o.ahead.up ? `Hill ahead ${Math.round(o.ahead.pct)}%${o.ahead.use ? ` · ${o.ahead.use}ª` : ''}` : `Downhill ahead · lift early`];
  if (f.eco && !P) return ['k-info', `Eco speed ${f.eco.lo}–${f.eco.hi} km/h`];
  if (f.ghost && !P) return ['k-info', `Best run ${f.ghost.pct > 0 ? '+' : ''}${fmt(f.ghost.pct, 0)}% fuel`];
  if (f.ac) return ['k-info', 'A/C on'];
  return ['', ''];
}
function renderDrive(o) {
  CUR = o;
  if (o.ask && $('#askCar').hidden && Date.now() > ASK.quiet) openAsk({ guess: o.vid });
  else if (!o.ask && !$('#askCar').hidden && Date.now() > ASK.quiet) closeAsk(); const V = o.V || {}, P = o.P, g = o.g;
  // gear: confirmed, or the last one (dimmed) while the next is being confirmed; N only when really coasting in neutral
  const gEl = $('#gear');
  if (g) { gEl.textContent = g; gEl.className = ''; }
  else if (o.showNeutral) { gEl.textContent = 'N'; gEl.className = 'n'; }
  else if (o.lastG && V.spd > 3 && (o.now || 0) - (o.lastGAt || 0) < 8000) { gEl.textContent = o.lastG; gEl.className = 'dim'; }
  else { gEl.textContent = V.spd > 3 ? '·' : '–'; gEl.className = 'n'; }
  const key = P ? P.dir + P.to : '';
  if (key !== lastPromptKey) { if (key && !REPLAY && (!NATIVE || WEB)) cueSound(P.dir, P.to); floodCue(P, g, lastPromptKey); }
  lastPromptKey = key;
  // arc: green band of this gear, lugging zone, live value
  $('#arcBand').setAttribute('d', g ? arcPath(o.lo, Math.min(o.hi, RPMMAX)) : '');
  $('#arcLug').setAttribute('d', g ? arcPath(Math.max(600, (PROF.lug?.rpm || 1300) - 250), PROF.lug?.rpm || 1300) : '');
  $('#rpmNum').textContent = isFinite(V.rpm) ? Math.round(V.rpm / 10) * 10 + ' rpm' : '– rpm';
  // shift light: fills over the last ~900 rpm before this gear's upshift point
  const L = $$('#leds b'), hi = g && o.hi ? o.hi : NaN, lv = isFinite(hi) && isFinite(V.rpm) ? clamp(Math.ceil((V.rpm - (hi - 900)) / 75), 0, 12) : 0;
  L.forEach((b, i) => b.className = i < lv ? (i < 6 ? 'g' : i < 9 ? 'y' : 'r') : '');
  $('#leds').classList.toggle('flash', P?.dir === 'up');
  const [k, t] = message(o, P); const m = $('#msg'); m.className = k; m.textContent = t;
  $('#sSpd').textContent = fmt(V.spd, 0); $('#sKml').textContent = o.kml >= 60 ? '∞' : fmt(o.kml, 1);
  $('#sTrip').textContent = o.L > 0.005 && o.km > 0.05 ? fmt(o.km / o.L, 1) : '–';
  const e = $('#sEct'), er = o.ectRange || [88, 105], mins = ((o.wall || Date.now()) - (o.tripStart || Date.now())) / 60000;
  e.textContent = fmt(V.ect, 0); e.className = (o.heat && o.heat.level !== 'ok') || V.ect > er[1] + 3 ? 'hot' : V.ect < 70 ? (mins > 15 ? 'warnc' : 'cold') : V.ect < er[0] - 8 && mins > 15 ? 'warnc' : '';
  $('#topCar').textContent = o.car || '';
  $('#grade').textContent = o.grSrc === 'acc' && Math.abs(o.G) >= 2 ? `${o.G > 0 ? '↗' : '↘'} ${Math.abs(o.G).toFixed(0)}%` : '';
  if (o.rs && o.rs.t1 !== RS.t1) { RS.t0 = o.rs.t0; RS.r0 = o.rs.r0; RS.t1 = o.rs.t1; RS.r1 = o.rs.r1; RS.tLocal = performance.now(); }
  document.body.classList.toggle('moving', V.spd > 5 && !REPLAY);
  document.body.classList.toggle('overheat', o.heat?.level === 'danger');
}
let HOT = 0;
// overheat alarm on the website / demo (the Android app sounds it natively, with the screen off too)
let heatRep = 0;
function heatSound(level, say) {
  try { AC = AC || new AudioContext(); const t0 = AC.currentTime, danger = level === 'danger', n = danger ? 6 : 2;
    for (let i = 0; i < n; i++) { const o = AC.createOscillator(), gn = AC.createGain(), st = t0 + i * 0.22; o.frequency.value = danger ? (i % 2 ? 880 : 1320) : 1046; gn.gain.setValueAtTime(0, st); gn.gain.linearRampToValueAtTime(0.25, st + 0.01); gn.gain.setValueAtTime(0.25, st + 0.15); gn.gain.linearRampToValueAtTime(0, st + 0.16); o.connect(gn).connect(AC.destination); o.start(st); o.stop(st + 0.17); }
    navigator.vibrate?.(danger ? [500, 200, 500, 200, 500] : [300, 200, 300]);
    if (say && 'speechSynthesis' in window) setTimeout(() => { const u = new SpeechSynthesisUtterance(say); u.lang = 'pt-BR'; speechSynthesis.cancel(); speechSynthesis.speak(u); }, n * 220 + 150);
  } catch {}
}
function onHeat(e) {
  toast(e.text);
  clearInterval(heatRep); heatRep = 0;
  if (REPLAY || (NATIVE && !WEB) || e.level === 'ok') return;
  heatSound(e.level, e.voice);
  if (e.level === 'danger') heatRep = setInterval(() => heatSound('danger', e.voice), 20000);
}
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
    target = clamp(target, 0, 7000); RS.shown += (target - RS.shown) * 0.35; const [nx, ny] = pt(angOf(RS.shown)); const nd = $('#needle'); nd.setAttribute('cx', nx.toFixed(1)); nd.setAttribute('cy', ny.toFixed(1)); $('#arcVal').setAttribute('d', arcPath(0, Math.max(1, RS.shown)));
  }
  requestAnimationFrame(needleFrame);
}
requestAnimationFrame(needleFrame);
const status = (t, c = '') => { $('#status').textContent = t; $('#status').className = 'pill ' + c; };

/* ================= "WHICH CAR IS THIS?" (the car wasn't recognised by its VIN) ================= */
const ASK = { quiet: 0, t: null, left: 0, vin: null };
function sessReq(kind, arg) {
  if (NATIVE && !WEB) return Obd.request({ kind, arg }).catch(() => {});
  if (WEB && !WEB.demo) WEB.sess.request(kind, arg);
}
function openAsk(e = {}) {
  if (e.vin) ASK.vin = e.vin;
  const cars = (e.cars?.length ? e.cars : CARS).map(c => ({ id: c.id, name: c.name }));
  $('#askWhy').textContent = `It didn't match any of your cars${ASK.vin ? ` (VIN ending ${ASK.vin.slice(-6)})` : ''}. Gears are checked meanwhile, so you can also just keep driving.`;
  $('#askList').innerHTML = cars.map(c => `<button data-vid="${esc(c.id)}" class="${c.id === e.guess ? 'guess' : 'ghost'}">${esc(c.name)}</button>`).join('');
  $('#askCar').hidden = false; ASK.left = 45; tickAsk(); clearInterval(ASK.t); ASK.t = setInterval(tickAsk, 1000);
}
function tickAsk() { $('#askLeft').textContent = `(${ASK.left} s)`; if (ASK.left-- <= 0) askLater(); }
function closeAsk() { clearInterval(ASK.t); ASK.t = null; $('#askCar').hidden = true; }
function askLater() { ASK.quiet = Date.now() + 3000; closeAsk(); sessReq('askDismiss'); }     // no answer = keep guessing from the gears
$('#askLater').onclick = askLater;
$('#askList').onclick = ev => {
  const b = ev.target.closest('button[data-vid]'); if (!b) return;
  ASK.quiet = Date.now() + 3000; closeAsk(); sessReq('vehicle', b.dataset.vid);
};
$('#askNew').onclick = async () => {
  ASK.quiet = Date.now() + 5000; closeAsk();
  // no typing while driving: a placeholder name now, named on the summary screen after the drive
  let name = 'New car' + (ASK.vin ? ' …' + ASK.vin.slice(-4) : ''), n = 2; while (CARS.some(c => c.name === name)) name = 'New car ' + n++;
  const v = await store.saveVehicle({ name, gears: [], final: null, tyre: '', kmh1000: [], gearsLearned: true, cc: 1000, ve: 0.8 });
  LS.set('nameCar', v.id); await loadCars(); await pushConfig(); sessReq('vehicle', v.id);
  toast(`Added “${name}”. Its gears are learned as you drive; name it after the drive.`);
  if (isConnected()) syncSafe();
};

/* ================= RUNNING A DRIVE ================= */
let DRIVING = false, REPLAY = null, WEB = null, wake = null;
async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch {} }
function handleEvent(e) {
  if (e.type === 'status') status(e.text, e.level === 'bad' ? 'bad' : e.level === 'warn' ? 'warn' : 'ok');
  else if (e.type === 'askVehicle') { if (e.open) openAsk(e); else closeAsk(); }
  else if (e.type === 'heat') onHeat(e);
  else if (e.type === 'vehicle') { if (e.confirmed) closeAsk(); CURVID = e.vid; LS.set('vid', e.vid); PROF = profileOf(e.vid); toast(`${e.name} (${e.why})`); renderCarSel(); }
  else if ((e.type === 'stopped' || e.type === 'finished') && DRIVING && !REPLAY) finishNativeDrive();
  if (['identity', 'learnIdentity', 'learnGears', 'codes', 'cleared', 'freeze', 'listenCal'].includes(e.type) && !WEB?.demo) storeEvent(e);
}
// events the drive produced → per-car store (synced with the computer)
async function storeEvent(e) {
  try {
    if (e.type === 'identity') { LS.set('lastIdentity', { ...e, at: Date.now() }); renderVinfo(); }
    if (e.type === 'learnGears') { const v = await store.vehicle(e.vid); if (v && !gearSpeeds({ ...JSON.parse(JSON.stringify(GENERIC)), ...v })) { v.kmh1000 = e.kmh1000; v.gearsLearned = true; await store.saveVehicle(v); await loadCars(); } }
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
  show('drive'); status('connecting…', 'warn'); DRIVING = true; keepAwake(); resetStopBtn();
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
  WEB = { sess, link, csv, demo, stop: async () => { pump.stop(); clearInterval(timer); clearInterval(heatRep); heatRep = 0; document.body.classList.remove('overheat'); removeEventListener('devicemotion', onMotion); if (WEBGPS != null) navigator.geolocation.clearWatch(WEBGPS); WEBGPS = null; try { await link.close?.(); } catch {} } };
}
let WEBGPS = null;
const localKv = { get: (k, d) => LS.get('kv.' + k, d), set: (k, v) => LS.set('kv.' + k, v) };

async function endDrive() {
  if (REPLAY) { REPLAY.stop = true; return; }
  if (NATIVE && !WEB) {
    // show it was pressed right away; the service saves the drive and reports 'finished' (the upload comes after)
    const b = $('#btnStop'); if (b.disabled) return; b.disabled = true; b.textContent = 'Saving…'; status('saving the drive…', 'warn');
    try { await Obd.stop(); } catch {}
    // if the service doesn't answer (stuck adapter), don't leave the screen hanging
    setTimeout(() => { if (DRIVING && $('#btnStop').disabled) finishNativeDrive(); }, 10000);
    return;
  }
  if (!WEB) { DRIVING = false; show('home'); return; }
  const W = WEB; WEB = null; DRIVING = false; await W.stop(); try { await wake?.release(); } catch {} wake = null;
  const info = W.sess.endTrip(); W.csv.push(W.sess.drainCsv()); for (const e of W.sess.drainEvents()) handleEvent(e);
  const text = W.csv.join('');
  if (!W.demo && info.rows >= 25 && info.vid) await saveTrip(info.vid, info.file, text, info);
  openSummary(info.summary, (Date.now() - (info.start || Date.now())) / 60000, { vid: info.vid, file: info.file, text, demo: W.demo, sum: info.sum });
}
function resetStopBtn() { const b = $('#btnStop'); b.disabled = false; b.textContent = 'End drive'; }
async function finishNativeDrive() {
  resetStopBtn();
  DRIVING = false; try { await wake?.release(); } catch {} wake = null;
  const imported = await importNativeTrips();
  const last = imported[0];
  if (last) openSummary(last.meta.summary, (Date.now() - last.meta.start) / 60000, { vid: last.meta.vid, file: last.file, sum: last.meta.sum });
  else { renderHome(); show('home'); }
}
async function saveTrip(vid, file, text, info) {
  // remember the ECU's manifold-pressure factor for this car (used to correct drives recorded before it was read)
  if (info.mapScale > 1) { const v = await store.vehicle(vid); if (v && Math.abs((v.mapScale || 0) - info.mapScale) > 0.01) { v.mapScale = info.mapScale; await store.saveVehicle(v); } }
  const P = parseText(text), S = makeSession(file.replace(/\.csv$/, ''), P.format, P.sigs, { vid });
  if (!info.sum && info.summary) { const car = CARS.find(c => c.id === vid); info.sum = summarize(info.summary, S.duration / 60, { lug: PROF.lug?.rpm, ect: PROF.ect, price: carPrice(car, info.summary) }); }
  await store.addLog(vid, file, text, { start: info.start, durationMin: S.duration / 60, km: info.km, kml: info.L > 0.01 ? info.km / info.L : null, source: 'phone', remoteId: info.remoteId, score: info.sum?.score ?? null, cost: info.sum?.cost ?? null, sum: info.sum || null, summary: info.summary || null });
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
// ---- fuel prices (shared with the computer through Drive) ----
// R$/L for a drive: the blend the ECU reported on it (T.ethSum/ethN), else the car's usual fuel
function carPrice(car, T) { const eth = car ? (car.trustEcuEth && T?.ethN ? ethFromEcu(T.ethSum / T.ethN, car.gasEth) : car.eth) : 0; const p = blendPrice(car?.prices || PRICES, eth); return isFinite(p) ? p : (car?.price || 0); }
function renderPrices() {
  const v = k => PRICES?.[k]?.price > 0 ? (+PRICES[k].price).toFixed(2) : '', w = k => PRICES?.[k] ? `${PRICES[k].src === 'fill-up' ? 'fill-up' : 'typed'} ${new Date(PRICES[k].at).toLocaleDateString('pt-BR')}` : 'not set';
  if (document.activeElement !== $('#prG')) $('#prG').value = v('gasolina');
  if (document.activeElement !== $('#prE')) $('#prE').value = v('etanol');
  if (document.activeElement !== $('#prGE')) $('#prGE').value = PRICES?.gasEth || 30;
  $('#prInfo').textContent = `Gasolina: ${w('gasolina')} · Etanol: ${w('etanol')}`;
}
$('#btnPrices').onclick = async () => {
  const num = x => { const t = String(x || '').trim().replace(',', '.'); return t === '' ? 0 : +t; }, g = num($('#prG').value), e = num($('#prE').value);
  if (!isFinite(g) || !isFinite(e) || g < 0 || e < 0 || g > 50 || e > 50) { toast('Type the prices in R$ per litre, e.g. 6.29'); return; }
  const ge = num($('#prGE').value); if (!(ge >= 0 && ge <= 40)) { toast('Ethanol in gasolina: a percentage, e.g. 30'); return; }
  const ch = {}; if (g !== (+PRICES?.gasolina?.price || 0)) ch.gasolina = g; if (e !== (+PRICES?.etanol?.price || 0)) ch.etanol = e; if (ge && ge !== (+PRICES?.gasEth || 30)) ch.gasEth = ge;
  if (!Object.keys(ch).length) { toast('Prices unchanged.'); return; }
  await savePrices(ch); await loadCars(); await pushConfig(); toast('Fuel prices saved.'); if (isConnected()) syncSafe();
};
async function syncSafe() { if (!isConnected()) { try { await connectDrive(false); } catch { return; } } try { await syncNow(); await loadCars(); await pushConfig(); } catch (e) { console.warn(e); } }   // reload: prices or calibration may have changed on the computer

/* ================= SUMMARY ================= */
let SUMT = null;
const scoreCls = s => s == null ? '' : s >= 75 ? 'g' : s >= 55 ? 'y' : 'r';
$('#sumNameOk').onclick = async () => {
  const name = $('#sumNameIn').value.trim(), vid = LS.get('nameCar', null); if (!name || !vid) return;
  const v = await store.vehicle(vid); if (v) { v.name = name; await store.saveVehicle(v); }
  LS.set('nameCar', null); $('#sumName').hidden = true; await loadCars(); renderCarSel(); toast('Saved: ' + name); if (isConnected()) syncSafe();
};
// Tap on a drive in the list. Drives recorded on this phone carry their summary; the others (synced from Drive, imported
// on the computer, or recorded before a reinstall) get one built from their CSV the first time, then kept with the drive.
async function openDrive(r, btn) {
  try {
    if (r.summary) { await openSummary(r.summary, r.durationMin || 0, { vid: r.vid, file: r.name, sum: r.sum }); return; }
    if (btn) { btn.disabled = true; btn.style.opacity = 0.6; }
    toast(r.remoteOnly ? 'Downloading this drive from Google Drive…' : 'Preparing the summary…');
    let text = null;
    try { text = await store.logText(r.vid, r.name); } catch (e) { console.warn(e); }
    if (text == null) { toast(r.remoteOnly ? 'This drive is only in Google Drive. Connect to the internet (and Google Drive in Settings) to open it.' : 'This drive’s file is missing on this phone.'); return; }
    const car = CARS.find(c => c.id === r.vid), coach = createCoach({ profile: profileOf(r.vid), store: memoryStore(), simulatedMotion: true });
    const g = summaryFromLog(coach, text); let x;
    while (!(x = g.next()).done) await new Promise(res => setTimeout(res, 0));
    const { T, mins } = x.value;
    // litres from the full log analysis (same figure as the computer and the drive list); the replay gives the coaching
    try { const P = parseText(text), F = makeSession(r.name.replace(/\.csv$/i, ''), P.format, P.sigs, { vid: r.vid, start: T.start }).fuel; if (F?.ok && F.kml > 0 && T.km > 0) T.L = T.km / F.kml; } catch (e) { console.warn(e); }
    const sum = summarize(T, mins, { lug: coach.profile.lug?.rpm, ect: coach.profile.ect, price: carPrice(car, T) });
    await store.setLogMeta(r.vid, r.name, { summary: T, sum, durationMin: mins, km: T.km, kml: T.L > 0.01 ? T.km / T.L : null, score: sum.score ?? null, cost: sum.cost ?? null, start: r.start || T.start, fuelV: 1 });
    await openSummary(T, mins, { vid: r.vid, file: r.name, sum });
    renderTrips();
  } catch (e) { console.warn(e); toast('Could not open this drive: ' + (e?.message || e)); }
  finally { if (btn) { btn.disabled = false; btn.style.opacity = ''; } }
}
async function openSummary(T, mins, ctx = {}) {
  SUMT = { T, ctx };
  if (!T) { renderHome(); show('home'); return; }
  const car = CARS.find(c => c.id === ctx.vid), price = carPrice(car, T), S = ctx.sum ? { ...ctx.sum } : summarize(T, mins, { lug: PROF.lug?.rpm, ect: PROF.ect, price });
  if (!(S.cost > 0) && price > 0 && S.L > 0) S.cost = S.L * price;   // saved before prices were set: cost at today's price
  $('#sumWhen').textContent = [new Date(T.start || Date.now()).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }), `${fmt(mins, 0)} min`, car?.name || T.vehicle].filter(Boolean).join(' · ');
  $('#sumReplay').hidden = !ctx.replay; if (ctx.replay) $('#sumReplay').textContent = `Replay of ${ctx.replay}: what the coach would have shown on that drive.`;
  const sc = $('#sumScore'); sc.textContent = S.score ?? '–'; sc.className = scoreCls(S.score);
  $('#sumStats').innerHTML = [[fmt(S.km, 1), 'km'], [fmt(S.kml, 1), 'km/L'], [isFinite(S.cost) ? 'R$ ' + S.cost.toFixed(2) : '–', isFinite(S.cost) ? 'fuel cost' : 'cost (add fuel prices in Settings)'], [T.maxEct > -99 ? fmt(T.maxEct, 0) + ' °C' : '–', 'max coolant']].map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('');
  // compared with this car's usual drives
  let vs = '';
  if (car && isFinite(S.kml)) { const L = (await store.logs(car.id)).filter(m => isFinite(m.kml) && m.km > 1 && m.name !== ctx.file); if (L.length >= 2) { const avg = L.reduce((a, m) => a + m.kml * m.km, 0) / L.reduce((a, m) => a + m.km, 0), d = (S.kml / avg - 1) * 100; vs = `${Math.abs(d) < 2 ? 'About the same as' : d > 0 ? `${fmt(d, 0)}% better than` : `${fmt(-d, 0)}% worse than`} your average for this car (${fmt(avg, 1)} km/L over ${L.length} drives).`; } }
  $('#sumVs').textContent = vs;
  $('#sumTips').innerHTML = '<h2>What to work on</h2>' + S.tips.map(t => `<div>${esc(t)}</div>`).join('');
  const fo = T.followed || { up: 0, down: 0 }, pr = T.prompts || { up: 0, down: 0 }, pc = (a, b) => b > 5 ? fmt(a / b * 100, 0) + ' %' : '–';
  $('#sumGrid').innerHTML = '<table>' + [['Time in the green band', pc(T.greenT, T.inGearT)], ['Prompts followed', `${fo.up + fo.down} of ${pr.up + pr.down}`], ['Coasting with fuel cut', fmt(T.cutT, 0) + ' s'], ['Rolling in neutral', fmt(T.neutralT, 0) + ' s'], ['Idling', `${fmt(T.idleT / 60, 1)} min (${fmt(T.idleL * 1000, 0)} mL)`], ['Lugging', fmt(T.lugT, 0) + ' s']].map(([a, b]) => `<tr><td>${a}</td><td class="num">${b}</td></tr>`).join('') + '</table>';
  $('#btnShare').hidden = !!ctx.demo || !!ctx.replay;
  $('#sumName').hidden = !(ctx.vid && LS.get('nameCar', null) === ctx.vid); $('#sumNameIn').value = '';
  show('sum'); routeMap(ctx);
}
// route coloured by instant fuel efficiency (from the drive's own CSV)
async function routeMap(ctx) {
  const box = $('#sumMap'); box.hidden = true;
  let text = ctx.text; if (!text && ctx.vid && ctx.file) { try { text = await store.logText(ctx.vid, ctx.file); } catch {} }
  if (!text) return;
  const lines = text.trim().split('\n'), h = lines[0].split(','), colOf = re => h.findIndex(x => re.test(x.trim()));
  const ia = colOf(/^Latitude$/), io = colOf(/^Longitude$/), is = colOf(/^Speed \(OBD\)/), im = colOf(/^Mass Air Flow Rate/), ila = colOf(/^Engine Load\(Absolute\)/), imp = colOf(/^Intake Manifold Pressure\(kPa\)/), iat = colOf(/^Intake Air Temperature/), ir = colOf(/^Engine RPM/), ifr = colOf(/^Engine Fuel Rate/);
  if (ia < 0 || io < 0) return;
  // km/L along the route with the same fuel sources as the drive itself (fuel rate > MAF > absolute load > MAP)
  const car = CARS.find(c => c.id === ctx.vid) || {}, fuel = blend(car.eth || 0, car.gasEth || 30), cc = car.cc || 999, ve = car.ve || 0.8;
  const eff = c => { const v = +c[is], rpm = +c[ir]; if (!(v > 3)) return NaN; let Lh = ifr >= 0 ? +c[ifr] : NaN;
    if (!(Lh > 0)) { let air = im >= 0 ? +c[im] : NaN; if (!(air > 0) && ila >= 0 && rpm > 0) air = airFromAbsLoad(+c[ila], rpm, cc); if (!(air > 0) && imp >= 0 && rpm > 0) air = airSpeedDensity(+c[imp], iat >= 0 ? +c[iat] : 35, rpm, cc, ve); Lh = air > 0 ? litresPerHour(air, { fuel }) * (car.cal || 1) : NaN; }
    return Lh > 0 ? v / Lh : NaN; };
  const P = []; for (let i = 1; i < lines.length; i += 2) { const c = lines[i].split(','), la = +c[ia], lo = +c[io]; if (isFinite(la) && isFinite(lo) && la) P.push([lo, la, eff(c)]); }
  if (P.length < 10) return;
  const x0 = Math.min(...P.map(p => p[0])), x1 = Math.max(...P.map(p => p[0])), y0 = Math.min(...P.map(p => p[1])), y1 = Math.max(...P.map(p => p[1])), k = Math.cos(((y0 + y1) / 2) * Math.PI / 180);
  const W = 320, sx = (x1 - x0) * k, sy = y1 - y0, sc = (W - 20) / Math.max(sx, sy, 1e-6), H = Math.max(120, sy * sc + 20);
  const ox = (W - 20 - sx * sc) / 2, oy = (H - 20 - sy * sc) / 2, X = p => 10 + ox + (p[0] - x0) * k * sc, Y = p => H - 10 - oy - (p[1] - y0) * sc;
  const col = e => !isFinite(e) ? 'var(--mut)' : e > 16 ? 'var(--up)' : e > 10 ? 'var(--down)' : 'var(--bad)';
  let seg = ''; for (let i = 1; i < P.length; i++) seg += `<line x1="${X(P[i - 1]).toFixed(1)}" y1="${Y(P[i - 1]).toFixed(1)}" x2="${X(P[i]).toFixed(1)}" y2="${Y(P[i]).toFixed(1)}" stroke="${col(P[i][2])}" stroke-width="4" stroke-linecap="round"/>`;
  box.innerHTML = `<h2>Route</h2><svg viewBox="0 0 ${W} ${H.toFixed(0)}" role="img" aria-label="Route coloured by fuel efficiency">${seg}</svg><div class="legend"><span style="color:var(--up)">over 16 km/L</span><span style="color:var(--down)">10–16</span><span style="color:var(--bad)">under 10</span></div>`;
  box.hidden = false;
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
    renderDrive({ ...o, V: { ...V }, P: coach.C.prompt, grSrc: coach.GR.src, km: T.km, L: T.L, tripStart: T.start, ectRange: coach.profile.ect, wall: L.t0 + st.vt, f: {}, lastG: coach.C.lastG, lastGAt: coach.C.lastGAt, now: st.vt, car: PROF.vehicle });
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
  if (!CARS.length) { $('#trips').innerHTML = '<p class="muted">Add your cars first: import the car profile file in Settings, or sync with Google Drive.</p>'; return; }
  const rows = [];
  for (const c of CARS) for (const m of (await store.logs(c.id)).slice(0, 15)) rows.push({ ...m, car: c.name, vid: c.id });
  rows.sort((a, b) => (b.start || b.addedAt || 0) - (a.start || a.addedAt || 0));
  $('#trips').innerHTML = rows.length ? rows.slice(0, 25).map((r, i) => `<button class="drv" data-i="${i}"><span class="sc ${scoreCls(r.score)}">${r.score ?? '–'}</span><span><b>${new Date(r.start || r.addedAt).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</b><br><span class="small muted">${esc(r.car)}${r.remoteOnly ? ' · in Drive' : ''}</span></span><span class="num" style="text-align:right">${fmt(r.km, 1)} km<br><span class="small muted">${fmt(r.kml, 1)} km/L${(c => isFinite(c) && c > 0 ? ' · R$ ' + c.toFixed(2) : '')(r.cost > 0 ? r.cost : r.km > 0 && r.kml > 0 ? r.km / r.kml * carPrice(CARS.find(c => c.id === r.vid), r.summary) : NaN)}</span></span></button>`).join('') : '<p class="muted">No drives yet. Start one from the Drive tab.</p>';
  $('#trips').onclick = e => { const b = e.target.closest('.drv'); if (!b || b.disabled) return; openDrive(rows[+b.dataset.i], b); };
  // thermostat alert from the most recent drive's summary
  const last = rows.find(r => r.sum);
  const cc = $('#coldCard'); cc.hidden = !(last?.sum?.coldStreak >= 3);
  if (!cc.hidden) cc.innerHTML = `<b>Engine running cold</b><div class="small">${esc(last.sum.tips[0])}</div>`;
}
async function renderChips() {
  const car = CARS.find(c => c.id === CURVID);
  $('#dotCar').className = car ? 'ok' : 'warn';
  let ad = 'Adapter', ok = false;
  if (NATIVE) { try { const s = await Obd.status(); ok = !!s.adapter; ad = s.running ? 'Connected' : s.adapterName || 'Choose adapter'; $('#dotAd').className = s.running ? 'ok' : ok ? '' : 'warn'; } catch {} }
  else { const k = webKind(); $('#dotAd').className = k ? '' : 'warn'; ad = k ? (k === 'serial' ? 'Classic Bluetooth' : 'BLE') : 'Choose adapter'; }
  $('#chipAd').textContent = ad;
  const t = await store.local.get('meta:lastSync').catch(() => null);
  $('#dotSync').className = isConnected() ? 'ok' : t ? '' : 'warn';
  $('#chipSync').textContent = t ? 'Synced ' + new Date(t).toLocaleString('pt-BR', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : 'Not synced';
}
function renderHome() {
  const car = CARS.find(c => c.id === CURVID);
  renderCarSel(); renderVinfo();
  $('#sheetCar').textContent = car ? car.name : 'Car';
  renderSheet($('#sheet')); renderTrips(); renderCodes(); lsInfo(); renderChips();
  const x = car && experimentFor(car); $('#liveNote').hidden = !x; if (x) $('#liveNote').textContent = `A/B experiment running: the next drive uses variant ${x.variant} (gentle upshift at ${x.floor.light} rpm).`;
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
  ] : [['drive', 'Connect Google Drive', 'Your cars and logs sync with the computer through your own Drive.', isConnected()],
    ['cars', 'Your cars', CARS.length ? CARS.map(c => c.name).join(' · ') : 'Import the car profile file below, or sync with Drive after importing it on the computer.', CARS.length > 0]];
  $('#setupList').innerHTML = items.map(([k, t, d, ok]) => `<div class="chk"><span class="${ok ? 'okm' : 'nom'}">${ok ? '✓' : '•'}</span><div class="grow"><b>${t}</b><div class="small muted">${d}</div></div>${ok && k !== 'samsung' ? '' : `<button class="small" data-k="${k}">${ok ? 'Again' : 'Do it'}</button>`}</div>`).join('');
  const left = items.filter(i => !i[3] && i[0] !== 'overlay' && i[0] !== 'bgloc');
  $('#setupCard').hidden = !left.length; $('#setupLeft').textContent = left.map(i => i[1]).join(' · ');
  return !left.length;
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
$('#btnSetup').onclick = $('#btnSetup2').onclick = async () => { await renderSetup(); show('setup'); };
$('#btnSetupDone').onclick = async () => { LS.set('setupSeen', true); await adapterUi(); renderHome(); show('home'); };
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#setup').hidden) renderSetup(); });

/* ================= IN-APP UPDATES (from the GitHub release; Android asks to confirm the install) ================= */
let UPD = null;
async function checkUpdate(force) {
  if (!NATIVE || DRIVING) return;
  const last = LS.get('updCheckAt', 0); if (!force && Date.now() - last < 3 * 3600e3) { if (UPD) showUpd(); return; }
  try { const r = await Updater.check(); LS.set('updCheckAt', Date.now()); LS.set('appBuild', r.installed); $('#appVer').textContent = `build ${r.installed}${r.available ? ` · build ${r.latest} available` : ' · up to date'}`; UPD = r.available ? r : null; if (UPD && (force || LS.get('updSkip', 0) !== UPD.latest)) showUpd(); else $('#updBox').hidden = true; return r; } catch (e) { console.warn(e); if (force) throw e; }
}
// Settings → Check for updates: always asks GitHub now, then shows the update card on the Drive tab
$('#btnCheckUpd').onclick = async () => {
  if (!NATIVE) { toast('Updates are for the Android app; this page always loads the newest version.'); return; }
  const b = $('#btnCheckUpd'); b.disabled = true; b.textContent = 'Checking…';
  try { const r = await checkUpdate(true); if (r?.available) { section('s-drive'); toast(`Build ${r.latest} is available: tap Update now.`); } else toast(`You have the newest version (build ${r?.installed}).`); }
  catch (e) { toast('Could not check: ' + (e.message || e)); }
  b.disabled = false; b.textContent = 'Check for updates';
};
if (!NATIVE) $('#rowUpd').hidden = true; else $('#appVer').textContent = LS.get('appBuild', null) ? 'build ' + LS.get('appBuild') : '–';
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
  // drives recorded before a fix (e.g. manifold pressure in scaled units): corrected once, Drive copies replaced at the sync below
  try { if (await refreshFuelMeta()) renderHome(); } catch (e) { console.warn(e); }
  try { const n = await repairOldLogs(); if (n) { toast(`Corrected ${n} earlier drive${n > 1 ? 's' : ''} (readings recorded before the fix).`); renderHome(); } } catch (e) { console.warn(e); }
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
// test hook for the automated UI checks (only with ?qa in the address)
if (/[?&]qa\b/.test(location.search)) window.__qa = { handleEvent, openSummary, renderDrive, LS, store, cars: () => CARS };
