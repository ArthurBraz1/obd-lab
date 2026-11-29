import { describe, it, expect } from 'vitest';
import { createCoach, memoryStore } from '../src/core/coach.js';

// Flat city drive (stop-and-go) with the phone knocked 20° in its holder halfway through.
// The old estimator kept a large false slope for minutes; the robust one must not.
const K = [7, 12.8, 20.3, 27.6, 33.2];
const rot = (v, ax, deg) => { const t = deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), [x, y, z] = v;
  return ax === 'x' ? [x, y * c - z * s, y * s + z * c] : ax === 'y' ? [x * c + z * s, y, -x * s + z * c] : [x * c - y * s, x * s + y * c, z]; };
function drive({ robust, knockAt = 330, knockWhileMoving = false, gyro = true, slope = 0 }) {
  const coach = createCoach({ profile: { type: 'obd-coach-profile', kmh1000: K }, store: memoryStore(), robustGrade: robust, options: { hillHints: true } });
  coach.resetTrip();
  const V = coach.V; let spd = 0, tilt = 0; const out = [];
  // phone frame: mounted upright facing the driver: car forward = -z of phone, up = +y (plus a small base tilt)
  const toPhone = v => rot(rot([v[1], v[2], -v[0]], 'x', 12 + tilt), 'z', 4);   // v = [fwd, left, up] in the car
  let last = 0;
  for (let t = 0; t < 700000; t += 100) {
    const cyc = (t / 1000) % 90;                          // 90 s cycles: 20 s stopped, then accelerate / cruise / brake
    let a = cyc < 20 ? 0 : cyc < 32 ? 1.2 : cyc < 70 ? 0.15 * Math.sin(t / 3000) : -1.1;
    spd = Math.max(0, spd + a * 3.6 * 0.1); if (cyc < 20) spd = 0; a = cyc < 20 ? 0 : a;
    const g = spd < 1 ? null : spd < 15 ? 1 : spd < 25 ? 2 : spd < 40 ? 3 : 4;
    V.spd = Math.round(spd); V.rpm = g ? spd * 1000 / K[g - 1] : 850; V.tps = a > 0.5 ? 30 : a > 0 ? 15 : 0; V.load = 40; V.ect = 90;
    const knockNow = knockWhileMoving ? (t >= knockAt * 1000 && cyc > 40 && tilt === 0) : (t >= knockAt * 1000 && cyc < 10 && tilt === 0);
    if (knockNow) { for (let k = 0; k < 10; k++) { tilt += 2; if (gyro) coach.gyro(2 * Math.PI / 180 / 0.02, 0, 0, t + k * 20); } }
    const th = cyc > 36 && cyc < 66 ? Math.atan(slope / 100) : 0;
    for (let k = 0; k < 5; k++) { const s = toPhone([a + 9.81 * Math.sin(th), 0, 9.81 * Math.cos(th)]); coach.motion(s[0] + (Math.random() - .5) * 0.3, s[1] + (Math.random() - .5) * 0.3, s[2] + (Math.random() - .5) * 0.3, t + k * 20); }
    if (t - last >= 300) { last = t; const o = coach.tick(t); out.push({ hill: cyc > 40 && cyc < 64, t: t / 1000, G: o.G, lift: o.lift, src: coach.GR.src, ok: coach.GR.ok, moving: V.spd > 15 }); }
  }
  return out;
}
const after = (o, t0) => o.filter(x => x.t > t0 && x.moving);
const badShare = o => o.filter(x => Math.abs(x.G) > 3).length / o.length;

describe('road grade survives a phone that moves in its holder', () => {
  it('old estimator: large false slope after the knock (the bug seen on 29 Nov)', () => {
    const o = drive({ robust: false });
    expect(badShare(after(o, 340))).toBeGreaterThan(0.3);
  });
  it('robust estimator, knocked while stopped: re-learns at the stop', () => {
    const o = drive({ robust: true });
    expect(badShare(after(o, 200))).toBeLessThan(0.03);
    expect(o.filter(x => x.lift).length).toBe(0);
    const m = after(o, 200); expect(m.filter(x => x.ok).length / m.length).toBeGreaterThan(0.6);   // and it is actually in use, not just silenced
  });
  it('robust estimator, knocked while moving: gyroscope catches it', () => {
    const o = drive({ robust: true, knockWhileMoving: true });
    expect(badShare(after(o, 200))).toBeLessThan(0.03);
    expect(o.filter(x => x.lift).length).toBe(0);
  });
  it('robust estimator, knocked while moving, no gyroscope: drift detection or next stop', () => {
    const o = drive({ robust: true, knockWhileMoving: true, gyro: false });
    expect(badShare(after(o, 200))).toBeLessThan(0.08);
    expect(o.filter(x => x.lift).length).toBe(0);
  });
  it('robust estimator still measures a real 4% hill', () => {
    const o = drive({ robust: true, knockAt: 1e9, slope: 4 }).filter(x => x.t > 200 && x.hill && x.ok);
    const G = o.map(x => x.G).sort((a, b) => a - b), med = G[G.length >> 1];
    expect(o.length).toBeGreaterThan(50);
    expect(Math.abs(med - 4)).toBeLessThan(1.5);
  });
});
