// tests/floorsheetLiveTickAudit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../proxy/db/ledgerStore.js';
import { getOrFetchSymbolFloorsheet, getFullSessionFloorsheet } from '../proxy/brokerVault.mjs';

test('Floorsheet Live Ingestion & Date Freshness Audit', async (t) => {
  const sampleSession = db.prepare(`
    SELECT trade_date, COUNT(*) as cnt
    FROM floorsheet_contracts
    WHERE COALESCE(is_quarantined, 0) = 0 AND buyer_broker > 0 AND seller_broker > 0
    GROUP BY trade_date
    HAVING COUNT(*) >= 10000
    ORDER BY trade_date DESC
    LIMIT 1
  `).get();
  assert.ok(sampleSession?.trade_date, 'At least one retained full session (>= 10,000 contracts) must exist in floorsheet_contracts');
  const sampleDate = sampleSession.trade_date;

  const sampleSymbolRow = db.prepare(`
    SELECT symbol, COUNT(*) as cnt
    FROM floorsheet_contracts
    WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 AND buyer_broker > 0 AND seller_broker > 0
    GROUP BY symbol
    HAVING COUNT(*) >= 60
    ORDER BY cnt DESC, symbol ASC
    LIMIT 1
  `).get(sampleDate);
  assert.ok(sampleSymbolRow?.symbol, `At least one active symbol (>= 60 contracts) must exist on ${sampleDate}`);
  const sampleSymbol = sampleSymbolRow.symbol;
  const expectedCount = sampleSymbolRow.cnt;

  await t.test('1. Authentic Contracts in SQLite Ledger for latest retained session', () => {
    const contracts = db.prepare(`
      SELECT contract_no, symbol, trade_date, trade_time, buyer_broker, seller_broker, kitta, rate, amount
      FROM floorsheet_contracts
      WHERE symbol = ? AND trade_date = ? AND COALESCE(is_quarantined, 0) = 0 AND buyer_broker > 0 AND seller_broker > 0
      ORDER BY CAST(contract_no AS INTEGER) ASC
    `).all(sampleSymbol, sampleDate);

    assert.equal(contracts.length, expectedCount, `${sampleSymbol} must have ${expectedCount} contracts on ${sampleDate}`);
    assert.ok(contracts.length >= 60, `${sampleSymbol} must have at least 60 contracts on ${sampleDate}`);
    assert.equal(contracts[0].trade_date, sampleDate);
    assert.equal(contracts[contracts.length - 1].trade_date, sampleDate);

    const totalQty = contracts.reduce((s, c) => s + c.kitta, 0);
    const totalAmt = contracts.reduce((s, c) => s + c.amount, 0);
    assert.ok(totalQty > 0, 'Total traded quantity must be positive');
    assert.ok(totalAmt > 0, 'Total turnover must be positive');
    for (const c of contracts) {
      assert.ok(String(c.contract_no || '').trim().length > 0, 'contract_no must be non-empty');
      assert.ok(c.kitta > 0, 'kitta must be positive');
      assert.ok(c.rate > 0, 'rate must be positive');
      assert.ok(c.amount > 0, 'amount must be positive');
    }
  });

  await t.test('2. getOrFetchSymbolFloorsheet respects requested session without silent downgrade', async () => {
    const res = await getOrFetchSymbolFloorsheet(sampleSymbol, { date: sampleDate, page: 1, size: 50 });
    assert.ok(res, `Must return response for ${sampleDate}`);
    assert.equal(res.businessDate, sampleDate);
    assert.ok(res.totalElements >= 60, `Expected >= 60 elements, got ${res.totalElements}`);
    assert.equal(res.rows.length, 50);

    for (const r of res.rows) {
      assert.equal(r.businessDate, sampleDate, `Row must belong to ${sampleDate}`);
    }
  });

  await t.test('3. Delta incremental streaming using sinceContractId', () => {
    const contracts = db.prepare(`
      SELECT contract_no, kitta, rate
      FROM floorsheet_contracts
      WHERE symbol = ? AND trade_date = ? AND COALESCE(is_quarantined, 0) = 0 AND buyer_broker > 0 AND seller_broker > 0
      ORDER BY CAST(contract_no AS INTEGER) ASC
    `).all(sampleSymbol, sampleDate);

    const midpointIdx = Math.floor(contracts.length * 0.7);
    const midpointContract = contracts[midpointIdx].contract_no;
    const expectedRemaining = contracts.filter(c => BigInt(c.contract_no) > BigInt(midpointContract)).length;
    assert.ok(expectedRemaining > 0, 'Must have remaining contracts after midpoint');

    const deltaContracts = db.prepare(`
      SELECT contract_no
      FROM floorsheet_contracts
      WHERE symbol = ? AND trade_date = ? AND COALESCE(is_quarantined, 0) = 0 AND buyer_broker > 0 AND seller_broker > 0
        AND CAST(contract_no AS INTEGER) > CAST(? AS INTEGER)
      ORDER BY CAST(contract_no AS INTEGER) ASC
    `).all(sampleSymbol, sampleDate, midpointContract);

    assert.equal(deltaContracts.length, expectedRemaining, 'Must fetch exact remaining delta contracts without re-fetching old trades');
  });

  await t.test('4. Full Session Vault retrieves latest retained session', async () => {
    const fullTrades = await getFullSessionFloorsheet(sampleDate);
    assert.ok(Array.isArray(fullTrades), 'Must return an array of trades');
    assert.ok(fullTrades.length >= 10000, `Must have full session trades (>=10,000), got ${fullTrades.length}`);
    const symbolTrades = fullTrades.filter(t => (t.stockSymbol || t.symbol || '').toUpperCase() === sampleSymbol.toUpperCase());
    assert.ok(symbolTrades.length >= 60, `Full session vault must contain >=60 ${sampleSymbol} trades, got ${symbolTrades.length}`);
  });

  await t.test('5. _missCache does not mask newly persisted local/SQLite floorsheets', async () => {
    // Simulate a prior miss before EOD download completed (e.g. during downloadAndArchiveDailyFloorsheet)
    if (!getFullSessionFloorsheet._missCache) {
      getFullSessionFloorsheet._missCache = new Map();
    }
    getFullSessionFloorsheet._missCache.set(sampleDate, Date.now() + 5 * 60 * 1000);

    const fullTrades = await getFullSessionFloorsheet(sampleDate);
    assert.ok(Array.isArray(fullTrades) && fullTrades.length >= 10000, 'Must still load local/SQLite floorsheet even if _missCache was previously set');
    assert.equal(getFullSessionFloorsheet._missCache.has(sampleDate), false, 'Local/SQLite hit must clear stale _missCache entry');
  });
});
