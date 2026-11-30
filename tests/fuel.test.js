import { describe, it, expect } from 'vitest';
import { blend, ethFromEcu, trimFactor, airFromAbsLoad, airSpeedDensity, litresPerHour, currentPrices, blendPrice, tankBlend } from '../src/core/fuelcalc.js';
import { fillupStats } from '../src/core/learning.js';
import * as A from '../src/core/analysis.js';
import { createSession, pumpJs } from '../src/core/session.js';
import { createSimLink } from '../src/core/sim.js';
import { memoryStore, createCoach, normalizeProfile } from '../src/core/coach.js';
import { summaryFromLog } from '../src/core/replay.js';

describe('fuel maths', () => {
  it('blends Brazilian pump fuels', () => {
    expect(blend(0).afr).toBeCloseTo(12.9, 1);          // gasolina C (E30)
    expect(blend(0, 32).afr).toBeLessThan(blend(0, 30).afr);   // a station's E32: a bit more ethanol, lower AFR
    expect(blend(100).afr).toBeCloseTo(8.4, 2);         // etanol hidratado
    expect(blend(50).afr).toBeGreaterThan(8.4);
    expect(blend(50).afr).toBeLessThan(12.9);
  });
  it('maps the ECU ethanol reading to the tank blend', () => {
    expect(ethFromEcu(21.6)).toBe(0);                   // a Kwid on gasolina C reported 21.6 %
    expect(ethFromEcu(30)).toBe(0);
    expect(ethFromEcu(100)).toBe(100);                  // an Onix on etanol reported 100 %
    expect(ethFromEcu(62.5)).toBe(50);
  });
  it('turns absolute load into the ECU air mass (SAE J1979 PID 43)', () => {
    // a real Onix 1.0 sample: 26.67 % absolute load at 912 rpm with the MAF reading ~2.4 g/s
    expect(airFromAbsLoad(26.67, 912, 999)).toBeCloseTo(2.4, 1);
    // at 100 % VE and standard air, absolute load is 100 %
    expect(airFromAbsLoad(100, 3000, 1000)).toBeCloseTo(airSpeedDensity(101.325, 25, 3000, 1000, 1), 1);
  });
  it('applies trims and lambda, capped', () => {
    expect(trimFactor(5, 4)).toBeCloseTo(1.09);
    expect(trimFactor(NaN, 4)).toBeCloseTo(1.04);
    expect(trimFactor(30, 20)).toBeCloseTo(1.25);
    const base = litresPerHour(10, { fuel: blend(0) });
    expect(litresPerHour(10, { stft: 10, fuel: blend(0) }) / base).toBeCloseTo(1.1);
    expect(litresPerHour(10, { lambda: 0.9, fuel: blend(0) }) / base).toBeCloseTo(1 / 0.9);
  });
  it('works out the tank blend from the fill-ups', () => {
    const f = [{ at: 1, fuel: 'etanol', litres: 40, full: true }, { at: 2, fuel: 'gasolina', litres: 40, full: true }];
    expect(tankBlend(f, 0, 50)).toBeNull();
    expect(tankBlend(f, 1, 50)).toBe(100);
    expect(tankBlend(f, 5, 50)).toBe(20);               // 10 L of etanol left + 40 L of gasolina
  });
  it('picks the newest price per fuel and prices a blend', () => {
    const doc = { gasolina: { price: 6.1, at: 100 }, etanol: { price: 4.2, at: 100 } };
    const fills = [{ at: 200, fuel: 'etanol', price: 4.5 }, { at: 50, fuel: 'gasolina', price: 5.9 }, { at: 300, fuel: 'gasolina', price: 0 }];
    const P = currentPrices(doc, fills);
    expect(P.gasolina).toMatchObject({ price: 6.1, src: 'typed' });
    expect(P.etanol).toMatchObject({ price: 4.5, src: 'fill-up' });
    expect(blendPrice(P, 0)).toBe(6.1);
    expect(blendPrice(P, 100)).toBe(4.5);
    expect(blendPrice(P, 50)).toBeCloseTo(5.3);
    expect(blendPrice({ gasolina: P.gasolina }, 50)).toBeNaN();
  });
});

