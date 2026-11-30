// New computer-app tabs: Health, Fill-ups, Learning, Compare, Goals, Diagnostics, Report.
// Everything is per car: the tab works on the car of the log currently open (selector at the top).
import * as Lr from '../core/learning.js';
import * as F from '../core/features.js';
import { describeDtc } from '../core/dtc.js';
import { driveRoute, compareRoutes, startFromName } from '../core/routes.js';
import { blendPrice } from '../core/fuelcalc.js';

export const EXTRA_TABS = ['health', 'fillups', 'learn', 'routes', 'compare', 'goals', 'diag', 'report'];
const TITLES = { health: 'Health', fillups: 'Fill-ups', learn: 'Learning', routes: 'Routes', compare: 'Compare cars', goals: 'Goals', diag: 'Diagnostics', report: 'Report' };
let X = null, VID = null;

const day = t => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
const isoDay = t => new Date(t - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const num = v => (v === '' || v == null ? NaN : +String(v).replace(',', '.'));

export function mountExtras(ctx) {
  X = ctx;
  const nav = document.querySelector('nav.tabs'), main = document.querySelector('main') || document.body;
  const before = nav.querySelector('[data-t="reference"]');
  for (const t of EXTRA_TABS) {
    const b = document.createElement('button'); b.className = 'tab'; b.setAttribute('role', 'tab'); b.dataset.t = t; b.textContent = TITLES[t];
    nav.insertBefore(b, before);
    const s = document.createElement('section'); s.className = 'panel band'; s.id = 'p-' + t; s.hidden = true;
    s.innerHTML = `<div class="wrap"><div class="row" style="justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap"><h2 style="margin:0">${TITLES[t]}</h2><label class="f" style="min-width:240px">Car<select data-veh></select></label></div><div data-body style="margin-top:14px"></div></div>`;
    main.appendChild(s);
    s.querySelector('[data-veh]').onchange = e => { VID = e.target.value; renderExtras(t); };
  }
}
const sessionsOf = vid => X.getSESS().filter(s => s.vid === vid && !s.synthetic).sort((a, b) => a.created - b.created);
const body = t => document.querySelector(`#p-${t} [data-body]`);
function carSelect(t) {
  const G = X.getGAR(), ids = Object.keys(G).filter(k => k !== 'demo');
  if (!VID || !G[VID]) VID = X.getCur()?.vid && G[X.getCur().vid] && X.getCur().vid !== 'demo' ? X.getCur().vid : ids[0];
  const sel = document.querySelector(`#p-${t} [data-veh]`);
  sel.innerHTML = ids.map(id => `<option value="${X.esc(id)}"${id === VID ? ' selected' : ''}>${X.esc(G[id].name)}</option>`).join('');
  return VID;
}
const plot = (el, data, layout) => { if (!window.Plotly) { el.textContent = 'Charts are loading…'; return; } el.style.minHeight = '300px'; Plotly.react(el, data, { height: 300, margin: { l: 50, r: 50, t: 20, b: 40 }, paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', font: { color: getComputedStyle(document.body).color }, legend: { orientation: 'h', y: 1.15 }, ...layout }, { displaylogo: false, responsive: true }); };
async function loadAllLogs(vid, btn) {
  const L = await X.store.logs(vid); let n = 0;
  for (const m of L) { if (sessionsOf(vid).some(s => s.storeName === m.name)) continue; if (btn) btn.textContent = `Opening ${++n}/${L.length}…`; try { await X.openStoredLog(vid, m.name, true); } catch (e) { console.warn(e); } }
  return n;
}
const allBtn = (t, vid) => `<button class="btn" data-all>Analyse all ${vid ? 'of this car\'s' : ''} logs in Drive</button>`;
function wireAll(t, vid) { const b = body(t).querySelector('[data-all]'); if (b) b.onclick = async () => { b.disabled = true; await loadAllLogs(vid, b); renderExtras(t); }; }

export async function renderExtras(t) {
  if (!X) return;
  const vid = carSelect(t), el = body(t);
  if (!vid) { el.innerHTML = '<p class="note">Add your cars first (Vehicles tab).</p>'; return; }
  try { await ({ health, fillups, learn, routes, compare, goals, diag, report })[t](vid, el); }
  catch (e) { console.error(e); el.innerHTML = `<p class="note">Could not build this view: ${X.esc(e.message)}</p>`; }
}

// ---------- Health: trends, drift alerts, maintenance before/after ----------
async function health(vid, el) {
  const S = sessionsOf(vid), H = Lr.healthTrends(S), maint = await X.store.items(vid, 'maintenance');
  const f = (v, d = 1) => X.fmt(v, d);
  el.innerHTML = `<p class="note">One row per drive, oldest first. An alert appears when the latest drive moves clearly away from your previous ones. ${allBtn('health', vid)}</p>
   <div data-alerts></div><div data-chart class="plot"></div>
   <div class="scroll"><table><thead><tr><th>Drive</th><th class="n">km</th><th class="n">km/L</th><th class="n">LTFT %</th><th class="n">Idle trim %</th><th class="n">Warm-up min</th><th class="n">Max °C</th><th class="n">O2 switches/min</th><th class="n">Battery at start V</th><th class="n">Idle rpm ±</th></tr></thead><tbody>${H.rows.map(r => `<tr><td>${X.esc(r.name)}</td><td class="n">${f(r.km)}</td><td class="n">${f(r.kml)}</td><td class="n">${f(r.ltft)}</td><td class="n">${f(r.idleTrim)}</td><td class="n">${f(r.warmupMin)}</td><td class="n">${f(r.maxEct, 0)}</td><td class="n">${f(r.o2SwitchPerMin, 0)}</td><td class="n">${f(r.vbatStart, 2)}</td><td class="n">${f(r.idleRpmSd, 0)}</td></tr>`).join('')}</tbody></table></div>
   <h3 style="margin-top:24px">Maintenance</h3>
   <form class="row" data-mform style="gap:8px;flex-wrap:wrap;align-items:end"><label class="f">Date<input type="date" name="d" value="${isoDay(Date.now())}" required></label><label class="f">What<input name="k" placeholder="e.g. thermostat replaced" required style="min-width:240px"></label><label class="f">Note<input name="n" placeholder="workshop, part, cost…"></label><button class="btn pri">Add</button></form>
   <div data-mlist style="margin-top:10px"></div>`;
  el.querySelector('[data-alerts]').innerHTML = H.alerts.length ? H.alerts.map(a => `<div class="chk"><span class="dot warn"></span> <b>${X.esc(a.msg)}</b> <span class="note">(${a.metric}: ${f(a.base, 2)} → ${f(a.now, 2)})</span></div>`).join('') : `<p class="note">${H.rows.length < 3 ? 'Trends need at least 3 drives of this car.' : 'No drift: the latest drive looks like the previous ones.'}</p>`;
  const xs = H.rows.map(r => r.name);
  plot(el.querySelector('[data-chart]'), [
    { x: xs, y: H.rows.map(r => r.maxEct), name: 'Max coolant °C', mode: 'lines+markers' },
    { x: xs, y: H.rows.map(r => r.warmupMin), name: 'Warm-up min', mode: 'lines+markers', yaxis: 'y2' },
    { x: xs, y: H.rows.map(r => r.ltft), name: 'LTFT %', mode: 'lines+markers', yaxis: 'y2' },
    { x: xs, y: H.rows.map(r => r.kml), name: 'km/L', mode: 'lines+markers', yaxis: 'y2' },
  ], { yaxis: { title: '°C' }, yaxis2: { overlaying: 'y', side: 'right' }, xaxis: { showticklabels: false } });
  const ml = el.querySelector('[data-mlist]');
  ml.innerHTML = maint.length ? maint.slice().sort((a, b) => b.at - a.at).map(m => { const ba = Lr.beforeAfter(S, m); return `<div class="chk" style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><div><b>${day(m.at)} · ${X.esc(m.kind)}</b>${m.note ? ` <span class="note">${X.esc(m.note)}</span>` : ''}<div class="note">30 days before → after: ${ba.before.drives}→${ba.after.drives} drives · km/L ${f(ba.before.kml)} → ${f(ba.after.kml)} · max °C ${f(ba.before.maxEct, 0)} → ${f(ba.after.maxEct, 0)} · warm-up ${f(ba.before.warmupMin)} → ${f(ba.after.warmupMin)} min · LTFT ${f(ba.before.ltft)} → ${f(ba.after.ltft)} %</div></div><button class="btn" data-del="${m.id}">Remove</button></div>`; }).join('') : '<p class="note">No maintenance recorded yet.</p>';
  ml.onclick = async e => { const b = e.target.closest('[data-del]'); if (b) { await X.store.removeItem(vid, 'maintenance', b.dataset.del); renderExtras('health'); } };
  el.querySelector('[data-mform]').onsubmit = async e => { e.preventDefault(); const fd = new FormData(e.target); await X.store.addItem(vid, 'maintenance', { at: new Date(fd.get('d') + 'T12:00').getTime(), kind: fd.get('k'), note: fd.get('n') }); renderExtras('health'); };
  wireAll('health', vid);
}

// ---------- Fill-ups: real km/L, calibration, R$/km, ethanol break-even ----------
async function fillups(vid, el) {
  const items = await X.store.items(vid, 'fillups'), S = sessionsOf(vid), st = Lr.fillupStats(items, S), car = X.getGAR()[vid];
  const f = (v, d = 1) => X.fmt(v, d);
  el.innerHTML = `<p class="note">Fill the tank to the top (first click of the pump) and note the odometer each time. Between two full tanks the real consumption is exact, and it calibrates the estimates from your logs.</p>
   <form class="row" data-form style="gap:8px;flex-wrap:wrap;align-items:end">
     <label class="f">Date<input type="date" name="d" value="${isoDay(Date.now())}" required></label>
     <label class="f">Odometer km<input name="o" inputmode="decimal" required style="width:120px"></label>
     <label class="f">Litres<input name="l" inputmode="decimal" required style="width:90px"></label>
     <label class="f">R$ per litre<input name="p" inputmode="decimal" style="width:100px"></label>
     <label class="f">Fuel<select name="fu"><option value="gasolina">Gasolina</option><option value="etanol">Etanol</option></select></label>
     <label class="f" style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" name="full" checked style="width:18px;height:18px;padding:0"> full tank</label>
     <button class="btn pri">Add</button></form>
   <div class="kpis" style="margin-top:14px">
     <div class="kpi"><div class="v">${f(st.kml)}</div><div class="l">real km/L (all legs)</div></div>
     <div class="kpi"><div class="v">${isFinite(st.rsPerKm) ? 'R$ ' + f(st.rsPerKm, 2) : '—'}</div><div class="l">cost per km</div></div>
     <div class="kpi"><div class="v">${isFinite(st.breakEven) ? f(st.breakEven * 100, 0) + ' %' : '—'}</div><div class="l">ethanol pays off below this % of the gasoline price</div></div>
     <div class="kpi"><div class="v">${st.cal ? f(st.cal, 2) : '—'}</div><div class="l">fuel-estimate calibration (now ${f(car.cal || 1, 2)})</div></div>
   </div>
   ${st.cal && Math.abs(st.cal - (car.cal || 1)) > 0.03 ? `<button class="btn pri" data-cal>Apply calibration ${f(st.cal, 2)} to this car</button>` : ''}
   <div class="scroll" style="margin-top:12px"><table><thead><tr><th>Leg</th><th>Fuel</th><th class="n">km</th><th class="n">L</th><th class="n">real km/L</th><th class="n">logs said</th><th class="n">logs cover</th><th class="n">R$/km</th></tr></thead><tbody>${st.legs.map(l => `<tr><td>${day(l.from)} → ${day(l.to)}</td><td>${l.fuel}</td><td class="n">${f(l.km, 0)}</td><td class="n">${f(l.L)}</td><td class="n"><b>${f(l.kml)}</b></td><td class="n">${f(l.logKml / (car.cal || 1))}</td><td class="n">${f(l.coverage * 100, 0)} %</td><td class="n">${f(l.rsPerKm, 2)}</td></tr>`).join('') || '<tr><td colspan="8" class="note">Two full-tank fill-ups make the first leg.</td></tr>'}</tbody></table></div>
   <h3 style="margin-top:18px">All fill-ups</h3><div data-list></div>`;
  el.querySelector('[data-list]').innerHTML = items.slice().sort((a, b) => b.at - a.at).map(x => `<div class="chk" style="display:flex;justify-content:space-between"><span>${day(x.at)} · ${f(x.odometer, 0)} km · ${f(x.litres)} L ${x.fuel} ${x.price ? '· R$ ' + f(x.price, 2) + '/L' : ''}${x.full ? '' : ' · partial'}</span><button class="btn" data-del="${x.id}">Remove</button></div>`).join('') || '<p class="note">None yet.</p>';
  el.querySelector('[data-list]').onclick = async e => { const b = e.target.closest('[data-del]'); if (b) { await X.store.removeItem(vid, 'fillups', b.dataset.del); await X.refreshPrices?.(); renderExtras('fillups'); } };
  el.querySelector('[data-form]').onsubmit = async e => { e.preventDefault(); const d = new FormData(e.target); await X.store.addItem(vid, 'fillups', { at: new Date(d.get('d') + 'T12:00').getTime(), odometer: num(d.get('o')), litres: num(d.get('l')), price: num(d.get('p')) || 0, fuel: d.get('fu'), full: !!d.get('full') }); await X.refreshPrices?.(); renderExtras('fillups'); };
  const cb = el.querySelector('[data-cal]'); if (cb) cb.onclick = async () => { car.cal = +st.cal.toFixed(3); await X.store.saveVehicle(JSON.parse(JSON.stringify(car))); X.getSESS().forEach(s => { if (s.vid === vid) X.A.rebuild(s); }); X.toast('Calibration applied: fuel estimates for this car now match your fill-ups.'); renderExtras('fillups'); };
}

// ---------- Learning: self-tuning coach, efficiency map, road knowledge, A/B experiments ----------
async function learn(vid, el) {
  const S = sessionsOf(vid), car = X.getGAR()[vid];
  const coach = (await X.store.getDoc(vid, 'coach')) || null;
  const base = coach?.floor ? coach : { floor: { light: car.coachMinRpm || 1500, med: (car.coachMinRpm || 1500) + 300, heavy: Math.min((car.coachMinRpm || 1500) + 800, 3200) } };
  const tune = Lr.selfTune(S, base), eff = Lr.efficiencyMap(S), log = await X.store.items(vid, 'changelog');
  X.A.setSessions(X.getSESS());
  const eco = F.learnEcoBand(vid), coast = F.learnCoastDecel(S), runs = F.bestRuns(S), tyres = F.tyreCheck(S), idleB = F.learnIdleBaseline(S);
  const exps = await X.store.items(vid, 'experiments');
  if (S.length) X.store.putDoc(vid, 'learning', { stops: F.learnStops(S), coastDecel: coast, ecoBand: eco, idleBaseline: idleB, bestRuns: runs, from: S.length, at: Date.now() }).catch(e => console.warn(e));
  const f = (v, d = 1) => X.fmt(v, d);
  el.innerHTML = `<p class="note">Learned from the ${S.length} open log${S.length === 1 ? '' : 's'} of this car. ${allBtn('learn', vid)}</p>
   <div class="grid2" style="align-items:start">
    <div class="card p"><h3 style="margin-top:0">Self-tuning shift points</h3>
     <p class="note">Floors the phone coach uses now: gentle ${base.floor.light} · medium ${base.floor.med} · heavy ${base.floor.heavy} rpm.</p>
     ${tune.changes.length ? tune.changes.map(c => `<div class="chk">${c.band}: ${c.from} → <b>${c.to}</b> rpm <div class="note">${X.esc(c.reason)} · ${X.esc(c.data)}</div></div>`).join('') + '<button class="btn pri" data-apply>Apply and send to the phone</button>' : '<p class="note">No change suggested: needs ≥ 3 minutes in at least two rpm bands per throttle level, or the current floors are already the cheapest.</p>'}
     <h4>Changelog</h4>${log.length ? log.slice().reverse().map(c => `<div class="note">${day(c.at)} · ${c.band} ${c.from} → ${c.to} rpm · ${X.esc(c.reason)}</div>`).join('') : '<p class="note">No changes yet.</p>'}
    </div>
    <div class="card p"><h3 style="margin-top:0">What else the coach learned</h3>
     <div class="note">Eco cruising speed: <b>${eco ? eco.lo + '–' + eco.hi + ' km/h' : 'needs more steady driving'}</b></div>
     <div class="note">Coast-down in gear (for “stop ahead”): <b>${f(coast, 2)} m/s²</b></div>
     <div class="note">Warm idle baseline (A/C detection): <b>${f(idleB.load, 0)} % load at ${f(idleB.rpm, 0)} rpm</b></div>
     <div class="note">Routes with a best run (ghost): <b>${Object.keys(runs).length}</b> ${Object.values(runs).map(r => `· ${f(r.km)} km @ ${f(r.kml)} km/L`).join(' ')}</div>
     <div class="note">Tyres (OBD ÷ GPS speed): ${tyres.rows.length ? tyres.rows.map(r => f(r.ratio, 3)).join(' ') : 'needs GPS speed in the logs'} ${tyres.alert ? '<b style="color:var(--bad)">· rolling radius dropped: check tyre pressure</b>' : ''}</div>
    </div>
   </div>
   <h3 style="margin-top:20px">Engine efficiency map</h3>
   <p class="note">Fuel per unit of engine work in each rpm × load cell, relative to your engine's best cell (1.00). Sweet spot: ${eff.sweet ? `<b>${eff.sweet.rpm}–${eff.sweet.rpm + eff.rpmStep} rpm at ${eff.sweet.load}–${eff.sweet.load + eff.loadStep} % load</b>` : '—'}.</p>
   <div data-eff class="plot"></div>
   <h3 style="margin-top:20px">A/B experiments</h3>
   <p class="note">On a route you repeat, the phone alternates two shift strategies; after enough runs this shows which is really cheaper in your traffic.</p>
   <form class="row" data-exp style="gap:8px;flex-wrap:wrap;align-items:end"><label class="f">Route<select name="r">${Object.entries(runs).map(([id, r]) => `<option value="${X.esc(id)}">${f(r.km)} km route (best ${f(r.kml)} km/L)</option>`).join('') || '<option value="">no repeated routes yet</option>'}</select></label><label class="f">A: gentle floor<input name="a" value="${base.floor.light}" style="width:90px"></label><label class="f">B: gentle floor<input name="b" value="${base.floor.light + 300}" style="width:90px"></label><button class="btn pri"${Object.keys(runs).length ? '' : ' disabled'}>Start experiment</button></form>
   <div data-exps style="margin-top:8px">${exps.map(e => { const r = Lr.experimentResult(e, e.runs || []); return `<div class="chk"><b>${X.esc(e.name)}</b> · ${(e.runs || []).length} runs · ${r.rows.map(x => `${x.variant}: ${f(x.kml)} km/L (${x.runs})`).join(' vs ')} ${r.winner ? `· <b>${r.winner} wins by ${f(r.diffPct)} %</b>` : r.enough ? '· no clear winner yet' : '· needs more runs'}</div>`; }).join('') || '<p class="note">None running.</p>'}</div>`;
  if (eff.cells.length) {
    const rpms = [...new Set(eff.cells.map(c => c.rpm))].sort((a, b) => a - b), loads = [...new Set(eff.cells.map(c => c.load))].sort((a, b) => a - b);
    const z = loads.map(l => rpms.map(r => eff.cells.find(c => c.rpm === r && c.load === l)?.rel ?? null));
    plot(el.querySelector('[data-eff]'), [{ type: 'heatmap', x: rpms.map(r => r + eff.rpmStep / 2), y: loads.map(l => l + eff.loadStep / 2), z, colorscale: [[0, '#1a9850'], [0.3, '#fee08b'], [1, '#d73027']], zmin: 1, zmax: 2, colorbar: { title: '×best' }, hovertemplate: '%{x} rpm · %{y} % load<br>%{z:.2f} × best<extra></extra>' }], { xaxis: { title: 'rpm' }, yaxis: { title: 'load %' } });
  } else el.querySelector('[data-eff]').innerHTML = '<p class="note">Needs logs with engine load and fuel data.</p>';
  const ap = el.querySelector('[data-apply]');
  if (ap) ap.onclick = async () => {
    const doc = { ...(coach || {}), ...(X.A.coachProfile(S[S.length - 1]) || {}), floor: tune.profile.floor };
    await X.store.putDoc(vid, 'coach', doc);
    for (const c of tune.changes) await X.store.addItem(vid, 'changelog', c);
    X.toast('New shift points saved: the phone picks them up at its next sync.'); renderExtras('learn');
  };
  el.querySelector('[data-exp]').onsubmit = async e => {
    e.preventDefault(); const d = new FormData(e.target); if (!d.get('r')) return;
    await X.store.addItem(vid, 'experiments', { name: `Route ${String(d.get('r')).slice(0, 12)}… · ${d.get('a')} vs ${d.get('b')} rpm`, route: d.get('r'), variants: [{ name: 'A', floor: { light: +d.get('a') } }, { name: 'B', floor: { light: +d.get('b') } }], minRuns: 4, runs: [], start: Date.now() });
    X.toast('Experiment saved: the phone will alternate A and B on that route.'); renderExtras('learn');
  };
  wireAll('learn', vid);
}

// ---------- Compare cars ----------
async function compare(vid, el) {
  const G = X.getGAR(), ids = Object.keys(G).filter(k => k !== 'demo');
  const rows = [];
  for (const id of ids) { const s = Lr.vehicleSummary(sessionsOf(id)), fu = Lr.fillupStats(await X.store.items(id, 'fillups')); rows.push({ id, name: G[id].name, ...s, realKml: fu.kml, rsPerKm: fu.rsPerKm }); }
  const f = (v, d = 1) => X.fmt(v, d);
  el.innerHTML = `<p class="note">Each car only with its own data. Open (or analyse) more logs of each car for a fairer comparison.</p>
   <div class="scroll"><table><thead><tr><th>Car</th><th class="n">Drives</th><th class="n">km</th><th class="n">km/L (logs)</th><th class="n">km/L (fill-ups)</th><th class="n">R$/km</th><th class="n">Idle %</th><th class="n">Eco score</th><th class="n">Median upshift</th></tr></thead><tbody>${rows.map(r => `<tr><td><b>${X.esc(r.name)}</b></td><td class="n">${r.drives}</td><td class="n">${f(r.km)}</td><td class="n">${f(r.kml)}</td><td class="n">${f(r.realKml)}</td><td class="n">${f(r.rsPerKm, 2)}</td><td class="n">${f(r.idlePct, 0)}</td><td class="n">${f(r.score, 0)}</td><td class="n">${f(r.medianUpshift, 0)} rpm</td></tr>`).join('')}</tbody></table></div>
   <div class="row" style="margin-top:10px;gap:8px">${ids.map(id => `<button class="btn" data-load="${X.esc(id)}">Analyse all logs of ${X.esc(G[id].name)}</button>`).join('')}</div>`;
  el.onclick = async e => { const b = e.target.closest('[data-load]'); if (b) { b.disabled = true; await loadAllLogs(b.dataset.load, b); renderExtras('compare'); } };
}

// ---------- Routes: which way of driving a regular trip costs the least ----------
const RCOL = ['#2a9d8f', '#e76f51', '#3d7bd9', '#d4a017', '#8d5fd3', '#6b8e23'];
async function routes(vid, el) {
  const S = sessionsOf(vid), f = (v, d = 1) => X.fmt(v, d);
  const fills = (await X.store.items(vid, 'fillups')).slice().sort((a, b) => b.at - a.at), lastS = S.slice().sort((a, b) => (b.created || 0) - (a.created || 0))[0];
  const bp = blendPrice(X.A.getPrices(), lastS?.profile?.eth ?? X.getGAR()[vid]?.eth ?? 0), price = isFinite(bp) ? bp : 0;
  const meta = Object.fromEntries((await X.store.logs(vid)).map(m => [m.name.replace(/\.csv$/i, ''), m]));
  const drives = S.map(s => { const G = s.grid; if (!G?.lat || !G?.lon) return null;
    return driveRoute({ name: s.name, start: startFromName(s.name) || meta[s.name]?.start || null, lat: G.lat, lon: G.lon, t: G.t, speed: G.speed, L: s.fuel?.L, km: s.fuel?.km, idleT: s.fuel?.idleT }); }).filter(Boolean);
  const T = compareRoutes(drives, { price });
  const calibrated = fills.length >= 2;
  const money = L => price ? 'R$ ' + f(L * price, 2) : f(L * 1000, 0) + ' mL';
  const head = `<p class="note">Drives are grouped by where they start and end, then by the path taken. For each regular trip you see what each way you've driven costs, so you can pick the cheapest one. ${calibrated ? '' : '<b>Fuel figures are estimates until you log two fill-ups</b> (Fill-ups tab); the comparison between routes is still fair, since every route uses the same estimate. '}${price ? `Cost uses your fuel price, R$ ${f(price, 2)}/L.` : 'Add your fuel prices (Fuel tab) or a fill-up with its price to see costs in R$.'} ${allBtn('routes', vid)}</p>`;
  if (!T.length) { el.innerHTML = head + `<p class="note">${drives.length ? 'No drives with enough fuel data yet.' : 'No open drives of this car have GPS. Open (or analyse) its logs first.'}</p>`; wireAll('routes', vid); return; }
  const one = T.filter(t => t.n < 2), Tm = T.filter(t => t.n >= 2);
  const cards = Tm.map((t, i) => {
    const V = t.variants, title = `${t.loop ? 'Round trip' : 'Trip'} ${i + 1} · ${t.n} drive${t.n > 1 ? 's' : ''} · about ${f(V[0].km)} km`;
    let verdict;
    if (V.length > 1 && t.savePerTrip > 0.005) {
      const k = V.indexOf(t.usual) + 1;
      verdict = `<b>Route 1 is the cheapest</b>: ${money(t.savePerTrip)} less per trip than your usual Route ${k}, ${t.extraMin > 0.3 ? `${f(t.extraMin)} min slower` : t.extraMin < -0.3 ? `and ${f(-t.extraMin)} min faster` : 'about the same time'}.${t.recent > 1 ? ` At your ${t.recent} trips in the last 30 days that's ${money(t.savePerMonth)} a month.` : ''}`;
    } else if (V.length > 1) verdict = `<b>You already drive the cheapest way</b> (Route 1).`;
    else {
      const H = V[0].hours.filter(h => h.n >= 1);
      const lo = H.slice().sort((a, b) => a.L - b.L)[0], hi = H.slice().sort((a, b) => b.L - a.L)[0];
      verdict = H.length > 1 && hi.L > lo.L * 1.1 ? `<b>Departure time matters here</b>: leaving around ${hi.h}h used ${money(hi.L)}, around ${lo.h}h ${money(lo.L)}.` : `Only one way driven so far. Try another way next time and it will be compared here.`;
    }
    const rows = V.map((v, j) => `<tr><td><span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${RCOL[j % RCOL.length]};vertical-align:-1px"></span> Route ${j + 1}${v === t.usual && V.length > 1 ? ' <span class="note">(usual)</span>' : ''}</td><td class="n">${v.n}</td><td class="n">${f(v.km)}</td><td class="n">${f(v.min)}</td><td class="n">${f(v.stops, 0)}</td><td class="n">${f(v.idleMin)}</td><td class="n">${f(v.L * 1000, 0)}</td><td class="n">${f(v.kml)}</td>${price ? `<td class="n">${f(v.cost, 2)}</td>` : ''}</tr>`).join('');
    return `<div class="card" style="margin-top:16px"><h3 style="margin:0 0 6px">${title}</h3><p style="margin:0 0 10px">${verdict}</p>
      <div class="scroll"><table><thead><tr><th>Way</th><th class="n">Drives</th><th class="n">km</th><th class="n">min</th><th class="n">Stops</th><th class="n">Idle min</th><th class="n">mL</th><th class="n">km/L</th>${price ? '<th class="n">R$</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>
      <div class="plot" data-rmap="${i}" style="height:320px;margin-top:10px"></div></div>`;
  }).join('');
  const ones = one.length ? `<div class="card" style="margin-top:16px"><h3 style="margin:0 0 6px">Trips driven once so far</h3><p class="note" style="margin:0 0 8px">Repeat one of these (by the same or another way) and it gets its own comparison above.</p><div class="scroll"><table><thead><tr><th>Drive</th><th class="n">km</th><th class="n">min</th><th class="n">Stops</th><th class="n">mL</th><th class="n">km/L</th>${price ? '<th class="n">R$</th>' : ''}</tr></thead><tbody>${one.map(t => { const v = t.variants[0], d = t.drives[0]; return `<tr><td>${d.start ? day(d.start) + ' ' + new Date(d.start).toTimeString().slice(0, 5) : X.esc(d.name)}${t.loop ? ' <span class="note">(round trip)</span>' : ''}</td><td class="n">${f(v.km)}</td><td class="n">${f(v.min)}</td><td class="n">${f(v.stops, 0)}</td><td class="n">${f(v.L * 1000, 0)}</td><td class="n">${f(v.kml)}</td>${price ? `<td class="n">${f(v.cost, 2)}</td>` : ''}</tr>`; }).join('')}</tbody></table></div></div>` : '';
  el.innerHTML = head + (Tm.length ? '' : `<p class="note"><b>No trip repeated yet.</b> Once you drive the same trip twice (say home → university), its routes are compared here.</p>`) + cards + ones + `<p class="note" style="margin-top:14px">Values are medians over the drives of each way. Stops and idle time are where city fuel goes: a way with fewer lights often wins even if it's a bit longer.</p>`;
  wireAll('routes', vid);
  if (!window.Plotly) return;
  const dark = matchMedia('(prefers-color-scheme: dark)').matches || document.documentElement.dataset.theme === 'dark';
  Tm.forEach((t, i) => {
    const div = el.querySelector(`[data-rmap="${i}"]`); if (!div) return;
    const all = t.variants.flatMap(v => v.pts), la = all.map(p => p[0]), lo = all.map(p => p[1]);
    const span = Math.max(Math.max(...la) - Math.min(...la), (Math.max(...lo) - Math.min(...lo)) * 0.6, 0.002);
    const zoom = Math.max(10, Math.min(16, Math.log2(360 / span) - 1.6));
    const tr = t.variants.map((v, j) => ({ type: 'scattermap', mode: 'lines', name: 'Route ' + (j + 1), lat: v.pts.map(p => p[0]), lon: v.pts.map(p => p[1]), line: { width: j ? 4 : 6, color: RCOL[j % RCOL.length] } }));
    tr.push({ type: 'scattermap', mode: 'markers+text', lat: [t.a[0], t.b[0]], lon: [t.a[1], t.b[1]], text: t.loop ? ['Start/end', ''] : ['Start', 'End'], textposition: 'top right', marker: { size: 11, color: dark ? '#fff' : '#222' }, showlegend: false, hoverinfo: 'skip' });
    try { Plotly.react(div, tr, { height: 320, margin: { l: 0, r: 0, t: 0, b: 0 }, paper_bgcolor: 'rgba(0,0,0,0)', legend: { orientation: 'h', y: 1.08 }, map: { style: dark ? 'carto-darkmatter' : 'carto-positron', center: { lat: (Math.max(...la) + Math.min(...la)) / 2, lon: (Math.max(...lo) + Math.min(...lo)) / 2 }, zoom } }, { displaylogo: false, responsive: true }); }
    catch { div.innerHTML = '<p class="note">Map unavailable offline.</p>'; }
  });
}

// ---------- Goals and weekly report ----------
async function goals(vid, el) {
  const S = sessionsOf(vid), W = Lr.weekly(S), G = await X.store.items(vid, 'goals'), P = Lr.goalProgress(G, W);
  const f = (v, d = 1) => X.fmt(v, d);
  el.innerHTML = `<form class="row" data-form style="gap:8px;flex-wrap:wrap;align-items:end"><label class="f">Goal<select name="m">${Object.entries(Lr.GOAL_METRICS).map(([k, m]) => `<option value="${k}">${m.label} (${m.better})</option>`).join('')}</select></label><label class="f">Target<input name="t" inputmode="decimal" required style="width:90px"></label><button class="btn pri">Add goal</button> ${allBtn('goals', vid)}</form>
   <div style="margin-top:10px">${P.map(g => `<div class="chk" style="display:flex;justify-content:space-between"><span><span class="dot ${g.met == null ? 'na' : g.met ? 'ok' : 'warn'}"></span> ${Lr.GOAL_METRICS[g.metric].label} ${Lr.GOAL_METRICS[g.metric].better === 'lower' ? '≤' : '≥'} ${g.target} · this week ${f(g.value)}</span><button class="btn" data-del="${g.id}">Remove</button></div>`).join('') || '<p class="note">No goals yet, e.g. “idle share % ≤ 10”.</p>'}</div>
   <div data-chart class="plot"></div>
   <div class="scroll"><table><thead><tr><th>Week of</th><th class="n">Drives</th><th class="n">km</th><th class="n">km/L</th><th class="n">Idle %</th><th class="n">Eco score</th></tr></thead><tbody>${W.slice().reverse().map(w => `<tr><td>${day(w.week)}</td><td class="n">${w.drives}</td><td class="n">${f(w.km)}</td><td class="n">${f(w.kml)}</td><td class="n">${f(w.idlePct, 0)}</td><td class="n">${f(w.score, 0)}</td></tr>`).join('')}</tbody></table></div>
   <p class="note">For a written weekly review, ask the OBD Lab artifact in Claude to “review my last week of drives”: it reads the same Drive folder.</p>`;
  plot(el.querySelector('[data-chart]'), [{ x: W.map(w => day(w.week)), y: W.map(w => w.kml), name: 'km/L', type: 'bar' }, { x: W.map(w => day(w.week)), y: W.map(w => w.idlePct), name: 'idle %', mode: 'lines+markers', yaxis: 'y2' }], { yaxis2: { overlaying: 'y', side: 'right' } });
  el.querySelector('[data-form]').onsubmit = async e => { e.preventDefault(); const d = new FormData(e.target); await X.store.addItem(vid, 'goals', { metric: d.get('m'), target: num(d.get('t')) }); renderExtras('goals'); };
  el.onclick = async e => { const b = e.target.closest('[data-del]'); if (b) { await X.store.removeItem(vid, 'goals', b.dataset.del); renderExtras('goals'); } };
  wireAll('goals', vid);
}

// ---------- Diagnostics: codes read by the phone, readiness, vehicle info ----------
async function diag(vid, el) {
  const codes = await X.store.items(vid, 'codes'), car = X.getGAR()[vid];
  const last = codes.slice().sort((a, b) => b.at - a.at)[0];
  el.innerHTML = `<p class="note">The phone app reads trouble codes and readiness when it connects (and on demand). Every reading is kept here with its date, so codes that come and go are not lost.</p>
   <div class="kpis"><div class="kpi"><div class="v">${last ? (last.stored?.length || 0) : '—'}</div><div class="l">stored codes (latest read)</div></div><div class="kpi"><div class="v">${last ? (last.pending?.length || 0) : '—'}</div><div class="l">pending codes</div></div><div class="kpi"><div class="v">${last ? (last.mil ? 'ON' : 'off') : '—'}</div><div class="l">check-engine light</div></div><div class="kpi"><div class="v">${(car.identity?.vins || []).length ? 'known' : '—'}</div><div class="l">VIN</div></div></div>
   ${last?.readiness ? `<h3>Readiness monitors (${day(last.at)})</h3>${last.readiness.map(m => `<span class="chip" style="margin:3px">${m.complete ? '✓' : '…'} ${X.esc(m.name)}</span>`).join('')}` : ''}
   <h3>History</h3>${codes.length ? codes.slice().sort((a, b) => b.at - a.at).map(c => `<div class="chk"><b>${day(c.at)}</b> · ${[...(c.stored || []).map(x => x + ' stored'), ...(c.pending || []).map(x => x + ' pending'), ...(c.permanent || []).map(x => x + ' permanent')].map(x => `<span title="${X.esc(describeDtc(x.split(' ')[0]))}">${x}</span>`).join(', ') || (c.freeze ? '' : 'no codes')}${c.cleared ? ' · <b>codes cleared</b>' : ''}${c.freeze ? ' · <b>freeze frame</b> ' + Object.entries(c.freeze).map(([k, v]) => `${X.esc(k)} ${typeof v === 'number' ? X.fmt(v, 1) : X.esc(v)}`).join(' · ') : ''}<div class="note">${[...(c.stored || []), ...(c.pending || [])].map(x => `${x}: ${X.esc(describeDtc(x))}`).join(' · ')}</div></div>`).join('') : '<p class="note">No readings yet: connect the phone app to this car.</p>'}
   <h3>Look up a code</h3><input data-lookup placeholder="e.g. P0128" style="max-width:200px"> <span data-lout class="note"></span>`;
  el.querySelector('[data-lookup]').oninput = e => { el.querySelector('[data-lout]').textContent = describeDtc(e.target.value.trim().toUpperCase()); };
}

// ---------- Report for the mechanic (print → PDF) ----------
async function report(vid, el) {
  const car = X.getGAR()[vid], S = sessionsOf(vid), cur = X.getCur()?.vid === vid ? X.getCur() : S[S.length - 1];
  el.innerHTML = `<p class="note">A one-page summary to show at the workshop: car, the main findings of the latest drive, health trends, recent codes and maintenance. Opens in a new tab; use Print → Save as PDF.</p><button class="btn pri" data-go>Open printable report</button>`;
  el.querySelector('[data-go]').onclick = async () => {
    const H = Lr.healthTrends(S), codes = (await X.store.items(vid, 'codes')).sort((a, b) => b.at - a.at).slice(0, 5), maint = (await X.store.items(vid, 'maintenance')).sort((a, b) => b.at - a.at).slice(0, 6), fu = Lr.fillupStats(await X.store.items(vid, 'fillups'));
    const f = (v, d = 1) => X.fmt(v, d), e = X.esc;
    const checks = cur ? cur.checks.filter(c => c.s === 'bad' || c.s === 'warn') : [];
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Relatório · ${e(car.name)}</title><style>body{font:12px/1.45 system-ui,sans-serif;margin:18mm;color:#111}h1{font-size:20px;margin:0}h2{font-size:14px;margin:16px 0 6px;border-bottom:1px solid #ccc}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #eee;padding:3px 5px;text-align:left}.b{color:#b00020;font-weight:700}.w{color:#9a6700;font-weight:700}@media print{button{display:none}}</style></head><body>
      <button onclick="print()">Imprimir / salvar PDF</button>
      <h1>Relatório de diagnóstico · ${e(car.name)}</h1><div>${e(car.engine || '')} · gerado em ${new Date().toLocaleString('pt-BR')}${(car.identity?.vins || [])[0] ? ' · VIN ' + e(car.identity.vins[0]) : ''}</div>
      <h2>Principais achados (último registro${cur ? ': ' + e(cur.name) : ''})</h2>${checks.length ? '<ul>' + checks.map(c => `<li class="${c.s === 'bad' ? 'b' : 'w'}">${e(c.t)} <span style="font-weight:400;color:#444">(${e(c.v)})</span></li>`).join('') + '</ul>' : '<p>Nenhum alerta no último registro.</p>'}
      ${H.alerts.length ? '<h2>Mudanças em relação aos registros anteriores</h2><ul>' + H.alerts.map(a => `<li>${e(a.msg)}: ${f(a.base, 1)} → ${f(a.now, 1)}</li>`).join('') + '</ul>' : ''}
      <h2>Tendências (por registro)</h2><table><tr><th>Registro</th><th>Temp. máx. °C</th><th>Aquecimento min</th><th>LTFT %</th><th>km/L</th></tr>${H.rows.slice(-8).map(r => `<tr><td>${e(r.name)}</td><td>${f(r.maxEct, 0)}</td><td>${f(r.warmupMin)}</td><td>${f(r.ltft)}</td><td>${f(r.kml)}</td></tr>`).join('')}</table>
      <h2>Códigos de falha</h2>${codes.length ? codes.map(c => `<div>${new Date(c.at).toLocaleDateString('pt-BR')}: ${[...(c.stored || []), ...(c.pending || [])].map(x => `${x} (${e(describeDtc(x))})`).join(', ') || 'sem códigos'}</div>`).join('') : '<p>Nenhuma leitura registrada.</p>'}
      <h2>Manutenção registrada</h2>${maint.length ? maint.map(m => `<div>${new Date(m.at).toLocaleDateString('pt-BR')}: ${e(m.kind)} ${m.note ? '· ' + e(m.note) : ''}</div>`).join('') : '<p>Nenhuma.</p>'}
      ${isFinite(fu.kml) ? `<h2>Consumo real (abastecimentos)</h2><p>${f(fu.kml)} km/L · R$ ${f(fu.rsPerKm, 2)}/km</p>` : ''}
      <p style="margin-top:20px;color:#666">Gerado pelo OBD Lab a partir de dados OBD-II (ELM327). Leituras de sensores, não substituem diagnóstico profissional.</p></body></html>`;
    const w = window.open('', '_blank'); if (w) { w.document.write(html); w.document.close(); } else X.save(`relatorio-${Date.now()}.html`, html);
  };
}
