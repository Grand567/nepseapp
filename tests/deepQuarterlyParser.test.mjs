import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  parseShareSansarQuarterlyHtml,
  parseShareSansarAnnouncementsJson,
  evaluateFundamentalHealthGate,
  buildQuarterlyReportPayload
} from '../proxy/utils/liveFundamentalsFetcher.mjs';
import {
  buildUnifiedEodSelection,
  formatUnifiedEodTelegramHtml
} from '../proxy/utils/unifiedEodStrategy.mjs';

const SAMPLE_BFI_HTML = `
<div id="balance">
  <table>
    <thead><tr><th>Particulars (Rs. in '000)</th><th>1st Quarter 2083/2084</th></tr></thead>
    <tbody>
      <tr><td>Share capital</td><td>33,409,847.00</td></tr>
      <tr><td>Retained earnings</td><td>2,264,567.00</td></tr>
      <tr><td>Reserves</td><td>35,777,246.00</td></tr>
      <tr><td>Total equity</td><td>71,451,660.00</td></tr>
    </tbody>
  </table>
</div>
<div id="profitloss">
  <table>
    <thead><tr><th>Particulars (Rs. in '000)</th><th>1st Quarter 2083/2084</th></tr></thead>
    <tbody>
      <tr><td>Total operating income</td><td>6,136,516.00</td></tr>
      <tr><td>Impairment charge/(reversal) for loan and other losses</td><td>164,012.00</td></tr>
      <tr><td>Non operating income</td><td>2,905.00</td></tr>
      <tr><td>Profit for the period</td><td>2,555,104.00</td></tr>
    </tbody>
  </table>
</div>
<div id="keymetrics">
  <table>
    <thead><tr><th>Particulars</th><th>1st Quarter 2083/2084</th></tr></thead>
    <tbody>
      <tr><td>Basic Earnings Per Share(Annualized EPS)</td><td>30.34</td></tr>
      <tr><td>Capital fund to RWA</td><td>11.67</td></tr>
      <tr><td>Non-Performing loan(NPL) to Total Loan</td><td>4.06</td></tr>
      <tr><td>Total Loan loss provision to Total NPL</td><td>120.56</td></tr>
      <tr><td>Cost of Funds</td><td>2.92</td></tr>
      <tr><td>Credit to Deposit Ratio</td><td>80.01</td></tr>
      <tr><td>Net Worth Per Share</td><td>233.90</td></tr>
      <tr><td>P/E Ratio</td><td>18.03</td></tr>
      <tr><td>Price to Book (P/B) Ratio</td><td>2.34</td></tr>
      <tr><td>Return on Equity</td><td>12.97</td></tr>
    </tbody>
  </table>
</div>
`;

const SAMPLE_HYDRO_HTML = `
<table>
  <thead><tr><th>Particulars (Rs. in '000)</th><th>1st Quarter 2083/2084</th></tr></thead>
  <tbody>
    <tr><td>Paid Up Capital</td><td>1,500,000.70</td></tr>
    <tr><td>Reserve & Surplus</td><td>767,993.24</td></tr>
    <tr><td>Loans & Long-Term Liabilities</td><td>2,668,064.17</td></tr>
  </tbody>
</table>
<table>
  <thead><tr><th>Particulars (Rs. in '000)</th><th>1st Quarter 2083/2084</th></tr></thead>
  <tbody>
    <tr><td>Operating Income</td><td>343,055.53</td></tr>
    <tr><td>Income from Sales of Electricity</td><td>342,994.61</td></tr>
    <tr><td>Income from Other Sources</td><td>60.92</td></tr>
    <tr><td>Financial Expenses</td><td>38,865.93</td></tr>
    <tr><td>Provision for Tax</td><td>0.00</td></tr>
    <tr><td>Net Profit</td><td>217,086.31</td></tr>
  </tbody>
</table>
<table><thead><tr><th>Particulars</th><th>1st Quarter 2083/2084</th></tr></thead><tbody><tr><td>Current Ratio (Liquidity Ratio)</td><td>0.82</td></tr></tbody></table>
<table>
  <thead><tr><th>Particulars</th><th>1st Quarter 2083/2084</th></tr></thead>
  <tbody>
    <tr><td>Networth Per Share</td><td>151.20</td></tr>
    <tr><td>Earnings Per Share (EPS Annualized -Rs.)</td><td>57.89</td></tr>
    <tr><td>Price to Earning Ratio (PE ratio - times)</td><td>13.59</td></tr>
    <tr><td>Price to Book Value Ratio (Pb ratio - times</td><td>5.21</td></tr>
    <tr><td>Return on Equity (ROE %)</td><td>38.29</td></tr>
  </tbody>
</table>
`;