// a short synthetic Torque-style log: steady 40 km/h for 10 minutes
function synthLog({ maf = true, absLoad = false, ethanol = null, ltft = 0 } = {}) {
  const h = ['Device Time', 'Engine RPM(rpm)', 'Speed (OBD)(km/h)', 'Intake Manifold Pressure(kPa)', 'Intake Air Temperature(°C)', 'Engine Coolant Temperature(°C)',
    ...(maf ? ['Mass Air Flow Rate(g/s)'] : []), ...(absLoad ? ['Engine Load(Absolute)(%)'] : []), ...(ethanol != null ? ['Ethanol Fuel %(%)'] : []), 'Fuel Trim Bank 1 Long Term(%)'];
  const rows = [h.join(',')];
  for (let i = 0; i < 600; i++) {
    const s = 8 * 3600 + i, t = `30-Nov-2026 ${String(s / 3600 | 0).padStart(2, '0')}:${String((s / 60 | 0) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.000`;
    rows.push([t, 2000, 40, 45, 40, 90, ...(maf ? [5] : []), ...(absLoad ? [5 / (1.184 * 0.999 * 2000 / 120) * 100] : []), ...(ethanol != null ? [ethanol] : []), ltft].join(','));
  }
  return rows.join('\n');
}
const garage = { car: { ...A.GENERIC, id: 'car', name: 'Test car', cc: 999, ve: 0.8, eth: 0 } };
const session = (text, opt = {}) => { A.setGarage(garage); const P = A.parseText(text); return A.makeSession('test', P.format, P.sigs, { vid: 'car', ...opt }); };

describe('Lab fuel estimate', () => {
  it('uses the ECU air mass from absolute load when there is no MAF', () => {
    const a = session(synthLog({ maf: true })), b = session(synthLog({ maf: false, absLoad: true })), c = session(synthLog({ maf: false }));
    expect(a.fuel.method).toBe('maf');
    expect(b.fuel.method).toBe('maf_ecu');
    expect(c.fuel.method).toBe('maf_est');
    expect(b.fuel.L / a.fuel.L).toBeCloseTo(1, 2);      // same air → same fuel
  });
  it('ignores the ECU ethanol reading unless the car is marked reliable', () => {
    const def = session(synthLog({ ethanol: 100 }));    // an Onix on gasolina reported a fixed 100 %
    expect(def.eth).toBe(0);
    expect(def.ethSrc).toBe('car');
    garage.car.trustEcuEth = true;
    const trusted = session(synthLog({ ethanol: 100 }));
    expect(trusted.eth).toBe(100);
    expect(trusted.ethSrc).toBe('ecu');
    garage.car.trustEcuEth = false;
    expect(trusted.fuel.L / def.fuel.L).toBeCloseTo((12.9 / 8.4) * (759 / 809), 1);   // ethanol: more mass per air, denser
  });
  it('takes the blend from the fill-ups before the log, and the owner can override it', () => {
    A.setFillups({ car: [{ at: 1000, fuel: 'etanol', litres: 45, full: true }] });
    const s = session(synthLog(), { start: 2000 });
    expect(s.eth).toBe(100);
    expect(s.ethSrc).toBe('fillups');
    expect(session(synthLog(), { start: 500 }).ethSrc).toBe('car');   // drive before any fill-up
    const mine = session(synthLog(), { start: 2000, eth: 0, ethSrc: 'user' });
    expect(mine.eth).toBe(0);
    A.setFillups({});
  });
  it('counts fuel trims', () => {
    const a = session(synthLog({ ltft: 0 })), b = session(synthLog({ ltft: 9 }));
    expect(b.fuel.L / a.fuel.L).toBeCloseTo(1.09, 2);
  });
  it('prices the fuel at the shared prices for the blend', () => {
    A.setPrices({ gasolina: { price: 6, at: 1 }, etanol: { price: 4, at: 1 } });
    const s = session(synthLog(), { eth: 100, ethSrc: 'user' });
    expect(s.fuel.price).toBe(4);
    expect(s.fuel.cost).toBeCloseTo(s.fuel.L * 4);
    A.setPrices(null);
    expect(session(synthLog()).fuel.cost).toBeNaN();
  });
  it('fill-up calibration is relative to the raw estimate, so applying it twice changes nothing', () => {
    A.setFillups({});
    const S1 = session(synthLog()), raw = S1.fuel;      // 10 min at 40 km/h = 6.67 km
    S1.created = 1500;
    const fills = [{ at: 1000, odometer: 10000, litres: 30, fuel: 'gasolina', full: true }, { at: 2000, odometer: 10000 + raw.km, litres: raw.L * 1.2, fuel: 'gasolina', full: true }];
    const c1 = fillupStats(fills, [S1]).cal;
    expect(c1).toBeCloseTo(1.2, 2);
    garage.car.cal = c1;
    const S2 = session(synthLog()); S2.created = 1500;
    expect(S2.fuel.L / raw.L).toBeCloseTo(1.2, 2);
    expect(fillupStats(fills, [S2]).cal).toBeCloseTo(1.2, 2);   // not 1.0, which would undo it
    garage.car.cal = 1;
  });
});

