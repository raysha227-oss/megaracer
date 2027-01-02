export type RacingLineId = 0 | 1 | 2 | 3;

export const RACING_LINE_NAMES: readonly ['OPTIMAL', 'INSIDE', 'OUTSIDE', 'SWITCHBACK'] = [
  'OPTIMAL',
  'INSIDE',
  'OUTSIDE',
  'SWITCHBACK',
];

export const RL_NUM_ACTIONS = 4;
export const RL_NUM_FEATURES = 16;

/**
 * Compact 4x16 linear contextual policy weights Q(s, a) = W[a] · phi(s).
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
 *  12: insideGapOpen (0..1, open inside corridor width relative to inside kerb)
 *  13: rivalOutsideAhead (0..1, rival positioned on outside entry line ahead)
 *  14: isNarrowStreet (0..1, tight walled street circuit risk)
 *  15: cornerExitGainPotential (0..1, long exit straight * slow-corner traction gain)
 *
 * Trained via on-policy multi-agent contextual REINFORCE across ALL 23 circuits
 * in train_racing_line_rl.ts.
 */
export const RL_POLICY_WEIGHTS: number[][] = [
  // Action 0: OPTIMAL (Menger min-curvature racing line)
  [0.810, -0.121, -0.337, 0.282, 0.192, -0.318, -0.280, -0.354, 0.091, 0.132, -0.147, -0.022, -0.293, -0.310, 0.333, -0.176],
  // Action 1: INSIDE (defensive / dive-bomb inside apex line)
  [0.326, 0.475, 0.264, -1.521, 0.331, -1.031, 1.030, 0.947, -0.081, 0.273, 0.654, 0.221, 0.949, 0.967, -0.453, -0.135],
  // Action 2: OUTSIDE (controlled outside sweep / blocked-inside alternative)
  [0.044, 0.103, 0.203, 0.742, -1.590, 0.252, 0.176, -0.239, 0.094, -0.147, 0.126, 0.347, -0.448, -0.484, -0.307, 0.099],
  // Action 3: SWITCHBACK (V-line wide entry -> delayed apex -> maximum exit drive)
  [-0.091, -0.692, 0.163, 0.285, -0.730, 1.179, 0.434, -0.158, 0.912, 0.620, 0.335, 0.267, -0.233, -0.271, -0.191, 0.995],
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
  insideGapOpen: number;
  rivalOutsideAhead: number;
  minSpeedMs: number;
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
  f[12] = Math.max(0, Math.min(1, inp.insideGapOpen));
  f[13] = Math.max(0, Math.min(1, inp.rivalOutsideAhead));
  f[14] = Math.max(0, Math.min(1, (5.5 - inp.halfW) / 1.4));
  f[15] = Math.max(0, Math.min(1, (inp.exitStraightM / 380) * (1 - inp.minSpeedMs / 75)));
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
