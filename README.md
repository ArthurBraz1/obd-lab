# OBD Lab

A driving coach for the phone and a log-analysis lab for the computer, reading data from an ELM327
OBD-II adapter. Vehicle profiles (make, model, gear ratios) are personal data: they live only in the
owner's private Google Drive, never in this repository.

- **Phone (Android app):** live shift coaching while driving, background recording, trip summaries, diagnostics.
- **Computer (website):** full analysis of every drive: charts, maps, fuel, hills, health trends, learning.
- **Sync:** both use the `OBD Lab` folder in the owner's Google Drive (only files the app created are visible to it).

Website: https://arthurbraz1.github.io/obd-lab/ · Android app: [latest release](../../releases/tag/latest)

## Layout

| Path | What |
|---|---|
| `src/` | Web app (shared by the website and the Android app's screens) |
| `android/` | Capacitor Android project + native code (Bluetooth, background recording, Drive sign-in) |
| `.github/workflows/` | `web.yml` publishes the website, `android.yml` builds the signed APK into the `latest` release |
| `FEATURES.md` | Feature checklist: nothing from the previous apps is dropped |
| `docs/PLAN.md` | Build phases |

## Build locally

```
npm ci
npm run dev          # website at http://localhost:5173
npm run build:app    # web assets + sync into android/ (open android/ in Android Studio)
```
Release APKs are signed in CI with the `ANDROID_KEYSTORE_B64` / `ANDROID_KEYSTORE_PASSWORD` repository secrets.
