'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CONFIG = require('./config.js');
const app = require('./app.js');
const { parseArgs, upsertDelimited, mergeSlotRecord } = require('./snapshot.js');
const { parseWcfDate, parseGoogleMoney, parseCsvLine } = require('./fetch-extras.js');

function makeClearWeather(now, route) {
  const rt = route || app.buildPresetRoute('i90', false);
  const slots = app.buildDepartureSlots(now);
  return rt.waypoints.map((wp) => {
    const byHour = Object.create(null);
    for (const s of slots) {
      for (let extra = 0; extra <= 10; extra++) {
        const p = app.getPtParts(new Date(s.departDate.getTime() + extra * 3600000));
        byHour[p.hourKey] = {
          tempF: wp.isPass ? 40 : 50,
          precipIn: 0, snowIn: 0, code: 0, gustMph: 8, visMi: 10,
          isDay: p.hour >= 8 && p.hour <= 16,
        };
      }
    }
    return { waypoint: wp, byHour };
  });
}

function makeBaseBundle(now, overrides) {
  const route = (overrides && overrides.route) || app.buildPresetRoute('i90', false);
  const pass = {
    name: 'Snoqualmie Pass I-90', elevationFt: 3022,
    weather: 'Clear', roadCondition: 'Bare and dry',
    ebDirection: 'Eastbound', ebRestriction: 'No restrictions',
    wbDirection: 'Westbound', wbRestriction: 'No restrictions',
    closedEb: false, closedWb: false, closed: false,
    lat: 47.41, lon: -121.406,
  };
  return {
    fetchedAt: now, route, allPasses: [pass], allAlerts: [], pass,
    summit: { tempF: 40, windMph: 5, windDir: 'W', visibilityMi: 10 },
    alerts: [], nwsAlerts: [], weather: makeClearWeather(now, route),
    nwac: { zone: 'Snoqualmie Pass', danger: 'low', link: 'https://nwac.us/' },
    gas: { wa: 4.0, waPrev: 4.1, seattle: 4.3, seattlePrev: 4.4, period: '2026-12-21', live: true },
    osrm: { distanceMiles: route.distanceMiles, rawMinutes: 309 },
    tomtom: null, amtrak: null, extras: null,
    distanceMiles: route.distanceMiles, status: { 'wsdot-pass': 'ok' },
    ...(overrides || {}),
  };
}

test('config has 3 SEA<->GEG corridors and default 2020-2024 4Runner', () => {
  assert.deepEqual(Object.keys(CONFIG.corridors), ['i90', 'us2', 'i84']);
  assert.equal(CONFIG.corridors.i90.waypoints.length, 6);
  assert.equal(CONFIG.corridors.us2.passElevationFt, 4061);
  assert.ok(CONFIG.corridors.i84.nwsStates.includes('OR'));
  const def = app.getVehicleById(CONFIG.defaultVehicleId);
  assert.equal(def.id, '4runner-2020-2024');
  assert.equal(def.drive, '4WD');
  assert.equal(def.tankGal, 23);
  assert.ok(CONFIG.vehicles.length >= 20);
});

test('ptWallToDate round-trips in PST and PDT', () => {
  assert.equal(app.getPtParts(app.ptWallToDate(2026, 12, 22, 14)).hourKey, '2026-12-22T14:00');
  assert.equal(app.getPtParts(app.ptWallToDate(2026, 7, 15, 9)).hourKey, '2026-07-15T09:00');
});

test('buildPresetRoute reverses waypoints, offsets, direction, and fuel stops', () => {
  const eb = app.buildPresetRoute('i90', false);
  const wb = app.buildPresetRoute('i90', true);
  assert.equal(eb.dirCode, 'EB');
  assert.equal(wb.dirCode, 'WB');
  assert.equal(wb.pairLabel, 'GEG -> SEA');
  assert.equal(wb.waypoints[0].short, 'GEG');
  assert.equal(wb.waypoints[0].offsetHours, 0);
  assert.equal(wb.waypoints[5].short, 'SEA');
  assert.equal(wb.waypoints[5].offsetHours, 4.35);
  assert.equal(wb.fuelStops[0].city, 'Spokane');
  assert.equal(wb.fuelStops[0].miles, 0);
});

