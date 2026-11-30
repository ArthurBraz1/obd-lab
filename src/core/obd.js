// OBD-II (SAE J1979) over an ELM327: PID table, response parsing, vehicle identification,
// trouble codes and readiness. Shared by the website's browser mode and used as the reference
// (with golden tests) for the Android app's native Kotlin port.

// ---------- mode 01 PID table ----------
// name = Torque-compatible column name, so recorded logs parse with the same classifier as Torque logs.
// tier: 1 = coach-critical (every cycle), 2 = analysis (rotating), 3 = slow (every few seconds).
const u8 = b => b[0], pct = b => b[0] * 100 / 255, temp = b => b[0] - 40, trim = b => (b[0] - 128) * 100 / 128;
const u16 = b => b[0] * 256 + b[1];
export const PIDS = {
  '03': { n: 2, name: 'Fuel system status', f: b => b[0], tier: 3 },      // 1 open loop cold · 2 closed loop · 4 open loop load/decel (fuel cut) · 8/16 fault
  '04': { n: 2, name: 'Engine Load(%)', f: pct, tier: 1 },
  '05': { n: 1, name: 'Engine Coolant Temperature(°C)', f: temp, tier: 3 },
  '06': { n: 1, name: 'Fuel Trim Bank 1 Short Term(%)', f: trim, tier: 2 },
  '07': { n: 1, name: 'Fuel Trim Bank 1 Long Term(%)', f: trim, tier: 3 },
  '0A': { n: 1, name: 'Fuel pressure(kPa)', f: b => b[0] * 3, tier: 3 },
  '0B': { n: 1, name: 'Intake Manifold Pressure(kPa)', f: u8, tier: 1 },
  '0C': { n: 2, name: 'Engine RPM(rpm)', f: b => u16(b) / 4, tier: 1 },
  '0D': { n: 1, name: 'Speed (OBD)(km/h)', f: u8, tier: 1 },
  '0E': { n: 1, name: 'Timing Advance(°)', f: b => b[0] / 2 - 64, tier: 2 },
  '0F': { n: 1, name: 'Intake Air Temperature(°C)', f: temp, tier: 3 },
  '10': { n: 2, name: 'Mass Air Flow Rate(g/s)', f: b => u16(b) / 100, tier: 1 },
  '11': { n: 1, name: 'Throttle Position(Manifold)(%)', f: pct, tier: 1 },
  '14': { n: 2, name: 'O2 Bank 1 Sensor 1 Voltage(V)', f: b => b[0] / 200, tier: 2 },
  '15': { n: 2, name: 'O2 Bank 1 Sensor 2 Voltage(V)', f: b => b[0] / 200, tier: 2 },
  '1F': { n: 2, name: 'Run time since engine start(s)', f: u16, tier: 3 },
  '21': { n: 2, name: 'Distance travelled with MIL/CEL lit(km)', f: u16, tier: 3 },
  '2C': { n: 1, name: 'Commanded EGR(%)', f: pct, tier: 3 },
  '2E': { n: 1, name: 'Commanded Evaporative Purge(%)', f: pct, tier: 3 },
  '2F': { n: 1, name: 'Fuel Level (From Engine ECU)(%)', f: pct, tier: 3 },
  '31': { n: 2, name: 'Distance travelled since codes cleared(km)', f: u16, tier: 3 },
  '33': { n: 1, name: 'Barometric pressure (from vehicle)(kPa)', f: u8, tier: 3 },
  '34': { n: 4, name: 'O2 Sensor1 Wide Range Lambda(λ)', f: b => u16(b) * 2 / 65536, tier: 2 },
  '3C': { n: 2, name: 'Catalyst Temperature (Bank 1 Sensor 1)(°C)', f: b => u16(b) / 10 - 40, tier: 3 },
  '42': { n: 2, name: 'Voltage (Control Module)(V)', f: b => u16(b) / 1000, tier: 3 },
  '43': { n: 2, name: 'Engine Load(Absolute)(%)', f: b => u16(b) * 100 / 255, tier: 2 },
  '44': { n: 2, name: 'Commanded Equivalence Ratio(lambda)', f: b => u16(b) * 2 / 65536, tier: 2 },
  '45': { n: 1, name: 'Relative Throttle Position(%)', f: pct, tier: 2 },
  '46': { n: 1, name: 'Ambient air temp(°C)', f: temp, tier: 3 },
  '47': { n: 1, name: 'Absolute Throttle Position B(%)', f: pct, tier: 3 },
  '49': { n: 1, name: 'Accelerator PedalPosition D(%)', f: pct, tier: 2 },
  '4A': { n: 1, name: 'Accelerator PedalPosition E(%)', f: pct, tier: 3 },
  '4C': { n: 1, name: 'Commanded Throttle Actuator(%)', f: pct, tier: 3 },
  '51': { n: 1, name: 'Fuel Type', f: u8, tier: 3 },
  '52': { n: 1, name: 'Ethanol Fuel %(%)', f: pct, tier: 3 },
  '5C': { n: 1, name: 'Engine Oil Temperature(°C)', f: temp, tier: 3 },
  '5E': { n: 2, name: 'Engine Fuel Rate(l/hr)', f: b => u16(b) / 20, tier: 2 },
  'A6': { n: 4, name: 'Odometer(km)', f: b => ((b[0] * 2 ** 24) + (b[1] << 16) + (b[2] << 8) + b[3]) / 10, tier: 3 },
};
// '04' is one data byte (fix n above kept explicit for clarity)
PIDS['04'].n = 1; PIDS['14'].n = 2; PIDS['15'].n = 2;

