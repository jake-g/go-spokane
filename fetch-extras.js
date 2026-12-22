#!/usr/bin/env node
/* go-spokane optional extras & EPA vehicle catalog builder (Node 18+, zero deps)
 *
 * Used by .github/workflows/refresh-extras.yml or locally (`npm run fetch:extras`)
 * for APIs that omit CORS headers or require secret keys.
 *
 * Usage:
 *   node fetch-extras.js              # refresh live.json from configured env vars
 *   node fetch-extras.js --vehicles   # build vehicles.json from EPA vehicles.csv.zip
 *   node fetch-extras.js --all        # run both
 *   node fetch-extras.js --force      # bypass EIA / Google Places freshness throttle
 *
 * Optional env vars (auto-loaded from gitignored .env if present):
 *   WSDOT_ACCESS_CODE       Free key: https://wsdot.wa.gov/traffic/api/
 *   EIA_API_KEY             Free key: https://www.eia.gov/opendata/register.php
 *   GOOGLE_PLACES_API_KEY   Optional: Google Places API (New) fuelOptions
 *                           (1,000 free req/mo; throttled to once per 20h)
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const CONFIG = require('./config.js');
const app = require('./app.js');

const UA = 'go-spokane/1.0 (+https://github.com/jake-g/go-spokane)';
const EIA_TTL_MS = 12 * 3600 * 1000;
const PLACES_TTL_MS = 20 * 3600 * 1000;

function parseWcfDate(val) {
  if (!val) return null;
  const m = String(val).match(/\/Date\((-?\d+)/);
  if (m) return new Date(Number(m[1])).toISOString();
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parseGoogleMoney(priceObj) {
  if (!priceObj || priceObj.units == null) return null;
  const val = Number(priceObj.units) + (Number(priceObj.nanos) || 0) / 1e9;
  return Number.isFinite(val) && val > 0 ? Number(val.toFixed(3)) : null;
}

function isFresh(isoTs, ttlMs) {
  if (!isoTs) return false;
  const ms = Date.parse(isoTs);
  return Number.isFinite(ms) && Date.now() - ms < ttlMs;
}

async function fetchJson(url, opts) {
  const res = await fetch(url, {
    ...(opts || {}),
    headers: { 'User-Agent': UA, Accept: 'application/json', ...((opts && opts.headers) || {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchWsdotTravelTimes(accessCode) {
  const url = `${CONFIG.apis.wsdotTravelTimes}?AccessCode=${encodeURIComponent(accessCode)}`;
  const rows = await fetchJson(url);
  if (!Array.isArray(rows)) throw new Error('Unexpected WSDOT TravelTimes payload');

  const keepRe = /\b(i-?90|via 90|issaquah|mercer|us-?2|everett.*monroe|monroe.*everett)\b/i;
  const i90Re = /\b(i-?90|via 90|mercer|issaquah)\b/i;

  const parsed = rows
    .filter((r) => {
      const text = `${r.Name || ''} ${r.Description || ''}`;
      return keepRe.test(text) && !/\bvia 520\b/i.test(text);
    })
    .map((r) => {
      const start = r.StartPoint || {};
      const end = r.EndPoint || {};
      const cur = Number(r.CurrentTime);
      const avg = Number(r.AverageTime);
      const dist = Number(r.Distance);
      const name = String(r.Name || '').trim();
      const text = `${name} ${r.Description || ''}`;
      const isHov = /\bHOV\b|express/i.test(name);
      let direction = 'both';
      if (/\bEB\b|eastbound|(?:^|[\s(])(seattle|bellevue|everett)[-\s]+(?:to\s+)?(bellevue|issaquah|redmond|monroe)/i.test(text) || /^seattle-(bellevue|issaquah|redmond|woodinville)/i.test(name) || /^bellevue-issaquah/i.test(name)) {
        direction = 'EB';
      } else if (/\bWB\b|westbound|(bellevue|issaquah|redmond|monroe|woodinville)[-\s]+(?:to\s+)?(seattle|bellevue|everett)/i.test(text) || /^(bellevue|issaquah|redmond|woodinville)-seattle/i.test(name) || /^issaquah-bellevue/i.test(name)) {
        direction = 'WB';
      }
      return {
        id: r.TravelTimeID,
        name,
        description: String(r.Description || '').trim(),
        road: String(start.RoadName || end.RoadName || '').trim(),
        direction,
        isHov,
        isI90: !/\bvia 520\b/i.test(text) && (i90Re.test(text) || /090|i-?90/i.test(String(start.RoadName || ''))),
        currentMin: Number.isFinite(cur) ? cur : null,
        averageMin: Number.isFinite(avg) ? avg : null,
        deltaMin: Number.isFinite(cur) && Number.isFinite(avg) ? cur - avg : null,
        distanceMi: Number.isFinite(dist) ? Number(dist.toFixed(1)) : null,
        updatedAt: parseWcfDate(r.TimeUpdated),
      };
    })
    .filter((r) => r.currentMin != null && r.currentMin > 0);

  parsed.sort((a, b) => Number(b.isI90) - Number(a.isI90) || Number(a.isHov) - Number(b.isHov) || a.name.localeCompare(b.name));
  return {
    fetchedAt: new Date().toISOString(),
    segments: parsed.slice(0, 24),
  };
}

// Fetch cheapest & median regular pump price near each unique corridor stop
// using Google Places API (New) fuelOptions (1,000 free calls/mo).
async function fetchGoogleStationGas(apiKey) {
  const unique = new Map();
  for (const c of Object.values(CONFIG.corridors)) {
    for (const s of c.fuelStops || []) {
      const key = `${s.city.toLowerCase()}|${s.state.toUpperCase()}`;
      if (!unique.has(key) && s.lat != null && s.lon != null) unique.set(key, s);
    }
  }
  const stops = {};
  for (const [key, s] of unique.entries()) {
    const data = await fetchJson(CONFIG.apis.googlePlacesNearby, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'places.displayName,places.fuelOptions,places.googleMapsUri',
      },
      body: JSON.stringify({
        includedTypes: ['gas_station'],
        maxResultCount: 15,
        locationRestriction: {
          circle: { center: { latitude: s.lat, longitude: s.lon }, radius: 12000 },
        },
      }),
    });
    const offers = [];
    for (const pl of data.places || []) {
      const fp = pl.fuelOptions && pl.fuelOptions.fuelPrices;
      if (!Array.isArray(fp)) continue;
      const reg = fp.find((x) => x.type === 'REGULAR_UNLEADED');
      const price = reg ? parseGoogleMoney(reg.price) : null;
      if (price != null && price >= 1.5 && price <= 12) {
        offers.push({
          name: (pl.displayName && pl.displayName.text) || 'Station',
          price,
          updateTime: reg.updateTime || null,
          mapsUri: pl.googleMapsUri || null,
        });
      }
    }
    if (offers.length) {
      offers.sort((a, b) => a.price - b.price);
      const median = offers[Math.floor(offers.length / 2)].price;
      stops[key] = {
        city: s.city,
        state: s.state,
        cheapest: offers[0],
        median: Number(median.toFixed(2)),
        stationCount: offers.length,
      };
    }
  }
  return {
    fetchedAt: new Date().toISOString(),
    source: 'Google Places fuelOptions',
    stops,
  };
}

function parseCsvLine(line) {
  const cols = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { cols.push(cur); cur = ''; }
    else cur += ch;
  }
  cols.push(cur);
  return cols;
}

async function buildEpaVehicleCatalog(outPath) {
  const res = await fetch(CONFIG.apis.epaZip, { headers: { 'User-Agent': UA } });
  if (!res.ok) {
    throw new Error(`fueleconomy.gov returned HTTP ${res.status} (may be in maintenance)`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'go-spokane-epa-'));
  const zipPath = path.join(tmpDir, 'vehicles.csv.zip');
  try {
    fs.writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));
    const csv = execFileSync('unzip', ['-p', zipPath, 'vehicles.csv'], {
      maxBuffer: 80 * 1024 * 1024,
      encoding: 'utf8',
    });
    const lines = csv.split(/\r?\n/);
    const header = parseCsvLine(lines[0]);
    const idx = (n) => header.indexOf(n);
    const [iY, iMk, iMd, iDr, iTr, iCy, iDi, iC, iH, iCb, iF] = [
      'year', 'make', 'model', 'drive', 'trany', 'cylinders', 'displ',
      'city08', 'highway08', 'comb08', 'fuelType1',
    ].map(idx);

    const rows = [];
    const seen = new Set();
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const c = parseCsvLine(lines[i]);
      const year = Number(c[iY]);
      if (!year || year < 2008 || /electricity/i.test(c[iF] || '')) continue;
      const make = c[iMk]; const model = c[iMd]; const comb = Number(c[iCb]);
      if (!make || !model || !comb) continue;
      const dr = String(c[iDr] || '');
      const drive = /4-wheel|4wd|part-time/i.test(dr) ? '4WD'
        : /all-wheel|awd/i.test(dr) ? 'AWD' : /rear/i.test(dr) ? 'RWD' : 'FWD';
      const eng = `${c[iDi] ? `${c[iDi]}L ` : ''}${c[iCy] ? `${c[iCy]}cyl` : ''}`.trim();
      const key = `${year}|${make}|${model}|${drive}|${eng}|${comb}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push([year, make, model, drive, eng, Number(c[iC]), Number(c[iH]), comb, (c[iTr] || '').slice(0, 18)]);
    }
    rows.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]) || a[2].localeCompare(b[2]));
    fs.writeFileSync(outPath, JSON.stringify({
      updatedAt: new Date().toISOString(),
      source: 'EPA fueleconomy.gov (2008+, non-EV)',
      fields: ['year', 'make', 'model', 'drive', 'engine', 'city', 'hwy', 'comb', 'trany'],
      rows,
    }), 'utf8');
    process.stdout.write(`wrote ${rows.length} EPA trims -> ${outPath}\n`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function fetchWsdotPassRest(accessCode) {
  const url = `${CONFIG.apis.wsdotPassRest}?AccessCode=${encodeURIComponent(accessCode)}`;
  const rows = await fetchJson(url);
  if (!Array.isArray(rows)) throw new Error('Unexpected WSDOT Pass REST payload');
  const passes = {};
  for (const r of rows) {
    const name = String(r.MountainPassName || '').trim();
    if (!name) continue;
    const temp = Number(r.TemperatureInFahrenheit);
    const eb = (r.RestrictionOne && r.RestrictionOne.RestrictionText) || '';
    const wb = (r.RestrictionTwo && r.RestrictionTwo.RestrictionText) || '';
    const road = String(r.RoadCondition || '').trim();
    const closed = /\bclosed\b/i.test(`${eb} ${wb} ${road}`);
    passes[name.toLowerCase()] = {
      name,
      tempF: Number.isFinite(temp) ? temp : null,
      weather: String(r.WeatherCondition || '').trim(),
      roadCondition: road,
      ebRestriction: String(eb).trim(),
      wbRestriction: String(wb).trim(),
      closed,
      advisoryActive: Boolean(r.TravelAdvisoryActive),
      updatedAt: parseWcfDate(r.DateUpdated),
    };
  }
  return { fetchedAt: new Date().toISOString(), passes };
}

async function notifyPassClosures(topicUrl, prevPasses, nextPasses) {
  if (!topicUrl || !nextPasses || !nextPasses.passes) return;
  const target = /^https?:\/\//i.test(topicUrl) ? topicUrl : `https://ntfy.sh/${topicUrl}`;
  const prevMap = (prevPasses && prevPasses.passes) || {};
  for (const key of Object.keys(nextPasses.passes)) {
    if (!/snoqualmie|stevens/i.test(key)) continue;
    const cur = nextPasses.passes[key];
    const prev = prevMap[key];
    if (cur.closed && !(prev && prev.closed)) {
      await fetch(target, {
        method: 'POST',
        headers: {
          Title: `${cur.name} CLOSED`,
          Priority: 'high',
          Tags: 'warning,car',
        },
        body: `${cur.roadCondition || cur.ebRestriction || 'Closed per WSDOT'}. Check go-spokane for US-2 / I-84 detours.`,
      });
      process.stdout.write(`ntfy sent for ${cur.name} closure\n`);
    }
  }
}

async function refreshExtras(outPath, force) {
  let existing = { updatedAt: null, wsdotTravelTimes: null, wsdotPasses: null, eia: null, tomtom: null, stationGas: null };
  if (fs.existsSync(outPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      existing = {
        updatedAt: parsed.updatedAt || null,
        wsdotTravelTimes: parsed.wsdotTravelTimes || null,
        wsdotPasses: parsed.wsdotPasses || null,
        eia: parsed.eia || null,
        tomtom: parsed.tomtom || null,
        stationGas: parsed.stationGas || null,
      };
    } catch {}
  }
  const prevPasses = existing.wsdotPasses;

  let updatedAny = false;
  const run = async (name, enabled, freshMsg, fn) => {
    if (!enabled) { process.stdout.write(`skip ${name} (env var not set)\n`); return; }
    if (freshMsg) { process.stdout.write(`skip ${name} (${freshMsg})\n`); return; }
    try {
      const val = await fn();
      if (val) { existing[name] = val; updatedAny = true; process.stdout.write(`ok   ${name}\n`); }
    } catch (err) {
      process.stderr.write(`err  ${name}: ${err.message}\n`);
    }
  };

  await run('wsdotTravelTimes', process.env.WSDOT_ACCESS_CODE, null, () =>
    fetchWsdotTravelTimes(process.env.WSDOT_ACCESS_CODE)
  );
  await run('wsdotPasses', process.env.WSDOT_ACCESS_CODE, null, () =>
    fetchWsdotPassRest(process.env.WSDOT_ACCESS_CODE)
  );
  if (process.env.NTFY_TOPIC && existing.wsdotPasses) {
    try { await notifyPassClosures(process.env.NTFY_TOPIC, prevPasses, existing.wsdotPasses); }
    catch (err) { process.stderr.write(`err  ntfy: ${err.message}\n`); }
  }
  await run(
    'eia',
    process.env.EIA_API_KEY,
    !force && existing.eia && isFresh(existing.eia.fetchedAt, EIA_TTL_MS) ? 'fresh <12h' : null,
    async () => {
      const gas = await app.fetchEiaGas(process.env.EIA_API_KEY);
      return gas && gas.live ? { ...gas, fetchedAt: new Date().toISOString() } : null;
    }
  );
  await run('tomtom', process.env.TOMTOM_API_KEY, null, async () => {
    const now = new Date();
    const slots = app.buildDepartureSlots(now);
    const eb = await app.fetchTomTomTraffic(process.env.TOMTOM_API_KEY, app.buildPresetRoute('i90', false), slots);
    await new Promise((r) => setTimeout(r, 400));
    const wb = await app.fetchTomTomTraffic(process.env.TOMTOM_API_KEY, app.buildPresetRoute('i90', true), slots);
    return {
      fetchedAt: now.toISOString(),
      i90_eb: Object.fromEntries(eb),
      i90_wb: Object.fromEntries(wb),
    };
  });
  await run(
    'stationGas',
    process.env.GOOGLE_PLACES_API_KEY,
    !force && existing.stationGas && isFresh(existing.stationGas.fetchedAt, PLACES_TTL_MS) ? 'fresh <20h' : null,
    () => fetchGoogleStationGas(process.env.GOOGLE_PLACES_API_KEY)
  );

  if (updatedAny) {
    existing.updatedAt = new Date().toISOString();
    fs.writeFileSync(outPath, JSON.stringify(existing, null, 2) + '\n', 'utf8');
    process.stdout.write(`wrote ${outPath}\n`);
  } else {
    process.stdout.write('no extras updated; live.json left unchanged\n');
  }
}

async function main() {
  app.loadDotEnv();
  const args = new Set(process.argv.slice(2));
  const force = args.has('--force');
  const doVehicles = args.has('--vehicles') || args.has('--all');
  const doExtras = !args.has('--vehicles') || args.has('--all') || args.has('--extras');
  if (doExtras) await refreshExtras(path.join(__dirname, 'live.json'), force);
  if (doVehicles) await buildEpaVehicleCatalog(path.join(__dirname, 'vehicles.json'));
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`fetch-extras failed: ${err.message}\n`);
    process.exit(1);
  });
}

module.exports = { parseWcfDate, parseGoogleMoney, parseCsvLine };
