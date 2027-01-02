// tests/fiveGateDeskEngine.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { scanStrictFiveGateDesk, formatFiveGateDeskTelegramHtml } from '../proxy/utils/fiveGateDeskEngine.mjs';

test('scanStrictFiveGateDesk returns verified SQLite setups enforcing all 5 gates', () => {
  const db = new Database('proxy/data/drabyashree_ledger.db', { readonly: true });
  try {
    const desk = scanStrictFiveGateDesk(db, { limit: 3 });
    assert.ok(desk.asOfDate, 'Expected valid asOfDate from SQLite ledger');
    assert.ok(desk.breadthEma20Pct != null && Number.isFinite(desk.breadthEma20Pct));
    assert.ok(Array.isArray(desk.picks) && desk.picks.length > 0 && desk.picks.length <= 3);

    for (const p of desk.picks) {
      assert.ok(p.eps >= 5, `${p.symbol} EPS must be >= 5`);
      assert.ok(p.buyCtrlPct >= 55, `${p.symbol} Buy Ctrl must be >= 55%`);
      assert.ok(p.wholeChurnPct < 35, `${p.symbol} Whole churn must be < 35%`);
      assert.ok(p.top5ChurnPct < 20, `${p.symbol} Top-5 churn must be < 20%`);
      assert.ok(p.upperWickPct < 40, `${p.symbol} Upper wick must be < 40%`);
      assert.ok(p.tp1Price > p.ltp && p.slPrice < p.ltp, 'Valid TP/SL geometry');
      assert.ok(p.kitta1L > 0 && p.kitta5L >= p.kitta1L, 'Valid 1%-risk lot sizing');
    }

    // Defensive breadth (<25%) must enforce STANDBY mode (never blind-buy)
    if (desk.breadthEma20Pct < 25) {
      assert.equal(desk.mode, 'STANDBY');
    }

    const html = formatFiveGateDeskTelegramHtml(desk);
    assert.ok(html.includes('STRICT 5-GATE DESK'));
    assert.ok(html.includes(`?stock=${desk.picks[0].symbol}&tab=overview`));
    assert.ok(html.includes('kitta'), 'Must label share sizing explicitly as kitta (never ambiguous k suffix)');
    assert.ok(html.includes('OBIR ≥ 1.1×') || html.includes('2.51× PF'));
  } finally {
    db.close();
  }
});