test('isSeattleSpokanePair detects forward, reversed, and non-matching pairs', () => {
  assert.deepEqual(app.isSeattleSpokanePair('Seattle, WA', 'Spokane, WA'), { reversed: false });
  assert.deepEqual(app.isSeattleSpokanePair('spokane', 'sea'), { reversed: true });
  assert.equal(app.isSeattleSpokanePair('Bellingham, WA', 'Spokane, WA'), null);
});

test('buildCustomRoute samples 6 waypoints and matches nearby WSDOT pass', () => {
  const origin = { label: 'Everett, WA', name: 'Everett', state: 'WA', short: 'PAE', lat: 47.979, lon: -122.202 };
  const dest = { label: 'Wenatchee, WA', name: 'Wenatchee', state: 'WA', short: 'EAT', lat: 47.423, lon: -120.310 };
  const osrm = {
    distanceMiles: 120, rawMinutes: 160,
    coords: [[-122.202, 47.979], [-121.6, 47.85], [-121.09, 47.745], [-120.66, 47.59], [-120.31, 47.423]],
  };
  const passes = [{ name: 'Stevens Pass US 2', elevationFt: 4061, lat: 47.745, lon: -121.093 }];
  const rt = app.buildCustomRoute(origin, dest, osrm, passes);
  assert.equal(rt.isCustom, true);
  assert.equal(rt.waypoints.length, 6);
  assert.match(rt.passName, /Stevens Pass/);
  assert.equal(rt.waypoints.find((w) => w.isPass).elevM, 1238);
});

test('modeledTraffic handles Fri PM, winter EB ski, and WB arrival/ski-return', () => {
  const eb = app.buildPresetRoute('i90', false);
  const wb = app.buildPresetRoute('i90', true);
  assert.ok(app.modeledTraffic({ weekday: 'Fri', hour: 16, month: 12 }, eb).minutes >= 45);
  assert.ok(
    app.modeledTraffic({ weekday: 'Sat', hour: 8, month: 1 }, eb).minutes >
    app.modeledTraffic({ weekday: 'Sat', hour: 8, month: 7 }, eb).minutes
  );
  // Leaving Spokane Sunday 12:00p -> arrives Seattle/pass ~3:30p winter ski return
  const sunNoon = { weekday: 'Sun', hour: 12, month: 1, departDate: app.ptWallToDate(2026, 1, 18, 12) };
  const sunNoonSummer = { weekday: 'Sun', hour: 12, month: 7, departDate: app.ptWallToDate(2026, 7, 19, 12) };
  assert.ok(app.modeledTraffic(sunNoon, wb).minutes > app.modeledTraffic(sunNoonSummer, wb).minutes);
});

test('evaluateSlot scores clear trip GOOD, closed direction CLOSED, respects WB direction', () => {
  const now = app.ptWallToDate(2026, 12, 22, 10);
  const vehicle = app.getVehicleById('4runner-2020-2024');
  const opts = { vehicle, mpg: 20, gasPrice: 4.0 };
  const base = makeBaseBundle(now);
  assert.equal(app.buildReport(base, opts, now).nowRow.status, 'GOOD');

  // EB closed only: EB -> CLOSED, WB -> still GOOD
  const ebClosedPass = { ...base.pass, closedEb: true, ebRestriction: 'CLOSED for blasting' };
  const ebRep = app.buildReport(makeBaseBundle(now, { pass: ebClosedPass }), opts, now);
  assert.equal(ebRep.nowRow.status, 'CLOSED');
  const wbRoute = app.buildPresetRoute('i90', true);
  const wbRep = app.buildReport(makeBaseBundle(now, { route: wbRoute, pass: ebClosedPass }), opts, now);
  assert.equal(wbRep.nowRow.status, 'GOOD');
});

