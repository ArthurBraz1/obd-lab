import { describe, it, expect } from 'vitest';
import { driveRoute, compareRoutes, startFromName } from '../src/core/routes.js';

// a made-up town: home at (0,0), work ~1.5 km north-east; two ways to get there
const home = [-5.07, -42.80], work = [-5.06, -42.79];
function drive(name, via, L, minutes, start) {
  const pts = []; const N = 120;
  for (let i = 0; i < N; i++) {
    const f = i / (N - 1), leg = f < 0.5 ? f * 2 : (f - 0.5) * 2, from = f < 0.5 ? home : via, to = f < 0.5 ? via : work;
    pts.push([from[0] + (to[0] - from[0]) * leg, from[1] + (to[1] - from[1]) * leg]);
  }
  return driveRoute({ name, start, lat: pts.map(p => p[0]), lon: pts.map(p => p[1]), t: pts.map((_, i) => i * minutes * 60 / N), speed: pts.map((_, i) => (i % 30 < 3 ? 0 : 30)), L, km: 2, idleT: 30 });
}
const viaEast = [-5.07, -42.79], viaNorth = [-5.06, -42.80];
const day = d => new Date(2026, 10, d, 7, 30).getTime();

describe('route comparison', () => {
  it('groups drives into one trip with two ways and finds the cheaper one', () => {
    const D = [drive('a', viaEast, 0.20, 8, day(20)), drive('b', viaEast, 0.22, 8, day(21)), drive('c', viaEast, 0.21, 7, day(22)), drive('d', viaNorth, 0.16, 9, day(23))];
    const T = compareRoutes(D, { price: 6.5, now: day(25) });
    expect(T.length).toBe(1);
    expect(T[0].variants.length).toBe(2);
    expect(T[0].best.n).toBe(1);                  // the north way, driven once
    expect(T[0].usual.n).toBe(3);
    expect(T[0].savePerTrip).toBeCloseTo(0.05, 2);
    expect(T[0].savePerMonth).toBeCloseTo(0.2, 2);  // 4 trips in the last 30 days
  });
  it('keeps the opposite direction as a separate trip', () => {
    const go = drive('go', viaEast, 0.2, 8, day(20));
    const back = { ...go, a: go.b, b: go.a, name: 'back' };
    expect(compareRoutes([go, back]).length).toBe(2);
  });
  it('reads the start time from the log name', () => {
    expect(new Date(startFromName('trackLog-2026-Nov-29_19-20-33')).getHours()).toBe(19);
  });
});
