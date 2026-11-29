// Public tests on synthetic data (no personal logs or vehicle data): run in CI on every push.
import { describe, it, expect } from 'vitest';
import * as A from '../src/core/analysis.js';
import { createCoach } from '../src/core/coach.js';
import { parseLog, replaySteps } from '../src/core/replay.js';

// A made-up 5-speed test car (not a real vehicle profile).
const TEST_CAR = { ...A.GENERIC, id: 'test', name: 'Test car', gears: [3.5, 2.0, 1.35, 1.0, 0.8], final: 4.2, tyre: '175/65 R14', cc: 1000, ve: 0.8, ranges: { rpm: [700, 950], ect: [88, 105] } };

// Synthetic Torque-style log: accelerate through the gears, cruise, coast, stop.
function syntheticLog() {
  const kmh = A.gearSpeeds(TEST_CAR);
  const H = 'GPS Time,Device Time,Longitude,Latitude,Engine RPM(rpm),Speed (OBD)(km/h),Throttle Position(Manifold)(%),Engine Load(%),Mass Air Flow Rate(g/s),Engine Coolant Temperature(°C),Intake Air Temperature(°C),Voltage (Control Module)(V)';
  const rows = [H];
  const t0 = new Date(2026, 0, 15, 8, 0, 0).getTime();
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p2 = n => String(n).padStart(2, '0');
  let v = 0, g = 1, ect = 40;
  for (let i = 0; i < 1800; i++) {            // 15 min at 2 Hz
    const t = i / 2;
    const phase = t % 300;
    let thr = 0;
    if (phase < 60) { thr = 35; v = Math.min(70, v + 0.6); }
    else if (phase < 200) { thr = 15; }
    else if (phase < 260) { thr = 0; v = Math.max(0, v - 0.5); }
    else { thr = 0; v = Math.max(0, v - 1); }
    while (g < 5 && v / kmh[g - 1] * 1000 > 2500) g++;
    while (g > 1 && v / kmh[g - 1] * 1000 < 1200) g--;
    const rpm = v < 3 ? 820 : Math.max(820, v / kmh[g - 1] * 1000);
    ect = Math.min(92, ect + 0.05);
    const d = new Date(t0 + t * 1000);
    const dev = `${p2(d.getDate())}-${MON[d.getMonth()]}-${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
    rows.push([d.toString(), dev, (-40 + v * 1e-5 * i).toFixed(7), (-5).toFixed(7), rpm.toFixed(0), v.toFixed(0), (12 + thr).toFixed(1), (20 + thr).toFixed(1), (rpm / 1000 * (1.2 + thr / 15)).toFixed(2), ect.toFixed(0), '35', '13.9'].join(','));
  }
  return rows.join('\n');
}

describe('analysis engine', () => {
  const txt = syntheticLog();
  A.setGarage({ test: TEST_CAR });
  const P = A.parseText(txt);
  const S = A.makeSession('synthetic', P.format, P.sigs, { vid: 'test' });
  A.setSessions([S]);

  it('parses the Torque format and classifies sensors', () => {
    expect(P.format).toMatch(/Wide format/);
    for (const k of ['rpm', 'speed', 'tps', 'load', 'maf', 'ect', 'iat', 'vbat']) expect(S.signals[k], k).toBeTruthy();
  });
  it('resamples and derives', () => {
    expect(S.duration).toBeGreaterThan(890);
    expect(S.grid.gear).toBeTruthy();
    expect(S.fuel.ok).toBe(true);
    expect(S.fuel.kml).toBeGreaterThan(3);
  });
  it('runs the checks', () => {
    expect(S.checks.length).toBeGreaterThan(5);
    expect(S.checks.every(c => ['ok', 'warn', 'bad', 'na'].includes(c.s))).toBe(true);
  });
  it('coach analysis and profile export', () => {
    const h = A.habits(S);
    expect(h.ups.length).toBeGreaterThan(3);
    const prof = A.coachProfile(S);
    expect(prof.type).toBe('obd-coach-profile');
    expect(prof.kmh1000).toHaveLength(5);
  });
});

describe('coach engine', () => {
  it('replays a log and prompts upshifts when revving high', () => {
    const coach = createCoach({ profile: { type: 'obd-coach-profile', kmh1000: A.gearSpeeds(TEST_CAR) }, simulatedMotion: true });
    // a log where the driver holds 2nd gear to 4000 rpm
    const kmh = A.gearSpeeds(TEST_CAR);
    const lines = ['GPS Time,Device Time,Engine RPM(rpm),Speed (OBD)(km/h),Throttle Position(Manifold)(%),Engine Load(%)'];
    for (let i = 0; i < 120; i++) {
      const v = Math.min(kmh[1] * 4, i * 0.5);
      const rpm = i < 4 ? 800 : v / kmh[1] * 1000;
      const s = String(i % 60).padStart(2, '0'), m = String(Math.floor(i / 60)).padStart(2, '0');
      lines.push(`x,15-Jan-2026 08:${m}:${s}.000,${Math.max(800, rpm).toFixed(0)},${v.toFixed(0)},${i < 4 ? 12 : 40},${i < 4 ? 20 : 60}`);
    }
    const L = parseLog(lines.join('\n'));
    let sawUp = false;
    for (const _ of replaySteps(coach, L)) if (coach.C.prompt?.dir === 'up') sawUp = true;
    expect(sawUp).toBe(true);
    expect(coach.TRIP.prompts.up).toBeGreaterThan(0);
    expect(coach.csvOf(coach.TRIP).split('\n')[0]).toMatch(/^GPS Time,Device Time/);
  });
});
