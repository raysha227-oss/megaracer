/**
 * FIA 2026-2027 Formula 1 Simulation — Core Vehicle Dynamics, Damage & Collision Engine
 * Pure, zero-dependency ES module safe for both modern browsers and headless Node.js.
 *
 * Implements:
 * - Exact curvilinear track coupling (s, d, yawErr) with curvature denominator clamping
 * - Conservative 4-corner dynamic load transfer (no phantom floor-clamp vertical load)
 * - Combined-slip Pacejka tyre integration via tyres.js (exact mu probe, zero double-count)
 * - 3-mode ABS/TC/spinAssist (NOOB / INTERMEDIATE / PRO) with hard slip-ratio clamping
 * - Realistic SURFACE_PHYSICS (kerb speed preserved, grass slips, gravel v^2 sink + 1st-gear escape)
 * - 2026-27 all-auto Power Unit & traction-aware launchMult trait via powerunit.js
 * - Active aero (MANUAL / AUTO) & slipstream/dirty-air traffic coupling via aero.js
 * - Lightweight car damage (wingDamage, floorDamage) & rejoin-ghost collision safety
 */

import {
  CAR_CONSTANTS,
  REG_SPECS,
  TEAMS_2026,
  TYRE_COMPOUNDS,
  ERS_MODES,
  ASSIST_MODES,
  AERO_MODES,
  DEPLOY_MODES,
  SURFACE_PHYSICS,
  WET_THRESHOLDS,
} from './constants.js';
import { sampleTrack, getGapDistance } from './tracks.js';
import { initPowerUnitState, stepPowerUnit } from './powerunit.js';
import { createTyreSet, computeCornerGrip, stepTyres } from './tyres.js';
import { stepActiveAero, computeTrafficAero } from './aero.js';

// Pre-allocated scratch structs to avoid per-frame GC allocations at 120 Hz.
const _puInput = {
  throttle: 0,
  brake: 0,
  wetness: 0,
  inWet: false,
  inLights: false,
  isAccelZone: false,
  speed: 0,
  brakeTorqueDemandN: 0,
  shiftUp: false,
  shiftDown: false,
  manualGear: undefined,
};

const _cOut = { fx: 0, fy: 0 };

// Per-wheel surface viscous drag (1/s) layered on top of SURFACE_PHYSICS rrMult.
// Gravel additionally applies velocity^2 pebble-sink drag in the force loop so fast
// entries bog down dramatically while 1st gear always retains torque to crawl back.
const _surfaceViscousDrag = {
  ASPHALT: 0.0,
  PIT: 0.0,
  KERB: 0.0,
  RUNOFF: 0.001,
  GRASS: 0.012,
  GRAVEL: 0.042,
};

// Target effective grip & rolling-drag overrides (without modifying constants.js).
// Grass stays slippery (~0.58) with moderate drag so cars can always rejoin asphalt even in rain.
// Gravel stays heavy (~0.30) with strong bogging drag so deep stalls beach cleanly.
const TARGET_SURFACE_GRIP = {
  GRASS: 0.58,
  GRAVEL: 0.30,
};
const TARGET_SURFACE_RR_MULT = {
  GRASS: 2.05,
  GRAVEL: 5.80,
};

// Straight-line deadband (rad) & gravel sink parameters
const STRAIGHT_LINE_STABLE_RAD = 0.04;
const GRAVEL_LOW_SPEED_MS = 35 / 3.6; // 9.722 m/s (35 km/h)
const GRAVEL_SINK_FACTOR = 0.70;

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function safeNum(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}