test('parseShareSansarQuarterlyHtml extracts full BFI ratios and monetary fields accurately', () => {
  const parsed = parseShareSansarQuarterlyHtml(SAMPLE_BFI_HTML, 'Commercial Bank');
  assert.ok(parsed);
  assert.equal(parsed.fiscalYear, 'Q1 2083/84');
  assert.equal(parsed.eps, 30.34);
  assert.equal(parsed.car, 11.67);
  assert.equal(parsed.cdRatio, 80.01);
  assert.equal(parsed.npl, 4.06);
  assert.equal(parsed.costOfFunds, 2.92);
  assert.equal(parsed.bookValue, 233.9);
  assert.equal(parsed.pe, 18.03);
  assert.equal(parsed.pbv, 2.34);
  assert.equal(parsed.roe, 12.97);
  assert.equal(parsed.paidUpCapital, 33409847000);
  assert.equal(parsed.retainedEarnings, 2264567000);
  assert.equal(parsed.impairmentCharge, 164012000);
  assert.equal(parsed.netProfit, 2555104000);
  assert.ok(parsed.nonOperatingGainPct < 1);
});

test('parseShareSansarQuarterlyHtml computes Hydropower Debt/Equity, Interest Coverage, and Non-Op %', () => {
  const parsed = parseShareSansarQuarterlyHtml(SAMPLE_HYDRO_HTML, 'Hydropower');
  assert.ok(parsed);
  assert.equal(parsed.fiscalYear, 'Q1 2083/84');
  assert.equal(parsed.eps, 57.89);
  assert.equal(parsed.bookValue, 151.2);
  assert.equal(parsed.currentRatio, 0.82);
  assert.ok(Math.abs(parsed.debtToEquity - 1.18) < 0.02, `Expected D/E ~1.18, got ${parsed.debtToEquity}`);
  assert.ok(Math.abs(parsed.interestCoverage - 6.59) < 0.05, `Expected IntCov ~6.59, got ${parsed.interestCoverage}`);
  assert.ok(parsed.nonOperatingGainPct < 0.1);
});

test('parseShareSansarAnnouncementsJson flags recent right-share and promoter sale notices', () => {
  const flags = parseShareSansarAnnouncementsJson({
    data: [
      { title: '<a>The existing promoter of Nabil Bank Limited is selling 1,75,000 shares.</a>', published_date: '2026-11-22' },
      { title: '<a>XYZ Hydro proposes 1:1 right share issue after AGM.</a>', published_date: '2026-12-01' },
      { title: '<a>Old 2024 right share notice</a>', published_date: '2024-05-01' },
    ],
  }, { refDate: '2026-12-13', maxAgeDays: 60 });

  assert.equal(flags.hasPromoterSellNotice, true);
  assert.equal(flags.hasPendingRightShare, true);
  assert.equal(flags.recentNotices.length, 2);
});

test('evaluateFundamentalHealthGate returns PASS for healthy metrics and FAIL/CAUTION on red flags', () => {
  const healthy = evaluateFundamentalHealthGate({
    eps: 57.89,
    debtToEquity: 1.18,
    interestCoverage: 6.59,
    nonOperatingGainPct: 0.03,
  });
  assert.equal(healthy.status, 'PASS');
  assert.equal(healthy.vetoes.length, 0);

  const unhealthy = evaluateFundamentalHealthGate({
    eps: 12.0,
    car: 9.8,
    cdRatio: 91.2,
    npl: 6.1,
    retainedEarnings: -50000000,
    nonOperatingGainPct: 40,
    hasPendingRightShare: true,
  });
  assert.equal(unhealthy.status, 'FAIL');
  assert.ok(unhealthy.vetoes.length >= 3);
  assert.ok(unhealthy.warnings.length >= 2);
});

test('buildQuarterlyReportPayload includes healthGate and deep ratios, and Unified EOD surfaces health gate', () => {
  const deep = parseShareSansarQuarterlyHtml(SAMPLE_HYDRO_HTML, 'Hydropower');
  const payload = buildQuarterlyReportPayload('MANDU', deep, { refDate: '2026-12-13' });
  assert.equal(payload.latest.healthGate.status, 'PASS');
  assert.ok(payload.latest.interestCoverage > 6);

  const selection = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-11',
      fastGate: { exposure: 0.5, label: 'SELECTIVE_50', breadthMa20Pct: 42, turnoverRatio10v60: 1.12 },
      topSignals: [
        {
          symbol: 'BADBFI',
          convictionTier: 'A',
          dotScore: 90,
          sector: 'Commercial Banks',
          ltp: 300,
          ssd: { ssdPct: 85 },
          fundamentalHealth: { status: 'FAIL', vetoes: ['CAR 9.8% < 11%'], warnings: ['Pending Right Share'] },
          tradePlan: { stopLossPrice: 273, targetPrice: 360 },
        },
      ],
    },
  });

  const html = formatUnifiedEodTelegramHtml(selection);
  assert.match(html, /FUNDAMENTAL VETO|CAR 9\.8%/);

  const cardSrc = fs.readFileSync(new URL('../src/components/StockReportsAnnouncementsCard.jsx', import.meta.url), 'utf8');
  for (const marker of ['healthGate', 'cdRatio', 'debtToEquity', 'interestCoverage', 'nonOperatingGainPct']) {
    assert.ok(cardSrc.includes(marker), `StockReportsAnnouncementsCard must render ${marker}`);
  }
});
