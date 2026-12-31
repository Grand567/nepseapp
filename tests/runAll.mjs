import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const testFiles = [
  'comparativeVerification.test.mjs',
  'bBatchIndicators.test.mjs',
  'cBatchPriceAdjustment.test.mjs',
  'dBatchFundamentals.test.mjs',
  'eBatchRiskManagement.test.mjs',
  'fBatchBacktest.test.mjs',
  'gBatchInvariants.test.mjs',
  'hBatchMacroEvents.test.mjs',
  'iBatchInvestorSafety.test.mjs',
  'jBatchAdvancedEngines.test.mjs',
  'kWhaleDailyArchive.test.mjs',
  'testSmartAlertPipeline.mjs',
  'testTelegramExitAndTracking.mjs',
  'auditCrossModuleConsistency.test.mjs',
  'lBatchShareHubParity.test.mjs',
  'stockyanAndFundamentalsParity.test.mjs',
  'testInstitutionalConfluencePipeline.mjs',
  'testDynamicCapitalEngine.mjs',
  'mBatchCredentialSecurity.test.mjs',
  'nBatchTradingCalendar.test.mjs',
  'oBatchMacdSignalIntegrity.test.mjs',
  'pBatchBacktestValidation.test.mjs',
  'qBatchDataLayerReliability.test.mjs',
  'rBatchBrokerFloorsheetSignals.test.mjs',
  'sBatchTechnicalSignals.test.mjs',
  'tBatchFundamentalSignals.test.mjs',
  'uBatchMarketContextSignals.test.mjs',
  'vBatchStockScoringSelection.test.mjs',
  'wBatchBacktestEngine.test.mjs',
  'xBatchPaperTradingTracker.test.mjs',
  'yBatchScreensAndAlerts.test.mjs',
  'zBatchSystemMonitoring.test.mjs',
  'aaBatchWalkForwardOptimization.test.mjs',
  'abBatchTelegramMorningDigest.test.mjs',
  'acItem1LookAheadFix.test.mjs',
  'adBrokerFloorsheetAudit.test.mjs',
  'aeBatchCrossTabInvariants.test.mjs',
  'afBatchMeroshareKeyMigration.test.mjs',
  'agBatchKathmanduSchedule.test.mjs',
  'ahBatchIpoFallbackStaleLabeling.test.mjs',
  'aiBatchTelegramUnauthorizedLoopGuard.test.mjs',
  'ajBatchCdscTlsVerification.test.mjs',
  'akBatchColdStartWarmupStatus.test.mjs',
  'alBatchPortfolioAuthenticationGuard.test.mjs',
  'amBatchNotificationDiagnosticTest.test.mjs',
  'anBatchStatutoryCircuitRules.test.mjs',
  'aoBatchPushNotificationVerification.test.mjs',
  'apBatch1SecurityHardening.test.mjs',
  'aqBatch2DataParityAndMicrostructure.test.mjs',
  'arBatch3TradingEnginesPaperAndCache.test.mjs',
  'asBatch4FundamentalsNewsMacroBackend.test.mjs',
  'atBatch5P1Remediation.test.mjs',
  'auBatch5BRemediation.test.mjs',
  'avBatch5CRemediation.test.mjs',
  'awBatch5DRemediation.test.mjs',
  'axBatch5E1Remediation.test.mjs',
  'ayBatch5E2Remediation.test.mjs',
  'azBatch6P2Remediation.test.mjs',
  'baSubagentAuditRemediation.test.mjs',
  'testMeroShareWaccDetails.test.mjs',
  'testCumulativeBrokerHolding.test.mjs',
  'marketRules.test.mjs',
  'sharedTradingCalendar.test.mjs',
  'oneDayLiveMerging.test.mjs',
  'multiTimeframeIsolation.test.mjs',
  'httpCacheStrategy.test.mjs',
  'processingAndCatchUp.test.mjs',
  'sessionFreshnessBadge.test.mjs',
  'adminDataFreshness.test.mjs',
  'runtimeSelfCheck.test.mjs',
  'replayHarness.mjs',
  'researchBasis.test.mjs',
  'swingEngine.test.mjs',
  'swingGateEvaluator.test.mjs',
  'swingTradeSelectorView.test.mjs',
  'phase1BackendEodParity.test.mjs',
  'phase2RoutesAndTelegram.test.mjs',
  'phase3CloudSyncAndStorage.test.mjs',
  'phase4Standardization.test.mjs',
  'phase5DashboardStockAndServices.test.mjs',
  'sniper7to10dConsolidation.test.mjs',
  'adaptive3TierSizingLadder.test.mjs',
  'telegramReliabilityAndCommands.test.mjs',
  'portfolioBellTracking.test.mjs'
];

console.log('====================================================');
console.log(` RUNNING FULL NEPSE SUITE VERIFICATION (${testFiles.length} SUITES) `);
console.log('====================================================\n');

let totalFailures = 0;
let totalPassedSuites = 0;

for (const file of testFiles) {
  const filePath = path.join(__dirname, file);
  console.log(`\n▶ [SUITE] ${file}`);
  const result = spawnSync(process.execPath, [filePath], {
    stdio: 'inherit'
  });

  if (result.status !== 0) {
    console.error(`❌ FAILED: ${file} exited with code ${result.status}`);
    totalFailures++;
  } else {
    totalPassedSuites++;
  }
}

console.log('\n====================================================');
console.log(`SUMMARY: ${totalPassedSuites} passed, ${totalFailures} failed out of ${testFiles.length} test suites.`);
console.log('====================================================');

if (totalFailures > 0) {
  process.exit(1);
} else {
  console.log('✅ ALL TEST SUITES PASSED CLEANLY!\n');
  process.exit(0);
}