function wrapAngle(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function wrapS(s, length) {
  if (!Number.isFinite(length) || length <= 0) return 0;
  let r = s % length;
  if (r < 0) r += length;
  return r;
}

function parseKerbWidth(val) {
  if (typeof val === 'boolean') return val ? 1.2 : 0;
  const n = safeNum(val, 0);
  return n > 0 ? Math.min(2.5, n) : 0;
}

function getSurfaceRRMult(surface) {
  if (surface && TARGET_SURFACE_RR_MULT[surface] !== undefined) {
    return TARGET_SURFACE_RR_MULT[surface];
  }
  const sp = SURFACE_PHYSICS[surface];
  return sp ? sp.rrMult : 1.0;
}

function getSurfaceGripScale(surface) {
  const target = surface && TARGET_SURFACE_GRIP[surface];
  if (target === undefined) return 1.0;
  const base = SURFACE_PHYSICS[surface]?.grip || target;
  return base > 0 ? target / base : 1.0;
}

function classifyOffEdge(absDistFromCenter, halfRoad, kerbW, runoffSurface) {
  if (absDistFromCenter <= halfRoad) return 'ASPHALT';
  if (kerbW > 0 && absDistFromCenter <= halfRoad + kerbW) return 'KERB';
  if (runoffSurface === 'GRAVEL' || runoffSurface === 'GRASS' || runoffSurface === 'RUNOFF') {
    return runoffSurface;
  }
  return 'RUNOFF';
}

function computeAvgTyreStats(tyres) {
  if (!tyres || !tyres.fl) {
    return { avgTemp: 85, avgWear: 0, cliff: false };
  }
  const avgTemp = (tyres.fl.temp + tyres.fr.temp + tyres.rl.temp + tyres.rr.temp) * 0.25;
  const avgWear = (tyres.fl.wear + tyres.fr.wear + tyres.rl.wear + tyres.rr.wear) * 0.25;
  const maxWear = Math.max(tyres.fl.wear, tyres.fr.wear, tyres.rl.wear, tyres.rr.wear);
  return {
    avgTemp: safeNum(avgTemp, 85),
    avgWear: safeNum(avgWear, 0),
    cliff: maxWear >= 0.70,
  };
}

/**
 * Evaluate a single tyre corner using tyres.js exact mu probe & combined-slip model.
 * Zero double-count: tyre width balance (375mm/280mm) lives solely in tyres.js.
 * Writes directly into `_cOut` to avoid per-frame allocations.
 */
function evalCornerInto(
  corner,
  compoundArg,
  loadN,
  fxDemand,
  slipAngleRad,
  wetness,
  surface,
  brakeNorm,
  vxCar,
  assist,
  brakeStab,
  launchGripScale,
  cornerTraitMult = 1.0,
) {
  const safeLoad = Math.max(0, safeNum(loadN, 0));
  if (safeLoad <= 1e-3) {
    _cOut.fx = 0;
    _cOut.fy = 0;
    if (corner) {
      corner.load = 0;
      corner.slip = 0;
      corner.lockup = 0;
    }
    return;
  }

  // Query tyres.js exact effective mu (includes load factor, thermal window, wear cliff,
  // flat-spot, Hill wetness curve, and base surface grip) at zero slip.
  const muProbe = computeCornerGrip(corner, compoundArg, safeLoad, 0, 0, wetness, surface);
  const surfGripScale = getSurfaceGripScale(surface);
  const exactMu = Math.max(0.08, safeNum(muProbe?.mu, 1.0) * surfGripScale);
  const capApprox = Math.max(120, safeLoad * exactMu * (fxDemand > 0 ? launchGripScale : 1.0));
  const demandRatio = fxDemand / capApprox;
  const absDemand = Math.abs(demandRatio);

  const absStrength = clamp(safeNum(assist?.absStrength, 0.54), 0, 1);
  const tcStrength = clamp(safeNum(assist?.tcStrength, 0.52), 0, 1);
  const maxLockSlip = clamp(safeNum(assist?.maxLockupSlip, 0.34), 0.10, 1.0);
  const maxSpinSlip = clamp(safeNum(assist?.maxWheelspinRatio, 0.36), 0.11, 1.0);

  // Align quasi-static peak longitudinal slip with tyres.js BASE_PEAK_SLIP_RATIO (0.095).
  let slipRatio;
  if (absDemand <= 0.92) {
    slipRatio = demandRatio * 0.095;
  } else if (demandRatio < 0) {
    // Braking lockup modulated by 3-mode ABS with hard clamp to maxLockupSlip.
    const lockSensitivity = 0.65 / clamp(brakeStab, 0.85, 1.15);
    const rawNegSlip = clamp(0.092 + (-demandRatio - 0.92) * lockSensitivity, 0.092, 0.72);
    if (absStrength > 0) {
      const target = Math.min(rawNegSlip, maxLockSlip);
      const blended = rawNegSlip + (target - rawNegSlip) * absStrength;
      slipRatio = -Math.min(maxLockSlip, blended);
    } else {
      slipRatio = -rawNegSlip;
    }
  } else {
    // Acceleration wheelspin modulated by 3-mode TC with hard clamp to maxWheelspinRatio.
    const rawPosSlip = clamp(0.092 + (demandRatio - 0.92) * 0.38, 0.092, 0.68);
    if (tcStrength > 0) {
      const target = Math.min(rawPosSlip, maxSpinSlip);
      const blended = rawPosSlip + (target - rawPosSlip) * tcStrength;
      slipRatio = Math.min(maxSpinSlip, blended);
    } else {
      slipRatio = rawPosSlip;
    }
  }

  // Smooth cornering stiffness near rest prevents jitter while parked/launching.
  const speedScale = clamp(Math.abs(vxCar) / 1.5, 0.12, 1.0);
  const effSlipAngle = slipAngleRad * speedScale;

  const grip = computeCornerGrip(
    corner,
    compoundArg,
    safeLoad,
    slipRatio,
    effSlipAngle,
    wetness,
    surface,
  );

  const gripFxScale = (fxDemand > 0 ? launchGripScale : 1.0) * surfGripScale;
  const gripFxCap = Math.max(0, Math.abs(safeNum(grip?.fxN, 0)) * gripFxScale);
  if (Math.abs(fxDemand) <= gripFxCap) {
    _cOut.fx = fxDemand;
  } else {
    _cOut.fx = Math.sign(fxDemand) * gripFxCap;
  }

  const gripFyMag = Math.abs(safeNum(grip?.fyN, 0)) * surfGripScale * cornerTraitMult;
  _cOut.fy = effSlipAngle === 0 ? 0 : -Math.sign(effSlipAngle) * gripFyMag;

  if (corner) {
    corner.load = safeLoad;
    const excessLongSlip = Math.max(0, Math.abs(slipRatio) - 0.085);
    corner.slip = clamp(Math.hypot(excessLongSlip / 0.22, effSlipAngle / 0.16), 0, 1.6);
    const isLock = brakeNorm > 0.12 && vxCar > 4.0 && slipRatio < -0.19;
    corner.lockup = isLock ? clamp((-slipRatio - 0.19) / 0.45, 0, 1) : 0;
  }
}

/**
 * Create a full car state object matching the ARCHITECTURE.md schema.
 * @param {Object} [config={}]
 * @returns {Object} car
 */
export function createCarState(config = {}) {
  const index = safeNum(config.index, 0) | 0;
  const team = config.team || TEAMS_2026[index % TEAMS_2026.length] || TEAMS_2026[0];
  const driver = config.driver || (team.drivers ? team.drivers[index % team.drivers.length] : null);
  const id = config.id ?? (driver?.code ? `${driver.code}_${index}` : `car_${index}`);
  const tyreCompound = TYRE_COMPOUNDS[config.tyreCompound] ? config.tyreCompound : 'SOFT';
  const ersMode = ERS_MODES[config.ersMode] ? config.ersMode : 'BAL';
  const deployMode = DEPLOY_MODES[config.deployMode] ? config.deployMode : 'HIGH';
  const assistMode = ASSIST_MODES[config.assistMode] ? config.assistMode : 'INTERMEDIATE';
  const aeroMode = AERO_MODES[config.aeroMode] ? config.aeroMode : 'MANUAL';
  const regSpec = config.regSpec || REG_SPECS.EARLY_2026;

  const s0 = safeNum(config.s, 0);
  const vx0 = safeNum(config.vx, 0);
  const vy0 = safeNum(config.vy, 0);
  const tyres = createTyreSet(tyreCompound);
  const tyreStats = computeAvgTyreStats(tyres);

  const car = {
    id,
    index,
    isPlayer: Boolean(config.isPlayer),
    team,
    driver,
    minWeightKg: safeNum(regSpec.minWeightKg, 768),

    // Curvilinear Kinematics
    s: s0,
    prevS: s0,
    d: safeNum(config.d, 0),
    yawErr: safeNum(config.yawErr, 0),
    vx: vx0,
    vy: vy0,
    yawRate: safeNum(config.yawRate, 0),
    speed: Math.hypot(vx0, vy0),
    ax: 0,
    ay: 0,
    roll: 0,
    pitch: 0,
    heave: 0,
    elevation: safeNum(config.elevation, 0),
    steerInput: 0,
    steerAngle: 0,
    steerWheelDeg: 0,
    throttle: 0,
    brake: 0,

    // Power Unit & 2026-27 ERS
    gear: clamp(safeNum(config.gear, 1) | 0, 0, 8),
    rpm: CAR_CONSTANTS.iceIdleRpm,
    shiftTimer: 0,
    fuelKg: clamp(safeNum(config.fuelKg, CAR_CONSTANTS.maxFuelKg), 0, CAR_CONSTANTS.maxFuelKg),
    ersMode,
    deployMode,
    assistMode,
    boostActive: false,
    overtakeEligible: Boolean(config.overtakeEligible),
    overtakeActive: false,
    batteryMJ: regSpec.batteryCapacityMJ * 0.85,
    lapHarvestMJ: 0,
    lapDeployMJ: 0,
    totalHarvestMJ: 0,
    totalDeployMJ: 0,
    iceKW: 0,
    mgukKW: 0,
    turboSpool: 0.25,
    superClipping: false,
    brakingRegen: false,
    liftRegen: false,
    isDerating: false,
    lowPowerStart: false,
    rearLightMode: 'OFF',
    ersState: 'NEUTRAL',
    ersFlowKW: 0,
    puWarning: false,
    failureCode: '',
    pedals: { throttle: 0, brake: 0 },

    // Active Aero
    aeroMode,
    aeroRequested: Boolean(config.aeroRequested),
    aeroOpen: clamp(safeNum(config.aeroOpen, 0), 0, 1),
    inAeroZone: false,
    aeroForceCloseReason: '',
    slipstreamFactor: 0,
    dirtyAirFactor: 0,
    downforceN: 0,
    dragN: 0,
    frontDownforceN: 0,
    rearDownforceN: 0,

    // Tyres, Brakes & Setup
    tyreCompound,
    tyres,
    avgTyreTemp: tyreStats.avgTemp,
    avgTyreWear: tyreStats.avgWear,
    tyreCliff: tyreStats.cliff,
    brakeTempF: 320,
    brakeTempR: 290,
    brakeBias: clamp(
      safeNum(config.brakeBias, CAR_CONSTANTS.defaultBrakeBias),
      CAR_CONSTANTS.minBrakeBias,
      CAR_CONSTANTS.maxBrakeBias,
    ),
    diffLock: clamp(
      safeNum(config.diffLock, CAR_CONSTANTS.defaultDiffLock),
      CAR_CONSTANTS.minDiffLock,
      CAR_CONSTANTS.maxDiffLock,
    ),
    engineBrake: clamp(
      Math.round(safeNum(config.engineBrake, CAR_CONSTANTS.defaultEngineBrake)),
      CAR_CONSTANTS.minEngineBrake,
      CAR_CONSTANTS.maxEngineBrake,
    ),

    // Lightweight Damage ([0..1]) & Reliability / DNF state
    wingDamage: 0,
    floorDamage: 0,
    engineStress: 0,
    gravelStuckTimer: 0,
    puncture: false,
    punctureCorner: '',
    dnf: false,
    dnfReason: '',

    // Surface & Track Status
    surface: 'ASPHALT',
    offTrackWheels: 0,
    hitWall: false,
    isSpinning: false,
    ghostTimer: 0,
    kerbRumble: 0,
    inPitLane: Boolean(config.inPitLane),
    pitAutoDrive: false,
    pitLimiter: Boolean(config.pitLimiter),
    pitRequested: Boolean(config.pitRequested),
    pitTurnInDeltaSec: 0,
    pitEntryFeedback: '',
    nextPitCompound: TYRE_COMPOUNDS[config.nextPitCompound] ? config.nextPitCompound : 'MEDIUM',
    pitState: 'NONE',
    pitTimer: 0,

    // Timing & FIA Sporting (totalDistance maintained solely by rules.js)
    lap: safeNum(config.lap, 1) | 0,
    maxLapReached: safeNum(config.maxLapReached, 1) | 0,
    totalDistance: 0,
    raceTime: 0,
    lapStartTime: 0,
    lastLapTime: null,
    bestLapTime: null,
    qualiBestTime: null,
    lastSectors: [null, null, null],
    bestSectors: [null, null, null],
    sectorColors: ['', '', ''],
    sectorTimes: [null, null, null],
    currentSector: 0,
    sectorStartTimes: [0, 0, 0],
    autopilotActive: false,
    lapUsedAutopilot: false,
    lapInvalidated: false,
    fakePit: false,
    position: safeNum(config.position, index + 1) | 0,
    gapToLeader: 0,
    intervalAhead: 0,
    distAheadM: 999,
    warnings: 0,
    penaltySec: 0,
    blueFlag: false,
    jumpStart: false,
    finished: false,
    finishTime: null,

    // AI State
    ai: {
      targetLane: 0,
      laneTimer: 0,
      overtakeCooldown: 0,
      pitLap: 0,
      aggressionSeed: safeNum(driver?.aggression, 0.75),
      cornerBrakeBias: 1.0,
      errorTimer: 0,
      errorOffset: 0,
      ...(config.ai || {}),
    },

    // Visual VFX
    sparkTimer: 0,
    smokeLevel: 0,
    sprayLevel: 0,
  };

  initPowerUnitState(car, regSpec);
  // Preserve explicit config overrides that initPowerUnitState resets.
  if (config.ersMode && ERS_MODES[config.ersMode]) {
    car.ersMode = config.ersMode;
  }
  if (config.deployMode && DEPLOY_MODES[config.deployMode]) {
    car.deployMode = config.deployMode;
  }
  if (config.overtakeEligible !== undefined) {
    car.overtakeEligible = Boolean(config.overtakeEligible);
  }
  if (Number.isInteger(config.gear)) {
    car.gear = clamp(config.gear, 0, 8);
  }

  return car;
}

/**
 * Clean recovery reset (R key) placing the car squarely on the track centerline
 * with a 3-second collision ghost timer so nearby traffic passes through safely.
 * @param {Object} car
 * @param {Object} track
 */
export function resetCarToTrack(car, track) {
  if (!car) return;
  const curSpeed = Math.hypot(safeNum(car.vx, 0), safeNum(car.vy, 0));
  const safeSpeed = curSpeed > 1.0 ? Math.min(curSpeed, 18.0) : 0.0;

  car.d = 0;
  car.yawErr = 0;
  car.vy = 0;
  car.yawRate = 0;
  car.vx = safeSpeed;
  car.speed = safeSpeed;
  car.ax = 0;
  car.ay = 0;
  car.steerInput = 0;
  car.steerAngle = 0;
  car.steerWheelDeg = 0;
  car.roll = 0;
  car.pitch = 0;
  car.ghostTimer = 3.0;
  car.gravelStuckTimer = 0;
  car.isSpinning = false;
  car.hitWall = false;
  car.reversing = false;
  car.surface = 'ASPHALT';
  car.offTrackWheels = 0;
  car.kerbRumble = 0;
  car.smokeLevel = 0;
  car.sparkTimer = 0;
  car.impactShake = 0;

  if (car.inPitLane && car.pitState !== 'STOPPING') {
    car.inPitLane = false;
    car.pitAutoDrive = false;
    car.pitLimiter = false;
  }

  if (track && Number.isFinite(track.length) && track.length > 0) {
    car.s = wrapS(safeNum(car.s, 0), track.length);
    const sample = sampleTrack(track, car.s);
    if (sample) {
      car.elevation = safeNum(sample.y, car.elevation);
    }
  }
}

/**
 * Step a single car's physics forward by `dt` seconds.
 * Automatically sub-steps if dt > 0.0086s to guarantee stability in headless/low-FPS runs.
 * @param {Object} car
 * @param {number} dt
 * @param {Object} track
 * @param {Object} regSpec
 * @param {Array<Object>} allCars
 * @param {number} wetness
 * @param {Object} controls
 */
export function stepCarPhysics(car, dt, track, regSpec, allCars, wetness = 0, controls = {}) {
  if (!car || !track || !Number.isFinite(track.length) || track.length <= 0) return;

  const spec = regSpec || REG_SPECS.EARLY_2026;
  const totalDt = clamp(safeNum(dt, 0), 0, 0.05);
  if (totalDt <= 0) return;

  const wet = clamp(safeNum(wetness, 0), 0, 1);
  const ctrl = controls || {};
  car.minWeightKg = safeNum(spec.minWeightKg, 768);

  // Record prevS once per stepCarPhysics call so race director reliably sees S/F & sector crossings.
  car.prevS = car.s;
  car.hitWall = false;

  // Handle driver control inputs.
  if (ctrl.toggleAero) {
    car.aeroRequested = !car.aeroRequested;
  } else if (typeof ctrl.requestAero === 'boolean') {
    car.aeroRequested = ctrl.requestAero;
  }

  if (typeof ctrl.pitLimiter === 'boolean') {
    car.pitLimiter = ctrl.pitLimiter;
  }
  if (ctrl.aeroMode && AERO_MODES[ctrl.aeroMode]) {
    car.aeroMode = ctrl.aeroMode;
  }
  if (ctrl.assistMode && ASSIST_MODES[ctrl.assistMode]) {
    car.assistMode = ctrl.assistMode;
  }
  if (ctrl.deployMode && DEPLOY_MODES[ctrl.deployMode]) {
    car.deployMode = ctrl.deployMode;
  }

  const rawThrottle = clamp(safeNum(ctrl.throttle, 0), 0, 1);
  const rawBrake = clamp(safeNum(ctrl.brake, 0), 0, 1);
  const targetSteer = clamp(safeNum(ctrl.steer, 0), -1, 1);
  const inLights = Boolean(ctrl.inLights);

  // Decay collision ghost timer after track recovery reset
  car.ghostTimer = Math.max(0, safeNum(car.ghostTimer, 0) - totalDt);

  if (!car.pedals) {
    car.pedals = { throttle: 0, brake: 0 };
  }

  car.boostActive = Boolean(ctrl.boost);
  car.throttle = rawThrottle;
  car.brake = rawBrake;

  // Retired / DNF car: cut engine, hold brakes, roll safely to a halt.
  if (car.dnf) {
    car.throttle = 0;
    car.brake = 1;
    car.pedals.throttle = 0;
    car.pedals.brake = 1;
    car.boostActive = false;
    car.aeroRequested = false;
    car.pitAutoDrive = false;
    car.ersState = 'NEUTRAL';
    car.ersFlowKW = 0;
    car.failureCode = car.dnfReason === 'POWER UNIT' ? 'ENGINE_FAIL' : (car.failureCode || '');
    car.puWarning = car.failureCode === 'ENGINE_FAIL';
    car.aeroOpen = Math.max(0, (car.aeroOpen || 0) - totalDt * 2.5);
    car.vx *= Math.exp(-3.2 * totalDt);
    car.vy *= Math.exp(-4.5 * totalDt);
    car.yawRate *= Math.exp(-5.0 * totalDt);
    car.speed = Math.hypot(car.vx, car.vy);
    car.ax = 0;
    car.ay = 0;
    car.isSpinning = false;
    car.sparkTimer = Math.max(0, car.sparkTimer - totalDt);
    car.smokeLevel = car.dnfReason === 'POWER UNIT'
      ? Math.min(1, car.smokeLevel + totalDt * 1.4)
      : car.smokeLevel * Math.exp(-2.5 * totalDt);
    car.sprayLevel *= Math.exp(-8 * totalDt);
    return;
  }

  // Stationary pit box service state.
  if (car.pitState === 'STOPPING') {
    car.inPitLane = true;
    car.pitAutoDrive = true;
    car.pitLimiter = true;
    car.vx = 0;
    car.vy = 0;
    car.speed = 0;
    car.yawRate = 0;
    car.ax = 0;
    car.ay = 0;
    car.steerInput = 0;
    car.steerAngle = 0;
    car.steerWheelDeg = 0;
    car.throttle = 0;
    car.brake = 1;
    car.pedals.throttle = 0;
    car.pedals.brake = 1;
    car.surface = 'PIT';
    car.offTrackWheels = 0;
    car.isSpinning = false;
    car.kerbRumble = 0;
    car.sparkTimer = Math.max(0, car.sparkTimer - totalDt);
    car.smokeLevel *= Math.exp(-8 * totalDt);
    car.sprayLevel *= Math.exp(-10 * totalDt);
    car.brakeTempF = Math.max(60, car.brakeTempF - (car.brakeTempF - 28) * Math.min(1, 0.06 * totalDt));
    car.brakeTempR = Math.max(60, car.brakeTempR - (car.brakeTempR - 28) * Math.min(1, 0.06 * totalDt));

    const pitSample = sampleTrack(track, car.s);
    car.elevation = safeNum(pitSample?.y, car.elevation);
    stepActiveAero(car, totalDt, spec, pitSample, wet);

    _puInput.throttle = 0;
    _puInput.brake = 1;
    _puInput.wetness = wet;
    _puInput.inWet = wet > WET_THRESHOLDS.wetDeployCap;
    _puInput.inLights = inLights;
    _puInput.isAccelZone = false;
    _puInput.speed = 0;
    _puInput.brakeTorqueDemandN = 0;
    _puInput.shiftUp = false;
    _puInput.shiftDown = false;
    _puInput.manualGear = undefined;
    stepPowerUnit(car, totalDt, spec, _puInput);
    car.ersState = 'NEUTRAL';
    car.ersFlowKW = 0;
    stepTyres(car, totalDt, wet, 'PIT', 0, 0, 1, 0, 0);
    return;
  }

  // Smooth steering rack response: progressive for keyboard taps, instant for fine mouse adjustments.
  const initSpeedKmh = Math.abs(car.vx) * 3.6;
  const returning =
    Math.abs(targetSteer) < Math.abs(car.steerInput) ||
    (targetSteer !== 0 && Math.sign(targetSteer) !== Math.sign(car.steerInput));
  const deltaSteer = targetSteer - car.steerInput;
  const maxSteerRate = returning
    ? 12.5
    : (Math.abs(deltaSteer) < 0.12
      ? 12.5
      : (initSpeedKmh > 180 ? 5.2 : (initSpeedKmh > 90 ? 7.2 : 9.4)));
  const maxSteerStep = maxSteerRate * totalDt;
  car.steerInput = clamp(car.steerInput + clamp(deltaSteer, -maxSteerStep, maxSteerStep), -1, 1);

  // Speed-sensitive max steering lock envelope (matches ai.js compensation curve verbatim).
  const steerLockScale = 0.22 + 0.78 / (1 + Math.pow(Math.max(0, initSpeedKmh) / 115, 1.75));
  car.steerAngle = car.steerInput * CAR_CONSTANTS.maxSteerAngleRad * steerLockScale;
  car.steerWheelDeg = car.steerInput * CAR_CONSTANTS.steerWheelMaxDeg;

  // Update traffic aero once per outer step (slipstream tow & dirty air washout).
  if (allCars && allCars.length > 1) {
    computeTrafficAero(car, allCars, track);
  } else {
    car.slipstreamFactor = 0;
    car.dirtyAirFactor = 0;
  }

  const compoundObj = TYRE_COMPOUNDS[car.tyreCompound] || TYRE_COMPOUNDS.MEDIUM;
  const compoundArg = compoundObj;

  // Chassis geometry constants (FIA 2026: 3.40m wheelbase, 1.90m width, 46/54 weight dist).
  const L = CAR_CONSTANTS.wheelbaseM;
  const lf = L * (1 - CAR_CONSTANTS.frontWeightDist); // 1.836 m CG -> front axle
  const lr = L * CAR_CONSTANTS.frontWeightDist;       // 1.564 m CG -> rear axle
  const halfTF = CAR_CONSTANTS.trackFrontM * 0.5;     // 0.78 m
  const halfTR = CAR_CONSTANTS.trackRearM * 0.5;      // 0.76 m
  const halfCarW = CAR_CONSTANTS.widthM * 0.5;        // 0.95 m
  const g = CAR_CONSTANTS.gravity;
  const cgH = CAR_CONSTANTS.cgHeightM;

  const brakeBias = clamp(car.brakeBias, CAR_CONSTANTS.minBrakeBias, CAR_CONSTANTS.maxBrakeBias);
  const diffLock = clamp(car.diffLock, CAR_CONSTANTS.minDiffLock, CAR_CONSTANTS.maxDiffLock);
  const assist = ASSIST_MODES[car.assistMode] || ASSIST_MODES.INTERMEDIATE;
  const teamTraits = car.team?.traits;
  const weightPenaltyKg = Math.max(0, safeNum(teamTraits?.weightPenaltyKg, 0));
  const brakeStab = clamp(safeNum(teamTraits?.brakeStability, 1.0), 0.85, 1.15);
  const launchMult = clamp(safeNum(teamTraits?.launchMult, 1.0), 0.75, 1.25);

  const wingDmg = clamp(safeNum(car.wingDamage, 0), 0, 1);
  const floorDmg = clamp(safeNum(car.floorDamage, 0), 0, 1);

  // Sub-step if dt exceeds 1/115s so integration remains rock-solid.
  const subSteps = totalDt > 0.0086 ? Math.min(6, Math.ceil(totalDt / 0.00833)) : 1;
  const subDt = totalDt / subSteps;

  let accumDistM = 0;
  let lastFrontBrake = 0;
  let lastRearHydBrake = 0;
  let lastEffectiveThrottle = rawThrottle;
  let lastEffectiveBrake = rawBrake;
  let anyKerb = false;
  let maxGravelCount = 0;
  let maxLockup = 0;
  let maxRearSlip = 0;
  let isTunnel = false;

  for (let stepIdx = 0; stepIdx < subSteps; stepIdx++) {
    const sample = sampleTrack(track, car.s);
    if (!sample) break;

    const k = safeNum(sample.curvature, 0);
    const slope = clamp(safeNum(sample.slope, 0), -0.35, 0.35);
    const banking = clamp(safeNum(sample.banking, 0), -0.45, 0.45);
    const halfRoad = Math.max(3.5, safeNum(sample.roadWidth, 12) * 0.5);
    const kerbLW = parseKerbWidth(sample.kerbLeft);
    const kerbRW = parseKerbWidth(sample.kerbRight);
    const runoffL = Math.max(0.5, safeNum(sample.runoffLeft, 4.0));
    const runoffR = Math.max(0.5, safeNum(sample.runoffRight, 4.0));
    const surfLeft = sample.surfaceLeft || 'RUNOFF';
    const surfRight = sample.surfaceRight || 'RUNOFF';
    isTunnel = Boolean(sample.isTunnel);

    car.elevation = safeNum(sample.y, car.elevation);

    // Pit limiter & auto-drive enforcement (strictly inside physical pit lane).
    const pitSideSign = String(track?.pitLane?.side || 'RIGHT').toUpperCase() === 'LEFT' ? -1 : 1;
    const pitLimit = safeNum(track?.pitLane?.speedLimitMs, CAR_CONSTANTS.pitSpeedLimitMs);
    if (car.inPitLane) {
      car.pitLimiter = true;
      car.pitAutoDrive = true;
    } else {
      car.pitAutoDrive = false;
      car.pitLimiter = false;
    }
    const limiterOn = car.pitLimiter || car.inPitLane;

    let effectiveThrottle = car.fuelKg > 0.001 ? rawThrottle : 0;
    let effectiveBrake = rawBrake;

    // Reverse gear engagement: holding brake (S / ArrowDown) with throttle released below 1.5 m/s
    // smoothly decelerates to rest then backs up to -9.0 m/s so cars can always un-pin from walls.
    // Guarded against LIGHTS start hold, pit lane, and dual-pedal staging (rawThrottle >= 0.08).
    const wantReverse =
      !inLights &&
      !car.inPitLane &&
      !car.dnf &&
      rawBrake > 0.15 &&
      rawThrottle < 0.08 &&
      car.vx < 1.5 &&
      car.fuelKg > 0.001;
    const isReversing = wantReverse && car.vx <= 0.35;
    car.reversing = isReversing;

    if (isReversing) {
      effectiveThrottle = 0;
      effectiveBrake = 0;
    } else if (car.pitAutoDrive) {
      // Smooth automatic pit-lane cruise at legal speed limit (no manual pit limiter button needed!)
      const pitCruise = Math.max(8.0, pitLimit - 0.35);
      if (car.vx > pitLimit + 0.20) {
        effectiveThrottle = 0;
        effectiveBrake = clamp((car.vx - pitLimit) * 0.40, 0.12, 0.78);
      } else if (car.vx < pitCruise) {
        effectiveThrottle = car.fuelKg > 0.001 ? clamp((pitCruise - car.vx) * 0.28 + 0.20, 0.20, 0.72) : 0;
        effectiveBrake = 0;
      } else {
        effectiveThrottle = car.fuelKg > 0.001 ? 0.18 : 0;
        effectiveBrake = 0;
      }
    } else if (limiterOn) {
      if (car.vx > pitLimit + 0.25) {
        effectiveThrottle = 0;
        effectiveBrake = Math.max(effectiveBrake, clamp((car.vx - pitLimit) * 0.35, 0.08, 0.65));
      } else if (car.vx > pitLimit - 0.6) {
        effectiveThrottle *= clamp((pitLimit + 0.25 - car.vx) / 0.85, 0, 1);
      }
    }
    lastEffectiveThrottle = effectiveThrottle;
    lastEffectiveBrake = effectiveBrake;

    // Update car.throttle / brake with effective values seen by active aero & PU.
    car.throttle = effectiveThrottle;
    car.brake = effectiveBrake;

    // Step Active Aero (MANUAL/AUTO; steering and light lifts keep wing open).
    stepActiveAero(car, subDt, spec, sample, wet);

    const open = clamp(safeNum(car.aeroOpen, 0), 0, 1);
    const rawDragN = Math.max(0, safeNum(car.dragN, 0));
    const rawDownforceN = Math.max(0, safeNum(car.downforceN, 0));
    // Fallback center-of-pressure matches aero.js (0.445 Z-mode -> 0.490 X-mode).
    const defaultFrontFrac = 0.445 + (0.490 - 0.445) * open;
    const rawFrontDF = clamp(safeNum(car.frontDownforceN, rawDownforceN * defaultFrontFrac), 0, rawDownforceN * 1.1);
    const rawRearDF = Math.max(0, safeNum(car.rearDownforceN, rawDownforceN - rawFrontDF));

    // Apply lightweight aero damage (damaged wing loses front DF & adds drag; floor loses total DF).
    const floorKeep = 1.0 - 0.14 * floorDmg;
    const frontDF = rawFrontDF * (1.0 - 0.20 * wingDmg) * floorKeep;
    const rearDF = rawRearDF * (1.0 - 0.04 * wingDmg) * floorKeep;
    const downforceN = frontDF + rearDF;
    const dragN = rawDragN * (1.0 + 0.09 * wingDmg + 0.04 * floorDmg);

    // Power unit & braking demand (all-auto 8-speed gearbox delegated to powerunit.js).
    const brakeTorqueDemandN = effectiveBrake * 30500;
    _puInput.throttle = effectiveThrottle;
    _puInput.brake = effectiveBrake;
    _puInput.wetness = wet;
    _puInput.inWet = wet > WET_THRESHOLDS.wetDeployCap;
    _puInput.inLights = inLights;
    _puInput.isAccelZone = Boolean(sample.activeAeroZone && sample.activeAeroZone.isAccelZone);
    _puInput.speed = car.speed;
    _puInput.brakeTorqueDemandN = brakeTorqueDemandN;
    _puInput.shiftUp = false;
    _puInput.shiftDown = false;
    _puInput.manualGear = undefined;

    const pu = stepPowerUnit(car, subDt, spec, _puInput);
    let wheelForceN;
    let engineBrakeN;
    let regenBrakeForceN;
    if (isReversing) {
      // Smooth rear-wheel reverse drive tapering cleanly to 0 at -9.0 m/s (-32.4 km/h).
      const revTaper = clamp((9.0 + car.vx) / 2.2, 0, 1);
      wheelForceN = -rawBrake * 7800 * revTaper;
      engineBrakeN = 0;
      regenBrakeForceN = 0;
      car.gear = 1;
      car.rpm = clamp(
        CAR_CONSTANTS.iceIdleRpm + Math.abs(car.vx) * 720 + rawBrake * 1800,
        CAR_CONSTANTS.iceIdleRpm,
        11500,
      );
    } else {
      wheelForceN = car.fuelKg > 0.001
        ? clamp(safeNum(pu?.wheelForceN, 0), -18000, 26000)
        : Math.max(0, safeNum(pu?.wheelForceN, 0) * 0.25);
      // Use pu.engineBrakeN directly (powerunit.js already applies car.engineBrake 1..5 scaling!).
      engineBrakeN = Math.max(0, safeNum(pu?.engineBrakeN, 0));
      regenBrakeForceN = Math.max(0, safeNum(pu?.regenBrakeForceN, 0));
    }

    const frontBrakeDemand = brakeTorqueDemandN * brakeBias;
    // F1 Brake-By-Wire balances rear hydraulic pressure against MGU-K harvest to resist premature rear locking.
    const rawRearTotal = brakeTorqueDemandN * (1 - brakeBias);
    const bbwRearCap = assist.absStrength > 0 ? frontBrakeDemand * 0.88 : rawRearTotal;
    const rearTotalBrakeDemand = Math.min(rawRearTotal, bbwRearCap);
    const rearHydBrakeDemand = Math.max(0, rearTotalBrakeDemand - regenBrakeForceN);
    lastFrontBrake = frontBrakeDemand;
    lastRearHydBrake = rearHydBrakeDemand;

    // Mass (includes team chassis weight penalty) & realistic 2026 yaw inertia.
    const mass = spec.minWeightKg + weightPenaltyKg + Math.max(0, car.fuelKg);
    const Iz = 1220 + (weightPenaltyKg + car.fuelKg) * 0.45;

    const cosSlope = Math.cos(slope);
    const cosBank = Math.cos(banking);
    const sinSlope = Math.sin(slope);
    const sinBank = Math.sin(banking);
    // Signed banking term: turning into bank (+ay*sinBank > 0) compresses, off-camber unloads.
    const gravNormal = Math.max(
      mass * g * 0.25,
      mass * g * clamp(cosSlope * cosBank, 0.3, 1.0) + mass * car.ay * sinBank * 0.65,
    );

    const axLoad = clamp(car.ax, -60, 35);
    const ayLoad = clamp(car.ay, -60, 60);

    // Conservative 4-corner load transfer: clamp transfer so wheel floor (80 N) never invents load.
    const baseFrontN = gravNormal * CAR_CONSTANTS.frontWeightDist + frontDF;
    const baseRearN = gravNormal * (1 - CAR_CONSTANTS.frontWeightDist) + rearDF;
    const rawDFzLong = (axLoad * mass * cgH) / L;
    const maxDFzLongPos = Math.max(0, baseFrontN - 160);
    const maxDFzLongNeg = Math.max(0, baseRearN - 160);
    const dFzLong = clamp(rawDFzLong, -maxDFzLongNeg, maxDFzLongPos);

    const fzFrontAxle = baseFrontN - dFzLong;
    const fzRearAxle = baseRearN + dFzLong;

    const rawDFzLatF = ((ayLoad * mass * cgH) / CAR_CONSTANTS.trackFrontM) * 0.54;
    const rawDFzLatR = ((ayLoad * mass * cgH) / CAR_CONSTANTS.trackRearM) * 0.46;
    const maxLatF = Math.max(0, 0.5 * fzFrontAxle - 80);
    const maxLatR = Math.max(0, 0.5 * fzRearAxle - 80);
    const dFzLatF = clamp(rawDFzLatF, -maxLatF, maxLatF);
    const dFzLatR = clamp(rawDFzLatR, -maxLatR, maxLatR);

    const loadFL = 0.5 * fzFrontAxle + dFzLatF;
    const loadFR = 0.5 * fzFrontAxle - dFzLatF;
    const loadRL = 0.5 * fzRearAxle + dFzLatR;
    const loadRR = 0.5 * fzRearAxle - dFzLatR;

    // Per-wheel track coordinate & surface detection.
    const cosYaw = Math.cos(car.yawErr);
    const sinYaw = Math.sin(car.yawErr);
    const dFL = car.d - halfTF * cosYaw + lf * sinYaw;
    const dFR = car.d + halfTF * cosYaw + lf * sinYaw;
    const dRL = car.d - halfTR * cosYaw - lr * sinYaw;
    const dRR = car.d + halfTR * cosYaw - lr * sinYaw;

    let surfFL, surfFR, surfRL, surfRR;
    let offCount = 0;

    if (car.inPitLane) {
      surfFL = surfFR = surfRL = surfRR = 'PIT';
      offCount = 0;
    } else {
      surfFL = classifyOffEdge(Math.abs(dFL), halfRoad, dFL < 0 ? kerbLW : kerbRW, dFL < 0 ? surfLeft : surfRight);
      surfFR = classifyOffEdge(Math.abs(dFR), halfRoad, dFR < 0 ? kerbLW : kerbRW, dFR < 0 ? surfLeft : surfRight);
      surfRL = classifyOffEdge(Math.abs(dRL), halfRoad, dRL < 0 ? kerbLW : kerbRW, dRL < 0 ? surfLeft : surfRight);
      surfRR = classifyOffEdge(Math.abs(dRR), halfRoad, dRR < 0 ? kerbLW : kerbRW, dRR < 0 ? surfLeft : surfRight);

      const limF = halfRoad + 0.14;
      const limR = halfRoad + 0.19;
      if (Math.abs(dFL) > limF) offCount += 1;
      if (Math.abs(dFR) > limF) offCount += 1;
      if (Math.abs(dRL) > limR) offCount += 1;
      if (Math.abs(dRR) > limR) offCount += 1;
    }

    car.offTrackWheels = offCount;

    let gravelCount = 0;
    let grassCount = 0;
    let runoffCount = 0;
    let kerbCount = 0;
    if (surfFL === 'GRAVEL') gravelCount++; else if (surfFL === 'GRASS') grassCount++; else if (surfFL === 'RUNOFF') runoffCount++; else if (surfFL === 'KERB') kerbCount++;
    if (surfFR === 'GRAVEL') gravelCount++; else if (surfFR === 'GRASS') grassCount++; else if (surfFR === 'RUNOFF') runoffCount++; else if (surfFR === 'KERB') kerbCount++;
    if (surfRL === 'GRAVEL') gravelCount++; else if (surfRL === 'GRASS') grassCount++; else if (surfRL === 'RUNOFF') runoffCount++; else if (surfRL === 'KERB') kerbCount++;
    if (surfRR === 'GRAVEL') gravelCount++; else if (surfRR === 'GRASS') grassCount++; else if (surfRR === 'RUNOFF') runoffCount++; else if (surfRR === 'KERB') kerbCount++;

    if (gravelCount > maxGravelCount) maxGravelCount = gravelCount;
    if (kerbCount > 0) anyKerb = true;

    if (car.inPitLane) {
      car.surface = 'PIT';
    } else if (gravelCount >= 2) {
      car.surface = 'GRAVEL';
    } else if (grassCount >= 2) {
      car.surface = 'GRASS';
    } else if (runoffCount >= 2) {
      car.surface = 'RUNOFF';
    } else if (kerbCount >= 1) {
      car.surface = 'KERB';
    } else if (gravelCount === 1) {
      car.surface = 'GRAVEL';
    } else if (grassCount === 1) {
      car.surface = 'GRASS';
    } else {
      car.surface = 'ASPHALT';
    }

    // Per-wheel velocities in car frame.
    const vxFL = car.vx + car.yawRate * halfTF;
    const vxFR = car.vx - car.yawRate * halfTF;
    const vxRL = car.vx + car.yawRate * halfTR;
    const vxRR = car.vx - car.yawRate * halfTR;
    const vyF = car.vy + car.yawRate * lf;
    const vyR = car.vy - car.yawRate * lr;

    // Direction-aware wheel brake/rolling resistance sign using SURFACE_PHYSICS (+ punctured rim drag!).
    const brakeSign = car.vx >= -0.05 ? 1 : -1;
    const rrBase = CAR_CONSTANTS.rollingResistCoeff * safeNum(compoundObj?.rollingMult, 1.0);
    const pCorner = car.puncture ? car.punctureCorner : '';
    const rrFL = rrBase * getSurfaceRRMult(surfFL) * (pCorner === 'FL' ? 4.4 : 1.0) * loadFL * Math.sign(vxFL || 0);
    const rrFR = rrBase * getSurfaceRRMult(surfFR) * (pCorner === 'FR' ? 4.4 : 1.0) * loadFR * Math.sign(vxFR || 0);
    const rrRL = rrBase * getSurfaceRRMult(surfRL) * (pCorner === 'RL' ? 4.4 : 1.0) * loadRL * Math.sign(vxRL || 0);
    const rrRR = rrBase * getSurfaceRRMult(surfRR) * (pCorner === 'RR' ? 4.4 : 1.0) * loadRR * Math.sign(vxRR || 0);

    // Researched 2026 team cornering multipliers by speed band
    const speedMag = Math.hypot(car.vx, car.vy);
    const cornerTraitMult = clamp(
      speedMag > 55
        ? safeNum(teamTraits?.cornerHighSpeed, 1.0)
        : speedMag >= 30
          ? safeNum(teamTraits?.cornerMedSpeed, 1.0)
          : safeNum(teamTraits?.cornerLowSpeed, 1.0),
      0.85,
      1.15,
    );

    // Gravel low-speed sink: below 35 km/h (9.72 m/s) in deep gravel, halve throttle drive force
    const inDeepGravelLow = gravelCount >= 2 && speedMag < GRAVEL_LOW_SPEED_MS;
    const driveForceEff = (inDeepGravelLow && wheelForceN > 0) ? wheelForceN * 0.50 : wheelForceN;

    // Limited-slip differential torque split toward the more heavily loaded rear tyre.
    const rlShare = driveForceEff > 0
      ? clamp(0.5 + diffLock * (0.14 * (loadRL - loadRR) / Math.max(200, loadRL + loadRR)), 0.32, 0.68)
      : 0.5;
    const rrShare = 1 - rlShare;

    const rearRetard = (rearHydBrakeDemand + regenBrakeForceN + engineBrakeN) * brakeSign;
    const frontRetard = frontBrakeDemand * brakeSign;

    const fxDemandFL = -frontRetard * 0.5 - rrFL;
    const fxDemandFR = -frontRetard * 0.5 - rrFR;
    const fxDemandRL = driveForceEff * rlShare - rearRetard * 0.5 - rrRL;
    const fxDemandRR = driveForceEff * rrShare - rearRetard * 0.5 - rrRR;

    // Gravel cuts steering authority by 50%
    const effSteerAngle = gravelCount >= 1 ? car.steerAngle * 0.50 : car.steerAngle;
    const cosD = Math.cos(effSteerAngle);
    const sinD = Math.sin(effSteerAngle);

    // Straight-line stability & cornering-first slip gating
    const severeSpin = car.isSpinning || Math.abs(car.yawErr) > 0.52 || Math.abs(car.vy) > 10.5;
    const inStraightStable = Math.abs(effSteerAngle) < STRAIGHT_LINE_STABLE_RAD && !severeSpin && !car.pitAutoDrive;
    const deadStraightInput = inStraightStable && Math.abs(effSteerAngle) < 0.008;
    const latDemand = (speedMag * speedMag * Math.abs(effSteerAngle)) / Math.max(1.0, L);
    const estPeakLatMu = Math.max(
      0.35,
      safeNum(compoundObj?.peakGrip, 1.35) * cornerTraitMult * (1 - wet * 0.35) *
        (gravelCount >= 2 ? 0.30 : (grassCount >= 2 ? 0.58 : 1.0)),
    );
    const availGripAccel = Math.max(2.0, ((loadFL + loadFR + loadRL + loadRR) * estPeakLatMu) / Math.max(400, mass));
    const cornerSlipActive =
      severeSpin ||
      latDemand > availGripAccel ||
      (effectiveBrake > 0.25 && Math.abs(effSteerAngle) > 0.03) ||
      kerbCount > 0 ||
      wet > 0.25 ||
      (car.avgTyreWear || 0) > 0.60;

    // Exact wheel-frame slip angles (clamped to 0 on dead-straight driving for zero 330+ km/h wobble).
    const vwxFL = vxFL * cosD + vyF * sinD;
    const vwyFL = -vxFL * sinD + vyF * cosD;
    const vwxFR = vxFR * cosD + vyF * sinD;
    const vwyFR = -vxFR * sinD + vyF * cosD;

    let alphaFL;
    let alphaFR;
    let alphaRL;
    let alphaRR;
    if (deadStraightInput) {
      alphaFL = 0;
      alphaFR = 0;
      alphaRL = 0;
      alphaRR = 0;
    } else if (inStraightStable && !cornerSlipActive) {
      // Gentle steering correction inside straight-line envelope: damp destabilizing body-slip
      alphaFL = clamp(Math.atan2(-vxFL * sinD + vyF * 0.20 * cosD, Math.max(5.0, Math.abs(vwxFL))), -0.22, 0.22);
      alphaFR = clamp(Math.atan2(-vxFR * sinD + vyF * 0.20 * cosD, Math.max(5.0, Math.abs(vwxFR))), -0.22, 0.22);
      alphaRL = clamp(Math.atan2(vyR * 0.35, Math.max(5.0, Math.abs(vxRL))), -0.18, 0.18);
      alphaRR = clamp(Math.atan2(vyR * 0.35, Math.max(5.0, Math.abs(vxRR))), -0.18, 0.18);
    } else {
      alphaFL = clamp(Math.atan2(vwyFL, Math.max(5.0, Math.abs(vwxFL))), -0.55, 0.55);
      alphaFR = clamp(Math.atan2(vwyFR, Math.max(5.0, Math.abs(vwxFR))), -0.55, 0.55);
      alphaRL = clamp(Math.atan2(vyR, Math.max(5.0, Math.abs(vxRL))), -0.55, 0.55);
      alphaRR = clamp(Math.atan2(vyR, Math.max(5.0, Math.abs(vxRR))), -0.55, 0.55);
    }

    // Traction-aware launchMult effectiveness below 120 km/h (SF-26 rockets ahead of W17 off the grid!).
    const speedKmh = Math.abs(car.vx) * 3.6;
    const launchFade = speedKmh >= 120 ? 0 : (1 - speedKmh / 120);
    const launchGripScale = (effectiveThrottle > 0.2 && car.vx >= -0.2 && !car.inPitLane)
      ? clamp(1 + (launchMult - 1) * 0.90 * launchFade, 0.80, 1.24)
      : 1.0;

    // Evaluate 4 corners (zero-allocation, exact tyres.js width balance, mu probe & corner traits).
    evalCornerInto(car.tyres.fl, compoundArg, loadFL, fxDemandFL, alphaFL, wet, surfFL, effectiveBrake, car.vx, assist, brakeStab, 1.0, cornerTraitMult);
    const fxFLc = _cOut.fx * cosD - _cOut.fy * sinD;
    const fyFLc = _cOut.fx * sinD + _cOut.fy * cosD;
    if (car.tyres.fl.lockup > maxLockup) maxLockup = car.tyres.fl.lockup;

    evalCornerInto(car.tyres.fr, compoundArg, loadFR, fxDemandFR, alphaFR, wet, surfFR, effectiveBrake, car.vx, assist, brakeStab, 1.0, cornerTraitMult);
    const fxFRc = _cOut.fx * cosD - _cOut.fy * sinD;
    const fyFRc = _cOut.fx * sinD + _cOut.fy * cosD;
    if (car.tyres.fr.lockup > maxLockup) maxLockup = car.tyres.fr.lockup;

    evalCornerInto(car.tyres.rl, compoundArg, loadRL, fxDemandRL, alphaRL, wet, surfRL, effectiveBrake, car.vx, assist, brakeStab, launchGripScale, cornerTraitMult);
    const fxRLc = _cOut.fx;
    const fyRLc = _cOut.fy;
    if (car.tyres.rl.slip > maxRearSlip) maxRearSlip = car.tyres.rl.slip;

    evalCornerInto(car.tyres.rr, compoundArg, loadRR, fxDemandRR, alphaRR, wet, surfRR, effectiveBrake, car.vx, assist, brakeStab, launchGripScale, cornerTraitMult);
    const fxRRc = _cOut.fx;
    const fyRRc = _cOut.fy;
    if (car.tyres.rr.slip > maxRearSlip) maxRearSlip = car.tyres.rr.slip;

    // Aerodynamic drag opposing car velocity vector.
    const speedSafe = Math.max(0.1, speedMag);
    const fDragX = -dragN * (car.vx / speedSafe);
    const fDragY = -dragN * (car.vy / speedSafe) * 0.60;

    // Per-wheel surface viscous & gravel v^2 sink drag (scaled by optional track.gravel preset).
    const gravelPresetScale = clamp(
      safeNum(
        typeof track?.gravel === 'number' ? track.gravel : track?.gravel?.dragMult,
        1.0,
      ),
      0.5,
      2.5,
    );
    const sinkFL = (_surfaceViscousDrag[surfFL] ?? 0) + (surfFL === 'GRAVEL' ? 0.0040 * speedMag * gravelPresetScale : 0);
    const sinkFR = (_surfaceViscousDrag[surfFR] ?? 0) + (surfFR === 'GRAVEL' ? 0.0040 * speedMag * gravelPresetScale : 0);
    const sinkRL = (_surfaceViscousDrag[surfRL] ?? 0) + (surfRL === 'GRAVEL' ? 0.0040 * speedMag * gravelPresetScale : 0);
    const sinkRR = (_surfaceViscousDrag[surfRR] ?? 0) + (surfRR === 'GRAVEL' ? 0.0040 * speedMag * gravelPresetScale : 0);

    const fBogFL = -0.25 * sinkFL * mass * vxFL;
    const fBogFR = -0.25 * sinkFR * mass * vxFR;
    const fBogRL = -0.25 * sinkRL * mass * vxRL;
    const fBogRR = -0.25 * sinkRR * mass * vxRR;
    const gravelFrac = gravelCount * 0.25;
    // Extra quadratic pebble sink drag (0.85 * speed^2 scaled by track gravel preset), clamped against sign flip
    const maxSafeBogN = (mass * speedMag / Math.max(0.001, subDt)) * 0.45;
    const gravelQuadDragN = gravelCount > 0
      ? Math.min(maxSafeBogN, 0.85 * speedMag * speedMag * gravelPresetScale * gravelFrac)
      : 0;
    const lowGravelSinkN = inDeepGravelLow ? GRAVEL_SINK_FACTOR * 0.06 * mass * speedMag : 0;
    const fBogX = fBogFL + fBogFR + fBogRL + fBogRR - (gravelQuadDragN + lowGravelSinkN) * (car.vx / speedSafe);

    const avgSinkLat = (sinkFL + sinkFR + sinkRL + sinkRR) * 0.25;
    const fBogY = -(avgSinkLat + gravelFrac * 0.035) * mass * car.vy;

    // Slope gravity (-m*g*sin(slope) along track tangent) & banking (+m*g*sin(banking) rightward).
    const fGravT = -mass * g * sinSlope;
    const fGravR = mass * g * sinBank;
    const fGravX = fGravT * cosYaw + fGravR * sinYaw;
    const fGravY = -fGravT * sinYaw + fGravR * cosYaw;

    // Net forces in car frame.
    const sumFx = fxFLc + fxFRc + fxRLc + fxRRc + fDragX + fBogX + fGravX;
    const sumFy = fyFLc + fyFRc + fyRLc + fyRRc + fDragY + fBogY + fGravY;

    // Yaw moment (positive = nose turns RIGHT / clockwise).
    // Notice (fBogFL - fBogFR) * halfTF naturally tugs steering toward a single gravel wheel!
    let Mz =
      (fyFLc + fyFRc) * lf -
      (fyRLc + fyRRc) * lr +
      (fxFLc + fBogFL - (fxFRc + fBogFR)) * halfTF +
      (fxRLc + fBogRL - (fxRRc + fBogRR)) * halfTR;

    // Differential lock coast/entry yaw resistance.
    if (effectiveThrottle < 0.35 && speedMag > 6) {
      Mz += -car.yawRate * diffLock * 420;
    }

    // Gravel pebble judder & sideways beaching risk in PRO.
    if (gravelCount > 0 && speedMag > 3) {
      Mz += Math.sin(car.s * 7.3 + car.index) * gravelFrac * speedMag * 8;
      if (Math.abs(car.vy) > 4.5 && assist.spinAssist < 0.5) {
        Mz += -Math.sign(car.vy) * gravelFrac * Math.abs(car.vy) * 44;
      }
    }

    // Natural aero/tyre rotational damping (weathervane vertical fin + pneumatic trail).
    Mz += -car.yawRate * (320 + speedMag * 14.5);

    // Strong self-aligning restoring yaw torque on straight lines (eliminates 330+ km/h wobble/spin!)
    if (inStraightStable) {
      Mz += -car.yawRate * (deadStraightInput ? (1800 + speedMag * 45.0) : (1200 + speedMag * 32.0));
    }

    // 3-mode assist yaw stabilization (NOOB=0.85, INTERMEDIATE=0.45, PRO=0.0 -> real spin-outs!).
    const spinAssist = clamp(safeNum(assist?.spinAssist, 0.38), 0, 1);
    if (spinAssist > 0.001 && car.vx > 7.5) {
      const bodySlip = Math.atan2(car.vy, Math.max(4.0, Math.abs(car.vx)));
      const slipThresh = 0.14 - spinAssist * 0.04;
      if (Math.abs(bodySlip) > slipThresh) {
        const excess = Math.abs(bodySlip) - slipThresh;
        Mz += Math.sign(bodySlip) * Math.min(1, excess / 0.18) * Iz * (spinAssist * 11.5);
      }
    }

    const axBody = sumFx / mass;
    const ayBody = sumFy / mass;

    // Semi-implicit Euler integration in rotating car frame (includes Coriolis cross terms).
    const prevVx = car.vx;
    const prevVy = car.vy;
    car.vx = clamp(safeNum(prevVx + (axBody + prevVy * car.yawRate) * subDt, 0), -18, 130);
    car.vy = clamp(safeNum(prevVy + (ayBody - prevVx * car.yawRate) * subDt, 0), -45, 45);
    car.yawRate = clamp(safeNum(car.yawRate + (Mz / Iz) * subDt, 0), -3.5, 3.5);

    // Clamp residual lateral slip & yaw oscillation in straight-line regime
    if (deadStraightInput) {
      car.vy *= Math.exp(-16 * subDt);
      if (Math.abs(car.vy) < 0.06) car.vy = 0;
      car.yawRate *= Math.exp(-14 * subDt);
      if (Math.abs(car.yawRate) < 0.003) car.yawRate = 0;
    } else if (inStraightStable && !cornerSlipActive) {
      car.vy *= Math.exp(-10 * subDt);
    }

    // Zero-speed grid hold (prevents SF-26 > 19,500 N launch torque from creeping on brakes).
    const nextSpeed = Math.hypot(car.vx, car.vy);
    if (
      (inLights && rawBrake > 0.15) ||
      (!isReversing && effectiveBrake > 0.05 && nextSpeed < 0.45 && Math.abs(wheelForceN) < Math.max(250, brakeTorqueDemandN * 0.65))
    ) {
      car.vx = 0;
      car.vy = 0;
      car.yawRate = 0;
    }

    // Filtered body G-forces (used for weight transfer next step, cockpit bob & HUD).
    const accelAlpha = 1 - Math.exp(-22 * subDt);
    car.ax += (clamp(axBody, -65, 35) - car.ax) * accelAlpha;
    car.ay += (clamp(ayBody, -65, 65) - car.ay) * accelAlpha;

    // Exact curvilinear kinematic coupling (clamped to prevent hairpin apex yaw spinout or outer stall).
    const vTang = car.vx * cosYaw - car.vy * sinYaw;
    const vLat = car.vx * sinYaw + car.vy * cosYaw;
    const denom = clamp(1 - k * car.d, 0.45, 2.6);
    const dsDt = vTang / denom;
    const ds = dsDt * subDt;

    car.s = wrapS(car.s + ds, track.length);
    car.d += vLat * subDt;
    car.yawErr = wrapAngle(car.yawErr + (car.yawRate - k * dsDt) * subDt);

    // Pit-lane automatic guidance (Fast Lane -> Working Pit Box -> Fast Lane -> Exit Line).
    // Strictly requires manual turn-in first (car.inPitLane is armed by rules.js inside isPitEntry!).
    if (car.pitAutoDrive && !car.dnf && car.pitState !== 'STOPPING') {
      const pitFastLaneOffset = safeNum(track?.pitLane?.fastLaneOffsetM, 3.6);
      const pitBoxLaneOffset = safeNum(track?.pitLane?.boxLaneOffsetM, 7.2);
      const targetPitD = pitSideSign * (halfRoad + (sample.isPitBox && car.pitRequested ? pitBoxLaneOffset : pitFastLaneOffset));
      car.d += (targetPitD - car.d) * Math.min(1, subDt * 4.2);
      car.yawErr *= Math.exp(-9.0 * subDt);
      car.yawRate *= Math.exp(-12.0 * subDt);
      car.vy *= Math.exp(-14.0 * subDt);
    }

    if (ds > 0) {
      accumDistM += ds;
    }

    // Barrier bounce/slide physics + solid concrete pit dividing wall (zero clipping/tunneling).
    let wallLeft = -Math.max(halfRoad + halfCarW + 0.5, halfRoad + kerbLW + runoffL);
    let wallRight = Math.max(halfRoad + halfCarW + 0.5, halfRoad + kerbRW + runoffR);
    const pitSpanOpen = Boolean(sample.isPitEntry || sample.isPitBox || sample.isPitExit);
    const innerPitWall = safeNum(track?.pitLane?.wallOffsetM, 1.85);
    const pitOuter = safeNum(track?.pitLane?.outerOffsetM, 10.2);
    if (sample.isPitBox) {
      // Solid concrete dividing wall between live track and pit lane!
      if (car.inPitLane) {
        if (pitSideSign < 0) {
          wallLeft = Math.min(wallLeft, -(halfRoad + pitOuter));
          wallRight = Math.min(wallRight, -(halfRoad + innerPitWall));
        } else {
          wallRight = Math.max(wallRight, halfRoad + pitOuter);
          wallLeft = Math.max(wallLeft, halfRoad + innerPitWall);
        }
      } else {
        // Live track cars CANNOT cross sideways through the concrete pit wall into the pit boxes!
        const liveSideWall = halfRoad + Math.max(1.25, innerPitWall - 0.53);
        if (pitSideSign < 0) wallLeft = Math.max(wallLeft, -liveSideWall);
        else wallRight = Math.min(wallRight, liveSideWall);
      }
    } else if ((car.inPitLane || (car.pitRequested && sample.isPitEntry)) && pitSpanOpen) {
      if (pitSideSign < 0) wallLeft = Math.min(wallLeft, -(halfRoad + pitOuter));
      else wallRight = Math.max(wallRight, halfRoad + pitOuter);
    }
    const minD = wallLeft + halfCarW;
    const maxD = wallRight - halfCarW;

    if (car.d > maxD || car.d < minD) {
      const hitRight = car.d > maxD;
      const wallDir = hitRight ? 1 : -1;
      const wallClear = maxD - minD > 0.30 ? 0.08 : 0.0;
      car.d = hitRight ? Math.max(minD, maxD - wallClear) : Math.min(maxD, minD + wallClear);
      car.hitWall = true;

      const cY = Math.cos(car.yawErr);
      const sY = Math.sin(car.yawErr);
      let vT = car.vx * cY - car.vy * sY;
      let vL = car.vx * sY + car.vy * cY;

      const intoWall = hitRight ? (vL > 0) : (vL < 0);
      if (intoWall) {
        const impact = Math.abs(vL);
        const absYawAtHit = Math.abs(car.yawErr);
        const noseBias = 0.65 + 0.70 * Math.abs(sY);
        const noseIntoWall = wallDir * sY > 0.08;

        // Guarantee mild inward rebound on active contact so low-speed nose hits never trap at vL=0.
        const minBounce = impact > 0.30 ? 0.45 : (effectiveThrottle > 0.15 ? 0.25 : 0.0);
        vL = -wallDir * Math.min(7.5, Math.max(impact * 0.22, minBounce));
        vT *= 1 - clamp(impact * 0.016, 0.02, 0.32);

        // Glancing deflection aligns nose toward track tangent and adds yawRate away from barrier.
        if (noseIntoWall) {
          if (absYawAtHit <= Math.PI * 0.62) {
            car.yawErr *= absYawAtHit > 0.50 ? 0.62 : 0.78;
            car.yawRate = clamp(
              car.yawRate * 0.45 - wallDir * clamp(0.45 + impact * 0.08, 0.45, 1.85),
              -3.5,
              3.5,
            );
          } else {
            // Reversed/spun nose into wall: deflect toward backward parallel instead of sweeping through 90 deg.
            const targetRev = (car.yawErr >= 0 ? 1 : -1) * Math.PI;
            car.yawErr = wrapAngle(car.yawErr + (targetRev - car.yawErr) * 0.38);
            car.yawRate = clamp(
              car.yawRate * 0.45 + wallDir * clamp(0.45 + impact * 0.06, 0.45, 1.5),
              -3.5,
              3.5,
            );
          }
        } else {
          if ((hitRight && car.yawErr > 0) || (!hitRight && car.yawErr < 0)) {
            car.yawErr *= absYawAtHit > 0.50 ? 0.62 : 0.82;
          }
          car.yawRate *= 0.55;
        }

        // Reconstruct car-frame velocity using the post-deflection yawErr so vL stays strictly inward.
        const cY2 = Math.cos(car.yawErr);
        const sY2 = Math.sin(car.yawErr);
        car.vx = vT * cY2 + vL * sY2;
        car.vy = -vT * sY2 + vL * cY2;

        if (impact > 2.2) {
          car.impactShake = Math.max(car.impactShake || 0, clamp(impact * 0.08, 0.2, 1.0));
        }
        if (impact > 8.0) {
          const dmgBase = clamp((impact - 8.0) / 38.0, 0, 0.35);
          car.wingDamage = clamp(car.wingDamage + dmgBase * 1.15 * noseBias, 0, 1);
          car.floorDamage = clamp(car.floorDamage + dmgBase * 0.65, 0, 1);
        }
        // Catastrophic barrier crash -> instant terminal DNF (applies to player and AI alike).
        if (!inLights && (impact > 27.0 || (car.wingDamage >= 0.99 && car.floorDamage >= 0.80))) {
          car.wingDamage = 1.0;
          car.floorDamage = Math.max(car.floorDamage, 0.85);
          car.impactShake = 1.0;
          car.dnf = true;
          car.dnfReason = 'CRASH';
        }

        if (impact > 1.2 || nextSpeed > 18) {
          car.sparkTimer = Math.max(car.sparkTimer, 0.22);
        }
      }
    }

    // Safety ceiling on speed & finite coordinates.
    car.speed = Math.hypot(car.vx, car.vy);
    if (!Number.isFinite(car.s)) car.s = 0;
    if (!Number.isFinite(car.d)) car.d = 0;
    if (!Number.isFinite(car.yawErr)) car.yawErr = 0;
    if (!Number.isFinite(car.vx)) car.vx = 0;
    if (!Number.isFinite(car.vy)) car.vy = 0;
    if (!Number.isFinite(car.yawRate)) car.yawRate = 0;

    // Suspension visual attitude (stiff F1 roll/pitch/heave).
    const suspAlpha = 1 - Math.exp(-16 * subDt);
    const targetRoll = clamp(-car.ay * 0.00055, -0.032, 0.032);
    const targetPitch = clamp(car.ax * 0.00045, -0.028, 0.022);
    const targetHeave = -clamp(downforceN / 38000, 0, 0.035);
    car.roll += (targetRoll - car.roll) * suspAlpha;
    car.pitch += (targetPitch - car.pitch) * suspAlpha;
    car.heave += (targetHeave - car.heave) * suspAlpha;

    // Titanium skidblock bottoming sparks at high downforce / high speed over bumps & kerbs.
    const bumpWave = Math.sin(car.s * 0.71 + car.index * 2.13);
    if (
      car.speed > 56 &&
      (downforceN > 14500 || (car.speed > 76 && open < 0.55)) &&
      (car.surface === 'KERB' || bumpWave > 0.72)
    ) {
      car.sparkTimer = Math.max(car.sparkTimer, 0.14);
    }
  }

  // Tiny floor scrape damage from violent kerb/gravel riding at high speed.
  if (maxGravelCount > 0 && car.speed > 42) {
    car.floorDamage = clamp(car.floorDamage + 0.015 * (maxGravelCount * 0.25) * totalDt, 0, 1);
  } else if (anyKerb && car.speed > 55 && Math.abs(car.ay) > 24) {
    car.floorDamage = clamp(car.floorDamage + 0.004 * totalDt, 0, 1);
  }

  // Deep gravel beaching & brand-reliability Power Unit stress (player & AI can both DNF!).
  if (!inLights && !car.inPitLane && !car.dnf) {
    if (car.surface === 'GRAVEL' && maxGravelCount >= 3 && Math.hypot(car.vx, car.vy) < 1.8 && lastEffectiveThrottle > 0.1) {
      car.gravelStuckTimer = (car.gravelStuckTimer || 0) + totalDt;
      if (car.gravelStuckTimer > 6.5) {
        car.dnf = true;
        car.dnfReason = 'GRAVEL';
      }
    } else if (car.surface !== 'GRAVEL' || Math.hypot(car.vx, car.vy) > 4.0) {
      car.gravelStuckTimer = Math.max(0, (car.gravelStuckTimer || 0) - totalDt * 2.5);
    }

    // Read-only brand reliability (0.84 Audi .. 0.97 Mercedes): pushing HOTLAP/Boost or damaged floor builds PU stress.
    const reliability = clamp(safeNum(teamTraits?.reliability, 0.91), 0.75, 0.99);
    const fragility = clamp((1.03 - reliability) * 7.5, 0.45, 1.50);
    const extremeMap = (car.ersMode === 'QUAL' || car.ersMode === 'OVTK') && car.deployMode === 'HOTLAP';
    const stressBuild =
      (extremeMap && lastEffectiveThrottle > 0.94 && car.speed > 50 ? 0.0048 : 0) +
      (car.boostActive && lastEffectiveThrottle > 0.90 ? 0.0075 : 0) +
      (car.floorDamage > 0.30 && lastEffectiveThrottle > 0.85 ? 0.009 * car.floorDamage : 0) +
      (car.surface === 'GRAVEL' && lastEffectiveThrottle > 0.75 && car.speed < 12 ? 0.025 : 0);
    if (stressBuild > 0) {
      car.engineStress = clamp((car.engineStress || 0) + stressBuild * fragility * totalDt, 0, 1);
      if (car.engineStress >= 1.0) {
        car.dnf = true;
        car.dnfReason = 'POWER UNIT';
      }
    } else {
      // Cooling off when managing ERS/deploy gently (e.g. BAL/CHRG/LOW/MED)
      const coolRate = (car.ersMode === 'CHRG' || car.deployMode === 'LOW') ? 0.012 : 0.005;
      car.engineStress = Math.max(0, (car.engineStress || 0) - coolRate * totalDt);
    }
  }

  // NOTE: Do NOT increment car.totalDistance here — rules.js is the single source of truth!
  // Fuel burn uses this step's exact integrated distance delta.
  const burnPerKm = CAR_CONSTANTS.fuelBurnPerKmKg * (0.28 + 0.72 * lastEffectiveThrottle);
  car.fuelKg = Math.max(0, car.fuelKg - (burnPerKm * accumDistM) / 1000);

  stepTyres(car, totalDt, wet, car.surface, car.vx, car.vy, lastEffectiveBrake, lastEffectiveThrottle, accumDistM);

  // Realistic tyre puncture: exhausted rubber (>94%) or heavy wear/flat-spot slammed over gravel/kerb/wall.
  if (!car.puncture && !car.inPitLane && !car.dnf && car.tyres) {
    const cornerKeys = ['fl', 'fr', 'rl', 'rr'];
    const harshSurface = maxGravelCount > 0 || car.hitWall || (anyKerb && car.speed > 45);
    for (let ci = 0; ci < 4; ci++) {
      const ck = cornerKeys[ci];
      const tc = car.tyres[ck];
      if (!tc) continue;
      if (tc.wear >= 0.94 || (harshSurface && (tc.wear >= 0.78 || tc.flatSpot >= 0.65))) {
        car.puncture = true;
        car.punctureCorner = ck.toUpperCase();
        break;
      }
    }
  }
  if (car.puncture && car.speed > 4) {
    // Subtle flat-rim vibration & drag reminder to box
    car.kerbRumble = Math.max(car.kerbRumble, clamp(car.speed / 45, 0.25, 0.75));
  }

  // Carbon-carbon brake disc thermal model (°C).
  const ambientC = 26 - wet * 6;
  const fHeat = Math.abs(lastFrontBrake) * Math.max(0, car.vx) * 0.00034;
  const rHeat = Math.abs(lastRearHydBrake) * Math.max(0, car.vx) * 0.00034;
  const coolFactor = (0.045 + 0.0045 * car.speed) * (1 + wet * 0.65);
  car.brakeTempF = clamp(car.brakeTempF + (fHeat - (car.brakeTempF - ambientC) * coolFactor) * totalDt, 55, 1150);
  car.brakeTempR = clamp(car.brakeTempR + (rHeat - (car.brakeTempR - ambientC) * coolFactor) * totalDt, 55, 1150);

  // Rejoin-ghost spin state with hysteresis (enter >0.65 || |vy|>12; exit <0.35 && |vy|<6).
  const absYawErr = Math.abs(car.yawErr);
  const absVy = Math.abs(car.vy);
  if (car.isSpinning) {
    if (absYawErr < 0.35 && absVy < 6.0) {
      car.isSpinning = false;
    }
  } else if (absYawErr > 0.65 || absVy > 12.0) {
    car.isSpinning = true;
  }

  // Kerb & gravel rumble impulse (gravel always dominates kerb rumble when both present).
  if (maxGravelCount > 0 && car.speed > 3) {
    const pebble = 0.55 + 0.45 * Math.abs(Math.sin(car.s * 6.4 + car.index));
    const gScale = 0.45 + 0.55 * (maxGravelCount * 0.25);
    car.kerbRumble = Math.max(car.kerbRumble * 0.5, clamp((car.speed / 30) * 0.85 * pebble * gScale, 0.22, 0.90));
  } else if (anyKerb && car.speed > 5) {
    const saw = 0.55 + 0.45 * Math.abs(Math.sin(car.s * 3.8));
    car.kerbRumble = clamp((car.speed / 42) * saw, 0.12, 1.0);
  } else {
    car.kerbRumble *= Math.exp(-18 * totalDt);
    if (car.kerbRumble < 0.01) car.kerbRumble = 0;
  }

  car.sparkTimer = Math.max(0, car.sparkTimer - totalDt);
  car.impactShake = Math.max(0, (car.impactShake || 0) * Math.exp(-9.5 * totalDt));

  const lockSmoke = maxLockup > 0.22 && car.speed > 10 ? clamp((maxLockup - 0.15) * 1.15, 0, 1) : 0;
  const spinSmoke = maxRearSlip > 0.92 && car.speed < 48 ? clamp((maxRearSlip - 0.85) * 1.1, 0, 0.9) : 0;
  const dustSmoke = (car.surface === 'GRAVEL' || car.surface === 'GRASS') && car.speed > 8
    ? clamp(car.speed / 45, 0.2, 0.95)
    : 0;
  const targetSmoke = Math.max(lockSmoke, spinSmoke, dustSmoke);
  const smokeAlpha = 1 - Math.exp((targetSmoke > car.smokeLevel ? -14 : -6) * totalDt);
  car.smokeLevel += (targetSmoke - car.smokeLevel) * smokeAlpha;

  const tunnelSprayMult = isTunnel ? 0.12 : 1.0;
  const targetSpray = wet > 0.06 && car.speed > 10
    ? clamp(wet * (car.speed / 70) * tunnelSprayMult, 0, 1.0)
    : 0;
  car.sprayLevel += (targetSpray - car.sprayLevel) * (1 - Math.exp(-10 * totalDt));

  // Explicit HUD pedal bars (normalized 0..1)
  car.pedals.throttle = clamp(car.pitAutoDrive ? lastEffectiveThrottle : rawThrottle, 0, 1);
  car.pedals.brake = clamp(car.pitAutoDrive ? lastEffectiveBrake : rawBrake, 0, 1);

  // Explicit mechanical breakdown indicators
  const stressNow = clamp(safeNum(car.engineStress, 0), 0, 1);
  if (car.dnf && car.dnfReason === 'POWER UNIT') {
    car.failureCode = 'ENGINE_FAIL';
  } else if (car.puncture) {
    car.failureCode = 'PUNCTURE';
  } else if (stressNow >= 0.78) {
    car.failureCode = 'OVERHEAT';
  } else if ((car.wingDamage || 0) >= 0.45) {
    car.failureCode = 'FRONT_WING';
  } else if (stressNow >= 0.68 && Math.sin(safeNum(car.raceTime, 0) * 1.9 + car.index * 3.1) > 0.65) {
    car.failureCode = 'GEARBOX_SLIP';
  } else {
    car.failureCode = '';
  }
  car.puWarning = Boolean(
    stressNow >= 0.68 ||
    car.failureCode === 'OVERHEAT' ||
    car.failureCode === 'ENGINE_FAIL' ||
    car.failureCode === 'GEARBOX_SLIP',
  );
}

function clampCarToWalls(car, sample, pitSideSign = 0) {
  if (!sample) return;
  const halfCarW = CAR_CONSTANTS.widthM * 0.5;
  const halfRoad = Math.max(3.5, safeNum(sample.roadWidth, 12) * 0.5);
  const kerbLW = parseKerbWidth(sample.kerbLeft);
  const kerbRW = parseKerbWidth(sample.kerbRight);
  const runoffL = Math.max(0.5, safeNum(sample.runoffLeft, 4.0));
  const runoffR = Math.max(0.5, safeNum(sample.runoffRight, 4.0));
  let wallLeft = -Math.max(halfRoad + halfCarW + 0.5, halfRoad + kerbLW + runoffL);
  let wallRight = Math.max(halfRoad + halfCarW + 0.5, halfRoad + kerbRW + runoffR);
  const ps = pitSideSign !== 0 ? pitSideSign : (car.d < 0 ? -1 : 1);
  if (sample.isPitBox) {
    if (car.inPitLane) {
      const pitOuter = halfRoad + 10.2;
      const innerPitWall = halfRoad + 1.85;
      if (ps < 0) {
        wallLeft = Math.min(wallLeft, -pitOuter);
        wallRight = Math.min(wallRight, -innerPitWall);
      } else {
        wallRight = Math.max(wallRight, pitOuter);
        wallLeft = Math.max(wallLeft, innerPitWall);
      }
    } else {
      const liveSideWall = halfRoad + 1.32;
      if (ps < 0) wallLeft = Math.max(wallLeft, -liveSideWall);
      else wallRight = Math.min(wallRight, liveSideWall);
    }
  } else if ((car.inPitLane || (car.pitRequested && sample.isPitEntry)) && (sample.isPitEntry || sample.isPitBox || sample.isPitExit)) {
    const pitOuter = halfRoad + 10.2;
    if (ps < 0) wallLeft = Math.min(wallLeft, -pitOuter);
    else wallRight = Math.max(wallRight, pitOuter);
  }
  car.d = clamp(car.d, wallLeft + halfCarW, wallRight - halfCarW);
}

/**
 * Fast spatial overlap resolution between cars (~5.0m x 1.9m) with
 * elastic-damped separation impulses, wall clamping, and rejoin-ghost safety.
 * @param {Array<Object>} cars
 * @param {Object} track
 * @param {number} dt
 * @param {Object} [regSpec]
 * @returns {number} count of collisions resolved
 */
export function resolveCarCollisions(cars, track, dt = 1 / 120, regSpec = null) {
  if (!cars || cars.length < 2 || !track || !Number.isFinite(track.length) || track.length <= 0) {
    return 0;
  }

  const len = track.length;
  const halfLenTrack = len * 0.5;
  const halfL = 2.50; // ~5.0m physical collision length
  const halfW = 0.95; // ~1.90m F1 2026 width
  const restitution = 0.36;
  const maxDv = 9.5;
  const specMinWeight = safeNum(regSpec?.minWeightKg, REG_SPECS.EARLY_2026.minWeightKg);
  const invDtScale = dt > 0 ? clamp(dt * 120, 0.5, 2.0) : 1.0;
  const pitSideSign = String(track?.pitLane?.side || 'RIGHT').toUpperCase() === 'LEFT' ? -1 : 1;
  let collisions = 0;

  for (let i = 0; i < cars.length; i++) {
    const a = cars[i];
    if (!a || a.pitState === 'STOPPING') continue;

    for (let j = i + 1; j < cars.length; j++) {
      const b = cars[j];
      if (!b || b.pitState === 'STOPPING') continue;
      // Don't collide cars on pit lane against cars racing on main track.
      if (a.inPitLane !== b.inPitLane) continue;
      // Recovery reset ghosting: completely skip collisions while ghostTimer > 0.
      if ((a.ghostTimer || 0) > 0 || (b.ghostTimer || 0) > 0) continue;
      // Rejoin ghost safety: still separate positionally so spinning cars never sit wedged inside
      // another car, but skip bounce impulse, sparks, and collision damage while spinning.
      const isGhost = Boolean(a.isSpinning || b.isSpinning);

      // Fast longitudinal wrap rejection before calling getGapDistance.
      let dsRaw = b.s - a.s;
      if (dsRaw > halfLenTrack) dsRaw -= len;
      else if (dsRaw < -halfLenTrack) dsRaw += len;
      if (dsRaw > 7.5 || dsRaw < -7.5) continue;

      // Widened lateral reject (handles cars rotated diagonally/sideways up to 2 * halfL).
      const dd = b.d - a.d;
      if (dd > 5.2 || dd < -5.2) continue;

      const gAB = getGapDistance(track, b.s, a.s);
      const gBA = getGapDistance(track, a.s, b.s);
      const ds = gAB <= gBA ? gAB : -gBA;

      const midSample = sampleTrack(track, a.s);
      const k = safeNum(midSample?.curvature, 0);
      const curveScale = clamp(1 - k * 0.5 * (a.d + b.d), 0.45, 2.6);
      const dsM = ds * curveScale;

      const cosA = Math.abs(Math.cos(a.yawErr));
      const sinA = Math.abs(Math.sin(a.yawErr));
      const cosB = Math.abs(Math.cos(b.yawErr));
      const sinB = Math.abs(Math.sin(b.yawErr));

      const extSA = halfL * cosA + halfW * sinA;
      const extDA = halfW * cosA + halfL * sinA;
      const extSB = halfL * cosB + halfW * sinB;
      const extDB = halfW * cosB + halfL * sinB;

      const overlapS = (extSA + extSB) - Math.abs(dsM);
      const overlapD = (extDA + extDB) - Math.abs(dd);
      if (overlapS <= 0 || overlapD <= 0) continue;

      collisions += 1;

      let nS = 0;
      let nD = 0;
      let pen = 0;
      if (overlapD < overlapS * 1.15) {
        nD = dd >= 0 ? 1 : -1;
        pen = overlapD;
      } else {
        nS = dsM >= 0 ? 1 : -1;
        pen = overlapS;
      }

      // Faster un-wedging separation clamp while strictly keeping both cars inside barriers.
      const sep = Math.min(0.95, Math.max(0, pen - 0.01)) * 0.52 * Math.min(1.2, invDtScale);
      if (nD !== 0) {
        const sampleB = sampleTrack(track, b.s);
        const origA = a.d;
        const origB = b.d;
        a.d = origA - nD * sep;
        b.d = origB + nD * sep;
        clampCarToWalls(a, midSample, pitSideSign);
        clampCarToWalls(b, sampleB, pitSideSign);
        // Transfer any wall-blocked separation remainder to the other car so neither stays pinned inside.
        const movedA = Math.abs(a.d - origA);
        const movedB = Math.abs(b.d - origB);
        if (movedA < sep - 1e-4) {
          b.d += nD * (sep - movedA);
          clampCarToWalls(b, sampleB, pitSideSign);
        } else if (movedB < sep - 1e-4) {
          a.d -= nD * (sep - movedB);
          clampCarToWalls(a, midSample, pitSideSign);
        }
      } else {
        const dsSep = (nS * sep) / curveScale;
        a.s = wrapS(a.s - dsSep, len);
        b.s = wrapS(b.s + dsSep, len);
        clampCarToWalls(a, sampleTrack(track, a.s), pitSideSign);
        clampCarToWalls(b, sampleTrack(track, b.s), pitSideSign);
      }

      if (isGhost) continue;

      const cA = Math.cos(a.yawErr);
      const sA = Math.sin(a.yawErr);
      const cB = Math.cos(b.yawErr);
      const sB = Math.sin(b.yawErr);

      let vTA = a.vx * cA - a.vy * sA;
      let vLA = a.vx * sA + a.vy * cA;
      let vTB = b.vx * cB - b.vy * sB;
      let vLB = b.vx * sB + b.vy * cB;

      const vRelN = (vTB - vTA) * nS + (vLB - vLA) * nD;
      if (vRelN < 0) {
        const minWA = safeNum(a.minWeightKg, specMinWeight);
        const minWB = safeNum(b.minWeightKg, specMinWeight);
        const mA = minWA + Math.max(0, safeNum(a.team?.traits?.weightPenaltyKg, 0)) + Math.max(0, safeNum(a.fuelKg, 0));
        const mB = minWB + Math.max(0, safeNum(b.team?.traits?.weightPenaltyKg, 0)) + Math.max(0, safeNum(b.fuelKg, 0));
        const invSum = 1 / mA + 1 / mB;
        const jImp = Math.min(
          maxDv / Math.max(1 / mA, 1 / mB),
          (-(1 + restitution) * vRelN) / invSum,
        );

        const dvA = jImp / mA;
        const dvB = jImp / mB;
        vTA -= dvA * nS;
        vLA -= dvA * nD;
        vTB += dvB * nS;
        vLB += dvB * nD;

        const tS = -nD;
        const tD = nS;
        const vRelT = (vTB - vTA) * tS + (vLB - vLA) * tD;
        const scrape = clamp(vRelT * 0.06, -1.8, 1.8);
        vTA += scrape * tS;
        vLA += scrape * tD;
        vTB -= scrape * tS;
        vLB -= scrape * tD;

        a.vx = clamp(vTA * cA + vLA * sA, -18, 130);
        a.vy = clamp(-vTA * sA + vLA * cA, -45, 45);
        b.vx = clamp(vTB * cB + vLB * sB, -18, 130);
        b.vy = clamp(-vTB * sB + vLB * cB, -45, 45);

        a.speed = Math.hypot(a.vx, a.vy);
        b.speed = Math.hypot(b.vx, b.vy);

        // Strong physical rotational kick when cars tag rear quarters or bang wheels.
        const yawKick = clamp(Math.abs(vRelN) * 0.11, 0, 0.72);
        if (nD !== 0) {
          const sign = dsM >= 0 ? 1 : -1;
          a.yawRate = clamp(a.yawRate - sign * nD * yawKick * 0.65, -3.5, 3.5);
          b.yawRate = clamp(b.yawRate - sign * nD * yawKick * 0.65, -3.5, 3.5);
        }
        const shake = clamp(Math.abs(vRelN) * 0.10, 0.18, 1.0);
        a.impactShake = Math.max(a.impactShake || 0, shake);
        b.impactShake = Math.max(b.impactShake || 0, shake);
      }

      if (Math.abs(vRelN) > 0.7 || pen > 0.04) {
        a.sparkTimer = Math.max(a.sparkTimer, 0.28);
        b.sparkTimer = Math.max(b.sparkTimer, 0.28);
        a.hitWall = a.hitWall || Math.abs(vRelN) > 2.5;
        b.hitWall = b.hitWall || Math.abs(vRelN) > 2.5;
      }

      // Lightweight car-to-car collision damage (repaired in the pit box!).
      if (Math.abs(vRelN) > 4.2) {
        const dmgBase = clamp((Math.abs(vRelN) - 4.2) / 24.0, 0, 0.32);
        if (nS !== 0) {
          // Front-to-rear contact: trailing car damages front wing, lead car gets floor/diffuser tap.
          const trailer = nS > 0 ? a : b;
          const leader = nS > 0 ? b : a;
          trailer.wingDamage = clamp((trailer.wingDamage || 0) + dmgBase * 1.15, 0, 1);
          leader.floorDamage = clamp((leader.floorDamage || 0) + dmgBase * 0.45, 0, 1);
        } else {
          // Side-to-side contact: floor edge & light endplate damage to both cars.
          a.floorDamage = clamp((a.floorDamage || 0) + dmgBase * 0.55, 0, 1);
          b.floorDamage = clamp((b.floorDamage || 0) + dmgBase * 0.55, 0, 1);
          a.wingDamage = clamp((a.wingDamage || 0) + dmgBase * 0.25, 0, 1);
          b.wingDamage = clamp((b.wingDamage || 0) + dmgBase * 0.25, 0, 1);
        }
      }
    }
  }

  return collisions;
}
