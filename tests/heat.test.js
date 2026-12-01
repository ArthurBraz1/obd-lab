import { describe, it, expect } from 'vitest';
import { createHeatWatch, heatLimits, heatText } from '../src/core/heat.js';
import { createSession, pumpJs } from '../src/core/session.js';
import { createSimLink } from '../src/core/sim.js';
import { memoryStore } from '../src/core/coach.js';

const feed = (w, pts) => pts.map(([t, c]) => w.update(t * 1000, c)).filter(Boolean);

describe('overheat watch', () => {
  it('limits: car range, own setting, default', () => {
    expect(heatLimits([88, 105])).toEqual({ warn: 105, danger: 110 });
    expect(heatLimits([88, 102], { ectWarn: 108 })).toEqual({ warn: 108, danger: 113 });
    expect(heatLimits(null)).toEqual({ warn: 105, danger: 110 });
    expect(heatLimits([88, 105], { ectWarn: null })).toEqual({ warn: 105, danger: 110 });
  });
  it('normal warm engine never alarms, even with the fan cycling 95–104', () => {
    const w = createHeatWatch({ warn: 105, danger: 110 });
    const pts = []; for (let t = 0; t < 900; t += 3) pts.push([t, t < 275 ? 40 + t / 5 : 99.5 + 4.5 * Math.sin((t - 275) / 40 - Math.PI / 2)]);   // warm-up to 95, then fan cycles 95 ↔ 104
    expect(feed(w, pts)).toEqual([]);
  });
  it('one garbled reading does not set it off', () => {
    const w = createHeatWatch({ warn: 105, danger: 110 });
    expect(feed(w, [[0, 95], [3, 95], [6, 130], [9, 95], [12, 95]])).toEqual([]);
    expect(feed(w, [[15, 215], [18, -60]])).toEqual([]);     // impossible values ignored
  });
  it('hot → danger → hot → ok with hysteresis', () => {
    const w = createHeatWatch({ warn: 105, danger: 110 });
    const ev = feed(w, [[0, 100], [3, 104], [6, 105], [9, 106], [12, 108], [15, 110], [18, 111], [21, 109], [24, 108.5], [27, 107], [30, 103], [33, 103], [36, 101], [39, 101]]);
    expect(ev.map(e => e.level)).toEqual(['hot', 'danger', 'hot', 'ok']);
    expect(ev[1].ect).toBe(111);
  });
  it('warns early when climbing fast just under the limit', () => {
    const w = createHeatWatch({ warn: 105, danger: 110 });
    const pts = []; for (let t = 0; t <= 72; t += 3) pts.push([t, 95 + t * 0.12]);   // 7 °C/min, still under 105 at the end
    const ev = feed(w, pts);
    expect(ev[0]).toMatchObject({ level: 'hot' });
    expect(ev[0].rate).toBeGreaterThanOrEqual(6); expect(ev[0].ect).toBeLessThan(105);
  });
  it('fast warm-up from cold is not an alarm', () => {
    const w = createHeatWatch({ warn: 105, danger: 110 });
    const pts = []; for (let t = 0; t <= 240; t += 3) pts.push([t, Math.min(92, 30 + t * 0.3)]);   // 18 °C/min
    expect(feed(w, pts)).toEqual([]);
  });
  it('texts', () => {
    expect(heatText({ level: 'ok' })).toBe(null);
    expect(heatText({ level: 'danger', ect: 112.4 }).screen).toMatch(/112 °C · pull over/);
    expect(heatText({ level: 'hot', ect: 106 }).voice).toMatch(/106 graus/);
  });
});

describe('live session raises the alarm', () => {
  it('polls coolant every few seconds and emits heat events as it climbs', async () => {
    const car = { id: 'car-a', name: 'Test car A', kmh1000: [7, 12.8, 20.3, 27.6, 33.2], identity: { vins: [], fingerprints: [] } };
    const sess = createSession({ vehicles: [car], store: memoryStore(), simulated: true, settings: { ectWarn: 100 } });
    const link = createSimLink({ kmh1000: car.kmh1000, ect: c => (c < 95 ? 95 : c + 0.25) });   // hot car, climbing
    const p = pumpJs(sess.drive('demo'), link, { onYield: () => sess.setNow(performance.now()) });
    await new Promise(r => setTimeout(r, 14000));
    p.stop();
    const heat = sess.drainEvents().filter(e => e.type === 'heat');
    expect(heat.length).toBeGreaterThan(0);
    expect(heat[0]).toMatchObject({ warn: 100, danger: 105 }); expect(['hot', 'danger']).toContain(heat[0].level);
    expect(heat[0].voice).toMatch(/graus/);
    expect(sess.state().heat.level).not.toBe('ok');
  }, 20000);
});