// ---------- response parsing ----------
// Accepts any ELM327 reply (spaces on/off, headers on/off, multi-frame "0:", "1:", several ECUs)
// and returns a list of messages: { ecu: '7E8'|null, bytes: [..] } with ISO-TP framing removed.
export function parseMessages(raw) {
  const lines = String(raw).split(/[\r\n]+/).map(l => l.trim()).filter(l => l && !/^(SEARCHING|BUS INIT|STOPPED|OK|\?|>)/i.test(l));
  const msgs = [];
  const framed = {};
  for (let line of lines) {
    if (/NO DATA|UNABLE|ERROR|CAN ERROR|BUFFER FULL/i.test(line)) continue;
    let ecu = null;
    const sp = line.split(/\s+/);
    if (sp.length > 1 && /^[0-9A-F]{3}$/i.test(sp[0]) && sp.every(x => /^[0-9A-F]+:?$/i.test(x))) { ecu = sp[0].toUpperCase(); line = sp.slice(1).join(''); }
    else line = line.replace(/\s+/g, '');
    if (!ecu && /^[0-9A-F]{3}[0-9A-F]{2,}$/i.test(line) && /^7E[89A-F]/i.test(line) && line.length > 3 && !/^[0-9A-F]:/i.test(line)) {
      // headers on, spaces off: "7E8064100BE3FA813"
      ecu = line.slice(0, 3).toUpperCase(); line = line.slice(3);
    }
    const m = line.match(/^([0-9A-F]):(.*)$/i);
    if (m) { (framed[ecu || '_'] = framed[ecu || '_'] || []).push([parseInt(m[1], 16), m[2]]); continue; }
    if (/^[0-9A-F]{3}$/i.test(line)) continue;      // multi-frame total length line
    let hex = line.toUpperCase();
    if (ecu && /^0[0-7]/.test(hex) && parseInt(hex.slice(0, 2), 16) * 2 <= hex.length - 2) hex = hex.slice(2, 2 + parseInt(hex.slice(0, 2), 16) * 2); // single-frame PCI
    const b = hex.match(/../g)?.map(x => parseInt(x, 16)) || [];
    if (b.length && b.every(x => !isNaN(x))) msgs.push({ ecu, bytes: b });
  }
  for (const [ecu, fr] of Object.entries(framed)) {
    fr.sort((a, b) => a[0] - b[0]);
    let hex = fr.map(f => f[1]).join('').toUpperCase();
    if (ecu !== '_' && /^1/.test(hex)) hex = hex.slice(4);   // headers on: first frame PCI "10 xx"
    const b = hex.match(/../g)?.map(x => parseInt(x, 16)) || [];
    msgs.push({ ecu: ecu === '_' ? null : ecu, bytes: b });
  }
  return msgs;
}

// Mode 01 values from a reply to one request with one or several PIDs: { '0C': [bytes], … }
export function parse01(raw) {
  const out = {};
  for (const { bytes } of parseMessages(raw)) {
    let i = bytes.indexOf(0x41);
    if (i < 0) continue;
    i++;
    while (i < bytes.length) {
      const pid = bytes[i].toString(16).toUpperCase().padStart(2, '0'), d = PIDS[pid];
      if (!d) break;
      const v = bytes.slice(i + 1, i + 1 + d.n);
      if (v.length < d.n) break;
      if (!out[pid]) out[pid] = v;
      i += 1 + d.n;
    }
  }
  return out;
}
export const decode = (pid, bytes) => PIDS[pid]?.f(bytes);

// Supported-PID bitmap ("41 00 BE 3F A8 13"): adds PIDs to set, returns whether the next block is supported.
export function addSupported(raw, mode, base, set) {
  const want = (0x40 + mode), pidByte = base;
  for (const { bytes } of parseMessages(raw)) {
    const i = bytes.findIndex((x, k) => x === want && bytes[k + 1] === pidByte);
    if (i < 0) continue;
    const bits = ((bytes[i + 2] << 24) >>> 0) + (bytes[i + 3] << 16) + (bytes[i + 4] << 8) + bytes[i + 5];
    for (let k = 0; k < 32; k++) if (bits & (2 ** (31 - k))) set.add((base + k + 1).toString(16).toUpperCase().padStart(2, '0'));
    return !!(bits & 1);
  }
  return false;
}

