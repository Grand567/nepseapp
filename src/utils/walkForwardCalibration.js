/**
 * Drabyashree NEPSE — Walk-Forward Platt Logistic Calibration Engine
 * ─────────────────────────────────────────────────────────────────────────────
 * Replaces uncalibrated heuristic log-odds sigmoids with strict chronological
 * walk-forward Platt calibration (`P(y=1 | z) = sigmoid(a * z + b)`) fitted ONLY
 * on the historical training prefix (70%) and evaluated out-of-sample (OOS) on the
 * unseen chronological tail (30%), reporting:
 *   - `isCalibrated` (true when N >= 20 zero-lookahead samples)
 *   - `totalSamples` & `oosSampleSize`
 *   - `oosAccuracyPct` (directional win accuracy on unseen holdout)
 *   - `oosBrierScore` (proper probabilistic scoring rule; < 0.25 beats coin flip)
 *   - `oosBaseWinRatePct` (actual realized net-of-friction base rate)
 *   - `plattA`, `plattB` (L2-regularized fitted calibration coefficients)
 */

const SIG_HIGH = 1 / (1 + Math.exp(-20));
const SIG_LOW = 1 / (1 + Math.exp(20));

export function sigmoid(x) {
  if (!Number.isFinite(x)) return 0.5;
  if (x > 20) return SIG_HIGH;
  if (x < -20) return SIG_LOW;
  return 1 / (1 + Math.exp(-x));
}

/**
 * Fits L2-regularized 1D Platt logistic calibration P(y=1|z) = sigmoid(a*z + b)
 * using deterministic batch gradient descent with step clamping (zero external deps).
 */
export function fitPlattScaling(pairs = [], options = {}) {
  const minSamples = Number(options.minSamples ?? 20);
  const valid = (Array.isArray(pairs) ? pairs : []).filter(
    (p) => p && Number.isFinite(Number(p.score)) && (p.label === 0 || p.label === 1)
  );

  if (valid.length < minSamples) {
    return {
      isCalibrated: false,
      mode: 'HEURISTIC_FALLBACK',
      totalSamples: valid.length,
      trainSamples: 0,
      oosSampleSize: 0,
      oosAccuracyPct: null,
      oosBrierScore: null,
      oosBaseWinRatePct: null,
      plattA: 1.0,
      plattB: 0.0,
    };
  }

  // Strict chronological walk-forward split: 70% train -> 30% unseen OOS validation
  const splitIdx = Math.max(12, Math.floor(valid.length * 0.7));
  const train = valid.slice(0, splitIdx);
  const test = valid.slice(splitIdx);

  // Target prior smoothing (Platt 1999) prevents infinite log-odds on small samples
  const posCount = train.reduce((s, p) => s + p.label, 0);
  const negCount = train.length - posCount;
  const tPlus = (posCount + 1) / (posCount + 2);
  const tMinus = 1 / (negCount + 2);

  let a = 0.8;
  let b = Math.log((posCount + 1) / (negCount + 1));
  const lr = 0.08;
  const lambda = 0.12; // L2 regularization toward a=0.8, b=prior
  const epochs = 180;

  for (let ep = 0; ep < epochs; ep++) {
    let gradA = 0;
    let gradB = 0;
    for (let i = 0; i < train.length; i++) {
      const z = Number(train[i].score);
      const yTarget = train[i].label === 1 ? tPlus : tMinus;
      const p = sigmoid(a * z + b);
      const err = p - yTarget;
      gradA += err * z;
      gradB += err;
    }
    gradA = gradA / train.length + lambda * (a - 0.8);
    gradB = gradB / train.length + lambda * b;
    a = Math.max(0.15, Math.min(2.8, a - lr * gradA));
    b = Math.max(-2.0, Math.min(2.0, b - lr * gradB));
  }

  // Out-of-sample evaluation on strictly unseen chronological holdout
  let oosCorrect = 0;
  let brierSum = 0;
  let oosWins = 0;
  for (const sample of test) {
    const p = sigmoid(a * Number(sample.score) + b);
    const pred = p >= 0.5 ? 1 : 0;
    if (pred === sample.label) oosCorrect++;
    if (sample.label === 1) oosWins++;
    brierSum += Math.pow(p - sample.label, 2);
  }

  const nTest = test.length;
  const oosAccuracyPct = nTest > 0 ? +((oosCorrect / nTest) * 100).toFixed(1) : null;
  const oosBrierScore = nTest > 0 ? +(brierSum / nTest).toFixed(4) : null;
  const oosBaseWinRatePct = nTest > 0 ? +((oosWins / nTest) * 100).toFixed(1) : null;

  // Final refit on all available historical samples (still strictly before current inference bar)
  // while reporting the HONEST out-of-sample accuracy & Brier score from the 70/30 holdout above!
  let aFinal = a;
  let bFinal = b;
  const allPos = valid.reduce((s, p) => s + p.label, 0);
  const allNeg = valid.length - allPos;
  const tPlusAll = (allPos + 1) / (allPos + 2);
  const tMinusAll = 1 / (allNeg + 2);
  for (let ep = 0; ep < 90; ep++) {
    let gradA = 0;
    let gradB = 0;
    for (let i = 0; i < valid.length; i++) {
      const z = Number(valid[i].score);
      const yTarget = valid[i].label === 1 ? tPlusAll : tMinusAll;
      const p = sigmoid(aFinal * z + bFinal);
      const err = p - yTarget;
      gradA += err * z;
      gradB += err;
    }
    gradA = gradA / valid.length + lambda * (aFinal - 0.8);
    gradB = gradB / valid.length + lambda * bFinal;
    aFinal = Math.max(0.15, Math.min(2.8, aFinal - lr * gradA));
    bFinal = Math.max(-2.0, Math.min(2.0, bFinal - lr * gradB));
  }

  return {
    isCalibrated: true,
    mode: 'WALK_FORWARD_PLATT',
    totalSamples: valid.length,
    trainSamples: train.length,
    oosSampleSize: nTest,
    oosAccuracyPct,
    oosBrierScore,
    oosBaseWinRatePct,
    plattA: +aFinal.toFixed(3),
    plattB: +bFinal.toFixed(3),
  };
}

/**
 * Evaluates calibrated probability for a current raw score `z`.
 */
export function applyPlattCalibration(rawScore, calibration, fallbackScale = 1.0) {
  const z = Number(rawScore) || 0;
  if (calibration && calibration.isCalibrated) {
    return sigmoid(calibration.plattA * z + calibration.plattB) * 100;
  }
  return sigmoid(z * fallbackScale) * 100;
}
