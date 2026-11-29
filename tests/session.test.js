import { describe, it, expect } from 'vitest';
import { createSession, pumpJs } from '../src/core/session.js';
import { createSimLink } from '../src/core/sim.js';
import { memoryStore } from '../src/core/coach.js';

// made-up test cars (not real models)
const carA = { id: 'car-a', name: 'Test car A', kmh1000: [7, 12.8, 20.3, 27.6, 33.2], identity: { vins: [], fingerprints: [] } };
const carB = { id: 'car-b', name: 'Test car B', kmh1000: [5.6, 10.1, 16.1, 22.7, 29.7, 35.5], identity: { vins: [], fingerprints: [] } };

describe('live session against the simulated car', () => {
  it('initialises, identifies, reads codes, coaches and records', async () => {
    const sess = createSession({ vehicles: [carA, carB], store: memoryStore(), simulated: true });
    const link = createSimLink({ kmh1000: carA.kmh1000, onMotion: (x, y, z, t) => sess.motion(x, y, z, t), onGps: g => sess.gps(g) });
    let err;
    const p = pumpJs(sess.drive('demo'), link, { onYield: () => sess.setNow(performance.now()), onError: e => { err = e; if (e) console.log(e.stack); } });
    await new Promise(r => setTimeout(r, 16000));
    p.stop();
    const ev = sess.drainEvents(), csv = sess.drainCsv();
    expect(err).toBeFalsy();
    const id = ev.find(e => e.type === 'identity');
    expect(id.vin).toBe('9XYZDEM0123456789');
    expect(id.fingerprint).toBeTruthy();
    expect(ev.find(e => e.type === 'codes')).toMatchObject({ stored: [], pending: [] });
    const lines = csv.trim().split('\n');
    expect(lines[0]).toMatch(/^GPS Time,Device Time,Longitude/);
    expect(lines.length).toBeGreaterThan(30);
    const st = sess.state();
    expect(st.rs).toBeTruthy();
    expect(sess.vehicle()).toBe('car-a');               // chosen by gear ratios while moving
    expect(ev.find(e => e.type === 'learnIdentity')).toMatchObject({ vid: 'car-a' });
    console.log(ev.filter(e => e.type === 'status').map(e => e.text).slice(-2), lines.length, 'rows');
  }, 25000);

  it('reads the manifold pressure scale from PID 4F (ECUs that send MAP in scaled units)', async () => {
    const sess = createSession({ vehicles: [carA], store: memoryStore(), simulated: true });
    const link = createSimLink({ kmh1000: carA.kmh1000, mapMax: 1430, onMotion: (x, y, z, t) => sess.motion(x, y, z, t), onGps: g => sess.gps(g) });
    const p = pumpJs(sess.drive('demo'), link, { onYield: () => sess.setNow(performance.now()), onError: () => {} });
    await new Promise(r => setTimeout(r, 9000));
    p.stop();
    const lines = sess.drainCsv().trim().split('\n'), h = lines[0].split(','), k = h.findIndex(x => /Manifold Pressure/.test(x));
    const v = lines.slice(1).map(l => +l.split(',')[k]).filter(x => x > 0);
    expect(v.length).toBeGreaterThan(5);
    expect(Math.min(...v)).toBeGreaterThan(15);         // raw bytes would be 3–17; scaled back to ~20–99 kPa
  }, 15000);
});
