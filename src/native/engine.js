// Entry point of the JavaScript engine embedded in the Android background service (QuickJS).
// Bundled to android/app/src/main/assets/obdcore.js. Strings in, strings out: the Java side only
// moves bytes between the Bluetooth socket and this generator, so the behaviour is exactly the
// website's (same session.js, coach.js, features.js, obd.js).
import { createSession } from '../core/session.js';

const kv = {};                                     // coach memory (hill map, grade calibration…), saved by the service
const store = { get: (k, d) => (k in kv ? kv[k] : d), set: (k, v) => { kv[k] = v; } };
let S = null, G = null, cfg = {}, mode = 'drive', lastCue = '';

const J = x => JSON.stringify(x === undefined ? null : x);
function begin() { G = mode === 'discover' ? S.discover(cfg.discoverSecs || 20) : S.drive(cfg.linkKind || 'Bluetooth'); }

globalThis.OBD = {
  create(cfgJson, storeJson) {
    cfg = JSON.parse(cfgJson || '{}');
    if (storeJson) { try { Object.assign(kv, JSON.parse(storeJson)); } catch (e) {} }
    S = createSession({ vehicles: cfg.vehicles || [], store, settings: cfg.settings || {}, learned: cfg.learned || {} });
    mode = cfg.mode || 'drive'; begin();
    return 'ok';
  },
  // resume the protocol: kind 'next' with the reply text, or 'throw' with an error message; returns the next op as JSON
  step(now, kind, payload) {
    S.setNow(now);
    let r;
    try { r = kind === 'throw' ? G.throw(new Error(payload)) : G.next(payload); }
    catch (e) { return J({ op: 'error', msg: String((e && e.message) || e) }); }
    if (r.done) return J({ op: 'done', value: r.value });
    // piggy-back a changed shift prompt so the service can sound/flash it at once (no polling delay)
    const P = S.coach.C.prompt, key = P ? P.dir + P.to : '';
    if (key !== lastCue) { lastCue = key; return J({ ...r.value, cue: key || 'clear' }); }
    return J(r.value);
  },
  restart(now, newMode) { S.setNow(now); if (newMode) mode = newMode; begin(); return 'ok'; },
  gps(json) { S.gps(json ? JSON.parse(json) : null); },
  motion(x, y, z, t) { S.motion(x, y, z, t); },
  gyro(x, y, z, t) { S.gyro(x, y, z, t); },
  state() { return J(S && S.state()); },
  events() { return J(S ? S.drainEvents() : []); },
  csv() { return S ? S.drainCsv() : ''; },
  trip() { return J(S && S.tripInfo()); },
  request(kind, arg) { S.request(kind, arg ? JSON.parse(arg) : null); },
  setVehicles(json) { S.setVehicles(JSON.parse(json)); },
  setSettings(json) { S.setSettings(JSON.parse(json)); },
  endTrip() { return J(S.endTrip()); },
  exportStore() { return J(kv); },
};