test('evaluateSlot applies AWD/4WD exemption vs all-vehicle chains', () => {
  const now = app.ptWallToDate(2026, 12, 22, 10);
  const v4 = app.getVehicleById('4runner-2020-2024');
  const v2 = app.getVehicleById('corolla-sedan');
  const exemptPass = { ...makeBaseBundle(now).pass, ebRestriction: 'Chains Required on all vehicles except all-wheel drive.' };
  const allPass = { ...makeBaseBundle(now).pass, ebRestriction: 'Chains Required on all vehicles.' };
  const r4Ex = app.buildReport(makeBaseBundle(now, { pass: exemptPass }), { vehicle: v4, mpg: 18, gasPrice: 4 }, now);
  const r2Ex = app.buildReport(makeBaseBundle(now, { pass: exemptPass }), { vehicle: v2, mpg: 38, gasPrice: 4 }, now);
  const r4All = app.buildReport(makeBaseBundle(now, { pass: allPass }), { vehicle: v4, mpg: 18, gasPrice: 4 }, now);
  assert.ok(r4Ex.nowRow.passMin < r2Ex.nowRow.passMin);
  assert.equal(r4All.nowRow.passMin, r2Ex.nowRow.passMin);
});

test('buildDetourSummaries compares all 3 corridors with I-90 closed & US-2 open', () => {
  const now = app.ptWallToDate(2026, 12, 22, 10);
  const bundle = makeBaseBundle(now, {
    allPasses: [
      { ...makeBaseBundle(now).pass, closedEb: true, ebRestriction: 'CLOSED' },
      { ...makeBaseBundle(now).pass, name: 'Stevens Pass US 2', closedEb: false, ebRestriction: 'No restrictions' },
    ],
  });
  const det = app.buildDetourSummaries(bundle, { mpg: 20, gasPrice: 4 });
  assert.equal(det.length, 3);
  assert.equal(det.find((d) => d.id === 'i90').stateTag, 'CLOSED');
  assert.equal(det.find((d) => d.id === 'us2').stateTag, 'GOOD');
  assert.ok(det.find((d) => d.id === 'i84').deltaMin > 200);
});

test('parseAmtrakTrain picks active enroute train and computes delay minutes', () => {
  const now = new Date('2026-12-22T19:30:00Z');
  const list = [
    {
      trainID: '7-20', trainState: 'Active', eventName: 'Everett',
      stations: [
        { code: 'SPK', status: 'Departed', schDep: '2026-12-22T03:19:00-08:00', dep: '2026-12-22T06:26:00-08:00' },
        { code: 'SEA', status: 'Enroute', schArr: '2026-12-22T11:29:00-08:00', arr: '2026-12-22T14:15:00-08:00' },
      ],
    },
    {
      trainID: '7-21', trainState: 'Active', eventName: 'Wolf Point',
      stations: [
        { code: 'SEA', status: 'Enroute', schArr: '2026-12-23T11:29:00-08:00', arr: '2026-12-23T11:29:00-08:00' },
      ],
    },
  ];
  const picked = app.parseAmtrakTrain(list, '7', 'SPK', 'SEA', now);
  assert.equal(picked.trainId, '7-20');
  assert.equal(picked.arrDelayMin, 166);
});

test('fetch-extras parseWcfDate, parseGoogleMoney, and parseCsvLine work cleanly', () => {
  assert.equal(parseWcfDate('/Date(1700000000000-0800)/'), new Date(1700000000000).toISOString());
  assert.equal(parseGoogleMoney({ units: '3', nanos: 899000000 }), 3.899);
  assert.equal(parseGoogleMoney(null), null);
  assert.deepEqual(parseCsvLine('2024,"Toyota","4Runner, 4WD",18'), ['2024', 'Toyota', '4Runner, 4WD', '18']);
});

test('parseTsv round-trips serializeDelimited output', () => {
  const tsv = app.serializeDelimited(['a', 'b'], [{ a: '1', b: 'hello' }, { a: '2', b: 'world' }], '\t');
  assert.deepEqual(app.parseTsv(tsv), [{ a: '1', b: 'hello' }, { a: '2', b: 'world' }]);
});

test('buildDepartureSlots defaults to 10 days (240h) and honors numDays', () => {
  const now = app.ptWallToDate(2026, 12, 22, 11);
  const s10 = app.buildDepartureSlots(now);
  assert.equal(s10.length, 240);
  assert.equal(new Set(s10.map((s) => s.dayKey)).size, 10);
  const s3 = app.buildDepartureSlots(now, 'America/Los_Angeles', 3);
  assert.equal(s3.length, 72);
  assert.equal(app.slotForHour(6), 'am');
  assert.equal(app.slotForHour(12), 'mid');
  assert.equal(app.slotForHour(18), 'pm');
  assert.equal(app.slotForHour(1), 'night');
});