describe('phone: picks the best fuel source the car offers', () => {
  const car = { id: 'car-a', name: 'Test car A', kmh1000: [7, 12.8, 20.3, 27.6, 33.2], identity: { vins: [], fingerprints: [] }, cal: 1, eth: 0 };
  const run = async (opt, ms = 6000) => {
    const sess = createSession({ vehicles: [car], store: memoryStore(), simulated: true });
    const link = createSimLink({ kmh1000: car.kmh1000, onMotion: (x, y, z, t) => sess.motion(x, y, z, t), onGps: g => sess.gps(g), ...opt });
    const p = pumpJs(sess.drive('demo'), link, { onYield: () => sess.setNow(performance.now()), onError: () => {} });
    await new Promise(r => setTimeout(r, ms)); p.stop();
    const csv = sess.drainCsv();
    return { ev: sess.drainEvents(), csv, head: csv.split('\n')[0], trip: sess.tripInfo() };
  };
  it('speed-density car: absolute load in the fast cycle', async () => {
    const r = await run({ noMaf: true });
    expect(r.ev.some(e => e.type === 'status' && /fuel from absolute load/.test(e.text))).toBe(true);
    expect(r.head).toMatch(/Engine Load\(Absolute\)/);
    expect(r.trip.L).toBeGreaterThan(0);
  }, 12000);
  it('a drive without a stored summary gets one from its CSV (drives synced from Drive or imported)', async () => {
    const r = await run({ noMaf: true }, 9000);
    const coach = createCoach({ profile: normalizeProfile({ type: 'obd-coach-profile', v: 1, kmh1000: car.kmh1000 }), store: memoryStore(), simulatedMotion: true });
    const g = summaryFromLog(coach, r.csv); let x; while (!(x = g.next()).done);
    const { T, mins } = x.value;
    expect(mins).toBeGreaterThan(0.05);
    expect(T.km).toBeGreaterThan(0.01);
    expect(T.L).toBeGreaterThan(0);                     // fuel from absolute load, as in the live drive
    expect(T.L / r.trip.L).toBeGreaterThan(0.5);
    expect(T.L / r.trip.L).toBeLessThan(2);
  }, 15000);
  it('ECU fuel rate when offered', async () => {
    const r = await run({ fuelRate: true });
    expect(r.ev.some(e => e.type === 'status' && /fuel from ECU fuel rate/.test(e.text))).toBe(true);
    expect(r.head).toMatch(/Engine Fuel Rate/);
    expect(r.trip.L).toBeGreaterThan(0);
  }, 12000);
});
