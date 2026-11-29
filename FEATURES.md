# Feature checklist

Every feature of the two previous apps (the **OBD Lab** Claude artifact and the **OBD Coach** web app)
plus the agreed new features. Nothing is retired until every line here is ticked.

Legend: `[ ]` not yet · `[x]` done and tested · **(P#)** phase where it lands · *L* = from OBD Lab · *C* = from OBD Coach · *N* = new

## Data and logs
- [ ] *L* Torque CSV import: wide format, units in brackets, `-` as missing, headers repeated mid-file or missing at the top, GPS-only rows before OBD connects **(P1)**
- [ ] *L* PT/EN month names in Device Time and file names (`set.`, `Nov`…) **(P1)**
- [ ] *L* Car Scanner long-format import **(P1)**
- [ ] *L* Own CSV parser with delimiter detection **(P1)**
- [ ] *L* Unit normalisation: °F, mph, psi, inHg, m/s, L/m→L/h, kpl, mV **(P1)**
- [ ] *L* Sensor classifier (lat/lon/alt, fuel status, km/L vs trims, throttle before MAP, O2 wide vs narrow, …) **(P1)**
- [ ] *L* Format notes shown after import **(P2)**
- [ ] *L* Synthetic demo log **(P2)**
- [ ] *L* Logs persist across app updates (no re-upload) **(P2)**
- [ ] *L/C* Google Drive log import (search `trackLog`, choose, import) → replaced by automatic Drive sync **(P2)**
- [ ] *L* Cloud save of logs + garage → replaced by Drive sync **(P2)**
- [ ] *C* Recording: Torque-compatible CSV + coach gear, prompt and road grade columns, `trackLog-…` names **(P3)**
- [ ] *C* Drive history stored on the device, survives closing the app **(P3)**
- [ ] *C* Share / save a drive's CSV **(P3)**
- [ ] *N* Automatic two-way sync phone ⇄ computer through the `OBD Lab` Drive folder, offline-first **(P2/P3)**
- [ ] *N* Old Torque logs auto-assigned to the right car (gear-ratio fingerprint) with confirmation **(P2)**

## Vehicles (the owner's two cars; profiles stored privately in Drive, not in the repo)
- [ ] *L* Car A profile: engine, gear ratios, final drive, tyre size, healthy ranges, reference consumption **(P1)**
- [ ] *L* Car B profile: same fields **(P1)**
- [ ] *N* Vehicle profiles loaded from the private Drive folder (none shipped in the app or repo) **(P1)**
- [ ] *L* Per-car editable settings: tyre size, healthy-range overrides, notes, coach rpm floor **(P2)**
- [ ] *L* Fuel blend handling (gasolina C E30 / etanol), AFR and density by blend **(P1)**
- [ ] *L* ECU ethanol reading treated as unreliable: mismatch warning, manual apply only **(P1)**
- [ ] *N* Strict per-vehicle data: logs, profiles, learning, health, fill-ups, codes, experiments, route bests never mixed **(P1)**
- [ ] *N* Shared road knowledge between cars: hills, stop points, route shapes **(P1)**
- [ ] *N* Automatic car detection on connect: VIN (mode 09 PID 02), fallback fingerprint (supported PIDs, calibration ID, protocol) + one-time confirmation **(P3)**
- [ ] *N* Automatic sensor selection from the car's supported-PID list (no manual log list) **(P3)**

## Analysis (computer)
- [ ] *L* Resampling grid, masks (running, warm, idle, cruise, decel, closed loop, cold), derived signals **(P1)**
- [ ] *L* Speed-density MAF estimate when no MAF **(P1)**
- [ ] *L* Gear detection (km/h per 1000 rpm from ratios / clusters) **(P1)**
- [ ] *L* Overview: automatic checks (no-engine-data, coolant, trims, O2, idle, decel fuel cut, driving style, ethanol mismatch) + KPIs **(P2)**
- [ ] *L* Charts of every sensor, groups, range selection **(P2)**
- [ ] *L* 10 guided chart presets (what / expect / look for), shading **(P2)**
- [ ] *L* XY & maps: 15 diagnostic presets (thermo, trim map, LTFT map, idle vacuum, O2 vs trim, catalyst, knock, gears, sweet spot, decel, MAF, IAT, charge, operating map, fuel map), filters with fallback **(P2)**
- [ ] *L* Stats per sensor vs healthy ranges **(P2)**
- [ ] *L* Fuel: ECU rate / MAF / speed-density, km/L, idle fuel, calibration factor **(P2)**
- [ ] *L* Map: GPS route, frozen-GPS and jump removal, colour scales, 100 m fuel segments, stop clusters, route comparison (heading-aware), Leaflet HTML export **(P2)**
- [ ] *N* Real street-map tiles **(P2)**
- [ ] *L* Reference tab: healthy ranges with Portuguese names **(P2)**
- [ ] *L* Ask Claude with an analysis pack (via the Claude artifact reading the Drive folder) **(P2)**
- [ ] *L* Coach tab: shift cheat sheet, rpm floor, habits score, upshift table, best gear per speed (flat roads only), progress chart **(P2)**
- [ ] *L* Hills: grade from coach column or GPS altitude, fuel by grade, climbing cost by rpm band, learned rpm-per-% **(P2)**
- [ ] *L* Coach profile export (copy / file / QR) → kept as backup export, normal path is automatic sync **(P2)**

## Driving (phone)
- [ ] *C* Adapter: classic Bluetooth and BLE (4 known ELM327 layouts + generic) **(P3)**
- [ ] *C* ELM327 init, supported-PID bitmap, multi-PID requests, "expect 1 reply" suffix, timeout (ATST) tuning, fast/slow polling tiers, values/s **(P3)**
- [ ] *C* Adapter test → Adapter diagnostics screen **(P3)**
- [ ] *C* Browser connection mode (Web Serial / Web Bluetooth) on the website **(P3)**
- [ ] *C* Gear + neutral/clutch detection with stability filter **(P3)**
- [ ] *C* Pedal normalisation, load bands **(P3)**
- [ ] *C* Upshift prompts with target gear, skip-shifts, learned cheapest-gear speeds **(P3)**
- [ ] *C* Downshift / lugging prompts with target gear **(P3)**
- [ ] *C* Debounce, 2 s quiet after a shift, braking suppression **(P3)**
- [ ] *C* Badges: FUEL CUT, COAST IN GEAR, LUGGING, ENGINE HOT, LIFT OFF, ENGINE BRAKE, HILL ahead **(P3/P5)**
- [ ] *C* Coolant colours: cold / not warming after 15 min / hot **(P3)**
- [ ] *C* Driving screen: big gear, arrows, RPM bar with green band and low zone, edge glow, smooth needle, speed, km/L now, trip km/L, coolant, grade **(P3)**
- [ ] *C* Night colours (auto 19 h–6 h), beep option, touch lock while moving, keep screen on, full screen **(P3)**
- [ ] *C* Trip summary: distance, km/L, green-band %, prompts followed, fuel-cut, neutral, idle, max coolant, climbing/descending km/L, tips **(P3)**
- [ ] *C* Demo drive (simulated car with hills) **(P3)**
- [ ] *C* Replay a recorded log (Torque or own), 1×/5×/20×, GPS grade for sparse logs **(P3)**
- [ ] *C* Auto-start on app open **(P3)** → full auto-start when adapter connects and engine runs **(P5)**
- [ ] *C* Road grade: accelerometer with auto-calibrated forward axis, persisted calibration, GPS-altitude fallback **(P5)**
- [ ] *C* Hill-aware coaching: raised floors and lugging threshold uphill, no skip-shifts, lift-off priority downhill **(P5)**
- [ ] *C* Learned hill map with hill-ahead warning and suggested gear **(P5)**
- [ ] *C* CAN listen mode with RPM-message discovery (experimental) **(P5)**
- [ ] *N* Background recording with screen off / other apps in front (foreground service) **(P3)**
- [ ] *N* First-run setup: Bluetooth, location, notifications, battery-optimisation prompt, Samsung "never sleeping apps" shortcut, overlay permission; live status **(P3)**
- [ ] *N* Floating gear/arrow bubble over Waze and Google Maps **(P5)**

## New coaching features
- [ ] *N* Stop ahead · lift now (learned stop points + learned coast-down) **(P5)**
- [ ] *N* Idle timer **(P5)**
- [ ] *N* Route ghost (per car) **(P5)**
- [ ] *N* Eco cruising speed **(P5)**
- [ ] *N* Warm-up guide **(P5)**
- [ ] *N* Tyre check (OBD vs GPS speed drift) **(P5)**
- [ ] *N* A/C detection **(P5)**
- [ ] *N* A/B experiments on repeated routes **(P5)**

## Long-term learning
- [ ] *N* Self-tuning coach with changelog and guard-rails (per car) **(P2)**
- [ ] *N* Engine efficiency map (fuel per work, rpm × load) **(P2)**
- [ ] *N* Health trends: trims, warm-up time, max coolant, O2 activity, battery at start, idle stability; drift alerts **(P2)**
- [ ] *N* Maintenance events with before/after comparison **(P2)**
- [ ] *N* Fill-up log: real km/L, automatic fuel calibration, R$/km, personal ethanol break-even **(P2)**
- [ ] *N* Goals and weekly report (+ Claude weekly review) **(P2)**
- [ ] *N* Car A vs car B comparison **(P2)**

## Diagnostics
- [ ] *N* Read stored, pending and permanent trouble codes with descriptions **(P4)**
- [ ] *N* Clear codes (with confirmation) **(P4)**
- [ ] *N* Readiness monitors, freeze frame **(P4)**
- [ ] *N* Vehicle info: VIN, calibration IDs, ECU name, protocol **(P4)**
- [ ] *N* Trouble-code history per car **(P4)**
- [ ] *N* Mechanic report (PDF) **(P2/P4)**
