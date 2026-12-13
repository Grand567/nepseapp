// proxy/routes/radarRoutes.js
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { resolveSubscriptionTier } from "../middleware/resolveSubscriptionTier.mjs";
import { gateDualTierRadarResponse } from "../utils/proSignalGate.mjs";
import { 
  HOT_CACHE, 
  rebuildHotCache, 
  ingestDailyFloorsheetTransaction, 
  getStoredDates, 
  hasTradeDate,
  getBackfillStatus,
  backfillRealHistoricalFloorsheets,
  exportLedgerSnapshotGz,
  exportLedgerSnapshotGzAsync,
  seedFromDiskVault,
  seedFromSnapshotGz,
  getSymbolHistoryFromDb,
  getLedgerStatusInfo,
  getScripLedgerTelemetry,
  auditAntiDematDumpGuard,
  computeRadarForTimeframe,
  computeEarlyIgnitionForDate,
  db,
  rebuildSignalTrackRecord
} from "../db/ledgerStore.js";
import { calculateMultiDayDiagnostics } from "../utils/microstructureEngine.js";
import { scanFlowchartV3SwingCandidates } from "../utils/flowchartV3Engine.mjs";
import { scanDualTierCandidates } from "../utils/dualTierEngine.mjs";
import { requireAdminSecret, isValidAdminRequest } from "../middleware/requireAdminSecret.mjs";
import { isStaleBrokerSessionPayload } from "../utils/brokerCacheGuard.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const router = express.Router();

let stockMap = {};
try {
  const candidatePaths = [
    path.join(__dirname, "..", "stockmap.json"),
    path.join(__dirname, "stockmap.json"),
    path.join(process.cwd(), "proxy", "stockmap.json"),
    path.join(process.cwd(), "src", "utils", "stockmap.json"),
    path.join(process.cwd(), "stockmap.json"),
    path.join(process.cwd(), "proxy", "data", "stockmap.json")
  ];
  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      stockMap = JSON.parse(fs.readFileSync(p, "utf8"));
      break;
    }
  }
} catch (_) {}

/**
 * Bounded diagnostic cache setter to prevent unbounded memory growth on Render Free Tier
 */
function setCachedDiagnostic(key, value) {
  if (HOT_CACHE?.stockDiagnostics) {
    while (HOT_CACHE.stockDiagnostics.size >= 120) {
      const oldestKey = HOT_CACHE.stockDiagnostics.keys().next().value;
      if (oldestKey) HOT_CACHE.stockDiagnostics.delete(oldestKey);
      else break;
    }
    HOT_CACHE.stockDiagnostics.set(key, value);
  }
}

// Helper to snap any requested days to the closest precomputed HOT_CACHE bucket [1, 3, 5, 15, 30]
export function resolveValidTimeframe(rawDays, defaultDays = 30) {
  const num = Number(rawDays);
  if (!Number.isFinite(num) || num <= 0) return defaultDays;
  const buckets = [1, 3, 5, 15, 30];
  if (buckets.includes(num)) return num;
  return buckets.reduce((prev, curr) =>
    Math.abs(curr - num) < Math.abs(prev - num) ? curr : prev
  );
}

// ── Self-healing cache initialization guard ──
let cacheInitPromise = null;
let lastEmptyHotCacheAttemptAt = 0;
export async function ensureHotCacheReady() {
  const tf1 = HOT_CACHE._rawRadar?.[1] || HOT_CACHE.radarByTimeframe[1];
  const tf30 = HOT_CACHE._rawRadar?.[30];
  const loadedCount = (Array.isArray(tf1) && tf1.length > 0 ? tf1 : (Array.isArray(tf30) && tf30.length > 0 ? tf30 : [])).length;
  if (loadedCount > 0) return true;
  if (Date.now() - lastEmptyHotCacheAttemptAt < 30000) {
    return false;
  }

  if (cacheInitPromise) {
    return cacheInitPromise;
  }

  cacheInitPromise = (async () => {
    try {
      console.log("[RadarRoutes] HOT_CACHE is empty on request. Initializing disk vault / snapshot seed...");
      seedFromDiskVault();
      await rebuildHotCache();
      const raw30 = HOT_CACHE._rawRadar?.[30];
      const raw1 = HOT_CACHE._rawRadar?.[1];
      const loaded = (Array.isArray(raw30) && raw30.length > 0)
        ? raw30.length
        : (raw1 || []).length;
      if (loaded === 0) lastEmptyHotCacheAttemptAt = Date.now();
      console.log(`[RadarRoutes] HOT_CACHE initialization completed. Loaded ${loaded} stocks.`);
      return loaded > 0;
    } catch (err) {
      lastEmptyHotCacheAttemptAt = Date.now();
      console.error("[RadarRoutes] Failed to ensure HOT_CACHE:", err);
      return false;
    } finally {
      cacheInitPromise = null;
    }
  })();

  return cacheInitPromise;
}

/**
 * GET /api/radar?days=30
 * Returns all stocks' phase classifications & radar counts for 1D, 5D, 15D, or 30D in < 1ms
 */
router.get(["/radar", "/radar/accumulation-distribution"], async (req, res) => {
  await ensureHotCacheReady();
  const validDays = resolveValidTimeframe(req.query.days, 30);

  // Serve directly from Tier 1 Hot RAM Cache
  const stocks = HOT_CACHE.radarByTimeframe[validDays] || [];
  const storedDates = getStoredDates(40);
  const backfill = getBackfillStatus(30);

  const counts = {
    STEALTH_ACCUMULATION: 0,
    ACTIVE_MARKUP: 0,
    DISTRIBUTION_DANGER: 0,
    BULL_TRAP: 0,
    NEUTRAL_RETAIL: 0,
  };

  for (const s of stocks) {
    if (counts[s.phase] !== undefined) {
      counts[s.phase]++;
    } else {
      counts.NEUTRAL_RETAIL++;
    }
  }

  res.set("Cache-Control", "public, max-age=60");
  return res.json({
    success: true,
    timeframeDays: validDays,
    lastUpdatedDate: HOT_CACHE.lastUpdatedDate,
    loadedTradingDays: storedDates.length,
    storedDates,
    isBackfilling: backfill.isBackfilling,
    targetTradingDays: backfill.targetTradingDays,
    counts,
    totalStocks: stocks.length,
    stocks,
  });
});

/**
 * Operator Capital Rotation & Pair-Trade Detector Helper
 * Matches each heavyweight broker's #1 Dumped Stock with its #1 Accumulated Stock
 */
export function computeCapitalRotations(validDays = 30, brokerIdFilter = "ALL", universeOverride = null) {
  const universe = Array.isArray(universeOverride) ? universeOverride : (HOT_CACHE.radarByTimeframe[validDays] || []);
  const brokerFlowMap = new Map();

  for (const s of universe) {
    const cachedDiag = Array.isArray(universeOverride)
      ? null
      : Map.prototype.get.call(HOT_CACHE.stockDiagnostics, `${s.symbol}_${validDays}`);
    const sDiag = cachedDiag || s;
    if (!sDiag) continue;
    const smMeta = stockMap[s.symbol] || {};
    const symCompany = smMeta.name || s.name || sDiag.companyName || s.symbol;

    for (const b of (sDiag.topAccumulators || [])) {
      if (!b.brokerId || (b.netAmt || 0) <= 0) continue;
      const bId = String(b.brokerId);
      let entry = brokerFlowMap.get(bId);
      if (!entry) {
        entry = { brokerId: bId, brokerName: b.brokerName || `Broker #${bId}`, buys: [], sells: [] };
        brokerFlowMap.set(bId, entry);
      }
      entry.buys.push({
        symbol: s.symbol,
        companyName: symCompany,
        netAmt: b.netAmt,
        remainingQty: b.remainingQty,
        avgBuyPrice: b.avgBuyPrice,
        ltp: Number(sDiag.latestClose || s.latestClose || 0)
      });
    }

    for (const d of (sDiag.topDistributors || [])) {
      if (!d.brokerId || (d.netAmt || 0) >= 0) continue;
      const bId = String(d.brokerId);
      let entry = brokerFlowMap.get(bId);
      if (!entry) {
        entry = { brokerId: bId, brokerName: d.brokerName || `Broker #${bId}`, buys: [], sells: [] };
        brokerFlowMap.set(bId, entry);
      }
      entry.sells.push({
        symbol: s.symbol,
        companyName: symCompany,
        netAmt: d.netAmt,
        remainingQty: d.remainingQty,
        avgSellPrice: d.avgSellPrice,
        ltp: Number(sDiag.latestClose || s.latestClose || 0)
      });
    }
  }

  // Dynamic threshold scaled by timeframe window
  const minThreshold = validDays >= 30 ? 2.5e7 : validDays >= 15 ? 1.2e7 : validDays >= 5 ? 6e6 : 1.5e6;
  const capitalRotations = [];

  for (const [bId, flow] of brokerFlowMap.entries()) {
    if (brokerIdFilter !== "ALL" && bId !== brokerIdFilter) continue;
    flow.buys.sort((a, b) => b.netAmt - a.netAmt);
    flow.sells.sort((a, b) => a.netAmt - b.netAmt); // Most negative outflow first

    const topBuy = flow.buys[0];
    const topSell = flow.sells[0];

    if (topBuy && topSell && topBuy.netAmt >= minThreshold && topSell.netAmt <= -minThreshold) {
      const shiftedAmount = Math.min(topBuy.netAmt, Math.abs(topSell.netAmt));
      capitalRotations.push({
        brokerId: bId,
        brokerName: flow.brokerName,
        dumpedSymbol: topSell.symbol,
        dumpedCompanyName: topSell.companyName,
        dumpedNetAmt: topSell.netAmt,
        dumpedQty: topSell.remainingQty,
        accumulatedSymbol: topBuy.symbol,
        accumulatedCompanyName: topBuy.companyName,
        accumulatedNetAmt: topBuy.netAmt,
        accumulatedQty: topBuy.remainingQty,
        shiftedAmount,
        shiftedAmountCr: Number((shiftedAmount / 1e7).toFixed(2)),
        rotationMatchPct: Number(((shiftedAmount / Math.max(topBuy.netAmt, Math.abs(topSell.netAmt))) * 100).toFixed(1))
      });
    }
  }

  capitalRotations.sort((a, b) => b.shiftedAmount - a.shiftedAmount);
  return { capitalRotations, brokerFlowMap };
}

