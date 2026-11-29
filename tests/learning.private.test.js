// Runs the learning engine and feature learners on the owner's real logs (private fixtures).
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import * as A from '../src/core/analysis.js';
import * as Lr from '../src/core/learning.js';
import * as F from '../src/core/features.js';

const DIR = new URL('./private/', import.meta.url).pathname;
const has = fs.existsSync(DIR + 'vehicles.json');
(has ? describe : describe.skip)('learning on real logs', () => {
  const veh = has ? JSON.parse(fs.readFileSync(DIR + 'vehicles.json', 'utf8')) : {};
  A.setGarage(JSON.parse(JSON.stringify(veh)));
  const logs = ['log1.csv', 'log5_set.csv', 'log6_repeat.csv', 'log3_carscanner.csv'];
  const S = has ? logs.map(l => { const P = A.parseText(fs.readFileSync(DIR + l, 'utf8')); return A.makeSession(l, P.format, P.sigs, { vid: process.env.OBD_TEST_VID || Object.keys(veh).at(-1) }); }) : [];
  A.setSessions(S);
  it('health trends', () => { const h = Lr.healthTrends(S); expect(h.rows.length).toBe(4); console.log(JSON.stringify(h.rows.map(r => ({ n: r.name, ltft: r.ltft?.toFixed?.(1), wm: r.warmupMin?.toFixed?.(1), ect: r.maxEct, o2: r.o2SwitchPerMin?.toFixed?.(1), kml: r.kml?.toFixed?.(1) })))); });
  it('self-tune', () => { const r = Lr.selfTune(S, { floor: { light: 1500, med: 1800, heavy: 2300 } }); console.log(JSON.stringify(r.changes), JSON.stringify(r.profile.floor)); expect(r.profile.floor.light).toBeGreaterThanOrEqual(1200); });
  it('efficiency map', () => { const m = Lr.efficiencyMap(S); console.log('cells', m.cells.length, 'sweet', JSON.stringify(m.sweet)); expect(m.cells.length).toBeGreaterThan(3); });
  it('features learners', () => {
    const stops = F.learnStops(S); console.log('stops', Object.keys(stops).length, 'coast', F.learnCoastDecel(S).toFixed(2), 'eco', JSON.stringify(F.learnEcoBand(S[0].vid)), 'idle', JSON.stringify(F.learnIdleBaseline(S)));
    const runs = F.bestRuns(S); console.log('routes', Object.keys(runs).length);
    const tc = F.tyreCheck(S); console.log('tyre', tc.rows.map(r => r.ratio.toFixed(3)).join(' '));
    expect(Object.keys(stops).length).toBeGreaterThan(0);
  });
  it('weekly + summary', () => { const w = Lr.weekly(S); console.log(JSON.stringify(w.map(x => ({ wk: new Date(x.week).toISOString().slice(0, 10), d: x.drives, kml: x.kml?.toFixed(1), idle: x.idlePct?.toFixed(0) })))); console.log(JSON.stringify(Lr.vehicleSummary(S))); });
});
