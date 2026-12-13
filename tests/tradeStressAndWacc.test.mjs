import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { calculateTradeStressAndWacc } from '../src/utils/riskManagement.js';

test('calculateTradeStressAndWacc computes 1-day -15% and 2-day T+2 lockout -27.75% circuit loss plus net R:R', () => {
  const res = calculateTradeStressAndWacc({
    entryPrice: 848,
    stopPrice: 771.7,
    targetPrice: 1000.6,
    shares: 40,
    holdingDays: 90,
  });

  assert.ok(res);
  assert.equal(res.circuit1Price, 720.8);
  assert.equal(res.circuit2Price, 612.7);
  assert.ok(res.circuit1Loss > 5000 && res.circuit1Loss < 5600);
  assert.ok(res.circuit2Loss > 9300 && res.circuit2Loss < 10000);
  assert.ok(res.netRR > 1.5 && res.netRR < 1.8);
  assert.equal(res.passesMinRR, false);
  assert.ok(res.breakevenWinRatePct > 35 && res.breakevenWinRatePct < 42);
});

test('calculateTradeStressAndWacc blends pooled WACC when user already holds shares', () => {
  const res = calculateTradeStressAndWacc({
    entryPrice: 800,
    stopPrice: 730,
    targetPrice: 980,
    shares: 100,
    existingShares: 100,
    existingWacc: 900,
    holdingDays: 90,
  });

  assert.ok(res.pooledWacc > 845 && res.pooledWacc < 860);
  assert.equal(res.pooledTotalShares, 200);
  assert.equal(res.passesMinRR, true);
});

test('EntryRiskCard integrates 2-day T+2 stress test, pooled WACC, and 1-click Prompt v2 Trade Dossier copy', () => {
  const src = fs.readFileSync(new URL('../src/components/analyzer/EntryRiskCard.tsx', import.meta.url), 'utf8');
  for (const marker of ['calculateTradeStressAndWacc', '-27.75%', 'existingShares', 'Copy Prompt v2']) {
    assert.ok(src.includes(marker), `EntryRiskCard must include ${marker}`);
  }
});