test('computeEnergy handles gas and EV cold-weather penalty + charging stops', () => {
  const gas = app.computeEnergy(280, app.getVehicleById('4runner-2020-2024'), 20, 4.0, 28);
  assert.equal(gas.isEv, false);
  assert.equal(gas.cost, 56);
  assert.equal(gas.stops, 0);

  const ev = app.getVehicleById('ev-model-y-lr');
  const warm = app.computeEnergy(280, ev, 3.4, 0.12, 65);
  const cold = app.computeEnergy(280, ev, 3.4, 0.12, 28);
  assert.equal(warm.isEv, true);
  assert.ok(cold.coldPenaltyPct >= 14);
  assert.ok(cold.units > warm.units);
  assert.ok(cold.stops >= 1);
});

test('SVG map, charts, and history sparkline render valid svg markup', () => {
  const now = app.ptWallToDate(2026, 12, 22, 10);
  const bundle = makeBaseBundle(now);
  const vehicle = app.getVehicleById('4runner-2020-2024');
  const rep = app.buildReport(bundle, { vehicle, mpg: 18, gasPrice: 4 }, now);
  const det = app.buildDetourSummaries(bundle, { vehicle, mpg: 18, gasPrice: 4 });
  assert.match(app.renderMapSvg(bundle, rep.nowRow, det), /^<svg[\s\S]*<\/svg>$/);
  assert.match(app.renderTripProfileSvg(rep.nowRow, bundle.route), /^<svg[\s\S]*<\/svg>$/);
  assert.match(app.renderTripLegsSvg(rep.nowRow, bundle.route), /^<svg[\s\S]*<\/svg>$/);
  assert.match(app.renderRiskChartSvg(rep.rows, rep.nowRow.hourKey), /^<svg[\s\S]*<\/svg>$/);
  assert.match(app.renderPassChartSvg(rep.rows, rep.nowRow.hourKey), /^<svg[\s\S]*<\/svg>$/);
  assert.match(app.renderHistorySparklineSvg([{ run_at_pt: '2026-12-22 06:00 PT', now_risk_pct: '20', now_status: 'GOOD' }, { run_at_pt: '2026-12-22 12:00 PT', now_risk_pct: '40', now_status: 'FAIR' }]), /^<svg[\s\S]*<\/svg>$/);
  assert.match(app.renderHistoryTrendSvg([{ run_at_pt: '2026-12-22 06:00 PT', now_dur_min: '250', pass_temp_f: '28' }, { run_at_pt: '2026-12-22 12:00 PT', now_dur_min: '275', pass_temp_f: '31' }]), /^<svg[\s\S]*<\/svg>$/);
  assert.match(app.renderWeeklyTrafficSvg(bundle.route, 12), /^<svg[\s\S]*<\/svg>$/);
});

test('evaluateSlot uses BAD label for 45-69 risk tier (not ROUGH)', () => {
  const now = app.ptWallToDate(2026, 12, 22, 10);
  const v = app.getVehicleById('4runner-2020-2024');
  const reqPass = { ...makeBaseBundle(now).pass, roadCondition: 'Snow and slush', ebRestriction: 'Traction tires required' };
  const det = app.buildDetourSummaries(makeBaseBundle(now, { allPasses: [reqPass] }), { vehicle: v, mpg: 18, gasPrice: 4 });
  assert.equal(det.find((d) => d.id === 'i90').stateTag, 'BAD');
});

test('parseDepartParam handles ISO, shorthand, day-prefixed, relative, and keywords', () => {
  const now = app.ptWallToDate(2026, 12, 22, 12);
  const v = app.getVehicleById('4runner-2020-2024');
  const rep = app.buildReport(makeBaseBundle(now), { vehicle: v, mpg: 18, gasPrice: 4 }, now);
  assert.equal(app.parseDepartParam('4pm', rep), '2026-12-22T16:00');
  assert.equal(app.parseDepartParam('16:00', rep), '2026-12-22T16:00');
  assert.equal(app.parseDepartParam('today-4p', rep), '2026-12-22T16:00');
  assert.equal(app.parseDepartParam('2026-12-22T16', rep), '2026-12-22T16:00');
  assert.equal(app.parseDepartParam('2026-12-23T08:00', rep), '2026-12-23T08:00');
  assert.equal(app.parseDepartParam('tmrw-8am', rep), '2026-12-23T08:00');
  assert.equal(app.parseDepartParam('8am', rep), '2026-12-23T08:00'); // past today -> tomorrow
  assert.equal(app.parseDepartParam('+2h', rep), '2026-12-22T14:00');
  assert.equal(app.parseDepartParam('now', rep), '2026-12-22T12:00');
  assert.equal(app.parseDepartParam('bogus', rep), null);
});

