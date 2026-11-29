// Plain-language descriptions of OBD-II trouble codes (generic SAE J2012 codes).
// Manufacturer-specific codes (P1xxx, P3xxx, U1xxx…) get a description of their family.
const T = {
  P0010: 'Camshaft position actuator circuit (bank 1)', P0011: 'Camshaft timing over-advanced (bank 1)', P0016: 'Crankshaft/camshaft position correlation',
  P0030: 'O2 sensor heater control circuit (bank 1 sensor 1)', P0036: 'O2 sensor heater control circuit (bank 1 sensor 2)',
  P0100: 'Mass air flow circuit', P0101: 'Mass air flow range/performance', P0102: 'Mass air flow circuit low', P0103: 'Mass air flow circuit high',
  P0105: 'Manifold pressure (MAP) circuit', P0106: 'Manifold pressure (MAP) range/performance', P0107: 'Manifold pressure (MAP) circuit low', P0108: 'Manifold pressure (MAP) circuit high',
  P0110: 'Intake air temperature circuit', P0112: 'Intake air temperature circuit low', P0113: 'Intake air temperature circuit high',
  P0115: 'Engine coolant temperature circuit', P0116: 'Coolant temperature range/performance', P0117: 'Coolant temperature circuit low', P0118: 'Coolant temperature circuit high',
  P0120: 'Throttle position sensor A circuit', P0121: 'Throttle position A range/performance', P0122: 'Throttle position A circuit low', P0123: 'Throttle position A circuit high',
  P0125: 'Coolant temperature too low for closed-loop fuel control', P0128: 'Coolant below thermostat regulating temperature (thermostat likely stuck open)',
  P0130: 'O2 sensor circuit (bank 1 sensor 1)', P0131: 'O2 sensor low voltage (B1S1)', P0132: 'O2 sensor high voltage (B1S1)', P0133: 'O2 sensor slow response (B1S1)', P0134: 'O2 sensor no activity (B1S1)', P0135: 'O2 sensor heater circuit (B1S1)',
  P0136: 'O2 sensor circuit (bank 1 sensor 2)', P0137: 'O2 sensor low voltage (B1S2)', P0138: 'O2 sensor high voltage (B1S2)', P0140: 'O2 sensor no activity (B1S2)', P0141: 'O2 sensor heater circuit (B1S2)',
  P0170: 'Fuel trim (bank 1)', P0171: 'System too lean (bank 1)', P0172: 'System too rich (bank 1)',
  P0201: 'Injector circuit, cylinder 1', P0202: 'Injector circuit, cylinder 2', P0203: 'Injector circuit, cylinder 3', P0204: 'Injector circuit, cylinder 4',
  P0217: 'Engine over-temperature', P0219: 'Engine over-speed',
  P0300: 'Random/multiple cylinder misfire', P0301: 'Misfire, cylinder 1', P0302: 'Misfire, cylinder 2', P0303: 'Misfire, cylinder 3', P0304: 'Misfire, cylinder 4',
  P0315: 'Crankshaft position variation not learned',
  P0325: 'Knock sensor 1 circuit', P0327: 'Knock sensor 1 circuit low', P0328: 'Knock sensor 1 circuit high',
  P0335: 'Crankshaft position sensor A circuit', P0336: 'Crankshaft position sensor A range/performance', P0340: 'Camshaft position sensor circuit', P0341: 'Camshaft position sensor range/performance',
  P0351: 'Ignition coil A circuit', P0352: 'Ignition coil B circuit', P0353: 'Ignition coil C circuit', P0354: 'Ignition coil D circuit',
  P0400: 'EGR flow', P0420: 'Catalyst efficiency below threshold (bank 1)', P0430: 'Catalyst efficiency below threshold (bank 2)',
  P0440: 'Evaporative emission system', P0441: 'EVAP incorrect purge flow', P0442: 'EVAP small leak', P0443: 'EVAP purge valve circuit', P0446: 'EVAP vent control circuit', P0455: 'EVAP large leak', P0456: 'EVAP very small leak',
  P0480: 'Cooling fan 1 control circuit', P0481: 'Cooling fan 2 control circuit',
  P0500: 'Vehicle speed sensor', P0501: 'Vehicle speed sensor range/performance',
  P0505: 'Idle air control system', P0506: 'Idle speed lower than expected', P0507: 'Idle speed higher than expected',
  P0530: 'A/C refrigerant pressure sensor circuit', P0532: 'A/C refrigerant pressure sensor low', P0533: 'A/C refrigerant pressure sensor high',
  P0560: 'System voltage', P0562: 'System voltage low', P0563: 'System voltage high',
  P0601: 'Control module memory checksum', P0602: 'Control module programming error', P0603: 'Control module keep-alive memory', P0606: 'Control module processor',
  P0627: 'Fuel pump control circuit open', P0641: 'Sensor reference voltage A circuit', P0651: 'Sensor reference voltage B circuit',
  P0650: 'Malfunction indicator lamp control circuit',
  P0700: 'Transmission control system (see transmission codes)',
  P2096: 'Post-catalyst fuel trim too lean (bank 1)', P2097: 'Post-catalyst fuel trim too rich (bank 1)',
  P2101: 'Throttle actuator control motor range/performance', P2135: 'Throttle/pedal position sensor A/B correlation', P2138: 'Pedal position sensor D/E correlation',
  P2176: 'Throttle actuator minimum position not learned', P2187: 'System too lean at idle (bank 1)', P2188: 'System too rich at idle (bank 1)',
  P2195: 'O2 sensor signal stuck lean (B1S1)', P2196: 'O2 sensor signal stuck rich (B1S1)',
  P2270: 'O2 sensor signal stuck lean (B1S2)', P2271: 'O2 sensor signal stuck rich (B1S2)',
  U0001: 'High-speed CAN communication bus', U0073: 'Control module communication bus off', U0100: 'Lost communication with engine control module',
  U0101: 'Lost communication with transmission control module', U0121: 'Lost communication with ABS module', U0140: 'Lost communication with body control module', U0155: 'Lost communication with instrument cluster',
  C0035: 'Left front wheel speed sensor circuit', C0040: 'Right front wheel speed sensor circuit', C0045: 'Left rear wheel speed sensor circuit', C0050: 'Right rear wheel speed sensor circuit',
  B0001: 'Driver frontal airbag stage 1 deployment control',
};
const SYS = { P: 'Powertrain', C: 'Chassis', B: 'Body', U: 'Network' };
const SUB = { 0: 'fuel/air metering & auxiliary emissions', 1: 'fuel/air metering', 2: 'fuel/air metering (injectors)', 3: 'ignition / misfire', 4: 'auxiliary emission controls', 5: 'speed, idle control & auxiliary inputs', 6: 'computer & output circuits', 7: 'transmission', 8: 'transmission', 9: 'transmission', A: 'hybrid propulsion', B: 'hybrid propulsion', C: 'hybrid propulsion' };

export function describeDtc(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!/^[PCBU][0-3][0-9A-F]{3}$/.test(c)) return c ? 'Not a valid code (format: letter + 4 digits, e.g. P0128)' : '';
  if (T[c]) return T[c];
  const generic = c[1] === '0' || c[1] === '2' || (c[0] === 'P' && c[1] === '3' && c[2] >= '4');
  const fam = SYS[c[0]] + (c[0] === 'P' ? ', ' + (SUB[c[2]] || 'powertrain') : '');
  return `${fam} · ${generic ? 'generic code (not in the built-in list)' : 'manufacturer-specific code: look it up for your car'}`;
}
export const DTC_TABLE = T;
