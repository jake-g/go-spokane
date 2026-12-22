#!/usr/bin/env node
/* go-spokane CLI snapshot logger (Node 18+, zero npm dependencies)
 * Reuses config.js and app.js directly so logged rows match the web UI.
 *
 * By default, upserts by (date_pt, slot, route, corridor) where slot is:
 *   am (04–09 PT), mid (10–15 PT), pm (16–21 PT), night (22–03 PT)
 * Re-running inside the same slot updates that row in place (accumulating
 * peak/hazard columns so brief closures or spikes aren't lost) and migrates
 * the header automatically whenever new columns are added.
 *
 * Usage:
 *   node snapshot.js [--out data/log.tsv] [--format tsv|csv] [--append]
 *                    [--hourly-out data/hourly.tsv]
 *                    [--from "Seattle, WA"] [--to "Spokane, WA"]
 *                    [--corridor i90|us2|i84] [--reverse]
 *                    [--vehicle 4runner-2020-2024] [--mpg 18]
 *                    [--gas-source wa|seattle] [--stdout]
 *
 * Optional env vars: TOMTOM_API_KEY, EIA_API_KEY
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const CONFIG = require('./config.js');
const app = require('./app.js');

const YES_OR_COLS = new Set([
  'pass_closed', 'pass_closed_eb', 'pass_closed_wb',
  'pass_chains_required', 'pass_traction_required', 'stevens_closed',
]);
const MAX_NUM_COLS = new Set([
  'wsdot_alerts', 'wsdot_major', 'wsdot_blasting', 'wsdot_crashes', 'nws_alerts',
  'max_aqi', 'max_pm25', 'corridor_max_gust_mph',
  'pass_snow_24h_in', 'pass_precip_24h_in', 'pass_snow_72h_in',
  'now_risk_pct', 'worst_today_risk_pct', 'worst_today_dur_min', 'wa_passes_closed_count',
]);
const MIN_NUM_COLS = new Set(['corridor_min_vis_mi']);
const STATUS_RANK = { GOOD: 0, FAIR: 1, ROUGH: 2, BAD: 2, AVOID: 3, CLOSED: 4 };

function parseArgs(argv) {
  const opts = {
    out: 'data/log.tsv',
    format: null,
    append: false,
    hourlyOut: null,
    from: CONFIG.defaultOrigin,
    to: CONFIG.defaultDestination,
    corridor: CONFIG.defaultCorridorId,
    reverse: false,
    vehicle: CONFIG.defaultVehicleId,
    mpg: null,
    gasSource: 'wa',
    stdout: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (a === '--format' && argv[i + 1]) opts.format = argv[++i].toLowerCase();
    else if (a === '--append') opts.append = true;
    else if (a === '--hourly-out' && argv[i + 1]) opts.hourlyOut = argv[++i];
    else if (a === '--from' && argv[i + 1]) opts.from = argv[++i];
    else if (a === '--to' && argv[i + 1]) opts.to = argv[++i];
    else if (a === '--corridor' && argv[i + 1]) opts.corridor = argv[++i].toLowerCase();
    else if (a === '--reverse') opts.reverse = true;
    else if (a === '--vehicle' && argv[i + 1]) opts.vehicle = argv[++i];
    else if (a === '--mpg' && argv[i + 1]) opts.mpg = Number(argv[++i]);
    else if (a === '--gas-source' && argv[i + 1]) opts.gasSource = argv[++i];
    else if (a === '--stdout') opts.stdout = true;
    else if (a === '-h' || a === '--help') {
      process.stdout.write(
        'Usage: node snapshot.js [--out data/log.tsv] [--format tsv|csv] [--append] ' +
          '[--hourly-out path] [--from city] [--to city] [--corridor i90|us2|i84] ' +
          '[--reverse] [--vehicle id] [--mpg N] [--gas-source wa|seattle] [--stdout]\n'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (opts.reverse) [opts.from, opts.to] = [opts.to, opts.from];
  if (!opts.format) opts.format = opts.out.endsWith('.csv') ? 'csv' : 'tsv';
  if (opts.format !== 'csv' && opts.format !== 'tsv') {
    throw new Error(`Unsupported format: ${opts.format} (use csv or tsv)`);
  }
  return opts;
}

function parseCsvRows(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').filter((l) => l.length > 0);
  if (lines.length < 2) return [];
  const split = (line) => {
    const out = []; let cur = ''; let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') q = false;
        else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  };
  const headers = split(lines[0]);
  return lines.slice(1).map((l) => {
    const vals = split(l);
    const obj = {};
    headers.forEach((h, i) => { obj[h] = vals[i] ?? ''; });
    return obj;
  });
}

function backfillCalendar(rec) {
  const out = { ...rec };
  const m = String(out.run_at_pt || '').match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):/);
  if (m) {
    if (!out.date_pt) out.date_pt = `${m[1]}-${m[2]}-${m[3]}`;
    if (!out.slot) out.slot = app.slotForHour(Number(m[4]));
    if (!out.month) out.month = String(Number(m[2]));
    if (!out.weekday) {
      const d = app.ptWallToDate(Number(m[1]), Number(m[2]), Number(m[3]), 12);
      out.weekday = app.getPtParts(d).weekday;
    }
    if (!out.is_weekend) out.is_weekend = (out.weekday === 'Sat' || out.weekday === 'Sun') ? 'yes' : 'no';
  }
  return out;
}

function slotKey(rec) {
  const r = backfillCalendar(rec);
  return `${r.date_pt || ''}|${r.slot || ''}|${r.route || ''}|${r.corridor || ''}`;
}

function mergeSlotRecord(prev, next) {
  const out = { ...prev, ...next };
  for (const col of YES_OR_COLS) {
    if (prev[col] === 'yes' || next[col] === 'yes') out[col] = 'yes';
  }
  for (const col of MAX_NUM_COLS) {
    const a = prev[col] === '' || prev[col] == null ? NaN : Number(prev[col]);
    const b = next[col] === '' || next[col] == null ? NaN : Number(next[col]);
    if (Number.isFinite(a) && Number.isFinite(b)) out[col] = a > b ? prev[col] : next[col];
    else if (Number.isFinite(a)) out[col] = prev[col];
  }
  for (const col of MIN_NUM_COLS) {
    const a = prev[col] === '' || prev[col] == null ? NaN : Number(prev[col]);
    const b = next[col] === '' || next[col] == null ? NaN : Number(next[col]);
    if (Number.isFinite(a) && Number.isFinite(b)) out[col] = a < b ? prev[col] : next[col];
    else if (Number.isFinite(a)) out[col] = prev[col];
  }
  if ((STATUS_RANK[prev.worst_today_status] ?? -1) > (STATUS_RANK[next.worst_today_status] ?? -1)) {
    out.worst_today_status = prev.worst_today_status === 'ROUGH' ? 'BAD' : prev.worst_today_status;
  }
  return out;
}

function upsertDelimited(filePath, headers, record, delimiter) {
  const dir = path.dirname(filePath);
  if (dir && dir !== '.') fs.mkdirSync(dir, { recursive: true });
  let existing = [];
  if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
    const raw = fs.readFileSync(filePath, 'utf8');
    existing = (delimiter === '\t' ? app.parseTsv(raw) : parseCsvRows(raw)).map(backfillCalendar);
  }
  const incoming = backfillCalendar(record);
  const key = slotKey(incoming);
  const idx = existing.findIndex((r) => slotKey(r) === key);
  let action = 'appended';
  if (idx >= 0) {
    existing[idx] = mergeSlotRecord(existing[idx], incoming);
    action = 'updated';
  } else {
    existing.push(incoming);
  }
  // Normalize all rows to canonical header schema (migrates old headers cleanly)
  const normalized = existing.map((r) => {
    const row = {};
    for (const h of headers) row[h] = r[h] ?? '';
    return row;
  });
  fs.writeFileSync(filePath, app.serializeDelimited(headers, normalized, delimiter), 'utf8');
  return { action, totalRows: normalized.length, slot: incoming.slot };
}

function appendDelimited(filePath, headers, records, delimiter) {
  const dir = path.dirname(filePath);
  if (dir && dir !== '.') fs.mkdirSync(dir, { recursive: true });
  const exists = fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
  const full = app.serializeDelimited(headers, records, delimiter);
  const payload = exists ? full.split('\n').slice(1).join('\n') : full;
  fs.appendFileSync(filePath, payload, 'utf8');
}

async function main() {
  app.loadDotEnv();
  const opts = parseArgs(process.argv.slice(2));
  const delimiter = opts.format === 'csv' ? ',' : '\t';
  const vehicle = app.getVehicleById(opts.vehicle);
  const mpg = opts.mpg && opts.mpg > 0 ? opts.mpg : vehicle.defaultMpg;

  const bundle = await app.fetchAllData({
    origin: opts.from,
    dest: opts.to,
    corridorId: opts.corridor,
    keys: {
      tomtom: process.env.TOMTOM_API_KEY || '',
      eia: process.env.EIA_API_KEY || '',
    },
    useCache: false,
  });

  const gasPrice = opts.gasSource === 'seattle'
    ? Number(bundle.gas.seattle) : Number(bundle.gas.wa);
  const state = { vehicle, mpg, gasPrice, tripMult: 1 };
  const report = app.buildReport(bundle, state, bundle.fetchedAt);
  const summary = app.buildSummaryRecord(report, state, bundle);

  if (opts.stdout) {
    process.stdout.write(app.serializeDelimited(app.SUMMARY_HEADERS, [summary], delimiter));
  } else if (opts.append) {
    appendDelimited(opts.out, app.SUMMARY_HEADERS, [summary], delimiter);
    process.stdout.write(`appended 1 row -> ${opts.out} (${summary.run_at_pt} [${summary.slot}])\n`);
  } else {
    const res = upsertDelimited(opts.out, app.SUMMARY_HEADERS, summary, delimiter);
    process.stdout.write(
      `${res.action} slot ${summary.date_pt} ${res.slot} -> ${opts.out} (${res.totalRows} row${res.totalRows === 1 ? '' : 's'}, ${app.SUMMARY_HEADERS.length} cols | ` +
        `${summary.route} ${summary.corridor} | now=${summary.now_status} ${summary.now_dur_min}m | ` +
        `best_today=${summary.best_today_pt || 'none'} | gas=$${summary.est_gas_oneway_usd} | ` +
        `amtrak=${summary.amtrak_delay_min === '' ? 'n/a' : `${summary.amtrak_delay_min}m`})\n`
    );
  }

  if (opts.hourlyOut) {
    const hDelim = opts.hourlyOut.endsWith('.csv') ? ',' : '\t';
    const hourly = app.buildHourlyExportRecords(report, state, bundle);
    appendDelimited(opts.hourlyOut, Object.keys(hourly[0] || {}), hourly, hDelim);
    process.stdout.write(`appended ${hourly.length} hourly rows -> ${opts.hourlyOut}\n`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`snapshot failed: ${err.message}\n`);
    process.exit(1);
  });
}

module.exports = { parseArgs, upsertDelimited, mergeSlotRecord, backfillCalendar };
