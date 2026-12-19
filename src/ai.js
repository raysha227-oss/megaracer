/**
 * FIA 2026-2027 Formula 1 Simulation — AI Driver Controller
 * Pure zero-dependency ES module compatible with browser ESM and Node.js.
 *
 * Implements:
 * - Multi-point look-ahead curvature profiling (15, 35, 65, 105, 160, 230 m)
 * - Dynamic trail-braking envelope adjusted for mass, compound, wear, temp, wetness, downforce, slope & banking
 * - Out-in-out optimal racing line (up to ±0.42 * roadWidth with curb-safe clamping)
 * - Full 2026-27 ERS tactics (CHRG/BAL/QUAL/OVTK, boost, super-clipping & lift-and-coast)
 * - Active Aero Straight/Corner mode switching with transition-time lead closure
 * - Wheel-to-wheel overtaking, one-move defense, anti-ram & blue-flag yielding
 * - Weather & wear pit-stop strategy
 * - Staggered race start reaction delay (0.12s..0.38s) & launch modulation
 */

import { sampleTrack, getGapDistance } from './tracks.js';
import { getRecommendedTyre } from './tyres.js';
import { CAR_CONSTANTS, TYRE_COMPOUNDS, DIFFICULTY_PRESETS, SURFACE_PHYSICS, WET_THRESHOLDS } from './constants.js';

const LOOKAHEAD_DISTANCES = [15, 35, 65, 105, 160, 230];
const BRAKE_SCAN_DISTANCES = [
  10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120,
  130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 240,
];
const MAX_CORNER_SPEED_MS = 108; // ~389 km/h ceiling for flat-out segments
const PIT_WEAR_THRESHOLD = 0.70;
const INTER_ON_WETNESS = WET_THRESHOLDS.interOn ?? 0.18;
const FULL_WET_ON_WETNESS = WET_THRESHOLDS.wetOpt ?? 0.60;
const DRY_TYRE_WETNESS = Math.max(0.08, (WET_THRESHOLDS.interOn ?? 0.18) - 0.04);

