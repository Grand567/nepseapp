// scripts/scanPresentMarket2026.mjs
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';
import { adjustPricesForCorporateActions } from '../src/utils/priceAdjustment.js';
import { bsToAd } from '../src/utils/bikramSambat.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const ohlcv = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz'))).toString('utf8'));
const broker = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse-alltime-broker-rollup.json.gz'))).toString('utf8'));
const rawDivs = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json'), 'utf8'));
const db = new Database(path.join(ROOT_DIR, 'proxy', 'data', 'drabyashree_ledger.db'), { readonly: true });
const fundMap = {};
for (const r of db.prepare('SELECT * FROM scrip_fundamentals').all()) fundMap[r.symbol] = r;
db.close();

function normalizeActions(list = []) {
  return (list || []).map((item) => {
    let bc = String(item.bookClosure || item.bookCloseDate || item.exDate || item.date || '').slice(0, 10);
    if (/^20[789]\d-\d{2}-\d{2}$/.test(bc)) { const c = bsToAd(bc); if (c) bc = c.toISOString().slice(0, 10); }
    const ann = String(item.announcementDate || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(bc)
      ? { date: bc, annDate: /^\d{4}-\d{2}-\d{2}$/.test(ann) ? ann : null, bonus: +item.bonusShare || 0, cash: +item.cashDividend || 0, totalYield: (+item.bonusShare || 0) + (+item.cashDividend || 0) }
      : null;
  }).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
}

const nepse = (ohlcv.stocks.NEPSE || []).map((c) => ({ d: c.d, c: +c.c })).filter((c) => c.c > 0).sort((a, b) => a.d.localeCompare(b.d));
const dtNow = nepse[nepse.length - 1].d;
const idxRet20 = ((nepse[nepse.length - 1].c - nepse[nepse.length - 21].c) / nepse[nepse.length - 21].c) * 100;

// Sector 20d return
const secR20 = {};
for (const sym of Object.keys(ohlcv.stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s))) {
  const c = ohlcv.stocks[sym];
  if (!c || c.length < 21) continue;
  const r20 = ((c[c.length - 1].c - c[c.length - 21].c) / c[c.length - 21].c) * 100;
  const sec = fundMap[sym]?.sector || 'Unknown';
  (secR20[sec] ||= []).push(r20);
}
const secAlphaMap = {};
for (const [sec, arr] of Object.entries(secR20)) {
  secAlphaMap[sec] = (arr.reduce((a, b) => a + b, 0) / arr.length) - idxRet20;
}

const p4Matches = [], youngBreakouts = [], upcomingDivPlays = [];

