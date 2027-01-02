import {
  COMPOUND_GRIP,
  COMPOUND_FULL_GP_WEAR,
  SURFACE_PRESETS,
  type CarState,
  type DriverInput,
  type SurfaceType,
} from './types';
import {
  deltaT,
  isInRangeT,
  forwardDeltaT,
  wrapT,
  type FrenetSample,
} from '../track/trackRuntime2026';

export interface TrackPhysicsContext {
  lengthMeters: number;
  widthMeters: number;
  getHalfWidthAt?: (t: number) => number;
  getBarrierHalfWidthAt?: (t: number, side: -1 | 1) => number;
  sampleAt: (t: number, out: FrenetSample) => void;
  projectWorldToTrack: (
    worldX: number,
    worldZ: number,
    hintT: number,
    out: FrenetSample,
    outProj?: { t: number; lateralOffset: number }
  ) => { t: number; lateralOffset: number };
  pitLane: {
    side: 'left' | 'right';
    entryT: number;
    entryLineT: number;
    boxStopT: number;
    exitLineT: number;
    speedLimitKmh: number;
    optimalTurnInSpeedKmh?: number;
    exitMergeM?: number;
    exitStyle?: string;
    blendLineColor?: string;
    tunnelLengthM?: number;
    exitRejoinSide?: 'left' | 'right';
    garagesTrackSide?: boolean;
    entryStyle?: 'standard' | 'chicane' | 'wide_sweep';
  };
  weather: 'DRY' | 'DAMP' | 'WET';
  weatherGripMult: number; // 1.0 dry, 0.78 damp, 0.62 wet
  slipstreamBonus: number; // 0..0.11 when towing closely behind a rival
  speedCapMs?: number;     // optional SC/VSC speed limiter cap
  getSurfaceAt: (t: number, lateralOffset: number) => CarState['surface'];
  roadCurvature?: number;
  assistMode?: 'EASY' | 'BALANCED' | 'SIM';
  steerSensMult?: number;  // 0.72 (1/5) .. 1.38 (5/5), live [ / ] tuning
  maxBarrierOffset?: number;
  rewardPitBonusSec?: number;
  drsZoneActive?: boolean;
  overtakeEligible?: boolean;
  isRaceSession?: boolean;
  isQualifyingSession?: boolean;
  realF1GripMult?: number;
  realF1PowerMult?: number;
  fullGpDistM?: number;
  isPlayer?: boolean;
  pitBoxOccupied?: boolean;
  pitFastLaneLeadGapM?: number;
  pitReleaseBlocked?: boolean;
}

const SAFETY_MAX_SPEED_MS = 108.0; // Safety upper bound only; Vmax is power/drag limited!
const V_AERO_REF = 75.0;           // 270 km/h ground-effect reference speed
const CAR_HALF_WIDTH = 0.95;
const WHEEL_TRACK_HALF = 0.92;
const GRAVITY = 9.81;
const ALPHA_PEAK_F = 0.098;        // ~5.6 deg crisp peak F1 front slick slip angle
const ALPHA_PEAK_R = 0.076;        // ~4.4 deg high-stiffness planted rear axle (zero snap-oversteer!)

// Two-lane FIA pit geometry constants (matched 1:1 with TrackRuntime2026)
export const PIT_WALL_OFFSET_EXTRA = 1.85;
export const PIT_WALL_HALF_THICKNESS = 0.28;
export const PIT_FAST_LANE_EXTRA = 4.15;
export const PIT_BOX_LANE_EXTRA = 8.95;
export const INVERTED_PIT_BOX_LANE_EXTRA = 11.15;
export const INVERTED_PIT_FAST_LANE_EXTRA = 15.80;
export const INVERTED_PIT_OUTER_EXTRA = 18.20;
export const PIT_EXIT_MERGE_METERS = 165;

export function getPitFastLaneExtra(pit: TrackPhysicsContext['pitLane']): number {
  return pit.garagesTrackSide ? INVERTED_PIT_FAST_LANE_EXTRA : PIT_FAST_LANE_EXTRA;
}

export function getPitBoxLaneExtra(pit: TrackPhysicsContext['pitLane']): number {
  return pit.garagesTrackSide ? INVERTED_PIT_BOX_LANE_EXTRA : PIT_BOX_LANE_EXTRA;
}

export function getPitOuterExtra(pit: TrackPhysicsContext['pitLane']): number {
  return pit.garagesTrackSide ? INVERTED_PIT_OUTER_EXTRA : 12.05;
}

/** Direction to steer from the Fast Lane into the team pit box (-1 left / +1 right). */
export function getPitBoxTurnDir(pit: TrackPhysicsContext['pitLane']): -1 | 1 {
  const pitDir = pit.side === 'right' ? 1 : -1;
  return (pit.garagesTrackSide ? -pitDir : pitDir) as -1 | 1;
}

export function getPitExitMergeMeters(pit: TrackPhysicsContext['pitLane']): number {
  return pit.exitMergeM ?? PIT_EXIT_MERGE_METERS;
}

const OPTIMAL_TYRE_TEMP: Record<CarState['compound'], number> = {
  SOFT: 96,
  MEDIUM: 100,
  HARD: 104,
  INTER: 82,
  WET: 72,
};

// Scratch structs (zero per-frame heap allocations)
const SCRATCH_SAMPLE: FrenetSample = {
  px: 0, py: 0, pz: 0,
  tx: 0, ty: 0, tz: 0,
  rx: 0, ry: 0, rz: 0,
  yaw: 0, pitch: 0, bankRad: 0, curv: 0,
};
const SCRATCH_PROJ = { t: 0, lateralOffset: 0 };

