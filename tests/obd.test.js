// Golden tests for the OBD protocol helpers (the Android Kotlin port must pass the same vectors).
import { describe, it, expect } from 'vitest';
import * as O from '../src/core/obd.js';

describe('response parsing', () => {
  it('single PID, spaces on', () => expect(O.parse01('41 0C 0B B8\r\r')).toEqual({ '0C': [0x0B, 0xB8] }));
  it('single PID, spaces off', () => expect(O.decode('0C', O.parse01('410C1AF8')['0C'])).toBe(1726));
  it('multi-PID single frame', () => {
    const r = O.parse01('41 0C 0B B8 0D 32');
    expect(O.decode('0C', r['0C'])).toBe(750); expect(O.decode('0D', r['0D'])).toBe(50);
  });
  it('multi-PID multi-frame (ISO-TP)', () => {
    const r = O.parse01('00D\r0: 41 0C 0B B8 0D 32\r1: 11 40 04 66 10 01 2C\r');
    expect(O.decode('11', r['11'])).toBeCloseTo(25.1, 1); expect(O.decode('04', r['04'])).toBeCloseTo(40, 0); expect(O.decode('10', r['10'])).toBe(3);
  });
  it('headers on', () => expect(O.decode('0D', O.parse01('7E8 03 41 0D 3C')['0D'])).toBe(60));
  it('ignores SEARCHING and NO DATA', () => { expect(O.parse01('SEARCHING...\r41 05 7B')).toEqual({ '05': [0x7B] }); expect(O.parse01('NO DATA')).toEqual({}); });
});

describe('supported PIDs', () => {
  it('decodes the bitmap', () => {
    const s = new Set(); const more = O.addSupported('41 00 BE 3F A8 13', 1, 0, s);
    expect([...s]).toEqual(['01', '03', '04', '05', '06', '07', '0B', '0C', '0D', '0E', '0F', '10', '11', '13', '15', '1C', '1F', '20']);
    expect(more).toBe(true);
  });
});

describe('identification', () => {
  it('VIN from a multi-frame reply', () => {
    const raw = '014\r0: 49 02 01 39 42 47\r1: 4B 54 34 38 56 30 4A\r2: 47 31 32 33 34 35 36';
    expect(O.decodeVIN(raw)).toBe('9BGKT48V0JG123456');
    const info = O.vinInfo('9BGKT48V0JG123456');
    expect(info.make).toBe('Chevrolet (Brazil)'); expect(info.modelYear).toBe(2018);
  });
  it('fingerprint is stable and order-independent', () => {
    const a = O.fingerprint({ protocol: 'A6', supported: new Set(['0C', '0D']), calIds: ['X'] });
    const b = O.fingerprint({ protocol: 'A6', supported: new Set(['0D', '0C']), calIds: ['X'] });
    expect(a).toBe(b); expect(a).toMatch(/^fp-[0-9a-f]{8}$/);
  });
});

describe('trouble codes and readiness', () => {
  it('stored codes (CAN with count byte)', () => expect(O.decodeDTCs('43 02 01 33 03 01', 3)).toEqual(['P0133', 'P0301']));
  it('no codes', () => expect(O.decodeDTCs('43 00', 3)).toEqual([]));
  it('pending codes mode 07', () => expect(O.decodeDTCs('47 01 01 71', 7)).toEqual(['P0171']));
  it('readiness', () => {
    const r = O.decodeReadiness('41 01 81 07 65 04');
    expect(r.mil).toBe(true); expect(r.dtcCount).toBe(1);
    expect(r.monitors.find(m => m.name === 'Catalyst').complete).toBe(true);
    expect(r.monitors.find(m => m.name === 'Evaporative system').complete).toBe(false);
  });
});