for (const sym of Object.keys(ohlcv.stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s))) {
  const raw = (ohlcv.stocks[sym] || []).map((c) => ({ date: c.d, open: +c.o || +c.c, high: +c.h || +c.c, low: +c.l || +c.c, close: +c.c, volume: +c.v || 0, turnover: +c.a || 0 }));
  if (raw.length < 45) continue;
  const actions = normalizeActions(rawDivs[sym]);
  const candles = adjustPricesForCorporateActions(raw, actions);
  const i = candles.length - 1;
  const c = candles[i];
  if (c.date < '2026-11-30') continue;

  let turn20 = 0, vol20 = 0, h20 = 0, l20 = Infinity, h252 = 0, l252 = Infinity;
  for (let k = Math.max(0, i - 251); k <= i; k++) {
    if (candles[k].high > h252) h252 = candles[k].high;
    if (candles[k].low < l252) l252 = candles[k].low;
    if (k >= i - 19) {
      turn20 += candles[k].turnover; vol20 += candles[k].volume;
      if (k < i) { if (candles[k].high > h20) h20 = candles[k].high; if (candles[k].low < l20) l20 = candles[k].low; }
    }
  }
  turn20 /= 20; vol20 /= 20;
  if (turn20 < 1_500_000 || vol20 <= 0) continue;

  const pos52w = h252 > l252 ? ((c.close - l252) / (h252 - l252)) * 100 : 50;
  const range20 = ((h20 - l20) / c.close) * 100;
  const rvol = c.volume / vol20;
  const ret20 = ((c.close - candles[Math.max(0, i - 20)].close) / candles[Math.max(0, i - 20)].close) * 100;
  const sec = fundMap[sym]?.sector || 'Unknown';
  const secAlpha = secAlphaMap[sec] ?? 0;

  // Broker stats
  const roll = broker.stocks?.[sym]?.dailyRollup || {};
  const bDates = Object.keys(roll).sort();
  if (bDates.length < 20) continue;
  const last10 = bDates.slice(-10), last20 = bDates.slice(-20);
  const agg = (dts) => {
    const m = new Map(); let gb = 0, cSum = 0;
    for (const dt of dts) {
      const day = roll[dt]; let dgb = 0, cq = 0;
      for (const b in day) { const [bq, sq] = day[b]; dgb += bq; cq += Math.min(bq, sq); m.set(b, (m.get(b) || 0) + (bq - sq)); }
      gb += dgb; cSum += (dgb > 0 ? cq / dgb : 0);
    }
    const vals = Array.from(m.values());
    const tb = vals.filter((x) => x > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    const ts = vals.filter((x) => x < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
    return { net: gb > 0 ? ((tb - ts) / gb) * 100 : 0, dom: ts > 0 ? tb / ts : 5, churn: (cSum / dts.length) * 100 };
  };
  const b10 = agg(last10), b20 = agg(last20);

  // Upcoming Book Closure or recent announcement
  const upBc = actions.find((a) => {
    const diff = Math.round((new Date(a.date).getTime() - new Date(c.date).getTime()) / 86400000);
    return diff >= 1 && diff <= 45;
  });

  const rec = {
    sym, sec, date: c.date, ltp: c.rawClose || c.close, pos52w, range20, rvol, ret20,
    turnL: turn20 / 1e5, secAlpha, b10Net: b10.net, b20Net: b20.net, churn10: b10.churn,
    ageDays: candles.length, upBc, eps: fundMap[sym]?.eps_ttm
  };

  if (pos52w >= 68 && b10.net >= 6 && b10.churn <= 28 && range20 <= 18 && (secAlpha >= 0 || ret20 >= 3)) {
    p4Matches.push(rec);
  }
  if (candles.length < 365 && b20.net >= 5 && b10.churn <= 28 && pos52w >= 45) {
    youngBreakouts.push(rec);
  }
  if (upBc && b10.net >= 4 && b10.churn <= 30) {
    upcomingDivPlays.push(rec);
  }
}

console.log(`=== PRESENT-DAY (${dtNow}) FAST SURGE & CATALYST CANDIDATES ===`);
console.log(`\n1. P4_LeaderNear52WHigh + LowChurn + 10dAccum (OOS 52% Win / 20% hit +20%+ in 35d): (${p4Matches.length})`);
p4Matches.sort((a, b) => b.b10Net - a.b10Net).slice(0, 12).forEach((x) => {
  console.log(`  ${x.sym.padEnd(7)} [${x.sec.slice(0, 16).padEnd(16)}] LTP=${x.ltp} | 52WPos=${x.pos52w.toFixed(0)}% | 20dRet=${x.ret20.toFixed(1)}% | 10dBkr=+${x.b10Net.toFixed(1)}% | Churn=${x.churn10.toFixed(1)}% | Turn=${x.turnL.toFixed(0)}L | EPS=${x.eps ?? 'N/A'}`);
});

console.log(`\n2. Young Post-IPO (<365d, Lift=1.78x) + 20dAccum + LowChurn: (${youngBreakouts.length})`);
youngBreakouts.sort((a, b) => b.b20Net - a.b20Net).slice(0, 10).forEach((x) => {
  console.log(`  ${x.sym.padEnd(7)} [${x.sec.slice(0, 16).padEnd(16)}] LTP=${x.ltp} | Age=${x.ageDays}d | 52WPos=${x.pos52w.toFixed(0)}% | 20dBkr=+${x.b20Net.toFixed(1)}% | Churn=${x.churn10.toFixed(1)}% | Turn=${x.turnL.toFixed(0)}L`);
});

console.log(`\n3. Pre-Book-Closure Window (1..45d ahead) + 10dAccum: (${upcomingDivPlays.length})`);
upcomingDivPlays.slice(0, 10).forEach((x) => {
  console.log(`  ${x.sym.padEnd(7)} [${x.sec.slice(0, 16).padEnd(16)}] LTP=${x.ltp} | BC=${x.upBc.date} (Yield=${x.upBc.totalYield.toFixed(1)}%) | 10dBkr=+${x.b10Net.toFixed(1)}% | Churn=${x.churn10.toFixed(1)}%`);
});