export function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function wrapAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function smoothstep(x: number): number {
  const c = clamp(x, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Smooth monotonic-plateau tire curve (GoRaceF1 planted stability + crisp F1 stiffness):
 * - Crisp initial cornering stiffness (1.72 at x=0) for surgical line placement
 * - Reaches ~0.94 at |x|=1 and holds a rock-solid 0.99 plateau (zero snap-oversteer cliff!)
 */
const PACEJKA_INIT_SLOPE = 1.72;
function evalPacejkaNorm(x: number): number {
  const ax = Math.abs(x);
  if (ax < 1e-6) return 0;
  const sgn = x >= 0 ? 1 : -1;
  return sgn * Math.tanh(1.72 * ax);
}

/** Auto gearbox curve mapped across Reverse, Neutral, and 8 forward gears. */
export function updateGearAndRpm(car: CarState): void {
  if (car.inReverse) {
    car.gear = -1;
    car.rpmNorm = clamp(0.22 + (Math.abs(car.vLong) / 8.0) * 0.65, 0.2, 0.92);
    return;
  }
  const kmh = car.speedMs * 3.6;
  if (kmh < 2) {
    car.gear = 1;
    car.rpmNorm = 0.14;
    return;
  }
  const shifts = [0, 86, 128, 170, 210, 248, 285, 318, 365];
  let g = 1;
  while (g < 8 && kmh > shifts[g]) g++;
  car.gear = g;
  const lo = g === 1 ? 0 : shifts[g - 1] * 0.78;
  const hi = shifts[g];
  car.rpmNorm = clamp((kmh - lo) / Math.max(10, hi - lo), 0.18, 1.0);
}

/** Re-synchronizes world coordinates (worldX, worldZ, worldYaw) from Frenet (t, lateralOffset, headingOffset). */
export function syncWorldFromTrack(car: CarState, track: TrackPhysicsContext): void {
  track.sampleAt(car.t, SCRATCH_SAMPLE);
  car.worldX = SCRATCH_SAMPLE.px + SCRATCH_SAMPLE.rx * car.lateralOffset;
  car.worldZ = SCRATCH_SAMPLE.pz + SCRATCH_SAMPLE.rz * car.lateralOffset;
  car.worldYaw = wrapAngle(SCRATCH_SAMPLE.yaw - car.headingOffset);
  const fx = -Math.sin(car.worldYaw);
  const fz = -Math.cos(car.worldYaw);
  const rx = Math.cos(car.worldYaw);
  const rz = -Math.sin(car.worldYaw);
  car.worldVx = fx * car.vLong + rx * car.vLat;
  car.worldVz = fz * car.vLong + rz * car.vLat;
  car.worldInitialized = true;
}

/**
 * True World-Space Newtonian 2-DOF Dynamic Vehicle Physics Step (~133+ Hz substeps):
 * - ZERO self-steering or spline auto-turning: worldYaw changes strictly from tire forces!
 * - True F1 25 mechanical (~1.8-1.9G) + ground-effect aero downforce (~4.9-5.2G at 280 km/h)
 * - Power/drag-limited Vmax (natural +16-21 km/h DRS gain, zero artificial chassis speed clamp)
 * - Left/right 2-wheel vs 4-wheel surface sampling + high-kerb Venturi floor unsealing
 * - F1 25 stomp-then-bleed braking, trail-brake rotation, on/off-throttle differential
 * - Authentic F1 25 two-lane pit lane with live countdown & timed pit-box turn-in
 */
export function stepCarPhysics(
  car: CarState,
  input: DriverInput,
  track: TrackPhysicsContext,
  dt: number
): boolean {
  const clampedDt = Math.min(Math.max(dt, 0), 0.05);
  const substeps = Math.max(1, Math.ceil(clampedDt / 0.0075));
  const subDt = clampedDt / substeps;

  if (!car.worldInitialized) {
    car.vLong = car.inReverse ? -car.speedMs : car.speedMs;
    syncWorldFromTrack(car, track);
  }

  // Toggle Pit Request ONCE per frame (only when on track; inside FAST_LANE togglePit triggers box turn-in!)
  let pitTurnInPressed = false;
  if (!car.retired && input.togglePit) {
    if (car.pitState === 'ON_TRACK') {
      car.pitState = 'REQUESTED';
      car.pitTurnInQuality = 'NONE';
      car.pitSpeedingPenalty = false;
    } else if (car.pitState === 'REQUESTED') {
      car.pitState = 'ON_TRACK';
    } else if (car.pitState === 'FAST_LANE') {
      pitTurnInPressed = true;
    }
  }

  // Manual DRS toggle ONCE per frame
  if (!car.retired && input.toggleDrs) {
    if (car.drsActive) {
      car.drsActive = false;
    } else if (car.drsAvailable && input.brake < 0.05) {
      car.drsActive = true;
    }
  }

  let inPit = false;
  for (let s = 0; s < substeps; s++) {
    inPit = stepCarPhysicsSingle(car, input, track, subDt, s === 0 && pitTurnInPressed) || inPit;
  }
  return inPit;
}

function getTrackHalfW(track: TrackPhysicsContext, t: number): number {
  return track.getHalfWidthAt ? track.getHalfWidthAt(t) : track.widthMeters * 0.5;
}

/** True when the car is on the Pit Entry Road, Two-Lane Pit Complex, or Pit Exit Merge Road. */
export function isOnPitRoadSurface(
  t: number,
  lateralOffset: number,
  track: TrackPhysicsContext
): boolean {
  const pit = track.pitLane;
  const pitDir = pit.side === 'right' ? 1 : -1;
  const halfW = getTrackHalfW(track, t);
  const entryStartT = wrapT(pit.entryT - 0.014);
  const exitMergeM = getPitExitMergeMeters(pit);
  const exitMergeT = wrapT(pit.exitLineT + exitMergeM / track.lengthMeters);
  if (!isInRangeT(t, entryStartT, exitMergeT)) return false;

  if (pit.exitStyle === 'yas_marina_tunnel' && isInRangeT(t, pit.exitLineT, exitMergeT)) {
    const tunnelEndT = wrapT(pit.exitLineT + (pit.tunnelLengthM ?? 185) / track.lengthMeters);
    if (isInRangeT(t, pit.exitLineT, tunnelEndT)) return true;
    const rejoinDir = (pit.exitRejoinSide ?? 'left') === 'right' ? 1 : -1;
    const signedRejoin = lateralOffset * rejoinDir;
    return signedRejoin >= halfW - 0.3 && signedRejoin <= halfW + 7.2;
  }

  const signedLat = lateralOffset * pitDir;
  const maxOuter = pit.garagesTrackSide ? 18.6 : 12.2;
  return signedLat >= halfW - 0.3 && signedLat <= halfW + maxOuter;
}

function stepCarPhysicsSingle(
  car: CarState,
  input: DriverInput,
  track: TrackPhysicsContext,
  stepDt: number,
  pitTurnInPressed: boolean
): boolean {
  if (car.ghostTimerSec > 0) car.ghostTimerSec = Math.max(0, car.ghostTimerSec - stepDt);
  if (car.missedPitEntryTimer > 0) car.missedPitEntryTimer = Math.max(0, car.missedPitEntryTimer - stepDt);
  if (car.pitTurnInFeedbackTimer > 0) {
    car.pitTurnInFeedbackTimer = Math.max(0, car.pitTurnInFeedbackTimer - stepDt);
  }

  if (car.retired) {
    car.vLong *= Math.exp(-3.0 * stepDt);
    car.vLat *= Math.exp(-8.0 * stepDt);
    car.speedMs = Math.abs(car.vLong);
    car.lateralVel = car.vLat;
    car.yawRate *= Math.exp(-8.0 * stepDt);
    car.overtakeActive = false;
    car.drsActive = false;
    car.bumpIntensity = 0;
    car.pitTurnInCountdownSec = null;
    updateGearAndRpm(car);
    return false;
  }

  // Authentic F1 25 Pit-Lane State Machine (FAST_LANE -> BOX_TURN_IN -> SERVICING -> BOX_RELEASE)
  // Pre-pit entry (REQUESTED / ENTERING) and post-pit exit past exitLineT use 100% real world-space physics!
  if (handlePitLaneStateMachine(car, input, track, stepDt, pitTurnInPressed)) {
    car.vLong = car.speedMs;
    car.vLat = 0;
    car.yawRate = 0;
    car.drsActive = false;
    car.offTrack = false;
    syncWorldFromTrack(car, track);
    updateGearAndRpm(car);
    return true;
  }

  const prevT = car.t;
  car.contactDamageCooldownSec = Math.max(0, (car.contactDamageCooldownSec ?? 0) - stepDt);
  car.contactScrubSec = Math.max(0, (car.contactScrubSec ?? 0) - stepDt);
  track.sampleAt(car.t, SCRATCH_SAMPLE);
  const halfW = getTrackHalfW(track, car.t);
  const roadCurv = SCRATCH_SAMPLE.curv;
  const absCurv = Math.abs(roadCurv);

  // 1. Left/Right Wheel-Track Surface Sampling, Venturi Floor Seal & Chassis Traits
  const surfL: SurfaceType = track.getSurfaceAt(car.t, car.lateralOffset - WHEEL_TRACK_HALF);
  const surfR: SurfaceType = track.getSurfaceAt(car.t, car.lateralOffset + WHEEL_TRACK_HALF);
  const pL = SURFACE_PRESETS[surfL];
  const pR = SURFACE_PRESETS[surfR];
  car.surface = pL.grip <= pR.grip ? surfL : surfR;

  const avgSurfGrip = 0.5 * (pL.grip + pR.grip);
  const avgSurfDrag = 0.5 * (pL.drag + pR.drag);
  const avgSurfBump = 0.5 * (pL.bump + pR.bump);
  const avgSink = 0.5 * ((pL.sinkFactor ?? 0) + (pR.sinkFactor ?? 0));

  // Ground-effect Venturi floor unsealing when straddling deep over high kerb peaks (> halfW + 0.60m)
  const deepKerb =
    (surfL === 'kerb' || surfR === 'kerb') && Math.abs(car.lateralOffset) > halfW + 0.60;
  const floorSealMult = deepKerb ? 0.85 : 1.0;

  const speedMs = Math.abs(car.vLong);
  car.speedMs = speedMs;
  const speedKmh = speedMs * 3.6;
  const speedRatio = clamp(speedMs / 98.5, 0, 1);

  const tp = car.teamPerf;
  // 2026 FIA Tech Regs Art. C3.4.1: max wheelbase 3400 mm (3.40 m), min mass 768 kg, max width 1900 mm
  const wheelbaseM = clamp(tp.wheelbaseM ?? 3.38, 3.28, 3.40);
  const Lf = wheelbaseM * 0.515;
  const Lr = wheelbaseM * 0.485;
  const hCg = 0.27;
  const izOverM = 1.26 * (wheelbaseM / 3.38) * (wheelbaseM / 3.38);
  const midCornerBlend = smoothstep((speedMs - 22) / 30) * (1 - smoothstep((speedMs - 55) / 25));
  const aeroDownforceTrait =
    (tp.aeroDownforce ?? (0.5 * tp.highSpeedCorner + 0.5 * tp.midSpeedCorner)) *
    (1 + (tp.midSpeedCorner - 1.0) * 0.25 * midCornerBlend);
  const aeroDragTrait = tp.aeroDrag ?? (2.0 - tp.straightLine);
  const mechGripTrait = tp.mechGrip ?? tp.lowSpeedCorner;
  const aeroBalanceFront = tp.aeroBalanceFront ?? 0.0;
  const puTorqueLow = tp.puTorqueLow ?? tp.straightLine;
  const puPowerTrait = 0.55 * tp.straightLine + 0.45 * puTorqueLow;
  const ersEfficiency = tp.ersEfficiency ?? 1.0;

  // Weather/compound match curve
  let weatherMatch = 1.0;
  if (track.weather === 'WET') {
    weatherMatch = car.compound === 'WET' ? 1.24 : car.compound === 'INTER' ? 1.04 : 0.56;
  } else if (track.weather === 'DAMP') {
    weatherMatch = car.compound === 'INTER' ? 1.18 : car.compound === 'WET' ? 0.96 : 0.78;
  } else {
    weatherMatch = car.compound === 'WET' ? 0.68 : car.compound === 'INTER' ? 0.84 : 1.0;
  }

  // Smooth parabolic F1 25 tyre thermal operating window around compound optimal temperature
  const slipHeat = (car.frontSlipRatio + car.rearSlipRatio) * 11;
  const optTemp = OPTIMAL_TYRE_TEMP[car.compound] ?? 100;
  const targetTemp =
    76 +
    car.cornerLoad * 29 +
    slipHeat +
    (car.surface === 'kerb' ? 4 : 0) +
    (track.weather === 'WET' ? -18 : track.weather === 'DAMP' ? -8 : 0) +
    car.tyreFlatSpot * 18;
  car.tyreTempC += (clamp(targetTemp, 60, 138) - car.tyreTempC) * Math.min(1, 0.24 * stepDt);
  const tempDelta = car.tyreTempC - optTemp;
  const tempPenalty = clamp(1.0 - 0.00018 * tempDelta * tempDelta, 0.82, 1.0);

  // Nonlinear F1 25 tyre wear cliff past 68% wear
  const wearGrip =
    car.tyreWear <= 0.68
      ? 1.0 - 0.18 * car.tyreWear
      : Math.max(0.56, 1.0 - 0.18 * 0.68 - 0.56 * (car.tyreWear - 0.68));

  // Component damage penalties
  car.frontWingDamage = Math.max(
    car.frontWingDamageL,
    car.frontWingDamageR,
    (car.frontWingDamageL + car.frontWingDamageR) * 0.65
  );
  const suspAvg =
    (car.suspensionDamage[0] +
      car.suspensionDamage[1] +
      car.suspensionDamage[2] +
      car.suspensionDamage[3]) *
    0.25;
  const sidepodDmg = Math.max(car.sidepodDamageL, car.sidepodDamageR);
  const assist = track.assistMode ?? 'BALANCED';
  const wingPenalty = 1.0 - car.frontWingDamage * (assist === 'EASY' ? 0.16 : 0.28);
  const floorPenalty = 1.0 - car.floorDamage * 0.24 * speedRatio;
  const rearWingPenalty = 1.0 - car.rearWingDamage * 0.24 * speedRatio;
  const suspPenalty = 1.0 - suspAvg * 0.25;
  const flatSpotPenalty = 1.0 - car.tyreFlatSpot * 0.12;
  const puncturePenalty = car.puncture ? 0.50 : 1.0;

  // FIA DRS/SM closure rules (auto-close on braking, leaving zone, or heavy WET; DAMP uses Low-Grip SM LG points)
  if (!car.drsAvailable || input.brake > 0.05 || track.weather === 'WET') {
    car.drsActive = false;
  }
  const drsOpen = car.drsActive && input.brake < 0.05 && input.throttle > 0.20;

  // Natural rubbered racing groove & off-line marbles (DRY) vs wet-line raw asphalt & slick paint (DAMP/WET)
  let lineGripMult = 1.0;
  let wetPaintUnstable = false;
  let puddleDrag = 0;
  if (track.weather === 'DAMP' || track.weather === 'WET') {
    const wetSeverity = track.weather === 'WET' ? 1.0 : 0.55;
    if (car.surface === 'asphalt' && absCurv > 0.008) {
      const curvSign = Math.sign(roadCurv);
      const idealApexLat = curvSign * halfW * 0.64;
      const distFromApex = Math.abs(car.lateralOffset - idealApexLat);
      if (distFromApex < halfW * 0.45) {
        // The dry rubbered line becomes slick ice in the rain
        lineGripMult = 1.0 - (1 - distFromApex / (halfW * 0.45)) * (0.17 * wetSeverity);
      } else if (car.lateralOffset * curvSign < -halfW * 0.12 && Math.abs(car.lateralOffset) < halfW - 0.75) {
        // Outer raw asphalt has unrubbered coarse stone texture -> extra wet bite!
        lineGripMult = 1.0 + 0.095 * wetSeverity;
      }
    }
    // Wet painted curbs & white track-edge lines have minimal friction
    const onWetPaint =
      surfL === 'kerb' ||
      surfR === 'kerb' ||
      surfL === 'painted' ||
      surfR === 'painted' ||
      Math.abs(car.lateralOffset) > halfW - 0.55;
    if (onWetPaint) {
      lineGripMult *= 1.0 - 0.34 * wetSeverity;
      if (input.throttle > 0.70 || input.brake > 0.70) wetPaintUnstable = true;
    }
    // Drainage puddles pooling along the low gutter on cambered corners in heavy WET
    if (
      track.weather === 'WET' &&
      Math.abs(SCRATCH_SAMPLE.bankRad) > 0.015 &&
      Math.sign(car.lateralOffset) === Math.sign(SCRATCH_SAMPLE.bankRad) &&
      Math.abs(car.lateralOffset) > halfW * 0.58 &&
      speedMs > 42
    ) {
      lineGripMult *= 0.90;
      puddleDrag = 0.8;
    }
  } else if (car.surface === 'asphalt' && absCurv > 0.008) {
    const curvSign = Math.sign(roadCurv);
    const idealApexLat = curvSign * halfW * 0.64;
    const distFromApex = Math.abs(car.lateralOffset - idealApexLat);
    if (distFromApex < halfW * 0.45) {
      lineGripMult = 1.032 - (distFromApex / (halfW * 0.45)) * 0.032;
    } else if (car.lateralOffset * curvSign < -halfW * 0.30) {
      const marbleDepth = clamp(
        (-car.lateralOffset * curvSign - halfW * 0.30) / Math.max(1.5, halfW * 0.70),
        0,
        1
      );
      lineGripMult = 1.0 - marbleDepth * 0.055;
    }
  }

  // 2. 2026 Power Unit: Strategy Mode (1..10) + Reworked HARVEST / BALANCED / DEPLOY + 350 kW Overtake Mode
  const STRAT_IDX = clamp(Math.round(car.stratMode ?? 5), 1, 10) - 1;
  // [powerMult, passiveDeploy, harvestMult, wearMult, coolMult]
  const STRAT_TABLE: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [1.032, 0.55, 0.72, 1.22, 0.70], // 1: QUALI MAX
    [1.022, 0.42, 0.80, 1.14, 0.80], // 2: ATTACK
    [1.013, 0.28, 0.88, 1.07, 0.90], // 3: PUSH
    [1.006, 0.16, 0.95, 1.02, 0.96], // 4: PACE
    [1.000, 0.10, 1.00, 1.00, 1.00], // 5: STANDARD
    [0.990, 0.06, 1.06, 0.82, 1.12], // 6: TYRE MANAGE
    [0.982, 0.00, 1.38, 0.90, 1.22], // 7: RECHARGE
    [0.975, 0.00, 1.15, 0.88, 2.05], // 8: ENGINE COOL
    [0.965, 0.00, 1.48, 0.75, 1.55], // 9: LIFT & SAVE
    [0.950, 0.00, 1.60, 0.68, 2.30], // 10 (key 0): SC / FAILSAFE
  ];
  const [stratPower, stratPassiveDeploy, stratHarvest, stratWear, stratCool] = STRAT_TABLE[STRAT_IDX];
  if (stratWear !== 1.0 && speedMs > 8 && car.surface === 'asphalt') {
    car.tyreWear = clamp(car.tyreWear + (stratWear - 1.0) * 0.0018 * stepDt, 0, 1);
  }

  // Chasing (<= 1.0s): +0.5 MJ/lap extra harvest (9.0 MJ vs 8.5 MJ) & full 350 kW power up to 337 km/h!
  // Leading / Clean Air (> 1.0s): standard 8.5 MJ/lap cap & electrical power tapers off after 290 km/h!
  const otEligible = Boolean(track.overtakeEligible || car.overtakeEligible);
  const elecPowerRatio = otEligible
    ? clamp(1.0 - Math.max(0, speedKmh - 337) / 18, 0.15, 1.0)
    : clamp(1.0 - Math.max(0, speedKmh - 290) / 65, 0.0, 1.0);
  const lapHarvestCapMj = otEligible ? 9.0 : 8.5;
  let ersPowerBoost = 0;
  let harvestExtraRegen = 0;
  let superClipDragDecel = 0;
  car.overtakeActive = false;
  car.superClipping = false;

  const canSuperClip =
    !input.deploy &&
    !car.inReverse &&
    input.throttle > 0.86 &&
    car.lapHarvestedMj < lapHarvestCapMj &&
    ((speedKmh >= 275 && car.ersCharge < 98 && (car.ersSetting === 'HARVEST' || (car.stratMode ?? 5) >= 7)) ||
      (speedKmh >= 290 && car.ersCharge < 92 && car.ersSetting === 'BALANCED') ||
      (speedKmh >= 312 && car.ersCharge < 82 && car.ersSetting === 'DEPLOY' && !otEligible));

  if (input.deploy && car.ersCharge > 1.0 && !car.inReverse) {
    // Manual Spacebar Overtake / Deploy push
    ersPowerBoost = 1.0 * ersEfficiency * elecPowerRatio * (otEligible ? 1.15 : 1.0);
    car.overtakeActive = true;
    const drainRate = otEligible ? 8.2 : 10.2;
    car.ersCharge = Math.max(0, car.ersCharge - (drainRate / ersEfficiency) * stepDt);
    car.ersMode = 'DEPLOY';
  } else if (canSuperClip) {
    // Official 2026 FIA Super Clipping: full-throttle MGU-K regen (up to 250 kW) above 285 km/h
    const remainingMj = Math.max(0, lapHarvestCapMj - car.lapHarvestedMj);
    const harvestRateMj = 0.25 * ersEfficiency * stratHarvest * (otEligible ? 1.12 : 1.0) * stepDt;
    const actualMj = Math.min(remainingMj, harvestRateMj);
    car.lapHarvestedMj += actualMj;
    car.ersCharge = Math.min(100, car.ersCharge + (actualMj / 4.0) * 100);
    superClipDragDecel = 1.45;
    car.superClipping = true;
    car.ersMode = 'HARVEST';
  } else if (car.ersSetting === 'DEPLOY' && input.throttle > 0.80 && speedKmh > 112 && car.ersCharge > 4 && !car.inReverse) {
    // Automatic full 350 kW DEPLOY mode
    ersPowerBoost = 0.85 * ersEfficiency * elecPowerRatio * (otEligible ? 1.15 : 1.0);
    car.ersCharge = Math.max(0, car.ersCharge - (6.8 / ersEfficiency) * stepDt);
    car.ersMode = 'DEPLOY';
  } else if (car.ersSetting === 'BALANCED' && (stratPassiveDeploy > 0 || car.ersCharge > 25) && input.throttle > 0.85 && speedKmh > 120 && car.ersCharge > 12 && !car.inReverse) {
    // Smart BALANCED race deploy blended with Strat passive deploy
    const balLevel = Math.max(0.18, stratPassiveDeploy);
    ersPowerBoost = balLevel * ersEfficiency * elecPowerRatio * (otEligible ? 1.12 : 1.0);
    car.ersCharge = Math.max(0, car.ersCharge - ((1.6 + balLevel * 3.8) / ersEfficiency) * stepDt);
    car.ersMode = 'BALANCED';
  } else if (input.brake > 0.12 && speedMs > 12 && car.ersCharge < 99.5) {
    const remainingMj = Math.max(0, lapHarvestCapMj - car.lapHarvestedMj);
    const harvModeMult = car.ersSetting === 'HARVEST' ? 1.45 : 1.0;
    if (remainingMj > 0) {
      const harvestRateMj = (0.42 * input.brake + 0.10) * (otEligible ? 1.15 : 1.0) * ersEfficiency * stratHarvest * harvModeMult * stepDt;
      const actualMj = Math.min(remainingMj, harvestRateMj);
      car.lapHarvestedMj += actualMj;
      car.ersCharge = Math.min(100, car.ersCharge + (actualMj / 4.0) * 100);
    }
    if (car.ersSetting === 'HARVEST') harvestExtraRegen = 1.2;
    car.ersMode = 'HARVEST';
  } else if (car.ersSetting === 'HARVEST' && speedMs > 14 && car.ersCharge < 99.5) {
    const remainingMj = Math.max(0, lapHarvestCapMj - car.lapHarvestedMj);
    if (remainingMj > 0 && input.throttle < 0.82) {
      const harvestRateMj = 0.28 * (otEligible ? 1.15 : 1.0) * ersEfficiency * stratHarvest * 1.45 * stepDt;
      const actualMj = Math.min(remainingMj, harvestRateMj);
      car.lapHarvestedMj += actualMj;
      car.ersCharge = Math.min(100, car.ersCharge + (actualMj / 4.0) * 100);
    }
    if (input.throttle < 0.35) harvestExtraRegen = 1.2;
    car.ersMode = 'HARVEST';
  } else if (!input.deploy && input.throttle < 0.72 && speedMs > 18 && car.ersCharge < 99.5) {
    // 2026 lift-and-coast / partial-throttle MGU-K regen capped by per-lap 8.5/9.0 MJ limit
    const remainingMj = Math.max(0, lapHarvestCapMj - car.lapHarvestedMj);
    if (remainingMj > 0) {
      const harvestRateMj = (0.14 * (1 - input.throttle)) * (otEligible ? 1.12 : 1.0) * ersEfficiency * stratHarvest * stepDt;
      const actualMj = Math.min(remainingMj, harvestRateMj);
      car.lapHarvestedMj += actualMj;
      car.ersCharge = Math.min(100, car.ersCharge + (actualMj / 4.0) * 100);
    }
    car.ersMode = 'HARVEST';
  } else {
    car.ersMode = car.ersSetting === 'HARVEST' ? 'HARVEST' : 'BALANCED';
  }

  const coolingPenalty = 1.0 + sidepodDmg * 1.45;
  if (car.overtakeActive || (sidepodDmg > 0.45 && input.throttle > 0.85)) {
    car.overheatLevel = Math.min(1, car.overheatLevel + (0.032 * coolingPenalty / stratCool) * stepDt);
  } else {
    car.overheatLevel = Math.max(0, car.overheatLevel - ((0.022 * stratCool) / coolingPenalty) * stepDt);
  }
  const overheatCut = car.overheatLevel > 0.85 ? 0.85 : 1.0;

  // 3. Reverse Engagement & Power-Limited Longitudinal Forces
  if (!car.inReverse && !input.clutch && car.vLong < 0.4 && input.brake > 0.25 && input.throttle < 0.05) {
    car.inReverse = true;
  } else if (car.inReverse && input.throttle > 0.10) {
    car.inReverse = false;
  }

  // Non-linear progressive throttle pedal map (Shift 64% modulation feels distinctly controlled vs 100% mash)
  const effThrottle = Math.pow(clamp(input.throttle, 0, 1), 1.28);
  const lowGearTorque = car.gear <= 2 ? 1.22 : car.gear === 3 ? 1.10 : 1.0;
  // Authentic 2026 power/drag curve: ~311-330 km/h Corner Mode | ~328-347 km/h Straight Mode | ~350-363 km/h SM+OT+tow
  const qualiPowerMult = (track.isQualifyingSession ? 1.045 : 1.0) * (track.realF1PowerMult ?? 1.0) * stratPower;
  const wheelTorqueCap = 22.8 * lowGearTorque * puTorqueLow * qualiPowerMult;
  const powerCurveAccel = ((615 * puPowerTrait + ersPowerBoost * 138) * qualiPowerMult) / Math.max(19.0, speedMs);
  const basePowerAccel = Math.min(wheelTorqueCap, powerCurveAccel) * overheatCut;

  // Base tyre & surface grip multiplier (pure physical — ZERO fake rails!)
  const tyreGrip =
    car.compoundGrip *
    wearGrip *
    weatherMatch *
    tempPenalty *
    flatSpotPenalty;
  const envGrip =
    avgSurfGrip *
    tyreGrip *
    track.weatherGripMult *
    suspPenalty *
    puncturePenalty *
    lineGripMult *
    (track.isQualifyingSession ? 1.032 : 1.0) *
    (track.realF1GripMult ?? 1.0);

  // True 2026 Ground-Effect Downforce (referenced to V_AERO_REF = 75 m/s = 270 km/h):
  const aeroSpeedSq = Math.min(1.52, (speedMs / V_AERO_REF) * (speedMs / V_AERO_REF));
  const totalAeroG = 3.88 * aeroDownforceTrait * aeroSpeedSq * floorSealMult * floorPenalty;
  // 2026 Active Aero Straight Mode (SM): BOTH front and rear wings flatten symmetrically!
  const smAeroScale = drsOpen ? 0.88 : 1.0;
  const frontAeroShare = clamp(0.43 * smAeroScale * wingPenalty + aeroBalanceFront, 0.28, 0.52);
  const rearAeroShare = clamp(0.57 * smAeroScale * rearWingPenalty - aeroBalanceFront, 0.42, 0.68);
  const frontAeroAccel = totalAeroG * GRAVITY * frontAeroShare;
  const rearAeroAccel = totalAeroG * GRAVITY * rearAeroShare;

  const baseMechAccel = 18.4 * mechGripTrait; // ~1.88G mechanical base on Mediums, ~1.98G on Softs
  // Dynamic longitudinal weight transfer from previous substep's longitudinal acceleration
  const prevLongAccel = car.longitudinalG * GRAVITY;
  const weightShift = clamp(-prevLongAccel * (hCg / wheelbaseM), -3.2, 3.2);

  // Tire load sensitivity: realistic F1 rubber load exponent 0.90
  const loadSens = (loadRatio: number) => Math.pow(Math.max(0.15, loadRatio), 0.90);

  const frontLoadNorm = Math.max(0.18, (0.482 * baseMechAccel + frontAeroAccel + weightShift) / (0.482 * baseMechAccel));
  const rearLoadNorm = Math.max(0.18, (0.518 * baseMechAccel + rearAeroAccel - weightShift) / (0.518 * baseMechAccel));

  const frontCapRaw = 0.482 * baseMechAccel * loadSens(frontLoadNorm) * envGrip;
  const rearCapRaw = 0.518 * baseMechAccel * loadSens(rearLoadNorm) * envGrip;

  // Quadratic Aero Drag + Rolling Resistance:
  // Active 2026 Straight Mode (SM) cuts drag by 21.5% -> natural +16-20 km/h Vmax gain!
  const drsDragMult = drsOpen ? 0.785 : 1.0;
  const dmgDragMult = 1.0 + sidepodDmg * 0.14 + car.rearWingDamage * 0.08 + car.frontWingDamage * 0.06;
  const aeroDrag =
    0.000738 *
    aeroDragTrait *
    drsDragMult *
    dmgDragMult *
    (1 - track.slipstreamBonus * 0.85) *
    speedMs *
    speedMs;
  const rollingDrag = speedMs > 0.2 ? 0.14 : 0;
  const twoWheelsOnTrack =
    (surfL === 'asphalt' || surfL === 'kerb') !== (surfR === 'asphalt' || surfR === 'kerb');
  const surfaceDrag = avgSurfDrag * (twoWheelsOnTrack ? 0.014 : 0.026) * speedMs * speedMs + puddleDrag;
  const bogPenalty = avgSink > 0 && speedKmh < 35 ? 1 - avgSink * 0.5 : 1.0;

  // Authentic F1 lift-off engine braking / MGU-K regen drag when off throttle
  const engineBrake =
    !car.inReverse && speedMs > 3.5
      ? (1 - input.throttle) * (2.6 + 4.8 * (car.rpmNorm * 0.55 + speedRatio * 0.45)) + harvestExtraRegen
      : 0;

  // F1 25 "Stomp-Then-Bleed" Braking:
  // ~5.3-5.5G straight-line stomp at 320 km/h tapering to ~2.3G at 80 km/h (320->80 km/h in ~100-108m!)
  const frontBiasFrac = clamp(car.brakeBiasPct / 100, 0.48, 0.64);
  const brakeBiasEff = 1.0 - Math.abs(car.brakeBiasPct - 56) * 0.011;
  const maxBrakeDecel =
    (17.6 + 3.95 * totalAeroG) *
    Math.min(1.28, envGrip) *
    Math.min(1.18, track.realF1GripMult ?? 1.0) *
    brakeBiasEff;

  // 4. Direct, Responsive WASD Steering Geometry (ZERO Self-Steering / ZERO Steering Assist!)
  const wingPull = (car.frontWingDamageR - car.frontWingDamageL) * 0.24;
  const suspPull =
    (car.suspensionDamage[1] +
      car.suspensionDamage[3] -
      (car.suspensionDamage[0] + car.suspensionDamage[2])) *
    0.14;
  const totalPull = clamp(car.steeringPull + wingPull + suspPull, -1, 1);
  const steerSens = track.steerSensMult ?? 1.0;

  // High-speed progressive steering curve (linear 1:1 below 150 km/h; smooth precision micro-control at 250-330 km/h!)
  const steerWithPull = clamp(input.steer + totalPull * 0.07, -1, 1);
  const hsBlend = smoothstep((speedMs - 42) / 42); // 0 below 150 km/h -> 1 at 300 km/h
  const absS = Math.abs(steerWithPull);
  const shapedSteer =
    Math.sign(steerWithPull) * (absS * (1 - 0.42 * hsBlend) + absS * absS * (0.42 * hsBlend));
  const surfaceSteerAuth =
    car.surface === 'gravel' ? 0.68 : car.surface === 'sand' ? 0.72 : car.surface === 'grass' ? 0.78 : 1.0;

  // Speed-adaptive Ackermann + optimal-slip steering lock (no violent 7-deg snapping at 300 km/h!)
  const maxLatEstimate = (frontCapRaw + rearCapRaw) * 1.04;
  const ackermannKinAngle = Math.atan((wheelbaseM * maxLatEstimate) / Math.max(32, speedMs * speedMs));
  const highSpeedTaper = 1.0 - 0.54 * smoothstep((speedMs - 36) / 48);
  const slipEnvelope = ALPHA_PEAK_F * (1.05 * highSpeedTaper + 0.18 * (steerSens - 1.0));
  const lowSpeedLockBonus = 0.12 * (1 - smoothstep((speedMs - 16) / 16));
  const maxFrontAngle = clamp((ackermannKinAngle + slipEnvelope + lowSpeedLockBonus) * surfaceSteerAuth, 0.048, 0.60);

  const frontWheelAngle = shapedSteer * maxFrontAngle;
  car.steerApplied = shapedSteer;

  // Cockpit steering wheel visual strictly clamped ±90 deg
  const targetWheelDeg = clamp(input.steer * 90, -90, 90);
  car.wheelAngleDeg += (targetWheelDeg - car.wheelAngleDeg) * Math.min(1, 18 * stepDt);

  // Front brake demand & lockup physics:
  // Keyboard-friendly ABS in HIGH/LOW allows S+A/D braking into corners; SIM/OFF keeps full lockup physics
  const absProtection = car.tcAbsLevel === 'HIGH' ? 0.54 : car.tcAbsLevel === 'LOW' ? 0.66 : 1.0;
  const rawBrakeAccel = input.brake * maxBrakeDecel;
  const turnBrakePenalty = 1.0 + 0.36 * smoothstep((Math.abs(shapedSteer) - 0.08) / 0.45);
  const frontBrakeDemand = clamp(
    (rawBrakeAccel * frontBiasFrac * absProtection * turnBrakePenalty) / Math.max(4.0, frontCapRaw * 1.15),
    0,
    0.97
  );

  // Heavy braking lockup flat-spot damage (if ABS OFF/LOW while turning hard at speed)
  if (
    car.surface === 'asphalt' &&
    input.brake > 0.85 &&
    frontBrakeDemand > 0.80 &&
    speedMs > 24 &&
    car.tcAbsLevel !== 'HIGH'
  ) {
    car.tyreFlatSpot = Math.min(1, car.tyreFlatSpot + 0.09 * stepDt);
  }

  // Rear drive demand & Traction Control (default LOW/HIGH planted like GoRaceF1; OFF keeps clean controllable sensitivity!)
  let launchEffMult = 1.0;
  if (!car.inReverse && car.launchEffectTimerSec > 0) {
    car.launchEffectTimerSec = Math.max(0, car.launchEffectTimerSec - stepDt);
    const timerFade = clamp(car.launchEffectTimerSec / 1.2, 0, 1);
    const speedFade = 1 - smoothstep((speedMs - 34) / 14);
    launchEffMult = 1 + (car.launchTorqueMult - 1) * timerFade * speedFade;
    if (car.launchEffectTimerSec <= 0) {
      car.launchTorqueMult = 1.0;
    }
  }
  let driveAccel = car.inReverse ? 0 : effThrottle * basePowerAccel * bogPenalty * launchEffMult;
  const baseTcLimit = car.tcAbsLevel === 'HIGH' ? 0.76 : car.tcAbsLevel === 'LOW' ? 0.90 : 1.18;
  const tcLongLimit = launchEffMult > 1.0 ? baseTcLimit * launchEffMult : baseTcLimit;
  const rearLongCap = rearCapRaw * 1.12;
  if (!car.inReverse && driveAccel > rearLongCap * tcLongLimit && car.tcAbsLevel !== 'OFF') {
    driveAccel = rearLongCap * tcLongLimit;
  }
  if (!car.inReverse && car.launchWheelspin > 0.01) {
    if (car.launchWheelspin > 0.25 && speedMs < 34 && input.throttle > 0.45) {
      car.rearSlipRatio = Math.max(car.rearSlipRatio, 1.08 + 0.25 * car.launchWheelspin);
      car.bumpIntensity = Math.max(car.bumpIntensity, 0.14 * car.launchWheelspin);
    }
    car.launchWheelspin = Math.max(0, car.launchWheelspin - 0.8 * stepDt);
  }
  const lowGearOversteerFactor = 1.0;
  const rearDriveDemand = clamp(
    (driveAccel * lowGearOversteerFactor + engineBrake * 0.35 + rawBrakeAccel * (1 - frontBiasFrac) * absProtection * 0.48) /
      Math.max(4.0, rearLongCap),
    0,
    0.94
  );

  // Combined traction-circle coupling:
  // - 100% brake + turn saturates frontBrakeDemand -> plowing understeer
  // - 15-35% trail-brake keeps frontBrakeDemand low while +weightShift increases frontCapRaw -> sharp apex rotation!
  // - Tightened rearSpinExposure eliminates icy snap-oversteer while preserving throttle modulation feedback
  const contactScrubMult = 1.0 - 0.22 * clamp((car.contactScrubSec ?? 0) / 0.28, 0, 1);
  const frontLatCap = frontCapRaw * contactScrubMult * Math.sqrt(Math.max(0.14, 1 - 0.90 * frontBrakeDemand * frontBrakeDemand));
  const rearSpinExposure =
    car.tcAbsLevel === 'HIGH' ? 0.04 : car.tcAbsLevel === 'LOW' ? 0.06 : 0.56;
  const wetPaintRearMult = wetPaintUnstable ? 0.86 : 1.0;
  const rearLatCap =
    rearCapRaw *
    contactScrubMult *
    wetPaintRearMult *
    Math.sqrt(Math.max(0.15, 1 - rearSpinExposure * rearDriveDemand * rearDriveDemand));

  // 5. 2-DOF Dynamic Bicycle Axle Forces + Unconditionally Stable 2x2 Implicit Update
  let aLatBody = 0;
  let cornerScrub = 0;

  if (car.inReverse) {
    const revAccel = -input.brake * 6.5 + (1 - input.brake) * 4.0;
    car.vLong = clamp(car.vLong + revAccel * stepDt, -7.5, 0);
    car.vLat *= Math.exp(-14 * stepDt);
    car.yawRate = (car.vLong / wheelbaseM) * Math.tan(frontWheelAngle);
    car.frontSlipRatio = 0;
    car.rearSlipRatio = 0;
    car.cornerLoad = 0;
    car.longitudinalG = revAccel / GRAVITY;
    car.lateralG = 0;
  } else if (car.vLong < 2.6) {
    const slopeAccel = -GRAVITY * Math.sin(SCRATCH_SAMPLE.pitch) * Math.cos(car.headingOffset);
    const aLong = driveAccel - rawBrakeAccel - aeroDrag - rollingDrag - surfaceDrag + slopeAccel;
    car.vLong = Math.max(0, car.vLong + aLong * stepDt);
    car.vLat *= Math.exp(-16 * stepDt);
    car.yawRate = (car.vLong / wheelbaseM) * Math.tan(frontWheelAngle);
    car.frontSlipRatio = 0;
    car.rearSlipRatio = 0;
    car.cornerLoad = 0;
    car.longitudinalG = aLong / GRAVITY;
    car.lateralG = 0;
  } else {
    const vEff = Math.max(3.5, car.vLong);
    const cosD = Math.cos(frontWheelAngle);
    const sinD = Math.sin(frontWheelAngle);

    // Exact front & rear tire slip angles
    const alphaF = frontWheelAngle - Math.atan2(car.vLat + Lf * car.yawRate, vEff);
    const alphaR = -Math.atan2(car.vLat - Lr * car.yawRate, vEff);

    const normF = evalPacejkaNorm(alphaF / ALPHA_PEAK_F);
    const normR = evalPacejkaNorm(alphaR / ALPHA_PEAK_R);
    const Fyf = frontLatCap * normF;
    const Fyr = rearLatCap * normR;

    car.frontSlipRatio = Math.abs(alphaF) / ALPHA_PEAK_F;
    car.rearSlipRatio = Math.abs(alphaR) / ALPHA_PEAK_R;

    // Secant cornering stiffnesses for unconditionally stable closed-form 2x2 implicit Euler update
    const cfInit = (frontLatCap * PACEJKA_INIT_SLOPE) / ALPHA_PEAK_F;
    const crInit = (rearLatCap * PACEJKA_INIT_SLOPE) / ALPHA_PEAK_R;
    const Cf = (Math.abs(alphaF) > 1e-4 ? Math.max(0.05 * cfInit, Fyf / alphaF) : cfInit) * cosD;
    const Cr = Math.abs(alphaR) > 1e-4 ? Math.max(0.05 * crInit, Fyr / alphaR) : crInit;

    // Real corner banking gravity component ONLY on genuinely banked tracks (Zandvoort / Madring)
    // Convention: y = py + sin(bankRad)*lat (lat > 0 RIGHT), so bankRad < 0 (right turn) pulls +right (inward).
    const bankAssist =
      Math.abs(SCRATCH_SAMPLE.bankRad) > 0.002
        ? -Math.sin(SCRATCH_SAMPLE.bankRad) * GRAVITY * Math.cos(car.headingOffset)
        : 0;

    // Physical asymmetric drag/braking yaw torque when 2 wheels touch grass/gravel (realistic catchable edge pull!)
    const dragDiff = (pR.drag - pL.drag) * 0.004 * speedMs * speedMs;
    const brakeDiff = (pR.grip - pL.grip) * rawBrakeAccel * 0.14;
    const asymYawAccel = clamp(((dragDiff + brakeDiff) * WHEEL_TRACK_HALF) / izOverM, -1.1, 1.1);

    // Off-throttle differential (subtle straight braking stability, frees rotation on trail-brake turn-in!)
    const offThrottleDiff =
      input.throttle < 0.08 && speedMs > 12
        ? 0.28 * (1 - 0.55 * smoothstep(Math.abs(shapedSteer) / 0.45))
        : 0;

    // Natural sideslip & yaw stability damping (strictly damps slip/excess yaw toward zero; ZERO spline auto-turn!)
    const slideRecoveryDamp = Math.max(0, Math.abs(car.slipAngle) - 0.04) * 6.5;
    const yawAeroDamp =
      0.34 +
      1.00 * speedRatio * speedRatio +
      offThrottleDiff +
      slideRecoveryDamp +
      (assist === 'EASY' ? 0.45 * speedRatio : assist === 'BALANCED' ? 0.16 * speedRatio : 0.0);

    const a11 = 1 + stepDt * ((Cf + Cr) / vEff);
    const a12 = stepDt * ((Cf * Lf - Cr * Lr) / vEff + car.vLong);
    const a21 = stepDt * ((Cf * Lf - Cr * Lr) / (izOverM * vEff));
    const a22 = 1 + stepDt * ((Cf * Lf * Lf + Cr * Lr * Lr) / (izOverM * vEff) + yawAeroDamp);

    const rhs1 = stepDt * (Fyf * cosD + Fyr + bankAssist - car.vLong * car.yawRate);
    const rhs2 = stepDt * ((Lf * Fyf * cosD - Lr * Fyr) / izOverM + asymYawAccel - yawAeroDamp * car.yawRate);
    const det = Math.max(1e-5, a11 * a22 - a12 * a21);

    car.vLat = clamp(car.vLat + (rhs1 * a22 - a12 * rhs2) / det, -28, 28);
    car.yawRate = clamp(car.yawRate + (a11 * rhs2 - rhs1 * a21) / det, -2.8, 2.8);

    aLatBody = Fyf * cosD + Fyr + bankAssist;
    car.lateralG = aLatBody / GRAVITY;
    car.cornerLoad = clamp(Math.abs(aLatBody) / Math.max(10, frontCapRaw + rearCapRaw), 0, 1);

    // Planted lateral-velocity alignment across all surfaces (zero icy tail-slide or kerb/grass spinout!)
    const latAlignRate =
      car.surface === 'asphalt'
        ? (assist === 'SIM' ? 2.6 : 9.5)
        : car.surface === 'kerb' || car.surface === 'painted'
          ? (assist === 'SIM' ? 2.8 : 7.5)
          : (assist === 'SIM' ? 1.8 : 5.0);
    const lowSpeedAckWeight = 1 - smoothstep((vEff - 10) / 14); // 1.0 below 36 km/h -> 0 above 86 km/h
    const vLatKin = clamp(Lr * car.yawRate * lowSpeedAckWeight, -vEff * 0.34, vEff * 0.34);
    car.vLat = vLatKin + (car.vLat - vLatKin) * Math.exp(-latAlignRate * stepDt);
    if (assist !== 'SIM') {
      // Planted sideslip cap across all surfaces (4.0 deg tarmac, 5.2 deg kerb, 8.0 deg grass/gravel -> zero spinouts!)
      const maxSlipFrac =
        car.surface === 'asphalt' ? 0.070 : car.surface === 'kerb' || car.surface === 'painted' ? 0.090 : 0.140;
      const maxPlantedExcess = vEff * maxSlipFrac;
      car.vLat = vLatKin + clamp(car.vLat - vLatKin, -maxPlantedExcess, maxPlantedExcess);
    }

    // Induced tire cornering scrub: pinching a tight angle or sliding wide scrubs real longitudinal speed!
    const pinchFactor = 0.42 + 0.78 * smoothstep((Math.abs(shapedSteer) - 0.42) / 0.48);
    cornerScrub =
      pinchFactor * Math.abs(Fyf * sinD) +
      0.20 * (Math.abs(Fyf * Math.sin(alphaF)) + Math.abs(Fyr * Math.sin(alphaR)));
    if ((car.recentContactGraceSec ?? 0) > 0 || Math.abs(car.slipAngle) > 0.08) {
      cornerScrub = Math.min(5.5, cornerScrub);
    }

    // Slope gravity component (uphill Eau Rouge / Spielberg T1 / COTA T1 pulls back; downhill accelerates!)
    const slopeAccel = -GRAVITY * Math.sin(SCRATCH_SAMPLE.pitch) * Math.cos(car.headingOffset);

    // Power/drag-limited longitudinal velocity (strictly bounded by Pit Speed Limiter in PIT_EXIT_DRIVE, SC/VSC cap, or safety bound!)
    const hardSpeedCap = Math.min(
      track.speedCapMs ?? SAFETY_MAX_SPEED_MS,
      car.puncture ? 48 : SAFETY_MAX_SPEED_MS,
      car.pitState === 'PIT_EXIT_DRIVE' ? track.pitLane.speedLimitKmh / 3.6 : SAFETY_MAX_SPEED_MS
    );

    const aLongBody =
      driveAccel -
      rawBrakeAccel -
      engineBrake -
      aeroDrag -
      superClipDragDecel -
      rollingDrag -
      surfaceDrag +
      slopeAccel -
      cornerScrub;

    const coriolis = car.vLat * car.yawRate;
    const effCoriolis = coriolis < -1.8 ? -1.8 : coriolis;
    const dvLong = aLongBody + effCoriolis;
    car.vLong = clamp(car.vLong + dvLong * stepDt, 0, hardSpeedCap);
    car.longitudinalG = aLongBody / GRAVITY;
  }

  // 6. Pure Euclidean World-Space Integration (ZERO Spline Auto-Turn!)
  // When steer === 0 and yawRate === 0, worldYaw changes by EXACTLY 0.000000 rad!
  car.worldYaw = wrapAngle(car.worldYaw - car.yawRate * stepDt);

  const fx = -Math.sin(car.worldYaw);
  const fz = -Math.cos(car.worldYaw);
  const rx = Math.cos(car.worldYaw);
  const rz = -Math.sin(car.worldYaw);

  car.worldVx = fx * car.vLong + rx * car.vLat;
  car.worldVz = fz * car.vLong + rz * car.vLat;
  car.worldX += car.worldVx * stepDt;
  car.worldZ += car.worldVz * stepDt;

  // Project back onto track spline purely for timing, lap count, surface lookup, and barrier distance
  const proj = track.projectWorldToTrack(car.worldX, car.worldZ, car.t, SCRATCH_SAMPLE, SCRATCH_PROJ);
  const prevLat = car.lateralOffset;
  car.t = proj.t;
  car.lateralOffset = proj.lateralOffset;
  car.headingOffset = wrapAngle(SCRATCH_SAMPLE.yaw - car.worldYaw);
  car.speedMs = Math.abs(car.vLong);
  car.lateralVel = car.vLat;
  const slipAckW = 1 - smoothstep((car.speedMs - 10) / 14);
  const slipVLat = car.vLat - clamp(Lr * car.yawRate * slipAckW, -car.speedMs * 0.34, car.speedMs * 0.34);
  car.slipAngle = Math.atan2(slipVLat, Math.max(2.0, car.speedMs));

  // Lap & continuous totalProgress tracking
  if (car.totalProgress < 0) {
    // Started behind the start/finish line (t in ~0.85..1.0); ONLY cross to Lap 1 progress >= 0
    // when t genuinely wraps past 0 (prevT > 0.5 && car.t < 0.5), NEVER when t is still ~0.999!
    if (prevT > 0.5 && car.t < 0.5) {
      car.totalProgress = car.t;
    } else {
      car.totalProgress = car.t > 0.5 ? car.t - 1.0 : -1e-6;
      if (car.totalProgress >= 0) car.totalProgress = -1e-6;
    }
  } else {
    if (prevT > 0.85 && car.t < 0.15 && car.totalProgress >= 0.45) {
      car.lap += 1;
    } else if (prevT < 0.15 && car.t > 0.85 && car.lap > 1) {
      car.lap = Math.max(1, car.lap - 1);
    }
    car.totalProgress = car.lap - 1 + car.t;
  }

  // FIA 4-wheels-off check (NEVER flags OFF TRACK on Pit Entry Road, Two-Lane Pit Complex, or Pit Exit Merge!)
  const currHW = getTrackHalfW(track, car.t);
  const onPitRoad = isOnPitRoadSurface(car.t, car.lateralOffset, track);
  car.offTrack = !onPitRoad && Math.abs(car.lateralOffset) > currHW + CAR_HALF_WIDTH;

  if (car.surface === 'kerb' && car.speedMs > 42 && Math.abs(car.lateralOffset) > currHW + 0.58) {
    car.floorDamage = Math.min(1, car.floorDamage + 0.016 * stepDt);
    const kSide = car.lateralOffset >= 0 ? 1 : 0;
    car.suspensionDamage[kSide] = Math.min(1, car.suspensionDamage[kSide] + 0.009 * stepDt);
  }

  // 7. Solid Two-Sided Pit Dividing Wall — matches visual 0.56m concrete wall 1:1 (ZERO crossing from EITHER side!)
  const pit = track.pitLane;
  const pitDir = pit.side === 'right' ? 1 : -1;
  const wallTStart = wrapT(pit.entryLineT + 0.0022);
  const wallTEnd = wrapT(pit.exitLineT - 0.0008);
  if (isInRangeT(car.t, wallTStart, wallTEnd)) {
    const wallCenter = currHW + PIT_WALL_OFFSET_EXTRA;
    const trackSideMaxLat = wallCenter - PIT_WALL_HALF_THICKNESS - CAR_HALF_WIDTH;
    const pitSideMinLat = wallCenter + PIT_WALL_HALF_THICKNESS + CAR_HALF_WIDTH;
    const signedLat = car.lateralOffset * pitDir;
    const isTrackSideCar = car.pitState === 'ON_TRACK' || car.pitState === 'REQUESTED';
    const isPitSideCar =
      car.pitState === 'ENTERING' ||
      car.pitState === 'FAST_LANE' ||
      car.pitState === 'BOX_RELEASE' ||
      car.pitState === 'PIT_EXIT_DRIVE';
    let effectivePitSideMinLat = pitSideMinLat;
    if (pit.garagesTrackSide && isPitSideCar) {
      const remExitM = forwardDeltaT(car.t, pit.exitLineT) * track.lengthMeters;
      const taperU = remExitM < 38.0 ? smoothstep(1.0 - Math.max(0, remExitM) / 38.0) : 0;
      const innerEdgeExtra = 8.80 * (1 - taperU) + 1.85 * taperU;
      effectivePitSideMinLat = currHW + innerEdgeExtra + CAR_HALF_WIDTH;
    }

    if (isTrackSideCar && signedLat > trackSideMaxLat) {
      const targetLat = pitDir * trackSideMaxLat;
      const corr = targetLat - car.lateralOffset;
      car.worldX += SCRATCH_SAMPLE.rx * corr;
      car.worldZ += SCRATCH_SAMPLE.rz * corr;
      car.lateralOffset = targetLat;
      // Straighten nose parallel to the dividing wall BEFORE projecting velocity into vLong!
      if (car.headingOffset * pitDir > 0.05 && input.throttle > 0.08) {
        const defl = clamp(car.headingOffset * pitDir * 0.42 + 0.08, 0.08, 0.42);
        car.worldYaw = wrapAngle(car.worldYaw + pitDir * defl);
        car.headingOffset = wrapAngle(SCRATCH_SAMPLE.yaw - car.worldYaw);
      }
      const nfx = -Math.sin(car.worldYaw);
      const nfz = -Math.cos(car.worldYaw);
      const nrx = Math.cos(car.worldYaw);
      const nrz = -Math.sin(car.worldYaw);
      const vNorm = car.worldVx * SCRATCH_SAMPLE.rx * pitDir + car.worldVz * SCRATCH_SAMPLE.rz * pitDir;
      if (vNorm > 0) {
        car.worldVx -= SCRATCH_SAMPLE.rx * pitDir * vNorm * 1.12;
        car.worldVz -= SCRATCH_SAMPLE.rz * pitDir * vNorm * 1.12;
        const wallGlide = Math.exp(-0.85 * stepDt);
        const impactLoss =
          vNorm > 2.5 ? clamp(1.0 - (vNorm / Math.max(4, car.speedMs)) * 0.22, 0.78, 1.0) : 1.0;
        const scrub = wallGlide * impactLoss;
        car.worldVx *= scrub;
        car.worldVz *= scrub;
        car.vLong = clamp(car.worldVx * nfx + car.worldVz * nfz, -7.5, SAFETY_MAX_SPEED_MS);
        car.vLat = (car.worldVx * nrx + car.worldVz * nrz) * 0.35;
        if (vNorm > (assist === 'EASY' ? 9.5 : 5.5)) {
          const wDmg = clamp((vNorm - 5.0) * 0.022, 0, 0.32);
          if (pitDir > 0) {
            car.frontWingDamageR = Math.min(1, car.frontWingDamageR + wDmg);
            car.sidepodDamageR = Math.min(1, car.sidepodDamageR + wDmg * 0.6);
          } else {
            car.frontWingDamageL = Math.min(1, car.frontWingDamageL + wDmg);
            car.sidepodDamageL = Math.min(1, car.sidepodDamageL + wDmg * 0.6);
          }
        }
      }
      if (input.throttle > 0.12 && !car.inReverse && car.vLong < 5.5) {
        car.vLong = Math.max(car.vLong, 5.5);
        car.speedMs = Math.abs(car.vLong);
      }
      car.yawRate *= 0.30;
    } else if (isPitSideCar && signedLat < effectivePitSideMinLat) {
      const targetLat = pitDir * effectivePitSideMinLat;
      const corr = targetLat - car.lateralOffset;
      car.worldX += SCRATCH_SAMPLE.rx * corr;
      car.worldZ += SCRATCH_SAMPLE.rz * corr;
      car.lateralOffset = targetLat;
      const vInward = -(car.worldVx * SCRATCH_SAMPLE.rx * pitDir + car.worldVz * SCRATCH_SAMPLE.rz * pitDir);
      if (vInward > 0) {
        car.worldVx += SCRATCH_SAMPLE.rx * pitDir * vInward * 1.08;
        car.worldVz += SCRATCH_SAMPLE.rz * pitDir * vInward * 1.08;
        const pitWallGlide = Math.exp(-0.55 * stepDt);
        car.worldVx *= pitWallGlide;
        car.worldVz *= pitWallGlide;
        car.vLong = clamp(car.worldVx * fx + car.worldVz * fz, -7.5, SAFETY_MAX_SPEED_MS);
        car.vLat = (car.worldVx * rx + car.worldVz * rz) * 0.30;
      }
      if (car.headingOffset * pitDir < -0.05 && (vInward > 0.1 || input.throttle > 0.08)) {
        const defl = Math.min(0.24, -car.headingOffset * pitDir * 0.35 + 0.06);
        car.worldYaw = wrapAngle(car.worldYaw - pitDir * defl);
        car.headingOffset = wrapAngle(SCRATCH_SAMPLE.yaw - car.worldYaw);
        if (input.throttle > 0.15 && !car.inReverse && car.vLong < 6.0) {
          car.vLong = Math.max(car.vLong, 6.0);
          car.speedMs = Math.abs(car.vLong);
        }
      }
      car.yawRate *= 0.30;
    }
  }

  // 8. True Physical Outer Barrier Reflection (Matches 1:1 visual walls; ZERO rail auto-turn!)
  const wallSide: -1 | 1 = car.lateralOffset >= 0 ? 1 : -1;
  const pitOpeningStart = wrapT(pit.entryT - 0.014);
  const exitMergeM = getPitExitMergeMeters(pit);
  const pitOpeningEnd = wrapT(pit.exitLineT + exitMergeM / track.lengthMeters);
  let inPitOpening = isInRangeT(car.t, pitOpeningStart, pitOpeningEnd) && wallSide === pitDir;
  if (!inPitOpening && pit.exitStyle === 'yas_marina_tunnel') {
    const tunnelEndT = wrapT(pit.exitLineT + (pit.tunnelLengthM ?? 185) / track.lengthMeters);
    const rejoinDir = (pit.exitRejoinSide ?? 'left') === 'right' ? 1 : -1;
    if (wallSide === rejoinDir && isInRangeT(car.t, tunnelEndT, pitOpeningEnd)) {
      inPitOpening = true;
    }
  }
  let wallDist: number;
  if (!inPitOpening && track.getBarrierHalfWidthAt) {
    wallDist = track.getBarrierHalfWidthAt(car.t, wallSide) - CAR_HALF_WIDTH;
  } else if (inPitOpening && track.getBarrierHalfWidthAt) {
    wallDist = track.getBarrierHalfWidthAt(car.t, wallSide) - CAR_HALF_WIDTH;
  } else if (!inPitOpening && track.maxBarrierOffset !== undefined) {
    wallDist = track.maxBarrierOffset - CAR_HALF_WIDTH;
  } else {
    wallDist = currHW + (inPitOpening ? 11.4 : car.surface === 'asphalt' ? 1.55 : 5.8);
  }

  if (Math.abs(car.lateralOffset) > wallDist) {
    const excess = Math.abs(car.lateralOffset) - wallDist;
    car.worldX -= SCRATCH_SAMPLE.rx * wallSide * excess;
    car.worldZ -= SCRATCH_SAMPLE.rz * wallSide * excess;
    car.lateralOffset = wallSide * wallDist;

    const vNormal = (car.worldVx * SCRATCH_SAMPLE.rx + car.worldVz * SCRATCH_SAMPLE.rz) * wallSide;
    const impactSpeed = Math.max(0, vNormal);

    // Anti-wedge yaw straightening FIRST so projecting velocity into vLong preserves forward glide!
    if (car.headingOffset * wallSide > 0.05 && (impactSpeed > 0.1 || input.throttle > 0.08)) {
      const defl = clamp(car.headingOffset * wallSide * 0.42 + 0.08, 0.08, 0.42);
      car.worldYaw = wrapAngle(car.worldYaw + wallSide * defl);
      car.headingOffset = wrapAngle(SCRATCH_SAMPLE.yaw - car.worldYaw);
    }
    const nfx = -Math.sin(car.worldYaw);
    const nfz = -Math.cos(car.worldYaw);
    const nrx = Math.cos(car.worldYaw);
    const nrz = -Math.sin(car.worldYaw);

    if (vNormal > 0) {
      car.worldVx -= SCRATCH_SAMPLE.rx * wallSide * vNormal * 1.14;
      car.worldVz -= SCRATCH_SAMPLE.rz * wallSide * vNormal * 1.14;
      const impactAngleSin = clamp(impactSpeed / Math.max(2, car.speedMs), 0, 1);
      const wallGlide = Math.exp(-(assist === 'EASY' ? 0.55 : 0.95) * stepDt);
      const impactLoss =
        impactSpeed > 2.2
          ? clamp(1.0 - impactAngleSin * (assist === 'EASY' ? 0.16 : 0.24), 0.72, 1.0)
          : 1.0;
      const scrub = wallGlide * impactLoss;
      car.worldVx *= scrub;
      car.worldVz *= scrub;
      car.vLong = clamp(car.worldVx * nfx + car.worldVz * nfz, -7.5, SAFETY_MAX_SPEED_MS);
      car.vLat = (car.worldVx * nrx + car.worldVz * nrz) * 0.45;
      car.speedMs = Math.abs(car.vLong);
      car.lateralVel = car.vLat;
      car.yawRate *= 0.25;
    }
    if (input.throttle > 0.12 && !car.inReverse && car.vLong < 5.5) {
      car.vLong = Math.max(car.vLong, 5.5);
      car.speedMs = Math.abs(car.vLong);
    }

    if (
      impactSpeed > (assist === 'EASY' ? 12.5 : 7.8) &&
      (car.contactDamageCooldownSec ?? 0) <= 0
    ) {
      car.contactDamageCooldownSec = 0.45;
      const dmgAdd = clamp((impactSpeed - 6.8) * (assist === 'EASY' ? 0.010 : 0.019), 0, 0.36);
      if (wallSide < 0) {
        car.frontWingDamageL = Math.min(1, car.frontWingDamageL + dmgAdd * 0.9);
        car.sidepodDamageL = Math.min(1, car.sidepodDamageL + dmgAdd * 0.65);
        car.suspensionDamage[0] = Math.min(1, car.suspensionDamage[0] + dmgAdd * 0.80);
        car.suspensionDamage[2] = Math.min(1, car.suspensionDamage[2] + dmgAdd * 0.35);
      } else {
        car.frontWingDamageR = Math.min(1, car.frontWingDamageR + dmgAdd * 0.9);
        car.sidepodDamageR = Math.min(1, car.sidepodDamageR + dmgAdd * 0.65);
        car.suspensionDamage[1] = Math.min(1, car.suspensionDamage[1] + dmgAdd * 0.80);
        car.suspensionDamage[3] = Math.min(1, car.suspensionDamage[3] + dmgAdd * 0.35);
      }
      car.floorDamage = Math.min(1, car.floorDamage + dmgAdd * 0.30);
      car.steeringPull = clamp(
        car.steeringPull - wallSide * dmgAdd * (assist === 'EASY' ? 0.22 : 0.62),
        -1,
        1
      );

      if (impactSpeed > 28 && assist !== 'EASY') car.puncture = true;
      const maxSusp = Math.max(
        car.suspensionDamage[0],
        car.suspensionDamage[1],
        car.suspensionDamage[2],
        car.suspensionDamage[3]
      );
      if (impactSpeed > 26 && maxSusp >= 0.98 && assist !== 'EASY') {
        car.retired = true;
        car.breakdownLabel = 'SUSPENSION FAILURE';
      }
    }
  }

  // 9. Race-Percentage Tyre Wear (calibrated to real F1 Pirelli 305km / 260km Monaco stints!)
  const loadMult =
    0.72 +
    car.cornerLoad * 1.35 +
    (car.frontSlipRatio > 1.05 ? 0.45 : 0) +
    (car.rearSlipRatio > 1.05 ? 0.55 : 0) +
    (car.surface === 'gravel' ? 2.2 : 0) +
    (car.surface === 'kerb' ? 0.42 : 0) +
    car.tyreFlatSpot * 0.9;
  const presMult = 1.0 / Math.max(0.85, tp.tyrePreservation);
  const fullGpDistM = track.fullGpDistM ?? 305000;
  if (car.speedMs > 5) {
    const distFracOfGp = (car.speedMs * stepDt) / fullGpDistM;
    const baseDelta = COMPOUND_FULL_GP_WEAR[car.compound] * distFracOfGp * loadMult * presMult;
    if (!car.tyreWearWheels) {
      const w = car.tyreWear;
      car.tyreWearWheels = [w, w, w, w];
    }
    const latLoad = clamp(car.lateralG / 4.0, -1, 1); // + = turning right (left tyres loaded)
    const brakeBiasW = input.brake > 0.25 ? 0.16 : 0;
    const tractionBiasW = input.throttle > 0.65 ? 0.14 : 0;
    const wFL = baseDelta * clamp(1.0 + latLoad * 0.22 + brakeBiasW - tractionBiasW * 0.5, 0.72, 1.48);
    const wFR = baseDelta * clamp(1.0 - latLoad * 0.22 + brakeBiasW - tractionBiasW * 0.5, 0.72, 1.48);
    const wRL = baseDelta * clamp(1.0 + latLoad * 0.18 + tractionBiasW - brakeBiasW * 0.5, 0.72, 1.48);
    const wRR = baseDelta * clamp(1.0 - latLoad * 0.18 + tractionBiasW - brakeBiasW * 0.5, 0.72, 1.48);
    const ww = car.tyreWearWheels;
    ww[0] = Math.min(1, ww[0] + wFL);
    ww[1] = Math.min(1, ww[1] + wFR);
    ww[2] = Math.min(1, ww[2] + wRL);
    ww[3] = Math.min(1, ww[3] + wRR);
    car.tyreWear = (ww[0] + ww[1] + ww[2] + ww[3]) * 0.25;
  }
  if (car.pitState === 'PIT_EXIT_TUNNEL') {
    const tunnelLenM = pit.tunnelLengthM ?? 185;
    let drivenM = forwardDeltaT(pit.exitLineT, car.t) * track.lengthMeters;
    if (drivenM > track.lengthMeters * 0.5) drivenM = 0;
    const u = clamp(drivenM / tunnelLenM, 0, 1);
    const rejoinDir = (pit.exitRejoinSide ?? 'left') === 'right' ? 1 : -1;
    const startLat = pitDir * (currHW + PIT_FAST_LANE_EXTRA);
    const endLat = rejoinDir * (currHW + PIT_FAST_LANE_EXTRA);
    const centerLat = startLat + (endLat - startLat) * smoothstep(u);
    const minTun = centerLat - 2.15;
    const maxTun = centerLat + 2.15;
    if (car.lateralOffset < minTun || car.lateralOffset > maxTun) {
      const wallSign = car.lateralOffset > maxTun ? 1 : -1;
      const clampedLat = clamp(car.lateralOffset, minTun, maxTun);
      const corr = clampedLat - car.lateralOffset;
      car.worldX += SCRATCH_SAMPLE.rx * corr;
      car.worldZ += SCRATCH_SAMPLE.rz * corr;
      car.lateralOffset = clampedLat;
      const vNorm = (car.worldVx * SCRATCH_SAMPLE.rx + car.worldVz * SCRATCH_SAMPLE.rz) * wallSign;
      if (vNorm > 0) {
        car.worldVx -= SCRATCH_SAMPLE.rx * wallSign * vNorm * 1.1;
        car.worldVz -= SCRATCH_SAMPLE.rz * wallSign * vNorm * 1.1;
        const tunnelGlide = Math.exp(-0.55 * stepDt);
        car.worldVx *= tunnelGlide;
        car.worldVz *= tunnelGlide;
        car.vLong = clamp(car.worldVx * fx + car.worldVz * fz, 0, SAFETY_MAX_SPEED_MS);
      }
      const tunnelTangentHdg = Math.atan(((endLat - startLat) * 6 * u * (1 - u)) / tunnelLenM);
      car.headingOffset += (tunnelTangentHdg - car.headingOffset) * Math.min(1, 10.0 * stepDt);
      car.worldYaw = wrapAngle(SCRATCH_SAMPLE.yaw - car.headingOffset);
      car.vLat *= 0.25;
      car.yawRate *= 0.35;
    }
    car.tunnelYOffset = -4.2 * Math.pow(Math.sin(Math.PI * u), 1.35);
    if (u >= 1.0) {
      car.pitState = 'ON_TRACK';
      car.tunnelYOffset = 0;
      car.pitExitMergeTimer = 4.5;
    }
  } else {
    car.tunnelYOffset = 0;
  }

  const flatSpotRumble =
    car.tyreFlatSpot > 0.1
      ? car.tyreFlatSpot * 0.32 * Math.sin(car.t * 2800) * Math.min(1, car.speedMs / 35)
      : 0;
  car.bumpIntensity =
    avgSurfBump * Math.min(1, car.speedMs / 38) +
    Math.abs(flatSpotRumble) +
    (car.puncture ? 0.35 * Math.min(1, car.speedMs / 25) : 0) +
    suspAvg * 0.25 * Math.min(1, car.speedMs / 35);
  updateGearAndRpm(car);
  return false;
}

/**
 * Real-wheelbase Ackermann kinematic steering helper for pit-lane maneuvering:
 * Nose and front wheels always track actual travel velocity (zero sideways hover-sliding or crab-walking!).
 */
function stepPitAckermann(
  car: CarState,
  targetLat: number,
  lookM: number,
  dt: number,
  trackLenM: number,
  minLat: number,
  maxLat: number,
  tightLock = false
): void {
  const L = car.teamPerf.wheelbaseM ?? 3.38;
  const ds = Math.max(0, car.speedMs * dt);
  const maxHdg = tightLock ? 0.58 : 0.46;
  const maxSteerAng = tightLock ? 0.56 : 0.48;
  const hdgGain = tightLock ? 2.1 : 1.65;
  const desiredHdg = clamp(Math.atan2(targetLat - car.lateralOffset, Math.max(5.0, lookM)), -maxHdg, maxHdg);
  const frontAngle = clamp((desiredHdg - car.headingOffset) * hdgGain, -maxSteerAng, maxSteerAng);
  if (ds > 1e-5) {
    const dHdg = (ds / L) * Math.tan(frontAngle);
    car.headingOffset = clamp(car.headingOffset + dHdg, -maxHdg, maxHdg);
    const dLong = ds * Math.cos(car.headingOffset);
    const dLat = ds * Math.sin(car.headingOffset);
    car.t = wrapT(car.t + dLong / trackLenM);
    car.lateralOffset = clamp(car.lateralOffset + dLat, minLat, maxLat);
  }
  car.steerApplied = clamp(frontAngle / 0.45, -1, 1);
  const targetWheelDeg = clamp(car.steerApplied * 90, -90, 90);
  car.wheelAngleDeg += (targetWheelDeg - car.wheelAngleDeg) * Math.min(1, 16 * dt);
}

/**
 * Authentic F1 25 Two-Lane Pit-Lane State Machine:
 *   ON_TRACK / REQUESTED -> (manual drive onto Pit Entry Road) -> ENTERING
 *   -> (cross entryLineT) -> FAST_LANE (80/60 km/h limiter + live countdown to holographic turn-in box!)
 *   -> (steer into box / press P at 0.0s) -> BOX_TURN_IN (diagonal dive + braking into team pit box)
 *   -> SERVICING (0 km/h, tyre change & wing repair)
 *   -> BOX_RELEASE (real 1st-gear launch 0 -> 80 km/h back into Fast Lane)
 *   -> (cross exitLineT) -> ON_TRACK (100% real world-space acceleration on 115m Pit Exit Merge Road!)
 */
function handlePitLaneStateMachine(
  car: CarState,
  input: DriverInput,
  track: TrackPhysicsContext,
  dt: number,
  pitTurnInPressed: boolean
): boolean {
  const pit = track.pitLane;
  const pitDir = pit.side === 'right' ? 1 : -1;
  const pitLimitMs = pit.speedLimitKmh / 3.6;
  const halfW = getTrackHalfW(track, car.t);
  const entryStartT = wrapT(pit.entryT - 0.014);
  const boxT = car.teamPitBoxT >= 0 ? car.teamPitBoxT : pit.boxStopT;
  const turnInT = wrapT(boxT - 18.0 / track.lengthMeters);
  const fastLaneOff = pitDir * (halfW + getPitFastLaneExtra(pit));
  const boxLaneOff = pitDir * (halfW + getPitBoxLaneExtra(pit));
  const boxTurnDir = getPitBoxTurnDir(pit);
  const outerPitExtra = getPitOuterExtra(pit);
  const minPitLat = pitDir > 0 ? halfW + 1.4 : -(halfW + outerPitExtra - 0.8);
  const maxPitLat = pitDir > 0 ? halfW + outerPitExtra - 0.8 : -(halfW + 1.4);

  // 1. Pre-pit entry: 100% manual world-space driving & braking onto Pit Entry Road!
  const entryCaptureEndT = wrapT(pit.entryLineT + 0.008);
  if (car.pitState === 'ON_TRACK' || car.pitState === 'REQUESTED') {
    car.pitTurnInCountdownSec = null;
    const inEntryZone = isInRangeT(car.t, entryStartT, entryCaptureEndT);
    const onEntrySpur =
      car.pitState === 'REQUESTED'
        ? car.lateralOffset * pitDir > halfW + 0.25
        : Boolean(track.isPlayer) && car.speedMs < 52 && car.lateralOffset * pitDir > halfW + 2.15;

    if (inEntryZone && onEntrySpur) {
      car.pitState = 'ENTERING';
      car.pitTurnInQuality = 'NONE';
      car.pitSpeedingPenalty = false;
      // If already crossing entryLineT, fall straight through into ENTERING -> FAST_LANE on the same tick!
      if (!isInRangeT(car.t, pit.entryLineT, pit.exitLineT)) {
        return false;
      }
    } else if (
      car.pitState === 'REQUESTED' &&
      isInRangeT(car.t, wrapT(pit.entryLineT + 0.008), wrapT(pit.entryLineT + 0.028)) &&
      car.lateralOffset * pitDir < halfW + 1.15
    ) {
      car.pitState = 'ON_TRACK';
      car.missedPitEntryTimer = 3.5;
      return false;
    } else {
      return false;
    }
  }

  // 2. ENTERING: Still 100% real manual braking & steering on Pit Entry Road until crossing pit.entryLineT!
  if (car.pitState === 'ENTERING') {
    car.pitTurnInCountdownSec = null;
    // Allow driver to abort back onto track before the dividing wall begins
    if (car.lateralOffset * pitDir < halfW - 0.45 && isInRangeT(car.t, entryStartT, pit.entryLineT)) {
      car.pitState = 'REQUESTED';
      return false;
    }
    if (isInRangeT(car.t, pit.entryLineT, pit.exitLineT)) {
      if (car.lateralOffset * pitDir > halfW - 0.10) {
        car.pitState = 'FAST_LANE';
        car.pitTurnInQuality = 'NONE';
        car.pitTurnInBonusSec = 0;
        // 2026 FIA Art. B1.6.3(a)(iii) Pit-Lane Speeding Tiers:
        // <6 km/h over = 5s | 6-15 km/h over = Drive-Through (10s) | >15 km/h over = 10s Stop-and-Go
        const speedKmh = car.speedMs * 3.6;
        const overKmh = speedKmh - pit.speedLimitKmh;
        if (track.assistMode === 'EASY') {
          if (overKmh > 12) {
            car.pitSpeedingPenalty = true;
            if (track.isRaceSession) car.timePenaltySec += 5;
          } else {
            car.pitSpeedingPenalty = false;
          }
        } else if (overKmh > 15) {
          car.pitSpeedingPenalty = true;
          car.pitSpeedingOverKmh = overKmh;
          if (track.isRaceSession) {
            car.timePenaltySec += 10;
            car.stopAndGoPending = true;
          }
        } else if (overKmh > 6) {
          car.pitSpeedingPenalty = true;
          car.pitSpeedingOverKmh = overKmh;
          if (track.isRaceSession) car.timePenaltySec += 10;
        } else if (overKmh > 1.0) {
          car.pitSpeedingPenalty = true;
          car.pitSpeedingOverKmh = overKmh;
          if (track.isRaceSession) car.timePenaltySec += 5;
        } else {
          car.pitSpeedingPenalty = false;
          car.pitSpeedingOverKmh = 0;
        }
        car.pitExitBlendPenaltyIssued = false;
      } else {
        car.pitState = 'ON_TRACK';
        car.missedPitEntryTimer = 3.5;
        return false;
      }
    } else {
      return false;
    }
  }

  // 3. FAST_LANE: Cruise on Pit Limiter (80/60 km/h) with double-stack queuing, car spacing & holographic turn-in box!
  if (car.pitState === 'FAST_LANE') {
    const prevT = car.t;
    const distToBoxM = deltaT(car.t, boxT) * track.lengthMeters;
    const wasWaiting = car.pitDoubleStackWaiting;
    const doubleStackHold = Boolean(track.pitBoxOccupied && distToBoxM > 0 && distToBoxM < 42);
    const apronQueueOff = fastLaneOff + (boxLaneOff - fastLaneOff) * 0.85;
    let desiredSpeed = pitLimitMs;
    if (doubleStackHold) {
      const stopRemM = distToBoxM - 7.8;
      let holdV = stopRemM <= 0.35 ? 0 : Math.min(pitLimitMs, Math.sqrt(2 * 11.0 * stopRemM));
      if (Math.abs(car.lateralOffset - apronQueueOff) > 1.4 && distToBoxM > 5.8) {
        holdV = Math.max(holdV, 3.6);
      }
      desiredSpeed = Math.min(desiredSpeed, holdV);
      car.pitDoubleStackWaiting = stopRemM < 7.0;
    } else {
      car.pitDoubleStackWaiting = false;
    }
    if (track.pitFastLaneLeadGapM !== undefined && track.pitFastLaneLeadGapM < 20) {
      const gapRem = track.pitFastLaneLeadGapM - 7.2;
      const followV = gapRem <= 0.35 ? 0 : Math.min(pitLimitMs, Math.sqrt(2 * 11.0 * gapRem));
      desiredSpeed = Math.min(desiredSpeed, followV);
    }

    // Realistic braking down to limiter/queue speed, or real acceleration back up to limiter
    if (car.speedMs > desiredSpeed + 0.15) {
      car.speedMs = Math.max(desiredSpeed, car.speedMs - 18.0 * dt);
      car.longitudinalG = -18.0 / GRAVITY;
    } else if (car.speedMs < desiredSpeed - 0.15) {
      car.speedMs = Math.min(desiredSpeed, car.speedMs + 10.5 * dt);
      car.longitudinalG = 10.5 / GRAVITY;
    } else {
      car.speedMs = desiredSpeed;
      car.longitudinalG = 0;
    }

    const targetLat = doubleStackHold ? apronQueueOff : fastLaneOff;
    const lookM = doubleStackHold ? 3.8 : clamp(car.speedMs * 0.55, 6.0, 14.0);
    stepPitAckermann(car, targetLat, lookM, dt, track.lengthMeters, minPitLat, maxPitLat, doubleStackHold);
    car.slipAngle = 0;
    car.bumpIntensity = 0;
    car.ersMode = 'BALANCED';
    car.overtakeActive = false;

    if (prevT > 0.85 && car.t < 0.15) car.lap += 1;
    car.totalProgress = car.lap - 1 + car.t;

    const distToTurnInM = deltaT(car.t, turnInT) * track.lengthMeters;
    const countdown = distToTurnInM / Math.max(8.0, car.speedMs);
    if (doubleStackHold) {
      car.pitTurnInCountdownSec = null;
      return true;
    }
    car.pitTurnInCountdownSec = clamp(countdown, -1.0, 9.9);

    const postWaitRollIn = (wasWaiting || car.speedMs < 9.0) && deltaT(car.t, boxT) * track.lengthMeters <= 13.5 && deltaT(car.t, boxT) * track.lengthMeters > 0;
    const steerIntoBox = input.steer * boxTurnDir > 0.20;
    const wantsTurnIn = postWaitRollIn || (countdown <= 2.0 && (steerIntoBox || pitTurnInPressed));

    if (wantsTurnIn) {
      if (postWaitRollIn) {
        car.pitTurnInQuality = 'OPTIMAL';
        car.pitTurnInBonusSec = 0;
      } else {
        const absErr = Math.abs(countdown);
        if (absErr <= 0.24) {
          car.pitTurnInQuality = 'OPTIMAL';
          car.pitTurnInBonusSec = -0.35;
        } else if (absErr <= 0.68) {
          car.pitTurnInQuality = countdown > 0 ? 'EARLY' : 'LATE';
          car.pitTurnInBonusSec = 0.35 + ((absErr - 0.24) / 0.44) * 0.55;
        } else {
          car.pitTurnInQuality = countdown > 0 ? 'EARLY' : 'LATE';
          car.pitTurnInBonusSec = 0.95;
        }
      }
      car.pitDoubleStackWaiting = false;
      car.pitBoxStartT = car.t;
      car.pitBoxStartLat = car.lateralOffset;
      car.pitTurnInFeedbackTimer = 2.8;
      car.pitTurnInCountdownSec = null;
      car.pitState = 'BOX_TURN_IN';
    } else if (countdown < -0.28) {
      // Driver overshot the holographic turn-in box -> MISSED (+1.65s stop penalty)
      car.pitDoubleStackWaiting = false;
      car.pitTurnInQuality = 'MISSED';
      car.pitTurnInBonusSec = 1.65;
      car.pitBoxStartT = car.t;
      car.pitBoxStartLat = car.lateralOffset;
      car.pitTurnInFeedbackTimer = 2.8;
      car.pitTurnInCountdownSec = null;
      car.pitState = 'BOX_TURN_IN';
    }
    return true;
  }

  // 4. BOX_TURN_IN: Smooth diagonal steer from Fast Lane into team Pit Box, braking cleanly to 0 km/h!
  if (car.pitState === 'BOX_TURN_IN') {
    const prevT = car.t;
    const totalSpanM = Math.max(6.0, forwardDeltaT(car.pitBoxStartT, boxT) * track.lengthMeters);
    const remM = deltaT(car.t, boxT) * track.lengthMeters;

    // Realistic braking curve v = sqrt(2 * a * d) down to standstill right on the stop marks
    const brakeDecel = 11.0;
    let targetSpeed = remM > 0.4 ? Math.min(pitLimitMs, Math.max(2.2, Math.sqrt(2 * brakeDecel * remM))) : 0;
    if (track.pitBoxOccupied && remM > 1.8) {
      targetSpeed = 0;
      car.pitDoubleStackWaiting = true;
    } else {
      car.pitDoubleStackWaiting = false;
    }
    if (car.speedMs > targetSpeed) {
      car.speedMs = Math.max(targetSpeed, car.speedMs - 14.0 * dt);
      car.longitudinalG = -11.0 / GRAVITY;
    } else {
      car.speedMs = Math.min(targetSpeed, car.speedMs + 8.0 * dt);
      car.longitudinalG = 0;
    }

    const progressNow = clamp(1.0 - Math.max(0, remM) / totalSpanM, 0, 1);
    const latProgress = clamp(progressNow / 0.82, 0, 1);
    const targetLat = car.pitBoxStartLat + (boxLaneOff - car.pitBoxStartLat) * smoothstep(latProgress);
    const lookM = progressNow < 0.82 ? clamp(Math.max(5.5, remM * 0.45), 5.5, 11.0) : 7.5;
    stepPitAckermann(car, targetLat, lookM, dt, track.lengthMeters, minPitLat, maxPitLat);
    if (prevT > 0.85 && car.t < 0.15) car.lap += 1;
    car.totalProgress = car.lap - 1 + car.t;
    car.slipAngle = 0;
    car.bumpIntensity = 0;

    const remAfterM = deltaT(car.t, boxT) * track.lengthMeters;
    if (remAfterM <= 0.45 || remAfterM < -1.5) {
      car.pitDoubleStackWaiting = false;
      if (remAfterM > 0) car.t = boxT;
      car.speedMs = 0;
      car.vLong = 0;
      car.longitudinalG = 0;
      car.pitState = 'SERVICING';
      const isStopAndGo = Boolean(car.stopAndGoPending);
      const crewErr = isStopAndGo ? 0 : (Math.random() < car.pitCrewErrorProb ? 1.1 + Math.random() * 1.5 : 0);
      const wingFix = isStopAndGo ? 0 : (car.frontWingDamage >= 0.25 ? 4.2 : 0);
      const bonus = isStopAndGo ? 0 : (track.rewardPitBonusSec ?? 0);
      const penaltyWaitSec = isStopAndGo ? 10 : (car.timePenaltySec > 0 ? car.timePenaltySec : 0);
      const serviceSec = isStopAndGo
        ? 0
        : Math.max(
            1.65,
            car.teamBaseStopSec + car.pitTurnInBonusSec + bonus + crewErr + wingFix
          );
      car.pitPenaltyRemainingSec = penaltyWaitSec;
      car.pitTimerSec = penaltyWaitSec + serviceSec;
    }
    return true;
  }

  // 5. SERVICING: Stationary at 0.0 km/h while serving any FIA penalty wait, then changing all 4 tyres & repairing front wing (or NO work for Stop-and-Go!)
  if (car.pitState === 'SERVICING') {
    car.pitDoubleStackWaiting = false;
    car.speedMs = 0;
    car.vLong = 0;
    car.headingOffset *= Math.exp(-12 * dt);
    car.steerApplied = 0;
    if (car.pitPenaltyRemainingSec > 0) {
      car.pitPenaltyRemainingSec = Math.max(0, car.pitPenaltyRemainingSec - dt);
      if (car.pitPenaltyRemainingSec <= 0) {
        if (car.stopAndGoPending) {
          car.timePenaltySec = Math.max(0, car.timePenaltySec - 10);
        } else {
          car.timePenaltySec = 0;
        }
      }
    }
    car.pitTimerSec -= dt;
    if (car.pitTimerSec <= 0) {
      if (track.pitReleaseBlocked && car.pitReleaseHoldSec < 2.5) {
        car.pitTimerSec = 0;
        car.pitReleaseHoldSec += dt;
        return true;
      }
      car.pitReleaseHoldSec = 0;
      if (car.stopAndGoPending) {
        // FIA Art. B1.9: Stop-and-Go permits NO work on the car (no tyre change / no wing repair)
        car.stopAndGoPending = false;
      } else {
        car.compound = car.nextCompound;
        car.compoundGrip = COMPOUND_GRIP[car.compound];
        car.tyreWear = 0;
        car.tyreWearWheels = [0, 0, 0, 0];
        car.tyreFlatSpot = 0;
        car.tyreTempC = (OPTIMAL_TYRE_TEMP[car.compound] ?? 96) - 8;
        car.puncture = false;
        car.frontWingDamage = 0;
        car.frontWingDamageL = 0;
        car.frontWingDamageR = 0;
        car.sidepodDamageL *= 0.55;
        car.sidepodDamageR *= 0.55;
        car.floorDamage *= 0.55;
        car.steeringPull = 0;
        car.overheatLevel = Math.max(0, car.overheatLevel - 0.55);
      }
      car.pitStopsDone += 1;
      car.pitBoxStartT = boxT;
      car.pitBoxStartLat = boxLaneOff;
      car.pitState = 'BOX_RELEASE';
    }
    return true;
  }

  // 6. BOX_RELEASE: Real 1st-gear launch 0 -> 80/60 km/h merging back into Fast Lane until pit.exitLineT!
  if (car.pitState === 'BOX_RELEASE') {
    const prevT = car.t;
    // Authentic launch acceleration from 0 up to pit speed limit (holds limiter cleanly to exit line)
    if (car.speedMs < pitLimitMs) {
      car.speedMs = Math.min(pitLimitMs, car.speedMs + 13.8 * dt);
      car.longitudinalG = 13.8 / GRAVITY;
    } else {
      car.speedMs = pitLimitMs;
      car.longitudinalG = 0;
    }

    let releaseTargetLat = fastLaneOff;
    if (pit.garagesTrackSide) {
      const remExitM = deltaT(car.t, pit.exitLineT) * track.lengthMeters;
      if (remExitM < 38.0) {
        const taperU = smoothstep(1.0 - Math.max(0, remExitM) / 38.0);
        const exitLaneOff = pitDir * (halfW + 4.0);
        releaseTargetLat = fastLaneOff + (exitLaneOff - fastLaneOff) * taperU;
      }
    }
    const lookM = clamp(car.speedMs * 0.5 + 5.0, 6.5, 13.0);
    stepPitAckermann(car, releaseTargetLat, lookM, dt, track.lengthMeters, minPitLat, maxPitLat);
    if (prevT > 0.85 && car.t < 0.15 && car.totalProgress >= 0.45) car.lap += 1;
    car.totalProgress = car.lap - 1 + car.t;
    const drivenM = forwardDeltaT(car.pitBoxStartT, car.t) * track.lengthMeters;

    const prevRemT = forwardDeltaT(prevT, pit.exitLineT);
    const currRemT = forwardDeltaT(car.t, pit.exitLineT);
    const crossedExit = prevRemT < 0.25 && (currRemT > 0.5 || currRemT < 1e-6);
    if (crossedExit) {
      car.pitTurnInCountdownSec = null;
      if (pit.exitStyle === 'yas_marina_tunnel') {
        car.pitState = 'PIT_EXIT_TUNNEL';
        car.pitBoxStartT = pit.exitLineT;
        car.pitBoxStartLat = car.lateralOffset;
        car.tunnelYOffset = 0;
        car.vLong = car.speedMs;
        car.vLat = 0;
        car.yawRate = 0;
        syncWorldFromTrack(car, track);
        return false;
      } else {
        // Hand back 100% real world-space physics smoothly right after the dividing wall ends — ZERO snap!
        car.pitState = 'ON_TRACK';
        car.pitExitMergeTimer = Math.max(4.5, getPitExitMergeMeters(pit) / 28.0);
        car.tunnelYOffset = 0;
        car.vLong = car.speedMs;
        car.vLat = 0;
        car.yawRate = 0;
        syncWorldFromTrack(car, track);
        return false;
      }
    } else if (
      (drivenM >= 14.0 && car.speedMs >= 8.0 && Math.abs(car.lateralOffset - releaseTargetLat) < 1.25) ||
      drivenM >= 20.0
    ) {
      // Hand BOTH Player & AI to 100% real world-space driving physics (with Pit Speed Limiter!) once clear of the pit box
      car.pitState = 'PIT_EXIT_DRIVE';
      car.vLong = car.speedMs;
      car.vLat = 0;
      car.yawRate = 0;
      syncWorldFromTrack(car, track);
      return false;
    }
    return true;
  }

  // 6b. PIT_EXIT_DRIVE: Player & AI drive down the Fast Lane to the Pit Exit Line with 100% real steering & limiter!
  if (car.pitState === 'PIT_EXIT_DRIVE') {
    const remExitT = forwardDeltaT(car.t, pit.exitLineT);
    const crossedExit = remExitT > 0.5 || remExitT < 1e-6;
    if (crossedExit) {
      car.pitTurnInCountdownSec = null;
      if (pit.exitStyle === 'yas_marina_tunnel') {
        car.pitState = 'PIT_EXIT_TUNNEL';
        car.pitBoxStartT = pit.exitLineT;
        car.pitBoxStartLat = car.lateralOffset;
        car.tunnelYOffset = 0;
      } else {
        car.pitState = 'ON_TRACK';
        car.pitExitMergeTimer = Math.max(4.5, getPitExitMergeMeters(pit) / 28.0);
        car.tunnelYOffset = 0;
      }
    }
    return false;
  }

  // 7. PIT_EXIT_TUNNEL: Yas Marina underground pit-exit tunnel — BOTH player & AI use 100% real world-space physics!
  if (car.pitState === 'PIT_EXIT_TUNNEL') {
    return false;
  }

  return false;
}

/** Clean recovery reset (`R` key) facing forward on track with brief collision ghosting. */
export function resetCarToTrack(car: CarState): void {
  if (car.retired) return;
  car.lateralOffset = 0;
  car.headingOffset = 0;
  car.lateralVel = 0;
  car.vLat = 0;
  car.slipAngle = 0;
  car.yawRate = 0;
  car.frontSlipRatio = 0;
  car.rearSlipRatio = 0;
  car.inReverse = false;
  car.drsActive = false;
  car.pitExitMergeTimer = 0;
  car.pitTurnInCountdownSec = null;
  car.pitPenaltyRemainingSec = 0;
  car.pitTurnInQuality = 'NONE';
  car.pitTurnInFeedbackTimer = 0;
  car.tunnelYOffset = 0;
  car.speedMs = Math.max(0, Math.min(car.speedMs * 0.55, 22));
  car.vLong = car.speedMs;
  car.worldInitialized = false;
  car.pitState = 'ON_TRACK';
  car.bumpIntensity = 0;
  car.ghostTimerSec = 2.6;
}