/**
 * GET /api/radar/broker-tracker
 * Multi-criteria Smart Money Slow Accumulation & Dumping Tracker
 * Query Params:
 *  - days: 1, 5, 15, 30 (default: 30)
 *  - mode: ACCUMULATING | DUMPING | ALL (default: ACCUMULATING)
 *  - brokerId: ALL or broker ID (e.g. 58, 45, 34)
 *  - sector: ALL or sector name
 *  - sortBy: netInflow | remainingQty | priceAsc | priceDesc | bcr5 | streakDays | profitMargin
 *  - syndicateOnly: boolean ('true' / 'false')
 *  - limit: 10, 25, 50, ALL (default: 10)
 */
router.get("/radar/broker-tracker", async (req, res) => {
  await ensureHotCacheReady();
  const rawDays = Number(req.query.days) || 30;
  const validDays = resolveValidTimeframe(rawDays, 30);
  const requestedDate = String(req.query.date || "").trim();
  const isHistoricalDate = Boolean(
    requestedDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) &&
    requestedDate !== HOT_CACHE.lastUpdatedDate
  );
  const mode = String(req.query.mode || "ACCUMULATING").toUpperCase();
  const brokerIdFilter = String(req.query.brokerId || "ALL").trim().toUpperCase();
  const sectorFilter = String(req.query.sector || "ALL").trim();
  const sortBy = String(req.query.sortBy || "netInflow").trim();
  const syndicateOnly = String(req.query.syndicateOnly || "false").toLowerCase() === "true";
  const search = String(req.query.search || "").trim();
  const searchLower = search.toLowerCase();
  const brokerNumberMatch = (/^(?:#|broker\s*|b)?(\d{1,3})$/i.exec(search))?.[1] || null;
  const limit = req.query.limit === "ALL" || search ? 500 : Math.max(1, Number(req.query.limit) || 10);

  const universe = isHistoricalDate
    ? computeRadarForTimeframe(validDays, requestedDate)
    : (HOT_CACHE.radarByTimeframe[validDays] || []);
  const results = [];

  for (const stock of universe) {
    const cachedDiag = isHistoricalDate
      ? null
      : Map.prototype.get.call(HOT_CACHE.stockDiagnostics, `${stock.symbol}_${validDays}`);
    const diag = cachedDiag || (!isHistoricalDate && (brokerIdFilter !== "ALL" || brokerNumberMatch)
      ? HOT_CACHE.stockDiagnostics.get(`${stock.symbol}_${validDays}`)
      : stock) || stock;
    const smInfo = stockMap[stock.symbol] || {};
    const stockSector = smInfo.sector || stock.sector || diag.sector || "Others";
    const companyName = smInfo.name || stock.name || diag.companyName || stock.symbol;

    if (sectorFilter !== "ALL") {
      const sf = sectorFilter.toLowerCase().trim();
      const ss = stockSector.toLowerCase().trim();
      const matchesSector = ss === sf ||
        ss.includes(sf) ||
        sf.includes(ss) ||
        (sf.startsWith("hydro") && ss.includes("hydro")) ||
        (sf.startsWith("bank") && ss.includes("bank")) ||
        (sf.includes("dev") && ss.includes("dev")) ||
        (sf === "finance" && ss === "finance") ||
        (sf.startsWith("micro") && ss.includes("micro")) ||
        (sf.includes("insurance") && ss.includes("insurance")) ||
        (sf.includes("hotel") && ss.includes("hotel")) ||
        (sf.includes("manuf") && ss.includes("manuf")) ||
        (sf.includes("invest") && ss.includes("invest")) ||
        (sf.includes("trad") && ss.includes("trad")) ||
        (sf.includes("mutual") && ss.includes("mutual"));
      if (!matchesSector) continue;
    }

    if (syndicateOnly && !diag.isSyndicateCoAccumulation) {
      continue;
    }

    const brokersList = diag.allBrokers || [...(diag.topBuyers || []), ...(diag.topSellers || [])];

    // Case A: User selected a specific Broker (e.g., Broker #58)
    // Case B: User searched a broker number or broker name in search input
    // Case C: Market-wide Top Institutional Broker per stock (brokerId === "ALL")
    let targetBroker = null;
    if (brokerIdFilter !== "ALL") {
      targetBroker = brokersList.find((b) => String(b.brokerId) === brokerIdFilter) || null;
      if (!targetBroker) continue;
    } else if (brokerNumberMatch) {
      targetBroker = brokersList.find((b) => String(b.brokerId) === brokerNumberMatch) || null;
      // If broker is not found in this stock and stock symbol does not match search, skip
      if (!targetBroker && !stock.symbol.toLowerCase().includes(searchLower)) continue;
      if (!targetBroker) {
        targetBroker = mode === "DUMPING"
          ? (diag.leadDistributor || diag.topDistributors?.[0] || diag.topSellers?.[0] || null)
          : (diag.leadAccumulator || diag.topAccumulators?.[0] || diag.topBuyers?.[0] || null);
      }
    } else if (searchLower && brokersList.some((b) => (b.brokerName || "").toLowerCase().includes(searchLower))) {
      targetBroker = brokersList.find((b) => (b.brokerName || "").toLowerCase().includes(searchLower)) || null;
    } else {
      targetBroker = mode === "DUMPING"
        ? (diag.leadDistributor || diag.topDistributors?.[0] || diag.topSellers?.[0] || null)
        : (diag.leadAccumulator || diag.topAccumulators?.[0] || diag.topBuyers?.[0] || null);
    }

    if (!targetBroker) continue;

    // Search query check (Symbol, Company Name, Broker ID, Broker Name, Syndicate Brokers)
    if (searchLower) {
      const matchesSearch =
        stock.symbol.toLowerCase().includes(searchLower) ||
        companyName.toLowerCase().includes(searchLower) ||
        String(targetBroker.brokerId) === searchLower ||
        String(targetBroker.brokerId) === brokerNumberMatch ||
        (targetBroker.brokerName || "").toLowerCase().includes(searchLower) ||
        (diag.syndicateBrokers || []).some((bId) => String(bId) === searchLower || String(bId) === brokerNumberMatch);
      if (!matchesSearch) continue;
    }

    const remainingQty = Number(targetBroker.remainingQty ?? targetBroker.netVol ?? (targetBroker.buyVol - targetBroker.sellVol) ?? 0);
    const buyAmt = Number(targetBroker.buyAmt || 0);
    const sellAmt = Number(targetBroker.sellAmt || 0);
    const netInflowAmt = Number(targetBroker.netAmt ?? (buyAmt - sellAmt));

    const isAccumulating = remainingQty > 0;
    const isDumping = remainingQty < 0;

    if (mode === "ACCUMULATING" && !isAccumulating) continue;
    if (mode === "DUMPING" && !isDumping) continue;

    const latestPrice = Number(diag.latestClose || stock.latestClose || 0);
    const avgBuyPrice = Number(targetBroker.avgBuyPrice || 0);
    const unrealizedProfitPct = targetBroker.unrealizedProfitPct !== undefined
      ? targetBroker.unrealizedProfitPct
      : (avgBuyPrice > 0 ? Number((((latestPrice - avgBuyPrice) / avgBuyPrice) * 100).toFixed(2)) : 0);

    results.push({
      symbol: stock.symbol,
      companyName,
      sector: stockSector,
      timeframeDays: validDays,
      ltp: latestPrice,
      priceChangePct: Number(diag.priceChangePct || 0),
      marketVWAP: Number(diag.marketVWAP || 0),
      bigBrokerVWAP: Number(diag.bigBrokerVWAP || 0),
      buyZoneMin: Number(diag.buyZoneMin || 0),
      buyZoneMax: Number(diag.buyZoneMax || 0),
      phase: diag.phase,
      phaseLabel: diag.phaseLabel,
      bcr5NetPct: Number(diag.bcr5NetPct || 0),
      scr3NetPct: Number(diag.scr3NetPct || 0),
      // Target Broker Metrics
      brokerId: targetBroker.brokerId,
      brokerName: targetBroker.brokerName || `Broker #${targetBroker.brokerId}`,
      buyQty: Number(targetBroker.buyVol || 0),
      sellQty: Number(targetBroker.sellVol || 0),
      remainingQty, // Buy Qty - Sell Qty
      buyAmount: buyAmt,
      sellAmount: sellAmt,
      netInflowAmount: netInflowAmt, // Total Net Inflow/Outflow Amount
      totalTradedAmount: buyAmt + sellAmt,
      avgBuyPrice,
      avgSellPrice: Number(targetBroker.avgSellPrice || 0),
      retentionPct: Number(targetBroker.retentionPct || 0),
      statusIndication: targetBroker.brokerActionLabel || (isAccumulating ? "Slowly Accumulating" : "Slowly Dumping"),
      actionStartDate: targetBroker.startDate || null,
      streakDays: Number(targetBroker.streakDays || 0),
      consistencyPct: Number(targetBroker.consistencyPct || 0),
      unrealizedProfitPct,
      antiDematDump: auditAntiDematDumpGuard(stock.symbol),
      isSyndicateCoAccumulation: Boolean(diag.isSyndicateCoAccumulation),
      syndicateBrokers: diag.syndicateBrokers || [],
      dailySeries: Array.isArray(targetBroker.dailySeries) ? targetBroker.dailySeries : []
    });
  }

  // ── Operator Capital Rotation & Pair-Trade Detector ──
  const { capitalRotations } = computeCapitalRotations(validDays, brokerIdFilter, isHistoricalDate ? universe : null);

  // Dynamic Multi-Criteria Sorting
  results.sort((a, b) => {
    if (sortBy === "priceAsc") return a.ltp - b.ltp;
    if (sortBy === "priceDesc") return b.ltp - a.ltp;
    if (sortBy === "remainingQty") {
      return mode === "DUMPING" ? a.remainingQty - b.remainingQty : b.remainingQty - a.remainingQty;
    }
    if (sortBy === "bcr5") {
      return mode === "DUMPING" ? b.scr3NetPct - a.scr3NetPct : b.bcr5NetPct - a.bcr5NetPct;
    }
    if (sortBy === "streakDays") {
      return b.streakDays - a.streakDays;
    }
    if (sortBy === "profitMargin") {
      return b.unrealizedProfitPct - a.unrealizedProfitPct;
    }
    // Default: sortBy === "netInflow"
    return mode === "DUMPING"
      ? a.netInflowAmount - b.netInflowAmount // Most negative outflow first
      : b.netInflowAmount - a.netInflowAmount; // Highest positive net inflow first
  });

  const allSectors = Array.from(new Set(universe.map((s) => stockMap[s.symbol]?.sector || s.sector || "Others"))).filter(Boolean).sort();

  res.set("Cache-Control", "public, max-age=60");
  return res.json({
    success: true,
    timeframeDays: validDays,
    mode,
    brokerId: brokerIdFilter,
    sector: sectorFilter,
    sortBy,
    totalMatched: results.length,
    sectors: allSectors,
    capitalRotations: capitalRotations.slice(0, 12),
    topStocks: results.slice(0, limit),
  });
});

/**
 * GET /api/radar/early-ignition & /api/early-ignition
 * Precomputed 3-Day Early Ignition & Manipulation Detector (<1ms response from HOT_CACHE)
 */
const handleEarlyIgnition = async (req, res) => {
  await ensureHotCacheReady();
  const requestedDate = String(req.query.date || "").trim();
  const isHistoricalDate = Boolean(
    requestedDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) &&
    requestedDate !== HOT_CACHE.lastUpdatedDate
  );
  const stageFilter = String(req.query.stage || "ALL").toUpperCase().trim();
  const minRvol = req.query.minRvol !== undefined && req.query.minRvol !== "" ? Number(req.query.minRvol) : 1.2;
  const maxOperatorMargin = req.query.maxOperatorMargin !== undefined && req.query.maxOperatorMargin !== "" ? Number(req.query.maxOperatorMargin) : 8.0;
  const sectorFilter = String(req.query.sector || "ALL").toUpperCase().trim();
  const limit = req.query.limit === "ALL" ? Infinity : Math.max(1, parseInt(req.query.limit, 10) || 15);

  const allRecords = isHistoricalDate
    ? computeEarlyIgnitionForDate(requestedDate)
    : (HOT_CACHE.earlyIgnition || []);

  // Summary counts
  let primeEntryCount = 0;
  let stealthSeedingCount = 0;
  let breakoutCount = 0;
  let washTrapCount = 0;

  for (const st of allRecords) {
    if (st.ignitionStage === 'STAGE_2_SUPPLY_VACUUM_IGNITION') primeEntryCount++;
    else if (st.ignitionStage === 'STAGE_1_STEALTH_SEEDING') stealthSeedingCount++;
    else if (st.ignitionStage === 'STAGE_3_BREAKOUT_IN_PROGRESS') breakoutCount++;
    else if (st.ignitionStage === 'WASH_CHURN_TRAP') washTrapCount++;
  }

  const filtered = allRecords.filter((st) => {
    // Stage Filter
    if (stageFilter === "PRIME_ENTRY") {
      if (st.ignitionStage !== 'STAGE_1_STEALTH_SEEDING' && st.ignitionStage !== 'STAGE_2_SUPPLY_VACUUM_IGNITION') return false;
    } else if (stageFilter === "STAGE_1") {
      if (st.ignitionStage !== 'STAGE_1_STEALTH_SEEDING') return false;
    } else if (stageFilter === "STAGE_2") {
      if (st.ignitionStage !== 'STAGE_2_SUPPLY_VACUUM_IGNITION') return false;
    } else if (stageFilter === "BREAKOUT") {
      if (st.ignitionStage !== 'STAGE_3_BREAKOUT_IN_PROGRESS') return false;
    } else if (stageFilter === "WASH_TRAP") {
      if (st.ignitionStage !== 'WASH_CHURN_TRAP') return false;
    } else if (stageFilter !== "ALL") {
      if (st.ignitionStage !== stageFilter) return false;
    }

    // Min RVOL (for non-wash traps)
    if (st.ignitionStage !== 'WASH_CHURN_TRAP' && Number.isFinite(minRvol) && minRvol > 0) {
      if (st.rvol3d < minRvol) return false;
    }

    // Max Operator Margin (for non-wash traps)
    if (st.ignitionStage !== 'WASH_CHURN_TRAP' && Number.isFinite(maxOperatorMargin) && maxOperatorMargin > 0) {
      if (st.operatorProfitMargin3d > maxOperatorMargin) return false;
    }

    // Sector Filter
    if (sectorFilter !== "ALL") {
      const sec = (stockMap[st.symbol]?.sector || st.sector || "").toUpperCase();
      if (sec !== sectorFilter) return false;
    }

    return true;
  });

  const allSectors = Array.from(new Set(allRecords.map(s => stockMap[s.symbol]?.sector || s.sector || 'Others'))).filter(Boolean).sort();

  res.set("Cache-Control", "public, max-age=60");
  return res.json({
    success: true,
    timeframe: 3,
    stage: stageFilter,
    minRvol,
    maxOperatorMargin,
    sector: sectorFilter,
    totalMatched: filtered.length,
    sectors: allSectors,
    summary: {
      totalScanned: allRecords.length,
      primeEntryCount: primeEntryCount + stealthSeedingCount,
      stealthSeedingCount,
      primeIgnitionCount: primeEntryCount,
      breakoutCount,
      washTrapCount
    },
    stocks: filtered.slice(0, limit)
  });
};