test('isDarkOutside follows report sunrise/sunset and falls back to PT hour', () => {
  const sr = app.ptWallToDate(2026, 12, 22, 8).getTime();
  const ss = app.ptWallToDate(2026, 12, 22, 16).getTime();
  const rep = { nowRow: { daylight: { sunriseMs: sr, sunsetMs: ss } } };
  assert.equal(app.isDarkOutside(app.ptWallToDate(2026, 12, 22, 6), rep), true);
  assert.equal(app.isDarkOutside(app.ptWallToDate(2026, 12, 22, 12), rep), false);
  assert.equal(app.isDarkOutside(app.ptWallToDate(2026, 12, 22, 17), rep), true);
  assert.equal(app.isDarkOutside(app.ptWallToDate(2026, 12, 22, 12), null), false);
  assert.equal(app.isDarkOutside(app.ptWallToDate(2026, 12, 22, 21), null), true);
});

test('isValidGasObj rejects boolean true and accepts valid EIA object', () => {
  assert.equal(app.isValidGasObj(true), false);
  assert.equal(app.isValidGasObj(null), false);
  assert.equal(app.isValidGasObj({ wa: NaN, seattle: 4.3 }), false);
  assert.equal(app.isValidGasObj({ wa: 4.06, seattle: 4.368, live: true }), true);
});

test('buildConditionCallouts emits only relevant hazards and buildShareText formats cleanly', () => {
  const now = app.ptWallToDate(2026, 12, 22, 10);
  const bundle = makeBaseBundle(now);
  const v = app.getVehicleById('4runner-2020-2024');
  const rep = app.buildReport(bundle, { vehicle: v, mpg: 18, gasPrice: 4 }, now);
  // Clear warm trip (even with routine Moderate AQI 57) -> 0 callouts
  assert.equal(app.buildConditionCallouts({ ...rep.nowRow, maxAqi: 57 }, bundle, v).length, 0);

  // Smoky, windy, low-vis, chains-required trip -> callouts fired
  const bad = { ...rep.nowRow, maxAqi: 165, maxPm25: 80, aqiWhere: 'ELN', passFreezingLevelFt: 2800 };
  bad.waypoints = bad.waypoints.map((w, i) => i === 2 ? { ...w, wx: { ...w.wx, gustMph: 48, visMi: 0.8 } } : w);
  const badBundle = { ...bundle, pass: { ...bundle.pass, ebRestriction: 'Chains required on all vehicles except all-wheel drive' } };
  const cs = app.buildConditionCallouts(bad, badBundle, v);
  assert.ok(cs.some((c) => /AQI 165/.test(c.text)));
  assert.ok(cs.some((c) => /48 mph/.test(c.text)));
  assert.ok(cs.some((c) => /0\.8 mi/.test(c.text)));
  assert.ok(cs.some((c) => /WA law/.test(c.text)));
  assert.ok(cs.some((c) => /Freezing level/.test(c.text)));

  const share = app.buildShareText(rep.nowRow, bundle, { tripMult: 1 });
  assert.match(share, /SEA -> GEG/);
  assert.equal(app.renderHistoryHeatmapSvg([
    { run_at_pt: '2026-12-22 06:00 PT', now_risk_pct: '20' },
    { run_at_pt: '2026-12-22 12:00 PT', now_risk_pct: '30' },
    { run_at_pt: '2026-12-22 18:00 PT', now_risk_pct: '50' },
    { run_at_pt: '2026-12-23 06:00 PT', now_risk_pct: '10' },
  ]).startsWith('<svg'), true);
});

