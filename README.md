# go-spokane

[![View on GitHub](https://img.shields.io/badge/View_on-GitHub-181717?logo=github&style=flat)](https://github.com/jake-g/go-spokane)
[![CI](https://github.com/jake-g/go-spokane/actions/workflows/ci.yml/badge.svg)](https://github.com/jake-g/go-spokane/actions/workflows/ci.yml)
[![Refresh Extras](https://github.com/jake-g/go-spokane/actions/workflows/refresh-extras.yml/badge.svg)](https://github.com/jake-g/go-spokane/actions/workflows/refresh-extras.yml)
[![Snapshot Log](https://github.com/jake-g/go-spokane/actions/workflows/snapshot.yml/badge.svg)](https://github.com/jake-g/go-spokane/actions/workflows/snapshot.yml)
[![GitHub Pages](https://img.shields.io/badge/GitHub_Pages-live-1e4a38?logo=github&style=flat)](https://jake-g.github.io/go-spokane/)
[![Version](https://img.shields.io/badge/version-v1.0.0-1e4a38?style=flat)](#changelog)
[![License: MIT](https://img.shields.io/badge/License-MIT-5a5a52?style=flat)](LICENSE)

## **[Website — jake-g.github.io/go-spokane](https://jake-g.github.io/go-spokane/)**

[![go-spokane trip view screenshot](preview.png)](https://jake-g.github.io/go-spokane/)

Minimal, zero-dependency static commute tool for **Seattle ↔ Spokane** (and custom PNW/US routes). Built for **GitHub Pages** — no bundler, no backend, no `node_modules`, and works offline over Snoqualmie Pass via a network-first service worker + cached last-good snapshot.

- **Trip view:** pick a departure time for KPI tiles, a stylized inline-SVG corridor map (with live ETA temps & clickable detours), Snoqualmie/Stevens Pass status & cameras, WSDOT/NWS alerts, 6-waypoint timeline, and fuel/EV cost breakdown.
- **Explore:** toggle between **plots**, **table**, or **both** across **1d / 2d / 3d / 7d / 10d** (risk/duration + pass temp/snow SVG plots, plus expandable hourly departure board and CSV/TSV/JSON export; days 4–10 show a forecast-confidence note).
- **Details:** WSDOT segment travel times, EIA weekly gas + corridor stops, typical weekly modeled traffic heatmaps (EB/WB), live Washington mountain passes table, 30 gas & EV presets + custom numbers + EPA lookup, and the transparent delay/risk heuristic (expanded by default).
- **Historical:** 2×/day logged snapshot history (`data/log.tsv`, 106 columns upserted by `am`/`pm` slot so re-runs don't duplicate) with summary strip, daily rollup table, risk & drive-time/pass-temp trend plots, and day×time heatmap.
- **Corridors & URLs:** instant reverse (`↔`), **I-90**, **US-2 (Stevens)**, **I-84/US-395 (Gorge)**, custom city geocoding, and bookmarkable params (`?from=Spokane,+WA&to=Seattle,+WA&via=us2&depart=4pm` — accepts `4pm`, `16:00`, `tmrw-8am`, `+2h`, `best`, or `2026-12-22T16`, plus `&tab=explore|details|history`).

## Quick start

```bash
npm run serve     # http://127.0.0.1:8000 (override via PORT=...)
npm run check     # JS syntax lint + unit tests (same as CI)
```

*(Use `npm run serve` rather than `file://` so the browser can read `live.json` and `data/log.tsv`.)*

## Files

- `index.html` — single page + inline CSS
- `config.js` — corridors, known cities, fuel stops, gas/EV presets, baselines, API URLs
- `app.js` — fetchers, scoring, EV/gas math, inline SVG map/plots, exports, offline cache, and UI (browser + Node)
- `sw.js` — minimal network-first service worker so reloads work offline (dead zones on the pass)
- `preview.png` — README screenshot of the Trip view
- `snapshot.js` — CLI upserting one rich summary row per `(date, slot, route, corridor)` into `data/log.tsv` (or `.csv`), preserving peak/hazard values on same-slot re-runs and auto-migrating headers
- `fetch-extras.js` — refreshes `live.json` (WSDOT travel times, EIA gas, TomTom I-90 cache, optional Google Places station gas) and builds `vehicles.json` from EPA data
- `live.json` / `data/log.tsv` — cached live extras & snapshot log (2×/day, ~7a / 7p PST) committed to `main`
- `test.js` — built-in `node:test` suite
- `package.json` — zero-dep npm scripts (`serve`, `open`, `lint`, `test`, `check`, `snapshot`, `snapshot:csv`, `fetch:extras`, `fetch:vehicles`, `format`, `clean`)
- `.github/workflows/` — `ci.yml`, `pages.yml`, `refresh-extras.yml` (2×/day: `6:45a / 6:45p PST`, `45 2,14 * * *` UTC), `snapshot.yml` (2×/day: `7a / 7p PST`, `0 3,15 * * *` UTC)

## Free APIs (no key required)

- **WSDOT GeoPortal** (`data.wsdot.wa.gov`) — 16 WA passes, summit sensors, highway alerts/blasting, cameras
- **NWS** (`api.weather.gov`) — corridor weather alerts
- **Open-Meteo** — 4-day hourly weather (NOAA HRRR/GFS, elevation-downscaled) + custom city geocoding
- **NWAC** (`api.avalanche.org`) — backcountry avalanche danger
- **Amtraker v3** — live Empire Builder `#8` (EB) / `#7` (WB) status & delays
- **OSRM** — distance and custom-route polylines

## Development

### Secrets & GitHub Pages

GitHub Pages only serves static files and never sees your keys. Store keys in **Repo → Settings → Secrets and variables → Actions** (and locally in gitignored `.env`, copied from `.env.example`). Scheduled workflows fetch data on a private runner and commit only the public outputs (`live.json`, `data/log.tsv`), which then trigger a Pages redeploy.

*(Public-repo note: GitHub pauses scheduled workflows after 60 days without a human commit and emails a re-enable link.)*

### Optional free API keys

- **WSDOT Access Code** (`WSDOT_ACCESS_CODE`) — live Seattle–Bellevue–Issaquah/US-2 segment times. Free forever, no card: <https://wsdot.wa.gov/traffic/api/>
- **EIA Open Data** (`EIA_API_KEY`) — weekly WA (`SWA`) & Seattle (`Y48SE`) regular gas (cached 12h in `live.json`). Free forever, no card: <https://www.eia.gov/opendata/register.php>
- **TomTom Routing** (`TOMTOM_API_KEY`) — predictive `departAt` traffic cached 2×/day for I-90 EB & WB (~52/2,500 free req/day, no card): <https://developer.tomtom.com/> (enable **Routing API**; don't enable domain whitelisting on the key used by Actions/Node — use a separate key if pasting into browser `[api keys]`).
- **Google Places API (New)** (`GOOGLE_PLACES_API_KEY`, optional) — live cheapest station pump prices via `fuelOptions` (1,000 free req/mo; throttled to once/20h ≈ 420/mo; requires GCP billing card — set a `500/mo` quota cap): <https://console.cloud.google.com/apis/library/places-backend.googleapis.com>
- **Ntfy pass-closure alerts** (`NTFY_TOPIC`, optional) — free push notification via <https://ntfy.sh/> when Snoqualmie or Stevens Pass transitions to `CLOSED`.
- **EPA `fueleconomy.gov`** (optional) — run `npm run fetch:vehicles` to build `vehicles.json`, or set a Cloudflare Worker CORS proxy URL in `[api keys]` for live dropdowns.

### Snapshot CLI

```bash
npm run snapshot                                            # append to data/log.tsv
node snapshot.js --reverse --corridor us2 --out data/x.csv  # alternate corridor / CSV
node snapshot.js --from "Everett, WA" --to "Wenatchee, WA"  # custom pair
```

To add a custom domain later, add a root `CNAME` file pointing to GitHub Pages.

*Not affiliated with WSDOT, NWS, NWAC, or Amtrak. Always verify live pass, chain, and closure rules before driving.*

## Changelog

Versioning follows `MAJOR.MINOR.PATCH` (major releases, minor = big feature updates, patch = bug fixes).

### v1.0.0 — 2026-12-22
- Built initial static GitHub Pages app for Seattle → Spokane (I-90) with WSDOT pass/sensor/alert/camera feeds, NWAC avalanche danger, NWS alerts, arrival-shifted 6-waypoint Open-Meteo weather, EIA weekly gas, OSRM routing, optional TomTom `departAt` traffic, and CSV/TSV/JSON export.
- Added origin/destination picker with reverse (`↔`), custom city geocoding + OSRM polyline pass matching, bookmarkable URL params, and alternate detours (**US-2 Stevens**, **I-84/US-395 Gorge**).
- Added live Amtraker `#8`/`#7` delay tracking, corridor fuel-stop links (GasBuddy/Maps), hourly `live.json` pipeline (`fetch-extras.js` + `refresh-extras.yml`) for WSDOT travel times, EIA gas, TomTom I-90 EB/WB forecast cache, and optional Google Places `fuelOptions` station prices.
- Added 30 gas & EV presets (defaulting to 2020–2024 Toyota 4Runner 4WD), EV mode (mi/kWh, cold-weather range factor, DC fast-charge stop estimate), custom vehicle numbers, EPA catalog builder (`npm run fetch:vehicles`), and optional live EPA REST lookup via CORS proxy.
- Redesigned into a plain 4-tab utility layout (**Trip view**, **Explore** 1d–10d, **Details**, **Historical**), keeping the warm pine/`#f6f6ef` palette, adding `GOOD/FAIR/BAD/AVOID/CLOSED`, auto sunrise/sunset dark mode, `?depart=` deep links, stacked daylight/temp/elevation + leg pace charts, weekly traffic heatmaps, all-WA passes table, and slot-upserted multi-year `data/log.tsv` snapshots.
- Replaced `Makefile` with zero-dependency `package.json`, added `.env` auto-loading (`.env.example`), 3×/day snapshot workflow (`snapshot.yml`) appending to `data/log.tsv` on `main`, and `node:test` CI.
