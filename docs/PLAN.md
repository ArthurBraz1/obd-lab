# Build plan

| Phase | Content | Exit test |
|---|---|---|
| **0 · Setup** | Repo, Pages, CI (website + signed APK), Google Cloud (Drive API, consent screen in production, Web + Android OAuth clients) | Hello website and hello APK both read/write the same note in the `OBD Lab` Drive folder |
| **1 · Shared core** | Log formats, vehicle profiles (private, from Drive), per-vehicle data model, analysis engine, coach engine (incl. new features' logic), learning engine, sync engine | Real Torque logs give the same numbers as the old OBD Lab |
| **2 · Computer app** | All OBD Lab tabs, real map tiles, coach analysis, hills, replay, Drive import with car auto-assign, per-car settings, fill-ups, maintenance, health trends, self-tuning changelog, efficiency map, car vs car comparison, goals/weekly report, mechanic PDF; Claude artifact reads the new folder | FEATURES.md Lab items ticked |
| **3 · Phone app core** | First-run setup + battery prompts, Bluetooth classic/BLE, car auto-detection, automatic sensor selection, fast polling, native coach engine (golden tests vs web), background recording, driving screen, trip summary, auto-upload, log browsing, adapter diagnostics, demo, replay | A real drive appears on the computer by itself |
| **4 · Diagnostics** | Trouble codes (stored/pending/permanent), clear with confirmation, readiness, freeze frame, vehicle info, code history | Codes read on both cars |
| **5 · Driving extras** | Floating bubble over Waze/Maps, full auto-start, native hill sensing + hill map, stop ahead, idle timer, route ghost, eco speed, warm-up guide, tyre check, A/C detection, A/B experiments, listen mode | In-car checklist |
| **6 · Audit & retire** | Full FEATURES.md audit, tuning from first drives, retire the old Coach artifact | Every line ticked |

## Data layout in Google Drive

```
OBD Lab/
  vehicles/<car-id>/   profile.json  logs/  learning/  health/  fillups.json  codes.json   (one folder per car)
  road/              hills.json  stops.json  routes.json   (shared by both cars)
```
