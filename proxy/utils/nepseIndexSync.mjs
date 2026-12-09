// proxy/utils/nepseIndexSync.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_BASELINE_PATH = path.resolve(__dirname, '../../src/data/nepse_index_baseline.json');
export const CHUKUL_NEPSE_UDF_URL = 'https://chukul.com/api/data/historydata/data/?symbol=NEPSE&resolution=1D&from=1500000000&to=2000000000';
export const NEPALIPAISA_INDEX_LIVE_URL = 'https://nepalipaisa.com/api/GetIndexLive';
export const DEFAULT_RENDER_INDICES_URL = process.env.NEPSE_RENDER_URL
  ? `${process.env.NEPSE_RENDER_URL.replace(/\/$/, '')}/api/market-indices`
  : 'https://drabyashree-nepse-hub.onrender.com/api/market-indices';

const NPT_OFFSET_MS = 5.75 * 3600 * 1000;

function readJsonSafe(filePath, fallback = null) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (_) {}
  return fallback;
}

function normalizeBar(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const date = String(raw.date || raw.trade_date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const close = Number(raw.close ?? raw.value ?? raw.currentValue ?? 0);
  if (!(close > 0)) return null;
  const open = Number(raw.open || close) || close;
  const high = Number(raw.high || close) || close;
  const low = Number(raw.low || close) || close;
  return {
    date,
    open,
    high,
    low,
    close,
    volume: Number(raw.volume || 0) || 0,
    turnover: Number(raw.turnover ?? raw.totalTurnover ?? 0) || 0,
    isReal: true,
  };
}

async function fetchJsonWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function parseChukulUdfBars(udfData) {
  if (!udfData || !Array.isArray(udfData.t) || !Array.isArray(udfData.c) || udfData.t.length === 0) {
    return [];
  }
  const bars = [];
  for (let i = 0; i < udfData.t.length; i++) {
    const tsSec = Number(udfData.t[i]);
    const close = Number(udfData.c[i] || 0);
    if (!Number.isFinite(tsSec) || !(close > 0)) continue;
    const date = new Date(tsSec * 1000 + NPT_OFFSET_MS).toISOString().slice(0, 10);
    const open = Number(udfData.o?.[i] ?? close) || close;
    const high = Number(udfData.h?.[i] ?? Math.max(open, close)) || close;
    const low = Number(udfData.l?.[i] ?? Math.min(open, close)) || close;
    bars.push({
      date,
      open,
      high,
      low,
      close,
      volume: Number(udfData.vol?.[i] ?? udfData.v?.[i] ?? 0) || 0,
      turnover: Number(udfData.amt?.[i] ?? 0) || 0,
      isReal: true,
    });
  }
  return bars;
}

export function parseNepaliPaisaLiveBar(npBody, fallbackDate = null) {
  const npList = Array.isArray(npBody?.result)
    ? npBody.result
    : (Array.isArray(npBody) ? npBody : []);
  if (npList.length === 0) return null;

  const row = npList.find((x) => /^nepse(\s+index)?$/i.test(String(x?.indexName || '').trim()));
  if (!row) return null;

  const close = Number(row.indexValue || 0);
  if (!(close > 0)) return null;

  const rawDateStr = String(
    row.asOfDate || row.asOfDateString || row.date || row.businessDate || ''
  );
  const dm = rawDateStr.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  const date = dm
    ? `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}`
    : (fallbackDate ? String(fallbackDate).slice(0, 10) : null);

  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;

  const prevClose = Number(row.previousValue || 0) || +(close - Number(row.difference || 0)).toFixed(2);
  return {
    date,
    open: Number(row.openingValue || prevClose || close) || close,
    high: Number(row.dayHigh || close) || close,
    low: Number(row.dayLow || close) || close,
    close,
    volume: 0,
    turnover: Number(row.turnover || 0) || 0,
    isReal: true,
  };
}

export function parseRenderIndicesBar(renderBody) {
  const d = renderBody?.data || renderBody;
  const n = d?.nepse;
  const rawDate = String(d?.asOfDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) return null;

  const close = Number(n?.value ?? n?.currentValue ?? 0);
  if (!(close > 0)) return null;

  return {
    date: rawDate,
    open: Number(n.open || n.prevClose || n.previousClose || close) || close,
    high: Number(n.high || close) || close,
    low: Number(n.low || close) || close,
    close,
    volume: 0,
    turnover: Number(n.turnover || 0) || 0,
    isReal: true,
  };
}

export function mergeIndexBars(baseBars = [], incomingBars = [], { maxDate = null } = {}) {
  const byDate = new Map();
  for (const item of Array.isArray(baseBars) ? baseBars : []) {
    const bar = normalizeBar(item);
    if (bar) byDate.set(bar.date, bar);
  }
  for (const item of Array.isArray(incomingBars) ? incomingBars : []) {
    const bar = normalizeBar(item);
    if (!bar) continue;
    const prev = byDate.get(bar.date);
    if (prev && !(bar.turnover > 0) && prev.turnover > 0) {
      bar.turnover = prev.turnover;
    }
    byDate.set(bar.date, bar);
  }
  let merged = Array.from(byDate.values());
  if (maxDate) {
    const cleanMax = String(maxDate).slice(0, 10);
    merged = merged.filter((b) => b.date <= cleanMax);
  }
  merged.sort((a, b) => a.date.localeCompare(b.date));
  return merged;
}

function writeJsonAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  const serialized = JSON.stringify(payload, null, 2);
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (_) {
    try {
      fs.copyFileSync(tmpPath, filePath);
      fs.unlinkSync(tmpPath);
    } catch (err) {
      fs.writeFileSync(filePath, serialized, 'utf8');
      try { fs.unlinkSync(tmpPath); } catch (__) {}
      if (err) throw err;
    }
  }
}