// Pre-allocated scratch buffers (zero per-frame GC allocation across 21 AI bots)
const _laCurv = new Float64Array(LOOKAHEAD_DISTANCES.length);
const _laSpeed = new Float64Array(LOOKAHEAD_DISTANCES.length);
const _laSlope = new Float64Array(LOOKAHEAD_DISTANCES.length);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function fin(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

function wrapAngle(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

function hashSeed(index, number, idStr) {
  let h = (2166136261 ^ ((index + 1) * 16777619)) >>> 0;
  h = Math.imul(h ^ ((number || 1) * 2654435761), 16777619) >>> 0;
  if (typeof idStr === 'string') {
    for (let i = 0; i < idStr.length; i++) {
      h = Math.imul(h ^ idStr.charCodeAt(i), 16777619) >>> 0;
    }
  }
  return h;
}

function nextRand(state) {
  // Deterministic Mulberry32 step (mutates single integer field on profile)
  let t = (state._rngState = (state._rngState + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function isWetCompound(compoundId) {
  return compoundId === 'INTER' || compoundId === 'WET';
}

function getTyreWearMultiplier(wear, cliffWear) {
  const w = clamp(wear, 0, 1);
  const cliff = clamp(cliffWear, 0.25, 0.95);
  if (w <= cliff) {
    const norm = w / cliff;
    return 1.0 - 0.12 * (0.45 * norm + 0.55 * norm * norm);
  }
  const over = (w - cliff) / Math.max(0.05, 1.0 - cliff);
  return clamp(0.88 - 0.46 * (0.55 * over + 0.45 * Math.pow(over, 1.8)), 0.42, 0.88);
}

function getTyreTempMultiplier(temp, compound) {
  const optMin = compound.optTempMin ?? 85;
  const optMax = compound.optTempMax ?? 110;
  if (temp >= optMin && temp <= optMax) return 1.0;
  if (temp < optMin) {
    const t = clamp((optMin - temp) / 55, 0, 1);
    return 1.0 - 0.26 * (0.65 * t + 0.35 * t * t);
  }
  const t = clamp((temp - optMax) / 48, 0, 1);
  return 1.0 - 0.28 * (0.55 * t + 0.45 * t * t);
}

function getWetGripMultiplier(wetness, compound) {
  const w = clamp(wetness, 0, 1);
  if (w <= 0.01 && !isWetCompound(compound.id)) return 1.0;
  const id = compound.id;
  if (id === 'INTER') {
    if (w <= 0.32) {
      const u = w / 0.32;
      return 0.90 + 0.06 * Math.sin(u * Math.PI * 0.5);
    }
    if (w <= 0.62) {
      const u = (w - 0.32) / 0.30;
      return 0.96 - 0.12 * u * u;
    }
    const over = (w - 0.62) / 0.38;
    return clamp(0.84 - 0.38 * (0.72 * over + 0.28 * over * over), 0.42, 0.84);
  }
  if (id === 'WET') {
    if (w <= 0.62) {
      const u = w / 0.62;
      return 0.78 + 0.17 * Math.sin(u * Math.PI * 0.5);
    }
    const over = (w - 0.62) / 0.38;
    return clamp(0.95 - 0.12 * over * over, 0.80, 0.95);
  }
  // Slick tyres match tyres.js Hill-sigmoid aquaplaning drop beyond w = 0.15
  const dampLoss = 1.0 - 0.42 * w;
  const aqua = Math.max(0, w - 0.15);
  const aquaSq = aqua * aqua;
  const aquaMult = 1.0 - 0.74 * (aquaSq / (aquaSq + 0.036));
  const floor = 0.20 + 0.10 * clamp(compound.wetEfficiency ?? 0.20, 0, 1);
  return clamp(dampLoss * aquaMult, floor, 1.0);
}

function computeSafeCornerSpeed(curvature, banking, mass, muLat, clA, dirtyFactor, paceCornerScale) {
  const absK = Math.abs(curvature);
  if (absK < 0.0012) return MAX_CORNER_SPEED_MS;

  const rho = CAR_CONSTANTS.airDensity;
  const g = CAR_CONSTANTS.gravity;

  // Positive banking = left side higher (slopes down to right), helping right-hand turns (curvature > 0)
  const bankSign = curvature >= 0 ? 1 : -1;
  const bankAccel = g * Math.sin(clamp(banking, -0.35, 0.35)) * bankSign;

  // Dirty air cuts front DF up to 24% & rear 7% (~15% total, 18% conservative balance loss)
  const effClA = clA * (1.0 - 0.18 * clamp(dirtyFactor, 0, 1));
  const aeroLatTerm = 0.5 * muLat * rho * effClA;
  const denom = mass * absK - aeroLatTerm;

  if (denom <= 1e-4 * mass) {
    return MAX_CORNER_SPEED_MS;
  }

  const num = Math.max(100, muLat * mass * g + mass * bankAccel);
  const vRaw = Math.sqrt(num / denom);
  return clamp(vRaw * paceCornerScale, 10.5, MAX_CORNER_SPEED_MS);
}

function chooseDryCompoundForRemaining(lapsRemaining, wetness) {
  const rec = getRecommendedTyre(wetness);
  if (rec === 'INTER' || rec === 'WET') return rec;
  if (lapsRemaining <= 2) return 'SOFT';
  if (lapsRemaining <= 6) return 'MEDIUM';
  return rec === 'SOFT' || rec === 'MEDIUM' || rec === 'HARD' ? rec : 'HARD';
}

function pickDifferentDryCompound(currComp, lapsRemaining) {
  if (currComp === 'SOFT') return lapsRemaining > 5 ? 'HARD' : 'MEDIUM';
  if (currComp === 'MEDIUM') return lapsRemaining <= 3 ? 'SOFT' : 'HARD';
  if (currComp === 'HARD') return lapsRemaining <= 3 ? 'SOFT' : 'MEDIUM';
  return lapsRemaining <= 2 ? 'SOFT' : 'MEDIUM';
}

function getEngineBrakeSetting(track, wetness) {
  if (wetness > INTER_ON_WETNESS) return 2;
  const tid = typeof track?.id === 'string' ? track.id.toLowerCase() : '';
  if (tid === 'monza' || tid === 'monaco') return 4;
  return CAR_CONSTANTS.defaultEngineBrake ?? 3;
}

function getDriverAssistMode(_ai) {
  return 'INTERMEDIATE';
}

function mapDeployMode(ersMode, soc, boostActive, isFinalLap, chasingLeader) {
  if (boostActive || ersMode === 'OVTK') return 'HOTLAP';
  if (isFinalLap && soc > 0.16) return 'HOTLAP';
  if (ersMode === 'QUAL') return chasingLeader && soc > 0.35 ? 'HOTLAP' : 'HIGH';
  if (ersMode === 'CHRG') return 'LOW';
  return soc > 0.55 ? 'HIGH' : 'MED';
}

function safeSample(track, s, fallback) {
  const samp = sampleTrack(track, s);
  if (samp && Number.isFinite(samp.curvature)) return samp;
  return fallback;
}

const DEFAULT_SAMPLE = {
  s: 0,
  curvature: 0,
  slope: 0,
  banking: 0,
  roadWidth: 12,
  activeAeroZone: false,
  isOvertakeZone: false,
  isPitEntry: false,
  isPitExit: false,
  isPitBox: false,
};

/**
 * Create a deterministic, skill-calibrated AI profile for a driver/team slot.
 * Compatible with car.ai schema in ARCHITECTURE.md plus internal smoothing state.
 *
 * @param {object} team
 * @param {object} driver
 * @param {object} difficultyPreset
 * @param {number} index
 * @returns {object}
 */
export function createAIProfile(team, driver, difficultyPreset, index = 0) {
  const diff = difficultyPreset || DIFFICULTY_PRESETS.PRO;
  const seed = hashSeed(index, driver?.number ?? index + 1, team?.id ?? 'team');

  const skill = fin(driver?.skill, 0.99);
  const aggression = clamp(fin(driver?.aggression, 0.78), 0.2, 1.0);
  const ersIQ = clamp(fin(driver?.ersIQ, 0.88), 0.5, 1.0);
  const consistency = clamp(fin(driver?.consistency, 0.92), 0.6, 1.0);
  const teamPace = fin(team?.basePace, 1.0);
  const aeroEff = fin(team?.aeroEff, 1.0);
  const puEfficiency = fin(team?.puEfficiency, 1.0);
  const paceMult = clamp(fin(diff.aiPaceMult, 0.965), 0.70, 1.10);
  const mistakeRate = clamp(fin(diff.mistakeRate, 0.008), 0, 0.15);
  const racecraftIQ = clamp(fin(diff.racecraftIQ, 0.75), 0.35, 1.0);
  const traits = team?.traits || {};

  const profile = {
    // ARCHITECTURE.md core car.ai fields
    targetLane: 0,
    laneTimer: 0,
    overtakeCooldown: 0,
    pitLap: null,
    aggressionSeed: aggression,
    cornerBrakeBias: 1.0,
    errorTimer: 0,
    errorOffset: 0,

    // Internal RNG & calibration
    _rngState: seed | 0,
    index,
    skill,
    aggression,
    ersIQ,
    consistency,
    teamPace,
    aeroEff,
    puEfficiency,
    paceMult,
    mistakeRate,
    racecraftIQ,
    traits,

    // Race start characteristics
    reactionDelay: 0.20,
    launchMod: 0.92,
    startLaneLock: 0,
    startLaneInitialized: false,
    startTimer: 0,
    lastPhase: 'MENU',

    // Smoothing & hysteresis states (prevent jitter at 120 Hz)
    smoothedSteer: 0,
    smoothedTargetLane: 0,
    smoothedThrottle: 0,
    smoothedBrake: 0,
    overtakeSide: 0,
    defendSide: 0,
    defendTimer: 0,
    ersMode: 'BAL',
    ersModeTimer: 0,
    boostActive: false,
    boostCooldown: 0,
    liftCoastBias: 0,
    pitRequestedLatch: false,
    pitTargetCompound: null,
    pitExitCooldown: 0,
    lastPitState: 'NONE',
    aeroOpenLatch: false,
    errorCooldown: 4.0,
    stuckTimer: 0,
    reverseTimer: 0,
    reverseCooldown: 0,
    reverseWallSide: 1,
    initialized: true,
  };

  // Seed slight deterministic per-driver variety
  const r1 = nextRand(profile);
  const r2 = nextRand(profile);
  const r3 = nextRand(profile);
  const r4 = nextRand(profile);
  const r5 = nextRand(profile);
  const r6 = nextRand(profile);

  profile.aggressionSeed = clamp(aggression + (r1 - 0.5) * 0.14, 0.25, 0.99);
  profile.cornerBrakeBias = clamp(1.0 + (skill - 0.99) * 1.4 + (r2 - 0.5) * 0.06, 0.93, 1.06);

  // Realistic human reaction spread across grid [0.18s, 0.52s], slight stagger by row index
  const skillQuickBonus = clamp((skill - 0.975) * 1.8, 0, 0.06);
  const gridRowJitter = Math.min(0.08, (index % 8) * 0.011);
  profile.reactionDelay = clamp(0.18 + r3 * 0.28 + gridRowJitter - skillQuickBonus * 0.45, 0.18, 0.54);
  profile.launchMod = clamp(0.76 + r4 * 0.16 + (skill - 0.99) * 0.4, 0.72, 0.94);
  profile.errorCooldown = 3.0 + r5 * 8.0;
  // Combine driver index stratum + jitter so 21 bots distribute organically across the pit window
  profile.pitWindowFrac = clamp(((index % 7) + 0.15 + r6 * 0.70) / 7.0, 0, 0.999);
  profile.assistMode = getDriverAssistMode(profile);

  return profile;
}

function ensureProfile(car, raceState) {
  let ai = car.ai;
  if (!ai || typeof ai !== 'object') {
    ai = createAIProfile(car.team, car.driver, raceState?.difficultyPreset, car.index ?? 0);
    car.ai = ai;
    return ai;
  }
  if (!ai.initialized) {
    const fresh = createAIProfile(
      car.team,
      car.driver,
      raceState?.difficultyPreset,
      car.index ?? 0
    );
    // Preserve any existing core fields already populated on car.ai
    if (Number.isFinite(ai.targetLane)) fresh.targetLane = ai.targetLane;
    if (Number.isFinite(ai.laneTimer)) fresh.laneTimer = ai.laneTimer;
    if (Number.isFinite(ai.overtakeCooldown)) fresh.overtakeCooldown = ai.overtakeCooldown;
    if (ai.pitLap !== undefined) fresh.pitLap = ai.pitLap;
    if (Number.isFinite(ai.aggressionSeed)) fresh.aggressionSeed = ai.aggressionSeed;
    if (Number.isFinite(ai.cornerBrakeBias)) fresh.cornerBrakeBias = ai.cornerBrakeBias;
    if (Number.isFinite(ai.errorTimer)) fresh.errorTimer = ai.errorTimer;
    if (Number.isFinite(ai.errorOffset)) fresh.errorOffset = ai.errorOffset;
    Object.assign(ai, fresh);
  }
  return ai;
}

/**
 * Compute smooth, competitive, regulation-aware AI control outputs for one physics step.
 *
 * @param {object} car
 * @param {Array<object>} allCars
 * @param {object} track
 * @param {object} regSpec
 * @param {object} raceState
 * @param {number} dt
 * @returns {{ throttle: number, brake: number, steer: number, boost: boolean, requestAero: boolean, ersMode: string, deployMode: string, aeroMode: string, engineBrake: number, assistMode: string, wantPit: boolean, pitCompound: string|null, pitLimiter: boolean }}
 */
export function computeAIControls(car, allCars, track, regSpec, raceState, dt) {
  const stepDt = clamp(fin(dt, 1 / 120), 0.0001, 0.1);

  if (!car || car.dnf || !track || !Number.isFinite(track.length) || track.length <= 1) {
    return {
      throttle: 0,
      brake: 1,
      steer: 0,
      boost: false,
      requestAero: false,
      ersMode: 'BAL',
      deployMode: 'LOW',
      aeroMode: 'AUTO',
      engineBrake: CAR_CONSTANTS.defaultEngineBrake ?? 3,
      assistMode: 'INTERMEDIATE',
      wantPit: false,
      pitCompound: null,
      pitLimiter: false,
    };
  }

  const ai = ensureProfile(car, raceState);
  const phase = raceState?.phase || 'RACING';
  const wetness = clamp(fin(raceState?.wetness, 0), 0, 1);

  // Sync dynamic difficulty if raceState updated preset mid-session
  if (raceState?.difficultyPreset) {
    if (Number.isFinite(raceState.difficultyPreset.aiPaceMult)) {
      ai.paceMult = clamp(raceState.difficultyPreset.aiPaceMult, 0.70, 1.10);
    }
    if (Number.isFinite(raceState.difficultyPreset.mistakeRate)) {
      ai.mistakeRate = clamp(raceState.difficultyPreset.mistakeRate, 0, 0.15);
    }
  }

  // Track phase transitions cleanly for start reaction timer
  if (phase !== ai.lastPhase) {
    if (phase === 'LIGHTS' || phase === 'MENU') {
      ai.startTimer = 0;
      ai.startLaneInitialized = false;
      ai.smoothedThrottle = 0;
      ai.smoothedBrake = 1;
      ai.smoothedSteer = 0;
      ai.boostActive = false;
      ai.aeroOpenLatch = false;
      ai.stuckTimer = 0;
      ai.reverseTimer = 0;
      ai.reverseCooldown = 0;
    } else if (phase === 'RACING' && (ai.lastPhase === 'LIGHTS' || ai.lastPhase === 'MENU')) {
      ai.startTimer = 0;
      ai.startLaneLock = fin(car.d, 0);
      ai.startLaneInitialized = true;
      ai.stuckTimer = 0;
      ai.reverseTimer = 0;
      ai.reverseCooldown = 0;
    }
    ai.lastPhase = phase;
  }

  const engineBrake = getEngineBrakeSetting(track, wetness);
  const assistMode = ai.assistMode || getDriverAssistMode(ai);

  // Pre-race grid hold / staging revs
  if (phase === 'MENU') {
    return {
      throttle: 0,
      brake: 1,
      steer: 0,
      boost: false,
      requestAero: false,
      ersMode: 'QUAL',
      deployMode: 'HIGH',
      aeroMode: 'AUTO',
      engineBrake,
      assistMode,
      wantPit: false,
      pitCompound: null,
      pitLimiter: false,
    };
  }

  if (phase === 'LIGHTS') {
    const revPulse = 0.42 + 0.08 * Math.sin((raceState?.lightsTimer ?? 0) * 14 + ai.index * 1.7);
    return {
      throttle: clamp(revPulse, 0.30, 0.58),
      brake: 1,
      steer: 0,
      boost: false,
      requestAero: false,
      ersMode: 'QUAL',
      deployMode: 'HOTLAP',
      aeroMode: 'AUTO',
      engineBrake,
      assistMode,
      wantPit: false,
      pitCompound: null,
      pitLimiter: false,
    };
  }

  // Decrement internal timers
  ai.startTimer = Math.min(1000, ai.startTimer + stepDt);
  ai.laneTimer = Math.max(0, ai.laneTimer - stepDt);
  ai.overtakeCooldown = Math.max(0, ai.overtakeCooldown - stepDt);
  ai.defendTimer = Math.max(0, ai.defendTimer - stepDt);
  ai.ersModeTimer = Math.max(0, ai.ersModeTimer - stepDt);
  ai.boostCooldown = Math.max(0, ai.boostCooldown - stepDt);
  ai.pitExitCooldown = Math.max(0, ai.pitExitCooldown - stepDt);
  ai.errorTimer = Math.max(0, ai.errorTimer - stepDt);
  ai.errorCooldown = Math.max(0, ai.errorCooldown - stepDt);
  ai.reverseCooldown = Math.max(0, fin(ai.reverseCooldown, 0) - stepDt);

  // Detect pit stop completion to enforce debounce before next pit consideration
  const pitState = car.pitState || 'NONE';
  if (ai.lastPitState === 'STOPPING' && pitState !== 'STOPPING') {
    ai.pitRequestedLatch = false;
    ai.pitTargetCompound = null;
    ai.pitExitCooldown = 14.0;
  }
  ai.lastPitState = pitState;

  // Read sanitized kinematics
  const s = fin(car.s, 0);
  const d = fin(car.d, 0);
  const yawErr = fin(car.yawErr, 0);
  const yawRate = fin(car.yawRate, 0);
  const vx = fin(car.vx, fin(car.speed, 0));
  const vy = fin(car.vy, 0);
  const speed = Math.max(0, fin(car.speed, Math.hypot(vx, vy)));
  const fuelKg = clamp(fin(car.fuelKg, 30), 0, CAR_CONSTANTS.maxFuelKg);
  const dirtyAir = clamp(fin(car.dirtyAirFactor, 0), 0, 1);

  const currSample = safeSample(track, s, DEFAULT_SAMPLE);
  const behindSample = safeSample(track, s - 26, currSample);
  const roadWidth = Math.max(6.5, fin(currSample.roadWidth, 12));
  const halfW = roadWidth * 0.5;
  const maxLineOffset = Math.min(0.42 * roadWidth, Math.max(0.4, halfW - 1.05));

  // Race-start reaction delay window (0.12s..0.38s)
  const inReactionWindow = phase === 'RACING' && ai.startTimer < ai.reactionDelay && speed < 3.0;
  if (inReactionWindow) {
    return {
      throttle: 0.28,
      brake: 0.90,
      steer: 0,
      boost: false,
      requestAero: false,
      ersMode: 'QUAL',
      deployMode: 'HOTLAP',
      aeroMode: 'AUTO',
      engineBrake,
      assistMode,
      wantPit: false,
      pitCompound: null,
      pitLimiter: false,
    };
  }

  // Cool-down lap after finishing race
  if (phase === 'FINISHED' || car.finished) {
    const coolSpeed = 32;
    const coolDelta = coolSpeed - speed;
    const coolThr = coolDelta > 0.5 ? clamp(coolDelta / 8, 0, 0.55) : 0;
    const coolBrk = coolDelta < -1.0 ? clamp(-coolDelta / 10, 0, 0.55) : 0;
    const eD = -d;
    const steerCool = clamp(
      (Math.atan(CAR_CONSTANTS.wheelbaseM * currSample.curvature) + wrapAngle(Math.atan2(eD, 18) - yawErr) * 1.0 - yawRate * 0.05) /
        CAR_CONSTANTS.maxSteerAngleRad,
      -1,
      1
    );
    return {
      throttle: coolThr,
      brake: coolBrk,
      steer: steerCool,
      boost: false,
      requestAero: false,
      ersMode: 'CHRG',
      deployMode: 'LOW',
      aeroMode: 'AUTO',
      engineBrake,
      assistMode,
      wantPit: false,
      pitCompound: null,
      pitLimiter: Boolean(car.inPitLane),
    };
  }

  // Stationary / boxed pit stop service
  if (pitState === 'STOPPING') {
    ai.smoothedThrottle = 0;
    ai.smoothedBrake = 1;
    ai.smoothedSteer = 0;
    ai.stuckTimer = 0;
    ai.reverseTimer = 0;
    return {
      throttle: 0,
      brake: 1,
      steer: 0,
      boost: false,
      requestAero: false,
      ersMode: 'CHRG',
      deployMode: 'LOW',
      aeroMode: 'AUTO',
      engineBrake,
      assistMode,
      wantPit: false,
      pitCompound: null,
      pitLimiter: true,
    };
  }

  const inPitLane = Boolean(car.inPitLane);

  // Per-bot stuck & barrier-pin recovery (never active during LIGHTS/reaction/pit/finished)
  if (!inPitLane && !car.dnf && pitState !== 'STOPPING') {
    if (ai.reverseTimer > 0) {
      ai.reverseTimer = Math.max(0, ai.reverseTimer - stepDt);
      if (ai.reverseTimer <= 0) {
        ai.reverseCooldown = 1.4;
        ai.stuckTimer = 0.55;
        ai.smoothedThrottle = 0.35;
        ai.smoothedBrake = 0;
      } else {
        // In reverse (vx < 0), steering +sign(yawErr) swings the nose back toward track forward (0).
        const steerSign = Math.abs(yawErr) > 0.12
          ? (yawErr >= 0 ? 1 : -1)
          : (ai.reverseWallSide >= 0 ? 1 : -1);
        const revSteer = steerSign * 0.80;
        const revBrake = vx < -5.5 ? 0.0 : 0.78;
        ai.smoothedThrottle = 0;
        ai.smoothedBrake = revBrake;
        ai.smoothedSteer = revSteer;
        return {
          throttle: 0,
          brake: revBrake,
          steer: revSteer,
          boost: false,
          requestAero: false,
          ersMode: 'CHRG',
          deployMode: 'LOW',
          aeroMode: 'AUTO',
          engineBrake,
          assistMode,
          wantPit: false,
          pitCompound: null,
          pitLimiter: false,
        };
      }
    } else if (speed < 3.5 && ai.startTimer > ai.reactionDelay + 0.4) {
      // Do NOT trigger grid-jam reverse if simply politely stopped behind another car right ahead!
      let blockedDirectlyAheadByCar = false;
      if (Array.isArray(allCars)) {
        for (let bi = 0; bi < allCars.length; bi++) {
          const o = allCars[bi];
          if (!o || o === car || o.dnf || o.pitState === 'STOPPING' || Boolean(o.inPitLane) !== inPitLane) continue;
          const ga = getGapDistance(track, fin(o.s, 0), fin(car.s, 0));
          if (ga > 0.2 && ga < 9.5 && Math.abs(fin(o.d, 0) - d) < 2.6) {
            blockedDirectlyAheadByCar = true;
            break;
          }
        }
      }
      ai.stuckTimer = blockedDirectlyAheadByCar ? 0 : Math.min(20, fin(ai.stuckTimer, 0) + stepDt);
      const nearWall = Boolean(car.hitWall) || Math.abs(d) > Math.max(1.8, halfW - 0.5);
      const nosePinned = nearWall && Math.abs(yawErr) > 0.72 && speed < 4.0;
      const deeplyStalled = !blockedDirectlyAheadByCar && ai.stuckTimer > 1.8 && speed < 2.2;
      if ((nosePinned || deeplyStalled) && fin(ai.reverseCooldown, 0) <= 0) {
        ai.reverseTimer = 0.65 + (ai.index % 4) * 0.08; // 0.65..0.89s un-pin maneuver
        ai.reverseWallSide = Math.abs(d) > 0.8 ? (d >= 0 ? 1 : -1) : (yawErr >= 0 ? 1 : -1);
        ai.boostActive = false;
        ai.aeroOpenLatch = false;
        const steerSign = Math.abs(yawErr) > 0.12
          ? (yawErr >= 0 ? 1 : -1)
          : (ai.reverseWallSide >= 0 ? 1 : -1);
        ai.smoothedThrottle = 0;
        ai.smoothedBrake = 0.78;
        ai.smoothedSteer = steerSign * 0.80;
        return {
          throttle: 0,
          brake: 0.78,
          steer: steerSign * 0.80,
          boost: false,
          requestAero: false,
          ersMode: 'CHRG',
          deployMode: 'LOW',
          aeroMode: 'AUTO',
          engineBrake,
          assistMode,
          wantPit: false,
          pitCompound: null,
          pitLimiter: false,
        };
      }
    } else if (speed > 5.5) {
      ai.stuckTimer = Math.max(0, fin(ai.stuckTimer, 0) - stepDt * 3.0);
    }
  } else {
    ai.stuckTimer = 0;
    ai.reverseTimer = 0;
  }
  const inStuckRecovery = !inPitLane && fin(ai.stuckTimer, 0) > 1.2 && ai.reverseTimer <= 0;

  // === 1. Physics-Based Grip, Downforce & Pace Calibration ===
  const compound = TYRE_COMPOUNDS[car.tyreCompound] || TYRE_COMPOUNDS.MEDIUM;
  const mass = (fin(regSpec?.minWeightKg, 768)) + fuelKg;
  const avgWear = clamp(fin(car.avgTyreWear, 0), 0, 1);
  const avgTemp = fin(car.avgTyreTemp, compound.startTemp);

  const wearMult = getTyreWearMultiplier(avgWear, compound.cliffWear ?? 0.72);
  const tempMult = getTyreTempMultiplier(avgTemp, compound);
  const wetMult = getWetGripMultiplier(wetness, compound);

  // Surface grip matched to physics.js effective surface grip overrides
  const surface = car.surface || 'ASPHALT';
  let surfaceGrip = 1.0;
  if (surface === 'PIT') surfaceGrip = SURFACE_PHYSICS.PIT?.grip ?? 0.94;
  else if (surface === 'KERB') surfaceGrip = SURFACE_PHYSICS.KERB?.grip ?? 0.91;
  else if (surface === 'RUNOFF') surfaceGrip = SURFACE_PHYSICS.RUNOFF?.grip ?? 0.84;
  else if (surface === 'GRASS') surfaceGrip = 0.58;
  else if (surface === 'GRAVEL') surfaceGrip = 0.30;

  const teamAeroEff = fin(car.team?.aeroEff, ai.aeroEff);
  const teamBasePace = fin(car.team?.basePace, ai.teamPace);
  const driverSkill = fin(car.driver?.skill, ai.skill);
  const traits = car.team?.traits || ai.traits || {};
  const dfTrait = clamp(fin(traits.downforceMult, 1.0), 0.90, 1.12);
  const dragTrait = clamp(fin(traits.dragMult, 1.0), 0.90, 1.12);
  const brakeStabTrait = clamp(fin(traits.brakeStability, 1.0), 0.90, 1.12);
  const wingDmg = clamp(fin(car.wingDamage, 0), 0, 1);
  const floorDmg = clamp(fin(car.floorDamage, 0), 0, 1);
  const punctureScale = car.puncture ? 0.68 : 1.0;

  // Combine driver skill, chassis pace, and difficulty into realistic corner-speed factor
  const rawPace = driverSkill * teamBasePace * ai.paceMult;
  // Compress slightly around limits so F1 Racers drive near physics edge without wall-slamming,
  // while Intermediate leaves approachable cornering margin.
  const paceCornerScale = clamp(0.84 + (rawPace - 0.85) * 0.82, 0.74, 0.995) * punctureScale;
  const brakeSkillScale = clamp((0.84 + (rawPace - 0.86) * 0.82) * (0.96 + (brakeStabTrait - 1) * 0.4), 0.75, 1.01) * punctureScale;

  // Effective tyre friction matched to tyres.js (nominal mu == compound.peakGrip, slight margin for load sensitivity)
  const baseMu = compound.peakGrip * 0.95 * wearMult * tempMult * wetMult;
  const muLat = Math.max(0.24, baseMu * surfaceGrip);
  const muLong = Math.max(0.22, compound.peakGrip * 0.92 * wearMult * tempMult * wetMult * (surface === 'ASPHALT' ? 1.0 : surface === 'PIT' ? 0.92 : 0.74));

  // Corner-mode (Z-mode) aero areas matched to aero.js + team traits + lightweight damage loss
  const regDfScale = fin(regSpec?.baseDownforceScale, 1.0);
  const regDragScale = fin(regSpec?.baseDragScale, 1.0);
  const dmgDfKeep = (1.0 - 0.12 * wingDmg) * (1.0 - 0.14 * floorDmg);
  const dragEffMult = clamp(1.0 + (1.0 - teamAeroEff) * 0.6, 0.94, 1.06);
  const clA = 3.55 * regDfScale * teamAeroEff * dfTrait * dmgDfKeep;
  const cdA = 1.12 * regDragScale * dragEffMult * dragTrait * (1.0 + 0.08 * wingDmg + 0.04 * floorDmg) * (1.0 - 0.22 * clamp(car.slipstreamFactor ?? 0, 0, 1));
  const rho = CAR_CONSTANTS.airDensity;
  const g = CAR_CONSTANTS.gravity;

  // === 2. Dense Curvature Braking Profiler (10..240m) + 6-point Racing-Line References ===
  const k0 = fin(currSample.curvature, 0);
  const slope0 = fin(currSample.slope, 0);
  let targetSpeed = computeSafeCornerSpeed(k0, fin(currSample.banking, 0), mass, muLat, clA, dirtyAir, paceCornerScale);

  // Immediate 6m guard for ultra-tight chicanes & hairpins (e.g. Monaco Loews, Monza Rettifilo)
  const nearSamp = safeSample(track, s + 6, currSample);
  const vNear = computeSafeCornerSpeed(fin(nearSamp.curvature, 0), fin(nearSamp.banking, 0), mass, muLat, clA, dirtyAir, paceCornerScale);
  if (vNear < targetSpeed) targetSpeed = vNear;

  let maxAbsCurvNear = Math.abs(k0);
  let maxAbsCurvMid = Math.abs(k0);
  let minFutureCornerSpeed = targetSpeed;
  let distToHardBrake = 999;

  // Populate the 6 reference distances used by racing-line, straight-line ERS & aero logic.
  for (let i = 0; i < LOOKAHEAD_DISTANCES.length; i++) {
    const dist = LOOKAHEAD_DISTANCES[i];
    const samp = safeSample(track, s + dist, currSample);
    const k = fin(samp.curvature, 0);
    const bank = fin(samp.banking, 0);
    const slope = fin(samp.slope, 0);
    const vCorner = computeSafeCornerSpeed(k, bank, mass, muLat, clA, dirtyAir, paceCornerScale);
    _laCurv[i] = k;
    _laSlope[i] = slope;
    _laSpeed[i] = vCorner;
    const absK = Math.abs(k);
    if (dist <= 35 && absK > maxAbsCurvNear) maxAbsCurvNear = absK;
    if (dist <= 105 && absK > maxAbsCurvMid) maxAbsCurvMid = absK;
  }

  // Dense 10m braking scan eliminates blind spots on short spline chicane spikes (e.g. Monza Rettifilo/Ascari).
  const brakeBuffer = clamp(
    (11.0 - (ai.cornerBrakeBias - 1.0) * 55) + speed * 0.045 + wetness * 5.5 + avgWear * 3.5,
    5.5,
    24.0
  );
  const scanCount = BRAKE_SCAN_DISTANCES.length + (wetness > 0.22 && speed > 52 ? 2 : 0);
  for (let i = 0; i < scanCount; i++) {
    const dist = i < BRAKE_SCAN_DISTANCES.length
      ? BRAKE_SCAN_DISTANCES[i]
      : (i === BRAKE_SCAN_DISTANCES.length ? 275 : 315);
    const samp = safeSample(track, s + dist, currSample);
    const k = fin(samp.curvature, 0);
    const bank = fin(samp.banking, 0);
    const slope = fin(samp.slope, 0);
    const vCorner = computeSafeCornerSpeed(k, bank, mass, muLat, clA, dirtyAir, paceCornerScale);

    const absK = Math.abs(k);
    if (dist <= 35 && absK > maxAbsCurvNear) maxAbsCurvNear = absK;
    if (dist <= 105 && absK > maxAbsCurvMid) maxAbsCurvMid = absK;
    if (vCorner < minFutureCornerSpeed) minFutureCornerSpeed = vCorner;

    // Available braking deceleration between now and lookahead corner (Z-mode closed aero)
    const avgSlope = 0.5 * (slope0 + slope);
    const slopeAccel = g * clamp(avgSlope, -0.18, 0.18);
    const vAvg = 0.5 * (speed + Math.min(speed, vCorner));
    const downforceN = 0.5 * rho * clA * vAvg * vAvg;
    const dragN = 0.5 * rho * Math.max(0.65, cdA) * vAvg * vAvg;
    const tyreBrakeDecel = (muLong * (mass * g + downforceN)) / Math.max(400, mass);
    const dragDecel = dragN / Math.max(400, mass);

    // Conservative sustained trail-braking factor (~0.76 of peak combined tyre capacity)
    const aBrake = clamp((tyreBrakeDecel * 0.76 + dragDecel + slopeAccel) * brakeSkillScale, 6.0, 41.0);

    const effDist = Math.max(0, dist - brakeBuffer);
    const vAllow = Math.sqrt(Math.max(0, vCorner * vCorner + 2.0 * aBrake * effDist));

    if (vAllow < targetSpeed) targetSpeed = vAllow;
    if (speed - vCorner > 22 && dist < distToHardBrake) {
      distToHardBrake = dist;
    }
  }

  // Pit lane entry approach & speed limiter (real physical drive-in!)
  const pitSideSign = String(track.pitLane?.side || '').toUpperCase() === 'LEFT' ? -1 : 1;
  const pitLimitMs = fin(track?.pitLane?.speedLimitMs, CAR_CONSTANTS.pitSpeedLimitMs);
  const aheadPitEntrySample = safeSample(track, s + 95, currSample);
  const wantBoxNow = Boolean(ai.pitRequestedLatch || car.pitRequested);
  const enteringPitLane = !inPitLane && wantBoxNow && Boolean(currSample.isPitEntry);
  const approachingPitEntry = !inPitLane && wantBoxNow && !currSample.isPitEntry && Boolean(aheadPitEntrySample.isPitEntry);

  let pitLimiter = false;
  if (inPitLane) {
    pitLimiter = true;
    const pitTarget = pitLimitMs - 0.5;
    if (pitTarget < targetSpeed) targetSpeed = pitTarget;
  } else if (enteringPitLane) {
    const pitTarget = pitLimitMs - 0.8;
    if (pitTarget < targetSpeed) targetSpeed = pitTarget;
  } else if (approachingPitEntry) {
    const approachTarget = Math.max(pitLimitMs + 2.0, pitLimitMs * 1.18);
    if (approachTarget < targetSpeed) targetSpeed = approachTarget;
  }

  // Opening-sector / starting-procedure cautious pace ramp (AI is NOT full-send immediately!)
  const currentLapEarly = Math.max(1, fin(car.lap, 1));
  const inStartProcedure = !inPitLane && phase === 'RACING' && (ai.startTimer < 14.0 || (currentLapEarly <= 1 && fin(car.totalDistance, 0) < 420));
  if (inStartProcedure) {
    const rampProg = clamp(ai.startTimer / 12.0, 0, 1);
    const cornerCaution = (maxAbsCurvNear > 0.012 || distToHardBrake < 55) ? 0.91 + 0.09 * rampProg : 0.96 + 0.04 * rampProg;
    targetSpeed *= cornerCaution;
  }

  // Occasional small human-like consistency mistakes (scaled by difficulty mistakeRate)
  if (
    !inPitLane &&
    !enteringPitLane &&
    ai.startTimer > 8.0 &&
    ai.errorTimer <= 0 &&
    ai.errorCooldown <= 0 &&
    maxAbsCurvNear > 0.012 &&
    speed > 28
  ) {
    const errProb = ai.mistakeRate * (1.35 - ai.consistency) * 1.4;
    if (nextRand(ai) < errProb) {
      ai.errorTimer = 0.65 + nextRand(ai) * 0.75;
      ai.errorOffset = (nextRand(ai) < 0.5 ? -1 : 1) * (0.45 + nextRand(ai) * 0.75);
      ai.errorCooldown = 6.0 + nextRand(ai) * 10.0;
    } else {
      ai.errorCooldown = 1.5;
    }
  }

  // === 3. Optimal Out-In-Out Racing Line ===
  const k15 = _laCurv[0];
  const k35 = _laCurv[1];
  const k65 = _laCurv[2];
  const k105 = _laCurv[3];
  const kBehind = fin(behindSample.curvature, 0);

  let baseLine = 0;
  if (inPitLane) {
    // Stay in Fast Lane on entry/exit, move into Working Lane inside pit box!
    if (currSample.isPitBox && wantBoxNow) {
      baseLine = pitSideSign * (halfW + 7.2);
    } else {
      baseLine = pitSideSign * (halfW + 3.6);
    }
  } else if (enteringPitLane) {
    baseLine = pitSideSign * (halfW + 3.8);
  } else if (approachingPitEntry) {
    baseLine = pitSideSign * Math.max(1.2, halfW - 1.3);
  } else {
    // Weighted blend: outside before turn-in, inside apex (+sign(k)), wide on exit (-sign(kBehind))
    const apexWeight = clamp((Math.abs(k0) * 0.58 + Math.abs(k15) * 0.42) / 0.011, 0, 1);
    const kApex = Math.abs(k0) >= Math.abs(k15) ? k0 : k15;
    const apexTarget = kApex === 0 ? 0 : (kApex > 0 ? 1 : -1) * maxLineOffset * apexWeight;

    const kEntry = Math.abs(k65) >= Math.abs(k35) ? k65 : k35;
    const entryWeight = clamp(Math.abs(kEntry) / 0.013, 0, 1) * (1.0 - apexWeight * 0.72);
    const entryTarget = kEntry === 0 ? 0 : (kEntry > 0 ? -1 : 1) * maxLineOffset * 0.90 * entryWeight;

    const exitWeight = clamp(Math.abs(kBehind) / 0.013, 0, 1) * (1.0 - Math.max(apexWeight, entryWeight) * 0.75);
    const exitTarget = kBehind === 0 ? 0 : (kBehind > 0 ? -1 : 1) * maxLineOffset * 0.85 * exitWeight;

    // Gentle S-curve / chicane transition smoothing when opposite turns follow closely
    const sCurveFactor = k15 * k65 < -0.00018 ? 0.65 : 1.0;
    baseLine = clamp((apexTarget + entryTarget + exitTarget) * sCurveFactor, -maxLineOffset, maxLineOffset);

    if (ai.errorTimer > 0) {
      baseLine = clamp(baseLine + ai.errorOffset, -halfW + 0.9, halfW - 0.9);
    }

    // Hold launch grid lane briefly off the line ONLY if clear ahead (avoids diagonal pileups while still dodging stalled cars!)
    if (ai.startLaneInitialized && ai.startTimer < ai.reactionDelay + 1.0) {
      const releaseBlend = clamp((ai.startTimer - ai.reactionDelay - 0.25) / 0.75, 0, 1);
      baseLine = ai.startLaneLock + (baseLine - ai.startLaneLock) * releaseBlend;
    }
  }

  // === 4. Wheel-to-Wheel Racecraft & Start-Procedure Collision Avoidance (-12m .. +48m) ===
  const onLap1Launch = inStartProcedure;
  const threatLaneHalfW = inStartProcedure ? 2.85 : 2.35;
  const maxPassOff = Math.max(maxLineOffset, halfW - 1.15);

  let closestAheadGap = 999;
  let closestAheadD = 0;
  let closestAheadSpeed = speed;
  let closestAheadWidthBlocked = false;

  // Dedicated path-threat tracker so a distant side car never hides a stalled/slow player directly in front!
  let threatAheadGap = 999;
  let threatAheadD = 0;
  let threatAheadSpeed = speed;
  let threatAheadIsPlayer = false;

  let closestBehindGap = 999;
  let closestBehindD = 0;
  let closestBehindFast = false;

  let sideLeftBlocked = false;
  let sideRightBlocked = false;
  let avoidLeftBlocked = false;
  let avoidRightBlocked = false;
  let nearestSideLeftD = -99;
  let nearestSideRightD = 99;

  if (Array.isArray(allCars) && allCars.length > 1) {
    for (let i = 0; i < allCars.length; i++) {
      const other = allCars[i];
      if (!other || other === car || other.finished || other.pitState === 'STOPPING') continue;
      if (Boolean(other.inPitLane) !== inPitLane) continue;

      const otherS = fin(other.s, 0);
      const otherD = fin(other.d, 0);
      const otherSpeed = fin(other.speed, 0);

      const gapAhead = getGapDistance(track, otherS, s);
      const gapBehind = getGapDistance(track, s, otherS);
      const latDiff = otherD - d;

      // Alongside clearance check (car length ~5.45m -> 7.2m buffer during start procedure)
      const sideBuf = inStartProcedure ? 7.2 : 6.4;
      if (gapAhead <= sideBuf || gapBehind <= sideBuf) {
        if (latDiff < -0.35 && latDiff > -4.8) {
          sideLeftBlocked = true;
          if (otherD > nearestSideLeftD) nearestSideLeftD = otherD;
        }
        if (latDiff > 0.35 && latDiff < 4.8) {
          sideRightBlocked = true;
          if (otherD < nearestSideRightD) nearestSideRightD = otherD;
        }
      }

      // Extended lane-availability check ignores fast cars pulling away so bots use the open wide lane
      const otherMovingAway = gapAhead > 2.0 && otherSpeed > speed + 3.0 && otherSpeed > 7.0;
      if (!otherMovingAway && (gapAhead <= 20.0 || gapBehind <= 8.0)) {
        if (latDiff < -1.1 && latDiff > -5.2) avoidLeftBlocked = true;
        if (latDiff > 1.1 && latDiff < 5.2) avoidRightBlocked = true;
      }

      if (gapAhead > 0.2 && gapAhead <= 48 && gapAhead < closestAheadGap) {
        closestAheadGap = gapAhead;
        closestAheadD = otherD;
        closestAheadSpeed = otherSpeed;
        closestAheadWidthBlocked = Math.abs(latDiff) < threatLaneHalfW;
      }

      // Direct-path threat (slightly wider margin around player/stalled cars during start procedure)
      const effHalfW = threatLaneHalfW + (other.isPlayer && inStartProcedure ? 0.35 : 0);
      if (gapAhead > 0.2 && gapAhead <= 40 && Math.abs(latDiff) < effHalfW && gapAhead < threatAheadGap) {
        threatAheadGap = gapAhead;
        threatAheadD = otherD;
        threatAheadSpeed = otherSpeed;
        threatAheadIsPlayer = Boolean(other.isPlayer);
      }

      if (gapBehind > 0.2 && gapBehind <= 42 && gapBehind < closestBehindGap) {
        closestBehindGap = gapBehind;
        closestBehindD = otherD;
        closestBehindFast = otherSpeed > speed + 1.5;
      }
    }
  }

  // Fallback to closestAhead if no direct-path threat was found
  const activeAheadGap = threatAheadGap < 999 ? threatAheadGap : closestAheadGap;
  const activeAheadD = threatAheadGap < 999 ? threatAheadD : closestAheadD;
  const activeAheadSpeed = threatAheadGap < 999 ? threatAheadSpeed : closestAheadSpeed;
  const activeAheadBlocked = threatAheadGap < 999 ? true : closestAheadWidthBlocked;

  let tacticalLane = baseLine;
  let blueFlagLift = 1.0;
  let antiRamBrake = 0;
  let antiRamThrottleCap = 1.0;

  if (!inPitLane && !enteringPitLane) {
    if (inStuckRecovery || surface === 'GRAVEL' || (surface === 'GRASS' && Math.abs(d) > halfW + 0.4)) {
      // Steer smoothly back toward track center d = 0 during stuck, gravel, or deep grass recovery.
      tacticalLane = 0;
      ai.defendSide = 0;
      ai.overtakeSide = 0;
    } else if (car.blueFlag) {
      // Yield cleanly off-line away from approaching faster car
      if (closestBehindGap <= 42) {
        let yieldSide = 0;
        if (Math.abs(closestBehindD - d) > 1.2) {
          yieldSide = closestBehindD >= 0 ? -1 : 1;
        } else {
          // Move opposite the optimal racing line apex side
          yieldSide = baseLine >= 0 ? -1 : 1;
        }
        if (yieldSide < 0 && sideLeftBlocked && !sideRightBlocked) yieldSide = 1;
        if (yieldSide > 0 && sideRightBlocked && !sideLeftBlocked) yieldSide = -1;

        tacticalLane = clamp(yieldSide * Math.max(0.36 * roadWidth, maxLineOffset * 0.88), -maxLineOffset, maxLineOffset);
        if (closestBehindGap < 26 && Math.abs(closestBehindD - d) > 2.0) {
          blueFlagLift = 0.72;
        } else if (closestBehindGap < 38) {
          blueFlagLift = 0.86;
        }
      }
    } else {
      // Immediate evasive action around slow/stalled/player cars ahead (zero dead-zone when path is blocked!)
      const closingSpeed = speed - activeAheadSpeed;
      const slowHazardAhead =
        activeAheadBlocked &&
        activeAheadGap < (inStartProcedure ? 30 : 24) &&
        (closingSpeed > 0.3 || activeAheadSpeed < speed * 0.72 || activeAheadGap < 14);
      const inExtremeHairpin = maxAbsCurvNear >= 0.042 && !onLap1Launch;
      const canRaceOvertake =
        ai.startTimer > ai.reactionDelay + (onLap1Launch ? 0.08 : 0.45) &&
        !inExtremeHairpin &&
        !approachingPitEntry;
      const shouldAttemptPass =
        (slowHazardAhead && !approachingPitEntry) ||
        (canRaceOvertake &&
          (activeAheadGap < 42 &&
            (closingSpeed > 0.8 || activeAheadGap < 18 || targetSpeed > activeAheadSpeed + 2.0) &&
            (Math.abs(k15) < 0.018 || activeAheadGap < 16)));

      if (shouldAttemptPass && ai.overtakeCooldown <= 0) {
        const spaceLeft = activeAheadD - (-maxPassOff);
        const spaceRight = maxPassOff - activeAheadD;
        let pickSide = ai.overtakeSide;

        const leftFree = !sideLeftBlocked && !avoidLeftBlocked && spaceLeft > 2.35;
        const rightFree = !sideRightBlocked && !avoidRightBlocked && spaceRight > 2.35;

        // Pick or re-evaluate open lane checking ALL nearby cars & total track width!
        if (
          pickSide === 0 ||
          ai.laneTimer <= 0 ||
          (pickSide < 0 && (!leftFree || sideLeftBlocked)) ||
          (pickSide > 0 && (!rightFree || sideRightBlocked))
        ) {
          if (leftFree && !rightFree) pickSide = -1;
          else if (rightFree && !leftFree) pickSide = 1;
          else if (spaceLeft > spaceRight + 1.0 && spaceLeft > 2.35 && !sideLeftBlocked) pickSide = -1;
          else if (spaceRight > spaceLeft + 1.0 && spaceRight > 2.35 && !sideRightBlocked) pickSide = 1;
          else if (sideLeftBlocked && !sideRightBlocked && spaceRight > 2.2) pickSide = 1;
          else if (sideRightBlocked && !sideLeftBlocked && spaceLeft > 2.2) pickSide = -1;
          else pickSide = spaceLeft >= spaceRight ? -1 : 1;

          ai.overtakeSide = pickSide;
          ai.laneTimer = slowHazardAhead ? 0.55 : (onLap1Launch ? 0.70 : 1.15);
        }

        const minSep = CAR_CONSTANTS.widthM + (inStartProcedure ? 1.65 : 1.45) + (threatAheadIsPlayer ? 0.30 : 0);
        const desiredPassD = activeAheadD + pickSide * minSep;
        tacticalLane = clamp(desiredPassD, -maxPassOff, maxPassOff);
        ai.defendSide = 0;
      } else {
        if (activeAheadGap > 45) ai.overtakeSide = 0;

        // Avoid aggressive defense during the opening starting procedure; defend only once race settles!
        const shouldDefend =
          !inStartProcedure &&
          !approachingPitEntry &&
          closestBehindGap <= 18 &&
          (closestBehindFast || closestBehindGap <= 12) &&
          ai.aggressionSeed > 0.42 &&
          Math.abs(k0) < 0.016;

        if (shouldDefend) {
          if (ai.defendTimer <= 0 || ai.defendSide === 0) {
            const kUp = Math.abs(k35) > 0.004 ? k35 : k65;
            if (Math.abs(kUp) > 0.004) {
              ai.defendSide = kUp > 0 ? 1 : -1;
            } else {
              ai.defendSide = closestBehindD >= 0 ? -1 : 1;
            }
            if (ai.defendSide < 0 && sideLeftBlocked) ai.defendSide = 0;
            if (ai.defendSide > 0 && sideRightBlocked) ai.defendSide = 0;
            ai.defendTimer = 1.8;
          }
          if (ai.defendSide !== 0) {
            tacticalLane = clamp(ai.defendSide * Math.min(maxLineOffset * 0.72, 3.1), -maxLineOffset, maxLineOffset);
          }
        } else if (closestBehindGap > 24) {
          ai.defendSide = 0;
        }
      }

      // Proactive Time-To-Collision anti-ram lift & brake — hold ZERO throttle while laterally overlapping a stopped/slow car ahead!
      if (activeAheadBlocked && activeAheadGap < 28) {
        const latGap = Math.abs(activeAheadD - d);
        const netGap = Math.max(0.2, activeAheadGap - 5.4);
        const ttc = closingSpeed > 0.25 ? netGap / closingSpeed : 99;
        const tightFollow = inStartProcedure ? 12.5 : 9.5;
        if (activeAheadGap < 10.5 && latGap < 2.25) {
          // Do NOT accelerate past while nose still overlaps the stalled/slow car's rear!
          antiRamThrottleCap = 0.0;
          antiRamBrake = clamp(Math.max(0.28, (10.5 - activeAheadGap) * 0.14), 0.25, 0.96);
        } else if (ttc < 1.9 || (activeAheadGap < tightFollow && closingSpeed > 0.15) || activeAheadGap < 7.8) {
          antiRamThrottleCap = 0.0;
          const distTerm = clamp((tightFollow - activeAheadGap) * 0.08, 0, 0.75);
          const ttcTerm = ttc < 2.5 ? clamp((2.5 - ttc) * 0.42, 0, 0.85) : 0;
          antiRamBrake = clamp(Math.max(distTerm, ttcTerm, closingSpeed > 1.2 ? (closingSpeed - 0.5) / 8.5 : 0), 0.10, 0.94);
        } else if (ttc < 3.4 || (activeAheadGap < (inStartProcedure ? 18.0 : 14.5) && closingSpeed > 0.5)) {
          antiRamThrottleCap = inStartProcedure ? 0.18 : 0.30;
          antiRamBrake = clamp((closingSpeed - 0.5) / 14.0 + (inStartProcedure && activeAheadGap < 14 ? 0.18 : 0), 0, 0.45);
        }
      }
    }

    // Never steer into a car directly alongside — and gently hold extra room side-by-side!
    const roomBuf = inStartProcedure ? 2.85 : 2.45;
    if (sideLeftBlocked) {
      const safeRightOfLeft = nearestSideLeftD + roomBuf;
      if (tacticalLane < safeRightOfLeft && (!sideRightBlocked || safeRightOfLeft < nearestSideRightD - 2.2)) {
        tacticalLane = Math.max(tacticalLane, safeRightOfLeft);
      } else if (tacticalLane < d - 0.15) {
        tacticalLane = d + 0.05;
      }
    }
    if (sideRightBlocked) {
      const safeLeftOfRight = nearestSideRightD - roomBuf;
      if (tacticalLane > safeLeftOfRight && (!sideLeftBlocked || safeLeftOfRight > nearestSideLeftD + 2.2)) {
        tacticalLane = Math.min(tacticalLane, safeLeftOfRight);
      } else if (tacticalLane > d + 0.15) {
        tacticalLane = d - 0.05;
      }
    }

    // Keep safely inside track margins (except when actually entering pit lane!)
    if (!approachingPitEntry) {
      tacticalLane = clamp(tacticalLane, -halfW + 1.35, halfW - 1.35);
    } else {
      tacticalLane = clamp(tacticalLane, -halfW + 0.9, halfW - 0.9);
    }
  }

  ai.targetLane = tacticalLane;
  const laneRate = car.blueFlag ? 4.5 : (inPitLane || enteringPitLane ? 6.5 : (inStartProcedure ? 6.8 : (4.8 + ai.racecraftIQ * 1.4)));
  const laneAlpha = 1.0 - Math.exp(-stepDt * laneRate);
  ai.smoothedTargetLane += (tacticalLane - ai.smoothedTargetLane) * laneAlpha;

  // === 5. Smooth Pure-Pursuit / Curvature-Feedforward Steering ===
  const lookDist = clamp(9.0 + speed * 0.34, 9.0, 34.0);
  const lateralErr = ai.smoothedTargetLane - d;
  const desiredYawErr = Math.atan2(lateralErr, lookDist);
  const headingErr = wrapAngle(desiredYawErr - yawErr);

  const kSteer = k0 * 0.35 + k15 * 0.50 + k35 * 0.15;
  const ffGain = 1.0 + clamp(speed * speed * 0.00010, 0, 0.30);
  const deltaFF = Math.atan(CAR_CONSTANTS.wheelbaseM * kSteer) * ffGain;

  const steerGain = clamp(1.10 / (1.0 + speed * 0.012), 0.36, 1.10);
  const targetYawRate = speed * k0;
  const yawRateErr = yawRate - targetYawRate;
  const slipAngle = speed > 6.0 ? Math.atan2(vy, Math.max(vx, 2.0)) : 0;

  // Compensate for speed-sensitive steering rack envelope in physics.js so high-speed sweepers track cleanly
  const speedKmh = speed * 3.6;
  const steerLockScale = 0.22 + 0.78 / (1.0 + Math.pow(Math.max(0, speedKmh) / 115, 1.75));
  const effMaxSteer = Math.max(0.05, CAR_CONSTANTS.maxSteerAngleRad * steerLockScale);

  // +deltaFF turns into curvature; +headingErr aims at targetLane; -yawRateErr damps wobble; +slipAngle countersteers oversteer
  const deltaCmd = deltaFF + headingErr * steerGain - yawRateErr * 0.048 + slipAngle * 0.28;
  const rawSteer = clamp(deltaCmd / effMaxSteer, -1, 1);

  const steerAlpha = 1.0 - Math.exp(-stepDt * 18.0);
  const filteredSteer = ai.smoothedSteer + (rawSteer - ai.smoothedSteer) * steerAlpha;
  const maxSteerStep = 5.2 * stepDt;
  ai.smoothedSteer = clamp(
    clamp(filteredSteer, ai.smoothedSteer - maxSteerStep, ai.smoothedSteer + maxSteerStep),
    -1,
    1
  );

  // === 6. Throttle & Trail-Braking Modulation ===
  const absSteer = Math.abs(ai.smoothedSteer);
  const speedExcess = speed - targetSpeed;

  // Wet lockup avoidance + smooth trail-brake taper as steering lock builds (prevents 4-wheel lockups)
  const wetBrakeCap = wetness > 0.35 ? clamp(0.92 - wetness * 0.26, 0.62, 0.88) : 0.90;
  const steerTaper = clamp(1.0 - Math.max(0, absSteer - 0.14) * 0.74, 0.28, 1.0);
  const trailCap =
    speedExcess > 16.0 && absSteer < 0.26
      ? wetBrakeCap
      : Math.min(wetBrakeCap, steerTaper);

  let rawThrottle = 0;
  let rawBrake = 0;

  if (surface === 'GRAVEL') {
    // Gentle steer cap avoids spinning out on loose stones while aiming back at d = 0.
    ai.smoothedSteer = clamp(ai.smoothedSteer, -0.65, 0.65);
    // Escapable 1st-gear gravel recovery: steady throttle toward track center, zero brake lockup
    rawBrake = 0;
    rawThrottle = speed < 12 ? 0.64 : 0.38;
  } else if (inStuckRecovery) {
    // Forward stuck recovery: smooth 1st-gear crawl back toward track center without wheelspin
    ai.smoothedSteer = clamp(ai.smoothedSteer, -0.80, 0.80);
    rawBrake = 0;
    rawThrottle = 0.64;
  } else if (speedExcess > 0.85) {
    rawBrake = clamp((speedExcess - 0.45) / 6.6, 0, trailCap);
    rawThrottle = 0;
  } else if (speedExcess > -1.4) {
    // Smooth mid-corner apex balance phase
    rawBrake = speedExcess > 0.15 ? clamp((speedExcess - 0.15) * 0.22, 0, 0.16) : 0;
    rawThrottle = clamp(0.52 - speedExcess * 0.32, 0.0, 0.82);
  } else {
    rawBrake = 0;
    rawThrottle = clamp((-speedExcess - 0.9) / 5.2, 0.36, 1.0);
  }

  // Exit traction guard (prevents spinning rear tyres on wet hairpins / high steer lock)
  if (surface !== 'GRAVEL' && !inStuckRecovery && rawThrottle > 0 && absSteer > 0.28 && speed < 48) {
    const cornerTraction = clamp(1.0 - (absSteer - 0.28) * (0.45 + wetness * 0.65), 0.38, 1.0);
    rawThrottle = Math.min(rawThrottle, cornerTraction);
  }

  // Slide recovery throttle ease (skipped in gravel/stuck recovery so bot keeps crawling out)
  if (surface !== 'GRAVEL' && !inStuckRecovery && Math.abs(slipAngle) > 0.16 && rawThrottle > 0.35) {
    rawThrottle *= clamp(1.0 - (Math.abs(slipAngle) - 0.16) * 2.2, 0.35, 1.0);
  }

  // Human-like staggered race-start launch modulation over 2.6s (not full rocket-launch!)
  if (ai.startTimer >= ai.reactionDelay && ai.startTimer < ai.reactionDelay + 2.6) {
    const launchProgress = clamp((ai.startTimer - ai.reactionDelay) / 2.6, 0, 1);
    const wetLaunchScale = clamp(1.0 - wetness * 0.30, 0.66, 1.0);
    const lowStartScale = car.lowPowerStart ? 0.82 : 1.0;
    const smoothCurve = launchProgress * launchProgress * (3 - 2 * launchProgress);
    const launchCap = clamp((ai.launchMod * 0.56 + smoothCurve * 0.44) * wetLaunchScale * lowStartScale, 0.38, 1.0);
    rawThrottle = Math.min(rawThrottle, launchCap);
  }

  // Apply anti-ram & blue-flag modulation
  rawThrottle = Math.min(rawThrottle, antiRamThrottleCap) * blueFlagLift;
  rawBrake = Math.max(rawBrake, antiRamBrake);

  // === 7. Full 2026-27 ERS Tactics (CHRG / BAL / QUAL / OVTK, Boost, Super-Clip / Lift-Coast) ===
  const capMJ = Math.max(0.5, fin(regSpec?.batteryCapacityMJ, 4.0));
  const battMJ = clamp(fin(car.batteryMJ, capMJ * 0.75), 0, capMJ);
  const soc = battMJ / capMJ;
  const maxHarvLap =
    fin(regSpec?.maxHarvestPerLapMJ, 8.5) +
    (car.overtakeEligible ? fin(regSpec?.overtakeExtraHarvestMJ, 0.5) : 0);
  const harvLeft = Math.max(0, maxHarvLap - fin(car.lapHarvestMJ, 0));

  const lapLimit = Math.max(1, fin(raceState?.lapLimit, 5));
  const currentLap = Math.max(1, fin(car.lap, 1));
  const lapsRemaining = Math.max(0, lapLimit - currentLap);
  const isFinalLap = currentLap >= lapLimit;
  const chasingLeader = (car.position ?? 10) > 1 && (car.position ?? 10) <= 3 && fin(car.gapToLeader, 99) < 3.5;

  const inAeroZone = Boolean(currSample.activeAeroZone);
  const inLongStraight =
    inAeroZone && Math.abs(_laCurv[2]) < 0.0085 && Math.abs(_laCurv[3]) < 0.011;
  const approachingBigBrake = speed - minFutureCornerSpeed > 32.0 && harvLeft > 0.3;

  // Dynamic ERS mode switching driven by driver.ersIQ
  const chargeSocThresh = clamp(0.26 + (ai.ersIQ - 0.88) * 0.14, 0.24, 0.29);
  const bigBrakeSocThresh = clamp(0.42 + ai.ersIQ * 0.18, 0.48, 0.62);

  let desiredErs = ai.ersMode || 'BAL';
  const urgentCharge = soc < 0.20;
  const urgentOvertake = Boolean(car.overtakeEligible && inLongStraight && soc > 0.22 && !car.blueFlag);

  if (urgentOvertake) {
    desiredErs = 'OVTK';
  } else if (urgentCharge) {
    desiredErs = 'CHRG';
  } else if (ai.ersModeTimer <= 0) {
    if (isFinalLap && soc > 0.14) {
      desiredErs = 'QUAL';
    } else if (soc < chargeSocThresh || (approachingBigBrake && soc < bigBrakeSocThresh)) {
      desiredErs = 'CHRG';
    } else if (chasingLeader && soc > 0.30) {
      desiredErs = 'QUAL';
    } else if (lapsRemaining <= 1 && soc > 0.56) {
      desiredErs = 'QUAL';
    } else {
      desiredErs = 'BAL';
    }
    if (desiredErs !== ai.ersMode) {
      ai.ersMode = desiredErs;
      ai.ersModeTimer = 0.70;
    }
  }
  if (desiredErs !== ai.ersMode && (urgentCharge || urgentOvertake)) {
    ai.ersMode = desiredErs;
    ai.ersModeTimer = 0.55;
  }

  // Strategic Boost button on straight exits (batteryMJ > 0.7, hysteresis down to 0.48)
  const onStraightExit =
    !inPitLane &&
    Math.abs(k0) < 0.011 &&
    Math.abs(k35) < 0.012 &&
    Math.abs(k65) < 0.014 &&
    speed > 26 &&
    rawThrottle > 0.78 &&
    rawBrake < 0.05 &&
    distToHardBrake > 65;

  const attackingCar = closestAheadGap < 35 && !car.blueFlag;
  const defendingCar = closestBehindGap < 22 && !car.blueFlag;
  const boostTrigger = attackingCar || defendingCar || isFinalLap;
  const wetBoostOk = wetness < 0.74 || speed > 42;

  if (ai.boostActive) {
    if (!onStraightExit || battMJ <= 0.48 || !boostTrigger || !wetBoostOk) {
      ai.boostActive = false;
      ai.boostCooldown = 1.4;
    }
  } else if (
    ai.boostCooldown <= 0 &&
    onStraightExit &&
    battMJ > 0.7 &&
    boostTrigger &&
    wetBoostOk &&
    ai.startTimer > ai.reactionDelay + 6.5 &&
    !inStartProcedure
  ) {
    ai.boostActive = true;
  }

  // 2026-27 Super-Clipping & Lift-and-Coast management when SoC < 0.55 MJ on straights
  // Forces CHRG mode for visible rear super-clip LEDs, and gently lifts before heavy braking zones.
  if (
    !inPitLane &&
    !isFinalLap &&
    !ai.boostActive &&
    battMJ < 0.55 &&
    harvLeft > 0.12 &&
    speed > 56 &&
    Math.abs(k15) < 0.009 &&
    rawBrake < 0.02
  ) {
    if (!car.overtakeEligible) {
      ai.ersMode = 'CHRG';
    }
    // Lift-and-coast approaching heavy braking so rear harvest LED visibly flashes
    const coastDist = 110 + (ai.ersIQ - 0.80) * 140;
    if (distToHardBrake < coastDist && speed > minFutureCornerSpeed + 18) {
      rawThrottle = Math.min(rawThrottle, 0.32);
    } else if (battMJ < 0.36 && Math.abs(k65) < 0.008) {
      // Gentle trim keeps recharge positive while full-throttle CHRG triggers super-clipping
      rawThrottle = Math.min(rawThrottle, 0.94);
    }
  }

  // Smooth throttle & brake application
  const thrAlpha = 1.0 - Math.exp(-stepDt * 14.0);
  const brkAlpha = 1.0 - Math.exp(-stepDt * 18.0);
  ai.smoothedThrottle = clamp(ai.smoothedThrottle + (rawThrottle - ai.smoothedThrottle) * thrAlpha, 0, 1);
  ai.smoothedBrake = clamp(ai.smoothedBrake + (rawBrake - ai.smoothedBrake) * brkAlpha, 0, 1);
  if (ai.smoothedBrake > 0.06) {
    ai.smoothedThrottle = Math.min(ai.smoothedThrottle, 0.05);
  }

  // === 8. Active Aero / DRS (Real F1 rule: close only for hard braking, corner safety margin, or extreme wet > 0.72) ===
  const aeroTransitionSec = fin(regSpec?.aeroTransitionSec, 0.30);
  const aeroCloseLeadDist = speed * (aeroTransitionSec + 0.14);
  const hardBrakeCloseThresh = fin(CAR_CONSTANTS.drsHardBrakeCloseThreshold, 0.35);
  // Check that Straight Mode (reduced ClA = 1.55) still holds enough lateral grip through any gentle curve in zone
  const clAStraight = 1.55 * regDfScale * teamAeroEff * (1.0 - 0.18 * dirtyAir);
  const xModeDfN = 0.5 * rho * clAStraight * speed * speed;
  const xModeMaxLatAccel = (muLat * (mass * g + xModeDfN)) / Math.max(400, mass);
  const maxZoneCurv = Math.max(Math.abs(k0), Math.abs(k15), Math.abs(k35));
  const reqLatAccel = speed * speed * maxZoneCurv;
  const xModeGripSafe = reqLatAccel < xModeMaxLatAccel * 0.80;
  // Never close on tiny steering kinks; only protect against major slides or unsafe curves
  const cornerSafeForAero =
    maxZoneCurv < 0.008 && xModeGripSafe && Math.abs(yawErr) < 0.38 && Math.abs(slipAngle) < 0.24;
  const dryEnoughForAero = wetness <= 0.72;
  const notHardBrakingSoon =
    ai.smoothedBrake < hardBrakeCloseThresh &&
    rawBrake < hardBrakeCloseThresh &&
    distToHardBrake > aeroCloseLeadDist;

  const requestAero = Boolean(
    !inPitLane &&
    inAeroZone &&
    dryEnoughForAero &&
    cornerSafeForAero &&
    notHardBrakingSoon
  );
  ai.aeroOpenLatch = requestAero;

  // === 9. Pit Stop Strategy (Weather Switches, Wear & Mandatory 1-Stop Rule) ===
  let wantPit = false;
  let pitCompound = null;

  // Plan organic mandatory pit lap spread across [floor(lapLimit * 0.35), lapLimit - 1]
  if (lapLimit >= 2) {
    const minPitLap = Math.max(1, Math.floor(lapLimit * 0.35));
    const maxPitLap = Math.max(minPitLap, lapLimit - 1);
    const winFrac = Number.isFinite(ai.pitWindowFrac) ? ai.pitWindowFrac : 0.5;
    ai.pitLap = clamp(
      minPitLap + Math.floor(winFrac * (maxPitLap - minPitLap + 1)),
      minPitLap,
      maxPitLap
    );
  } else {
    ai.pitLap = null;
  }

  if (!inPitLane && pitState === 'NONE' && ai.pitExitCooldown <= 0) {
    const currComp = car.tyreCompound || 'MEDIUM';
    const onWet = isWetCompound(currComp);
    let desiredComp = null;

    if (!onWet) {
      if (wetness > FULL_WET_ON_WETNESS) {
        desiredComp = 'WET';
      } else if (wetness > INTER_ON_WETNESS) {
        desiredComp = 'INTER';
      }
    } else {
      if (wetness < DRY_TYRE_WETNESS) {
        desiredComp = chooseDryCompoundForRemaining(lapsRemaining, wetness);
      } else if (currComp === 'INTER' && wetness > 0.72 && lapsRemaining >= 1) {
        desiredComp = 'WET';
      } else if (currComp === 'WET' && wetness < 0.38 && lapsRemaining >= 1) {
        desiredComp = 'INTER';
      }
    }

    const isRaceSession = (raceState?.sessionMode || 'RACE') === 'RACE';
    const mandatoryStopDue =
      isRaceSession &&
      !car.mandatoryPitDone &&
      ai.pitLap !== null &&
      currentLap >= ai.pitLap &&
      currentLap < lapLimit &&
      (currentLap > 1 || s >= track.length * 0.30);

    if (desiredComp && (currentLap > 1 || s >= track.length * 0.30) && (lapsRemaining >= 1 || (!onWet && wetness > 0.40))) {
      wantPit = true;
      pitCompound = desiredComp;
    } else if (avgWear > PIT_WEAR_THRESHOLD && lapsRemaining >= 1) {
      wantPit = true;
      if (wetness > FULL_WET_ON_WETNESS) pitCompound = 'WET';
      else if (wetness > INTER_ON_WETNESS) pitCompound = 'INTER';
      else if (!car.mandatoryPitDone) pitCompound = pickDifferentDryCompound(currComp, lapsRemaining);
      else pitCompound = chooseDryCompoundForRemaining(lapsRemaining, wetness);
    } else if (mandatoryStopDue) {
      wantPit = true;
      if (wetness > FULL_WET_ON_WETNESS) pitCompound = 'WET';
      else if (wetness > INTER_ON_WETNESS) pitCompound = 'INTER';
      else pitCompound = pickDifferentDryCompound(currComp, lapsRemaining);
    } else if (car.pitRequested && car.nextPitCompound) {
      wantPit = true;
      pitCompound = car.nextPitCompound;
    }

    ai.pitRequestedLatch = wantPit;
    ai.pitTargetCompound = pitCompound;
  }

  const ersModeOut = ai.ersMode || 'BAL';
  const deployMode = mapDeployMode(ersModeOut, soc, Boolean(ai.boostActive), isFinalLap, chasingLeader);

  return {
    throttle: clamp(fin(ai.smoothedThrottle, 0), 0, 1),
    brake: clamp(fin(ai.smoothedBrake, 0), 0, 1),
    steer: clamp(fin(ai.smoothedSteer, 0), -1, 1),
    boost: Boolean(ai.boostActive),
    requestAero,
    ersMode: ersModeOut,
    deployMode,
    aeroMode: 'AUTO',
    engineBrake,
    assistMode,
    wantPit,
    pitCompound,
    pitLimiter,
  };
}