router.get(["/radar/early-ignition", "/early-ignition"], handleEarlyIgnition);

/**
 * GET /api/radar/signal-track-record
 * Walk-Forward 32-Day Algorithmic Signal Track Record & T+2 Settlement Audit
 * Query filters:
 * - status: ALL | WINS (WIN_T1 + WIN_T2) | OPEN_ACTIVE | STOPPED_OUT
 * - signalType: ALL | EARLY_IGNITION_3D | STEALTH_ACCUMULATION | SYNDICATE_ROTATION
 * - brokerId: ALL or broker ID (e.g. 58, 45, #58)
 * - sector: ALL or sector name
 * - sortBy: dateDesc (default) | netPnlDesc | maxGainDesc
 */
export async function handleSignalTrackRecord(req, res) {
  await ensureHotCacheReady();
  const wantsForce = req.query.force === "true" || req.query.rebuild === "true";
  const forceRebuild = wantsForce && isValidAdminRequest(req);
  if (forceRebuild || !HOT_CACHE.signalTrackRecord || !HOT_CACHE.signalTrackRecord.signals?.length) {
    try {
      rebuildSignalTrackRecord(db, HOT_CACHE, { force: forceRebuild });
    } catch (err) {
      console.warn("[RadarRoutes] On-demand rebuildSignalTrackRecord failed:", err.message);
    }
  }
  const trackRecord = HOT_CACHE.signalTrackRecord || { summary: {}, strategyBreakdown: {}, brokerLeaderboard: [], signals: [] };
  let signals = trackRecord.signals || [];

  const status = String(req.query.status || "ALL").trim().toUpperCase();
  const signalType = String(req.query.signalType || "ALL").trim().toUpperCase();
  const brokerId = String(req.query.brokerId || "ALL").trim();
  const sector = String(req.query.sector || "ALL").trim();
  const sortBy = String(req.query.sortBy || "dateDesc").trim();

  // Filter: status
  if (status !== "ALL") {
    if (status === "WINS") {
      signals = signals.filter(
        (s) =>
          s.status === "WIN_T1" ||
          s.status === "WIN_T2" ||
          s.status === "WIN_RATCHET_STOP" ||
          s.status === "RATCHET_STOP_WIN" ||
          s.status === "TARGET_HIT" ||
          s.status === "CLOSED_WIN"
      );
    } else {
      signals = signals.filter((s) => s.status === status);
    }
  }

  // Filter: signalType
  if (signalType !== "ALL") {
    signals = signals.filter((s) => s.signal_type === signalType);
  }

  // Filter: brokerId
  if (brokerId !== "ALL") {
    const cleanId = brokerId.replace(/^#/, "").trim();
    signals = signals.filter((s) => String(s.lead_broker_id) === cleanId);
  }

  // Filter: sector
  if (sector !== "ALL") {
    const secLower = sector.toLowerCase();
    signals = signals.filter((s) => String(s.sector || "").toLowerCase() === secLower);
  }

  // Sorting
  if (sortBy === "vwapDiscount") {
    // Sorts OPEN_ACTIVE signals ascending by vwap_diff_pct so BELOW_VWAP setups appear at the top
    signals = [...signals].sort((a, b) => {
      const aOpen = a.status === "OPEN_ACTIVE" ? 0 : 1;
      const bOpen = b.status === "OPEN_ACTIVE" ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      return (a.vwap_diff_pct ?? 0) - (b.vwap_diff_pct ?? 0);
    });
  } else if (sortBy === "netPnlDesc") {
    signals = [...signals].sort((a, b) => (b.net_pnl_after_fees_pct ?? 0) - (a.net_pnl_after_fees_pct ?? 0));
  } else if (sortBy === "maxGainDesc") {
    signals = [...signals].sort((a, b) => (b.max_gain_pct ?? 0) - (a.max_gain_pct ?? 0));
  } else {
    // dateDesc (default)
    signals = [...signals].sort(
      (a, b) =>
        String(b.signal_date).localeCompare(String(a.signal_date)) ||
        (b.net_pnl_after_fees_pct ?? 0) - (a.net_pnl_after_fees_pct ?? 0)
    );
  }

  res.set("Cache-Control", "public, max-age=60");
  return res.json({
    success: true,
    summary: trackRecord.summary,
    strategyBreakdown: trackRecord.strategyBreakdown,
    brokerLeaderboard: trackRecord.brokerLeaderboard,
    strategyMetrics: trackRecord.strategyMetrics || trackRecord.summary?.strategyMetrics || [],
    signals,
    totalCount: signals.length,
  });
}

router.get(["/radar/signal-track-record", "/signal-track-record", "/signals/track-record"], handleSignalTrackRecord);

/**
 * GET /api/stocks/:symbol/ledger-telemetry
 * Returns the most recent SQLite signal ledger row (entry_vwap, avg_ticket_kitta,
 * broker_anomaly_score, mfe_pct, mae_pct, etc.) for a given stock symbol plus
 * the last 30 daily OHLCV candles. Used by AI Guru Quantitative Card for offline
 * and online assessment modes.
 */
router.get("/stocks/:symbol/ledger-telemetry", async (req, res) => {
  try {
    const rawSymbol = String(req.params.symbol || "").trim().toUpperCase();
    if (!rawSymbol) {
      return res.status(400).json({ success: false, error: "symbol is required" });
    }
    const result = getScripLedgerTelemetry(rawSymbol);
    res.set("Cache-Control", "public, max-age=60");
    return res.json({ success: true, symbol: rawSymbol, ...result });
  } catch (err) {
    console.error("[radarRoutes] /stocks/:symbol/ledger-telemetry error:", err.message);
    return res.status(500).json({ success: false, error: err.message, ledgerRow: null, candles: [] });
  }
});

/**
 * Portfolio & Watchlist 30-Day Broker Shield Evaluator
 * Cross-checks user portfolio holdings & watchlist symbols against
 * HOT_CACHE microstructure, operator profit margins, syndicate accumulation,
 * and capital rotation outflows/inflows.
 */
export function evaluatePortfolioShield(itemsInput, rawDays = 30, options = {}) {
  const validDays = resolveValidTimeframe(rawDays, 30);
  const items = Array.isArray(itemsInput) ? itemsInput : [];
  const { includeRotations = true } = options || {};
  const isRenderConstrained = Boolean(
    process.env.RENDER ||
    process.env.RENDER_SERVICE_ID ||
    process.env.RENDER_EXTERNAL_URL ||
    process.env.ENFORCE_RENDER_MEMORY_GUARD === '1'
  );
  let capitalRotations = [];
  if (includeRotations) {
    const rawUniverse = HOT_CACHE._rawRadar?.[validDays];
    const universeOverride = (isRenderConstrained && (!Array.isArray(rawUniverse) || rawUniverse.length === 0))
      ? (HOT_CACHE._rawRadar?.[3] || HOT_CACHE._rawRadar?.[1] || [])
      : null;
    ({ capitalRotations } = computeCapitalRotations(validDays, "ALL", universeOverride));
  }

  const evaluatedItems = [];
  const rotationAlertsSet = new Set();

  let totalWeight = 0;
  let weightedScoreSum = 0;
  let totalPortfolioValue = 0;
  let totalPortfolioPnL = 0;

  let criticalExitCount = 0;
  let climaxRiskCount = 0;
  let fortressCount = 0;
  let safeAccumulateCount = 0;
  let neutralCount = 0;
  let portfolioCount = 0;
  let watchlistCount = 0;

  for (const rawItem of items) {
    const sym = String(typeof rawItem === 'string' ? rawItem : rawItem.symbol || '').toUpperCase().trim();
    if (!sym) continue;

    const qty = Math.max(0, Number(rawItem.qty || 0));
    const buyPrice = Math.max(0, Number(rawItem.buyPrice || rawItem.price || rawItem.wacc || 0));
    const listType = String(rawItem.listType || 'PORTFOLIO').toUpperCase() === 'WATCHLIST' ? 'WATCHLIST' : 'PORTFOLIO';

    if (listType === 'PORTFOLIO') portfolioCount++;
    else watchlistCount++;

    // Retrieve diagnostics from HOT_CACHE or on-demand from SQLite
    let diag = HOT_CACHE.stockDiagnostics.get(`${sym}_${validDays}`);
    let diag30 = validDays === 30 ? diag : HOT_CACHE.stockDiagnostics.get(`${sym}_30`);
    let diag5 = validDays === 5 ? diag : HOT_CACHE.stockDiagnostics.get(`${sym}_5`);

    if (!diag || !diag30 || !diag5) {
      try {
        const hist30 = getSymbolHistoryFromDb(sym, 30);
        if (hist30 && hist30.length > 0) {
          if (!diag30) {
            const d30 = calculateMultiDayDiagnostics(hist30, 30);
            if (d30) {
              diag30 = { symbol: sym, ...d30 };
              setCachedDiagnostic(`${sym}_30`, diag30);
            }
          }
          if (!diag5) {
            const d5 = calculateMultiDayDiagnostics(hist30, 5);
            if (d5) {
              diag5 = { symbol: sym, ...d5 };
              setCachedDiagnostic(`${sym}_5`, diag5);
            }
          }
          if (!diag) {
            diag = validDays === 30 ? diag30 : validDays === 5 ? diag5 : null;
            if (!diag) {
              const dv = calculateMultiDayDiagnostics(hist30, validDays);
              if (dv) {
                diag = { symbol: sym, ...dv };
                setCachedDiagnostic(`${sym}_${validDays}`, diag);
              }
            }
          }
        }
      } catch (_) {}
    }

    // Fallback to stock in already-warmed radar cache if diagnostics map miss (never trigger heavy full-universe 5D proxy expansion on Render)
    if (!diag) {
      const rawRadar = HOT_CACHE._rawRadar || {};
      const radarList = (rawRadar[validDays] && rawRadar[validDays].length > 0)
        ? rawRadar[validDays]
        : ((rawRadar[30] && rawRadar[30].length > 0)
          ? rawRadar[30]
          : (rawRadar[3] || rawRadar[1] || []));
      diag = radarList.find(s => s.symbol === sym) || null;
    }
    if (!diag30) diag30 = diag;
    if (!diag5) diag5 = diag;

    const smInfo = stockMap[sym] || {};
    const companyName = smInfo.name || diag?.companyName || sym;
    const sector = smInfo.sector || diag?.sector || 'Others';

    const ltp = Number(diag?.latestClose || diag30?.latestClose || 0);
    const bigBrokerVWAP = Number(diag?.bigBrokerVWAP || diag30?.bigBrokerVWAP || ltp);
    const marketVWAP = Number(diag?.marketVWAP || diag30?.marketVWAP || ltp);
    const buyZoneMin = Number(diag?.buyZoneMin || diag30?.buyZoneMin || 0);
    const buyZoneMax = Number(diag?.buyZoneMax || diag30?.buyZoneMax || 0);
    const priceChangePct = Number(diag?.priceChangePct || diag30?.priceChangePct || 0);
    const bcr5NetPct = Number(diag?.bcr5NetPct ?? diag30?.bcr5NetPct ?? 0);
    const scr3NetPct = Number(diag?.scr3NetPct ?? diag30?.scr3NetPct ?? 0);
    const phase = diag?.phase || diag30?.phase || 'NEUTRAL_RETAIL';
    const phaseLabel = diag?.phaseLabel || diag30?.phaseLabel || 'Neutral / Consolidation';

    // Lead Accumulator & Distributor
    const rawLeadAcc = diag?.leadAccumulator || diag30?.leadAccumulator || diag?.topAccumulators?.[0] || null;
    const leadAccumulator = rawLeadAcc ? {
      brokerId: rawLeadAcc.brokerId,
      brokerName: rawLeadAcc.brokerName || `Broker #${rawLeadAcc.brokerId}`,
      remainingQty: Number(rawLeadAcc.remainingQty ?? rawLeadAcc.netVol ?? 0),
      netInflowAmt: Number(rawLeadAcc.netAmt ?? (rawLeadAcc.buyAmt - rawLeadAcc.sellAmt) ?? 0),
      netInflowCr: Number(((rawLeadAcc.netAmt ?? (rawLeadAcc.buyAmt - rawLeadAcc.sellAmt) ?? 0) / 1e7).toFixed(2)),
      avgBuyPrice: Number(rawLeadAcc.avgBuyPrice || 0),
      startDate: rawLeadAcc.startDate || null,
      streakDays: Number(rawLeadAcc.streakDays || 0),
      consistencyPct: Number(rawLeadAcc.consistencyPct || 0)
    } : null;

    const rawLeadDist = diag?.leadDistributor || diag30?.leadDistributor || diag?.topDistributors?.[0] || null;
    const leadDistributor = rawLeadDist ? {
      brokerId: rawLeadDist.brokerId,
      brokerName: rawLeadDist.brokerName || `Broker #${rawLeadDist.brokerId}`,
      remainingQty: Number(rawLeadDist.remainingQty ?? rawLeadDist.netVol ?? 0),
      netOutflowAmt: Number(rawLeadDist.netAmt ?? (rawLeadDist.buyAmt - rawLeadDist.sellAmt) ?? 0),
      netOutflowCr: Number(((rawLeadDist.netAmt ?? (rawLeadDist.buyAmt - rawLeadDist.sellAmt) ?? 0) / 1e7).toFixed(2)),
      avgSellPrice: Number(rawLeadDist.avgSellPrice || 0),
      startDate: rawLeadDist.startDate || null,
      streakDays: Number(rawLeadDist.streakDays || 0),
      consistencyPct: Number(rawLeadDist.consistencyPct || 0)
    } : null;

    // Operator margins & User metrics
    const priceUnavailable = ltp <= 0;
    const operatorProfitMarginPct = (!priceUnavailable && bigBrokerVWAP > 0) ? Number((((ltp - bigBrokerVWAP) / bigBrokerVWAP) * 100).toFixed(2)) : 0;
    const userProfitLossPct = (!priceUnavailable && buyPrice > 0) ? Number((((ltp - buyPrice) / buyPrice) * 100).toFixed(2)) : null;
    const unrealizedPnL = (!priceUnavailable && buyPrice > 0 && qty > 0) ? Number(((ltp - buyPrice) * qty).toFixed(2)) : null;
    const costAdvantageVsOperatorPct = (buyPrice > 0 && bigBrokerVWAP > 0) ? Number((((bigBrokerVWAP - buyPrice) / bigBrokerVWAP) * 100).toFixed(2)) : null;

    const positionValue = (!priceUnavailable && qty > 0) ? Number((qty * ltp).toFixed(2)) : 0;
    if (positionValue > 0) totalPortfolioValue += positionValue;
    if (unrealizedPnL !== null) totalPortfolioPnL += unrealizedPnL;

    // Check Capital Rotations
    const dumpedRotation = capitalRotations.find(r => r.dumpedSymbol === sym) || null;
    const accumulatedRotation = capitalRotations.find(r => r.accumulatedSymbol === sym) || null;

    let rotationAlert = null;
    if (dumpedRotation) {
      rotationAlert = `⚠️ You hold/watch ${sym}, which Broker #${dumpedRotation.brokerId} (${dumpedRotation.brokerName}) is dumping (-Rs. ${Math.abs(dumpedRotation.dumpedNetAmt / 1e7).toFixed(2)} Cr) to rotate into ${dumpedRotation.accumulatedSymbol} (+Rs. ${(dumpedRotation.accumulatedNetAmt / 1e7).toFixed(2)} Cr)!`;
      rotationAlertsSet.add(rotationAlert);
    }

    // 5-Tier Shield Verdict & Risk Classification Engine
    let shieldVerdict = "RETAIL_DRIFT_WATCH";
    let riskLevel = "NEUTRAL_HOLD";
    let badge = "⚪ RETAIL DRIFT WATCH";
    let tacticalAdvice = "No aggressive institutional accumulation or heavy distribution detected. Price moving with retail order flow.";
    let scoreWeight = 55;

    // 1. 🚨 EXIT_BEFORE_T2_DUMP (CRITICAL_EXIT)
    const netDumpAmt = Math.abs(dumpedRotation?.dumpedNetAmt || 0);
    const netAccRotAmt = accumulatedRotation?.accumulatedNetAmt || 0;
    const isNetRotationDump = netDumpAmt >= 2.5e7 && (netDumpAmt > netAccRotAmt * 1.2 || scr3NetPct > bcr5NetPct);
    const leadAccAmt = leadAccumulator?.netInflowAmt || 0;
    const leadDistAmt = Math.abs(leadDistributor?.netOutflowAmt || 0);
    const isNetHeavyDump = leadDistAmt >= 3e7 && leadDistAmt > (leadAccAmt * 1.3) && (scr3NetPct > bcr5NetPct || phase === "DISTRIBUTION_DANGER" || phase === "BULL_TRAP");

    const isExitDump = (phase === "BULL_TRAP" || phase === "DISTRIBUTION_DANGER")
      || (scr3NetPct >= 20 && scr3NetPct > bcr5NetPct)
      || isNetRotationDump
      || isNetHeavyDump;

    if (isExitDump) {
      shieldVerdict = "EXIT_BEFORE_T2_DUMP";
      riskLevel = "CRITICAL_EXIT";
      badge = "🚨 EXIT BEFORE T+2 DUMP";
      scoreWeight = 10;
      criticalExitCount++;

      const distName = leadDistributor?.brokerName || (dumpedRotation ? `Broker #${dumpedRotation.brokerId}` : 'Institutional sellers');
      const outflowCr = leadDistributor ? Math.abs(leadDistributor.netOutflowCr).toFixed(2) : dumpedRotation ? Math.abs(dumpedRotation.dumpedNetAmt / 1e7).toFixed(2) : '';
      const startStr = leadDistributor?.startDate ? ` since ${leadDistributor.startDate}` : '';
      tacticalAdvice = `Heavyweight broker distribution detected (${distName}${outflowCr ? `: Rs. ${outflowCr} Cr outflow${startStr}` : ''}). Do not average down; use green intraday bounces to exit before T+2 supply hits.`;
    }
    // 2. ⚠️ PROFIT_BOOKING_CLIMAX_RISK (WARNING_TRIM)
    else if (operatorProfitMarginPct >= 25 || (operatorProfitMarginPct >= 20 && (diag5?.smartMoneyNetFlowPct < 0 || (diag5?.leadAccumulator?.netAmt || 0) < 0))) {
      shieldVerdict = "PROFIT_BOOKING_CLIMAX_RISK";
      riskLevel = "WARNING_TRIM";
      badge = "⚠️ OPERATOR PROFIT RISK";
      scoreWeight = 35;
      climaxRiskCount++;

      const accName = leadAccumulator?.brokerName || 'Accumulating brokers';
      tacticalAdvice = `Accumulating brokers (${accName}) are sitting on +${operatorProfitMarginPct}% unrealized profit above their Rs. ${bigBrokerVWAP.toFixed(1)} cost basis. Trail stop-loss tightly or book partial profits.`;
    }
    // 3. 🛡️ SYNDICATE_FORTRESS_HOLD (STRONG_SYNDICATE_BUY)
    else if (bcr5NetPct >= 16 && bcr5NetPct > scr3NetPct * 1.2 && operatorProfitMarginPct <= 20 && (diag?.isSyndicateCoAccumulation || (diag?.syndicateBrokers?.length >= 2) || Boolean(accumulatedRotation) || leadAccAmt >= 3e7)) {
      shieldVerdict = "SYNDICATE_FORTRESS_HOLD";
      riskLevel = "STRONG_SYNDICATE_BUY";
      badge = "🛡️ SYNDICATE FORTRESS";
      scoreWeight = 100;
      fortressCount++;

      tacticalAdvice = `Institutional syndicate co-accumulating near Rs. ${bigBrokerVWAP.toFixed(1)} cost basis (Safe Buy Zone: Rs. ${buyZoneMin}–${buyZoneMax}). Strong hold / accumulate on dips.`;
    }
    // 4. 🟢 SAFE_ACCUMULATION_ZONE (SAFE_ACCUMULATE)
    else if (!priceUnavailable && (phase === "STEALTH_ACCUMULATION" || phase === "ACTIVE_MARKUP" || (leadAccAmt > leadDistAmt && leadAccAmt > 0 && ltp <= buyZoneMax * 1.08))) {
      shieldVerdict = "SAFE_ACCUMULATION_ZONE";
      riskLevel = "SAFE_ACCUMULATE";
      badge = "🟢 SAFE ACCUMULATION";
      scoreWeight = 85;
      safeAccumulateCount++;

      const accName = leadAccumulator?.brokerName || 'Institutions';
      const streakStr = leadAccumulator?.startDate ? ` (Started ${leadAccumulator.startDate}, ${leadAccumulator.streakDays}d streak)` : '';
      tacticalAdvice = `Quiet net inflow led by ${accName}${streakStr}. Price is within institutional safety band.`;
    }
    // 5. ⚪ RETAIL_DRIFT_WATCH (NEUTRAL_HOLD)
    else {
      neutralCount++;
      if (priceUnavailable) {
        badge = "⚪ PRICE UNAVAILABLE";
        tacticalAdvice = "Live/historical price quote unavailable for this scrip. P&L and market value calculation paused.";
      }
    }

    const weight = positionValue > 0 ? positionValue : 1;
    totalWeight += weight;
    weightedScoreSum += (scoreWeight * weight);

    evaluatedItems.push({
      symbol: sym,
      companyName,
      sector,
      listType,
      qty,
      buyPrice,
      ltp,
      priceUnavailable: Boolean(priceUnavailable),
      bigBrokerVWAP,
      marketVWAP,
      buyZoneMin,
      buyZoneMax,
      phase,
      phaseLabel,
      priceChangePct,
      bcr5NetPct,
      scr3NetPct,
      operatorProfitMarginPct,
      userProfitLossPct,
      unrealizedPnL,
      costAdvantageVsOperatorPct,
      positionValue,
      shieldVerdict,
      riskLevel,
      badge,
      tacticalAdvice,
      rotationAlert,
      dumpedRotation,
      accumulatedRotation,
      leadAccumulator,
      leadDistributor,
      isSyndicateCoAccumulation: Boolean(diag?.isSyndicateCoAccumulation),
      syndicateBrokers: diag?.syndicateBrokers || []
    });
  }

  const finalShieldScore = totalWeight > 0 ? Math.round(weightedScoreSum / totalWeight) : 60;
  const shieldStatus = finalShieldScore >= 75 ? "Fortress Aligned" : finalShieldScore >= 50 ? "Mixed Exposure" : "High Operator Dump Exposure";

  return {
    success: true,
    timeframeDays: validDays,
    portfolioSummary: {
      shieldScore: finalShieldScore,
      shieldStatus,
      totalStocks: evaluatedItems.length,
      portfolioCount,
      watchlistCount,
      criticalExitCount,
      climaxRiskCount,
      fortressCount,
      safeAccumulateCount,
      neutralCount,
      totalPortfolioValue: Number(totalPortfolioValue.toFixed(2)),
      totalPortfolioPnL: Number(totalPortfolioPnL.toFixed(2)),
      rotationAlerts: Array.from(rotationAlertsSet)
    },
    capitalRotations: capitalRotations.slice(0, 10),
    items: evaluatedItems
  };
}

/**
 * GET & POST /api/radar/portfolio-shield & /api/portfolio-shield
 * Batch evaluation of user's portfolio and watchlist against 30D broker footprints
 */
const handlePortfolioShield = async (req, res) => {
  await ensureHotCacheReady();
  const rawDays = req.method === "POST" ? (req.body?.days ?? req.query.days ?? 30) : (req.query.days ?? 30);
  const validDays = resolveValidTimeframe(rawDays, 30);

  let rawItems = [];
  if (Array.isArray(req.body?.items)) {
    rawItems = req.body.items;
  } else if (Array.isArray(req.body?.symbols)) {
    rawItems = req.body.symbols.map(s => (typeof s === 'object' ? s : { symbol: s }));
  } else if (typeof req.query.symbols === "string") {
    rawItems = req.query.symbols.split(",").map(s => ({ symbol: s.trim() })).filter(Boolean);
  } else if (typeof req.body?.symbol === "string") {
    rawItems = [{ symbol: req.body.symbol, qty: req.body.qty, buyPrice: req.body.buyPrice, listType: req.body.listType }];
  }

  const result = evaluatePortfolioShield(rawItems, validDays);
  res.set("Cache-Control", "private, no-store, no-cache, must-revalidate");
  return res.json(result);
};

router.get(["/radar/portfolio-shield", "/portfolio-shield"], handlePortfolioShield);
router.post(["/radar/portfolio-shield", "/portfolio-shield"], handlePortfolioShield);

/**
 * GET /api/diagnostics/:symbol?days=30
 * Returns full Deep Diagnostic + Top 5 Net Buyers/Sellers + Safe Buy Zone metrics for a single stock
 */
router.get("/diagnostics/:symbol", async (req, res) => {
  const symbol = String(req.params.symbol || "").toUpperCase().trim();
  const validDays = resolveValidTimeframe(req.query.days, 30);
  const reqDate = req.query.date ? String(req.query.date).trim() : null;
  const fromDate = req.query.fromDate ? String(req.query.fromDate).trim() : null;
  const toDate = req.query.toDate ? String(req.query.toDate).trim() : null;
  const includeAllTimeframes = req.query.includeAllTimeframes === 'true';

  // Trigger background hot-cache warmup on next tick so this HTTP response flushes unblocked
  setImmediate(() => ensureHotCacheReady().catch(() => {}));

  const storedDates = getStoredDates(40);
  const backfill = getBackfillStatus(30);
  let data = null;

  // If specific date or custom date range is requested, calculate dynamically from SQLite
  if (reqDate || (fromDate && toDate)) {
    try {
      const fullHistory = getSymbolHistoryFromDb(symbol, 40);
      let filteredHistory = fullHistory;
      if (reqDate) {
        filteredHistory = fullHistory.filter(d => (d.date || d.trade_date) <= reqDate).slice(0, validDays);
      } else if (fromDate && toDate) {
        filteredHistory = fullHistory.filter(d => {
          const dt = d.date || d.trade_date;
          return dt >= fromDate && dt <= toDate;
        });
      }
      if (filteredHistory && filteredHistory.length > 0) {
        const diagDays = reqDate ? validDays : filteredHistory.length;
        const diag = calculateMultiDayDiagnostics(filteredHistory, diagDays);
        if (diag) {
          data = { symbol, ...diag, availableDates: storedDates.slice(0, 30) };
        }
      }
    } catch (e) {
      console.warn(`[RadarRoutes] Custom date diagnostic failed for ${symbol}:`, e.message);
    }
  }

  if (!data) {
    const hotEntry = HOT_CACHE.stockDiagnostics.get(`${symbol}_${validDays}`);
    const hotDate = hotEntry?.businessDate || hotEntry?.toDate || hotEntry?.date || '';
    if (hotEntry && !isStaleBrokerSessionPayload({ payloadDate: hotDate, latestStoredDate: storedDates[0] || '' })) {
      data = hotEntry;
    } else if (hotEntry) {
      HOT_CACHE.stockDiagnostics.delete(`${symbol}_${validDays}`);
    }
  }

  // Dynamic on-demand SQLite fallback if symbol was missed in precomputed HOT_CACHE
  if (!data) {
    try {
      const history = getSymbolHistoryFromDb(symbol, Math.max(validDays, 30));
      if (history && history.length > 0) {
        const diag = calculateMultiDayDiagnostics(history, validDays);
        if (diag) {
          data = { symbol, ...diag, availableDates: storedDates.slice(0, 30) };
          setCachedDiagnostic(`${symbol}_${validDays}`, data);
        }
      }
    } catch (e) {
      console.warn(`[RadarRoutes] On-demand fallback calculation failed for ${symbol}:`, e.message);
    }
  }

  if (data && (!data.availableDates || data.availableDates.length === 0)) {
    data.availableDates = storedDates.slice(0, 30);
  }

  if (!data) {
    return res.json({
      success: true,
      symbol,
      period: `${validDays} days`,
      timeframeDays: 0,
      tradingDays: 0,
      totalTrades: 0,
      totalVolume: 0,
      totalAmount: 0,
      totalTurnover: 0,
      concentrationPct: 0,
      brokers: [],
      buyers: [],
      sellers: [],
      topAccumulator: null,
      topDistributor: null,
      smartMoneyPhase: 'Neutral / Insufficient Data',
      adSignal: 'Neutral',
      adStrength: '0%',
      adRatio: 0,
      dailyFlow: [],
      message: `No diagnostic data found for ${symbol} (${validDays}D window)`,
      loadedTradingDays: storedDates.length,
      isBackfilling: backfill.isBackfilling,
    });
  }

  // Compute extra timeframes only when explicitly requested via ?includeAllTimeframes=true
  const allTimeframes = {};
  if (includeAllTimeframes) {
    for (const d of [1, 5, 15, 30]) {
      let tData = HOT_CACHE.stockDiagnostics.get(`${symbol}_${d}`);
      if (!tData) {
        try {
          const hist = getSymbolHistoryFromDb(symbol, d);
          if (hist && hist.length > 0) {
            const dDiag = calculateMultiDayDiagnostics(hist, d);
            if (dDiag) {
              tData = { symbol, ...dDiag };
              setCachedDiagnostic(`${symbol}_${d}`, tData);
            }
          }
        } catch (_) {}
      }
      allTimeframes[d] = tData || (d === validDays ? data : null);
    }
  }

  res.set("Cache-Control", "public, max-age=60");
  return res.json({
    success: true,
    timeframeDays: validDays,
    loadedTradingDays: storedDates.length,
    isBackfilling: backfill.isBackfilling,
    targetTradingDays: backfill.targetTradingDays,
    allTimeframes,
    data,
  });
});

/**
 * GET /api/health/ledger-status & /api/radar/ledger-status
 * Health check reporting exact SQLite DB status, row counts, and snapshot availability
 */
router.get(["/health/ledger-status", "/radar/ledger-status"], (req, res) => {
  try {
    const status = getLedgerStatusInfo();
    return res.json({
      success: true,
      ...status,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

/**
 * GET /api/admin/backfill-status and GET /api/radar/backfill-status
 * Returns how many real trading days are stored in SQLite and backfill pipeline progress
 */
const handleBackfillStatus = (req, res) => {
  const targetDays = Number(req.query.targetTradingDays || req.query.days || 30);
  const status = getBackfillStatus(targetDays);
  return res.json(status);
};

router.get("/admin/backfill-status", requireAdminSecret, handleBackfillStatus);
router.get("/radar/backfill-status", requireAdminSecret, handleBackfillStatus);

/**
 * POST /api/admin/backfill-trigger and POST /api/radar/backfill
 * Triggers asynchronous background backfill of 100% real historical NEPSE floorsheets
 */
const handleBackfillTrigger = (req, res) => {
  const targetDays = Number(req.body?.targetTradingDays || req.query.days || 30);
  // Start backfill asynchronously in background without blocking response
  backfillRealHistoricalFloorsheets(targetDays, 1500).catch(err => {
    console.error("[Backfill Route] Background backfill error:", err);
  });

  return res.json({
    success: true,
    message: `Real historical backfill started for target ${targetDays} trading days.`,
    status: getBackfillStatus(targetDays),
  });
};

router.post("/admin/backfill-trigger", requireAdminSecret, handleBackfillTrigger);
router.post("/radar/backfill", requireAdminSecret, handleBackfillTrigger);

/**
 * GET /api/radar/status
 * Returns health, cache statistics, and preserved historical dates
 */
router.get("/radar/status", (req, res) => {
  const dates = getStoredDates(40);
  const backfill = getBackfillStatus(30);
  res.json({
    success: true,
    lastUpdatedDate: HOT_CACHE.lastUpdatedDate,
    storedTradingDaysCount: dates.length,
    storedDates: dates,
    isBackfilling: backfill.isBackfilling,
    targetTradingDays: backfill.targetTradingDays,
    precomputedStocksCount: (HOT_CACHE.radarByTimeframe[1] || []).length,
    cachedHorizons: [1, 5, 15, 30],
  });
});

/**
 * POST /api/radar/ingest
 * Ingests a session's raw floorsheet trades, compresses into SQLite, and rebuilds RAM cache
 */
router.post("/radar/ingest", requireAdminSecret, async (req, res) => {
  try {
    const { tradeDate, trades } = req.body || {};
    if (!tradeDate || !Array.isArray(trades) || trades.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid payload: tradeDate (string YYYY-MM-DD) and trades (array) are required.",
      });
    }

    const count = ingestDailyFloorsheetTransaction(tradeDate, trades);
    await rebuildHotCache();

    return res.json({
      success: true,
      message: `Successfully ingested and compressed ${trades.length} trades for ${count} stocks on ${tradeDate}.`,
      tradeDate,
      stocksIngested: count,
      lastUpdatedDate: HOT_CACHE.lastUpdatedDate,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

/**
 * POST / GET /api/radar/rebuild-cache & /api/admin/rebuild-cache
 * Manually forces RAM cache rebuild, optional forceSnapshot=true
 */
const handleRebuildCache = async (req, res) => {
  try {
    const forceSnapshot = req.query.forceSnapshot === "true" || req.body?.forceSnapshot === true;
    if (forceSnapshot) {
      seedFromSnapshotGz(true);
    }
    const ok = await rebuildHotCache();
    const status = getLedgerStatusInfo();
    return res.json({
      success: ok,
      lastUpdatedDate: HOT_CACHE.lastUpdatedDate,
      stocksCount: (HOT_CACHE.radarByTimeframe[1] || []).length,
      status,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message,
    });
  }
};

router.post(["/radar/rebuild-cache", "/admin/rebuild-cache"], requireAdminSecret, handleRebuildCache);

/**
 * POST /api/radar/export-snapshot
 * Forces asynchronous export of ledger_seed_snapshot.json.gz
 */
router.post("/radar/export-snapshot", requireAdminSecret, async (req, res) => {
  try {
    const ok = await exportLedgerSnapshotGzAsync();
    return res.json({
      success: ok,
      message: ok ? "Successfully exported compressed snapshot gz asynchronously" : "Failed to export snapshot",
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message,
    });
  }
});

const flowchartV3Cache = new Map();
const flowchartV3InFlight = new Map();
const FLOWCHART_V3_TTL_MS = 60 * 1000;
const FLOWCHART_V3_REFRESH_COOLDOWN_MS = 5 * 1000;
const FLOWCHART_V3_CACHE_MAX_ENTRIES = 32;

function setFlowchartV3Cache(key, entry) {
  if (flowchartV3Cache.has(key)) {
    flowchartV3Cache.delete(key);
  } else if (flowchartV3Cache.size >= FLOWCHART_V3_CACHE_MAX_ENTRIES) {
    const oldestKey = flowchartV3Cache.keys().next().value;
    if (oldestKey !== undefined) flowchartV3Cache.delete(oldestKey);
  }
  flowchartV3Cache.set(key, entry);
}

async function computeAndCacheFlowchartV3({ maxPrice = 500, minTurnover = 8000000 } = {}) {
  const cacheKey = `${maxPrice}_${minTurnover}`;
  // Use HOT_CACHE live overlay immediately when already warmed; never block HTTP response on cold rebuildHotCache()
  const liveRadar = Array.isArray(HOT_CACHE?.radarByTimeframe?.[1]) ? HOT_CACHE.radarByTimeframe[1] : [];
  const liveDate = HOT_CACHE.lastUpdatedDate ? String(HOT_CACHE.lastUpdatedDate).slice(0, 10) : null;
  const livePricesMap = new Map();
  for (const s of liveRadar) {
    const ltp = Number(s?.latestClose || s?.ltp || 0);
    const turnover = Number(s?.totalTurnover || s?.turnover || 0);
    if (s?.symbol && ltp > 0) {
      livePricesMap.set(String(s.symbol).toUpperCase().trim(), {
        ltp,
        pChange: Number(s.priceChangePct || 0),
        turnover,
        volume: Number(s.totalVolume || 0),
        high: Number(s?.highPrice || s?.high || 0) || null,
        low: Number(s?.lowPrice || s?.low || 0) || null,
        prevClose: Number(s?.prevClose || 0) || null,
        date: s?.tradeDate ? String(s.tradeDate).slice(0, 10) : liveDate,
      });
    }
  }

  const result = scanFlowchartV3SwingCandidates({
    db,
    maxPrice,
    minTurnover,
    livePricesMap: livePricesMap.size > 0 ? livePricesMap : null,
    limit: 20,
  });

  const dualTierMaxPrice = maxPrice === 0 ? 0 : Math.max(650, maxPrice);
  const dualTierKey = `${dualTierMaxPrice}_${Math.min(minTurnover, 2500000)}`;
  const cachedDual = dualTierCache.get(dualTierKey);
  const dualTier = (cachedDual && (Date.now() - cachedDual.at) < FLOWCHART_V3_TTL_MS)
    ? cachedDual.data
    : scanDualTierCandidates({
        db,
        maxPrice: dualTierMaxPrice,
        minTurnover: Math.min(minTurnover, 2500000),
        limit: 12,
      });

  const merged = { ...result, dualTier };
  setFlowchartV3Cache(cacheKey, { at: Date.now(), data: merged });
  return merged;
}

export async function warmFlowchartV3Cache() {
  if (!db) return null;
  return computeAndCacheFlowchartV3({ maxPrice: 500, minTurnover: 8000000 });
}

/**
 * GET /api/radar/flowchart-v3 & /api/swing/flowchart-v3
 * Serves empirically calibrated 6-Gate Flowchart v3.0 7-10D swing candidates
 */
router.get(["/radar/flowchart-v3", "/swing/flowchart-v3"], async (req, res) => {
  try {
    const rawMaxPrice = req.query.maxPrice !== undefined ? Number(req.query.maxPrice) : 500;
    const maxPrice = Number.isFinite(rawMaxPrice) && rawMaxPrice >= 0 ? Math.min(50000, rawMaxPrice) : 500;
    const rawMinTurnover = req.query.minTurnover !== undefined ? Number(req.query.minTurnover) : 8000000;
    const minTurnover = Number.isFinite(rawMinTurnover) && rawMinTurnover >= 0 ? rawMinTurnover : 8000000;
    const force = req.query.refresh === "true" || req.query.force === "true";
    const cacheKey = `${maxPrice}_${minTurnover}`;

    const cached = flowchartV3Cache.get(cacheKey);
    const cacheAgeMs = cached ? Date.now() - cached.at : Infinity;
    const allowForceRefresh = force && cacheAgeMs >= FLOWCHART_V3_REFRESH_COOLDOWN_MS;
    if (!allowForceRefresh && cached && cacheAgeMs < FLOWCHART_V3_TTL_MS) {
      res.set("Cache-Control", "public, max-age=60");
      return res.json({ success: true, cached: true, ...cached.data });
    }

    let pending = flowchartV3InFlight.get(cacheKey);
    if (!pending) {
      pending = computeAndCacheFlowchartV3({ maxPrice, minTurnover }).finally(() => {
        flowchartV3InFlight.delete(cacheKey);
      });
      flowchartV3InFlight.set(cacheKey, pending);
    }

    const result = await pending;
    res.set("Cache-Control", "public, max-age=60");
    return res.json({ success: true, cached: false, ...result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

const dualTierCache = new Map();
const dualTierInFlight = new Map();

function computeAndCacheDualTier({ maxPrice = 650, minTurnover = 2500000 } = {}) {
  const cacheKey = `${maxPrice}_${minTurnover}`;
  const result = scanDualTierCandidates({ db, maxPrice, minTurnover, limit: 20 });
  if (dualTierCache.size >= FLOWCHART_V3_CACHE_MAX_ENTRIES) {
    const oldest = dualTierCache.keys().next().value;
    if (oldest !== undefined) dualTierCache.delete(oldest);
  }
  dualTierCache.set(cacheKey, { at: Date.now(), data: result });
  return result;
}

export async function warmDualTierCache() {
  if (!db) return null;
  return computeAndCacheDualTier({ maxPrice: 650, minTurnover: 2500000 });
}

/**
 * GET /api/radar/dual-tier & /api/swing/dual-tier
 * Serves walk-forward Dual-Tier Unbiased Break & Retest setups (Tier-1 Sniper 87.5% WR, Combined Dual-Tier 75.0% WR).
 */
router.get(["/radar/dual-tier", "/swing/dual-tier"], resolveSubscriptionTier, async (req, res) => {
  try {
    const rawMaxPrice = req.query.maxPrice !== undefined ? Number(req.query.maxPrice) : 650;
    const maxPrice = Number.isFinite(rawMaxPrice) && rawMaxPrice >= 0 ? Math.min(50000, rawMaxPrice) : 650;
    const rawMinTurnover = req.query.minTurnover !== undefined ? Number(req.query.minTurnover) : 2500000;
    const minTurnover = Number.isFinite(rawMinTurnover) && rawMinTurnover >= 0 ? rawMinTurnover : 2500000;
    const force = req.isPro && (req.query.refresh === "true" || req.query.force === "true");
    const cacheKey = `${maxPrice}_${minTurnover}`;

    const cached = dualTierCache.get(cacheKey);
    const cacheAgeMs = cached ? Date.now() - cached.at : Infinity;
    if (!(force && cacheAgeMs >= FLOWCHART_V3_REFRESH_COOLDOWN_MS) && cached && cacheAgeMs < FLOWCHART_V3_TTL_MS) {
      return res.json(gateDualTierRadarResponse({ success: true, cached: true, ...cached.data }, { isPro: req.isPro }));
    }

    let pending = dualTierInFlight.get(cacheKey);
    if (!pending) {
      pending = Promise.resolve().then(() => computeAndCacheDualTier({ maxPrice, minTurnover })).finally(() => {
        dualTierInFlight.delete(cacheKey);
      });
      dualTierInFlight.set(cacheKey, pending);
    }

    const result = await pending;
    return res.json(gateDualTierRadarResponse({ success: true, cached: false, ...result }, { isPro: req.isPro }));
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
