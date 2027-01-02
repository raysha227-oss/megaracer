export type RacingLineId = 0 | 1 | 2 | 3;

export const RACING_LINE_NAMES: readonly ['OPTIMAL', 'INSIDE', 'OUTSIDE', 'SWITCHBACK'] = [
  'OPTIMAL',
  'INSIDE',
  'OUTSIDE',
  'SWITCHBACK',
];

export const RL_NUM_ACTIONS = 4;
export const RL_NUM_FEATURES = 12;

/**
 * Compact 4x12 linear contextual policy weights Q(s, a) = W[a] · phi(s).
 * Features phi(s):
 *   0: bias = 1
 *   1: isTurn1 (0 or 1)
 *   2: packAhead (0..1)
 *   3: insideBlocked (0..1)
 *   4: outsideBlocked (0..1)
 *   5: rivalDefendingInside (0..1)
 *   6: closingRate (-1..1, positive when catching rival ahead)
 *   7: attackerBehind (0..1)
 *   8: exitStraightNorm (0..1, length / 450m)
 *   9: cornerSharpness (0..1, |peakCurv| / 0.065)
 *  10: aggression (0..1)
 *  11: trackWidthNorm (0..1, (halfW - 4.0) / 4.0)
 *
 * Initialized with F1 racecraft priors; updated by offline contextual REINFORCE
 * rollouts in train_racing_line_rl.ts.
 */
export const RL_POLICY_WEIGHTS: number[][] = [
  // Action 0: OPTIMAL (Menger min-curvature racing line)
  [1.105, -0.331, -0.418, 0.336, 0.243, -0.513, -0.230, -0.517, 0.060, 0.194, -0.173, -0.083],
  // Action 1: INSIDE (defensive / dive-bomb inside apex line)
  [0.235, 0.516, 0.284, -2.269, 0.426, -1.182, 0.793, 1.276, -0.187, 0.331, 0.613, 0.332],
  // Action 2: OUTSIDE (high-momentum outside sweep / T1 fan-out)
  [0.197, 0.568, 0.477, 0.852, -2.269, 0.386, 0.330, -0.281, 0.151, -0.138, 0.291, 0.526],
  // Action 3: SWITCHBACK (wide entry -> delayed late apex -> strong exit drive)
  [-0.072, 0.381, 0.224, 0.325, -0.906, 1.356, 0.620, -0.195, 0.969, 0.795, 0.451, 0.359],
];

export interface CornerFeatureInput {
  isTurn1: boolean;
  packAhead: number;
  insideBlocked: number;
  outsideBlocked: number;
  rivalDefendingInside: number;
  closingRate: number;
  attackerBehind: number;
  exitStraightM: number;
  peakCurv: number;
  aggression: number;
  halfW: number;
}

export function buildCornerFeatures(inp: CornerFeatureInput, out?: Float64Array): Float64Array {
  const f = out ?? new Float64Array(RL_NUM_FEATURES);
  f[0] = 1.0;
  f[1] = inp.isTurn1 ? 1.0 : 0.0;
  f[2] = Math.max(0, Math.min(1, inp.packAhead));
  f[3] = Math.max(0, Math.min(1, inp.insideBlocked));
  f[4] = Math.max(0, Math.min(1, inp.outsideBlocked));
  f[5] = Math.max(0, Math.min(1, inp.rivalDefendingInside));
  f[6] = Math.max(-1, Math.min(1, inp.closingRate));
  f[7] = Math.max(0, Math.min(1, inp.attackerBehind));
  f[8] = Math.max(0, Math.min(1, inp.exitStraightM / 450));
  f[9] = Math.max(0, Math.min(1, Math.abs(inp.peakCurv) / 0.065));
  f[10] = Math.max(0, Math.min(1, inp.aggression));
  f[11] = Math.max(0, Math.min(1, (inp.halfW - 4.0) / 4.0));
  return f;
}

export function computeActionLogits(
  features: ArrayLike<number>,
  weights: number[][] = RL_POLICY_WEIGHTS,
  out?: Float64Array
): Float64Array {
  const logits = out ?? new Float64Array(RL_NUM_ACTIONS);
  for (let a = 0; a < RL_NUM_ACTIONS; a++) {
    const wa = weights[a];
    let s = 0;
    for (let k = 0; k < RL_NUM_FEATURES; k++) s += wa[k] * features[k];
    logits[a] = s;
  }
  return logits;
}

export function computeMaskedSoftmax(
  logits: ArrayLike<number>,
  legalMask: ArrayLike<boolean>,
  temperature = 1.0,
  out?: Float64Array
): Float64Array {
  const probs = out ?? new Float64Array(RL_NUM_ACTIONS);
  const invT = 1.0 / Math.max(0.05, temperature);
  let maxL = -1e9;
  for (let a = 0; a < RL_NUM_ACTIONS; a++) {
    if (legalMask[a] && logits[a] > maxL) maxL = logits[a];
  }
  if (maxL < -1e8) {
    probs[0] = 1;
    probs[1] = 0;
    probs[2] = 0;
    probs[3] = 0;
    return probs;
  }
  let sum = 0;
  for (let a = 0; a < RL_NUM_ACTIONS; a++) {
    if (!legalMask[a]) {
      probs[a] = 0;
      continue;
    }
    const e = Math.exp(Math.max(-30, Math.min(30, (logits[a] - maxL) * invT)));
    probs[a] = e;
    sum += e;
  }
  const invS = sum > 0 ? 1.0 / sum : 1.0;
  for (let a = 0; a < RL_NUM_ACTIONS; a++) probs[a] *= invS;
  return probs;
}

const SCRATCH_LOGITS = new Float64Array(RL_NUM_ACTIONS);
const SCRATCH_PROBS = new Float64Array(RL_NUM_ACTIONS);

/**
 * Selects a legal RacingLineId using the RL policy.
 * When `sampleSeed` is in [0, 1), samples from the masked softmax (used for T1 diversity & RL training);
 * otherwise returns the argmax legal action.
 */
export function selectCornerRacingLine(
  features: ArrayLike<number>,
  legalMask: readonly [boolean, boolean, boolean, boolean],
  sampleSeed?: number,
  temperature = 0.72
): RacingLineId {
  computeActionLogits(features, RL_POLICY_WEIGHTS, SCRATCH_LOGITS);
  if (sampleSeed === undefined || sampleSeed < 0) {
    let bestA = 0;
    let bestV = -1e9;
    for (let a = 0; a < RL_NUM_ACTIONS; a++) {
      if (legalMask[a] && SCRATCH_LOGITS[a] > bestV) {
        bestV = SCRATCH_LOGITS[a];
        bestA = a;
      }
    }
    return bestA as RacingLineId;
  }
  computeMaskedSoftmax(SCRATCH_LOGITS, legalMask, temperature, SCRATCH_PROBS);
  let cdf = 0;
  for (let a = 0; a < RL_NUM_ACTIONS; a++) {
    if (!legalMask[a]) continue;
    cdf += SCRATCH_PROBS[a];
    if (sampleSeed <= cdf) return a as RacingLineId;
  }
  for (let a = 0; a < RL_NUM_ACTIONS; a++) {
    if (legalMask[a]) return a as RacingLineId;
  }
  return 0;
}