// ---------- vehicle identification ----------
const ascii = b => b.filter(x => x >= 0x20 && x < 0x7f).map(x => String.fromCharCode(x)).join('');
// 49 02 01 <17 ASCII chars>  (CAN; may be split over frames and padded)
export function decodeVIN(raw) {
  for (const { bytes } of parseMessages(raw)) {
    const i = bytes.findIndex((x, k) => x === 0x49 && bytes[k + 1] === 0x02);
    if (i < 0) continue;
    const s = ascii(bytes.slice(i + 3)).replace(/[^A-HJ-NPR-Z0-9]/g, '');
    if (s.length >= 17) return s.slice(-17);
  }
  return null;
}
export function decodeAsciiInfo(raw, pid) {        // 09 04 calibration ID, 09 0A ECU name
  const out = [];
  for (const { ecu, bytes } of parseMessages(raw)) {
    const i = bytes.findIndex((x, k) => x === 0x49 && bytes[k + 1] === pid);
    if (i >= 0) { const s = ascii(bytes.slice(i + 3)).trim(); if (s) out.push(ecu ? `${ecu}:${s}` : s); }
  }
  return out;
}
// World manufacturer identifier (first 3 VIN characters) → make, for display only.
const WMI = { '9BG': 'Chevrolet (Brazil)', '93Y': 'Renault (Brazil)', '9BW': 'Volkswagen (Brazil)', '9BD': 'Fiat (Brazil)', '9BF': 'Ford (Brazil)', '93H': 'Honda (Brazil)', '9BR': 'Toyota (Brazil)', '93X': 'Mitsubishi (Brazil)', '9BH': 'Hyundai (Brazil)', '936': 'Peugeot (Brazil)', '935': 'Citroën (Brazil)', '94D': 'Nissan (Brazil)', '1G1': 'Chevrolet (USA)', 'VF1': 'Renault (France)' };
const YEAR = 'ABCDEFGHJKLMNPRSTVWXY123456789';
export function vinInfo(vin) {
  if (!vin || vin.length !== 17) return null;
  const y = YEAR.indexOf(vin[9]);
  const yearA = y < 0 ? null : 1980 + y, yearB = y < 0 ? null : 2010 + y;
  return { vin, wmi: vin.slice(0, 3), make: WMI[vin.slice(0, 3)] || null, modelYear: yearB && yearB <= new Date().getFullYear() + 1 ? yearB : yearA, serial: vin.slice(11) };
}
// Stable fingerprint for cars that don't report a VIN: protocol + supported PIDs + calibration IDs.
export function fingerprint({ protocol, supported, calIds = [] }) {
  const s = `${protocol}|${[...supported].sort().join(',')}|${calIds.join(',')}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return 'fp-' + h.toString(16).padStart(8, '0');
}

// ---------- trouble codes ----------
const DTC_LETTER = ['P', 'C', 'B', 'U'];
export function dtcFromBytes(a, b) {
  return DTC_LETTER[a >> 6] + ((a >> 4) & 3) + (a & 15).toString(16).toUpperCase() + (b >> 4).toString(16).toUpperCase() + (b & 15).toString(16).toUpperCase();
}
// mode 03 (stored), 07 (pending), 0A (permanent): "43 02 01 33 03 01"
export function decodeDTCs(raw, mode = 3) {
  const want = 0x40 + mode, codes = new Set();
  for (const { bytes } of parseMessages(raw)) {
    const i = bytes.indexOf(want);
    if (i < 0) continue;
    let k = i + 1;
    // CAN replies carry a count byte after the mode byte
    if ((bytes.length - k) % 2 === 1) k++;
    for (; k + 1 < bytes.length; k += 2) { if (bytes[k] === 0 && bytes[k + 1] === 0) continue; codes.add(dtcFromBytes(bytes[k], bytes[k + 1])); }
  }
  return [...codes];
}
// mode 01 PID 01: MIL status, number of codes, readiness monitors (spark-ignition engines)
const MON_CONT = ['Misfire', 'Fuel system', 'Components'];
const MON_SI = ['Catalyst', 'Heated catalyst', 'Evaporative system', 'Secondary air', 'A/C refrigerant', 'Oxygen sensor', 'Oxygen sensor heater', 'EGR / VVT'];
export function decodeReadiness(raw) {
  const r = parse01(raw)['01'] || (() => { for (const { bytes } of parseMessages(raw)) { const i = bytes.findIndex((x, k) => x === 0x41 && bytes[k + 1] === 0x01); if (i >= 0) return bytes.slice(i + 2, i + 6); } return null; })();
  if (!r || r.length < 4) return null;
  const [A, B, C, D] = r;
  const mon = [];
  MON_CONT.forEach((n, i) => { if (B & (1 << i)) mon.push({ name: n, complete: !(B & (1 << (i + 4))) }); });
  MON_SI.forEach((n, i) => { if (C & (1 << i)) mon.push({ name: n, complete: !(D & (1 << i)) }); });
  return { mil: !!(A & 0x80), dtcCount: A & 0x7f, compression: !!(B & 0x08), monitors: mon };
}
PIDS['01'] = { n: 4, name: 'Monitor status', f: b => b, tier: 0 };
