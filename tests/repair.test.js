import { describe, it, expect } from 'vitest';
import { repairCsv, idleMap, scaleMapColumn } from '../src/core/repair.js';

// a made-up drive in the app's CSV format: idle, then two gears; MAP logged in ×5.6 units, baro 0, no gears known
const head = 'GPS Time,Device Time,Engine RPM(rpm),Speed (OBD)(km/h),Intake Manifold Pressure(kPa),Engine Coolant Temperature(°C),Gear,Coach prompt,Barometric pressure (from vehicle)(kPa)';
const rows = [];
for (let i = 0; i < 20; i++) rows.push(['t', 'd', 850, 0, 5, 88, '-', '', '0.000']);
for (let i = 0; i < 30; i++) rows.push(['t', 'd', 2000, 2000 * 12.2 / 1000, 8, 88, '-', '', '0.000']);
for (let i = 0; i < 30; i++) rows.push(['t', 'd', 2000, 2000 * 19.4 / 1000, 7, 88, '-', '', '0.000']);
const text = [head, ...rows.map(r => r.join(','))].join('\n');

describe('repairing old logs', () => {
  it('rescales MAP from a warm idle, fills gears and blanks a dead baro', () => {
    const r = repairCsv(text, { kmh1000: [7, 12.8, 20.3, 27.6, 33.2] });
    expect(r.changed).toBe(true);
    const L = r.text.split('\n').map(l => l.split(','));
    expect(+L[1][4]).toBeCloseTo(28, 0);
    expect(L[1][8]).toBe('-');
    expect(L[25][6]).toBe('2'); expect(L[60][6]).toBe('3');
    expect(repairCsv(r.text, { kmh1000: [7, 12.8, 20.3, 27.6, 33.2] }).changed).toBe(false);   // running it again changes nothing
  });
  it('leaves other apps\' logs and healthy logs alone', () => {
    expect(repairCsv('Time,Engine RPM(rpm)\n1,800', {}).changed).toBe(false);
    const ok = text.replace(/,5,88,/g, ',30,88,').replace(/0\.000/g, '101');
    expect(repairCsv(ok, {}).changed).toBe(false);
  });

  it("uses the ECU's factor, or this car's idle from a correct log, before the generic idle value", () => {
    expect(+repairCsv(text, { mapScale: 10 }).text.split('\n')[1].split(',')[4]).toBeCloseTo(50, 0);
    expect(+repairCsv(text, { idleRef: 45 }).text.split('\n')[1].split(',')[4]).toBeCloseTo(45, 0);
    expect(idleMap(text)).toBe(5);
    const undone = scaleMapColumn(repairCsv(text, {}).text, 1 / 5.6);
    expect(idleMap(undone)).toBeCloseTo(5, 1);
  });
});
