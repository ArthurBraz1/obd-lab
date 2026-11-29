import { describe, it, expect } from 'vitest';
import { FeatureEngine, cellKey } from '../src/core/features.js';
import { mergeDocs } from '../src/core/store.js';
import { experimentResult, variantFor, fillupStats } from '../src/core/learning.js';

const at = (lat, lon, heading = 0) => ({ latitude: lat, longitude: lon, heading });
describe('live features', () => {
  it('idle timer counts while stopped with the engine on', () => {
    const f = new FeatureEngine();
    f.tick({ now: 0, V: { spd: 0, rpm: 800 }, p: 0, dv: 0 });
    expect(f.tick({ now: 65000, V: { spd: 0, rpm: 800 }, p: 0, dv: 0 }).idleSecs).toBe(65);
    expect(f.tick({ now: 66000, V: { spd: 10, rpm: 1500 }, p: 10, dv: 1 }).idleSecs).toBeUndefined();
  });
  it('warm-up guide while the engine is cold', () => {
    const f = new FeatureEngine();
    expect(f.tick({ now: 0, V: { spd: 30, rpm: 2800, ect: 50 }, p: 20, dv: 0 }).warmup).toEqual({ rpmCap: 2500, over: true });
  });
  it('eco speed outside the band after 10 s of cruising', () => {
    const f = new FeatureEngine({ ecoBand: { lo: 55, hi: 70 } });
    f.tick({ now: 0, V: { spd: 85, rpm: 2600 }, p: 20, dv: 0 });
    expect(f.tick({ now: 11000, V: { spd: 85, rpm: 2600 }, p: 20, dv: 0 }).eco).toEqual({ lo: 55, hi: 70 });
  });
  it('stop ahead: lift when a known stop is inside the coasting distance', () => {
    const lat = -5, lon = -42.8;
    const stopLat = lat + 150 / 110540;                       // 150 m north
    const stops = { [cellKey(stopLat, lon) + ',0']: [5, 5] };
    const f = new FeatureEngine({ stops, coastDecel: 0.6 });
    const o = f.tick({ now: 0, V: { spd: 50, rpm: 1800 }, p: 20, dv: 0, geo: at(lat, lon, 0) });
    expect(o.stopAhead).toBeTruthy(); expect(o.stopAhead.dist).toBeGreaterThan(100);
    const far = new FeatureEngine({ stops, coastDecel: 0.6 }).tick({ now: 0, V: { spd: 30, rpm: 1500 }, p: 20, dv: 0, geo: at(lat - 600 / 110540, lon, 0) });
    expect(far.stopAhead).toBeUndefined();
  });
  it('A/C detected from a higher warm-idle load', () => {
    const f = new FeatureEngine({ idleBaseline: { load: 20, rpm: 800 } });
    expect(f.tick({ now: 0, V: { spd: 0, rpm: 850, load: 31, ect: 85 }, p: 0, dv: 0 }).ac).toBe(true);
    expect(f.tick({ now: 1000, V: { spd: 0, rpm: 800, load: 21, ect: 85 }, p: 0, dv: 0 }).ac).toBe(false);
  });
});

describe('learning helpers', () => {
  it('A/B experiment picks a winner only with enough runs and a clear gap', () => {
    const e = { variants: [{ name: 'A' }, { name: 'B' }], minRuns: 3 };
    expect(variantFor(e, 0).name).toBe('A'); expect(variantFor(e, 1).name).toBe('B');
    const runs = [12.1, 12.3, 12.2].map(k => ({ variant: 'A', kml: k, km: 10 })).concat([13.0, 13.2, 13.1].map(k => ({ variant: 'B', kml: k, km: 10 })));
    const r = experimentResult(e, runs);
    expect(r.enough).toBe(true); expect(r.winner).toBe('B'); expect(r.diffPct).toBeGreaterThan(5);
  });
  it('fill-ups give real km/L, cost per km and the ethanol break-even', () => {
    const f = [
      { at: 1, odometer: 1000, litres: 30, price: 6, fuel: 'gasolina', full: true },
      { at: 2, odometer: 1360, litres: 30, price: 6, fuel: 'gasolina', full: true },
      { at: 3, odometer: 1610, litres: 30, price: 4.2, fuel: 'etanol', full: true },
    ];
    const s = fillupStats(f);
    expect(s.kmlG).toBe(12); expect(s.kmlE).toBeCloseTo(250 / 30, 5);
    expect(s.breakEven).toBeCloseTo(250 / 30 / 12, 5);
    expect(s.rsPerKm).toBeGreaterThan(0.4);
  });
});