export async function syncNepseIndexSeries({
  baselinePath = DEFAULT_BASELINE_PATH,
  targetDate = null,
  persist = false,
  forceRefresh = false,
  fetchChukul = null,
  fetchNepaliPaisa = null,
  fetchRenderIndices = null,
} = {}) {
  const cleanTarget = targetDate ? String(targetDate).slice(0, 10) : null;
  const rawExisting = readJsonSafe(baselinePath, []);
  const existing = mergeIndexBars(Array.isArray(rawExisting) ? rawExisting : [], []);
  const existingLast = existing.length > 0 ? existing[existing.length - 1] : null;
  const existingLastDate = existingLast?.date || '';

  const needsSync = Boolean(
    forceRefresh ||
    !existingLastDate ||
    (cleanTarget && existingLastDate < cleanTarget)
  );

  let merged = [...existing];
  const sourcesUsed = [];

  if (needsSync) {
    try {
      const chukulPayload = fetchChukul
        ? await fetchChukul()
        : await fetchJsonWithTimeout(CHUKUL_NEPSE_UDF_URL, 8000);
      const chukulBars = parseChukulUdfBars(chukulPayload);
      if (chukulBars.length > 0) {
        merged = mergeIndexBars(merged, chukulBars);
        sourcesUsed.push('chukul');
      }
    } catch (_) {}

    const hasTargetAfterChukul = cleanTarget
      ? merged.some((b) => b.date === cleanTarget)
      : false;
    const latestAfterChukul = merged.length > 0 ? merged[merged.length - 1].date : '';

    if (cleanTarget ? (!hasTargetAfterChukul && latestAfterChukul < cleanTarget) : !latestAfterChukul) {
      try {
        const npPayload = fetchNepaliPaisa
          ? await fetchNepaliPaisa()
          : await fetchJsonWithTimeout(NEPALIPAISA_INDEX_LIVE_URL, 6000);
        const npBar = parseNepaliPaisaLiveBar(npPayload, cleanTarget);
        if (npBar && (!cleanTarget || npBar.date <= cleanTarget)) {
          merged = mergeIndexBars(merged, [npBar]);
          sourcesUsed.push('nepalipaisa');
        }
      } catch (_) {}
    }

    const hasTargetAfterNp = cleanTarget
      ? merged.some((b) => b.date === cleanTarget)
      : false;

    if (cleanTarget && !hasTargetAfterNp) {
      try {
        const renderPayload = fetchRenderIndices
          ? await fetchRenderIndices()
          : await fetchJsonWithTimeout(DEFAULT_RENDER_INDICES_URL, 8000);
        const renderBar = parseRenderIndicesBar(renderPayload);
        if (renderBar && renderBar.date <= cleanTarget) {
          merged = mergeIndexBars(merged, [renderBar]);
          sourcesUsed.push('render');
        }
      } catch (_) {}
    }
  }

  const mergedLast = merged.length > 0 ? merged[merged.length - 1] : null;
  const updated = Boolean(
    merged.length > existing.length ||
    (mergedLast && (
      !existingLast ||
      mergedLast.date > existingLast.date ||
      mergedLast.close !== existingLast.close
    ))
  );

  if (persist && updated && merged.length > 0) {
    writeJsonAtomic(baselinePath, merged);
  }

  const series = cleanTarget ? merged.filter((b) => b.date <= cleanTarget) : merged;
  return {
    series,
    fullSeries: merged,
    latestDate: mergedLast?.date || null,
    updated,
    sourcesUsed,
  };
}