test('escapeHtml, safeUrl, and serializeDelimited sanitize cleanly', () => {
  assert.equal(app.escapeHtml('<script>"&\'</script>'), '&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;');
  assert.equal(app.safeUrl('javascript:alert(1)'), '#');
  assert.equal(app.serializeDelimited(['a', 'b'], [{ a: 'x, "y"', b: '1\t2\n3' }], ','), 'a,b\n"x, ""y""",1 2 3\n');
  assert.equal(app.serializeDelimited(['a', 'b'], [{ a: 'x', b: '1\t2' }], '\t'), 'a\tb\nx\t1 2\n');
});

test('buildSummaryRecord covers SUMMARY_HEADERS and snapshot parseArgs handles reverse/corridor', () => {
  const now = app.ptWallToDate(2026, 12, 22, 10);
  const bundle = makeBaseBundle(now);
  const state = { vehicle: app.getVehicleById('4runner-2020-2024'), mpg: 18, gasPrice: 4, tripMult: 1 };
  const rec = app.buildSummaryRecord(app.buildReport(bundle, state, now), state, bundle);
  assert.ok(app.SUMMARY_HEADERS.length >= 90);
  for (const h of app.SUMMARY_HEADERS) {
    assert.ok(Object.prototype.hasOwnProperty.call(rec, h), `missing ${h}`);
  }
  const args = parseArgs(['--reverse', '--corridor', 'us2', '--out', 'x.csv', '--append']);
  assert.equal(args.from, 'Spokane, WA');
  assert.equal(args.to, 'Seattle, WA');
  assert.equal(args.corridor, 'us2');
  assert.equal(args.format, 'csv');
  assert.equal(args.append, true);
  assert.throws(() => parseArgs(['--nope']));
});

test('upsertDelimited deduplicates same slot, merges hazards, and migrates headers', () => {
  const os = require('node:os');
  const tmp = path.join(os.tmpdir(), `gs-upsert-${Date.now()}.tsv`);
  try {
    // Seed legacy 4-col header (missing date_pt/slot)
    fs.writeFileSync(tmp, 'run_at_pt\troute\tcorridor\tpass_closed\twsdot_blasting\tcorridor_min_vis_mi\tworst_today_status\n' +
      '2026-12-22 12:02 PT\tSEA -> GEG\ti90\tyes\t2\t1.5\tBAD\n', 'utf8');
    const hdrs = ['date_pt', 'slot', 'run_at_pt', 'route', 'corridor', 'pass_closed', 'wsdot_blasting', 'corridor_min_vis_mi', 'worst_today_status', 'new_col'];
    // Same slot (mid) -> updates in place, retains pass_closed=yes, max blasting=2, min vis=1.5, worst=BAD
    const r1 = upsertDelimited(tmp, hdrs, {
      run_at_pt: '2026-12-22 12:45 PT', route: 'SEA -> GEG', corridor: 'i90',
      pass_closed: 'no', wsdot_blasting: '0', corridor_min_vis_mi: '8.0', worst_today_status: 'GOOD', new_col: 'ok',
    }, '\t');
    assert.equal(r1.action, 'updated');
    assert.equal(r1.totalRows, 1);
    let parsed = app.parseTsv(fs.readFileSync(tmp, 'utf8'));
    assert.equal(parsed[0].pass_closed, 'yes');
    assert.equal(parsed[0].wsdot_blasting, '2');
    assert.equal(parsed[0].corridor_min_vis_mi, '1.5');
    assert.equal(parsed[0].worst_today_status, 'BAD');
    assert.equal(parsed[0].new_col, 'ok');
    assert.equal(parsed[0].slot, 'mid');

    // Different slot (pm) -> appends 2nd row
    const r2 = upsertDelimited(tmp, hdrs, {
      run_at_pt: '2026-12-22 18:05 PT', route: 'SEA -> GEG', corridor: 'i90',
      pass_closed: 'no', wsdot_blasting: '0', corridor_min_vis_mi: '10.0', worst_today_status: 'GOOD', new_col: 'pm',
    }, '\t');
    assert.equal(r2.action, 'appended');
    assert.equal(r2.totalRows, 2);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
});

test('index.html has every DOM id referenced by app.js', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert.match(html, /<script src="config\.js"><\/script>/);
  assert.match(html, /<script src="app\.js"><\/script>/);
  const combined = html + '\n' + js;
  const ids = [...new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];
  assert.ok(ids.length > 30);
  for (const id of ids) {
    assert.ok(combined.includes(`id="${id}"`), `missing DOM id: ${id}`);
  }
});
