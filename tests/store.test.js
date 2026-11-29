import { describe, it, expect } from 'vitest';
import { Store, memoryLocal, memoryRemote, mergeDocs, matchVehicle, rememberIdentity, guessVehicleFromRatios } from '../src/core/store.js';

describe('merge rules', () => {
  it('lww keeps the newest document', () => {
    expect(mergeDocs('vehicle', { name: 'a', updatedAt: 1 }, { name: 'b', updatedAt: 2 }).name).toBe('b');
  });
  it('items union by id, newest wins, tombstones kept', () => {
    const a = { items: [{ id: '1', l: 30, updatedAt: 1 }, { id: '2', l: 20, updatedAt: 5 }], updatedAt: 5 };
    const b = { items: [{ id: '1', l: 31, updatedAt: 3 }, { id: '3', l: 10, updatedAt: 2 }, { id: '2', deleted: true, updatedAt: 6 }], updatedAt: 6 };
    const m = mergeDocs('fillups', a, b);
    expect(m.items.find(x => x.id === '1').l).toBe(31);
    expect(m.items.find(x => x.id === '2').deleted).toBe(true);
    expect(m.items.length).toBe(3);
  });
  it('cells average by count', () => {
    const m = mergeDocs('hills', { cells: { k: [4, 2] } }, { cells: { k: [8, 2], j: [1, 1] } });
    expect(m.cells.k).toEqual([6, 4]); expect(m.cells.j).toEqual([1, 1]);
  });
});

describe('sync between two devices through Drive', () => {
  it('phone records, computer sees it; computer learns, phone gets it; cars stay separate', async () => {
    const drive = memoryRemote();
    const phone = new Store({ local: memoryLocal(), remote: drive });
    const pc = new Store({ local: memoryLocal(), remote: drive });

    const carA = await pc.saveVehicle({ id: 'carA', name: 'Car A', kmh1000: [5, 10, 16] });
    const carB = await pc.saveVehicle({ id: 'carB', name: 'Car B', kmh1000: [6, 11, 18] });
    await pc.sync();
    await phone.sync();
    expect((await phone.vehicles()).map(v => v.id)).toEqual(['carA', 'carB']);

    await phone.addLog('carA', 'trackLog-1.csv', 'GPS Time,Engine RPM(rpm)\n', { start: 1 });
    await phone.addItem('carA', 'fillups', { litres: 30 });
    await phone.sync();
    await pc.sync();
    const logsA = await pc.logs('carA');
    expect(logsA.map(l => l.name)).toEqual(['trackLog-1.csv']);
    expect(await pc.logText('carA', 'trackLog-1.csv')).toMatch(/Engine RPM/);
    expect(await pc.logs('carB')).toEqual([]);                       // never leaks into the other car
    expect((await pc.items('carA', 'fillups')).length).toBe(1);
    expect(await pc.items('carB', 'fillups')).toEqual([]);

    await pc.putDoc('carA', 'coach', { floor: { light: 1600 } });
    await pc.sync(); await phone.sync();
    expect((await phone.getDoc('carA', 'coach')).floor.light).toBe(1600);

    // both edit the fill-up log offline, then sync: nothing is lost
    await phone.addItem('carA', 'fillups', { id: 'p', litres: 10 });
    await pc.addItem('carA', 'fillups', { id: 'c', litres: 20 });
    await phone.sync(); await pc.sync(); await phone.sync();
    expect((await phone.items('carA', 'fillups')).map(x => x.id).sort()).toEqual(expect.arrayContaining(['c', 'p']));
    expect((await pc.items('carA', 'fillups')).length).toBe(3);
  });
});

describe('vehicle detection', () => {
  it('matches by VIN then fingerprint', () => {
    const v = [rememberIdentity({ id: 'a' }, { vin: 'VIN1' }), rememberIdentity({ id: 'b' }, { fingerprint: 'fp-1' })];
    expect(matchVehicle(v, { vin: 'VIN1' })).toBe('a');
    expect(matchVehicle(v, { vin: 'X', fingerprint: 'fp-1' })).toBe('b');
    expect(matchVehicle(v, { vin: 'X' })).toBe(null);
  });
  it('guesses the car of an old log from its gear ratios', () => {
    const ratios = [5.1, 10.2, 10.1, 16.2, 15.9, 16.1];
    const g = guessVehicleFromRatios(ratios, [{ id: 'a', kmh1000: [5, 10, 16] }, { id: 'b', kmh1000: [6, 11.5, 18] }]);
    expect(g.vid).toBe('a'); expect(g.confident).toBe(true);
  });
});

describe('drives recorded on the phone show up on the computer', () => {
  it('lists them after sync and marks them local once opened', async () => {
    const drive = memoryRemote();
    const phone = new Store({ local: memoryLocal(), remote: drive }), pc = new Store({ local: memoryLocal(), remote: drive });
    await phone.saveVehicle({ id: 'car-a', name: 'Test car A' });
    await phone.addLog('car-a', 'trackLog-2026-Nov-29_11-25-07.csv', 'a,b\n1,2\n', { start: 1 });
    await phone.sync(); await pc.sync();
    let L = await pc.logs('car-a');
    expect(L.map(m => [m.name, m.remoteOnly])).toEqual([['trackLog-2026-Nov-29_11-25-07.csv', true]]);
    expect(await pc.logText('car-a', L[0].name)).toBe('a,b\n1,2\n');
    L = await pc.logs('car-a');
    expect(L[0].remoteOnly).toBe(false);
  });
});

describe('repairing a log already in Drive', () => {
  it('replaces the Drive copy and other devices get the corrected text', async () => {
    const drive = memoryRemote();
    const phone = new Store({ local: memoryLocal(), remote: drive }), pc = new Store({ local: memoryLocal(), remote: drive });
    await phone.saveVehicle({ id: 'carA', name: 'Car A' });
    await phone.addLog('carA', 'trip.csv', 'a,b\n1,2', { km: 3, kml: 90 });
    await phone.sync();
    await phone.replaceLog('carA', 'trip.csv', 'a,b\n1,20', { kml: 14, repairV: 1 });
    const st = await phone.sync();
    expect(st.up).toBeGreaterThan(0);
    await pc.sync();
    expect(await pc.logText('carA', 'trip.csv')).toBe('a,b\n1,20');
    expect((await pc.logs('carA')).length).toBe(1);                                     // replaced, not duplicated
    expect((await phone.logs('carA'))[0]).toMatchObject({ kml: 14, km: 3, repairV: 1 });
  });
});
