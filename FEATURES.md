# Feature checklist

Every feature of the two previous apps (the **OBD Lab** Claude artifact and the **OBD Coach** web app)
plus the agreed new features. Nothing is retired until every line here is ticked.

Legend: `[ ]` not yet · `[x]` built and tested (engines: unit/parity tests; screens: headless browser; Android: compiled in CI, phone test by the owner pending) · `[~]` partly · **(P#)** phase where it lands · *L* = from OBD Lab · *C* = from OBD Coach · *N* = new

## Data and logs
- [x] *L* Torque CSV import: wide format, units in brackets, `-` as missing, headers repeated mid-file or missing at the top, GPS-only rows before OBD connects **(P1)**
- [x] *L* PT/EN month names in Device Time and file names (`set.`, `Nov`…) **(P1)**
- [x] *L* Car Scanner long-format import **(P1)**
- [x] *L* Own CSV parser with delimiter detection **(P1)**
- [x] *L* Unit normalisation: °F, mph, psi, inHg, m/s, L/m→L/h, kpl, mV **(P1)**
- [x] *L* Sensor classifier (lat/lon/alt, fuel status, km/L vs trims, throttle before MAP, O2 wide vs narrow, …) **(P1)**
- [x] *L* Format notes shown after import **(P2)**
- [x] *L* Synthetic demo log **(P2)**
- [x] *L* Logs persist across app updates (no re-upload) **(P2)**
- [x] *L/C* Google Drive log import (search `trackLog`, choose, import) → replaced by automatic Drive sync **(P2)**
- [x] *L* Cloud save of logs + garage → replaced by Drive sync **(P2)**
- [x] *C* Recording: Torque-compatible CSV + coach gear, prompt and road grade columns, `trackLog-…` names **(P3)**
- [x] *C* Drive history stored on the device, survives closing the app **(P3)**
- [x] *C* Share / save a drive's CSV **(P3)**
- [~] *N* Automatic two-way sync phone ⇄ computer through the `OBD Lab` Drive folder, offline-first **(P2/P3)** · drives recorded with the app closed upload the next time the app is opened
- [x] *N* Old Torque logs auto-assigned to the right car (gear-ratio fingerprint) with confirmation **(P2)**

## Vehicles (the owner's two cars; profiles stored privately in Drive, not in the repo)
- [x] *L* Car A profile: engine, gear ratios, final drive, tyre size, healthy ranges, reference consumption **(P1)**
- [x] *L* Car B profile: same fields **(P1)**
- [x] *N* Vehicle profiles loaded from the private Drive folder (none shipped in the app or repo) **(P1)**
- [x] *L* Per-car editable settings: tyre size, healthy-range overrides, notes, coach rpm floor **(P2)**
- [x] *L* Fuel blend handling (gasolina C E30 / etanol), AFR and density by blend **(P1)**
- [x] *L* ECU ethanol reading treated as unreliable: mismatch warning, manual apply only **(P1)**
- [x] *N* Strict per-vehicle data: logs, profiles, learning, health, fill-ups, codes, experiments, route bests never mixed **(P1)**
- [x] *N* Shared road knowledge between cars: hills, stop points, route shapes **(P1)**
- [x] *N* Automatic car detection on connect (car picker on the phone to correct it, remembered): VIN (mode 09 PID 02), fallback fingerprint (supported PIDs, calibration ID, protocol) + one-time confirmation **(P3)**
- [x] *N* Automatic sensor selection from the car's supported-PID list (no manual log list) **(P3)**

## Analysis (computer)
- [x] *L* Resampling grid, masks (running, warm, idle, cruise, decel, closed loop, cold), derived signals **(P1)**
- [x] *L* Speed-density MAF estimate when no MAF **(P1)**
- [x] *L* Gear detection (km/h per 1000 rpm from ratios / clusters) **(P1)**
- [x] *L* Overview: automatic checks (no-engine-data, coolant, trims, O2, idle, decel fuel cut, driving style, ethanol mismatch) + KPIs **(P2)**
- [x] *L* Charts of every sensor, groups, range selection **(P2)**
- [x] *L* 10 guided chart presets (what / expect / look for), shading **(P2)**
- [x] *L* XY & maps: 15 diagnostic presets (thermo, trim map, LTFT map, idle vacuum, O2 vs trim, catalyst, knock, gears, sweet spot, decel, MAF, IAT, charge, operating map, fuel map), filters with fallback **(P2)**
- [x] *L* Stats per sensor vs healthy ranges **(P2)**
- [x] *L* Fuel: ECU rate / MAF / speed-density, km/L, idle fuel, calibration factor **(P2)**
- [x] *N* Fuel estimate per car: ECU rate > MAF > ECU air mass from absolute load (PID 43) > speed-density; fuel trims, commanded λ, blend from the ECU ethanol reading, fuel status for fuel cut; phone polls the best source and uses it live; fill-up calibration no longer compounds
- [x] *N* Fuel prices (gasolina / etanol) shared by both cars, typed on the computer or the phone or taken from the newest fill-up; every cost priced for the blend in the tank
- [x] *L* Map: GPS route, frozen-GPS and jump removal, colour scales, 100 m fuel segments, stop clusters, route comparison (heading-aware), Leaflet HTML export **(P2)**
- [x] *N* Real street-map tiles **(P2)** · toggle on the Map tab (CARTO/OpenStreetMap); needs internet, falls back to the drawing
- [x] *L* Reference tab: healthy ranges with Portuguese names **(P2)**
- [x] *L* Ask Claude with an analysis pack **(P2)** · copies question + pack and opens Claude; the OBD Lab artifact in Claude still finds every `trackLog-…` file in Drive (phone drives keep that name)
- [x] *L* Coach tab: shift cheat sheet, rpm floor, habits score, upshift table, best gear per speed (flat roads only), progress chart **(P2)**
- [x] *L* Hills: grade from coach column or GPS altitude, fuel by grade, climbing cost by rpm band, learned rpm-per-% **(P2)**
- [x] *L* Coach profile export (copy / file / QR) → kept as backup export, normal path is automatic sync **(P2)**

## Driving (phone)
- [x] *C* Adapter: classic Bluetooth and BLE (4 known ELM327 layouts + generic) **(P3)**
- [x] *C* ELM327 init, supported-PID bitmap, multi-PID requests, "expect 1 reply" suffix, timeout (ATST) tuning, fast/slow polling tiers, values/s **(P3)**
- [x] *C* Adapter test → Adapter diagnostics **(P3)** · phone: Diagnostics → Vehicle & adapter info (link mode, ms/request, fast/slow PIDs), live values/s in the status pill
- [x] *C* Browser connection mode (Web Serial / Web Bluetooth) on the website **(P3)**
- [x] *C* Gear + neutral/clutch detection with stability filter **(P3)**
- [x] *C* Pedal normalisation, load bands **(P3)**
- [x] *C* Upshift prompts with target gear, skip-shifts, learned cheapest-gear speeds **(P3)**
- [x] *C* Downshift / lugging prompts with target gear **(P3)**
- [x] *C* Debounce, 2 s quiet after a shift, braking suppression **(P3)**
- [x] *C* Badges: FUEL CUT, COAST IN GEAR, LUGGING, ENGINE HOT, LIFT OFF, ENGINE BRAKE, HILL ahead **(P3/P5)**
- [x] *C* Coolant colours: cold / not warming after 15 min / hot **(P3)**
- [x] *N* Overheat alarm: coolant read every 3 s; hot at the car's range top (or the chosen °C, or climbing ≥ 6 °C/min within 2 °C of it), danger 5 °C higher; tone + Portuguese voice + vibration + heads-up notification with the screen off, even with the shift sound off; danger repeats every 20 s until it cools; test button in Settings
- [x] *C* Driving screen: big gear, arrows, RPM bar with green band and low zone, edge glow, smooth needle, speed, km/L now, trip km/L, coolant, grade **(P3)**
- [x] *C* Night colours (auto 19 h–6 h), beep option, touch lock while moving, keep screen on, full screen **(P3)**
- [x] *C* Trip summary: distance, km/L, green-band %, prompts followed, fuel-cut, neutral, idle, max coolant, climbing/descending km/L, tips **(P3)**
- [x] *C* Demo drive (simulated car with hills) **(P3)**
- [x] *C* Replay a recorded log (Torque or own), 1×/5×/20×, GPS grade for sparse logs **(P3)**
- [x] *C* Auto-start on app open **(P3)** → hands-free start when the phone connects to the car's Bluetooth or starts charging, auto-stop when the engine goes silent **(P5)**
- [x] *C* Road grade: accelerometer with auto-calibrated forward axis, persisted calibration, GPS-altitude fallback **(P5)**
- [x] *C* Hill-aware coaching: raised floors and lugging threshold uphill, no skip-shifts, lift-off priority downhill **(P5)**
- [x] *C* Learned hill map with hill-ahead warning and suggested gear **(P5)**
- [x] *C* CAN listen mode with RPM-message discovery (experimental) **(P5)**
- [x] *N* Background recording with screen off / other apps in front (foreground service) **(P3)**
- [x] *N* First-run setup: Bluetooth, location, notifications, battery-optimisation prompt, Samsung "never sleeping apps" shortcut, overlay permission; live status **(P3)**
- [x] *N* Floating gear/arrow bubble over Waze and Google Maps **(P5)**

## New coaching features
- [x] *N* Stop ahead · lift now (learned stop points + learned coast-down) **(P5)**
- [x] *N* Idle timer **(P5)**
- [x] *N* Route ghost (per car) **(P5)**
- [x] *N* Eco cruising speed **(P5)**
- [x] *N* Warm-up guide **(P5)**
- [x] *N* Tyre check (OBD vs GPS speed drift) **(P5)** · computer Learning tab (needs GPS speed in logs)
- [x] *N* A/C detection **(P5)**
- [x] *N* A/B experiments on repeated routes **(P5)**

## Long-term learning
- [x] *N* Self-tuning coach with changelog and guard-rails (per car) **(P2)**
- [x] *N* Engine efficiency map (fuel per work, rpm × load) **(P2)**
- [x] *N* Health trends: trims, warm-up time, max coolant, O2 activity, battery at start, idle stability; drift alerts **(P2)**
- [x] *N* Maintenance events with before/after comparison **(P2)**
- [x] *N* Fill-up log: real km/L, automatic fuel calibration, R$/km, personal ethanol break-even **(P2)**
- [x] *N* Goals and weekly report (+ Claude weekly review via the artifact) **(P2)**
- [x] *N* Car A vs car B comparison **(P2)**

## Diagnostics
- [x] *N* Read stored, pending and permanent trouble codes with descriptions **(P4)**
- [x] *N* Clear codes (with confirmation) **(P4)**
- [x] *N* Readiness monitors, freeze frame **(P4)**
- [x] *N* Vehicle info: VIN, calibration IDs, ECU name, protocol **(P4)**
- [x] *N* Trouble-code history per car **(P4)**
- [x] *N* Mechanic report (PDF) **(P2/P4)**
