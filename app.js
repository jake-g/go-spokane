/* go-spokane application logic
 * Runs in both the browser (<script>) and Node 18+ (require('./app.js')
 * for snapshot.js, fetch-extras.js, and test.js). Zero external dependencies.
 */
(function (root) {
  'use strict';

  const CONFIG =
    typeof module !== 'undefined' && module.exports
      ? require('./config.js')
      : root.GO_SPOKANE_CONFIG;

  const WMO_LABELS = {
    0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast',
    45: 'fog', 48: 'rime fog',
    51: 'lt drizzle', 53: 'drizzle', 55: 'hvy drizzle',
    56: 'frz drizzle', 57: 'hvy frz drizzle',
    61: 'lt rain', 63: 'rain', 65: 'hvy rain',
    66: 'frz rain', 67: 'hvy frz rain',
    71: 'lt snow', 73: 'snow', 75: 'hvy snow', 77: 'snow grains',
    80: 'rain shwrs', 81: 'mod shwrs', 82: 'hvy shwrs',
    85: 'snow shwrs', 86: 'hvy snow shwrs',
    95: 't-storm', 96: 't-storm/hail', 99: 'hvy t-storm',
  };

  const STATE_SLUGS = {
    WA: 'washington', OR: 'oregon', ID: 'idaho', MT: 'montana',
    CA: 'california', NV: 'nevada', WY: 'wyoming', UT: 'utah',
    CO: 'colorado', BC: 'british-columbia',
  };

  const STATE_ABBR_BY_NAME = Object.fromEntries(
    Object.entries(STATE_SLUGS).map(([k, v]) => [v.replace(/-/g, ' '), k])
  );

  const PNW_STATES = new Set(['WA', 'OR', 'ID', 'MT']);
  const FREEZING_CODES = new Set([56, 57, 66, 67]);
  const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);
  const RAIN_CODES = new Set([51, 53, 55, 61, 63, 65, 80, 81, 82, 95, 96, 99]);
  const BLAST_RE = /\b(avalanche|blast(?:ing)?|control\s+work|explosive|slide)\b/i;
  const CRASH_RE = /\b(crash|collision|spinout|spin-out|jackknife|blocked|wreck|overturned)\b/i;
  const PT_FORMATTERS = Object.create(null);

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const pad2 = (n) => String(n).padStart(2, '0');
  const wmoLabel = (code) => WMO_LABELS[code] || `code ${code}`;
  const addHours = (d, h) => new Date(d.getTime() + h * 3600000);
  const addMinutes = (d, m) => new Date(d.getTime() + m * 60000);

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function safeUrl(url) {
    try {
      const p = new URL(String(url || ''));
      return p.protocol === 'https:' || p.protocol === 'http:' ? p.href : '#';
    } catch {
      return '#';
    }
  }

  function isNodeEnv() {
    return typeof process !== 'undefined' && process.versions &&
      Boolean(process.versions.node) && typeof window === 'undefined';
  }

  // Minimal .env loader (Node only; never overrides already-set env vars)
  function loadDotEnv(filePath) {
    if (!isNodeEnv()) return;
    const fs = require('node:fs');
    const path = require('node:path');
    const target = filePath || path.join(__dirname, '.env');
    if (!fs.existsSync(target)) return;
    for (const raw of fs.readFileSync(target, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) continue;
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  }

  function getPtParts(date, tz) {
    const key = tz || CONFIG.timezone;
    let fmt = PT_FORMATTERS[key];
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: key, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
      });
      PT_FORMATTERS[key] = fmt;
    }
    const d = date instanceof Date ? date : new Date(date);
    const parts = {};
    for (const p of fmt.formatToParts(d)) {
      if (p.type !== 'literal') parts[p.type] = p.value;
    }
    const hour = Number(parts.hour) % 24;
    return {
      year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
      hour, minute: Number(parts.minute), weekday: parts.weekday,
      dateKey: `${parts.year}-${parts.month}-${parts.day}`,
      hourKey: `${parts.year}-${parts.month}-${parts.day}T${pad2(hour)}:00`,
    };
  }

  function ptWallToDate(year, month, day, hour, tz) {
    const targetTz = tz || CONFIG.timezone;
    let guess = new Date(Date.UTC(year, month - 1, day, hour + 8, 0, 0));
    for (let i = 0; i < 2; i++) {
      const p = getPtParts(guess, targetTz);
      const diff = Date.UTC(year, month - 1, day, hour, 0, 0) -
        Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0);
      if (diff === 0) break;
      guess = new Date(guess.getTime() + diff);
    }
    return guess;
  }

  function addCalendarDays(year, month, day, delta) {
    const d = new Date(Date.UTC(year, month - 1, day + delta));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  }

  function formatHourShort(hour, minute) {
    const h = ((hour % 24) + 24) % 24;
    const h12 = h % 12 === 0 ? 12 : h % 12;
    const suf = h < 12 ? 'a' : 'p';
    return minute != null ? `${h12}:${pad2(minute)}${suf}` : `${h12}:00${suf}`;
  }

  function formatDuration(minutes) {
    const m = Math.max(0, Math.round(minutes));
    return `${Math.floor(m / 60)}h ${pad2(m % 60)}m`;
  }

  function formatDelta(minutes) {
    const m = Math.round(minutes);
    return m >= 0 ? `+${m}m` : `${m}m`;
  }

  function formatMoney(amount, decimals) {
    return `$${Number(amount).toFixed(decimals == null ? 0 : decimals)}`;
  }

  function formatPtIso(date, tz) {
    const p = getPtParts(date, tz);
    return `${p.dateKey} ${pad2(p.hour)}:${pad2(p.minute)} PT`;
  }

  function formatShortRange(start, end) {
    const toDate = (v) => {
      if (!v) return null;
      const d = v instanceof Date ? v : new Date(v);
      return Number.isNaN(d.getTime()) ? null : d;
    };
    const s = toDate(start); const e = toDate(end);
    if (!s && !e) return '';
    const fmt = (d, includeDate) => {
      const p = getPtParts(d);
      const t = formatHourShort(p.hour, p.minute === 0 ? null : p.minute).replace(':00', '');
      return includeDate ? `${p.weekday} ${p.month}/${p.day} ${t}` : t;
    };
    if (s && e) {
      const ps = getPtParts(s);
      const pe = getPtParts(e);
      return ps.dateKey === pe.dateKey
        ? `${fmt(s, true)}–${fmt(e, false)}`
        : `${fmt(s, true)}–${fmt(e, true)}`;
    }
    return s ? `from ${fmt(s, true)}` : `until ${fmt(e, true)}`;
  }

  function shortNwsArea(areaDesc) {
    const parts = String(areaDesc || '').split(';').map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return '';
    const prefer = [
      /snoqualmie|northern king|southern king/i,
      /spokane/i,
      /kittitas|ellensburg|east(?:ern)?\s+(?:slopes.*)?washington\s+cascades/i,
      /moses lake|columbia basin|grant/i,
      /adams|lincoln|ritzville/i,
      /stevens|wenatchee|chelan/i,
      /columbia river gorge|hood river/i,
    ];
    for (const re of prefer) {
      const hit = parts.find((x) => re.test(x));
      if (hit) {
        return hit
          .replace(/^Cascades of /i, '')
          .replace(/\s+Count(?:y|ies)$/i, '')
          .replace(/Upper Slopes of the /i, '')
          .replace(/Eastern Washington Cascades Crest/i, 'E. Cascades')
          .slice(0, 28);
      }
    }
    return parts[0].slice(0, 28);
  }

  function formatNwsDesc(text) {
    return String(text || '')
      .replace(/\s*\*\s*(WHAT|WHERE|WHEN|IMPACTS|ADDITIONAL DETAILS)\.\.\./g, '\n* $1... ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function formatDayHeading(date, tz, label) {
    const p = getPtParts(date, tz);
    const mo = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return label && label !== p.weekday
      ? `${label} — ${p.weekday}, ${mo[p.month - 1]} ${p.day}`
      : `${p.weekday}, ${mo[p.month - 1]} ${p.day}`;
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad;
    const dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function minDistToCoordsKm(lat, lon, coords) {
    let best = Infinity;
    for (let i = 0; i < coords.length; i++) {
      const c = coords[i];
      const d = haversineKm(lat, lon, c[1], c[0]);
      if (d < best) best = d;
    }
    return best;
  }

  function getVehicleById(id) {
    return CONFIG.vehicles.find((v) => v.id === id) ||
      CONFIG.vehicles.find((v) => v.id === CONFIG.defaultVehicleId) ||
      CONFIG.vehicles[0];
  }

  function isAwdVehicle(v) {
    return Boolean(v && (v.drive === '4WD' || v.drive === 'AWD'));
  }

  function normalizeCityKey(text) {
    return String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function matchKnownCity(text) {
    const raw = normalizeCityKey(text);
    if (!raw) return null;
    const base = raw.replace(/,\s*[a-z]{2}$/, '').trim();
    for (const c of CONFIG.knownCities) {
      if (normalizeCityKey(c.label) === raw || normalizeCityKey(c.name) === base && (!raw.includes(',') || raw.endsWith(c.state.toLowerCase()))) {
        return c;
      }
      if ((c.aliases || []).includes(raw)) return c;
    }
    return null;
  }

  function isSeattleSpokanePair(originText, destText) {
    const o = matchKnownCity(originText);
    const d = matchKnownCity(destText);
    if (!o || !d) return null;
    if (o.short === 'SEA' && d.short === 'GEG') return { reversed: false };
    if (o.short === 'GEG' && d.short === 'SEA') return { reversed: true };
    return null;
  }

  // Build an active route descriptor for a preset corridor (forward or reversed)
  function buildPresetRoute(corridorId, reversed) {
    const base = CONFIG.corridors[corridorId] || CONFIG.corridors[CONFIG.defaultCorridorId];
    const isRev = Boolean(reversed);
    const maxMiles = base.distanceMiles;
    const maxOffset = base.waypoints[base.waypoints.length - 1].offsetHours;
    const waypoints = (isRev ? [...base.waypoints].reverse() : base.waypoints.map((w) => ({ ...w })))
      .map((w) => ({
        ...w,
        miles: isRev ? Math.max(0, Math.round(maxMiles - w.miles)) : w.miles,
        offsetHours: isRev ? Math.max(0, Number((maxOffset - w.offsetHours).toFixed(2))) : w.offsetHours,
      }));
    const fuelStops = (isRev ? [...base.fuelStops].reverse() : base.fuelStops.map((s) => ({ ...s })))
      .map((s) => ({ ...s, miles: isRev ? Math.max(0, maxMiles - s.miles) : s.miles }));
    return {
      ...base,
      isCustom: false,
      isSeaGeg: true,
      reversed: isRev,
      direction: isRev ? 'Westbound' : 'Eastbound',
      dirCode: isRev ? 'WB' : 'EB',
      origin: isRev ? 'Spokane, WA' : 'Seattle, WA',
      destination: isRev ? 'Seattle, WA' : 'Spokane, WA',
      originShort: isRev ? 'GEG' : 'SEA',
      destShort: isRev ? 'SEA' : 'GEG',
      pairLabel: isRev ? 'GEG -> SEA' : 'SEA -> GEG',
      waypoints,
      fuelStops,
    };
  }

  // Sample N evenly spaced waypoints along an OSRM GeoJSON LineString
  function sampleRouteWaypoints(coords, origin, dest, totalMiles, baselineMin, count) {
    const n = Math.max(2, count || 6);
    if (!coords || coords.length < 2) {
      return [
        { id: 'orig', name: origin.name, short: origin.short, lat: origin.lat, lon: origin.lon, elevM: 'nan', miles: 0, offsetHours: 0 },
        { id: 'dest', name: dest.name, short: dest.short, lat: dest.lat, lon: dest.lon, elevM: 'nan', miles: Math.round(totalMiles), offsetHours: Number((baselineMin / 60).toFixed(2)) },
      ];
    }
    const cum = [0];
    for (let i = 1; i < coords.length; i++) {
      cum.push(cum[i - 1] + haversineKm(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]));
    }
    const totalKm = cum[cum.length - 1] || 1;
    const out = [];
    for (let k = 0; k < n; k++) {
      if (k === 0) {
        out.push({ id: 'orig', name: origin.name, short: origin.short, lat: origin.lat, lon: origin.lon, elevM: 'nan', miles: 0, offsetHours: 0 });
        continue;
      }
      if (k === n - 1) {
        out.push({ id: 'dest', name: dest.name, short: dest.short, lat: dest.lat, lon: dest.lon, elevM: 'nan', miles: Math.round(totalMiles), offsetHours: Number((baselineMin / 60).toFixed(2)) });
        continue;
      }
      const frac = k / (n - 1);
      const target = frac * totalKm;
      let idx = 1;
      while (idx < cum.length - 1 && cum[idx] < target) idx++;
      const [lon, lat] = coords[idx];
      const mi = Math.round(frac * totalMiles);
      out.push({
        id: `wp${k}`,
        name: `Mile ${mi}`,
        short: `M${mi}`,
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        elevM: 'nan',
        miles: mi,
        offsetHours: Number(((frac * baselineMin) / 60).toFixed(2)),
        isPass: k === Math.floor(n / 2),
      });
    }
    return out;
  }

  function buildCustomRoute(origin, dest, osrm, allPasses) {
    const distanceMiles = Math.max(5, osrm.distanceMiles);
    // OSRM underestimates rural 65-70 mph US interstates slightly; calibrate gently
    const baselineMinutes = Math.max(10, Math.round(osrm.rawMinutes * 0.87));
    const coords = osrm.coords || [[origin.lon, origin.lat], [dest.lon, dest.lat]];
    const waypoints = sampleRouteWaypoints(coords, origin, dest, distanceMiles, baselineMinutes, 6);

    // Match closest WSDOT mountain pass within 18 km of route polyline
    let matchedPass = null;
    let bestKm = 18;
    for (const p of allPasses || []) {
      if (p.lat == null || p.lon == null) continue;
      const d = minDistToCoordsKm(p.lat, p.lon, coords);
      if (d < bestKm) {
        bestKm = d;
        matchedPass = p;
      }
    }
    if (matchedPass) {
      let bestIdx = 1;
      let bestWpD = Infinity;
      for (let i = 1; i < waypoints.length - 1; i++) {
        waypoints[i].isPass = false;
        const d = haversineKm(matchedPass.lat, matchedPass.lon, waypoints[i].lat, waypoints[i].lon);
        if (d < bestWpD) { bestWpD = d; bestIdx = i; }
      }
      waypoints[bestIdx].name = matchedPass.name.replace(/\s+(I|US|SR)\s*\d+.*$/i, '');
      waypoints[bestIdx].short = 'PASS';
      waypoints[bestIdx].lat = matchedPass.lat;
      waypoints[bestIdx].lon = matchedPass.lon;
      waypoints[bestIdx].elevM = Math.round((matchedPass.elevationFt || 3000) * 0.3048);
      waypoints[bestIdx].isPass = true;
    }

    const dLon = dest.lon - origin.lon;
    const dLat = dest.lat - origin.lat;
    let direction = 'Eastbound';
    let dirCode = 'EB';
    if (Math.abs(dLat) > Math.abs(dLon)) {
      direction = dLat >= 0 ? 'Northbound' : 'Southbound';
      dirCode = dLat >= 0 ? 'NB' : 'SB';
    } else if (dLon < 0) {
      direction = 'Westbound';
      dirCode = 'WB';
    }

    const fuelStops = [
      { city: origin.name, state: origin.state || 'WA', miles: 0, spreadVsWa: origin.state === 'OR' ? -0.3 : 0.1, metroMatch: origin.name.toLowerCase(), note: 'origin' },
      { city: dest.name, state: dest.state || 'WA', miles: Math.round(distanceMiles), spreadVsWa: dest.state === 'OR' ? -0.3 : -0.1, metroMatch: dest.name.toLowerCase(), note: 'destination' },
    ];

    const touchesSeattle = haversineKm(origin.lat, origin.lon, 47.6062, -122.3321) < 40 ||
      haversineKm(dest.lat, dest.lon, 47.6062, -122.3321) < 40;
    const leavesSeattle = haversineKm(origin.lat, origin.lon, 47.6062, -122.3321) < 40;

    return {
      id: 'custom',
      label: `${origin.name} -> ${dest.name}`,
      shortLabel: 'OSRM',
      highway: 'custom route',
      isCustom: true,
      isSeaGeg: false,
      reversed: !leavesSeattle && touchesSeattle,
      touchesSeattle,
      direction,
      dirCode,
      origin: origin.label,
      destination: dest.label,
      originShort: origin.short,
      destShort: dest.short,
      pairLabel: `${origin.short} -> ${dest.short}`,
      distanceMiles,
      baselineMinutes,
      passName: matchedPass ? matchedPass.name : `${waypoints[Math.floor(waypoints.length / 2)].name} (midpoint)`,
      passElevationFt: matchedPass ? matchedPass.elevationFt : null,
      wsdotPassMatch: matchedPass ? matchedPass.name.toLowerCase() : null,
      wsdotSummitMatch: matchedPass ? matchedPass.name.split(/\s+/)[0].toLowerCase() : null,
      nwacZoneMatch: matchedPass ? matchedPass.name.toLowerCase().replace(/\s+(i|us|sr)\s*\d+.*$/, '') : null,
      coords,
      nwsStates: null, // Use point= queries for custom routes
      externalPassUrl: 'https://wsdot.com/travel/real-time/map/',
      externalPassLabel: 'WSDOT Map',
      waypoints,
      cameras: [],
      fuelStops,
    };
  }

  // ---------------------------------------------------------------------------
  // Fetch helpers (browser + Node 18+)
  // ---------------------------------------------------------------------------

  async function fetchJson(url, opts) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('offline');
    }
    const options = opts || {};
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || CONFIG.fetchTimeoutMs);
    try {
      const headers = { ...(options.headers || {}) };
      if (isNodeEnv() && !headers['User-Agent']) {
        headers['User-Agent'] = 'go-spokane/1.0 (+https://github.com/jake-g/go-spokane)';
      }
      const res = await fetch(url, { headers, signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function geocodeCity(text) {
    const known = matchKnownCity(text);
    if (known) return known;
    const raw = String(text || '').trim();
    if (!raw) throw new Error('City name required');
    const parts = raw.split(',').map((s) => s.trim());
    const name = parts[0];
    const stateHintRaw = (parts[1] || '').toLowerCase();
    const stateHint = stateHintRaw.length === 2
      ? stateHintRaw.toUpperCase()
      : STATE_ABBR_BY_NAME[stateHintRaw] || null;
    const qs = new URLSearchParams({ name, count: '8', language: 'en', format: 'json', countryCode: 'US' });
    const data = await fetchJson(`${CONFIG.apis.openMeteoGeocode}?${qs}`);
    const results = data.results || [];
    if (!results.length) throw new Error(`City not found: ${raw}`);
    const score = (r) => {
      const abbr = STATE_ABBR_BY_NAME[String(r.admin1 || '').toLowerCase()] || '';
      let s = Math.log10((r.population || 100) + 10);
      if (stateHint && abbr === stateHint) s += 50;
      else if (stateHint && abbr && abbr !== stateHint) s -= 20;
      if (PNW_STATES.has(abbr)) s += 8;
      return s;
    };
    results.sort((a, b) => score(b) - score(a));
    const best = results[0];
    const abbr = STATE_ABBR_BY_NAME[String(best.admin1 || '').toLowerCase()] ||
      String(best.admin1 || '').slice(0, 2).toUpperCase();
    const short = best.name.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'CTY';
    return {
      label: abbr ? `${best.name}, ${abbr}` : best.name,
      name: best.name,
      state: abbr,
      short,
      lat: best.latitude,
      lon: best.longitude,
    };
  }

  async function fetchWsdotAllPasses() {
    const qs = new URLSearchParams({
      where: '1=1', outFields: '*', returnGeometry: 'true', outSR: '4326', f: 'json',
    });
    const data = await fetchJson(`${CONFIG.apis.wsdotPass}?${qs}`);
    return (data.features || []).map((f) => {
      const a = f.attributes || {};
      const eb = String(a.PublicMessage1 || '').trim() || 'No restrictions';
      const wb = String(a.PublicMessage2 || '').trim() || 'No restrictions';
      const rc = String(a.RoadCondition || '—').trim();
      const closedEb = /\bclosed\b/i.test(`${eb} ${rc}`);
      const closedWb = /\bclosed\b/i.test(`${wb} ${rc}`);
      return {
        id: a.OBJECTID,
        name: String(a.PassName || '').trim(),
        elevationFt: Number(a.Elevation) || null,
        weather: String(a.Weather || '—').trim(),
        roadCondition: rc,
        ebDirection: a.TravelDirection1 || 'Eastbound',
        ebRestriction: eb,
        wbDirection: a.TravelDirection2 || 'Westbound',
        wbRestriction: wb,
        closedEb,
        closedWb,
        closed: closedEb || closedWb,
        lat: f.geometry && typeof f.geometry.y === 'number' ? f.geometry.y : null,
        lon: f.geometry && typeof f.geometry.x === 'number' ? f.geometry.x : null,
      };
    });
  }

  async function fetchWsdotSummitWeather(matchStr) {
    if (!matchStr) return null;
    const safe = String(matchStr).replace(/[^a-zA-Z0-9\s-]/g, '').trim();
    if (!safe) return null;
    const qs = new URLSearchParams({
      where: `WeatherStationDescription LIKE '%${safe}%'`,
      outFields: 'WeatherStationDescription,WeatherReportDateTime,TemperatureFarhenheit,WindSpeed,CardinalCompassDirection,Visibility',
      returnGeometry: 'false',
      f: 'json',
    });
    const data = await fetchJson(`${CONFIG.apis.wsdotWeather}?${qs}`);
    const feats = data.features || [];
    const exact = feats.find((f) => /summit|mp 64|us 2|i-90/i.test(String(f.attributes.WeatherStationDescription || ''))) || feats[0];
    if (!exact) return null;
    const a = exact.attributes;
    const tempF = Number(a.TemperatureFarhenheit);
    const windMph = Number(a.WindSpeed);
    const visMi = Number(a.Visibility);
    return {
      station: a.WeatherStationDescription || safe,
      tempF: Number.isFinite(tempF) ? tempF : null,
      windMph: Number.isFinite(windMph) ? windMph : null,
      windDir: String(a.CardinalCompassDirection || '').trim(),
      visibilityMi: Number.isFinite(visMi) ? visMi : null,
      reportedAt: a.WeatherReportDateTime ? new Date(Number(a.WeatherReportDateTime)) : null,
    };
  }

  async function fetchWsdotAllAlerts() {
    const qs = new URLSearchParams({
      where: '1=1',
      outFields: 'OBJECTID,Road,RoadDirection,EventCategoryDescription,EventPriorityID,RoadClosedFlag,HeadlineMessage,LastModifiedDate',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
    });
    const data = await fetchJson(`${CONFIG.apis.wsdotAlerts}?${qs}`);
    return (data.features || []).map((f) => {
      const a = f.attributes || {};
      const headline = String(a.HeadlineMessage || '').trim();
      const category = String(a.EventCategoryDescription || 'Notice').trim();
      return {
        id: a.OBJECTID,
        road: String(a.Road || '').trim() || 'WA Hwy',
        direction: String(a.RoadDirection || '').trim() || 'Both',
        category,
        priority: Number(a.EventPriorityID) || 4,
        closed: Number(a.RoadClosedFlag) === 1 || /\b(all lanes closed|road closed|pass closed)\b/i.test(headline),
        isBlasting: BLAST_RE.test(`${category} ${headline}`),
        isCrash: CRASH_RE.test(`${category} ${headline}`),
        headline,
        updatedAt: a.LastModifiedDate ? new Date(Number(a.LastModifiedDate)) : null,
        lat: f.geometry && typeof f.geometry.y === 'number' ? f.geometry.y : null,
        lon: f.geometry && typeof f.geometry.x === 'number' ? f.geometry.x : null,
      };
    }).filter((a) => a.headline);
  }

  function filterAlertsForRoute(allAlerts, route) {
    const oppDir = route.dirCode === 'EB' ? /^westbound$/i
      : route.dirCode === 'WB' ? /^eastbound$/i
      : route.dirCode === 'NB' ? /^southbound$/i
      : /^northbound$/i;
    const roadRe = route.wsdotRoadPattern ? new RegExp(route.wsdotRoadPattern, 'i') : null;
    const headRe = route.wsdotHeadlinePattern ? new RegExp(route.wsdotHeadlinePattern, 'i') : null;

    const matched = [];
    for (const a of allAlerts || []) {
      let keep = false;
      if (route.isCustom) {
        const dKm = a.lat != null && a.lon != null && route.coords
          ? minDistToCoordsKm(a.lat, a.lon, route.coords) : Infinity;
        keep = dKm <= 5;
      } else {
        keep = Boolean((roadRe && roadRe.test(a.road)) || (headRe && headRe.test(a.headline)));
      }
      if (!keep) continue;
      const oppositeOnly = oppDir.test(a.direction);
      const minorCat = /^(rest area|road report|special event|information)$/i.test(a.category) || oppositeOnly;
      const isMajor = a.closed || a.isBlasting || a.isCrash || (a.priority <= 2 && !minorCat);
      matched.push({ ...a, oppositeOnly, isMajor });
    }
    matched.sort((x, y) => {
      const rank = (r) => (r.closed ? 0 : 100) + (r.isBlasting ? 0 : 50) +
        (r.isCrash ? 0 : 30) + (r.oppositeOnly ? 200 : 0) + r.priority * 10;
      const lonDiff = route.reversed ? (y.lon || 0) - (x.lon || 0) : (x.lon || 0) - (y.lon || 0);
      return rank(x) - rank(y) || lonDiff;
    });
    return matched;
  }

  async function fetchNwsAlerts(route) {
    const headers = { Accept: 'application/geo+json' };
    const seen = new Set();
    const raw = [];
    if (route.isCustom) {
      const wps = route.waypoints;
      const pts = [wps[0], wps[Math.floor(wps.length / 2)], wps[wps.length - 1]];
      const resList = await Promise.allSettled(
        pts.map((p) => fetchJson(`${CONFIG.apis.nwsAlerts}?point=${p.lat.toFixed(4)},${p.lon.toFixed(4)}`, { headers }))
      );
      for (const r of resList) {
        if (r.status !== 'fulfilled') continue;
        for (const f of r.value.features || []) {
          const id = (f.properties && f.properties.id) || f.id;
          if (!seen.has(id)) { seen.add(id); raw.push(f); }
        }
      }
    } else {
      const area = (route.nwsStates || ['WA']).join(',');
      const data = await fetchJson(`${CONFIG.apis.nwsAlerts}?area=${area}`, { headers });
      const kws = route.nwsAreaKeywords || [];
      for (const f of data.features || []) {
        const desc = String((f.properties && f.properties.areaDesc) || '').toLowerCase();
        if (kws.some((k) => desc.includes(k))) raw.push(f);
      }
    }
    const sevOrder = { Extreme: 0, Severe: 1, Moderate: 2, Minor: 3, Unknown: 4 };
    return raw.map((f) => {
      const p = f.properties || {};
      return {
        id: p.id || f.id,
        event: String(p.event || 'Weather Alert'),
        severity: String(p.severity || 'Unknown'),
        headline: String(p.headline || p.event || ''),
        areaDesc: String(p.areaDesc || ''),
        onset: p.onset ? new Date(p.onset) : null,
        ends: p.ends || p.expires ? new Date(p.ends || p.expires) : null,
        description: String(p.description || '').trim(),
      };
    }).sort((a, b) => (sevOrder[a.severity] ?? 4) - (sevOrder[b.severity] ?? 4) || a.event.localeCompare(b.event));
  }

  async function fetchOpenMeteo(route) {
    const wps = route.waypoints;
    const qs = new URLSearchParams({
      latitude: wps.map((w) => w.lat).join(','),
      longitude: wps.map((w) => w.lon).join(','),
      elevation: wps.map((w) => w.elevM).join(','),
      hourly: 'temperature_2m,precipitation,snowfall,weather_code,wind_gusts_10m,visibility,is_day,freezing_level_height',
      daily: 'sunrise,sunset',
      temperature_unit: 'fahrenheit',
      wind_speed_unit: 'mph',
      precipitation_unit: 'inch',
      forecast_days: '11',
      timezone: CONFIG.timezone,
    });
    const raw = await fetchJson(`${CONFIG.apis.openMeteo}?${qs}`);
    const list = Array.isArray(raw) ? raw : [raw];
    return wps.map((wp, idx) => {
      const h = (list[idx] && list[idx].hourly) || {};
      const times = h.time || [];
      const byHour = Object.create(null);
      for (let i = 0; i < times.length; i++) {
        const visRaw = h.visibility && h.visibility[i];
        const visMi = typeof visRaw === 'number' && Number.isFinite(visRaw)
          ? (visRaw > 100 ? visRaw / 1609.344 : visRaw) : 10;
        const flhRaw = h.freezing_level_height && h.freezing_level_height[i];
        byHour[times[i]] = {
          tempF: h.temperature_2m ? h.temperature_2m[i] : null,
          precipIn: h.precipitation ? h.precipitation[i] || 0 : 0,
          snowIn: h.snowfall ? h.snowfall[i] || 0 : 0,
          code: h.weather_code ? h.weather_code[i] : 0,
          gustMph: h.wind_gusts_10m ? h.wind_gusts_10m[i] || 0 : 0,
          visMi,
          isDay: h.is_day ? h.is_day[i] === 1 : true,
          freezingLevelFt: typeof flhRaw === 'number' && Number.isFinite(flhRaw)
            ? Math.round(flhRaw * 3.28084) : null,
        };
      }
      const dl = (list[idx] && list[idx].daily) || {};
      const sunByDate = Object.create(null);
      for (let d = 0; d < (dl.time || []).length; d++) {
        sunByDate[dl.time[d]] = {
          sunrise: dl.sunrise && dl.sunrise[d] ? dl.sunrise[d] : null,
          sunset: dl.sunset && dl.sunset[d] ? dl.sunset[d] : null,
        };
      }
      return {
        waypoint: wp,
        elevFt: list[idx] && typeof list[idx].elevation === 'number'
          ? Math.round(list[idx].elevation * 3.28084) : (wp.elevFt || null),
        byHour,
        sunByDate,
      };
    });
  }

  async function fetchAirQuality(route) {
    const wps = route.waypoints;
    const pts = [wps[0], wps[Math.floor(wps.length / 2)], wps[wps.length - 1]];
    const qs = new URLSearchParams({
      latitude: pts.map((w) => w.lat).join(','),
      longitude: pts.map((w) => w.lon).join(','),
      hourly: 'us_aqi,pm2_5',
      forecast_days: '3',
      timezone: CONFIG.timezone,
    });
    const raw = await fetchJson(`${CONFIG.apis.openMeteoAq}?${qs}`, { timeoutMs: 7000 });
    const list = Array.isArray(raw) ? raw : [raw];
    return pts.map((wp, idx) => {
      const h = (list[idx] && list[idx].hourly) || {};
      const byHour = Object.create(null);
      for (let i = 0; i < (h.time || []).length; i++) {
        byHour[h.time[i]] = {
          aqi: h.us_aqi ? h.us_aqi[i] : null,
          pm25: h.pm2_5 ? h.pm2_5[i] : null,
        };
      }
      return { name: wp.name, short: wp.short, offsetHours: wp.offsetHours, byHour };
    });
  }

  async function fetchNwacAll() {
    const data = await fetchJson(CONFIG.apis.nwac);
    return (data.features || []).map((f) => {
      const p = f.properties || {};
      return {
        zone: String(p.name || ''),
        danger: String(p.danger || 'unknown').toLowerCase(),
        advice: String(p.travel_advice || '').trim(),
        link: safeUrl(p.link || 'https://nwac.us/'),
      };
    });
  }

  function matchNwacZone(zones, matchStr) {
    if (!zones || !matchStr) return null;
    const m = matchStr.toLowerCase();
    return zones.find((z) => z.zone.toLowerCase().includes(m)) || null;
  }

  function parseAmtrakTrain(list, trainNum, depCode, arrCode, now) {
    if (!Array.isArray(list) || !list.length) return null;
    const refMs = (now || new Date()).getTime();
    const candidates = list.map((t) => {
      const st = Array.isArray(t.stations) ? t.stations : [];
      const dep = st.find((s) => s.code === depCode);
      const arr = st.find((s) => s.code === arrCode);
      const schArrMs = arr && arr.schArr ? Date.parse(arr.schArr) : NaN;
      const estArrMs = arr && arr.arr ? Date.parse(arr.arr) : NaN;
      const schDepMs = dep && dep.schDep ? Date.parse(dep.schDep) : NaN;
      const estDepMs = dep && dep.dep ? Date.parse(dep.dep) : NaN;
      const arrDelayMin = Number.isFinite(schArrMs) && Number.isFinite(estArrMs)
        ? Math.round((estArrMs - schArrMs) / 60000) : null;
      const depDelayMin = Number.isFinite(schDepMs) && Number.isFinite(estDepMs)
        ? Math.round((estDepMs - schDepMs) / 60000) : null;
      const enrouteToDest = arr && arr.status !== 'Departed' && arr.status !== 'Station';
      return {
        trainId: t.trainID || trainNum,
        trainState: t.trainState || 'Active',
        lastStation: t.eventName || t.eventCode || '—',
        depStatus: dep ? dep.status : '',
        arrStatus: arr ? arr.status : '',
        schDep: dep ? dep.schDep : null,
        estDep: dep ? dep.dep : null,
        schArr: arr ? arr.schArr : null,
        estArr: arr ? arr.arr : null,
        depDelayMin,
        arrDelayMin,
        delayMin: arrDelayMin != null ? arrDelayMin : depDelayMin,
        enrouteToDest,
        sortDist: Number.isFinite(estArrMs) ? Math.abs(estArrMs - refMs) : Infinity,
      };
    });
    candidates.sort((a, b) => Number(b.enrouteToDest) - Number(a.enrouteToDest) || a.sortDist - b.sortDist);
    return candidates[0];
  }

  async function fetchAmtrakStatus(reversed, now) {
    const cfg = reversed ? CONFIG.referenceModes.train.westbound : CONFIG.referenceModes.train.eastbound;
    const data = await fetchJson(`${CONFIG.apis.amtraker}/${cfg.trainNum}`);
    const list = data[cfg.trainNum] || data[String(cfg.trainNum)] || [];
    return parseAmtrakTrain(list, cfg.trainNum, cfg.depStation, cfg.arrStation, now);
  }

  async function fetchEiaGas(apiKey) {
    const key = (apiKey || '').trim() || 'DEMO_KEY';
    const qs = `api_key=${encodeURIComponent(key)}&frequency=weekly&data[0]=value` +
      '&facets[duoarea][]=SWA&facets[duoarea][]=Y48SE&facets[product][]=EPMR' +
      '&sort[0][column]=period&sort[0][direction]=desc&length=6';
    const data = await fetchJson(`${CONFIG.apis.eiaGas}?${qs}`);
    const rows = (data.response && data.response.data) || [];
    const waRows = rows.filter((r) => r.duoarea === 'SWA');
    const seaRows = rows.filter((r) => r.duoarea === 'Y48SE');
    if (!waRows.length && !seaRows.length) throw new Error('No EIA rows');
    return {
      wa: waRows[0] ? Number(waRows[0].value) : CONFIG.gasFallback.wa,
      waPrev: waRows[1] ? Number(waRows[1].value) : null,
      seattle: seaRows[0] ? Number(seaRows[0].value) : CONFIG.gasFallback.seattle,
      seattlePrev: seaRows[1] ? Number(seaRows[1].value) : null,
      period: (waRows[0] && waRows[0].period) || (seaRows[0] && seaRows[0].period) || '',
      usedDemoKey: key === 'DEMO_KEY',
      live: true,
    };
  }

  async function fetchOsrm(coordsList, withGeom) {
    const pathStr = coordsList.map((c) => `${c[0]},${c[1]}`).join(';');
    const qs = withGeom ? 'overview=simplified&geometries=geojson' : 'overview=false';
    const data = await fetchJson(`${CONFIG.apis.osrmRoute}/${pathStr}?${qs}`);
    const r = data.routes && data.routes[0];
    if (!r) throw new Error('No OSRM route');
    return {
      distanceMiles: r.distance / 1609.344,
      rawMinutes: r.duration / 60,
      coords: r.geometry && r.geometry.coordinates ? r.geometry.coordinates : null,
    };
  }

  async function fetchTomTomTraffic(apiKey, route, slots) {
    const key = (apiKey || '').trim();
    if (!key) return null;
    const wps = route.waypoints;
    const via = route.isSeaGeg && route.id === 'us2' ? [wps[0], wps[2], wps[wps.length - 1]]
      : route.isSeaGeg && route.id === 'i84' ? [wps[0], wps[3], wps[wps.length - 1]]
      : [wps[0], wps[wps.length - 1]];
    const locs = via.map((w) => `${w.lat},${w.lon}`).join(':');
    // TomTom free tier allows 5 QPS; cap to next 48h, sample every 3h (~13 calls), paced ~280ms apart
    const future = slots.filter((s) => s.hoursFromNow >= -0.75 && s.hoursFromNow <= 48);
    const sampled = future.filter((_, i) => i === 0 || i % 3 === 0 || i === future.length - 1);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const results = new Map();
    for (let i = 0; i < sampled.length; i++) {
      const slot = sampled[i];
      if (i > 0) await sleep(280);
      const departIso = slot.hoursFromNow <= 0.1
        ? 'now' : slot.departDate.toISOString().replace(/\.\d{3}Z$/, 'Z');
      const url = `${CONFIG.apis.tomtomRoute}/${locs}/json?key=${encodeURIComponent(key)}` +
        `&traffic=true&travelMode=car&routeType=fastest&computeTravelTimeFor=all&departAt=${encodeURIComponent(departIso)}`;
      let data = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          data = await fetchJson(url);
          break;
        } catch (err) {
          if (attempt === 0 && /HTTP 429/.test(err.message)) {
            await sleep(750);
            continue;
          }
          if (/HTTP 403/.test(err.message)) throw new Error('HTTP 403 (check Routing API / domain whitelist)');
          throw err;
        }
      }
      const sum = data && data.routes && data.routes[0] && data.routes[0].summary;
      if (!sum) continue;
      results.set(slot.hourKey, {
        travelMin: Math.round(sum.travelTimeInSeconds / 60),
        delayMin: Math.round((sum.trafficDelayInSeconds || 0) / 60),
        noTrafficMin: Math.round((sum.noTrafficTravelTimeInSeconds || sum.travelTimeInSeconds) / 60),
        distanceMiles: (sum.lengthInMeters || 0) / 1609.344,
        interpolated: false,
      });
    }
    if (!results.size) throw new Error('TomTom returned 0 routes');
    // Linearly interpolate intermediate unsampled hours
    const anchors = future.map((s, idx) => ({ idx, val: results.get(s.hourKey) })).filter((a) => a.val);
    for (let a = 0; a < anchors.length - 1; a++) {
      const left = anchors[a];
      const right = anchors[a + 1];
      const span = right.idx - left.idx;
      for (let j = 1; j < span; j++) {
        const t = j / span;
        results.set(future[left.idx + j].hourKey, {
          travelMin: Math.round(left.val.travelMin + (right.val.travelMin - left.val.travelMin) * t),
          delayMin: Math.round(left.val.delayMin + (right.val.delayMin - left.val.delayMin) * t),
          noTrafficMin: Math.round(left.val.noTrafficMin + (right.val.noTrafficMin - left.val.noTrafficMin) * t),
          distanceMiles: left.val.distanceMiles,
          interpolated: true,
        });
      }
    }
    return results;
  }

  async function fetchLiveExtras() {
    if (isNodeEnv()) {
      try {
        const fs = require('node:fs');
        const path = require('node:path');
        const p = path.join(__dirname, CONFIG.apis.liveExtras);
        return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
      } catch { return null; }
    }
    try {
      return await fetchJson(`${CONFIG.apis.liveExtras}?t=${Math.floor(Date.now() / 60000)}`, { timeoutMs: 4000 });
    } catch { return null; }
  }

  function readCache(key, ttlMs) {
    if (typeof localStorage === 'undefined') return null;
    try {
      const obj = JSON.parse(localStorage.getItem(key) || 'null');
      return obj && Date.now() - obj.ts <= ttlMs ? obj.value : null;
    } catch { return null; }
  }

  function writeCache(key, value) {
    if (typeof localStorage === 'undefined') return;
    try { localStorage.setItem(key, JSON.stringify({ ts: Date.now(), value })); } catch {}
  }

  // ---------------------------------------------------------------------------
  // Slot generation, scoring & reporting (pure, unit-tested)
  // ---------------------------------------------------------------------------

  function slotForHour(hour) {
    const h = Number(hour);
    if (h >= 4 && h <= 9) return 'am';
    if (h >= 10 && h <= 15) return 'mid';
    if (h >= 16 && h <= 21) return 'pm';
    return 'night';
  }

  function buildDepartureSlots(now, tz, numDays) {
    const targetTz = tz || CONFIG.timezone;
    const totalDays = clamp(Number(numDays) || 10, 1, 14);
    const p = getPtParts(now, targetTz);
    const slots = [];
    for (let di = 0; di < totalDays; di++) {
      const cal = di === 0 ? { year: p.year, month: p.month, day: p.day } : addCalendarDays(p.year, p.month, p.day, di);
      const wd = getPtParts(ptWallToDate(cal.year, cal.month, cal.day, 12, targetTz), targetTz).weekday;
      const key = di === 0 ? 'today' : di === 1 ? 'tomorrow' : `day${di + 1}`;
      const label = di === 0 ? 'Today' : di === 1 ? 'Tomorrow' : wd;
      const short = di === 0 ? 'Today' : di === 1 ? 'Tmrw' : wd;
      const shortDate = `${cal.month}/${cal.day}`;
      for (let h = 0; h < 24; h++) {
        const departDate = ptWallToDate(cal.year, cal.month, cal.day, h, targetTz);
        const dp = getPtParts(departDate, targetTz);
        slots.push({
          dayIndex: di, dayKey: key, dayLabel: label, dayShort: short, shortDate,
          dateKey: dp.dateKey, hourKey: dp.hourKey,
          hour: h, month: dp.month, weekday: dp.weekday, departDate,
          hoursFromNow: (departDate.getTime() - now.getTime()) / 3600000,
          isCurrentHour: di === 0 && h === p.hour,
          isPast: di === 0 && h < p.hour,
        });
      }
    }
    return slots;
  }

  function computeEnergy(distanceMiles, vehicle, effInput, unitRate, avgTempF) {
    const isEv = Boolean(vehicle && vehicle.isEv);
    const baseEff = Math.max(0.5, Number(effInput) || (vehicle && (vehicle.miPerKwh || vehicle.defaultMpg)) || (isEv ? 3.2 : 18));
    if (!isEv) {
      const cap = (vehicle && vehicle.tankGal) || 18;
      const units = distanceMiles / baseEff;
      const cost = units * unitRate;
      const reserve = cap - units;
      const stops = reserve >= 0 ? 0 : Math.ceil(units / (cap * 0.85)) - 1;
      return {
        isEv: false, baseEff, effectiveEff: baseEff, coldPenaltyPct: 0,
        effUnit: 'mpg', cap, capUnit: 'gal', units, cost, reserve, stops,
        chargeMin: 0, rangeMi: cap * baseEff, rateUnit: '$/gal',
      };
    }
    // Realistic cold-weather EV highway efficiency loss
    const coldPenaltyPct = avgTempF == null ? 0 : avgTempF <= 25 ? 20 : avgTempF <= 35 ? 14 : avgTempF <= 45 ? 7 : 0;
    const effectiveEff = Number((baseEff * (1 - coldPenaltyPct / 100)).toFixed(2));
    const cap = (vehicle && (vehicle.batteryKwh || vehicle.tankGal)) || 75;
    const units = distanceMiles / effectiveEff;
    // Assume leaving at ~90% SOC and arriving >=10% (80% usable first leg), DC fast legs ~65% (10%->75%)
    const firstLegKwh = cap * 0.8;
    const stops = units <= firstLegKwh ? 0 : Math.ceil((units - firstLegKwh) / (cap * 0.65));
    const chargeMin = stops * 25;
    const cost = units * unitRate;
    const reserve = firstLegKwh - units;
    const homeRate = (CONFIG.evRates && CONFIG.evRates.home) || 0.12;
    const fastRate = (CONFIG.evRates && CONFIG.evRates.fast) || 0.48;
    const homeKwh = Math.min(units, firstLegKwh);
    const fastKwh = Math.max(0, units - firstLegKwh);
    const realisticSplitCost = homeKwh * homeRate + fastKwh * fastRate;
    return {
      isEv: true, baseEff, effectiveEff, coldPenaltyPct,
      effUnit: 'mi/kWh', cap, capUnit: 'kWh', units, cost, reserve, stops,
      chargeMin, rangeMi: cap * effectiveEff, rateUnit: '$/kWh',
      homeKwh, fastKwh, realisticSplitCost,
    };
  }

  function modeledTraffic(slot, route) {
    const tm = CONFIG.trafficModel;
    const isCustomNoSea = route && route.isCustom && !route.touchesSeattle;
    if (isCustomNoSea) {
      const isWknd = slot.weekday === 'Sat' || slot.weekday === 'Sun';
      const min = isWknd ? 0 : Math.round(tm.weekday[slot.hour] * 0.25);
      return { minutes: min, label: min >= 8 ? 'moderate' : 'light' };
    }
    const isWb = Boolean(route && route.reversed);
    const isWinter = slot.month >= 11 || slot.month <= 3;

    if (isWb) {
      // Shift to approximate Seattle/pass approach time (~3.5h-4.5h after departing Spokane)
      const shiftH = route && route.baselineMinutes ? Math.max(0.5, route.baselineMinutes / 60 - 0.7) : 3.6;
      const appParts = slot.departDate
        ? getPtParts(addHours(slot.departDate, shiftH), CONFIG.timezone)
        : { hour: (slot.hour + Math.round(shiftH)) % 24, weekday: slot.weekday };
      const isWknd = appParts.weekday === 'Sat' || appParts.weekday === 'Sun';
      let min = isWknd ? tm.weekend[appParts.hour] : tm.weekdayWbApproach[appParts.hour];
      let label = 'light';
      if (isWknd && isWinter) {
        const ski = tm.weekendSkiWinterWb[appParts.hour];
        min += ski;
        if (ski >= 12) label = 'ski return';
      }
      if (label === 'light') {
        if (min >= 28) label = 'SEA AM arr';
        else if (min >= 16) label = 'SEA arr busy';
        else if (min >= 10) label = 'moderate';
      }
      return { minutes: min, label };
    }

    const isWknd = slot.weekday === 'Sat' || slot.weekday === 'Sun';
    const isFri = slot.weekday === 'Fri';
    let min = isWknd ? tm.weekend[slot.hour] : isFri ? tm.friday[slot.hour] : tm.weekday[slot.hour];
    let label = 'light';
    if (isWknd && isWinter) {
      const ski = tm.weekendSkiWinterEb[slot.hour];
      min += ski;
      if (ski >= 12) label = 'ski traffic';
    }
    if (label === 'light') {
      if (min >= 35) label = isFri ? 'Fri PM rush' : 'PM rush';
      else if (min >= 18) label = isFri ? 'Fri buildup' : 'rush';
      else if (min >= 10) label = slot.hour < 12 ? 'AM exit' : 'moderate';
    }
    return { minutes: min, label };
  }

  function summarizePassCell(wx) {
    if (!wx) return 'n/a';
    const t = wx.tempF == null ? '?' : `${Math.round(wx.tempF)}°`;
    if (wx.snowIn >= 0.01) return `${t} snow ${wx.snowIn.toFixed(2)}"/h`;
    if (FREEZING_CODES.has(wx.code)) return `${t} ${wmoLabel(wx.code)}`;
    if (wx.precipIn >= 0.02) return `${t} ${wmoLabel(wx.code)} ${wx.precipIn.toFixed(2)}"/h`;
    if (wx.visMi < 2) return `${t} fog ${wx.visMi.toFixed(1)}mi`;
    if (wx.gustMph >= 30) return `${t} ${wmoLabel(wx.code)} ${Math.round(wx.gustMph)}mph`;
    return `${t} ${wmoLabel(wx.code)}`;
  }

  function getActiveWsdotDelta(extras, route, now) {
    const tt = extras && extras.wsdotTravelTimes;
    if (!tt || !Array.isArray(tt.segments) || !tt.fetchedAt) return null;
    const ageMs = (now || new Date()).getTime() - Date.parse(tt.fetchedAt);
    if (ageMs > 3 * 3600000) return null;
    const segs = tt.segments.filter((s) =>
      s.isI90 && (s.direction === route.dirCode || s.direction === 'both') && s.deltaMin != null
    );
    if (!segs.length) return null;
    const maxDelta = Math.max(...segs.map((s) => s.deltaMin));
    return clamp(maxDelta, -10, 60);
  }

  function evaluateSlot(slot, bundle, opts) {
    const route = bundle.route || buildPresetRoute(CONFIG.defaultCorridorId, false);
    const vehicle = opts.vehicle;
    const mpg = Math.max(1, Number(opts.mpg) || vehicle.defaultMpg);
    const gasPrice = Math.max(0, Number(opts.gasPrice) || CONFIG.gasFallback.wa);
    const distanceMiles = bundle.distanceMiles || route.distanceMiles;
    const baseMin = route.baselineMinutes;
    const reasons = [];

    const tt = bundle.tomtom && bundle.tomtom.get(slot.hourKey);
    let trafficMin = 0;
    let trafficLabel = '';
    let effectiveBaseMin = baseMin;
    if (tt) {
      effectiveBaseMin = tt.noTrafficMin;
      trafficMin = tt.delayMin;
      trafficLabel = (tt.delayMin >= 15 ? `TT +${tt.delayMin}m` : tt.delayMin >= 5 ? 'TT mod' : 'TT clear') +
        (tt.interpolated ? '~' : '');
      if (tt.delayMin >= 10) reasons.push(`TomTom traffic +${tt.delayMin}m`);
    } else {
      const m = modeledTraffic(slot, route);
      trafficMin = m.minutes;
      trafficLabel = m.label;
      if (slot.hoursFromNow <= 2 && slot.hoursFromNow >= -1 && route.id === 'i90') {
        const wsDelta = getActiveWsdotDelta(bundle.extras, route, bundle.fetchedAt);
        if (wsDelta != null && wsDelta > trafficMin) {
          trafficMin = wsDelta;
          trafficLabel = `WSDOT +${wsDelta}m`;
          reasons.push(`WSDOT live I-90 delta +${wsDelta}m`);
        }
      }
      if (trafficMin >= 12 && !trafficLabel.startsWith('WSDOT')) {
        reasons.push(`${m.label} (+${trafficMin}m est)`);
      }
    }

    let risk = clamp(Math.round(trafficMin * 0.3), 0, 16);
    const wpRows = [];
    let weatherMin = 0;
    let passWx = null;
    const corridorNotes = [];

    for (let i = 0; i < route.waypoints.length; i++) {
      const wp = route.waypoints[i];
      const exactEta = addHours(slot.departDate, wp.offsetHours);
      const exactParts = getPtParts(exactEta, CONFIG.timezone);
      const wxParts = getPtParts(addMinutes(exactEta, 30), CONFIG.timezone);
      const wxSeries = bundle.weather && bundle.weather[i];
      const wx = (wxSeries && wxSeries.byHour[wxParts.hourKey]) || null;
      if (wp.isPass) passWx = wx;
      const elevFt = (wxSeries && wxSeries.elevFt != null) ? wxSeries.elevFt
        : wp.elevFt != null ? wp.elevFt
        : typeof wp.elevM === 'number' ? Math.round(wp.elevM * 3.28084) : null;
      wpRows.push({
        id: wp.id, name: wp.name, short: wp.short, isPass: Boolean(wp.isPass),
        miles: wp.miles, offsetHours: wp.offsetHours, elevFt,
        etaLabel: formatHourShort(exactParts.hour, exactParts.minute), wx,
      });
      if (!wx) continue;

      if (wp.isPass) {
        if (FREEZING_CODES.has(wx.code)) { weatherMin += 45; risk += 48; reasons.push(`pass ${wmoLabel(wx.code)}`); }
        else if (wx.snowIn >= 0.5) { weatherMin += 65; risk += 55; reasons.push(`heavy pass snow (${wx.snowIn.toFixed(2)}"/h)`); }
        else if (wx.snowIn >= 0.25) { weatherMin += 40; risk += 40; reasons.push(`mod/hvy pass snow (${wx.snowIn.toFixed(2)}"/h)`); }
        else if (wx.snowIn >= 0.1) { weatherMin += 22; risk += 28; reasons.push(`pass snow (${wx.snowIn.toFixed(2)}"/h)`); }
        else if (wx.snowIn >= 0.01 || SNOW_CODES.has(wx.code)) { weatherMin += 10; risk += 16; reasons.push('light pass snow'); }
        else if ((wx.precipIn >= 0.02 || RAIN_CODES.has(wx.code)) && wx.tempF != null && wx.tempF <= 33) {
          weatherMin += 25; risk += 32; reasons.push(`wet pass near freezing (${Math.round(wx.tempF)}°)`);
        } else if (wx.precipIn >= 0.15) { weatherMin += 8; risk += 10; reasons.push('heavy rain on pass'); }
        else if (wx.precipIn >= 0.02) { weatherMin += 3; risk += 4; }

        if (wx.visMi < 1) { weatherMin += 20; risk += 22; reasons.push(`low pass vis (${wx.visMi.toFixed(1)} mi)`); }
        else if (wx.visMi < 3) { weatherMin += 10; risk += 10; reasons.push(`reduced pass vis (${wx.visMi.toFixed(1)} mi)`); }

        if (wx.gustMph >= 45) { weatherMin += 15; risk += 18; reasons.push(`gusts ${Math.round(wx.gustMph)} mph`); }
        else if (wx.gustMph >= 30) { weatherMin += 6; risk += 7; reasons.push(`breezy ${Math.round(wx.gustMph)} mph`); }

        if (!wx.isDay) {
          const wintry = wx.snowIn >= 0.01 || wx.precipIn >= 0.02 || (wx.tempF != null && wx.tempF <= 33);
          if (wintry) { weatherMin += 5; risk += 12; reasons.push('dark + wintry pass'); }
          else risk += 4;
        }
      } else {
        if (FREEZING_CODES.has(wx.code)) { weatherMin += 15; risk += 18; corridorNotes.push(`frz rain ${wp.short}`); }
        else if (wx.snowIn >= 0.05) { weatherMin += 6; risk += 8; corridorNotes.push(`snow ${wp.short}`); }
        else if (wx.precipIn >= 0.1) { weatherMin += 3; risk += 4; corridorNotes.push(`rain ${wp.short}`); }
        if (wx.gustMph >= 45) { weatherMin += 8; risk += 10; corridorNotes.push(`wind ${Math.round(wx.gustMph)} ${wp.short}`); }
        else if (wx.gustMph >= 35) { weatherMin += 3; risk += 4; corridorNotes.push(`gusty ${wp.short}`); }
        if (wx.visMi < 1) { weatherMin += 8; risk += 10; corridorNotes.push(`fog ${wp.short}`); }
      }
    }

    const pass = bundle.pass;
    let passMin = 0;
    let isClosed = false;
    const nearWeight = slot.hoursFromNow <= 8 ? 1.0 : slot.hoursFromNow <= 16 ? 0.6 : 0.0;
    if (pass && nearWeight > 0) {
      const activeRest = route.reversed ? pass.wbRestriction : pass.ebRestriction;
      const activeClosed = route.reversed ? (pass.closedWb ?? pass.closed) : (pass.closedEb ?? pass.closed);
      const rLow = String(activeRest || '').toLowerCase();
      if (activeClosed) {
        if (slot.hoursFromNow <= 4) { isClosed = true; risk = 99; reasons.unshift(`${pass.name} CLOSED (WSDOT)`); }
        else { risk += 30; reasons.push('pass currently closed'); }
      } else if (rLow.includes('chains required on all') && !/except.*(all-wheel|awd|four-wheel|4wd)/i.test(rLow)) {
        passMin += Math.round(35 * nearWeight); risk += Math.round(40 * nearWeight); reasons.push('chains req all vehicles');
      } else if (rLow.includes('chains required')) {
        const awd = isAwdVehicle(vehicle);
        passMin += Math.round((awd ? 15 : 35) * nearWeight);
        risk += Math.round((awd ? 24 : 38) * nearWeight);
        reasons.push(awd ? 'chains req (AWD/4WD check)' : 'chains required');
      } else if (rLow.includes('traction tires required')) {
        passMin += Math.round(15 * nearWeight); risk += Math.round(18 * nearWeight); reasons.push('traction tires req');
      } else if (rLow.includes('traction tires advised')) {
        passMin += Math.round(5 * nearWeight); risk += Math.round(8 * nearWeight); reasons.push('traction tires advised');
      }
      const rcLow = String(pass.roadCondition || '').toLowerCase();
      if (!activeClosed && /\b(ice|icy|compact\s+snow|snow\s+and\s+ice|packed\s+snow)\b/.test(rcLow)) {
        passMin += Math.round(12 * nearWeight); risk += Math.round(16 * nearWeight); reasons.push('snow/ice on pass');
      } else if (!activeClosed && /\b(snow|slush)\b/.test(rcLow)) {
        passMin += Math.round(5 * nearWeight); risk += Math.round(10 * nearWeight); reasons.push('slush/snow patches');
      }
    }

    let incidentMin = 0;
    if (bundle.alerts && slot.hoursFromNow >= -1) {
      const dirAlerts = bundle.alerts.filter((a) => !a.oppositeOnly);
      const active = dirAlerts.filter((a) => /\b24\/7\b|through\s+[a-z]+\s+20\d\d/i.test(a.headline) || slot.hoursFromNow <= 10);
      const passKey = route.wsdotPassMatch ? route.wsdotPassMatch.split(/\s+/)[0] : null;
      const blockingClosed = dirAlerts.some((a) =>
        a.closed && (!route.isCustom || (passKey && a.headline.toLowerCase().includes(passKey)))
      );
      if (blockingClosed && slot.hoursFromNow <= 4) {
        isClosed = true; risk = 99; reasons.unshift(`active ${route.shortLabel} closure`);
      }
      if (active.some((a) => a.isBlasting)) { incidentMin += 20; risk += 25; reasons.push('avalanche control alert'); }
      const maj = active.filter((a) => a.isMajor && !a.closed).length;
      if (maj > 0) {
        incidentMin += Math.min(25, maj * 10);
        risk += Math.min(20, maj * 8);
        reasons.push(`${maj} major alert${maj > 1 ? 's' : ''}`);
      }
    }

    if (bundle.nwsAlerts) {
      const tripEnd = addHours(slot.departDate, baseMin / 60 + 0.5);
      let nwsPts = 0; let nwsLabel = '';
      for (const na of bundle.nwsAlerts) {
        if (na.onset && na.onset > tripEnd) continue;
        if (na.ends && na.ends < slot.departDate) continue;
        const ev = na.event.toLowerCase();
        const pts = /blizzard|ice storm|avalanche warning/.test(ev) ? 30
          : /winter storm warning|high wind warning/.test(ev) ? 22
          : /winter storm watch|winter weather advisory|high wind watch/.test(ev) ? 12
          : /wind advisory|dense fog/.test(ev) ? 8 : 4;
        if (pts > nwsPts) { nwsPts = pts; nwsLabel = na.event; }
      }
      if (nwsPts > 0) { risk += nwsPts; reasons.push(`NWS: ${nwsLabel}`); }
    }

    if (bundle.nwac && slot.hoursFromNow <= 30) {
      const d = bundle.nwac.danger;
      if (d === 'extreme') { risk += 18; reasons.push('NWAC: extreme (backcountry)'); }
      else if (d === 'high') { risk += 10; reasons.push('NWAC: high (backcountry)'); }
      else if (d === 'considerable') risk += 4;
    }

    // Wildfire smoke / AQI (only affects risk when unhealthy >= 150)
    let maxAqi = null; let maxPm25 = null; let aqiWhere = '';
    if (Array.isArray(bundle.airQuality)) {
      for (const aq of bundle.airQuality) {
        const ep = getPtParts(addMinutes(addHours(slot.departDate, aq.offsetHours), 30), CONFIG.timezone);
        const rec = aq.byHour[ep.hourKey];
        if (rec && typeof rec.aqi === 'number' && (maxAqi == null || rec.aqi > maxAqi)) {
          maxAqi = Math.round(rec.aqi);
          maxPm25 = rec.pm25 != null ? Number(rec.pm25.toFixed(1)) : null;
          aqiWhere = aq.short;
        }
      }
      if (maxAqi >= 200) { risk += 18; reasons.push(`very unhealthy smoke (AQI ${maxAqi})`); }
      else if (maxAqi >= 150) { risk += 10; reasons.push(`unhealthy smoke (AQI ${maxAqi})`); }
      else if (maxAqi >= 100) { risk += 4; reasons.push(`smoky ${aqiWhere} (AQI ${maxAqi})`); }
    }

    risk = isClosed ? 99 : clamp(Math.round(risk), 2, 95);
    const delayMin = trafficMin + weatherMin + passMin + incidentMin;
    const totalMin = effectiveBaseMin + delayMin;
    const arriveDate = addMinutes(slot.departDate, totalMin);
    const arriveParts = getPtParts(arriveDate, CONFIG.timezone);
    const status = isClosed ? 'CLOSED' : risk >= 70 ? 'AVOID' : risk >= 45 ? 'BAD' : risk >= 23 ? 'FAIR' : 'GOOD';
    // Daylight / dark split & sun-glare hint
    const midWxSeries = bundle.weather && bundle.weather[Math.floor(route.waypoints.length / 2)];
    const sunInfo = midWxSeries && midWxSeries.sunByDate && midWxSeries.sunByDate[slot.dateKey];
    let dayMin = 0; let darkMin = 0; let sunriseStr = null; let sunsetStr = null; let sunriseMs = null; let sunsetMs = null; let glareNote = null;
    if (sunInfo && sunInfo.sunrise && sunInfo.sunset) {
      const parseLocal = (s) => {
        const [dPart, tPart] = s.split('T');
        const [yy, mm, dd] = dPart.split('-').map(Number);
        const [hh, mi] = tPart.split(':').map(Number);
        return addMinutes(ptWallToDate(yy, mm, dd, hh, CONFIG.timezone), mi);
      };
      const sr = parseLocal(sunInfo.sunrise);
      const ss = parseLocal(sunInfo.sunset);
      sunriseMs = sr.getTime();
      sunsetMs = ss.getTime();
      sunriseStr = formatHourShort(getPtParts(sr).hour, getPtParts(sr).minute);
      sunsetStr = formatHourShort(getPtParts(ss).hour, getPtParts(ss).minute);
      const t0 = slot.departDate.getTime();
      const t1 = arriveDate.getTime();
      const overlap = Math.max(0, Math.min(t1, ss.getTime()) - Math.max(t0, sr.getTime()));
      dayMin = Math.round(overlap / 60000);
      darkMin = Math.max(0, totalMin - dayMin);
      const mostlyClear = wpRows.some((w) => w.wx && w.wx.code <= 2);
      if (mostlyClear && route.dirCode === 'EB' && t0 <= sr.getTime() + 45 * 60000 && t1 >= sr.getTime() - 15 * 60000) {
        glareNote = `Eastbound sun glare near sunrise (~${sunriseStr})`;
      } else if (mostlyClear && route.dirCode === 'WB' && t0 <= ss.getTime() + 15 * 60000 && t1 >= ss.getTime() - 45 * 60000) {
        glareNote = `Westbound sun glare near sunset (~${sunsetStr})`;
      }
    }

    const temps = wpRows.map((w) => w.wx && w.wx.tempF).filter((t) => typeof t === 'number');
    const avgTempF = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null;
    const energy = computeEnergy(distanceMiles, vehicle, opts.mpg, gasPrice, avgTempF);
    const gallonsOneWay = energy.units;

    return {
      ...slot, baseMin: effectiveBaseMin, trafficMin, weatherMin, passMin, incidentMin,
      delayMin, totalMin, arriveDate,
      departLabel: formatHourShort(slot.hour),
      arriveLabel: formatHourShort(arriveParts.hour, arriveParts.minute),
      arriveNextDay: arriveParts.dateKey !== slot.dateKey,
      passDark: passWx ? !passWx.isDay : false,
      passTempF: passWx ? passWx.tempF : null,
      passSnowIn: passWx ? passWx.snowIn : 0,
      passFreezingLevelFt: passWx ? passWx.freezingLevelFt : null,
      maxAqi, maxPm25, aqiWhere,
      daylight: { dayMin, darkMin, sunriseStr, sunsetStr, sunriseMs: sunInfo && sunInfo.sunrise ? sunriseMs : null, sunsetMs: sunInfo && sunInfo.sunset ? sunsetMs : null, glareNote },
      avgTempF,
      status, risk, trafficLabel,
      passSummary: summarizePassCell(passWx),
      corridorSummary: corridorNotes.length ? corridorNotes.slice(0, 3).join(', ') : 'clear/dry',
      energy, gallonsOneWay, gasCostOneWay: energy.cost,
      waypoints: wpRows, reasons,
    };
  }

  function pickBestRow(rows, dayKey) {
    const cands = rows.filter((r) => r.dayKey === dayKey && !r.isPast);
    if (!cands.length) return null;
    const score = (r) => {
      const passWp = r.waypoints.find((w) => w.isPass);
      const freezing = passWp && passWp.wx && passWp.wx.tempF != null && passWp.wx.tempF <= 33;
      return (r.status === 'CLOSED' ? 1000 : 0) + r.risk * 2 + r.delayMin * 0.5 +
        (r.hour < 5 || r.hour >= 21 ? 18 : 0) + (r.arriveNextDay ? 12 : 0) +
        (r.passDark ? (freezing ? 16 : 6) : 0);
    };
    return cands.reduce((best, cur) => (score(cur) < score(best) ? cur : best));
  }

  function buildReport(bundle, opts, now) {
    const refNow = now || new Date();
    const rows = buildDepartureSlots(refNow, CONFIG.timezone, 10).map((s) => evaluateSlot(s, bundle, opts));
    const dayMeta = [];
    const seenDays = new Set();
    for (const r of rows) {
      if (seenDays.has(r.dayKey)) continue;
      seenDays.add(r.dayKey);
      const best = pickBestRow(rows, r.dayKey);
      if (best) best.isBest = true;
      dayMeta.push({ dayIndex: r.dayIndex, dayKey: r.dayKey, dayLabel: r.dayLabel, dayShort: r.dayShort, shortDate: r.shortDate, best });
    }
    const bestToday = dayMeta[0] ? dayMeta[0].best : null;
    const bestTomorrow = dayMeta[1] ? dayMeta[1].best : null;
    const bestDay3 = dayMeta[2] ? dayMeta[2].best : null;
    const nowRow = rows.find((r) => r.isCurrentHour) || rows.find((r) => !r.isPast) || rows[0];
    // Keep "best overall" within the high-confidence 3-day horizon
    const bestPool = [bestToday, bestTomorrow, bestDay3].filter(Boolean);
    const bestOverall = bestPool.length
      ? bestPool.reduce((b, c) => (c.risk * 2 + c.delayMin * 0.5 < b.risk * 2 + b.delayMin * 0.5 ? c : b))
      : nowRow;
    return { now: refNow, rows, dayMeta, bestToday, bestTomorrow, bestDay3, bestOverall, nowRow };
  }

  function buildDetourSummaries(bundle, opts) {
    const route = bundle.route;
    if (!route || !route.isSeaGeg) return [];
    const primary = CONFIG.corridors.i90;
    return Object.keys(CONFIG.corridors).map((cid) => {
      const c = buildPresetRoute(cid, route.reversed);
      const pass = c.wsdotPassMatch
        ? (bundle.allPasses || []).find((p) => p.name.toLowerCase().includes(c.wsdotPassMatch)) || null
        : null;
      const alerts = filterAlertsForRoute(bundle.allAlerts || [], c);
      const activeRest = pass ? (route.reversed ? pass.wbRestriction : pass.ebRestriction) : 'no WSDOT pass (check ODOT)';
      const closed = Boolean((pass && (route.reversed ? pass.closedWb : pass.closedEb)) ||
        alerts.some((a) => !a.oppositeOnly && a.closed));
      const gas = computeEnergy(c.distanceMiles, opts.vehicle, opts.mpg, opts.gasPrice, opts.avgTempF).cost;
      const primGas = computeEnergy(primary.distanceMiles, opts.vehicle, opts.mpg, opts.gasPrice, opts.avgTempF).cost;
      const stateTag = closed ? 'CLOSED'
        : /chains/i.test(activeRest) ? 'AVOID'
        : /required/i.test(activeRest) ? 'BAD'
        : /advised/i.test(activeRest) ? 'FAIR' : 'GOOD';
      return {
        id: cid,
        label: c.label,
        shortLabel: c.shortLabel,
        isActive: cid === route.id,
        distanceMiles: c.distanceMiles,
        baselineMinutes: c.baselineMinutes,
        deltaMin: c.baselineMinutes - primary.baselineMinutes,
        gasOneWay: gas,
        deltaGas: gas - primGas,
        passCondition: pass ? pass.roadCondition : 'Low-elevation Gorge bypass',
        restriction: activeRest,
        stateTag,
        majorAlerts: alerts.filter((a) => a.isMajor).length,
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Exports & daily summary
  // ---------------------------------------------------------------------------

  function serializeDelimited(headers, records, delimiter) {
    const isTsv = delimiter === '\t';
    const clean = (v) => {
      const s = String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' ').trim();
      return isTsv ? s : (/[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    };
    return [headers.map(clean).join(delimiter),
      ...records.map((rec) => headers.map((h) => clean(rec[h])).join(delimiter))].join('\n') + '\n';
  }

  function buildHourlyExportRecords(report, state, bundle) {
    const mult = state.tripMult || 1;
    const dist = (bundle.distanceMiles || bundle.route.distanceMiles).toFixed(1);
    return report.rows.map((r) => ({
      run_at_pt: formatPtIso(report.now),
      route: bundle.route.pairLabel,
      corridor: bundle.route.id,
      day: r.dayKey, date: r.dateKey, depart_pt: r.departLabel, arrive_pt: r.arriveLabel,
      duration_min: r.totalMin, delay_min: r.delayMin, traffic_min: r.trafficMin,
      weather_min: r.weatherMin, pass_min: r.passMin, incident_min: r.incidentMin,
      status: r.status, risk_pct: r.risk, pass_dark: r.passDark ? 'yes' : 'no',
      pass_at_eta: r.passSummary, corridor_wx: r.corridorSummary, traffic: r.trafficLabel,
      distance_mi: dist, vehicle: state.vehicle.shortLabel, mpg: state.mpg,
      gas_usd_gal: state.gasPrice.toFixed(3),
      gallons: (r.gallonsOneWay * mult).toFixed(2),
      est_gas_usd: (r.gasCostOneWay * mult).toFixed(2),
      is_best: r.isBest ? 'yes' : 'no',
      reasons: r.reasons.join('; '),
    }));
  }

  const SUMMARY_HEADERS = [
    // Calendar & run metadata
    'date_pt', 'slot', 'weekday', 'month', 'is_weekend', 'run_at_pt', 'run_at_utc',
    // Route & vehicle
    'route', 'corridor', 'direction', 'vehicle', 'mpg', 'distance_mi',
    // Fuel & EV benchmark
    'gas_wa_usd', 'gas_wa_prev_usd', 'gas_sea_usd', 'gas_sea_prev_usd', 'gas_eia_period',
    'gas_used_usd', 'est_gas_oneway_usd',
    'est_gas_cle_elum_usd', 'est_gas_moses_lake_usd', 'est_gas_spokane_usd',
    'gas_live_station_count', 'ev_home_oneway_usd',
    // Active pass conditions
    'pass_name', 'pass_elev_ft', 'pass_temp_f', 'pass_wind_mph', 'pass_wind_dir', 'pass_vis_mi',
    'pass_weather', 'pass_road', 'pass_restriction', 'pass_restriction_eb', 'pass_restriction_wb',
    'pass_closed', 'pass_closed_eb', 'pass_closed_wb',
    'pass_chains_required', 'pass_traction_required', 'pass_updated_pt',
    'pass_freezing_level_ft', 'pass_snow_line_ft', 'avalanche_danger',
    // Alternate pass & statewide closures
    'stevens_temp_f', 'stevens_road', 'stevens_closed', 'stevens_restriction', 'wa_passes_closed_count',
    // Corridor weather, precip & daylight
    'sea_temp_f', 'eln_temp_f', 'mwh_temp_f', 'geg_temp_f',
    'corridor_min_temp_f', 'corridor_max_temp_f', 'corridor_max_gust_mph', 'corridor_min_vis_mi',
    'pass_snow_24h_in', 'pass_precip_24h_in', 'pass_snow_72h_in',
    'daylight_min', 'sunrise_pt', 'sunset_pt',
    // Smoke / air quality
    'max_aqi', 'max_pm25', 'aqi_where',
    // Alerts & NWS
    'wsdot_alerts', 'wsdot_major', 'wsdot_blasting', 'wsdot_crashes', 'nws_alerts', 'nws_top_event',
    // Metro WSDOT travel times (from live.json when present)
    'metro_i90_eb_min', 'metro_i90_eb_delta', 'metro_i90_wb_min', 'metro_i90_wb_delta',
    // Amtrak live
    'amtrak_train_id', 'amtrak_delay_min', 'amtrak_last_station',
    // Now drive-time & risk decomposition
    'now_depart_pt', 'now_dur_min', 'now_base_min', 'now_delay_min',
    'now_traffic_min', 'now_weather_min', 'now_pass_min', 'now_incident_min',
    'now_status', 'now_risk_pct', 'now_reasons',
    // Best / worst windows
    'best_today_pt', 'best_today_min', 'best_today_status', 'best_today_risk_pct',
    'best_tomorrow_pt', 'best_tomorrow_min', 'best_tomorrow_status', 'best_tomorrow_risk_pct',
    'worst_today_status', 'worst_today_risk_pct', 'worst_today_dur_min',
    'good_hours_today', 'bad_plus_hours_today',
    // Meta
    'traffic_source', 'top_alert',
  ];

  function buildSummaryRecord(report, state, bundle) {
    const rank = { GOOD: 0, FAIR: 1, BAD: 2, AVOID: 3, CLOSED: 4 };
    const pt = getPtParts(report.now, CONFIG.timezone);
    const today = report.rows.filter((r) => r.dayKey === 'today' && !r.isPast);
    const worst = today.reduce((w, r) => ((rank[r.status] ?? 0) > (rank[w] ?? 0) ? r.status : w),
      report.nowRow ? report.nowRow.status : 'GOOD');
    const worstRisk = today.length ? Math.max(...today.map((r) => r.risk)) : (report.nowRow ? report.nowRow.risk : '');
    const worstDur = today.length ? Math.max(...today.map((r) => r.totalMin)) : (report.nowRow ? report.nowRow.totalMin : '');
    const alerts = bundle.alerts || [];
    const major = alerts.filter((a) => a.isMajor);
    const nws = bundle.nwsAlerts || [];
    const gas = isValidGasObj(bundle.gas) ? bundle.gas : CONFIG.gasFallback;
    const dist = bundle.distanceMiles || bundle.route.distanceMiles;
    const n = report.nowRow; const bt = report.bestToday; const bm = report.bestTomorrow;
    const p = bundle.pass; const s = bundle.summit;
    const activeRest = p ? (bundle.route.reversed ? p.wbRestriction : p.ebRestriction) : '';
    const activeClosed = p ? (bundle.route.reversed ? p.closedWb : p.closedEb) : false;
    const stopPrice = (cityName) => {
      const st = (CONFIG.corridors.i90.fuelStops || []).find((x) => x.city.toLowerCase() === cityName);
      if (!st) return '';
      const live = findLiveStationGas(bundle.extras, st);
      if (live && live.cheapest) return live.cheapest.price.toFixed(2);
      return (Number(gas.wa) + st.spreadVsWa).toFixed(2);
    };
    const liveStations = bundle.extras && bundle.extras.stationGas && bundle.extras.stationGas.cities
      ? Object.keys(bundle.extras.stationGas.cities).length : 0;
    const refEv = CONFIG.vehicles.find((v) => v.isEv);
    const evHomeCost = refEv ? computeEnergy(dist, refEv, refEv.defaultMpg, CONFIG.evRates.home, n ? n.avgTempF : 45).cost.toFixed(2) : '';

    // Alternate Stevens Pass & statewide closed count
    const restMap = (bundle.extras && bundle.extras.wsdotPasses && bundle.extras.wsdotPasses.passes) || {};
    const stevens = (bundle.allPasses || []).find((x) => /stevens/i.test(x.name)) || null;
    const stevRest = stevens ? restMap[stevens.name.toLowerCase()] : null;
    const stevTemp = stevRest && stevRest.tempF != null ? stevRest.tempF : '';
    const waClosedCount = (bundle.allPasses || []).filter((x) => x.closedEb || x.closedWb).length;

    // Corridor waypoint temps, wind, vis, and 24h/72h pass snow totals
    const wpTemp = (code) => {
      if (!n || !n.waypoints) return '';
      const w = n.waypoints.find((x) => x.short === code);
      return w && w.wx && typeof w.wx.tempF === 'number' ? Math.round(w.wx.tempF) : '';
    };
    const wpTemps = n ? n.waypoints.map((w) => w.wx && w.wx.tempF).filter((t) => typeof t === 'number') : [];
    const wpGusts = n ? n.waypoints.map((w) => w.wx && w.wx.gustMph).filter((g) => typeof g === 'number') : [];
    const wpVis = n ? n.waypoints.map((w) => w.wx && w.wx.visMi).filter((v) => typeof v === 'number') : [];
    const futureRows = report.rows.filter((r) => !r.isPast);
    const sumSnow = (hrs) => futureRows.slice(0, hrs).reduce((a, r) => a + (r.passSnowIn || 0), 0).toFixed(2);
    const sumPrecip24 = futureRows.slice(0, 24).reduce((a, r) => {
      const pw = r.waypoints.find((w) => w.isPass);
      return a + ((pw && pw.wx && pw.wx.precipIn) || 0);
    }, 0).toFixed(2);

    // Metro WSDOT I-90 segments from live.json (non-HOV Seattle-Bellevue/Issaquah)
    const segs = (bundle.extras && bundle.extras.wsdotTravelTimes && bundle.extras.wsdotTravelTimes.segments) || [];
    const ebSeg = segs.find((x) => x.isI90 && !x.isHov && x.direction === 'EB');
    const wbSeg = segs.find((x) => x.isI90 && !x.isHov && x.direction === 'WB');

    const fl = n && n.passFreezingLevelFt != null ? Math.round(n.passFreezingLevelFt) : '';
    const dl = n && n.daylight;
    const dayLenMin = dl && dl.sunriseMs != null && dl.sunsetMs != null ? Math.round((dl.sunsetMs - dl.sunriseMs) / 60000) : '';
    const trafficSrc = (bundle.status && bundle.status.traffic) || (bundle.tomtom ? 'tomtom' : 'modeled');

    return {
      date_pt: pt.dateKey, slot: slotForHour(pt.hour), weekday: pt.weekday,
      month: pt.month, is_weekend: (pt.weekday === 'Sat' || pt.weekday === 'Sun') ? 'yes' : 'no',
      run_at_pt: formatPtIso(report.now), run_at_utc: report.now.toISOString(),
      route: bundle.route.pairLabel, corridor: bundle.route.id, direction: bundle.route.dirCode,
      vehicle: state.vehicle.shortLabel, mpg: state.mpg, distance_mi: dist.toFixed(1),
      gas_wa_usd: Number(gas.wa).toFixed(3),
      gas_wa_prev_usd: gas.waPrev != null ? Number(gas.waPrev).toFixed(3) : '',
      gas_sea_usd: Number(gas.seattle).toFixed(3),
      gas_sea_prev_usd: gas.seattlePrev != null ? Number(gas.seattlePrev).toFixed(3) : '',
      gas_eia_period: gas.period || '',
      gas_used_usd: Number(state.gasPrice).toFixed(3),
      est_gas_oneway_usd: ((dist / state.mpg) * state.gasPrice).toFixed(2),
      est_gas_cle_elum_usd: stopPrice('cle elum'),
      est_gas_moses_lake_usd: stopPrice('moses lake'),
      est_gas_spokane_usd: stopPrice('spokane'),
      gas_live_station_count: liveStations,
      ev_home_oneway_usd: evHomeCost,
      pass_name: p ? p.name : bundle.route.passName,
      pass_elev_ft: bundle.route.passElevationFt || (p && p.elevationFt) || '',
      pass_temp_f: s && s.tempF != null ? s.tempF : '',
      pass_wind_mph: s && s.windMph != null ? s.windMph : '',
      pass_wind_dir: s && s.windDir ? s.windDir : '',
      pass_vis_mi: s && s.visibilityMi != null ? s.visibilityMi.toFixed(1) : '',
      pass_weather: p ? p.weather : '',
      pass_road: p ? p.roadCondition : '',
      pass_restriction: activeRest,
      pass_restriction_eb: p ? p.ebRestriction : '',
      pass_restriction_wb: p ? p.wbRestriction : '',
      pass_closed: activeClosed ? 'yes' : 'no',
      pass_closed_eb: p && p.closedEb ? 'yes' : 'no',
      pass_closed_wb: p && p.closedWb ? 'yes' : 'no',
      pass_chains_required: /chains required/i.test(activeRest) ? 'yes' : 'no',
      pass_traction_required: /traction tires required/i.test(activeRest) ? 'yes' : 'no',
      pass_updated_pt: p && p.updatedAt ? formatPtIso(new Date(p.updatedAt)) : '',
      pass_freezing_level_ft: fl,
      pass_snow_line_ft: fl !== '' ? Math.max(0, fl - 600) : '',
      avalanche_danger: bundle.nwac ? bundle.nwac.danger : '',
      stevens_temp_f: stevTemp,
      stevens_road: stevens ? stevens.roadCondition : '',
      stevens_closed: stevens && (stevens.closedEb || stevens.closedWb) ? 'yes' : 'no',
      stevens_restriction: stevens ? (bundle.route.reversed ? stevens.wbRestriction : stevens.ebRestriction) : '',
      wa_passes_closed_count: waClosedCount,
      sea_temp_f: wpTemp('SEA'), eln_temp_f: wpTemp('ELN'), mwh_temp_f: wpTemp('MWH'), geg_temp_f: wpTemp('GEG'),
      corridor_min_temp_f: wpTemps.length ? Math.round(Math.min(...wpTemps)) : '',
      corridor_max_temp_f: wpTemps.length ? Math.round(Math.max(...wpTemps)) : '',
      corridor_max_gust_mph: wpGusts.length ? Math.round(Math.max(...wpGusts)) : '',
      corridor_min_vis_mi: wpVis.length ? Math.min(...wpVis).toFixed(1) : '',
      pass_snow_24h_in: sumSnow(24),
      pass_precip_24h_in: sumPrecip24,
      pass_snow_72h_in: sumSnow(72),
      daylight_min: dayLenMin,
      sunrise_pt: dl && dl.sunriseStr ? dl.sunriseStr : '',
      sunset_pt: dl && dl.sunsetStr ? dl.sunsetStr : '',
      max_aqi: n && n.maxAqi != null ? n.maxAqi : '',
      max_pm25: n && n.maxPm25 != null ? n.maxPm25 : '',
      aqi_where: n && n.aqiWhere ? n.aqiWhere : '',
      wsdot_alerts: alerts.length, wsdot_major: major.length,
      wsdot_blasting: alerts.filter((a) => a.isBlasting).length,
      wsdot_crashes: alerts.filter((a) => a.isCrash).length,
      nws_alerts: nws.length,
      nws_top_event: nws[0] ? nws[0].event : '',
      metro_i90_eb_min: ebSeg ? ebSeg.currentMin : '',
      metro_i90_eb_delta: ebSeg && ebSeg.deltaMin != null ? ebSeg.deltaMin : '',
      metro_i90_wb_min: wbSeg ? wbSeg.currentMin : '',
      metro_i90_wb_delta: wbSeg && wbSeg.deltaMin != null ? wbSeg.deltaMin : '',
      amtrak_train_id: bundle.amtrak ? bundle.amtrak.trainId : '',
      amtrak_delay_min: bundle.amtrak && bundle.amtrak.delayMin != null ? bundle.amtrak.delayMin : '',
      amtrak_last_station: bundle.amtrak ? bundle.amtrak.lastStation : '',
      now_depart_pt: n ? n.departLabel : '',
      now_dur_min: n ? n.totalMin : '',
      now_base_min: n ? n.baseMin : '',
      now_delay_min: n ? n.delayMin : '',
      now_traffic_min: n ? n.trafficMin : '',
      now_weather_min: n ? n.weatherMin : '',
      now_pass_min: n ? n.passMin : '',
      now_incident_min: n ? n.incidentMin : '',
      now_status: n ? n.status : '',
      now_risk_pct: n ? n.risk : '',
      now_reasons: n ? n.reasons.join('; ') : '',
      best_today_pt: bt ? bt.departLabel : '', best_today_min: bt ? bt.totalMin : '',
      best_today_status: bt ? bt.status : '', best_today_risk_pct: bt ? bt.risk : '',
      best_tomorrow_pt: bm ? bm.departLabel : '', best_tomorrow_min: bm ? bm.totalMin : '',
      best_tomorrow_status: bm ? bm.status : '', best_tomorrow_risk_pct: bm ? bm.risk : '',
      worst_today_status: worst, worst_today_risk_pct: worstRisk, worst_today_dur_min: worstDur,
      good_hours_today: today.filter((r) => r.status === 'GOOD').length,
      bad_plus_hours_today: today.filter((r) => ['BAD', 'AVOID', 'CLOSED'].includes(r.status)).length,
      traffic_source: trafficSrc,
      top_alert: major[0] ? `${major[0].category}: ${major[0].headline.slice(0, 140)}` : '',
    };
  }

  // ---------------------------------------------------------------------------
  // Combined live fetch
  // ---------------------------------------------------------------------------

  async function fetchAllData(opts) {
    const options = opts || {};
    const now = options.now || new Date();
    const keys = options.keys || {};
    const status = {};

    const originText = options.origin || CONFIG.defaultOrigin;
    const destText = options.dest || CONFIG.defaultDestination;
    const corridorId = options.corridorId || CONFIG.defaultCorridorId;
    const pair = isSeattleSpokanePair(originText, destText);

    // Fetch passes & optional live.json first when custom (needed for spatial pass match)
    const [passesRes, alertsRes, extrasRes] = await Promise.allSettled([
      fetchWsdotAllPasses(),
      fetchWsdotAllAlerts(),
      fetchLiveExtras(),
    ]);
    const allPasses = passesRes.status === 'fulfilled' ? passesRes.value : [];
    const allAlerts = alertsRes.status === 'fulfilled' ? alertsRes.value : [];
    const extras = extrasRes.status === 'fulfilled' ? extrasRes.value : null;
    status['wsdot-pass'] = passesRes.status === 'fulfilled' ? 'ok' : `err (${passesRes.reason.message})`;
    status['wsdot-alerts'] = alertsRes.status === 'fulfilled' ? 'ok' : `err (${alertsRes.reason.message})`;

    let route;
    let osrm = null;
    if (pair) {
      route = buildPresetRoute(corridorId, pair.reversed);
    } else {
      const [oCity, dCity] = await Promise.all([geocodeCity(originText), geocodeCity(destText)]);
      osrm = await fetchOsrm([[oCity.lon, oCity.lat], [dCity.lon, dCity.lat]], true);
      status.osrm = 'ok';
      route = buildCustomRoute(oCity, dCity, osrm, allPasses);
    }

    const pass = route.wsdotPassMatch
      ? allPasses.find((p) => p.name.toLowerCase().includes(route.wsdotPassMatch)) || null
      : null;
    const alerts = filterAlertsForRoute(allAlerts, route);

    const eiaCacheKey = 'go_spokane_eia_v2';
    const extrasEia = extras && isValidGasObj(extras.eia) && extras.eia.live ? extras.eia : null;
    const localEia = options.useCache ? readCache(eiaCacheKey, CONFIG.cacheTtlMs.eia) : null;
    const cachedEia = extrasEia || (isValidGasObj(localEia) ? localEia : null);

    const osrmCoords = route.isSeaGeg && route.id === 'us2'
      ? [route.waypoints[0], route.waypoints[2], route.waypoints[3], route.waypoints[5]].map((w) => [w.lon, w.lat])
      : route.isSeaGeg && route.id === 'i84'
        ? [route.waypoints[0], route.waypoints[2], route.waypoints[3], route.waypoints[4], route.waypoints[5]].map((w) => [w.lon, w.lat])
        : [[route.waypoints[0].lon, route.waypoints[0].lat], [route.waypoints[route.waypoints.length - 1].lon, route.waypoints[route.waypoints.length - 1].lat]];

    const [summitRes, nwsRes, meteoRes, aqRes, nwacRes, eiaRes, osrmRes, amtRes] = await Promise.allSettled([
      fetchWsdotSummitWeather(route.wsdotSummitMatch),
      fetchNwsAlerts(route),
      fetchOpenMeteo(route),
      fetchAirQuality(route),
      fetchNwacAll(),
      cachedEia && !keys.eia ? Promise.resolve(cachedEia) : fetchEiaGas(keys.eia),
      osrm ? Promise.resolve(osrm) : fetchOsrm(osrmCoords, false),
      route.isSeaGeg ? fetchAmtrakStatus(route.reversed, now) : Promise.resolve(null),
    ]);

    const unwrap = (res, name, fb) => {
      if (res.status === 'fulfilled') { status[name] = 'ok'; return res.value; }
      status[name] = `err (${res.reason && res.reason.message ? res.reason.message : 'failed'})`;
      return fb;
    };

    let summit = unwrap(summitRes, 'wsdot-wx', null);
    const nwsAlerts = unwrap(nwsRes, 'nws', []);
    const weather = unwrap(meteoRes, 'meteo', null);
    const airQuality = unwrap(aqRes, 'aqi', null);
    const nwacAll = unwrap(nwacRes, 'nwac', []);
    // Enrich pass timestamp & missing summit temp from WSDOT REST cache in live.json
    if (pass && extras && extras.wsdotPasses && extras.wsdotPasses.passes) {
      const rp = extras.wsdotPasses.passes[pass.name.toLowerCase()];
      if (rp) {
        pass.updatedAt = rp.updatedAt || null;
        if ((!summit || summit.tempF == null) && rp.tempF != null) {
          summit = { ...(summit || {}), tempF: rp.tempF, station: `${pass.name} (WSDOT)` };
        }
      }
    }
    const nwac = matchNwacZone(nwacAll, route.nwacZoneMatch);
    const rawGas = unwrap(eiaRes, 'eia', { ...CONFIG.gasFallback, live: false });
    const gas = isValidGasObj(rawGas) ? rawGas : { ...CONFIG.gasFallback, live: false };
    if (eiaRes.status === 'fulfilled' && isValidGasObj(rawGas) && !cachedEia && options.useCache) {
      writeCache(eiaCacheKey, gas);
    }
    if (!osrm) osrm = unwrap(osrmRes, 'osrm', null);
    const amtrak = route.isSeaGeg ? unwrap(amtRes, 'amtrak', null) : null;

    let tomtom = null;
    if (keys.tomtom && keys.tomtom.trim()) {
      try {
        tomtom = await fetchTomTomTraffic(keys.tomtom, route, buildDepartureSlots(now, CONFIG.timezone, 3));
        status.traffic = 'tomtom';
      } catch (err) {
        status.traffic = `err (${err.message || 'failed'})`;
      }
    } else if (route.id === 'i90' && route.isSeaGeg && extras && extras.tomtom && extras.tomtom.fetchedAt) {
      const ageMs = now.getTime() - Date.parse(extras.tomtom.fetchedAt);
      const bucket = route.reversed ? extras.tomtom.i90_wb : extras.tomtom.i90_eb;
      if (ageMs >= -600000 && ageMs <= 4 * 3600000 && bucket && typeof bucket === 'object') {
        tomtom = new Map(Object.entries(bucket));
        status.traffic = 'tomtom-cache';
      }
    }
    if (!tomtom && !status.traffic) {
      status.traffic = getActiveWsdotDelta(extras, route, now) != null ? 'wsdot+model' : 'modeled';
    }

    const sampleTt = tomtom ? tomtom.values().next().value : null;
    const distanceMiles = (sampleTt && sampleTt.distanceMiles > 5 && sampleTt.distanceMiles) ||
      (osrm && osrm.distanceMiles > 5 && osrm.distanceMiles) || route.distanceMiles;

    return {
      fetchedAt: now, route, allPasses, allAlerts, pass, summit, alerts, nwsAlerts,
      weather, airQuality, nwac, nwacAll, gas, osrm, tomtom, amtrak, extras, distanceMiles, status,
    };
  }

  // ---------------------------------------------------------------------------
  // Fuel stop link helpers
  // ---------------------------------------------------------------------------

  function gasBuddyUrl(city, state) {
    const stSlug = STATE_SLUGS[String(state || 'WA').toUpperCase()] || 'washington';
    const cSlug = String(city || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return `https://www.gasbuddy.com/gasprices/${stSlug}/${cSlug}`;
  }

  function mapsGasUrl(city, state) {
    return `https://www.google.com/maps/search/${encodeURIComponent(`gas prices near ${city}, ${state}`)}`;
  }

  function parseTsv(text) {
    const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return [];
    const headers = lines[0].split('\t');
    return lines.slice(1).map((line) => {
      const cols = line.split('\t');
      const obj = {};
      for (let i = 0; i < headers.length; i++) obj[headers[i]] = cols[i] == null ? '' : cols[i];
      return obj;
    });
  }

  function isValidGasObj(g) {
    return Boolean(
      g && typeof g === 'object' &&
      Number.isFinite(Number(g.wa)) && Number(g.wa) > 0 &&
      Number.isFinite(Number(g.seattle)) && Number(g.seattle) > 0
    );
  }

  function findLiveStationGas(extras, stop) {
    const map = extras && extras.stationGas && extras.stationGas.stops;
    if (!map) return null;
    const key = `${String(stop.city || '').toLowerCase()}|${String(stop.state || '').toUpperCase()}`;
    return map[key] || null;
  }

  // ---------------------------------------------------------------------------
  // Inline SVG Map & Plots (zero external libraries)
  // ---------------------------------------------------------------------------

  const STATUS_COLORS = {
    GOOD: '#2d7a4f',
    FAIR: '#c99714',
    BAD: '#cf5e17',
    AVOID: '#a82820',
    CLOSED: '#871c16',
  };

  const WA_OUTLINE = [
    [-124.73, 48.38], [-123.4, 48.15], [-122.75, 48.99], [-117.04, 49.0],
    [-117.04, 46.0], [-118.99, 46.0], [-119.5, 45.92], [-120.7, 45.67],
    [-121.52, 45.71], [-122.38, 45.57], [-122.76, 45.65], [-122.92, 46.12],
    [-123.4, 46.24], [-124.06, 46.28], [-124.1, 46.8], [-124.4, 47.7],
  ];
  const PUGET_SOUND = [
    [-123.1, 48.2], [-122.65, 48.55], [-122.25, 48.05], [-122.36, 47.62],
    [-122.42, 47.28], [-122.9, 47.08], [-122.8, 47.28], [-122.62, 47.55],
    [-122.72, 48.02],
  ];
  const CASCADE_CREST = [
    [-121.25, 49.0], [-121.05, 48.4], [-121.09, 47.74], [-121.41, 47.41],
    [-121.51, 46.87], [-121.39, 46.64], [-121.48, 46.2], [-121.75, 45.55],
  ];
  const COLUMBIA_RIVER = [
    [-117.65, 49.0], [-118.2, 48.2], [-119.0, 47.95], [-119.95, 47.95],
    [-120.3, 47.42], [-119.98, 46.94], [-119.25, 46.28], [-119.0, 45.92],
    [-120.7, 45.67], [-121.52, 45.71], [-122.76, 45.65], [-124.0, 46.26],
  ];
  const CORRIDOR_PATHS = {
    i90: [[-122.33, 47.61], [-121.79, 47.5], [-121.41, 47.42], [-120.94, 47.2], [-120.55, 47.0], [-119.99, 46.95], [-119.28, 47.13], [-118.38, 47.13], [-117.43, 47.66]],
    us2: [[-122.33, 47.61], [-122.2, 47.98], [-121.97, 47.86], [-121.09, 47.74], [-120.66, 47.6], [-120.31, 47.42], [-120.07, 47.65], [-119.29, 47.61], [-118.15, 47.65], [-117.43, 47.66]],
    i84: [[-122.33, 47.61], [-122.44, 47.25], [-122.9, 47.04], [-122.9, 46.15], [-122.68, 45.52], [-121.52, 45.71], [-120.83, 45.67], [-119.3, 45.92], [-119.14, 46.21], [-118.38, 47.13], [-117.43, 47.66]],
  };

  function tempDotColor(wx) {
    if (!wx) return '#7b7d72';
    if (wx.snowIn >= 0.01 || FREEZING_CODES.has(wx.code)) return '#2f6da3';
    if (wx.tempF != null && wx.tempF <= 32) return '#4b7ea8';
    if (wx.precipIn >= 0.04) return '#58786e';
    return '#1e4a38';
  }

  function estimateLegSpeeds(row, route) {
    const wps = (row && row.waypoints) || [];
    const passIdx = Math.max(1, wps.findIndex((w) => w.isPass));
    const trafficLegIdx = route.reversed ? wps.length - 2 : 0;
    const rawOffSpan = wps.length >= 2 ? Math.max(0.1, (wps[wps.length - 1].offsetHours || 0) - (wps[0].offsetHours || 0)) * 60 : 0;
    const baseScale = row && row.baseMin > 0 && rawOffSpan > 0 ? row.baseMin / rawOffSpan : 1;
    const speeds = [];
    for (let i = 0; i < wps.length - 1; i++) {
      const dMi = Math.max(1, (wps[i + 1].miles || 0) - (wps[i].miles || 0));
      let legMin = Math.max(5, ((wps[i + 1].offsetHours || 0) - (wps[i].offsetHours || 0)) * 60 * baseScale);
      if (i === trafficLegIdx) legMin += row.trafficMin || 0;
      if (i === passIdx - 1 || i === passIdx) legMin += ((row.weatherMin || 0) + (row.passMin || 0)) / 2;
      legMin += (row.incidentMin || 0) / Math.max(1, wps.length - 1);
      speeds.push({
        from: wps[i], to: wps[i + 1],
        miles: dMi,
        minutes: Math.round(legMin),
        midMi: ((wps[i].miles || 0) + (wps[i + 1].miles || 0)) / 2,
        mph: clamp(Math.round((dMi / legMin) * 60), 15, 78),
      });
    }
    return speeds;
  }

  function speedColor(mph, isClosed) {
    if (isClosed) return '#871c16';
    if (mph >= 55) return '#2d7a4f';
    if (mph >= 42) return '#c99714';
    if (mph >= 28) return '#cf5e17';
    return '#a82820';
  }

  function renderMapSvg(bundle, row, detours, layers) {
    const ly = layers || { alerts: true, gas: false, rest: false };
    const rt = bundle.route;
    const W = 460; const H = 268; const pad = 20;
    let minLon = -124.9; let maxLon = -116.5; let minLat = 45.1; let maxLat = 49.2;
    if (rt.isCustom) {
      const pts = rt.coords && rt.coords.length >= 2
        ? rt.coords : rt.waypoints.map((w) => [w.lon, w.lat]);
      const lons = pts.map((p) => p[0]); const lats = pts.map((p) => p[1]);
      const dLon = Math.max(1.2, Math.max(...lons) - Math.min(...lons));
      const dLat = Math.max(0.8, Math.max(...lats) - Math.min(...lats));
      minLon = Math.min(...lons) - dLon * 0.16; maxLon = Math.max(...lons) + dLon * 0.16;
      minLat = Math.min(...lats) - dLat * 0.2; maxLat = Math.max(...lats) + dLat * 0.2;
    }
    const midLat = ((minLat + maxLat) / 2) * (Math.PI / 180);
    const cosL = Math.cos(midLat);
    const spanX = (maxLon - minLon) * cosL;
    const spanY = maxLat - minLat;
    const scale = Math.min((W - pad * 2) / spanX, (H - pad * 2) / spanY);
    const offX = (W - spanX * scale) / 2;
    const offY = (H - spanY * scale) / 2;
    const proj = (lon, lat) => [
      (offX + (lon - minLon) * cosL * scale).toFixed(1),
      (offY + (maxLat - lat) * scale).toFixed(1),
    ];
    const toPts = (arr) => arr.map(([lo, la]) => proj(lo, la).join(',')).join(' ');
    const toPath = (arr) => 'M' + arr.map(([lo, la]) => proj(lo, la).join(' ')).join(' L');

    const activeColor = STATUS_COLORS[(row && row.status) || 'GOOD'] || '#1e4a38';
    const pieces = [];
    // Soft background & WA geography
    pieces.push(`<rect width="${W}" height="${H}" fill="var(--svg-map-bg)"/>`);
    pieces.push(`<polygon points="${toPts(WA_OUTLINE)}" fill="var(--svg-land)" stroke="var(--svg-border)" stroke-width="1.2"/>`);
    pieces.push(`<polygon points="${toPts(PUGET_SOUND)}" fill="var(--svg-water)" stroke="var(--svg-water-stroke)" stroke-width="0.6"/>`);
    pieces.push(`<path d="${toPath(CASCADE_CREST)}" fill="none" stroke="var(--svg-ridge)" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>`);
    pieces.push(`<path d="${toPath(COLUMBIA_RIVER)}" fill="none" stroke="var(--svg-river)" stroke-width="1.5" stroke-linejoin="round"/>`);
    const [cx, cy] = proj(-121.35, 46.55);
    pieces.push(`<text x="${cx}" y="${cy}" font-size="8.5" fill="var(--svg-muted)" font-family="Menlo,Consolas,monospace" letter-spacing="1.5" transform="rotate(-82 ${cx} ${cy})">CASCADES</text>`);

    // Inactive detour routes (clickable)
    if (rt.isSeaGeg) {
      for (const cid of ['i84', 'us2', 'i90']) {
        if (cid === rt.id) continue;
        const dInfo = (detours || []).find((d) => d.id === cid);
        const col = dInfo && dInfo.stateTag === 'CLOSED' ? '#b86864' : '#9aa095';
        const pts = CORRIDOR_PATHS[cid];
        const mid = pts[Math.floor(pts.length / 2)];
        const [mx, my] = proj(mid[0], mid[1]);
        const lDy = cid === 'us2' ? -9 : 11;
        pieces.push(`<g data-map-corridor="${cid}" style="cursor:pointer"><title>Switch to ${escapeHtml(CONFIG.corridors[cid].label)}</title>` +
          `<path d="${toPath(pts)}" fill="none" stroke="transparent" stroke-width="12"/>` +
          `<path d="${toPath(pts)}" fill="none" stroke="${col}" stroke-width="1.7" stroke-dasharray="4 3" stroke-linejoin="round"/>` +
          `<text x="${mx}" y="${Number(my) + lDy}" font-size="8.5" fill="var(--svg-muted)" text-anchor="middle" font-family="Menlo,Consolas,monospace">${escapeHtml(CONFIG.corridors[cid].shortLabel)}</text></g>`);
      }
    }

    // Active route line (per-segment speed-colored along smooth polyline)
    const rawActive = rt.isCustom
      ? (rt.coords && rt.coords.length >= 2 ? rt.coords : rt.waypoints.map((w) => [w.lon, w.lat]))
      : (rt.reversed ? [...CORRIDOR_PATHS[rt.id]].reverse() : CORRIDOR_PATHS[rt.id]);
    pieces.push(`<path d="${toPath(rawActive)}" fill="none" stroke="var(--svg-halo)" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.85"/>`);
    const legs = row ? estimateLegSpeeds(row, rt) : [];
    const isClosedTrip = Boolean(row && row.status === 'CLOSED');
    if (legs.length === rt.waypoints.length - 1 && rawActive.length >= 2) {
      // Find nearest polyline vertex index for each waypoint to preserve highway curves
      const wpIdx = rt.waypoints.map((w) => {
        let bi = 0; let bd = Infinity;
        for (let k = 0; k < rawActive.length; k++) {
          const d = haversineKm(w.lat, w.lon, rawActive[k][1], rawActive[k][0]);
          if (d < bd) { bd = d; bi = k; }
        }
        return bi;
      });
      wpIdx[0] = 0;
      wpIdx[wpIdx.length - 1] = rawActive.length - 1;
      for (let i = 0; i < legs.length; i++) {
        const a = Math.min(wpIdx[i], wpIdx[i + 1]);
        const bI = Math.max(wpIdx[i], wpIdx[i + 1]);
        const slice = bI > a ? rawActive.slice(a, bI + 1) : [[rt.waypoints[i].lon, rt.waypoints[i].lat], [rt.waypoints[i + 1].lon, rt.waypoints[i + 1].lat]];
        const segCol = speedColor(legs[i].mph, isClosedTrip && (rt.waypoints[i].isPass || rt.waypoints[i + 1].isPass));
        const tip = `${legs[i].from.name} -> ${legs[i].to.name}: ~${legs[i].mph} mph est.`;
        pieces.push(`<path d="${toPath(slice)}" fill="none" stroke="${segCol}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><title>${escapeHtml(tip)}</title></path>`);
      }
    } else {
      pieces.push(`<path d="${toPath(rawActive)}" fill="none" stroke="${activeColor}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`);
    }

    // Optional: Rest stops layer
    if (ly.rest && Array.isArray(rt.restStops)) {
      for (const rs of rt.restStops) {
        const [rx, ry] = proj(rs.lon, rs.lat).map(Number);
        pieces.push(`<g><title>${escapeHtml(`Rest stop: ${rs.name} (${rs.mp}, ${rs.dir})`)}</title><rect x="${rx - 4}" y="${ry + 6}" width="8" height="8" fill="#4f6d7a" stroke="var(--svg-halo)" stroke-width="0.9"/><text x="${rx}" y="${ry + 12.6}" font-size="6.5" font-weight="700" fill="#fff" text-anchor="middle" font-family="Menlo,Consolas,monospace">R</text></g>`);
      }
    }

    // Optional: Gas / EV charging cluster layer
    if (ly.gas && Array.isArray(rt.fuelStops)) {
      const waBase = isValidGasObj(bundle.gas) ? Number(bundle.gas.wa) : CONFIG.gasFallback.wa;
      const isEv = Boolean(row && row.energy && row.energy.isEv);
      for (const fs of rt.fuelStops) {
        if (fs.lat == null || fs.lon == null) continue;
        const [gx, gy] = proj(fs.lon, fs.lat).map(Number);
        const live = findLiveStationGas(bundle.extras, fs);
        const priceStr = live && live.cheapest ? `$${live.cheapest.price.toFixed(2)} (${live.cheapest.name})` : `~$${(waBase + fs.spreadVsWa).toFixed(2)}/gal est.`;
        const tip = isEv ? `EV chargers: ${fs.city}, ${fs.state} (${fs.note})` : `Fuel cluster: ${fs.city}, ${fs.state} — ${priceStr}`;
        pieces.push(`<g><title>${escapeHtml(tip)}</title><rect x="${gx - 4}" y="${gy - 16}" width="8" height="8" fill="${isEv ? '#2f6da3' : '#8f6b1a'}" stroke="var(--svg-halo)" stroke-width="0.9"/><text x="${gx}" y="${gy - 9.4}" font-size="6.5" font-weight="700" fill="#fff" text-anchor="middle" font-family="Menlo,Consolas,monospace">${isEv ? 'E' : '$'}</text></g>`);
      }
    }

    // Active major alerts pins (toggleable)
    if (ly.alerts) {
      for (const a of (bundle.alerts || []).filter((x) => x.isMajor && x.lat != null && x.lon != null).slice(0, 8)) {
        const [ax, ay] = proj(a.lon, a.lat);
        const fill = a.closed || a.isBlasting ? '#871c16' : '#cf5e17';
        pieces.push(`<g><title>${escapeHtml(`${a.category} (${a.road} ${a.direction}): ${a.headline.slice(0, 150)}`)}</title><circle cx="${ax}" cy="${ay}" r="4" fill="${fill}" stroke="var(--svg-halo)" stroke-width="1.1"/></g>`);
      }
    }

    // Waypoint markers & labels with ETA temp
    const wps = (row && row.waypoints) || rt.waypoints.map((w) => ({ ...w, etaLabel: '', wx: null }));
    for (let i = 0; i < wps.length; i++) {
      const wp = wps[i];
      const baseWp = rt.waypoints[i];
      if (!baseWp) continue;
      const [xStr, yStr] = proj(baseWp.lon, baseWp.lat);
      const x = Number(xStr); const y = Number(yStr);
      const isEnd = i === 0 || i === wps.length - 1;
      const dotCol = tempDotColor(wp.wx);
      const tStr = wp.wx && wp.wx.tempF != null ? `${Math.round(wp.wx.tempF)}°` : '';
      const isWestEnd = isEnd && x < W / 2;
      const isEastEnd = isEnd && x >= W / 2;
      const dy = wp.isPass ? -11
        : isWestEnd ? 15
        : isEastEnd ? -9
        : wp.short === 'ELN' || wp.short === 'RTZ' ? 14
        : wp.short === 'MWH' ? -9
        : i % 2 === 0 ? -9 : 14;
      const dx = wp.isPass && rt.id === 'i90' ? 8
        : isWestEnd ? -5
        : isEastEnd ? 4
        : wp.short === 'ELN' ? -6
        : wp.short === 'RTZ' ? 2
        : 0;
      const anchor = x < 48 ? 'start'
        : isWestEnd ? 'end'
        : isEastEnd ? (x > W - 90 ? 'end' : 'start')
        : wp.isPass && rt.id === 'i90' ? 'start'
        : 'middle';
      const label = `${isEnd ? wp.name.split(',')[0] : wp.isPass ? wp.name.replace(/\s+Pass$/i, '') : wp.short}${tStr ? ` ${tStr}` : ''}`;
      const wxTip = wp.wx ? `${tStr} ${wmoLabel(wp.wx.code)} · wind ${Math.round(wp.wx.gustMph)} mph · vis ${wp.wx.visMi.toFixed(1)} mi${wp.wx.snowIn > 0 ? ` · snow ${wp.wx.snowIn.toFixed(2)}"/h` : ''}` : '';
      if (wp.isPass && rt.passElevationFt) {
        pieces.push(`<polygon points="${x},${y - 6.5} ${x - 5.5},${y + 4} ${x + 5.5},${y + 4}" fill="${dotCol}" stroke="var(--svg-halo)" stroke-width="1.2"><title>${escapeHtml(`${wp.name} (${rt.passElevationFt.toLocaleString()} ft, ~${wp.etaLabel}): ${wxTip}`)}</title></polygon>`);
      } else {
        pieces.push(`<circle cx="${x}" cy="${y}" r="${isEnd ? 4.8 : 3.4}" fill="${isEnd ? 'var(--svg-ink)' : dotCol}" stroke="var(--svg-halo)" stroke-width="1.3"><title>${escapeHtml(`${wp.name} (~${wp.etaLabel}): ${wxTip}`)}</title></circle>`);
      }
      pieces.push(`<text x="${x + dx}" y="${y + dy}" font-size="${isEnd || wp.isPass ? 9.5 : 8.5}" font-weight="${isEnd || wp.isPass ? 700 : 400}" fill="var(--svg-ink)" text-anchor="${anchor}" stroke="var(--svg-map-halo)" stroke-width="2.5" paint-order="stroke" font-family="Arial,Helvetica,sans-serif">${escapeHtml(label)}</text>`);
    }

    // Small status legend chip in bottom-left
    const chipText = `${rt.shortLabel} · ${row ? row.status : ''}`;
    pieces.push(`<rect x="8" y="${H - 22}" width="${Math.max(82, chipText.length * 6.5)}" height="15" rx="1" fill="var(--svg-bg)" fill-opacity="0.9" stroke="${activeColor}" stroke-width="1"/>`);
    pieces.push(`<text x="13" y="${H - 11.5}" font-size="9" font-weight="700" fill="${activeColor}" font-family="Menlo,Consolas,monospace">${escapeHtml(chipText)}</text>`);

    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Route corridor map">${pieces.join('')}</svg>`;
  }

  function renderRiskChartSvg(rows, selectedHk) {
    const W = 460; const H = 152;
    const ml = 28; const mr = 28; const mt = 14; const mb = 22;
    const pw = W - ml - mr; const ph = H - mt - mb;
    const vis = rows.filter((r) => !r.isPast);
    if (!vis.length) return '<div class="hint">No future hours.</div>';
    const bw = pw / vis.length;
    const durs = vis.map((r) => r.totalMin);
    const minD = Math.min(...durs); const maxD = Math.max(...durs, minD + 20);
    const xAt = (i) => ml + i * bw;
    const yRisk = (v) => mt + ph * (1 - clamp(v, 0, 100) / 100);
    const yDur = (v) => mt + ph * (1 - (v - minD) / (maxD - minD));

    const p = [`<rect width="${W}" height="${H}" fill="var(--svg-bg)"/>`];
    // Horizontal gridlines (25/50/75%)
    for (const g of [0, 25, 50, 75, 100]) {
      const y = yRisk(g).toFixed(1);
      p.push(`<line x1="${ml}" y1="${y}" x2="${W - mr}" y2="${y}" stroke="${g === 0 ? 'var(--rule-strong)' : 'var(--svg-grid)'}" stroke-width="1"/>`);
      if (g % 50 === 0) {
        p.push(`<text x="${ml - 4}" y="${Number(y) + 3}" font-size="8.5" fill="var(--svg-muted)" text-anchor="end" font-family="Menlo,Consolas,monospace">${g}%</text>`);
      }
    }
    // Night shading & day separators (adaptive density for 1d–10d)
    const numDays = new Set(vis.map((r) => r.dayKey)).size;
    let lastDay = '';
    vis.forEach((r, i) => {
      const x = xAt(i);
      if (r.passDark && numDays <= 7) p.push(`<rect x="${x.toFixed(1)}" y="${mt}" width="${(bw + 0.3).toFixed(1)}" height="${ph}" fill="var(--svg-night)" opacity="${numDays > 3 ? 0.55 : 0.72}"/>`);
      if (r.dayKey !== lastDay) {
        lastDay = r.dayKey;
        if (i > 0) p.push(`<line x1="${x.toFixed(1)}" y1="${mt}" x2="${x.toFixed(1)}" y2="${H - mb}" stroke="#c2c4b8" stroke-dasharray="2 2"/>`);
        const lbl = numDays >= 8 ? (r.shortDate || r.dayShort) : numDays >= 5 ? `${r.dayShort.slice(0, 3)} ${r.shortDate ? r.shortDate.split('/')[1] : ''}`.trim() : r.dayShort;
        p.push(`<text x="${(x + 2.5).toFixed(1)}" y="${H - 7}" font-size="${numDays >= 7 ? 7.5 : 8.5}" font-weight="700" fill="var(--svg-ink)" font-family="Arial,Helvetica,sans-serif">${escapeHtml(lbl)}</text>`);
      } else if (r.hour === 12 && numDays <= 3) {
        p.push(`<text x="${(x + bw / 2).toFixed(1)}" y="${H - 7}" font-size="7.5" fill="var(--svg-muted)" text-anchor="middle" font-family="Menlo,Consolas,monospace">12p</text>`);
      }
    });
    // Risk bars
    const barGap = bw < 3 ? 0.15 : 0.8;
    vis.forEach((r, i) => {
      const x = xAt(i); const y = yRisk(r.risk); const bh = Math.max(1.5, mt + ph - y);
      const col = STATUS_COLORS[r.status] || '#2d7a4f';
      const isSel = r.hourKey === selectedHk;
      p.push(`<g class="svg-bar" data-chart-hk="${escapeHtml(r.hourKey)}"><title>${escapeHtml(`${r.dayShort} ${r.shortDate || ''} ${r.departLabel} · ${r.status} ${r.risk}% · ${formatDuration(r.totalMin)}`)}</title>` +
        `<rect x="${x.toFixed(1)}" y="${mt}" width="${bw.toFixed(1)}" height="${ph}" fill="transparent"/>` +
        `<rect x="${(x + barGap / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, bw - barGap).toFixed(1)}" height="${bh.toFixed(1)}" fill="${col}" opacity="${isSel ? 1 : 0.8}"/>` +
        `${r.isBest && numDays <= 4 ? `<text x="${(x + bw / 2).toFixed(1)}" y="${Math.max(mt + 7, y - 2).toFixed(1)}" font-size="8" text-anchor="middle" fill="#185432">★</text>` : ''}</g>`);
    });
    // Duration polyline
    const dLine = 'M' + vis.map((r, i) => `${(xAt(i) + bw / 2).toFixed(1)} ${yDur(r.totalMin).toFixed(1)}`).join(' L');
    p.push(`<path d="${dLine}" fill="none" stroke="var(--svg-ink)" stroke-width="1.4" pointer-events="none"/>`);
    p.push(`<text x="${W - mr + 3}" y="${yDur(maxD) + 3}" font-size="8" fill="var(--svg-muted)" font-family="Menlo,Consolas,monospace">${formatDuration(maxD).replace(' ', '')}</text>`);
    p.push(`<text x="${W - mr + 3}" y="${yDur(minD) + 3}" font-size="8" fill="var(--svg-muted)" font-family="Menlo,Consolas,monospace">${formatDuration(minD).replace(' ', '')}</text>`);
    // Selected departure hairline
    const si = vis.findIndex((r) => r.hourKey === selectedHk);
    if (si >= 0) {
      const sx = (xAt(si) + bw / 2).toFixed(1);
      p.push(`<line x1="${sx}" y1="${mt - 3}" x2="${sx}" y2="${H - mb}" stroke="var(--svg-line)" stroke-width="1.6" pointer-events="none"/>`);
      p.push(`<circle cx="${sx}" cy="${mt - 3}" r="2.6" fill="var(--svg-line)" pointer-events="none"/>`);
    }
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="3-day departure risk and duration chart">${p.join('')}</svg>`;
  }

  function renderPassChartSvg(rows, selectedHk) {
    const W = 460; const H = 152;
    const ml = 28; const mr = 28; const mt = 14; const mb = 22;
    const pw = W - ml - mr; const ph = H - mt - mb;
    const vis = rows.filter((r) => !r.isPast);
    const temps = vis.map((r) => r.passTempF).filter((t) => typeof t === 'number');
    if (!vis.length || !temps.length) return '<div class="hint">No pass weather data.</div>';
    const bw = pw / vis.length;
    const minT = Math.min(20, Math.floor((Math.min(...temps) - 4) / 5) * 5);
    const maxT = Math.max(40, Math.ceil((Math.max(...temps) + 4) / 5) * 5);
    const maxSnow = Math.max(0.25, ...vis.map((r) => r.passSnowIn || 0));
    const xAt = (i) => ml + i * bw;
    const yT = (v) => mt + ph * (1 - (v - minT) / (maxT - minT));
    const yS = (v) => mt + ph * (1 - clamp(v, 0, maxSnow) / maxSnow);

    const p = [`<rect width="${W}" height="${H}" fill="var(--svg-bg)"/>`];
    for (const t of [minT, Math.round((minT + maxT) / 2), maxT]) {
      const y = yT(t).toFixed(1);
      p.push(`<line x1="${ml}" y1="${y}" x2="${W - mr}" y2="${y}" stroke="${t === minT ? 'var(--rule-strong)' : 'var(--svg-grid)'}"/>`);
      p.push(`<text x="${ml - 4}" y="${Number(y) + 3}" font-size="8.5" fill="var(--svg-muted)" text-anchor="end" font-family="Menlo,Consolas,monospace">${t}°</text>`);
    }
    const numDays = new Set(vis.map((r) => r.dayKey)).size;
    const barGap = bw < 3 ? 0.15 : 1;
    let lastDay = '';
    vis.forEach((r, i) => {
      const x = xAt(i);
      if (r.passDark && numDays <= 7) p.push(`<rect x="${x.toFixed(1)}" y="${mt}" width="${(bw + 0.3).toFixed(1)}" height="${ph}" fill="var(--svg-night)" opacity="${numDays > 3 ? 0.55 : 0.72}"/>`);
      if (r.dayKey !== lastDay) {
        lastDay = r.dayKey;
        if (i > 0) p.push(`<line x1="${x.toFixed(1)}" y1="${mt}" x2="${x.toFixed(1)}" y2="${H - mb}" stroke="#c2c4b8" stroke-dasharray="2 2"/>`);
        const lbl = numDays >= 8 ? (r.shortDate || r.dayShort) : numDays >= 5 ? `${r.dayShort.slice(0, 3)} ${r.shortDate ? r.shortDate.split('/')[1] : ''}`.trim() : r.dayShort;
        p.push(`<text x="${(x + 2.5).toFixed(1)}" y="${H - 7}" font-size="${numDays >= 7 ? 7.5 : 8.5}" font-weight="700" fill="var(--svg-ink)" font-family="Arial,Helvetica,sans-serif">${escapeHtml(lbl)}</text>`);
      } else if (r.hour === 12 && numDays <= 3) {
        p.push(`<text x="${(x + bw / 2).toFixed(1)}" y="${H - 7}" font-size="7.5" fill="var(--svg-muted)" text-anchor="middle" font-family="Menlo,Consolas,monospace">12p</text>`);
      }
      const sn = r.passSnowIn || 0;
      p.push(`<g class="svg-bar" data-chart-hk="${escapeHtml(r.hourKey)}"><title>${escapeHtml(`${r.dayShort} ${r.shortDate || ''} ${r.departLabel} · pass ${r.passSummary}`)}</title>` +
        `<rect x="${x.toFixed(1)}" y="${mt}" width="${bw.toFixed(1)}" height="${ph}" fill="transparent"/>` +
        `${sn > 0 ? `<rect x="${(x + barGap / 2).toFixed(1)}" y="${yS(sn).toFixed(1)}" width="${Math.max(1, bw - barGap).toFixed(1)}" height="${Math.max(1.5, mt + ph - yS(sn)).toFixed(1)}" fill="#4b7ea8" opacity="0.78"/>` : ''}</g>`);
    });
    if (32 >= minT && 32 <= maxT) {
      const y32 = yT(32).toFixed(1);
      p.push(`<line x1="${ml}" y1="${y32}" x2="${W - mr}" y2="${y32}" stroke="#a82820" stroke-width="1" stroke-dasharray="3 2" pointer-events="none"/>`);
    }
    const tPts = vis.map((r, i) => (typeof r.passTempF === 'number' ? `${(xAt(i) + bw / 2).toFixed(1)} ${yT(r.passTempF).toFixed(1)}` : null)).filter(Boolean);
    if (tPts.length > 1) p.push(`<path d="M${tPts.join(' L')}" fill="none" stroke="var(--svg-line)" stroke-width="1.6" pointer-events="none"/>`);
    p.push(`<text x="${W - mr + 3}" y="${mt + 6}" font-size="8" fill="#4b7ea8" font-family="Menlo,Consolas,monospace">${maxSnow.toFixed(2)}"</text>`);
    const si = vis.findIndex((r) => r.hourKey === selectedHk);
    if (si >= 0) {
      const sx = (xAt(si) + bw / 2).toFixed(1);
      p.push(`<line x1="${sx}" y1="${mt - 3}" x2="${sx}" y2="${H - mb}" stroke="var(--svg-line)" stroke-width="1.4" pointer-events="none"/>`);
    }
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="3-day pass temperature and snowfall chart">${p.join('')}</svg>`;
  }

  function renderHistorySparklineSvg(rows) {
    if (!rows || rows.length < 2) return '';
    const W = 460; const H = 112; const ml = 30; const mr = 12; const mt = 10; const mb = 18;
    const pw = W - ml - mr; const ph = H - mt - mb;
    const recent = rows.slice(-90);
    const xAt = (i) => ml + (i / Math.max(1, recent.length - 1)) * pw;
    const yAt = (v) => mt + ph * (1 - clamp(Number(v) || 0, 0, 100) / 100);
    const line = 'M' + recent.map((r, i) => `${xAt(i).toFixed(1)} ${yAt(r.now_risk_pct).toFixed(1)}`).join(' L');
    const dots = recent.map((r, i) => `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(r.now_risk_pct).toFixed(1)}" r="2.4" fill="${STATUS_COLORS[r.now_status] || '#1e4a38'}"><title>${escapeHtml(`${r.run_at_pt}: ${r.now_status} ${r.now_risk_pct}%`)}</title></circle>`).join('');
    const grid = [0, 50, 100].map((g) => {
      const y = yAt(g).toFixed(1);
      return `<line x1="${ml}" y1="${y}" x2="${W - mr}" y2="${y}" stroke="${g === 0 ? 'var(--rule-strong)' : 'var(--svg-grid)'}"/>` +
        `<text x="${ml - 4}" y="${Number(y) + 3}" font-size="8" fill="var(--svg-muted)" text-anchor="end" font-family="Menlo,Consolas,monospace">${g}%</text>`;
    }).join('');
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Logged risk history">` +
      `<rect width="${W}" height="${H}" fill="var(--svg-bg)"/>${grid}` +
      `<path d="${line}" fill="none" stroke="var(--svg-line)" stroke-width="1.5"/>${dots}` +
      `<text x="${ml}" y="${H - 4}" font-size="8" fill="var(--svg-muted)" font-family="Menlo,Consolas,monospace">${escapeHtml((recent[0].run_at_pt || '').slice(5, 10))}</text>` +
      `<text x="${W - mr}" y="${H - 4}" font-size="8" fill="var(--svg-muted)" text-anchor="end" font-family="Menlo,Consolas,monospace">${escapeHtml((recent[recent.length - 1].run_at_pt || '').slice(5, 10))}</text></svg>`;
  }

  function renderHistoryTrendSvg(rows) {
    if (!rows || rows.length < 2) return '';
    const W = 460; const H = 112; const ml = 34; const mr = 28; const mt = 10; const mb = 18;
    const pw = W - ml - mr; const ph = H - mt - mb;
    const recent = rows.slice(-90);
    const durs = recent.map((r) => Number(r.now_dur_min)).filter((n) => n > 0);
    if (!durs.length) return '';
    const minD = Math.floor((Math.min(...durs) - 10) / 10) * 10;
    const maxD = Math.ceil((Math.max(...durs, minD + 30) + 10) / 10) * 10;
    const temps = recent.map((r) => (r.pass_temp_f === '' || r.pass_temp_f == null ? null : Number(r.pass_temp_f))).filter((n) => Number.isFinite(n));
    const minT = temps.length ? Math.min(20, Math.floor((Math.min(...temps) - 5) / 5) * 5) : 15;
    const maxT = temps.length ? Math.max(45, Math.ceil((Math.max(...temps) + 5) / 5) * 5) : 50;
    const xAt = (i) => ml + (i / Math.max(1, recent.length - 1)) * pw;
    const yD = (v) => mt + ph * (1 - (v - minD) / Math.max(1, maxD - minD));
    const yT = (v) => mt + ph * (1 - (v - minT) / Math.max(1, maxT - minT));
    const p = [`<rect width="${W}" height="${H}" fill="var(--svg-bg)"/>`];
    for (const v of [minD, Math.round((minD + maxD) / 2), maxD]) {
      const y = yD(v).toFixed(1);
      p.push(`<line x1="${ml}" y1="${y}" x2="${W - mr}" y2="${y}" stroke="${v === minD ? 'var(--rule-strong)' : 'var(--svg-grid)'}"/>`);
      p.push(`<text x="${ml - 4}" y="${Number(y) + 3}" font-size="8" fill="var(--svg-muted)" text-anchor="end" font-family="Menlo,Consolas,monospace">${formatDuration(v).replace(' ', '')}</text>`);
    }
    if (temps.length) {
      p.push(`<text x="${W - mr + 4}" y="${mt + 6}" font-size="8" fill="var(--snow)" font-family="Menlo,Consolas,monospace">${maxT}°</text>`);
      p.push(`<text x="${W - mr + 4}" y="${mt + ph}" font-size="8" fill="var(--snow)" font-family="Menlo,Consolas,monospace">${minT}°</text>`);
      const tPts = recent.map((r, i) => {
        const tv = r.pass_temp_f === '' || r.pass_temp_f == null ? null : Number(r.pass_temp_f);
        return Number.isFinite(tv) ? `${xAt(i).toFixed(1)} ${yT(tv).toFixed(1)}` : null;
      }).filter(Boolean);
      if (tPts.length > 1) p.push(`<path d="M${tPts.join(' L')}" fill="none" stroke="var(--snow)" stroke-width="1.3" stroke-dasharray="3 2"/>`);
    }
    const dPts = recent.map((r, i) => {
      const dv = Number(r.now_dur_min);
      return dv > 0 ? `${xAt(i).toFixed(1)} ${yD(dv).toFixed(1)}` : null;
    }).filter(Boolean);
    if (dPts.length > 1) p.push(`<path d="M${dPts.join(' L')}" fill="none" stroke="var(--svg-ink)" stroke-width="1.6"/>`);
    p.push(`<text x="${ml}" y="${H - 4}" font-size="8" fill="var(--svg-muted)" font-family="Menlo,Consolas,monospace">${escapeHtml((recent[0].run_at_pt || '').slice(5, 10))}</text>`);
    p.push(`<text x="${W - mr}" y="${H - 4}" font-size="8" fill="var(--svg-muted)" text-anchor="end" font-family="Menlo,Consolas,monospace">${escapeHtml((recent[recent.length - 1].run_at_pt || '').slice(5, 10))}</text>`);
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Logged drive time and pass temperature">${p.join('')}</svg>`;
  }

  function renderWeeklyTrafficSvg(route, month) {
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const ml = 30; const mt = 14; const cw = 16; const ch = 14; const mr = 6; const mb = 4;
    const W = ml + 24 * cw + mr; const H = mt + 7 * ch + mb;
    const m = month || 12;
    const colFor = (min) => min >= 40 ? '#a82820' : min >= 25 ? '#cf5e17' : min >= 14 ? '#c99714' : min >= 6 ? '#7ab28e' : 'var(--soft)';
    const p = [`<rect width="${W}" height="${H}" fill="var(--svg-bg)"/>`];
    for (let h = 0; h < 24; h += 3) {
      p.push(`<text x="${ml + h * cw + 1}" y="10" font-size="7.5" fill="var(--svg-muted)" font-family="Menlo,Consolas,monospace">${formatHourShort(h).replace(':00', '')}</text>`);
    }
    days.forEach((wd, di) => {
      p.push(`<text x="${ml - 4}" y="${mt + di * ch + 10}" font-size="8" fill="var(--svg-muted)" text-anchor="end" font-family="Arial,Helvetica,sans-serif">${wd}</text>`);
      for (let h = 0; h < 24; h++) {
        const res = modeledTraffic({ weekday: wd, hour: h, month: m }, route);
        const x = ml + h * cw; const y = mt + di * ch;
        p.push(`<rect x="${x + 0.5}" y="${y + 0.5}" width="${cw - 1}" height="${ch - 1}" fill="${colFor(res.minutes)}"><title>${escapeHtml(`${wd} ${formatHourShort(h)} (${route.dirCode}): +${res.minutes}m (${res.label})`)}</title></rect>`);
        if (res.minutes >= 14) {
          p.push(`<text x="${x + cw / 2}" y="${y + 9.5}" font-size="6.5" fill="#ffffff" text-anchor="middle" font-family="Menlo,Consolas,monospace">${res.minutes}</text>`);
        }
      }
    });
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Typical weekly traffic delay heatmap">${p.join('')}</svg>`;
  }

  function renderTripProfileSvg(row, route) {
    const wps = (row && row.waypoints) || [];
    if (wps.length < 2) return '<div class="hint">No waypoint profile.</div>';
    const W = 460; const H = 186;
    const ml = 34; const mr = 14; const pw = W - ml - mr;
    const stripY = 8; const stripH = 8;
    const tTop = 26; const tH = 84; const tBot = tTop + tH;
    const eTop = 122; const eH = 34; const eBot = eTop + eH;
    const maxMi = Math.max(1, wps[wps.length - 1].miles || route.distanceMiles || 1);
    const xAt = (mi) => ml + (clamp(mi, 0, maxMi) / maxMi) * pw;

    const p = [`<rect width="${W}" height="${H}" fill="var(--svg-bg)"/>`];

    // 1. Crisp top daylight/dark ribbon (interpolated from actual sunrise/sunset when available)
    const t0 = row.departDate ? row.departDate.getTime() : 0;
    const t1 = row.arriveDate ? row.arriveDate.getTime() : t0 + 1;
    const span = Math.max(60000, t1 - t0);
    const dl = row.daylight || {};
    p.push(`<text x="${ml - 4}" y="${stripY + 6.5}" font-size="7.5" fill="var(--svg-muted)" text-anchor="end" font-family="Arial,Helvetica,sans-serif">sky</text>`);
    if (dl.sunriseMs != null && dl.sunsetMs != null && t0) {
      const segs = [];
      // Build exact intervals across [t0, t1] checking day 0 and day +1 sunrise/sunset
      const cuts = [t0, t1];
      for (const off of [0, 86400000]) {
        const sr = dl.sunriseMs + off; const ss = dl.sunsetMs + off;
        if (sr > t0 && sr < t1) cuts.push(sr);
        if (ss > t0 && ss < t1) cuts.push(ss);
      }
      cuts.sort((a, b) => a - b);
      for (let i = 0; i < cuts.length - 1; i++) {
        const a = cuts[i]; const b = cuts[i + 1]; const mid = (a + b) / 2;
        const isDay = (mid >= dl.sunriseMs && mid <= dl.sunsetMs) || (mid >= dl.sunriseMs + 86400000 && mid <= dl.sunsetMs + 86400000);
        segs.push([a, b, isDay]);
      }
      for (const [a, b, isDay] of segs) {
        const x0 = ml + ((a - t0) / span) * pw;
        const x1 = ml + ((b - t0) / span) * pw;
        p.push(`<rect x="${x0.toFixed(1)}" y="${stripY}" width="${Math.max(1, x1 - x0).toFixed(1)}" height="${stripH}" fill="${isDay ? 'var(--svg-day-bar)' : 'var(--svg-night-bar)'}"><title>${isDay ? 'Daylight' : 'Dark'}</title></rect>`);
      }
      // Subtle vertical guide & tiny label if sunrise/sunset happens mid-drive
      for (const [evMs, lbl] of [[dl.sunriseMs, `rise ${dl.sunriseStr}`], [dl.sunsetMs, `set ${dl.sunsetStr}`]]) {
        if (evMs > t0 + 60000 && evMs < t1 - 60000) {
          const ex = ml + ((evMs - t0) / span) * pw;
          const anc = ex > W - mr - 48 ? 'end' : ex < ml + 42 ? 'start' : 'middle';
          const lx = anc === 'end' ? ex - 2 : anc === 'start' ? ex + 2 : ex;
          p.push(`<line x1="${ex.toFixed(1)}" y1="${stripY}" x2="${ex.toFixed(1)}" y2="${tBot}" stroke="var(--svg-night-bar)" stroke-width="0.9" stroke-dasharray="2 2" opacity="0.55"/>`);
          p.push(`<text x="${lx.toFixed(1)}" y="${stripY + stripH + 8}" font-size="7" fill="var(--svg-muted)" text-anchor="${anc}" font-family="Arial,Helvetica,sans-serif">${escapeHtml(lbl)}</text>`);
        }
      }
    } else {
      for (let i = 0; i < wps.length; i++) {
        const x0 = i === 0 ? ml : (xAt(wps[i - 1].miles) + xAt(wps[i].miles)) / 2;
        const x1 = i === wps.length - 1 ? W - mr : (xAt(wps[i].miles) + xAt(wps[i + 1].miles)) / 2;
        const isDay = !(wps[i].wx && !wps[i].wx.isDay);
        p.push(`<rect x="${x0.toFixed(1)}" y="${stripY}" width="${(x1 - x0).toFixed(1)}" height="${stripH}" fill="${isDay ? 'var(--svg-day-bar)' : 'var(--svg-night-bar)'}"/>`);
      }
    }
    p.push(`<rect x="${ml}" y="${stripY}" width="${pw}" height="${stripH}" fill="none" stroke="var(--rule)" stroke-width="0.7"/>`);

    // 2. Upper band: Temperature (°F) + freezing line + precip bars
    const temps = wps.map((w) => w.wx && w.wx.tempF).filter((t) => typeof t === 'number');
    const minT = temps.length ? Math.min(20, Math.floor((Math.min(...temps) - 5) / 5) * 5) : 15;
    const maxT = temps.length ? Math.max(40, Math.ceil((Math.max(...temps) + 5) / 5) * 5) : 45;
    const yT = (t) => tTop + tH * (1 - (t - minT) / Math.max(1, maxT - minT));
    for (const t of [minT, Math.round((minT + maxT) / 2), maxT]) {
      const y = yT(t).toFixed(1);
      p.push(`<line x1="${ml}" y1="${y}" x2="${W - mr}" y2="${y}" stroke="${t === minT ? 'var(--rule-strong)' : 'var(--svg-grid)'}"/>`);
      p.push(`<text x="${ml - 4}" y="${Number(y) + 3}" font-size="8" fill="var(--svg-muted)" text-anchor="end" font-family="Menlo,Consolas,monospace">${t}°</text>`);
    }
    if (32 > minT && 32 < maxT) {
      const y32 = yT(32).toFixed(1);
      p.push(`<line x1="${ml}" y1="${y32}" x2="${W - mr}" y2="${y32}" stroke="#a82820" stroke-width="1" stroke-dasharray="3 2"/>`);
      p.push(`<text x="${W - mr - 2}" y="${(Number(y32) - 2.5).toFixed(1)}" font-size="7" fill="#a82820" text-anchor="end" font-family="Menlo,Consolas,monospace">32°F</text>`);
    }
    const tCoords = [];
    for (let i = 0; i < wps.length; i++) {
      const w = wps[i]; const x = xAt(w.miles); const wx = w.wx;
      if (wx && (wx.snowIn > 0.005 || wx.precipIn > 0.01)) {
        const isSnow = wx.snowIn >= wx.precipIn * 0.5 && wx.snowIn > 0.005;
        const val = isSnow ? wx.snowIn : wx.precipIn;
        const bh = clamp((val / 0.3) * tH * 0.65, 4, tH * 0.72);
        p.push(`<rect x="${(x - 7).toFixed(1)}" y="${(tBot - bh).toFixed(1)}" width="14" height="${bh.toFixed(1)}" fill="${isSnow ? '#4b7ea8' : '#5f8d8b'}" opacity="0.78"><title>${escapeHtml(`${w.name}: ${val.toFixed(2)}"/h ${isSnow ? 'snow' : 'rain'}`)}</title></rect>`);
      }
      if (wx && typeof wx.tempF === 'number') tCoords.push(`${x.toFixed(1)} ${yT(wx.tempF).toFixed(1)}`);
    }
    if (tCoords.length > 1) {
      p.push(`<path d="M${tCoords.join(' L')}" fill="none" stroke="var(--svg-line)" stroke-width="2" stroke-linejoin="round"/>`);
    }
    for (let i = 0; i < wps.length; i++) {
      const w = wps[i]; const wx = w.wx;
      if (!wx || typeof wx.tempF !== 'number') continue;
      const x = xAt(w.miles); const y = yT(wx.tempF);
      const anc = i === 0 ? 'start' : i === wps.length - 1 ? 'end' : 'middle';
      p.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="${tempDotColor(wx)}" stroke="var(--svg-halo)" stroke-width="1.2"><title>${escapeHtml(`${w.name} (~${w.etaLabel}): ${Math.round(wx.tempF)}°F, ${Math.round(w.elevFt || 0)} ft`)}</title></circle>`);
      p.push(`<text x="${x.toFixed(1)}" y="${Math.max(tTop + 7, y - 6).toFixed(1)}" font-size="8.5" font-weight="700" fill="var(--svg-ink)" text-anchor="${anc}" stroke="var(--svg-halo)" stroke-width="2.5" paint-order="stroke" font-family="Arial,Helvetica,sans-serif">${Math.round(wx.tempF)}°</text>`);
    }

    // 3. Lower band: Separate elevation silhouette (no overlap with temp)
    const elevs = wps.map((w) => (typeof w.elevFt === 'number' ? w.elevFt : 0));
    const maxEl = Math.max(1500, Math.ceil(Math.max(...elevs) / 500) * 500);
    const yEl = (e) => eTop + eH * (1 - clamp(e, 0, maxEl) / maxEl);
    p.push(`<line x1="${ml}" y1="${eBot}" x2="${W - mr}" y2="${eBot}" stroke="var(--rule-strong)"/>`);
    p.push(`<line x1="${ml}" y1="${eTop}" x2="${W - mr}" y2="${eTop}" stroke="var(--svg-grid)"/>`);
    p.push(`<text x="${ml - 4}" y="${eTop + 5}" font-size="7.5" fill="var(--svg-muted)" text-anchor="end" font-family="Menlo,Consolas,monospace">${(maxEl / 1000).toFixed(1)}k</text>`);
    p.push(`<text x="${ml - 4}" y="${eBot}" font-size="7.5" fill="var(--svg-muted)" text-anchor="end" font-family="Menlo,Consolas,monospace">0ft</text>`);
    const elPts = wps.map((w, i) => `${xAt(w.miles).toFixed(1)},${yEl(elevs[i]).toFixed(1)}`).join(' ');
    p.push(`<polygon points="${ml},${eBot} ${elPts} ${W - mr},${eBot}" fill="var(--svg-elev)" stroke="var(--svg-elev-stroke)" stroke-width="1.2"/>`);
    const passIdx = wps.findIndex((w) => w.isPass);
    if (passIdx >= 0 && elevs[passIdx] > 0) {
      const px = xAt(wps[passIdx].miles); const py = yEl(elevs[passIdx]);
      p.push(`<text x="${px.toFixed(1)}" y="${(py - 2.5).toFixed(1)}" font-size="7.5" font-weight="700" fill="var(--svg-muted)" text-anchor="middle" font-family="Arial,Helvetica,sans-serif">${Math.round(elevs[passIdx]).toLocaleString()} ft</text>`);
    }

    // Shared x-axis labels (waypoint + ETA)
    for (let i = 0; i < wps.length; i++) {
      const w = wps[i]; const x = xAt(w.miles); const wx = w.wx;
      const anchor = i === 0 ? 'start' : i === wps.length - 1 ? 'end' : 'middle';
      p.push(`<line x1="${x.toFixed(1)}" y1="${eBot}" x2="${x.toFixed(1)}" y2="${eBot + 3}" stroke="var(--rule-strong)"/>`);
      p.push(`<text x="${x.toFixed(1)}" y="${H - 16}" font-size="8.5" font-weight="${w.isPass || i === 0 || i === wps.length - 1 ? 700 : 400}" fill="var(--svg-ink)" text-anchor="${anchor}" font-family="Arial,Helvetica,sans-serif">${escapeHtml(w.short)}</text>`);
      p.push(`<text x="${x.toFixed(1)}" y="${H - 6}" font-size="7.5" fill="var(--svg-muted)" text-anchor="${anchor}" font-family="Menlo,Consolas,monospace">${escapeHtml(w.etaLabel || '')}${wx && !wx.isDay ? '☾' : ''}</text>`);
    }
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Trip daylight, temperature, precipitation, and elevation profile">${p.join('')}</svg>`;
  }

  function renderTripLegsSvg(row, route) {
    const legs = row ? estimateLegSpeeds(row, route) : [];
    if (!legs.length) return '<div class="hint">No leg breakdown.</div>';
    const W = 460; const H = 186;
    const mt = 14; const mb = 26;
    const rowH = (H - mt - mb) / legs.length;
    const ml = 88; const mr = 148; const bw = W - ml - mr;
    const maxMin = Math.max(30, ...legs.map((l) => l.minutes));
    const isClosed = Boolean(row && row.status === 'CLOSED');
    const p = [`<rect width="${W}" height="${H}" fill="var(--svg-bg)"/>`];
    // Vertical reference gridlines (half & max)
    for (const frac of [0.5, 1]) {
      const gx = ml + bw * frac;
      p.push(`<line x1="${gx.toFixed(1)}" y1="${mt}" x2="${gx.toFixed(1)}" y2="${H - mb + 2}" stroke="var(--svg-grid)"/>`);
    }
    legs.forEach((l, i) => {
      const y = mt + i * rowH;
      const barH = Math.min(16, rowH - 10);
      const by = y + (rowH - barH) / 2;
      const barW = Math.max(8, (l.minutes / maxMin) * bw);
      const col = speedColor(l.mph, isClosed && (l.from.isPass || l.to.isPass));
      const lbl = `${l.from.short} → ${l.to.short}`;
      const right = `${l.minutes}m · ${l.mph} mph · ${Math.round(l.miles)} mi`;
      p.push(`<g><title>${escapeHtml(`${l.from.name} to ${l.to.name}: ${l.minutes} min, ~${l.mph} mph, ${Math.round(l.miles)} mi`)}</title>` +
        `<text x="${ml - 7}" y="${(by + barH - 3.5).toFixed(1)}" font-size="9" font-weight="700" fill="var(--svg-ink)" text-anchor="end" font-family="Arial,Helvetica,sans-serif">${escapeHtml(lbl)}</text>` +
        `<rect x="${ml}" y="${by.toFixed(1)}" width="${bw}" height="${barH}" fill="var(--soft)"/>` +
        `<rect x="${ml}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH}" fill="${col}"/>` +
        `<text x="${ml + bw + 7}" y="${(by + barH - 3.5).toFixed(1)}" font-size="8.5" fill="var(--svg-muted)" font-family="Menlo,Consolas,monospace">${escapeHtml(right)}</text></g>`);
    });
    const totMin = legs.reduce((a, l) => a + l.minutes, 0);
    const totMi = Math.round(legs.reduce((a, l) => a + l.miles, 0));
    const avgMph = totMin ? Math.round((totMi / totMin) * 60) : 0;
    p.push(`<line x1="${ml}" y1="${H - mb + 4}" x2="${W - 14}" y2="${H - mb + 4}" stroke="var(--rule)"/>`);
    p.push(`<text x="${ml}" y="${H - 8}" font-size="8.5" fill="var(--svg-muted)" font-family="Arial,Helvetica,sans-serif">Total: <tspan font-weight="700" fill="var(--svg-ink)">${escapeHtml(formatDuration(totMin))}</tspan> · ${totMi} mi · avg ${avgMph} mph</text>`);
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Leg-by-leg drive time and estimated speed">${p.join('')}</svg>`;
  }

  function renderHistoryHeatmapSvg(rows) {
    if (!rows || rows.length < 4) return '';
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const buckets = [['Night', 0, 5], ['AM', 6, 11], ['Mid', 12, 17], ['PM', 18, 23]];
    const sums = {}; const counts = {};
    for (const r of rows) {
      const m = String(r.run_at_pt || '').match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):/);
      if (!m) continue;
      const d = ptWallToDate(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]));
      const wd = getPtParts(d).weekday;
      const hr = Number(m[4]);
      const bIdx = buckets.findIndex((b) => hr >= b[1] && hr <= b[2]);
      if (bIdx < 0) continue;
      const k = `${wd}|${bIdx}`;
      sums[k] = (sums[k] || 0) + (Number(r.now_risk_pct) || 0);
      counts[k] = (counts[k] || 0) + 1;
    }
    const cw = 36; const ch = 15; const ml = 40; const mt = 14;
    const W = ml + days.length * cw + 6; const H = mt + buckets.length * ch + 4;
    const cellCol = (avg) => avg == null ? 'var(--soft)' : avg >= 70 ? '#a82820' : avg >= 45 ? '#cf5e17' : avg >= 23 ? '#c99714' : '#2d7a4f';
    const p = [`<rect width="${W}" height="${H}" fill="var(--svg-bg)"/>`];
    days.forEach((d, di) => p.push(`<text x="${ml + di * cw + cw / 2}" y="10" font-size="8" fill="var(--svg-muted)" text-anchor="middle" font-family="Menlo,Consolas,monospace">${d}</text>`));
    buckets.forEach((b, bi) => {
      p.push(`<text x="${ml - 4}" y="${mt + bi * ch + 11}" font-size="8" fill="var(--svg-muted)" text-anchor="end" font-family="Menlo,Consolas,monospace">${b[0]}</text>`);
      days.forEach((d, di) => {
        const k = `${d}|${bi}`;
        const avg = counts[k] ? Math.round(sums[k] / counts[k]) : null;
        p.push(`<rect x="${ml + di * cw + 1}" y="${mt + bi * ch + 1}" width="${cw - 2}" height="${ch - 2}" fill="${cellCol(avg)}" opacity="${avg == null ? 0.6 : 0.86}"><title>${d} ${b[0]}: ${avg == null ? 'no data' : `${avg}% avg risk (n=${counts[k]})`}</title></rect>`);
        if (avg != null) p.push(`<text x="${ml + di * cw + cw / 2}" y="${mt + bi * ch + 10.5}" font-size="7.5" fill="#fff" text-anchor="middle" font-family="Menlo,Consolas,monospace">${avg}%</text>`);
      });
    });
    return `<svg viewBox="0 0 ${W} ${H}" style="max-width:340px" role="img" aria-label="Average risk by day and time of day">${p.join('')}</svg>`;
  }

  function buildConditionCallouts(row, bundle, vehicle) {
    const out = [];
    const rt = bundle.route;
    const p = bundle.pass;
    // 1. Freezing level / snow line (only if pass has elevation and precip or low freezing level)
    if (rt.passElevationFt && row.passFreezingLevelFt != null) {
      const fl = row.passFreezingLevelFt;
      const snowLine = Math.max(0, fl - 600);
      const passWp = row.waypoints.find((w) => w.isPass);
      const hasPrecip = passWp && passWp.wx && (passWp.wx.precipIn >= 0.01 || passWp.wx.snowIn >= 0.005);
      if (hasPrecip || snowLine <= rt.passElevationFt + 400) {
        const state = snowLine <= rt.passElevationFt - 300 ? 'snow' : snowLine <= rt.passElevationFt + 300 ? 'rain/snow mix' : 'rain';
        if (hasPrecip) {
          out.push({ cls: state === 'snow' ? 'callout-bad' : 'callout-warn', text: `Snow line ~${snowLine.toLocaleString()} ft (frz ${fl.toLocaleString()} ft) vs. pass ${rt.passElevationFt.toLocaleString()} ft — ${state}` });
        } else if (fl <= rt.passElevationFt + 200) {
          out.push({ cls: 'callout-warn', text: `Freezing level ~${fl.toLocaleString()} ft (below/near pass ${rt.passElevationFt.toLocaleString()} ft) — watch for black ice` });
        }
      }
    }
    // 2. WA chain-law reminder (only when traction/chains active and near-term)
    if (p && row.hoursFromNow <= 14) {
      const rest = String(rt.reversed ? p.wbRestriction : p.ebRestriction || '');
      if (/chains|traction tires required/i.test(rest)) {
        const awdNote = isAwdVehicle(vehicle)
          ? 'WA law: AWD/4WD w/ traction tires is usually exempt from chaining up, but must still carry chains in the vehicle.'
          : 'WA law: chains/traction gear required on drive axle for 2WD.';
        out.push({ cls: /chains/i.test(rest) ? 'callout-avoid' : 'callout-warn', text: awdNote });
      }
    }
    // 3. Wind gusts >= 35 mph
    let maxGust = 0; let gustWhere = '';
    let minVis = 99; let visWhere = '';
    for (const w of row.waypoints) {
      if (!w.wx) continue;
      if (w.wx.gustMph > maxGust) { maxGust = w.wx.gustMph; gustWhere = w.name; }
      if (w.wx.visMi < minVis) { minVis = w.wx.visMi; visWhere = w.name; }
    }
    if (maxGust >= 35) {
      out.push({ cls: maxGust >= 45 ? 'callout-bad' : 'callout-warn', text: `High gusts ~${Math.round(maxGust)} mph near ${gustWhere}` });
    }
    // 4. Low visibility / fog < 2 mi
    if (minVis < 2) {
      out.push({ cls: minVis < 1 ? 'callout-bad' : 'callout-warn', text: `Low visibility ~${minVis.toFixed(1)} mi near ${visWhere}` });
    }
    // 5. Wildfire smoke / AQI >= 101 (USG or worse; ignore routine Moderate air)
    if (row.maxAqi != null && row.maxAqi >= 101) {
      const lvl = row.maxAqi >= 200 ? 'Very Unhealthy' : row.maxAqi >= 150 ? 'Unhealthy' : 'Unhealthy for Sensitive Groups';
      const cls = row.maxAqi >= 150 ? 'callout-avoid' : 'callout-bad';
      out.push({ cls, text: `Smoke / air quality: ${lvl} (AQI ${row.maxAqi}${row.maxPm25 != null ? `, PM2.5 ${row.maxPm25}` : ''}) near ${row.aqiWhere}` });
    }
    // 6. Sun glare
    if (row.daylight && row.daylight.glareNote) {
      out.push({ cls: 'callout', text: row.daylight.glareNote });
    }
    return out;
  }

  function buildMapsLinks(route) {
    const o = encodeURIComponent(route.origin);
    const d = encodeURIComponent(route.destination);
    let gWay = '';
    if (route.isSeaGeg && route.id === 'us2') gWay = '&waypoints=' + encodeURIComponent('Stevens Pass, WA');
    else if (route.isSeaGeg && route.id === 'i84') gWay = '&waypoints=' + encodeURIComponent('Hood River, OR');
    return {
      google: `https://www.google.com/maps/dir/?api=1&origin=${o}&destination=${d}${gWay}&travelmode=driving`,
      apple: `https://maps.apple.com/?saddr=${o}&daddr=${d}&dirflg=d`,
    };
  }

  function buildShareText(row, bundle, state) {
    const rt = bundle.route;
    const e = row.energy;
    const dur = formatDuration(row.totalMin + e.chargeMin);
    const cost = formatMoney(row.gasCostOneWay * state.tripMult);
    const suf = state.tripMult === 2 ? ' RT' : '';
    const line1 = `${rt.pairLabel} (${rt.shortLabel}) · leave ${row.dayShort} ${row.departLabel} → arr ~${row.arriveLabel}`;
    const line2 = `${row.status} (${row.risk}% risk) · ${dur}${e.chargeMin ? ` incl. ${e.chargeMin}m charge` : ''} · ${e.isEv ? 'charge' : 'gas'} ~${cost}${suf}`;
    const line3 = `Pass @ ETA: ${row.passSummary}` + (bundle.pass ? ` · ${(rt.reversed ? bundle.pass.wbRestriction : bundle.pass.ebRestriction).split(',')[0]}` : '');
    return `${line1}\n${line2}\n${line3}`;
  }

  function parseDepartParam(raw, report) {
    if (!raw || !report || !Array.isArray(report.rows) || !report.rows.length) return null;
    const s = String(raw).trim().toLowerCase();
    if (!s) return null;
    const rows = report.rows;
    const future = rows.filter((r) => !r.isPast);
    if (s === 'now') return (report.nowRow || future[0] || rows[0]).hourKey;
    if (s === 'best') return (report.bestOverall || report.nowRow || future[0] || rows[0]).hourKey;
    const rel = s.match(/^\+?(\d{1,2})h$/);
    if (rel) {
      const off = clamp(Number(rel[1]), 0, Math.max(0, future.length - 1));
      return future[off] ? future[off].hourKey : null;
    }
    const iso = s.match(/^(\d{4}-\d{2}-\d{2})[t _](\d{1,2})(?::(\d{2}))?$/);
    if (iso) {
      const key = `${iso[1]}T${pad2(clamp(Number(iso[2]), 0, 23))}:00`;
      const hit = rows.find((r) => r.hourKey === key);
      return hit ? hit.hourKey : null;
    }
    const hm = s.match(/^(?:(today|tmrw|tomorrow|day\d{1,2})[\s\-_]+)??(\d{1,2})(?::(\d{2}))?(am?|pm?)?$/);
    if (hm) {
      const dayTok = hm[1] || '';
      let hr = Number(hm[2]);
      const ap = hm[4] || '';
      if (ap) {
        if (hr < 1 || hr > 12) return null;
        if (ap.startsWith('p') && hr !== 12) hr += 12;
        if (ap.startsWith('a') && hr === 12) hr = 0;
      } else if (hr > 23) {
        return null;
      }
      if (dayTok) {
        const dk = dayTok === 'tmrw' ? 'tomorrow' : dayTok;
        const hit = rows.find((r) => r.dayKey === dk && r.hour === hr);
        return hit ? hit.hourKey : null;
      }
      // Bare time (e.g. 4pm / 16:00): prefer today if not past, else tomorrow, else today's exact hour
      const todayHit = rows.find((r) => r.dayKey === 'today' && r.hour === hr);
      if (todayHit && !todayHit.isPast) return todayHit.hourKey;
      const tmrwHit = rows.find((r) => r.dayKey === 'tomorrow' && r.hour === hr);
      if (tmrwHit) return tmrwHit.hourKey;
      return todayHit ? todayHit.hourKey : null;
    }
    return null;
  }

  function isDarkOutside(now, report) {
    const ref = now || new Date();
    const dl = report && report.nowRow && report.nowRow.daylight;
    if (dl && dl.sunriseMs != null && dl.sunsetMs != null) {
      const ms = ref.getTime();
      return ms < dl.sunriseMs || ms >= dl.sunsetMs;
    }
    const hr = getPtParts(ref, CONFIG.timezone).hour;
    return hr < 7 || hr >= 20;
  }

  function evChargerUrl(city, state) {
    return `https://www.google.com/maps/search/${encodeURIComponent(`EV fast charger near ${city}, ${state}`)}`;
  }

  // ---------------------------------------------------------------------------
  // Browser UI (4-tab utility: Trip view / Explore 3 days / Details / Historical)
  // ---------------------------------------------------------------------------

  function initBrowser() {
    const $ = (id) => document.getElementById(id);
    const KEY_STORAGE = 'go_spokane_keys_v1';
    const PREF_STORAGE = 'go_spokane_prefs_v1';
    let epaCatalog = null;
    let epaCatalogChecked = false;
    let showDetoursManual = false;
    let activeTab = 'plan';
    let pendingDepartParam = null;

    const state = {
      origin: CONFIG.defaultOrigin,
      dest: CONFIG.defaultDestination,
      corridorId: CONFIG.defaultCorridorId,
      vehicle: getVehicleById(CONFIG.defaultVehicleId),
      mpg: getVehicleById(CONFIG.defaultVehicleId).defaultMpg,
      gasSource: 'wa',
      gasPrice: CONFIG.gasFallback.wa,
      tripMult: 1,
      riders: 1,
      selectedHourKey: null,
      whenMode: 'depart',
      includeWear: false,
      mapLayers: { alerts: true, gas: false, rest: false },
      dayFilter: 'all',
      daysWindow: 3,
      exploreView: (typeof window !== 'undefined' && window.innerWidth <= 760) ? 'table' : 'both',
      step: 2,
      showPast: false,
      expandedHourKey: null,
      bundle: null,
      report: null,
    };

    let camAutoTimer = null;
    const loadStore = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch { return {}; } };
    const saveStore = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

    // Theme: 'auto' (default, follows actual corridor sunrise/sunset), or manual 'light' / 'dark'
    const THEME_KEY = 'go_spokane_theme_v1';
    let themePref = (() => {
      try {
        const v = localStorage.getItem(THEME_KEY);
        return v === 'dark' || v === 'light' ? v : 'auto';
      } catch { return 'auto'; }
    })();
    function applyTheme() {
      const now = new Date();
      const darkOut = isDarkOutside(now, state.report);
      const effective = themePref === 'auto' ? (darkOut ? 'dark' : 'light') : themePref;
      document.documentElement.setAttribute('data-theme', effective);
      const btn = $('toggle-theme');
      if (!btn) return;
      const dl = state.report && state.report.nowRow && state.report.nowRow.daylight;
      if (themePref === 'auto') {
        btn.textContent = `[auto: ${effective}]`;
        const nextHint = dl && dl.sunriseStr && dl.sunsetStr
          ? (darkOut ? `flips light at sunrise (~${dl.sunriseStr} PT)` : `flips dark at sunset (~${dl.sunsetStr} PT)`)
          : 'follows daylight outside';
        btn.title = `Theme follows real daylight (${nextHint}). Click to force ${effective === 'dark' ? 'light' : 'dark'}.`;
      } else {
        btn.textContent = `[${effective}]`;
        btn.title = `Manual ${effective} mode. Click to switch back to ${effective === (darkOut ? 'dark' : 'light') ? (effective === 'dark' ? 'light' : 'dark') : 'auto (sun)'}.`;
      }
    }
    applyTheme();

    function populateVehicleSelect() {
      const sel = $('vehicle-select');
      const opts = CONFIG.vehicles.map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.label)}</option>`);
      if (!CONFIG.vehicles.some((v) => v.id === state.vehicle.id)) {
        opts.unshift(`<option value="${escapeHtml(state.vehicle.id)}">${escapeHtml(state.vehicle.label)}</option>`);
      }
      sel.innerHTML = opts.join('');
      sel.value = state.vehicle.id;
    }

    function syncFuelModeInputs() {
      const isEv = Boolean(state.vehicle && state.vehicle.isEv);
      $('eff-label').textContent = isEv ? 'mi/kWh:' : 'mpg:';
      $('rate-label').textContent = isEv ? 'rate:' : 'gas:';
      $('rate-unit').textContent = isEv ? '$/kWh' : '$/gal';
      $('mpg-input').step = isEv ? '0.1' : '0.5';
      const sel = $('gas-source');
      const wanted = isEv
        ? [['home', 'WA home ($0.12)'], ['fast', 'DC fast ($0.48)'], ['blend', 'blend ($0.30)'], ['custom', 'custom']]
        : [['wa', 'WA avg'], ['seattle', 'Seattle'], ['custom', 'custom']];
      const curMode = sel.dataset.mode;
      if (curMode !== (isEv ? 'ev' : 'gas')) {
        sel.dataset.mode = isEv ? 'ev' : 'gas';
        sel.innerHTML = wanted.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
        if (!wanted.some(([v]) => v === state.gasSource)) state.gasSource = isEv ? 'home' : 'wa';
      }
      sel.value = state.gasSource;
    }

    function syncRateFromBundle() {
      const isEv = Boolean(state.vehicle && state.vehicle.isEv);
      if (isEv) {
        const er = CONFIG.evRates || { home: 0.12, fast: 0.48, blend: 0.3 };
        if (state.gasSource === 'home') state.gasPrice = er.home;
        else if (state.gasSource === 'fast') state.gasPrice = er.fast;
        else if (state.gasSource === 'blend') state.gasPrice = er.blend;
      } else {
        const g = (state.bundle && isValidGasObj(state.bundle.gas)) ? state.bundle.gas : CONFIG.gasFallback;
        if (state.gasSource === 'wa') state.gasPrice = Number(g.wa);
        else if (state.gasSource === 'seattle') state.gasPrice = Number(g.seattle);
      }
      if (!Number.isFinite(Number(state.gasPrice)) || Number(state.gasPrice) <= 0) {
        state.gasPrice = isEv ? CONFIG.evRates.home : CONFIG.gasFallback.wa;
      }
      $('gas-input').value = Number(state.gasPrice).toFixed(2);
    }

    $('cities-list').innerHTML = CONFIG.knownCities.map((c) => `<option value="${escapeHtml(c.label)}"></option>`).join('');

    const prefs = loadStore(PREF_STORAGE);
    if (prefs.origin) state.origin = prefs.origin;
    if (prefs.dest) state.dest = prefs.dest;
    if (prefs.corridorId && CONFIG.corridors[prefs.corridorId]) state.corridorId = prefs.corridorId;
    if (prefs.customVehicle && prefs.customVehicle.id) state.vehicle = prefs.customVehicle;
    else if (prefs.vehicleId) state.vehicle = getVehicleById(prefs.vehicleId);
    state.mpg = Number(prefs.mpg) > 0 ? Number(prefs.mpg) : state.vehicle.defaultMpg;
    if (prefs.gasSource) state.gasSource = prefs.gasSource;
    if (prefs.gasSource === 'custom' && Number(prefs.gasPrice) > 0) state.gasPrice = Number(prefs.gasPrice);
    if (prefs.riders >= 1 && prefs.riders <= 8) state.riders = Number(prefs.riders);

    try {
      const sp = new URLSearchParams(location.search);
      if (sp.get('from')) state.origin = sp.get('from');
      if (sp.get('to')) state.dest = sp.get('to');
      if (sp.get('via') && CONFIG.corridors[sp.get('via')]) state.corridorId = sp.get('via');
      const dp = sp.get('depart') || sp.get('leave') || sp.get('at');
      if (dp) pendingDepartParam = dp.trim();
      const tab = sp.get('tab');
      if (tab && ['plan', 'explore', 'details', 'history'].includes(tab)) activeTab = tab;
    } catch {}

    $('origin-input').value = state.origin;
    $('dest-input').value = state.dest;
    $('corridor-select').value = state.corridorId;
    populateVehicleSelect();
    syncFuelModeInputs();
    syncRateFromBundle();
    $('mpg-input').value = state.mpg;
    $('riders-input').value = state.riders;

    const keys = loadStore(KEY_STORAGE);
    $('key-tomtom').value = keys.tomtom || '';
    $('key-eia').value = keys.eia || '';
    $('key-epa-proxy').value = keys.epaProxy || '';

    function savePrefs() {
      saveStore(PREF_STORAGE, {
        origin: state.origin, dest: state.dest, corridorId: state.corridorId,
        vehicleId: state.vehicle.id,
        customVehicle: CONFIG.vehicles.some((v) => v.id === state.vehicle.id) ? null : state.vehicle,
        mpg: state.mpg, gasSource: state.gasSource, gasPrice: state.gasPrice, riders: state.riders,
      });
    }

    function syncUrl() {
      try {
        const sp = new URLSearchParams();
        if (state.origin !== CONFIG.defaultOrigin) sp.set('from', state.origin);
        if (state.dest !== CONFIG.defaultDestination) sp.set('to', state.dest);
        if (state.corridorId !== CONFIG.defaultCorridorId) sp.set('via', state.corridorId);
        if (state.report && state.selectedHourKey && (!state.report.nowRow || state.selectedHourKey !== state.report.nowRow.hourKey)) {
          sp.set('depart', state.selectedHourKey.slice(0, 13));
        }
        const q = sp.toString();
        history.replaceState(null, '', q ? `${location.pathname}?${q}` : location.pathname);
      } catch {}
    }

    function syncCorridorVisibility() {
      $('corridor-wrap').style.display = isSeattleSpokanePair($('origin-input').value, $('dest-input').value) ? '' : 'none';
    }
    syncCorridorVisibility();

    const updateClock = () => {
      $('clock-pt').textContent = formatPtIso(new Date());
      if (themePref === 'auto') applyTheme();
    };
    updateClock();
    setInterval(updateClock, 30000);

    function setTab(name) {
      activeTab = name;
      document.querySelectorAll('nav.tabs button.tab').forEach((b) => {
        const on = b.dataset.tab === name;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      document.querySelectorAll('.tab-pane').forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
      $('when-wrap').style.display = name === 'plan' ? '' : 'none';
    }

    function getSelectedRow() {
      if (!state.report) return null;
      return state.report.rows.find((r) => r.hourKey === state.selectedHourKey && !r.isPast) ||
        state.report.nowRow;
    }

    function populateDepartSelect() {
      const r = state.report; if (!r) return;
      const sel = $('depart-select');
      const groups = new Map();
      const future = r.rows.filter((x) => !x.isPast);
      const isArrive = state.whenMode === 'arrive';
      for (const row of future) {
        if (!groups.has(row.dayKey)) groups.set(row.dayKey, { label: formatDayHeading(row.departDate, CONFIG.timezone, row.dayLabel), items: [] });
        groups.get(row.dayKey).items.push(row);
      }
      if (!isArrive) {
        if (pendingDepartParam) {
          const resolved = parseDepartParam(pendingDepartParam, r);
          if (resolved) state.selectedHourKey = resolved;
          pendingDepartParam = null;
        }
        sel.innerHTML = [...groups.values()].map((g) =>
          `<optgroup label="${escapeHtml(g.label)}">` +
          g.items.map((x) => `<option value="${escapeHtml(x.hourKey)}">${escapeHtml(`${x.dayShort} ${x.departLabel}${x.isCurrentHour ? ' (now)' : ''}${x.isBest ? ' ★' : ''}`)}</option>`).join('') +
          '</optgroup>'
        ).join('');
        const chosen = getSelectedRow();
        if (chosen) { state.selectedHourKey = chosen.hourKey; sel.value = chosen.hourKey; }
      } else {
        // Populate target arrival hours based on future departures' arrival times
        const cur = getSelectedRow() || r.nowRow;
        const avgDurMs = ((cur.totalMin || 260) + (cur.energy ? cur.energy.chargeMin : 0)) * 60000;
        const seen = new Set();
        const opts = [];
        for (const row of future) {
          const target = addMinutes(row.departDate, Math.round(avgDurMs / 60000));
          const tp = getPtParts(addMinutes(target, 30));
          if (seen.has(tp.hourKey)) continue;
          seen.add(tp.hourKey);
          const dayLbl = tp.dateKey === r.nowRow.dateKey ? 'Today' : tp.weekday;
          opts.push({ hk: tp.hourKey, depHk: row.hourKey, label: `${dayLbl} ${formatHourShort(tp.hour)}` });
        }
        sel.innerHTML = opts.map((o) => `<option value="${escapeHtml(o.hk)}">${escapeHtml(o.label)}</option>`).join('');
        if (opts.length) sel.value = opts[0].hk;
      }
    }

    function applyWhenSelection() {
      const r = state.report; if (!r) return;
      const val = $('depart-select').value;
      if (state.whenMode === 'depart') {
        state.selectedHourKey = val;
      } else if (val) {
        const [dp, tp] = val.split('T');
        const [yy, mm, dd] = dp.split('-').map(Number);
        const targetMs = ptWallToDate(yy, mm, dd, Number(tp.slice(0, 2))).getTime();
        const future = r.rows.filter((x) => !x.isPast);
        const fitting = future.filter((x) => x.arriveDate.getTime() + (x.energy ? x.energy.chargeMin * 60000 : 0) <= targetMs + 15 * 60000);
        const pick = fitting.length ? fitting[fitting.length - 1] : future[0];
        if (pick) state.selectedHourKey = pick.hourKey;
      }
    }

    function renderSummaryStrip() {
      const b = state.bundle;
      const via = b ? b.route.shortLabel : (CONFIG.corridors[state.corridorId] || CONFIG.corridors.i90).shortLabel;
      const isEv = Boolean(state.vehicle.isEv);
      const effStr = `${state.mpg} ${isEv ? 'mi/kWh' : 'mpg'}`;
      const rateStr = `$${Number(state.gasPrice).toFixed(2)}/${isEv ? 'kWh' : 'gal'}`;
      const tripStr = state.tripMult === 2 ? 'round-trip' : 'one-way';
      const riderStr = `${state.riders} rider${state.riders > 1 ? 's' : ''}`;
      $('settings-summary').textContent = `via ${via} · ${state.vehicle.shortLabel} (${effStr}) · ${rateStr} · ${riderStr} · ${tripStr}`;
    }

    function renderSourcePills() {
      const b = state.bundle;
      const items = [
        ['wsdot', b.status['wsdot-pass'] === 'ok' && b.status['wsdot-alerts'] === 'ok' ? 'ok' : b.status['wsdot-pass']],
        ['nws', b.status.nws], ['meteo', b.status.meteo], ['nwac', b.status.nwac],
        ['eia', b.gas && b.gas.live ? (b.gas.usedDemoKey ? 'demo' : 'ok') : 'fallback'],
        ['traffic', b.status.traffic],
      ];
      if (b.route.isSeaGeg) items.push(['amtrak', b.status.amtrak === 'ok' ? 'ok' : 'err']);
      $('source-pills').innerHTML = items.map(([name, st]) => {
        const cls = ['ok', 'tomtom', 'tomtom-cache', 'wsdot+model'].includes(st) ? 'src-ok'
          : ['modeled', 'demo', 'fallback'].includes(st) ? 'src-warn' : 'src-err';
        return `<span class="${cls}" title="${escapeHtml(`${name}: ${st}`)}">${escapeHtml(name)}:${escapeHtml(String(st).startsWith('err') ? 'err' : st)}</span>`;
      }).join('');
    }

    function renderDetours() {
      const b = state.bundle; const box = $('detour-box');
      if (!b.route.isSeaGeg) { box.hidden = true; $('toggle-detours').style.display = 'none'; return []; }
      $('toggle-detours').style.display = '';
      const row = getSelectedRow();
      const detours = buildDetourSummaries(b, {
        vehicle: state.vehicle, mpg: state.mpg, gasPrice: state.gasPrice, avgTempF: row ? row.avgTempF : null,
      });
      const active = detours.find((d) => d.isActive);
      const urgent = Boolean(active && (active.stateTag === 'CLOSED' || active.stateTag === 'AVOID'));
      box.classList.toggle('urgent', urgent);
      if (!urgent && !showDetoursManual) { box.hidden = true; return detours; }
      box.hidden = false;
      box.innerHTML = `
        <div class="panel-title">
          <span>${urgent ? `Active alert — Alternate ${escapeHtml(b.route.pairLabel)} detours` : `Compare ${escapeHtml(b.route.pairLabel)} corridors`}</span>
          <button type="button" class="linkbtn" id="close-detours">[hide]</button>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>corridor</th><th>pass</th><th class="hide-sm">condition</th><th class="r">dist</th><th class="r">base</th><th class="r">vs I-90</th><th class="r">1-way</th><th></th></tr></thead>
          <tbody>${detours.map((d) => `<tr${d.isActive ? ' style="background:var(--pine-soft);font-weight:600"' : ''}>` +
            `<td>${escapeHtml(d.shortLabel)}${d.isActive ? ' (active)' : ''}</td>` +
            `<td><span class="tag tag-${escapeHtml(d.stateTag)}">${escapeHtml(d.stateTag)}</span></td>` +
            `<td class="hide-sm">${escapeHtml(d.restriction)}</td>` +
            `<td class="num r">${d.distanceMiles}m</td>` +
            `<td class="num r">${escapeHtml(formatDuration(d.baselineMinutes))}</td>` +
            `<td class="num r muted">${d.id === 'i90' ? '—' : `${formatDelta(d.deltaMin)}, +${formatMoney(d.deltaGas)}`}</td>` +
            `<td class="num r">${escapeHtml(formatMoney(d.gasOneWay))}</td>` +
            `<td>${d.isActive ? '' : `<button type="button" class="linkbtn" data-sw="${escapeHtml(d.id)}">[use]</button>`}</td></tr>`).join('')}</tbody>
        </table></div>`;
      $('close-detours').addEventListener('click', () => { showDetoursManual = false; box.hidden = true; });
      box.querySelectorAll('[data-sw]').forEach((btn) => btn.addEventListener('click', () => {
        state.corridorId = btn.dataset.sw; $('corridor-select').value = state.corridorId;
        savePrefs(); syncUrl(); refresh(true);
      }));
      return detours;
    }

    function renderPlanTab(detours) {
      const b = state.bundle; const rt = b.route; const row = getSelectedRow();
      if (!row) return;
      const e = row.energy;
      const mult = state.tripMult; const suf = mult === 2 ? ' RT' : '';
      const totalCost = row.gasCostOneWay * mult;
      const driveWithCharge = row.totalMin + e.chargeMin;
      const arrFinal = getPtParts(addMinutes(row.departDate, driveWithCharge));

    $('kpi-grid').innerHTML = `
        <div class="kpi">
          <div class="kpi-label">status (${escapeHtml(row.dayShort)} ${escapeHtml(row.departLabel)})</div>
          <div class="kpi-val"><span class="tag tag-${escapeHtml(row.status)}">${escapeHtml(row.status)}</span> <span style="font-size:13.5px">${row.risk}%</span></div>
          <div class="kpi-sub">${escapeHtml(row.reasons.length ? row.reasons.slice(0, 2).join(' · ') : 'no major hazards')}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">${e.stops && e.isEv ? 'total (w/ charge)' : 'drive time'}</div>
          <div class="kpi-val">${escapeHtml(formatDuration(driveWithCharge))} <span class="muted" style="font-size:11px;font-weight:400">${escapeHtml(formatDelta(row.delayMin))}</span></div>
          <div class="kpi-sub">arr ~<span class="num">${escapeHtml(formatHourShort(arrFinal.hour, arrFinal.minute))}</span>${e.chargeMin ? ` · incl. ${e.chargeMin}m charge` : ` · ${escapeHtml(row.trafficLabel)}`}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">est. ${e.isEv ? 'charging' : 'gas'}${suf}</div>
          <div class="kpi-val">${escapeHtml(formatMoney(totalCost, e.isEv && totalCost < 20 ? 2 : 0))}${state.riders > 1 ? ` <span class="muted" style="font-size:10.5px;font-weight:400">${formatMoney(totalCost / state.riders)}/ea</span>` : ''}</div>
          <div class="kpi-sub">${e.units.toFixed(1)} ${e.capUnit}/way · ${e.stops === 0 ? `no stop needed` : `${e.stops} stop${e.stops > 1 ? 's' : ''}/way`}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">${rt.id === 'i84' ? 'gorge @ eta' : 'pass @ eta'}</div>
          <div class="kpi-val" style="font-size:13.5px">${escapeHtml(row.passSummary)}</div>
          <div class="kpi-sub">${b.pass ? escapeHtml((rt.reversed ? b.pass.wbRestriction : b.pass.ebRestriction).split(',')[0]) : (b.nwac ? `NWAC: ${escapeHtml(b.nwac.danger)}` : 'no WSDOT pass')}</div>
        </div>`;

      // Only-if-relevant conditional callouts (snow line, chains, wind, fog, smoke, glare)
      const callouts = buildConditionCallouts(row, b, state.vehicle);
      const cBox = $('callouts-box');
      if (callouts.length) {
        cBox.hidden = false;
        cBox.innerHTML = callouts.map((c) => `<div class="callout ${escapeHtml(c.cls)}">${escapeHtml(c.text)}</div>`).join('');
      } else {
        cBox.hidden = true;
      }

      // External maps links
      const links = buildMapsLinks(rt);
      $('link-gmaps').href = safeUrl(links.google);
      $('link-amaps').href = safeUrl(links.apple);

      // Map (per-segment speed-colored + toggleable layers)
      $('map-svg').innerHTML = renderMapSvg(b, row, detours, state.mapLayers);
      $('map-note').innerHTML = `<span><i class="swatch" style="background:#2d7a4f;height:2px"></i>&ge;55</span>` +
        `<span><i class="swatch" style="background:#c99714;height:2px"></i>42–54</span>` +
        `<span><i class="swatch" style="background:#cf5e17;height:2px"></i>&lt;42 mph</span>` +
        `<span>▲ pass</span><span>● alert (hover dots${rt.isSeaGeg ? '; click dashed detour' : ''})</span>`;
      $('map-svg').querySelectorAll('[data-map-corridor]').forEach((g) => g.addEventListener('click', () => {
        state.corridorId = g.dataset.mapCorridor; $('corridor-select').value = state.corridorId;
        savePrefs(); syncUrl(); refresh(true);
      }));

      // Trip overview plots (elevation/temp/daylight & leg pace bars)
      $('trip-profile-svg').innerHTML = renderTripProfileSvg(row, rt);
      $('trip-legs-svg').innerHTML = renderTripLegsSvg(row, rt);
      const dl = row.daylight;
      $('daylight-line').textContent = dl && dl.sunriseStr
        ? `${formatDuration(dl.dayMin)} daylight · ${formatDuration(dl.darkMin)} dark · sun ${dl.sunriseStr}–${dl.sunsetStr}`
        : '';

      // Waypoints for chosen departure
      const dp = getPtParts(row.departDate);
      $('plan-wp-title').textContent = `Waypoints — leaving ${row.dayShort} ${dp.month}/${dp.day} ${row.departLabel}`;
      $('plan-delay-line').textContent = `base ${row.baseMin}m + traffic ${row.trafficMin}m + wx ${row.weatherMin}m + pass ${row.passMin}m + alerts ${row.incidentMin}m`;
      $('plan-wp-body').innerHTML = row.waypoints.map((wp) => {
        const wx = wp.wx;
        return `<tr${wp.isPass ? ' style="background:var(--pine-soft)"' : ''}>` +
          `<td><strong>${escapeHtml(wp.name)}</strong>${wp.isPass ? ' ▲' : ''}</td>` +
          `<td class="num">~${escapeHtml(wp.etaLabel)}</td>` +
          `<td class="num r">${wx && wx.tempF != null ? `${Math.round(wx.tempF)}°F` : '—'}</td>` +
          `<td>${wx ? escapeHtml(wmoLabel(wx.code)) : '—'}</td>` +
          `<td class="num r">${wx ? (wx.snowIn > 0 ? `<strong style="color:var(--snow)">${wx.snowIn.toFixed(2)}" snow</strong>` : wx.precipIn > 0 ? `${wx.precipIn.toFixed(2)}" rain` : '—') : '—'}</td>` +
          `<td class="num r hide-sm">${wx ? `${Math.round(wx.gustMph)} mph` : '—'}</td>` +
          `<td class="num r hide-sm">${wx ? `${wx.visMi.toFixed(1)} mi` : '—'}</td>` +
          `<td class="hide-sm">${wx ? (wx.isDay ? 'day' : 'dark ☾') : '—'}</td></tr>`;
      }).join('');

      // Deep-dive cost & energy card (with simple slim 1-line tank/battery gauge)
      const dist = b.distanceMiles || rt.distanceMiles;
      const usedPct = clamp(Math.round((e.units / e.cap) * 100), 1, 100);
      const gaugeHtml = `<div class="tank-bar" title="${escapeHtml(`${e.units.toFixed(1)} / ${e.cap} ${e.capUnit} (${usedPct}%)`)}"><div class="tank-used${e.isEv ? ' ev' : ''}" style="width:${usedPct}%"></div><div class="tank-res" style="width:${100 - usedPct}%"></div></div>` +
        `<div class="hint" style="display:flex;justify-content:space-between;font-size:11px;margin-top:2px"><span>used: ${e.units.toFixed(1)} ${e.capUnit} (${usedPct}%)</span><span>${e.reserve >= 0 ? `reserve: ~${e.reserve.toFixed(1)} ${e.capUnit}` : `needs ${e.stops} stop${e.stops > 1 ? 's' : ''}`}</span></div>`;
      if (e.isEv) {
        const coldNote = e.coldPenaltyPct > 0 ? ` (${e.baseEff} rated − ${e.coldPenaltyPct}% cold @ avg ${Math.round(row.avgTempF)}°F)` : '';
        $('trip-cost-card').innerHTML = `
          <div class="panel-title"><span>EV energy &amp; cost breakdown</span><span class="panel-tools num">est. range ~${Math.round(e.rangeMi)} mi (${e.cap} kWh)</span></div>
          <div class="hint">
            <strong style="color:var(--ink)">One-way:</strong> ${dist.toFixed(1)} mi ÷ ${e.effectiveEff} mi/kWh${escapeHtml(coldNote)} = <strong>${e.units.toFixed(1)} kWh</strong>
            × $${Number(state.gasPrice).toFixed(2)}/kWh = <strong>$${e.cost.toFixed(2)}</strong>
            ${e.fastKwh > 0 ? ` · realistic split (${e.homeKwh.toFixed(0)} kWh home @ $${CONFIG.evRates.home.toFixed(2)} + ${e.fastKwh.toFixed(0)} kWh DC fast @ $${CONFIG.evRates.fast.toFixed(2)}): <strong>$${e.realisticSplitCost.toFixed(2)}</strong>` : ' · completes on a single ~90%→10% charge!'}
            ${e.stops > 0 ? ` · <strong>${e.stops} DC fast stop</strong> (~${e.chargeMin}m)` : ''}
            ${mult === 2 ? ` · <strong>Round-trip:</strong> $${(e.cost * 2).toFixed(2)}` : ''}
            ${state.riders > 1 ? ` · <strong>Per rider:</strong> $${(totalCost / state.riders).toFixed(2)}` : ''}
          </div>${gaugeHtml}`;
      } else {
        $('trip-cost-card').innerHTML = `
          <div class="panel-title"><span>Fuel &amp; cost breakdown</span><span class="panel-tools num">tank range ~${Math.round(e.rangeMi)} mi (${e.cap} gal)</span></div>
          <div class="hint">
            <strong style="color:var(--ink)">One-way:</strong> ${dist.toFixed(1)} mi ÷ ${e.effectiveEff} mpg = <strong>${e.units.toFixed(1)} gal</strong>
            × $${Number(state.gasPrice).toFixed(2)}/gal = <strong>$${e.cost.toFixed(2)}</strong>
            · ${e.reserve >= 0 ? `~${e.reserve.toFixed(1)} gal reserve (${usedPct}% of tank)` : `${e.stops} fuel stop needed`}
            ${mult === 2 ? ` · <strong>Round-trip:</strong> $${(e.cost * 2).toFixed(2)}` : ''}
            ${state.riders > 1 ? ` · <strong>Per rider:</strong> $${(totalCost / state.riders).toFixed(2)}` : ''}
            · <span class="muted">fuel only; excl. wear/parking</span>
          </div>${gaugeHtml}`;
      }

      // Nearby departure windows (-2h, -1h, chosen, +1h, +2h + bestOverall)
      const future = state.report.rows.filter((x) => !x.isPast);
      const idx = future.findIndex((x) => x.hourKey === row.hourKey);
      const pick = [];
      const seen = new Set();
      for (const off of [-2, -1, 0, 1, 2]) {
        const c = future[idx + off];
        if (c && !seen.has(c.hourKey)) { seen.add(c.hourKey); pick.push(c); }
      }
      if (state.report.bestOverall && !seen.has(state.report.bestOverall.hourKey)) {
        pick.push(state.report.bestOverall);
      }
      $('nearby-body').innerHTML = pick.map((x) => {
        const isSel = x.hourKey === row.hourKey;
        const marks = (isSel ? ' ←' : '') + (x.isBest ? ' ★' : '') + (x.passDark ? ' ☾' : '');
        return `<tr class="data-row${isSel ? ' row-selected' : ''}${x.isBest ? ' row-best' : ''}" data-pick-hk="${escapeHtml(x.hourKey)}">` +
          `<td class="num"><strong>${escapeHtml(`${x.dayShort} ${x.departLabel}`)}</strong><span class="muted">${marks}</span></td>` +
          `<td class="num">${escapeHtml(x.arriveLabel)}${x.arriveNextDay ? '+1' : ''}</td>` +
          `<td class="num r">${escapeHtml(formatDuration(x.totalMin))}</td>` +
          `<td><span class="tag tag-${escapeHtml(x.status)}">${escapeHtml(x.status)}</span></td>` +
          `<td class="num r">${x.risk}%</td>` +
          `<td class="num">${escapeHtml(x.passSummary)}</td>` +
          `<td class="muted hide-sm">${escapeHtml(x.trafficLabel)}</td>` +
          `<td class="num r">${escapeHtml(formatMoney(x.gasCostOneWay * mult))}</td></tr>`;
      }).join('');
      $('nearby-body').querySelectorAll('[data-pick-hk]').forEach((tr) => tr.addEventListener('click', () => {
        state.selectedHourKey = tr.dataset.pickHk;
        $('depart-select').value = state.selectedHourKey;
        recomputeAndRender(false);
      }));

      // Drive vs. Fly vs. Amtrak table at bottom of Trip view
      renderCompareInto($('plan-compare-body'), $('plan-compare-note'));

      $('route-header').textContent = `${rt.pairLabel} · ${rt.highway} (${rt.dirCode}) · ${dist.toFixed(0)} mi`;
      document.title = `go-spokane — ${rt.pairLabel} (${row.status})`;
    }

    function getWindowRows() {
      const r = state.report; if (!r) return [];
      return r.rows.filter((x) => x.dayIndex < state.daysWindow);
    }

    function applyExploreView() {
      $('explore-plots-wrap').hidden = state.exploreView === 'table';
      $('explore-table-wrap').hidden = state.exploreView === 'plots';
      document.querySelectorAll('[data-eview]').forEach((b) => b.classList.toggle('active', b.dataset.eview === state.exploreView));
      document.querySelectorAll('[data-days]').forEach((b) => b.classList.toggle('active', Number(b.dataset.days) === state.daysWindow));
      document.querySelectorAll('[data-step]').forEach((b) => b.classList.toggle('active', Number(b.dataset.step) === state.step));
    }

    function renderExploreTab() {
      const r = state.report; const b = state.bundle; if (!r || !b) return;
      applyExploreView();
      const winRows = getWindowRows();
      const sel = getSelectedRow();
      const selHk = sel ? sel.hourKey : null;
      const compact = state.daysWindow >= 7;

      // Day summary strip (1d / 2d / 3d full; 7d = 7-col compact; 10d = 5x2 compact)
      const days = (r.dayMeta || []).slice(0, state.daysWindow);
      const dc = $('day-cards');
      dc.classList.toggle('grid-compact', compact);
      dc.style.gridTemplateColumns = state.daysWindow === 1 ? '1fr'
        : state.daysWindow === 2 ? 'repeat(2, minmax(0, 1fr))'
        : state.daysWindow === 3 ? 'repeat(3, minmax(0, 1fr))'
        : state.daysWindow <= 7 ? `repeat(${days.length}, minmax(0, 1fr))`
        : 'repeat(5, minmax(0, 1fr))';
      dc.innerHTML = days.map((dm) => {
        const subset = r.rows.filter((x) => x.dayKey === dm.dayKey && !x.isPast);
        const heading = compact
          ? (dm.dayIndex === 0 ? `Today ${dm.shortDate}` : `${dm.dayShort.slice(0, 3)} ${dm.shortDate}`)
          : (subset[0] ? formatDayHeading(subset[0].departDate, CONFIG.timezone, subset[0].dayLabel) : dm.dayKey);
        const temps = subset.map((x) => x.passTempF).filter((t) => typeof t === 'number');
        const tRange = temps.length ? `${Math.round(Math.min(...temps))}–${Math.round(Math.max(...temps))}°${compact ? '' : 'F'}` : '—';
        const peakSnow = Math.max(0, ...subset.map((x) => x.passSnowIn || 0));
        const active = state.dayFilter === dm.dayKey;
        const best = dm.best;
        return `<button type="button" class="day-card${active ? ' active' : ''}" data-day-card="${escapeHtml(dm.dayKey)}">` +
          `<div class="day-card-head"><span class="day-card-name">${escapeHtml(heading)}</span>` +
          `${best ? `<span class="tag tag-${escapeHtml(best.status)}">${escapeHtml(best.status)}</span>` : ''}</div>` +
          `<div class="day-card-meta">${best ? (compact ? `best <strong class="num">${escapeHtml(best.departLabel.replace(':00', ''))}</strong> · ${best.risk}%` : `best: <strong class="num">${escapeHtml(best.departLabel)}</strong> (${formatDuration(best.totalMin)}, ${best.risk}%)`) : 'none left'}</div>` +
          `<div class="day-card-meta">${compact ? '' : 'pass '}${escapeHtml(tRange)}${peakSnow > 0.01 ? (compact ? ` · ${peakSnow.toFixed(1)}"/h` : ` · peak snow ${peakSnow.toFixed(2)}"/h`) : (compact ? '' : ' · dry')}</div></button>`;
      }).join('');
      dc.querySelectorAll('[data-day-card]').forEach((btn) => btn.addEventListener('click', () => {
        state.dayFilter = state.dayFilter === btn.dataset.dayCard ? 'all' : btn.dataset.dayCard;
        renderExploreTab();
      }));

      // Confidence note for extended horizons
      const conf = $('explore-conf-note');
      if (conf) {
        if (state.daysWindow >= 10) {
          conf.hidden = false;
          conf.textContent = 'Note: days 4–7 are medium-range (±6–12h timing shifts); days 8–10 are extended / low-confidence trend only. Traffic & pass restrictions beyond 48h are modeled.';
        } else if (state.daysWindow >= 7) {
          conf.hidden = false;
          conf.textContent = 'Note: days 4–7 are medium-range forecasts (timing/snowfall can shift ±6–12h). Traffic & pass restrictions beyond 48h are modeled.';
        } else {
          conf.hidden = true;
        }
      }

      // Plots (scoped to daysWindow and optional dayFilter)
      const chartRows = state.dayFilter === 'all' ? winRows : winRows.filter((x) => x.dayKey === state.dayFilter);
      const spanLbl = state.dayFilter === 'all' ? `${state.daysWindow}d` : '1d';
      $('risk-chart-title').textContent = `Departure risk & drive time (${spanLbl})`;
      $('pass-chart-title').textContent = `${b.route.id === 'i84' ? 'Gorge' : 'Pass'} temp & snowfall (${spanLbl})`;
      $('risk-chart').innerHTML = renderRiskChartSvg(chartRows, selHk);
      $('pass-chart').innerHTML = renderPassChartSvg(chartRows, selHk);

      const bindChartClicks = (container) => {
        container.querySelectorAll('[data-chart-hk]').forEach((el) => el.addEventListener('click', () => {
          const hit = r.rows.find((x) => x.hourKey === el.dataset.chartHk);
          if (!hit) return;
          state.selectedHourKey = hit.hourKey;
          $('depart-select').value = hit.hourKey;
          renderChartReadout(hit);
          $('risk-chart').innerHTML = renderRiskChartSvg(chartRows, hit.hourKey);
          $('pass-chart').innerHTML = renderPassChartSvg(chartRows, hit.hourKey);
          bindChartClicks($('risk-chart'));
          bindChartClicks($('pass-chart'));
        }));
      };
      bindChartClicks($('risk-chart'));
      bindChartClicks($('pass-chart'));
      if (sel) renderChartReadout(sel);

      // Hourly table
      renderHourlyTable();
    }

    function renderChartReadout(row) {
      $('chart-readout').innerHTML = `<span><strong>${escapeHtml(`${row.dayShort} ${row.departLabel}`)}</strong> → <span class="num">${escapeHtml(row.arriveLabel)}</span> · ` +
        `<span class="tag tag-${escapeHtml(row.status)}">${escapeHtml(row.status)}</span> <span class="num">${row.risk}%</span> · ` +
        `<span class="num">${formatDuration(row.totalMin)}</span> (${formatDelta(row.delayMin)}) · pass: <span class="num">${escapeHtml(row.passSummary)}</span> · ${escapeHtml(row.trafficLabel)} · <strong>${formatMoney(row.gasCostOneWay * state.tripMult)}</strong></span>` +
        `<button type="button" class="linkbtn" id="open-in-plan">[open in trip view &rarr;]</button>`;
      $('open-in-plan').addEventListener('click', () => {
        recomputeAndRender(false);
        setTab('plan');
      });
    }

    function renderHourlyTable() {
      const r = state.report; const b = state.bundle; const mult = state.tripMult;
      $('matrix-note').textContent = (b.status.traffic === 'tomtom-cache' ? 'traffic: TomTom predictive (hourly cache, 48h)'
        : b.tomtom ? 'traffic: TomTom live/predictive'
        : b.status.traffic === 'wsdot+model' ? 'traffic: WSDOT snapshot + modeled'
        : 'traffic: modeled') + ' · ★ = best · ☾ = dark pass';
      const visible = getWindowRows().filter((row) =>
        (state.dayFilter === 'all' || row.dayKey === state.dayFilter) &&
        (state.showPast || !row.isPast) &&
        (state.step === 1 || row.hour % state.step === 0 || row.isCurrentHour || row.isBest)
      );
      let lastDay = ''; const chunks = [];
      for (const row of visible) {
        if (row.dayKey !== lastDay) {
          lastDay = row.dayKey;
          chunks.push(`<tr class="day-sep"><td colspan="10">${escapeHtml(formatDayHeading(row.departDate, CONFIG.timezone, row.dayLabel))}</td></tr>`);
        }
        const cls = ['data-row'];
        if (row.isPast) cls.push('row-past');
        if (row.isCurrentHour) cls.push('row-now');
        if (row.isBest) cls.push('row-best');
        if (row.hourKey === state.selectedHourKey) cls.push('row-selected');
        const marks = (row.isBest ? ' ★' : '') + (row.isCurrentHour ? ' ·now' : '') + (row.passDark ? ' ☾' : '');
        chunks.push(`<tr class="${cls.join(' ')}" data-hk="${escapeHtml(row.hourKey)}">` +
          `<td class="num"><strong>${escapeHtml(row.departLabel)}</strong><span class="muted">${marks}</span></td>` +
          `<td class="num">${escapeHtml(row.arriveLabel)}${row.arriveNextDay ? '<span class="muted">+1</span>' : ''}</td>` +
          `<td class="num r">${escapeHtml(formatDuration(row.totalMin))}</td>` +
          `<td class="num r muted hide-sm">${escapeHtml(formatDelta(row.delayMin))}</td>` +
          `<td><span class="tag tag-${escapeHtml(row.status)}">${escapeHtml(row.status)}</span></td>` +
          `<td class="num r">${row.risk}%</td>` +
          `<td class="num">${escapeHtml(row.passSummary)}</td>` +
          `<td class="hide-sm">${escapeHtml(row.corridorSummary)}</td>` +
          `<td class="muted hide-sm">${escapeHtml(row.trafficLabel)}</td>` +
          `<td class="num r">${escapeHtml(formatMoney(row.gasCostOneWay * mult))}</td></tr>`);
        if (state.expandedHourKey === row.hourKey) {
          chunks.push(`<tr class="detail-row"><td colspan="10">` +
            `<div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px">` +
            `<span><strong>Delay:</strong> base ${row.baseMin}m + traffic ${row.trafficMin}m + wx ${row.weatherMin}m + pass ${row.passMin}m + alerts ${row.incidentMin}m = <strong>${row.totalMin}m</strong></span>` +
            `<button type="button" class="linkbtn" data-go-plan="${escapeHtml(row.hourKey)}">[open in trip view &rarr;]</button></div>` +
            `<table class="wp-table"><thead><tr><th>waypoint</th><th>eta</th><th>temp</th><th>sky</th><th>snow/precip</th><th class="hide-sm">gusts</th><th class="hide-sm">vis</th></tr></thead><tbody>` +
            row.waypoints.map((wp) => {
              const wx = wp.wx;
              return `<tr><td><strong>${escapeHtml(wp.name)}</strong>${wp.isPass ? ' ▲' : ''}</td><td class="num">~${escapeHtml(wp.etaLabel)}</td><td class="num">${wx && wx.tempF != null ? `${Math.round(wx.tempF)}°F` : '—'}</td><td>${wx ? escapeHtml(wmoLabel(wx.code)) : '—'}</td><td class="num">${wx ? `${wx.snowIn.toFixed(2)}" / ${wx.precipIn.toFixed(2)}"` : '—'}</td><td class="num hide-sm">${wx ? `${Math.round(wx.gustMph)} mph` : '—'}</td><td class="num hide-sm">${wx ? `${wx.visMi.toFixed(1)} mi` : '—'}</td></tr>`;
            }).join('') + '</tbody></table></td></tr>');
        }
      }
      $('hourly-body').innerHTML = chunks.join('') || '<tr><td colspan="10" class="muted">No rows match filter.</td></tr>';
      $('hourly-body').querySelectorAll('[data-go-plan]').forEach((btn) => btn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.selectedHourKey = btn.dataset.goPlan;
        $('depart-select').value = state.selectedHourKey;
        recomputeAndRender(false);
        setTab('plan');
      }));
    }

    function renderPassAndAlerts() {
      const b = state.bundle; const rt = b.route; const p = b.pass; const s = b.summit; const row = getSelectedRow();
      const elevStr = rt.passElevationFt ? ` · ${rt.passElevationFt.toLocaleString()} ft` : '';
      $('pass-title').textContent = `${p ? p.name : rt.passName}${elevStr}`;
      $('th-pass').textContent = rt.id === 'i84' ? 'gorge @ eta' : 'pass @ eta';
      $('pass-ext-link').href = safeUrl(rt.externalPassUrl);
      $('pass-ext-link').textContent = rt.externalPassLabel || 'WSDOT';
      $('toggle-cams').style.display = rt.cameras && rt.cameras.length ? '' : 'none';

      const nwacHtml = b.nwac
        ? `<a href="${safeUrl(b.nwac.link)}" target="_blank" rel="noopener"><strong>${escapeHtml(b.nwac.danger)}</strong></a> <span class="muted">(backcountry)</span>`
        : '<span class="muted">n/a</span>';

      if (!p) {
        $('pass-box').innerHTML = `<dl class="kv"><dt>note</dt><dd>${rt.id === 'i84' ? 'No Cascade pass; check <a href="https://tripcheck.com/" target="_blank" rel="noopener">ODOT TripCheck</a>.' : 'No WSDOT pass matched.'}</dd><dt>avalanche</dt><dd>${nwacHtml}</dd></dl>`;
      } else {
        const tempStr = s && s.tempF != null
          ? `${s.tempF}°F` + (s.windMph != null ? ` · ${s.windMph} mph ${s.windDir}` : '') + (s.visibilityMi != null ? ` · vis ${s.visibilityMi.toFixed(1)} mi` : '')
          : 'sensor n/a';
        const pDir = rt.reversed ? p.wbDirection : p.ebDirection;
        const pRest = rt.reversed ? p.wbRestriction : p.ebRestriction;
        const pClosed = rt.reversed ? p.closedWb : p.closedEb;
        const restHtml = pClosed ? `<span class="tag tag-CLOSED">CLOSED</span> ${escapeHtml(pRest)}`
          : /chains/i.test(pRest) ? `<span class="tag tag-AVOID">CHAINS</span> ${escapeHtml(pRest)}`
          : /required/i.test(pRest) ? `<span class="tag tag-BAD">REQ</span> ${escapeHtml(pRest)}`
          : /advised/i.test(pRest) ? `<span class="tag tag-FAIR">ADVISED</span> ${escapeHtml(pRest)}`
          : escapeHtml(pRest);
        const oDir = rt.reversed ? p.ebDirection : p.wbDirection;
        const oRest = rt.reversed ? p.ebRestriction : p.wbRestriction;
        const passWp = row && row.waypoints.find((w) => w.isPass);
        const etaPassStr = row ? `~${passWp ? passWp.etaLabel : row.departLabel} · ${row.passSummary}` +
          (row.passFreezingLevelFt != null ? ` · frz ${row.passFreezingLevelFt.toLocaleString()} ft` : '') : '';
        $('pass-box').innerHTML = `<dl class="kv">` +
          `<dt>summit now</dt><dd class="num">${escapeHtml(tempStr)}</dd>` +
          `<dt>roadway</dt><dd>${escapeHtml(p.roadCondition)}</dd>` +
          `<dt>${escapeHtml(pDir.toLowerCase())}</dt><dd>${restHtml}</dd>` +
          `<dt>${escapeHtml(oDir.toLowerCase())}</dt><dd class="muted">${escapeHtml(oRest)}</dd>` +
          `<dt>avalanche</dt><dd>${nwacHtml}</dd>` +
          `${etaPassStr ? `<dt>at your eta</dt><dd class="num">${escapeHtml(etaPassStr)}</dd>` : ''}` +
          `${p.updatedAt ? `<dt>updated</dt><dd class="num muted">${escapeHtml(formatPtIso(new Date(p.updatedAt)))}</dd>` : ''}</dl>`;
      }

      // Rich compact footer inside Pass card: daylight, live metro segments, & alternate pass glance
      const extraLines = [];
      if (row && row.daylight && row.daylight.sunriseStr) {
        extraLines.push(`<div><strong>Daylight:</strong> ${formatDuration(row.daylight.dayMin)} day · ${formatDuration(row.daylight.darkMin)} dark <span class="muted">(sun ${escapeHtml(row.daylight.sunriseStr)}–${escapeHtml(row.daylight.sunsetStr)})</span></div>`);
      }
      if (row && row.maxAqi != null) {
        const aqWord = row.maxAqi <= 50 ? 'good' : row.maxAqi <= 100 ? 'moderate' : row.maxAqi <= 150 ? 'USG' : 'unhealthy';
        extraLines.push(`<div><strong>Air quality:</strong> AQI ${row.maxAqi} (${aqWord}) <span class="muted">max near ${escapeHtml(row.aqiWhere)}</span></div>`);
      }
      const tt = b.extras && b.extras.wsdotTravelTimes && b.extras.wsdotTravelTimes.segments;
      if (Array.isArray(tt) && tt.length && (rt.isSeaGeg || rt.touchesSeattle)) {
        const segs = tt.filter((x) => x.isI90 && !x.isHov && (x.direction === rt.dirCode || x.direction === 'both')).slice(0, 2);
        if (segs.length) {
          extraLines.push(`<div><strong>Metro (${rt.dirCode}):</strong> ` + segs.map((x) => `${escapeHtml(x.name)} <span class="num">${x.currentMin}m</span> <span class="muted num">(${formatDelta(x.deltaMin || 0)})</span>`).join(' · ') + '</div>');
        }
      }
      if (rt.isSeaGeg) {
        const altIds = Object.keys(CONFIG.corridors).filter((id) => id !== rt.id);
        const altStrs = altIds.map((id) => {
          const c = CONFIG.corridors[id];
          const ap = c.wsdotPassMatch ? (b.allPasses || []).find((x) => x.name.toLowerCase().includes(c.wsdotPassMatch)) : null;
          const rp = ap && b.extras && b.extras.wsdotPasses && b.extras.wsdotPasses.passes ? b.extras.wsdotPasses.passes[ap.name.toLowerCase()] : null;
          const t = rp && rp.tempF != null ? `${rp.tempF}°F, ` : '';
          const st = ap ? ((rt.reversed ? ap.closedWb : ap.closedEb) ? 'CLOSED' : ap.roadCondition.replace(/\.$/, '').slice(0, 24)) : 'low elev.';
          return `<button type="button" class="linkbtn" data-alt-sw="${id}">${escapeHtml(c.shortLabel)}</button>: <span class="muted">${escapeHtml(t + st)}</span>`;
        });
        extraLines.push(`<div><strong>Alternates:</strong> ${altStrs.join(' · ')}</div>`);
      }
      const exBox = $('pass-extra');
      exBox.innerHTML = extraLines.join('');
      exBox.hidden = extraLines.length === 0;
      exBox.querySelectorAll('[data-alt-sw]').forEach((btn) => btn.addEventListener('click', () => {
        state.corridorId = btn.dataset.altSw; $('corridor-select').value = state.corridorId;
        savePrefs(); syncUrl(); refresh(true);
      }));

      const major = (b.alerts || []).filter((a) => a.isMajor);
      const minor = (b.alerts || []).filter((a) => !a.isMajor);
      const nws = b.nwsAlerts || [];
      $('alerts-title').textContent = `${rt.shortLabel} alerts & NWS`;
      $('alert-counts').textContent = `${major.length} major · ${nws.length} NWS`;

      const item = (a) => {
        const tags = [];
        if (a.closed) tags.push('<span class="tag tag-CLOSED">CLOSED</span>');
        if (a.isBlasting) tags.push('<span class="tag tag-blast">BLAST</span>');
        else if (a.isCrash) tags.push('<span class="tag tag-AVOID">CRASH</span>');
        else tags.push(`<span class="tag tag-dim">${escapeHtml(a.category)}</span>`);
        if (a.oppositeOnly) tags.push('<span class="tag tag-dim">opp</span>');
        const upd = a.updatedAt ? ` <span class="muted num">${escapeHtml(formatPtIso(a.updatedAt).slice(5, 16))}</span>` : '';
        return `<li><div class="alert-head">${tags.join(' ')} <strong>${escapeHtml(a.road)} ${escapeHtml(a.direction)}</strong>${upd}</div><div>${escapeHtml(a.headline)}</div></li>`;
      };
      const nwsItem = (na) => {
        const area = shortNwsArea(na.areaDesc);
        const when = formatShortRange(na.onset, na.ends);
        const meta = [area, when].filter(Boolean).join(' · ');
        const desc = formatNwsDesc(na.description);
        return `<li class="nws-item"><details><summary><span class="tag ${['Extreme', 'Severe'].includes(na.severity) ? 'tag-BAD' : 'tag-FAIR'}">NWS</span> ` +
          `<strong>${escapeHtml(na.event)}</strong>${meta ? ` <span class="muted">— ${escapeHtml(meta)}</span>` : ''}</summary>` +
          `<div class="hint">${escapeHtml(na.areaDesc)}</div>${desc ? `<pre>${escapeHtml(desc)}</pre>` : ''}</details></li>`;
      };

      let html = '<ul class="alerts">' + ((major.length || nws.length) ? major.map(item).join('') + nws.map(nwsItem).join('') : '<li class="muted">No major alerts, blasting, or NWS warnings.</li>') + '</ul>';
      if (minor.length) html += `<details style="margin-top:4px;font-size:11px"><summary class="muted" style="cursor:pointer">+ ${minor.length} minor / opposite-dir notice${minor.length > 1 ? 's' : ''}</summary><ul class="alerts">${minor.map(item).join('')}</ul></details>`;
      $('alerts-box').innerHTML = html;
    }

    function renderCompareInto(tbody, noteEl) {
      const r = state.report; const b = state.bundle; const rt = b.route;
      const mult = state.tripMult; const riders = state.riders; const suf = mult === 2 ? ' RT' : '';
      const refRow = getSelectedRow() || r.nowRow;
      const e = refRow.energy;
      const wearCost = state.includeWear ? b.distanceMiles * (CONFIG.wearPerMile || 0.25) * mult : 0;
      const driveCost = refRow.gasCostOneWay * mult + wearCost;
      const driveMin = refRow.totalMin + e.chargeMin;
      const carLabel = e.isEv ? `EV (${e.effectiveEff} mi/kWh)` : `Car (${state.mpg} mpg)`;
      const costKind = state.includeWear ? `${e.isEv ? 'energy' : 'gas'} + wear` : `${e.isEv ? 'energy' : 'gas'} only`;

      if (!rt.isSeaGeg) {
        const gf = `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights from ${rt.origin} to ${rt.destination}`)}`;
        noteEl.textContent = 'static averages are calibrated for Seattle <-> Spokane';
        tbody.innerHTML = `<tr><td><strong>${escapeHtml(carLabel)}</strong></td><td class="num r"><strong>${formatDuration(driveMin * mult)}</strong></td><td>${e.isEv && e.chargeMin ? `incl. ${e.chargeMin}m charge` : 'chosen departure'}</td><td class="num r"><strong>${formatMoney(driveCost)}</strong>${suf}</td><td class="num r hide-sm">${e.isEv ? 'energy' : 'gas'} only</td><td>anytime</td><td class="muted hide-sm">${(b.distanceMiles * mult).toFixed(0)} mi</td></tr>` +
          `<tr><td><a href="${safeUrl(gf)}" target="_blank" rel="noopener">Search flights (${escapeHtml(rt.pairLabel)})</a></td><td colspan="6" class="muted">Curated flight/Amtrak table applies to Seattle &harr; Spokane only.</td></tr>`;
        return;
      }
      const fl = CONFIG.referenceModes.flight;
      const tr = CONFIG.referenceModes.train;
      const trDir = rt.reversed ? tr.westbound : tr.eastbound;
      const flDoor = fl.toAirportMin + fl.airportBufferMin + fl.inTransitMin + fl.fromAirportMin;
      const trDoor = tr.toStationMin + tr.stationBufferMin + trDir.inTransitMin + tr.fromStationMin;
      const flUrl = `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights to ${rt.destShort} from ${rt.originShort} oneway`)}`;
      let amtHtml = escapeHtml(trDir.frequency);
      if (b.amtrak) {
        const dm = b.amtrak.delayMin;
        const badge = dm == null ? '<span class="tag tag-dim">LIVE</span>' : dm >= 60 ? `<span class="tag tag-AVOID">${formatDelta(dm)}</span>` : dm >= 15 ? `<span class="tag tag-FAIR">${formatDelta(dm)}</span>` : '<span class="tag tag-GOOD">ON TIME</span>';
        const eta = b.amtrak.estArr ? formatHourShort(getPtParts(new Date(b.amtrak.estArr)).hour, getPtParts(new Date(b.amtrak.estArr)).minute) : '—';
        amtHtml += `<br>${badge} #${escapeHtml(b.amtrak.trainId)} @ ${escapeHtml(b.amtrak.lastStation)} (ETA ${escapeHtml(eta)})`;
      }
      noteEl.textContent = (b.amtrak ? 'Amtrak live · ' : '') + 'advance-booked avg';
      tbody.innerHTML =
        `<tr><td><strong>${escapeHtml(carLabel)}</strong></td><td class="num r"><strong>${formatDuration(driveMin * mult)}</strong></td><td class="hide-sm">${escapeHtml(refRow.dayShort)} ${escapeHtml(refRow.departLabel)}${e.chargeMin ? ` + ${e.chargeMin}m charge` : ''}</td><td class="num r"><strong>${formatMoney(driveCost)}</strong>${suf}${riders > 1 ? ` <span class="muted">(${formatMoney(driveCost / riders)}/ea)</span>` : ''}</td><td class="num r hide-sm">${costKind}</td><td>anytime</td><td class="muted hide-sm">${(b.distanceMiles * mult).toFixed(0)} mi${state.includeWear ? ` (incl. $${wearCost.toFixed(0)} wear)` : '; excl. wear'}.</td></tr>` +
        `<tr><td><a href="${safeUrl(flUrl)}" target="_blank" rel="noopener">Fly (${escapeHtml(rt.pairLabel)})</a></td><td class="num r">${formatDuration(flDoor * mult)}</td><td class="hide-sm">${formatDuration(fl.inTransitMin)} air + 2h airport + 70m transit</td><td class="num r">~${formatMoney(fl.costAvg * riders * mult)}${suf}</td><td class="num r hide-sm">$${fl.costMin * riders * mult}–$${fl.costMax * riders * mult}</td><td>${escapeHtml(fl.frequency)}</td><td class="muted hide-sm">${escapeHtml(fl.notes)}</td></tr>` +
        `<tr><td><a href="${safeUrl(tr.bookingUrl)}" target="_blank" rel="noopener">${escapeHtml(trDir.label)}</a></td><td class="num r">${formatDuration(trDoor * mult)}</td><td class="hide-sm">${formatDuration(trDir.inTransitMin)} rail + 30m early + 45m transit</td><td class="num r">~${formatMoney(tr.costAvg * riders * mult)}${suf}</td><td class="num r hide-sm">$${tr.costMin * riders * mult}–$${tr.costMax * riders * mult}</td><td>${amtHtml}</td><td class="muted hide-sm">${escapeHtml(trDir.notes)}</td></tr>`;
    }

    function renderDetailsTab() {
      const r = state.report; const b = state.bundle; const rt = b.route;
      const refRow = getSelectedRow() || r.nowRow;

      // WSDOT live travel times
      const tt = b.extras && b.extras.wsdotTravelTimes;
      const ttBox = $('wsdot-tt-box');
      if (tt && Array.isArray(tt.segments) && tt.segments.length) {
        ttBox.hidden = false;
        ttBox.innerHTML = `<div class="panel-title"><span>WSDOT live segment travel times (I-90 / US-2)</span><span class="panel-tools num">${escapeHtml(formatPtIso(new Date(tt.fetchedAt)))}</span></div>` +
          `<div class="table-wrap"><table><thead><tr><th>Segment</th><th>Dir</th><th class="r hide-sm">Dist</th><th class="r">Now</th><th class="r">Avg</th><th class="r">Delta</th></tr></thead><tbody>` +
          tt.segments.slice(0, 12).map((s) => `<tr><td>${escapeHtml(s.description || s.name)}</td><td class="num muted">${escapeHtml(s.direction)}</td><td class="num r hide-sm">${s.distanceMi != null ? `${s.distanceMi} mi` : '—'}</td><td class="num r"><strong>${s.currentMin}m</strong></td><td class="num r muted">${s.averageMin != null ? `${s.averageMin}m` : '—'}</td><td class="num r ${s.deltaMin >= 8 ? 'src-err' : s.deltaMin >= 3 ? 'src-warn' : 'src-ok'}">${s.deltaMin != null ? formatDelta(s.deltaMin) : '—'}</td></tr>`).join('') +
          '</tbody></table></div>';
      } else { ttBox.hidden = true; }

      // Fuel / EV stops
      const g = isValidGasObj(b.gas) ? b.gas : CONFIG.gasFallback; const waBase = Number(g.wa);
      const dist = b.distanceMiles || rt.distanceMiles;
      const isEv = Boolean(state.vehicle.isEv);
      const delta = (c, p) => (p == null ? '—' : `${c - p >= 0 ? '+' : ''}${(c - p).toFixed(3)}`);
      const stopsHtml = (rt.fuelStops || []).map((s) => {
        if (isEv) {
          return `<tr><td><strong>${escapeHtml(s.city)}, ${escapeHtml(s.state)}</strong></td><td class="num r">mi ${s.miles}</td><td colspan="2" class="muted">DC fast / Level 2</td><td><a href="${safeUrl(evChargerUrl(s.city, s.state))}" target="_blank" rel="noopener">Maps chargers</a></td><td class="muted hide-sm">${escapeHtml(s.note)}</td></tr>`;
        }
        const live = findLiveStationGas(b.extras, s);
        const est = live && live.cheapest ? live.cheapest.price : Number((waBase + s.spreadVsWa).toFixed(2));
        const src = live && live.cheapest ? `<span class="src-ok">live</span> ${escapeHtml(live.cheapest.name)}` : 'est. spread';
        return `<tr><td><strong>${escapeHtml(s.city)}, ${escapeHtml(s.state)}</strong></td><td class="num r">mi ${s.miles}</td><td class="num r"><strong>$${est.toFixed(2)}</strong></td><td>${src}</td>` +
          `<td><button type="button" class="linkbtn" data-use-gas="${est.toFixed(2)}">use</button> · <a href="${safeUrl(gasBuddyUrl(s.city, s.state))}" target="_blank" rel="noopener">GasBuddy</a> · <a href="${safeUrl(mapsGasUrl(s.city, s.state))}" target="_blank" rel="noopener">Maps</a></td>` +
          `<td class="muted hide-sm">${escapeHtml(s.note)}</td></tr>`;
      }).join('');
      $('fuel-detail').innerHTML = `
        <div class="table-wrap" style="margin-bottom:8px"><table>
          <thead><tr><th>EIA weekly regular gas</th><th class="r">Latest</th><th class="r">Prior</th><th class="r">Chg</th><th class="hide-sm">Week of</th></tr></thead>
          <tbody>
            <tr><td>Washington avg (<code>SWA</code>)</td><td class="num r"><strong>$${waBase.toFixed(3)}/gal</strong></td><td class="num r">${g.waPrev != null ? `$${Number(g.waPrev).toFixed(3)}` : '—'}</td><td class="num r">${delta(waBase, g.waPrev)}</td><td class="num hide-sm">${escapeHtml(g.period || 'fallback')}</td></tr>
            <tr><td>Seattle metro (<code>Y48SE</code>)</td><td class="num r"><strong>$${Number(g.seattle).toFixed(3)}/gal</strong></td><td class="num r">${g.seattlePrev != null ? `$${Number(g.seattlePrev).toFixed(3)}` : '—'}</td><td class="num r">${delta(Number(g.seattle), g.seattlePrev)}</td><td class="num hide-sm">${escapeHtml(g.period || 'fallback')}</td></tr>
          </tbody>
        </table></div>
        <div class="table-wrap"><table>
          <thead><tr><th>${isEv ? 'Charging stop' : 'Fuel stop'}</th><th class="r">Mile</th><th class="r">Price</th><th>Type</th><th>Links</th><th class="hide-sm">Notes</th></tr></thead>
          <tbody>${stopsHtml}</tbody>
        </table></div>`;
      $('fuel-detail').querySelectorAll('[data-use-gas]').forEach((btn) => btn.addEventListener('click', () => {
        state.gasPrice = Number(btn.dataset.useGas); state.gasSource = 'custom';
        $('gas-source').value = 'custom'; $('gas-input').value = state.gasPrice.toFixed(2);
        savePrefs(); recomputeAndRender(false);
      }));

      // Typical weekly traffic pattern (modeled baseline, hover cells for delay minutes)
      const curMonth = getPtParts(b.fetchedAt).month;
      const seasonLbl = (curMonth >= 11 || curMonth <= 3) ? 'winter (includes weekend ski traffic)' : 'non-winter';
      const tpBox = $('traffic-pattern-detail');
      if (rt.isSeaGeg) {
        const eb = buildPresetRoute(rt.id, false);
        const wb = buildPresetRoute(rt.id, true);
        tpBox.innerHTML = `<div class="hint" style="margin-bottom:6px">Typical added delay (minutes) by departure hour — ${escapeHtml(rt.shortLabel)}, ${seasonLbl}. Hover any cell for details.</div>` +
          `<div class="grid-charts" style="margin-top:0">` +
          `<div><div style="font-weight:700;font-size:12px;margin-bottom:3px">Eastbound (${escapeHtml(eb.pairLabel)})</div><div class="svg-box">${renderWeeklyTrafficSvg(eb, curMonth)}</div></div>` +
          `<div><div style="font-weight:700;font-size:12px;margin-bottom:3px">Westbound (${escapeHtml(wb.pairLabel)})</div><div class="svg-box">${renderWeeklyTrafficSvg(wb, curMonth)}</div></div>` +
          `</div><div class="legend"><span><i class="swatch" style="background:var(--soft);border:1px solid var(--rule)"></i>&lt;6m</span><span><i class="swatch" style="background:#7ab28e"></i>6–13m</span><span><i class="swatch" style="background:#c99714"></i>14–24m</span><span><i class="swatch" style="background:#cf5e17"></i>25–39m</span><span><i class="swatch" style="background:#a82820"></i>40m+</span></div>`;
      } else {
        tpBox.innerHTML = `<div class="hint" style="margin-bottom:6px">Modeled added delay (minutes) for ${escapeHtml(rt.pairLabel)} (${seasonLbl}).</div>` +
          `<div class="svg-box" style="max-width:480px">${renderWeeklyTrafficSvg(rt, curMonth)}</div>`;
      }

      // All major Washington mountain passes (from WSDOT feed + live.json temps)
      const restMap = (b.extras && b.extras.wsdotPasses && b.extras.wsdotPasses.passes) || {};
      const priority = ['snoqualmie', 'stevens', 'blewett', 'white pass', 'satus', 'sherman', 'loup loup', 'disautel', 'manastash', 'chinook', 'cayuse', 'north cascades'];
      const rankPass = (name) => {
        const l = name.toLowerCase();
        const i = priority.findIndex((k) => l.includes(k));
        return i >= 0 ? i : 99;
      };
      const passes = [...(b.allPasses || [])].sort((a, c) => rankPass(a.name) - rankPass(c.name) || a.name.localeCompare(c.name));
      $('all-passes-detail').innerHTML = passes.length
        ? `<div class="table-wrap"><table><thead><tr><th>Pass</th><th class="r hide-sm">Elev</th><th class="r">Temp</th><th class="hide-sm">Roadway</th><th>Restrictions (dir 1 / dir 2)</th></tr></thead><tbody>` +
          passes.map((p) => {
            const rp = restMap[p.name.toLowerCase()];
            const rawTf = (b.pass && p.name === b.pass.name && b.summit && b.summit.tempF != null) ? b.summit.tempF : (rp && rp.tempF != null ? rp.tempF : null);
            const seasonalClosed = p.closedEb && p.closedWb && /season|winter/i.test(p.roadCondition || '');
            const tf = seasonalClosed && rawTf === 0 ? null : rawTf;
            const active = b.pass && p.name === b.pass.name;
            const r1 = p.closedEb ? '<span class="tag tag-CLOSED">CLOSED</span>' : escapeHtml(p.ebRestriction || 'None');
            const r2 = p.closedWb ? '<span class="tag tag-CLOSED">CLOSED</span>' : escapeHtml(p.wbRestriction || 'None');
            const same = p.ebRestriction === p.wbRestriction && p.closedEb === p.closedWb;
            const road = (p.roadCondition || '—').trim();
            const roadShort = road.length > 78 ? `${road.slice(0, 75).replace(/\s+\S*$/, '')}…` : road;
            return `<tr${active ? ' style="background:var(--pine-soft)"' : ''}>` +
              `<td><strong>${escapeHtml(p.name)}</strong>${active ? ' ←' : ''}</td>` +
              `<td class="num r hide-sm">${p.elevationFt ? `${p.elevationFt.toLocaleString()} ft` : '—'}</td>` +
              `<td class="num r">${tf != null ? `${tf}°F` : '—'}</td>` +
              `<td class="hide-sm">${escapeHtml(roadShort)}</td>` +
              `<td>${same ? r1 : `${escapeHtml(p.ebDirection || 'Dir 1')}: ${r1}<br>${escapeHtml(p.wbDirection || 'Dir 2')}: ${r2}`}</td></tr>`;
          }).join('') + '</tbody></table></div>'
        : '<div class="muted">No WSDOT pass data loaded.</div>';

      // Vehicle preset table
      $('vehicle-detail').innerHTML = `<div class="table-wrap"><table>
        <thead><tr><th>Preset</th><th class="hide-sm">Engine / drive</th><th class="r">Eff</th><th class="r">Cap</th><th class="r">1-way</th></tr></thead>
        <tbody>${CONFIG.vehicles.map((v) => {
          const sel = v.id === state.vehicle.id;
          const rate = v.isEv ? CONFIG.evRates.home : waBase;
          const en = computeEnergy(dist, v, v.defaultMpg, rate, refRow.avgTempF);
          return `<tr data-pv="${escapeHtml(v.id)}" style="cursor:pointer${sel ? ';background:var(--pine-soft);font-weight:700' : ''}">` +
            `<td>${escapeHtml(v.label)}${sel ? ' ←' : ''}</td>` +
            `<td class="hide-sm">${escapeHtml(v.engine)}, ${escapeHtml(v.drive)}</td>` +
            `<td class="num r">${v.defaultMpg} ${v.isEv ? 'mi/kWh' : 'mpg'}</td>` +
            `<td class="num r">${en.cap} ${en.capUnit}</td>` +
            `<td class="num r">${formatMoney(en.cost)}</td></tr>`;
        }).join('')}</tbody></table></div>`;
      $('vehicle-detail').querySelectorAll('[data-pv]').forEach((tr) => tr.addEventListener('click', () => applyVehicle(getVehicleById(tr.dataset.pv))));

      // Data sources & cadence table
      const feedRows = [
        ['WSDOT passes, alerts, cams', b.status['wsdot-pass'], 'live on load / go (browser)'],
        ['NWS weather alerts', b.status.nws, 'live on load / go (browser)'],
        ['Open-Meteo hourly forecast', b.status.meteo, 'live on load / go (browser)'],
        ['NWAC avalanche danger', b.status.nwac, 'live on load / go (browser)'],
        ['Amtraker v3 (#8 / #7)', b.status.amtrak || 'n/a', 'live on load / go (browser)'],
        ['TomTom predictive traffic', b.status.traffic, 'hourly via Actions (live.json, 48h)'],
        ['WSDOT segment travel times', tt ? 'ok' : 'none', 'hourly via Actions (live.json)'],
        ['EIA weekly regular gas', b.gas && b.gas.live ? `ok (${b.gas.period || ''})` : 'fallback', 'weekly (cached 12h in live.json)'],
      ];
      $('sources-detail').innerHTML = `<div class="table-wrap"><table><thead><tr><th>Feed</th><th>Status</th><th>Cadence</th></tr></thead><tbody>` +
        feedRows.map(([n, st, cad]) => `<tr><td>${escapeHtml(n)}</td><td class="num">${escapeHtml(String(st))}</td><td class="muted">${escapeHtml(cad)}</td></tr>`).join('') +
        '</tbody></table></div>';
    }

    function applyVehicle(v) {
      const wasEv = Boolean(state.vehicle.isEv);
      state.vehicle = v;
      state.mpg = v.defaultMpg;
      if (wasEv !== Boolean(v.isEv)) state.gasSource = v.isEv ? 'home' : 'wa';
      populateVehicleSelect();
      syncFuelModeInputs();
      syncRateFromBundle();
      $('mpg-input').value = state.mpg;
      savePrefs();
      recomputeAndRender(false);
    }

    function renderCriticalBanner() {
      const b = state.bundle; const rt = b.route; const row = getSelectedRow();
      const box = $('critical-banner');
      const items = [];
      if (b.pass) {
        const closed = rt.reversed ? b.pass.closedWb : b.pass.closedEb;
        const rest = String(rt.reversed ? b.pass.wbRestriction : b.pass.ebRestriction || '');
        if (closed) items.push(`${b.pass.name} CLOSED (${rt.direction})`);
        else if (/chains required/i.test(rest)) items.push(`${b.pass.name}: ${rest}`);
      }
      for (const a of (b.alerts || []).filter((x) => !x.oppositeOnly)) {
        if (a.closed) items.push(`${a.road} CLOSURE: ${a.headline.slice(0, 110)}`);
        else if (a.isBlasting) items.push(`AVALANCHE CONTROL (${a.road}): ${a.headline.slice(0, 110)}`);
        else if (a.isCrash) items.push(`CRASH (${a.road}): ${a.headline.slice(0, 100)}`);
      }
      for (const na of (b.nwsAlerts || [])) {
        if (/warning/i.test(na.event) && /blizzard|ice storm|winter storm|avalanche|high wind|red flag|air quality|dust storm/i.test(na.event)) {
          const when = formatShortRange(na.onset, na.ends);
          const area = shortNwsArea(na.areaDesc);
          items.push(`NWS ${na.event}${area ? ` (${area})` : ''}${when ? ` ${when}` : ''}`);
        }
      }
      if (row && row.maxAqi >= 150) items.push(`Unhealthy smoke (AQI ${row.maxAqi}) near ${row.aqiWhere}`);
      if (!items.length) { box.hidden = true; return; }
      box.hidden = false;
      box.innerHTML = `<strong>Warning:</strong> ${items.slice(0, 4).map((t) => escapeHtml(t)).join(' &nbsp;|&nbsp; ')}`;
    }

    function recomputeAndRender(rebuildSelect) {
      renderSummaryStrip();
      if (!state.bundle) return;
      state.report = buildReport(state.bundle, {
        vehicle: state.vehicle, mpg: state.mpg, gasPrice: state.gasPrice,
      }, state.bundle.fetchedAt);
      if (rebuildSelect !== false) populateDepartSelect();
      syncUrl();
      applyTheme();
      renderSourcePills();
      renderCriticalBanner();
      const detours = renderDetours();
      renderPassAndAlerts();
      renderPlanTab(detours);
      renderExploreTab();
      renderDetailsTab();
    }

    const BUNDLE_CACHE_KEY = 'go_spokane_bundle_v2';
    function bundleCacheId() {
      return `${state.origin.toLowerCase()}|${state.dest.toLowerCase()}|${state.corridorId}`;
    }
    function saveBundleCache(b) {
      try {
        if (!b || (b.status['wsdot-pass'] !== 'ok' && b.status.meteo !== 'ok')) return;
        const lite = {
          ...b,
          route: { ...b.route, coords: null },
          tomtom: b.tomtom instanceof Map ? [...b.tomtom.entries()] : null,
        };
        localStorage.setItem(BUNDLE_CACHE_KEY, JSON.stringify({ key: bundleCacheId(), bundle: lite }));
      } catch {}
    }
    function loadBundleCache() {
      try {
        const reviver = (k, v) => {
          if (typeof v === 'string' && /^(fetchedAt|updatedAt|onset|ends|expires)$/.test(k) && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
            const d = new Date(v);
            return Number.isNaN(d.getTime()) ? null : d;
          }
          return v;
        };
        const parsed = JSON.parse(localStorage.getItem(BUNDLE_CACHE_KEY) || 'null', reviver);
        if (!parsed || parsed.key !== bundleCacheId() || !parsed.bundle) return null;
        const b = parsed.bundle;
        b.fetchedAt = b.fetchedAt instanceof Date ? b.fetchedAt : new Date();
        b.tomtom = Array.isArray(b.tomtom) ? new Map(b.tomtom) : null;
        return b;
      } catch { return null; }
    }

    async function refresh(useCache) {
      const btn = $('go-btn'); btn.disabled = true; btn.textContent = '…';
      state.expandedHourKey = null;
      $('cams-box').hidden = true; $('toggle-cams').textContent = '[cams]'; $('toggle-cam-auto').hidden = true;
      if (camAutoTimer) { clearInterval(camAutoTimer); camAutoTimer = null; $('toggle-cam-auto').textContent = '[auto 5m: off]'; }

      // Paint last-good cached bundle immediately (helps on flaky/slow pass LTE)
      const cached = loadBundleCache();
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (isOffline && cached) {
        state.bundle = cached;
        syncRateFromBundle();
        const cp = getPtParts(cached.fetchedAt);
        $('updated-at').innerHTML = `<span class="src-warn">offline · cached ${cp.month}/${cp.day} ${formatHourShort(cp.hour, cp.minute)} PT</span>`;
        recomputeAndRender(true);
        btn.disabled = false; btn.textContent = 'go';
        return;
      }
      if (!state.bundle && cached) {
        state.bundle = cached;
        syncRateFromBundle();
        const cp = getPtParts(cached.fetchedAt);
        $('updated-at').innerHTML = `<span class="src-warn">cached ${formatHourShort(cp.hour, cp.minute)} PT · updating…</span>`;
        recomputeAndRender(true);
      } else {
        $('updated-at').textContent = 'fetching…';
      }

      try {
        const fresh = await fetchAllData({
          origin: state.origin, dest: state.dest, corridorId: state.corridorId,
          keys: loadStore(KEY_STORAGE), useCache: useCache !== false,
        });
        const coreOk = fresh.status && (fresh.status['wsdot-pass'] === 'ok' || fresh.status.meteo === 'ok');
        if (!coreOk && cached) {
          state.bundle = cached;
          syncRateFromBundle();
          const cp = getPtParts(cached.fetchedAt);
          $('updated-at').innerHTML = `<span class="src-warn">offline · cached ${cp.month}/${cp.day} ${formatHourShort(cp.hour, cp.minute)} PT</span>`;
          recomputeAndRender(true);
        } else {
          state.bundle = fresh;
          saveBundleCache(fresh);
          syncRateFromBundle();
          const fp = getPtParts(fresh.fetchedAt);
          const liveStr = `live ${formatHourShort(fp.hour, fp.minute)} PT`;
          const cacheTs = fresh.extras && fresh.extras.updatedAt ? new Date(fresh.extras.updatedAt) : null;
          const cacheStr = cacheTs ? ` · cache ${formatHourShort(getPtParts(cacheTs).hour, getPtParts(cacheTs).minute)}` : '';
          $('updated-at').textContent = liveStr + cacheStr;
          recomputeAndRender(true);
        }
      } catch (err) {
        const fallback = state.bundle || cached;
        if (fallback) {
          state.bundle = fallback;
          syncRateFromBundle();
          const cp = getPtParts(fallback.fetchedAt);
          $('updated-at').innerHTML = `<span class="src-warn">offline · cached ${cp.month}/${cp.day} ${formatHourShort(cp.hour, cp.minute)} PT</span>`;
          recomputeAndRender(true);
        } else {
          $('kpi-grid').innerHTML = `<div class="kpi" style="grid-column:1/-1;border-top-color:var(--avoid-fg)"><div class="kpi-label">error</div><div class="kpi-sub src-err">${escapeHtml(err.message)}</div></div>`;
          $('updated-at').textContent = 'error';
        }
      } finally { btn.disabled = false; btn.textContent = 'go'; }
    }

    let historyRowsCache = [];
    let historyRouteFilter = 'all';

    function renderHistoryView() {
      const box = $('history-detail'); if (!box) return;
      const all = historyRowsCache;
      if (!all.length) {
        box.innerHTML = '<div class="muted">No logged snapshots yet. Run <code>npm run snapshot</code> or let GitHub Actions log 3&times;/day.</div>';
        return;
      }
      const routeKeys = [...new Set(all.map((r) => `${r.route} (${r.corridor})`))];
      const rows = historyRouteFilter === 'all' ? all : all.filter((r) => `${r.route} (${r.corridor})` === historyRouteFilter);
      const durs = rows.map((r) => Number(r.now_dur_min)).filter((n) => n > 0);
      const risks = rows.map((r) => Number(r.now_risk_pct)).filter((n) => Number.isFinite(n));
      const avgDur = durs.length ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : 0;
      const avgRisk = risks.length ? Math.round(risks.reduce((a, b) => a + b, 0) / risks.length) : 0;
      const pct = (fn) => `${rows.length ? Math.round((rows.filter(fn).length / rows.length) * 100) : 0}%`;
      const normStatus = (s) => (s === 'BAD' || s === 'ROUGH' ? 'BAD' : s);
      const rank = { GOOD: 0, FAIR: 1, BAD: 2, AVOID: 3, CLOSED: 4 };

      // Daily rollup
      const byDay = new Map();
      for (const r of rows) {
        const dk = String(r.run_at_pt || '').slice(0, 10) || 'unknown';
        if (!byDay.has(dk)) byDay.set(dk, []);
        byDay.get(dk).push(r);
      }
      const dailyRows = [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([dk, list]) => {
        const dd = list.map((x) => Number(x.now_dur_min)).filter((n) => n > 0);
        const dr = list.map((x) => Number(x.now_risk_pct)).filter((n) => Number.isFinite(n));
        const dt = list.map((x) => (x.pass_temp_f === '' || x.pass_temp_f == null ? null : Number(x.pass_temp_f))).filter((n) => Number.isFinite(n));
        const worst = list.reduce((w, x) => {
          const st = normStatus(x.now_status);
          return (rank[st] ?? 0) > (rank[w] ?? 0) ? st : w;
        }, 'GOOD');
        const gas = list.map((x) => Number(x.gas_wa_usd)).filter((n) => n > 0);
        const sn24 = list.map((x) => Number(x.pass_snow_24h_in)).filter((n) => Number.isFinite(n) && n > 0);
        const aqis = list.map((x) => Number(x.max_aqi)).filter((n) => Number.isFinite(n) && n > 0);
        const chains = list.some((x) => x.pass_chains_required === 'yes');
        return `<tr><td class="num"><strong>${escapeHtml(dk)}</strong></td>` +
          `<td class="num r">${list.length}</td>` +
          `<td class="num r">${dd.length ? formatDuration(Math.round(dd.reduce((a, b) => a + b, 0) / dd.length)) : '—'}</td>` +
          `<td class="num r hide-sm">${dd.length ? `${formatDuration(Math.min(...dd))}–${formatDuration(Math.max(...dd))}` : '—'}</td>` +
          `<td class="num r">${dt.length ? (Math.min(...dt) === Math.max(...dt) ? `${Math.round(dt[0])}°F` : `${Math.round(Math.min(...dt))}–${Math.round(Math.max(...dt))}°F`) : '—'}</td>` +
          `<td class="num r hide-sm">${sn24.length ? `${Math.max(...sn24).toFixed(1)}"` : '—'}</td>` +
          `<td class="num r">${dr.length ? `${Math.round(dr.reduce((a, b) => a + b, 0) / dr.length)}%` : '—'}</td>` +
          `<td><span class="tag tag-${escapeHtml(worst)}">${escapeHtml(worst)}</span>${chains ? ' <span class="tag tag-AVOID">CHAINS</span>' : ''}</td>` +
          `<td class="num r hide-sm">${aqis.length ? Math.round(Math.max(...aqis)) : '—'}</td>` +
          `<td class="num r hide-sm">${gas.length ? `$${gas[gas.length - 1].toFixed(2)}` : '—'}</td></tr>`;
      }).join('');

      const filterHtml = routeKeys.length > 1
        ? `<div class="quick-row"><span class="field"><label for="hist-route-filter">route:</label><select id="hist-route-filter"><option value="all">all (${all.length})</option>${routeKeys.map((k) => `<option value="${escapeHtml(k)}"${k === historyRouteFilter ? ' selected' : ''}>${escapeHtml(k)}</option>`).join('')}</select></span></div>`
        : '';

      const firstDate = String(rows[0].run_at_pt || '').slice(0, 10);
      const lastDate = String(rows[rows.length - 1].run_at_pt || '').slice(0, 10);
      const kpisHtml = `<div class="kpis" style="margin-top:6px">` +
        `<div class="kpi"><div class="kpi-label">snapshots</div><div class="kpi-val">${rows.length} <span class="muted" style="font-size:11.5px;font-weight:400">(${byDay.size} day${byDay.size === 1 ? '' : 's'})</span></div><div class="kpi-sub">${escapeHtml(firstDate === lastDate ? firstDate : `${firstDate} to ${lastDate}`)}</div></div>` +
        `<div class="kpi"><div class="kpi-label">avg drive time</div><div class="kpi-val">${avgDur ? formatDuration(avgDur) : '—'}</div><div class="kpi-sub">${durs.length > 1 ? `range ${formatDuration(Math.min(...durs))}–${formatDuration(Math.max(...durs))}` : '1 reading so far'}</div></div>` +
        `<div class="kpi"><div class="kpi-label">avg risk</div><div class="kpi-val">${avgRisk}%</div><div class="kpi-sub">GOOD ${pct((r) => r.now_status === 'GOOD')} · FAIR ${pct((r) => r.now_status === 'FAIR')}</div></div>` +
        `<div class="kpi"><div class="kpi-label">BAD / AVOID / CLOSED</div><div class="kpi-val">${pct((r) => ['BAD', 'AVOID', 'CLOSED'].includes(normStatus(r.now_status)))}</div><div class="kpi-sub">share of logged runs</div></div>` +
        `</div>`;

      const trendsHtml = rows.length >= 2
        ? `<div class="grid-charts">` +
          `<div><div class="panel-title"><span>Risk % over time</span><span class="panel-tools">last ${Math.min(rows.length, 90)} runs</span></div><div class="svg-box">${renderHistorySparklineSvg(rows)}</div></div>` +
          `<div><div class="panel-title"><span>Drive time &amp; pass temp</span><span class="panel-tools">dashed = pass &deg;F</span></div><div class="svg-box">${renderHistoryTrendSvg(rows)}</div></div>` +
          `</div>` +
          (rows.length >= 4 ? `<div class="panel"><div class="panel-title"><span>Average risk by day &amp; time of day</span><span class="panel-tools">PT</span></div><div class="svg-box">${renderHistoryHeatmapSvg(rows)}</div></div>` : '')
        : `<p class="hint" style="margin:6px 0 10px">Trend charts appear automatically once at least 2 snapshots are logged (day &times; time heatmap at 4+). GitHub Actions appends a row at 6:00a, 12:00p, and 6:00p PT daily, or run <code>npm run snapshot</code> locally.</p>`;

      const recent = [...rows].reverse().slice(0, 90);
      box.innerHTML = filterHtml + kpisHtml + trendsHtml +
        `<div class="panel"><div class="panel-title"><span>Daily summary</span><span class="panel-tools">${byDay.size} day${byDay.size === 1 ? '' : 's'}</span></div>` +
        `<div class="table-wrap"><table><thead><tr><th>Date</th><th class="r">Runs</th><th class="r">Avg dur</th><th class="r hide-sm">Min–max</th><th class="r">Pass temp</th><th class="r hide-sm">Snow 24h</th><th class="r">Avg risk</th><th>Worst</th><th class="r hide-sm">Max AQI</th><th class="r hide-sm">WA gas</th></tr></thead><tbody>${dailyRows}</tbody></table></div></div>` +
        `<div class="panel"><div class="panel-title"><span>Snapshot log</span><span class="panel-tools">latest ${recent.length} of ${rows.length} · ${SUMMARY_HEADERS.length} columns in TSV</span></div>` +
        `<div class="table-wrap"><table><thead><tr><th>Logged (PT)</th><th class="hide-sm">Slot</th><th>Route</th><th class="r">Dur</th><th>Status</th><th class="r">Risk</th><th class="hide-sm">Pass</th><th class="r hide-sm">Snow 24h</th><th class="r hide-sm">AQI</th><th class="r">Cost</th><th class="hide-sm">Traffic</th></tr></thead><tbody>` +
        recent.map((r) => {
          const st = normStatus(r.now_status);
          const sn = Number(r.pass_snow_24h_in);
          return `<tr><td class="num">${escapeHtml(r.run_at_pt)}</td><td class="num muted hide-sm">${escapeHtml(r.slot || '—')}</td><td class="num">${escapeHtml(r.route)}</td><td class="num r">${r.now_dur_min ? formatDuration(Number(r.now_dur_min)) : '—'}</td><td><span class="tag tag-${escapeHtml(st)}">${escapeHtml(st)}</span></td><td class="num r">${escapeHtml(r.now_risk_pct)}%</td><td class="hide-sm">${r.pass_temp_f ? `${escapeHtml(r.pass_temp_f)}° ` : ''}${escapeHtml(r.pass_weather || r.pass_name)}</td><td class="num r hide-sm">${sn > 0 ? `${sn.toFixed(1)}"` : '—'}</td><td class="num r hide-sm">${r.max_aqi || '—'}</td><td class="num r">$${escapeHtml(r.est_gas_oneway_usd)}</td><td class="muted hide-sm">${escapeHtml(r.traffic_source)}</td></tr>`;
        }).join('') +
        '</tbody></table></div></div>';

      const sel = $('hist-route-filter');
      if (sel) sel.addEventListener('change', () => { historyRouteFilter = sel.value; renderHistoryView(); });
    }

    const HIST_CACHE_KEY = 'go_spokane_history_v1';
    async function loadHistory() {
      const box = $('history-detail'); if (!box) return;
      try {
        const res = await fetch(`${CONFIG.apis.historyLog}?t=${Math.floor(Date.now() / 60000)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        try { localStorage.setItem(HIST_CACHE_KEY, text); } catch {}
        historyRowsCache = parseTsv(text);
        renderHistoryView();
      } catch {
        const cached = (() => { try { return localStorage.getItem(HIST_CACHE_KEY); } catch { return null; } })();
        if (cached) {
          historyRowsCache = parseTsv(cached);
          renderHistoryView();
        } else {
          box.innerHTML = '<span class="muted">Run <code>npm run serve</code> (not <code>file://</code>) to view <code>data/log.tsv</code>.</span>';
        }
      }
    }

    // Vehicle lookup / EPA REST / custom
    async function ensureEpaCatalog() {
      if (epaCatalogChecked) return;
      epaCatalogChecked = true;
      try {
        const data = await fetchJson(CONFIG.apis.vehiclesCatalog, { timeoutMs: 5000 });
        if (data && Array.isArray(data.rows)) {
          epaCatalog = data.rows;
          $('veh-catalog-status').textContent = `${CONFIG.vehicles.length} presets + ${epaCatalog.length.toLocaleString()} EPA trims`;
          return;
        }
      } catch {}
      $('veh-catalog-status').textContent = `${CONFIG.vehicles.length} built-in presets (run npm run fetch:vehicles for full EPA catalog)`;
    }

    $('veh-search').addEventListener('input', () => {
      const q = $('veh-search').value.trim().toLowerCase();
      const box = $('veh-results');
      if (!q) { box.hidden = true; return; }
      const toks = q.split(/\s+/);
      const matches = CONFIG.vehicles.filter((v) => toks.every((t) => `${v.label} ${v.engine} ${v.drive}`.toLowerCase().includes(t)));
      if (epaCatalog && matches.length < 40) {
        for (const r of epaCatalog) {
          if (toks.every((t) => `${r[0]} ${r[1]} ${r[2]} ${r[3]} ${r[4]}`.toLowerCase().includes(t))) {
            matches.push({
              id: `epa-${r[0]}-${r[1]}-${r[2]}-${r[3]}-${r[7]}`.replace(/\s+/g, '_'),
              label: `${r[0]} ${r[1]} ${r[2]} (${r[3]}, ${r[4]})`, shortLabel: `${r[0]} ${r[1]} ${r[2]}`,
              engine: r[4], drive: r[3], epaCity: r[5], epaHwy: r[6], epaComb: r[7],
              defaultMpg: Math.round(r[6] * 0.65 + r[7] * 0.35) || r[7], tankGal: 18,
            });
            if (matches.length >= 40) break;
          }
        }
      }
      box.hidden = false;
      box.innerHTML = matches.length
        ? `<table><thead><tr><th>vehicle</th><th>drive</th><th class="r">default</th></tr></thead><tbody>` +
          matches.map((m, i) => `<tr data-mi="${i}"><td>${escapeHtml(m.label)}</td><td>${escapeHtml(m.drive)}</td><td class="num r">${m.defaultMpg} ${m.isEv ? 'mi/kWh' : 'mpg'}</td></tr>`).join('') + '</tbody></table>'
        : '<div class="hint" style="padding:6px">No matches — enter custom numbers below.</div>';
      box.querySelectorAll('tr[data-mi]').forEach((tr) => tr.addEventListener('click', () => {
        applyVehicle(matches[Number(tr.dataset.mi)]); $('lookup-panel').hidden = true;
      }));
    });

    $('custom-fuel').addEventListener('change', () => {
      const ev = $('custom-fuel').value === 'ev';
      $('custom-eff-label').textContent = ev ? 'mi/kWh:' : 'mpg:';
      $('custom-cap-label').textContent = ev ? 'kWh:' : 'tank:';
      $('custom-mpg').value = ev ? '3.2' : '18';
      $('custom-tank').value = ev ? '75' : '23';
    });

    $('apply-custom-veh').addEventListener('click', () => {
      const isEv = $('custom-fuel').value === 'ev';
      const name = $('custom-name').value.trim() || (isEv ? 'Custom EV' : 'Custom car');
      const eff = clamp(Number($('custom-mpg').value) || (isEv ? 3.2 : 18), 0.5, 150);
      const cap = clamp(Number($('custom-tank').value) || (isEv ? 75 : 23), 5, 250);
      const drive = $('custom-drive').value || 'AWD';
      applyVehicle({
        id: 'custom-user', isEv,
        label: `${name} (${eff} ${isEv ? 'mi/kWh' : 'mpg'}, ${cap} ${isEv ? 'kWh' : 'gal'}, ${drive})`,
        shortLabel: name, engine: isEv ? 'custom EV' : 'custom', drive,
        miPerKwh: isEv ? eff : undefined, batteryKwh: isEv ? cap : undefined,
        defaultMpg: eff, tankGal: cap,
      });
      $('lookup-panel').hidden = true;
    });

    const epaFetch = (ep) => {
      const k = loadStore(KEY_STORAGE);
      const target = `${CONFIG.apis.epaRest}${ep}`;
      return fetchJson(k.epaProxy ? `${k.epaProxy}${encodeURIComponent(target)}` : target, { headers: { Accept: 'application/json' } });
    };
    const toMenu = (d) => (!d || !d.menuItem ? [] : Array.isArray(d.menuItem) ? d.menuItem : [d.menuItem]);
    $('epa-load').addEventListener('click', async () => {
      $('epa-status').textContent = 'loading years…';
      try {
        const items = toMenu(await epaFetch('/vehicle/menu/year'));
        $('epa-year').innerHTML = '<option value="">year</option>' + items.map((i) => `<option value="${escapeHtml(i.value)}">${escapeHtml(i.text)}</option>`).join('');
        $('epa-status').textContent = `loaded ${items.length} years`;
      } catch (err) { $('epa-status').innerHTML = `<span class="src-err">EPA lookup failed (${escapeHtml(err.message)}).</span>`; }
    });
    $('epa-year').addEventListener('change', async () => {
      const y = $('epa-year').value; if (!y) return;
      $('epa-make').innerHTML = '<option value="">make</option>' + toMenu(await epaFetch(`/vehicle/menu/make?year=${encodeURIComponent(y)}`)).map((i) => `<option value="${escapeHtml(i.value)}">${escapeHtml(i.text)}</option>`).join('');
    });
    $('epa-make').addEventListener('change', async () => {
      const y = $('epa-year').value; const mk = $('epa-make').value; if (!mk) return;
      $('epa-model').innerHTML = '<option value="">model</option>' + toMenu(await epaFetch(`/vehicle/menu/model?year=${encodeURIComponent(y)}&make=${encodeURIComponent(mk)}`)).map((i) => `<option value="${escapeHtml(i.value)}">${escapeHtml(i.text)}</option>`).join('');
    });
    $('epa-model').addEventListener('change', async () => {
      const y = $('epa-year').value; const mk = $('epa-make').value; const md = $('epa-model').value; if (!md) return;
      $('epa-opt').innerHTML = '<option value="">trim</option>' + toMenu(await epaFetch(`/vehicle/menu/options?year=${encodeURIComponent(y)}&make=${encodeURIComponent(mk)}&model=${encodeURIComponent(md)}`)).map((i) => `<option value="${escapeHtml(i.value)}">${escapeHtml(i.text)}</option>`).join('');
    });
    $('epa-opt').addEventListener('change', async () => {
      const id = $('epa-opt').value; if (!id) return;
      const v = await epaFetch(`/vehicle/${encodeURIComponent(id)}`);
      const drive = /4-wheel|4wd|part-time/i.test(v.drive || '') ? '4WD' : /all-wheel|awd/i.test(v.drive || '') ? 'AWD' : /rear/i.test(v.drive || '') ? 'RWD' : 'FWD';
      const comb = Number(v.comb08) || 20; const hwy = Number(v.highway08) || comb;
      applyVehicle({ id: `epa-${id}`, label: `${v.year} ${v.make} ${v.model} (${drive}) [EPA]`, shortLabel: `${v.year} ${v.make} ${v.model}`, engine: `${v.displ || ''}L ${v.cylinders || ''}cyl`.trim(), drive, defaultMpg: Math.round(hwy * 0.65 + comb * 0.35), tankGal: 18 });
      $('lookup-panel').hidden = true;
    });

    function exportData(kind) {
      if (!state.report || !state.bundle) return;
      const p = getPtParts(state.report.now);
      const stamp = `${p.dateKey}-${pad2(p.hour)}${pad2(p.minute)}`;
      const records = buildHourlyExportRecords(state.report, state, state.bundle);
      const headers = Object.keys(records[0] || {});
      const [ext, content, mime] = kind === 'csv' ? ['csv', serializeDelimited(headers, records, ','), 'text/csv;charset=utf-8']
        : kind === 'tsv' ? ['tsv', serializeDelimited(headers, records, '\t'), 'text/tab-separated-values;charset=utf-8']
        : ['json', JSON.stringify({ summary: buildSummaryRecord(state.report, state, state.bundle), hourly: records, sources: state.bundle.status }, null, 2), 'application/json'];
      const url = URL.createObjectURL(new Blob([content], { type: mime }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `go-spokane-${stamp}.${ext}` });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    // Event bindings
    $('controls-form').addEventListener('submit', (e) => {
      e.preventDefault();
      state.origin = $('origin-input').value.trim() || CONFIG.defaultOrigin;
      state.dest = $('dest-input').value.trim() || CONFIG.defaultDestination;
      state.corridorId = $('corridor-select').value;
      applyWhenSelection();
      syncCorridorVisibility(); savePrefs(); syncUrl(); refresh(true);
    });
    $('swap-btn').addEventListener('click', () => {
      const o = $('origin-input').value; $('origin-input').value = $('dest-input').value; $('dest-input').value = o;
      state.origin = $('origin-input').value.trim(); state.dest = $('dest-input').value.trim();
      syncCorridorVisibility(); savePrefs(); syncUrl(); refresh(true);
    });
    $('when-mode').addEventListener('change', () => {
      state.whenMode = $('when-mode').value;
      populateDepartSelect();
      applyWhenSelection();
      recomputeAndRender(false);
    });
    $('depart-select').addEventListener('change', () => {
      applyWhenSelection();
      recomputeAndRender(false);
    });
    $('quick-pills').querySelectorAll('[data-quick]').forEach((btn) => btn.addEventListener('click', () => {
      const r = state.report; if (!r) return;
      const future = r.rows.filter((x) => !x.isPast);
      const q = btn.dataset.quick;
      const pick = q === 'now' ? r.nowRow
        : q === '+2' ? future[Math.min(2, future.length - 1)]
        : q === 'tmrw8' ? r.rows.find((x) => x.dayKey === 'tomorrow' && x.hour === 8)
        : q === 'tmrw12' ? r.rows.find((x) => x.dayKey === 'tomorrow' && x.hour === 12)
        : r.bestOverall;
      if (pick) { state.selectedHourKey = pick.hourKey; $('depart-select').value = pick.hourKey; recomputeAndRender(false); }
    }));
    document.querySelectorAll('nav.tabs button.tab').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
    $('jump-explore').addEventListener('click', () => setTab('explore'));
    $('jump-details').addEventListener('click', () => setTab('details'));
    $('origin-input').addEventListener('input', syncCorridorVisibility);
    $('dest-input').addEventListener('input', syncCorridorVisibility);
    $('corridor-select').addEventListener('change', () => { state.corridorId = $('corridor-select').value; savePrefs(); syncUrl(); refresh(true); });
    $('vehicle-select').addEventListener('change', () => { const v = CONFIG.vehicles.find((x) => x.id === $('vehicle-select').value); if (v) applyVehicle(v); });
    $('mpg-input').addEventListener('input', () => { const v = Number($('mpg-input').value); if (v > 0) { state.mpg = v; savePrefs(); recomputeAndRender(false); } });
    $('gas-source').addEventListener('change', () => { state.gasSource = $('gas-source').value; syncRateFromBundle(); savePrefs(); recomputeAndRender(false); });
    $('gas-input').addEventListener('input', () => { const v = Number($('gas-input').value); if (v > 0) { state.gasPrice = v; state.gasSource = 'custom'; $('gas-source').value = 'custom'; savePrefs(); recomputeAndRender(false); } });
    $('riders-input').addEventListener('input', () => { state.riders = clamp(Number($('riders-input').value) || 1, 1, 8); savePrefs(); recomputeAndRender(false); });
    $('trip-mode').addEventListener('change', () => { state.tripMult = Number($('trip-mode').value) === 2 ? 2 : 1; recomputeAndRender(false); });
    document.querySelectorAll('[data-eview]').forEach((btn) => btn.addEventListener('click', () => {
      state.exploreView = btn.dataset.eview;
      applyExploreView();
    }));
    document.querySelectorAll('[data-days]').forEach((btn) => btn.addEventListener('click', () => {
      state.daysWindow = Number(btn.dataset.days) || 3;
      state.dayFilter = 'all';
      // Auto-pick a readable step size for wider windows (user can still override)
      state.step = state.daysWindow >= 10 ? 6 : state.daysWindow >= 7 ? 3 : 2;
      renderExploreTab();
    }));
    document.querySelectorAll('[data-step]').forEach((btn) => btn.addEventListener('click', () => {
      state.step = Number(btn.dataset.step) || 2;
      document.querySelectorAll('[data-step]').forEach((b) => b.classList.toggle('active', b === btn));
      renderHourlyTable();
    }));
    $('toggle-past').addEventListener('click', () => {
      state.showPast = !state.showPast;
      $('toggle-past').classList.toggle('active', state.showPast);
      $('toggle-past').textContent = state.showPast ? 'hide past' : 'show past';
      renderHourlyTable();
    });
    $('hourly-body').addEventListener('click', (e) => {
      const tr = e.target.closest('tr.data-row'); if (!tr || !tr.dataset.hk) return;
      state.expandedHourKey = state.expandedHourKey === tr.dataset.hk ? null : tr.dataset.hk;
      renderHourlyTable();
    });
    function renderCams() {
      if (!state.bundle) return;
      const ts = Date.now();
      $('cams-box').innerHTML = (state.bundle.route.cameras || []).map((c) => `<figure><a href="${safeUrl(c.url)}" target="_blank" rel="noopener"><img src="${safeUrl(`${c.url}?t=${ts}`)}" alt="${escapeHtml(c.title)}" loading="lazy"/></a><figcaption>${escapeHtml(c.title)}</figcaption></figure>`).join('');
    }
    $('toggle-cams').addEventListener('click', () => {
      const box = $('cams-box'); const opening = box.hidden;
      box.hidden = !opening;
      $('toggle-cams').textContent = opening ? '[hide cams]' : '[cams]';
      $('toggle-cam-auto').hidden = !opening;
      if (opening) renderCams();
      else if (camAutoTimer) { clearInterval(camAutoTimer); camAutoTimer = null; $('toggle-cam-auto').textContent = '[auto 5m: off]'; }
    });
    $('toggle-cam-auto').addEventListener('click', () => {
      if (camAutoTimer) {
        clearInterval(camAutoTimer); camAutoTimer = null;
        $('toggle-cam-auto').textContent = '[auto 5m: off]';
      } else {
        camAutoTimer = setInterval(renderCams, 5 * 60 * 1000);
        $('toggle-cam-auto').textContent = '[auto 5m: on]';
      }
    });
    $('toggle-theme').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const autoMode = isDarkOutside(new Date(), state.report) ? 'dark' : 'light';
      // Always flip visibly on click; return to 'auto' when flipping back to what the sun matches
      const wanted = cur === 'dark' ? 'light' : 'dark';
      themePref = (themePref !== 'auto' && wanted === autoMode) ? 'auto' : wanted;
      applyTheme();
      try {
        if (themePref === 'auto') localStorage.removeItem(THEME_KEY);
        else localStorage.setItem(THEME_KEY, themePref);
      } catch {}
    });
    $('toggle-wear-plan').addEventListener('click', () => {
      state.includeWear = !state.includeWear;
      $('toggle-wear-plan').textContent = state.includeWear ? `[+wear $${CONFIG.wearPerMile.toFixed(2)}/mi: on]` : `[+wear $${CONFIG.wearPerMile.toFixed(2)}/mi]`;
      recomputeAndRender(false);
    });
    $('copy-summary').addEventListener('click', async () => {
      const row = getSelectedRow(); if (!row || !state.bundle) return;
      const txt = buildShareText(row, state.bundle, state);
      try {
        await navigator.clipboard.writeText(txt);
        $('copy-summary').textContent = '[copied!]';
        setTimeout(() => { $('copy-summary').textContent = '[copy]'; }, 1600);
      } catch {
        $('copy-summary').textContent = '[copy failed]';
      }
    });
    document.querySelectorAll('[data-mlayer]').forEach((btn) => btn.addEventListener('click', () => {
      const k = btn.dataset.mlayer;
      state.mapLayers[k] = !state.mapLayers[k];
      btn.classList.toggle('active', state.mapLayers[k]);
      recomputeAndRender(false);
    }));
    $('toggle-fresh').addEventListener('click', () => { $('fresh-panel').hidden = !$('fresh-panel').hidden; });
    $('toggle-settings').addEventListener('click', () => { $('settings-panel').hidden = !$('settings-panel').hidden; });
    $('close-settings').addEventListener('click', () => { $('settings-panel').hidden = true; });
    $('toggle-detours').addEventListener('click', () => { showDetoursManual = !showDetoursManual; renderDetours(); });
    $('toggle-lookup').addEventListener('click', () => {
      $('lookup-panel').hidden = !$('lookup-panel').hidden;
      if (!$('lookup-panel').hidden) ensureEpaCatalog();
    });
    $('close-lookup').addEventListener('click', () => { $('lookup-panel').hidden = true; });
    $('toggle-keys').addEventListener('click', () => { $('keys-panel').hidden = !$('keys-panel').hidden; });
    $('close-keys').addEventListener('click', () => { $('keys-panel').hidden = true; });
    $('save-keys').addEventListener('click', () => {
      saveStore(KEY_STORAGE, { tomtom: $('key-tomtom').value.trim(), eia: $('key-eia').value.trim(), epaProxy: $('key-epa-proxy').value.trim() });
      try { localStorage.removeItem('go_spokane_eia_v2'); } catch {}
      $('keys-panel').hidden = true; refresh(false);
    });
    $('clear-keys').addEventListener('click', () => {
      $('key-tomtom').value = ''; $('key-eia').value = ''; $('key-epa-proxy').value = '';
      saveStore(KEY_STORAGE, {}); try { localStorage.removeItem('go_spokane_eia_v2'); } catch {}
      refresh(false);
    });
    $('exp-csv').addEventListener('click', () => exportData('csv'));
    $('exp-tsv').addEventListener('click', () => exportData('tsv'));
    $('exp-json').addEventListener('click', () => exportData('json'));

    // Register minimal network-first service worker for offline reload on the pass
    if (typeof navigator !== 'undefined' && navigator.serviceWorker && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    setTab(activeTab);
    renderSummaryStrip();
    refresh(true);
    loadHistory();
  }

  if (typeof document !== 'undefined' && !isNodeEnv()) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initBrowser);
    else initBrowser();
  }

  const API = {
    SUMMARY_HEADERS, escapeHtml, safeUrl, loadDotEnv, getPtParts, ptWallToDate,
    formatHourShort, formatDuration, formatDelta, formatPtIso, formatShortRange, shortNwsArea, wmoLabel,
    haversineKm, getVehicleById, matchKnownCity, isSeattleSpokanePair,
    buildPresetRoute, sampleRouteWaypoints, buildCustomRoute,
    filterAlertsForRoute, parseAmtrakTrain, fetchEiaGas, fetchTomTomTraffic,
    buildDepartureSlots, slotForHour, computeEnergy, modeledTraffic, evaluateSlot, pickBestRow,
    buildReport, buildDetourSummaries, serializeDelimited, parseTsv,
    buildHourlyExportRecords, buildSummaryRecord, fetchAllData, isValidGasObj,
    renderMapSvg, renderTripProfileSvg, renderTripLegsSvg,
    renderRiskChartSvg, renderPassChartSvg, renderHistorySparklineSvg, renderHistoryTrendSvg,
    renderHistoryHeatmapSvg, renderWeeklyTrafficSvg,
    buildConditionCallouts, buildMapsLinks, buildShareText, parseDepartParam, isDarkOutside,
    gasBuddyUrl, mapsGasUrl, evChargerUrl,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.GO_SPOKANE_APP = API;
})(typeof globalThis !== 'undefined' ? globalThis : window);
