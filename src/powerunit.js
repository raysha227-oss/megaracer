/**
 * FIA 2026-2027 Power Unit & Energy Recovery System Simulation
 *
 * Pure, zero-dependency ES module compatible with browsers and Node.js ESM.
 * Models identically for player and AI cars:
 *  - 1.6L V6 Turbo ICE (100% sustainable fuel, no MGU-H -> turbo spool lag)
 *  - All-auto 8-speed seamless sequential gearbox (finalDrive 4.95 -> 330-360 km/h
 *    on the 10,800-12,450 RPM peak power plateau)
 *  - Separate MGU-K Deploy Mode (`LOW`|`MED`|`HIGH`|`HOTLAP`) & ERS recharge map
 *  - Adjustable Engine Braking (`1..5`, default `3`)
 *  - Real 2026 per-car PU traits (`iceMult`, `harvestEff`, `clipLossMult`, `launchMult`)
 *  - Single bidirectional MGU-K with cliff-free transition bands, speed taper,
 *    Overtake Mode, Boost button, Miami+ zone caps & April 2026 wet cap (~82%)
 *  - 4 bounded, thermodynamically honest regen paths (REGEN_MECH_EFF = 0.92):
 *    Brake-by-Wire, Lift-and-Coast, Part-Throttle, and Super-Clipping
 *  - April 2026 low-power start safety detection (guarded during LIGHTS)
 *  - FIA rear/lateral harvest & safety light cadence
 */

import {
  CAR_CONSTANTS,
  DEPLOY_MODES,
  DEPLOY_MODE_ORDER,
  ERS_MODES,
  ERS_MODE_ORDER,
  REG_SPECS,
} from './constants.js';

const TWO_PI_OVER_60 = (2 * Math.PI) / 60;
const MS_TO_KMH = 3.6;

// Mechanical & inverter efficiencies (energy metered strictly on the DC ES/MGU-K bus
// so batteryMJ conservation holds exactly: dBattery = (harvest - deploy) MJ)
const DRIVETRAIN_EFF = 0.94;
const REGEN_MECH_EFF = 0.92;
const MAX_DEFAULT_BRAKE_FORCE_N = 38000;

// Torque limits at crankshaft (enforced BEFORE ES energy deduction so zero leak)
const MGUK_DEPLOY_TORQUE_LIMIT_NM = 320;
const MGUK_REGEN_TORQUE_LIMIT_NM = 420;

// Derived constant: wheel angular velocity -> RPM factor before gear ratio
const K_RPM_BASE = (60 / (2 * Math.PI * CAR_CONSTANTS.wheelRadiusRearM)) * CAR_CONSTANTS.finalDrive;

// Optimal seamless auto-shift RPM schedule across gears 1..8 with finalDrive 4.95:
// 7->8 shifts at 12,350 RPM (~330.6 km/h) landing at 11,005 RPM; 345 km/h sits at
// 11,484 RPM dead-center on the 10,800-12,450 RPM peak power plateau!
const AUTO_UPSHIFT_RPM = [0, 12450, 12400, 12350, 12350, 12350, 12350, 12350, 99999];
const AUTO_DOWNSHIFT_RPM = [0, 0, 9100, 9300, 9500, 9750, 9950, 10150, 10300];

// Shift durations (seamless shift gearbox) & chatter guard
const UPSHIFT_DURATION_S = 0.032;
const DOWNSHIFT_DURATION_S = 0.042;
const AUTO_SHIFT_COOLDOWN_S = 0.18;

// Battery / transition / safety thresholds
const BOOST_MIN_SOC_MJ = 0.02;
const SUPERCLIP_MAX_SOC_FRAC = 0.96;
const SUPERCLIP_MIN_KMH = 250;
const SUPERCLIP_BAND_KMH = 15; // cliff-free deploy->0 ramp before crossing into negative harvest
const WET_CAP_FACTOR = 0.82;
const LAUNCH_FADE_START_KMH = 85;
const LAUNCH_FADE_END_KMH = 120;

function clamp(v, lo, hi) {
  return v !== v ? lo : (v < lo ? lo : (v > hi ? hi : v));
}

function safeNum(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}

function getRegSpec(regSpec) {
  return regSpec || REG_SPECS.MIAMI_2026;
}

function getErsModeSpec(modeId) {
  return ERS_MODES[modeId] || ERS_MODES.BAL;
}

function getDeployModeSpec(modeId) {
  return DEPLOY_MODES[modeId] || DEPLOY_MODES.HIGH;
}

function getGearRatio(gear) {
  const g = gear | 0;
  if (g < 1 || g > 8) return 0;
  return CAR_CONSTANTS.gearRatios[g];
}

function wheelSpeedToCrankRpm(speedMs, gear) {
  const ratio = getGearRatio(gear);
  if (ratio <= 0) return CAR_CONSTANTS.iceIdleRpm;
  return Math.max(0, speedMs) * ratio * K_RPM_BASE;
}

/**
 * Normalized ICE power curve (0..1) reflecting the 2026 fuel-flow energy limit:
 * torque builds through the turbo band, peaks near 10,800 RPM, holds flat
 * maximum power across 10,800-12,450 RPM, then tapers into the 15,000 RPM limiter.
 */
function computeIcePowerFactor(rpm) {
  const idle = CAR_CONSTANTS.iceIdleRpm;
  const maxRpm = CAR_CONSTANTS.iceMaxRpm;
  if (rpm <= idle) return 0.36;
  if (rpm < 9000) {
    const t = (rpm - idle) / (9000 - idle);
    return 0.36 + 0.54 * (t * (1.28 - 0.28 * t));
  }
  if (rpm < 10800) {
    const t = (rpm - 9000) / (10800 - 9000);
    return 0.90 + 0.10 * t;
  }
  if (rpm <= CAR_CONSTANTS.iceShiftRpm) {
    return 1.0;
  }
  if (rpm < 14600) {
    const t = (rpm - CAR_CONSTANTS.iceShiftRpm) / (14600 - CAR_CONSTANTS.iceShiftRpm);
    return 1.0 - 0.09 * t;
  }
  if (rpm < maxRpm) {
    const t = (rpm - 14600) / (maxRpm - 14600);
    return Math.max(0, 0.91 * (1 - t));
  }
  return 0;
}

/**
 * Linear MGU-K deployment speed taper factor [0..1].
 */
function computeDeployTaper(speedKmh, taperStartKmh, taperEndKmh) {
  const span = Math.max(1e-3, taperEndKmh - taperStartKmh);
  if (speedKmh <= taperStartKmh) return 1.0;
  if (speedKmh >= taperEndKmh) return 0.0;
  return clamp((taperEndKmh - speedKmh) / span, 0, 1);
}

/**
 * Initializes all power unit & ERS fields on a car state object.
 */
export function initPowerUnitState(car, regSpec) {
  const spec = getRegSpec(regSpec);
  const capMJ = Math.max(0.1, safeNum(spec.batteryCapacityMJ, 4.0));

  car.gear = 1;
  car.rpm = CAR_CONSTANTS.iceIdleRpm;
  car.shiftTimer = 0;

  if (car.fuelKg === undefined) {
    car.fuelKg = CAR_CONSTANTS.maxFuelKg;
  }

  car.ersMode = ERS_MODES[car.ersMode] ? car.ersMode : 'BAL';
  car.deployMode = DEPLOY_MODES[car.deployMode] ? car.deployMode : 'HIGH';
  car.engineBrake = clamp(
    Math.round(safeNum(car.engineBrake, CAR_CONSTANTS.defaultEngineBrake)),
    CAR_CONSTANTS.minEngineBrake,
    CAR_CONSTANTS.maxEngineBrake
  );

  car.boostActive = false;
  car.overtakeEligible = false;
  car.overtakeActive = false;

  car.batteryMJ = capMJ * 0.92;
  car.lapHarvestMJ = 0;
  car.lapDeployMJ = 0;
  car.totalHarvestMJ = 0;
  car.totalDeployMJ = 0;

  car.iceKW = 0;
  car.mgukKW = 0;
  car.turboSpool = 0.25;

  car.superClipping = false;
  car.brakingRegen = false;
  car.liftRegen = false;
  car.isDerating = false;
  car.lowPowerStart = false;
  car.rearLightMode = 'OFF';

  // Internal timers (numeric primitives, zero allocation)
  car._shiftCooldown = 0;
  car._lowStartTimer = 0;
  car._puLightClock = 0;
}

/**
 * Cycles the car's ERS recharge map along ERS_MODE_ORDER.
 * Returns the new mode ID string.
 */
export function cycleErsMode(car, dir = 1) {
  const len = ERS_MODE_ORDER.length;
  let idx = ERS_MODE_ORDER.indexOf(car.ersMode);
  if (idx < 0) idx = ERS_MODE_ORDER.indexOf('BAL');
  const step = safeNum(dir, 1) >= 0 ? 1 : -1;
  const nextIdx = ((idx + step) % len + len) % len;
  car.ersMode = ERS_MODE_ORDER[nextIdx];
  return car.ersMode;
}

/**
 * Cycles the car's separate MGU-K deploy mode along DEPLOY_MODE_ORDER.
 * Returns the new mode ID string (`LOW`|`MED`|`HIGH`|`HOTLAP`).
 */
export function cycleDeployMode(car, dir = 1) {
  const len = DEPLOY_MODE_ORDER.length;
  let idx = DEPLOY_MODE_ORDER.indexOf(car.deployMode);
  if (idx < 0) idx = DEPLOY_MODE_ORDER.indexOf('HIGH');
  const step = safeNum(dir, 1) >= 0 ? 1 : -1;
  const nextIdx = ((idx + step) % len + len) % len;
  car.deployMode = DEPLOY_MODE_ORDER[nextIdx];
  return car.deployMode;
}

/**
 * Adjusts engine braking setting within [minEngineBrake..maxEngineBrake] (1..5).
 * Returns the clamped integer setting.
 */
export function adjustEngineBrake(car, delta = 0) {
  const cur = clamp(
    Math.round(safeNum(car.engineBrake, CAR_CONSTANTS.defaultEngineBrake)),
    CAR_CONSTANTS.minEngineBrake,
    CAR_CONSTANTS.maxEngineBrake
  );
  const next = clamp(
    Math.round(cur + safeNum(delta, 0)),
    CAR_CONSTANTS.minEngineBrake,
    CAR_CONSTANTS.maxEngineBrake
  );
  car.engineBrake = next;
  return next;
}

/**
 * Called when crossing the Start/Finish line: resets per-lap energy counters
 * while preserving current battery State of Charge.
 */
export function resetLapEnergy(car, regSpec) {
  const spec = getRegSpec(regSpec);
  const capMJ = Math.max(0.1, safeNum(spec.batteryCapacityMJ, 4.0));
  car.lapHarvestMJ = 0;
  car.lapDeployMJ = 0;
  car.batteryMJ = clamp(safeNum(car.batteryMJ, capMJ * 0.5), 0, capMJ);
}

/**
 * Computes rear/lateral FIA warning LED state for rendering.
 * Priority: LOW_START > SUPERCLIP > HARVEST > WET > OFF.
 */
export function getRearLightState(car, wetness = 0) {
  const wet = clamp(safeNum(wetness, 0), 0, 1);
  const t = Math.max(0, safeNum(car._puLightClock, safeNum(car.raceTime, 0)));

  if (car.lowPowerStart) {
    const phase = t % 0.1333;
    return {
      mode: 'LOW_START',
      flashOn: phase < 0.072,
      color: '#ff6b00',
    };
  }

  if (car.superClipping) {
    const phase = t % 0.50;
    const flashOn = phase < 0.08 || (phase >= 0.16 && phase < 0.24);
    return {
      mode: 'SUPERCLIP',
      flashOn,
      color: '#ff1a1a',
    };
  }

  if (car.brakingRegen || car.liftRegen || safeNum(car.mgukKW, 0) < -5) {
    const phase = t % 0.25;
    return {
      mode: 'HARVEST',
      flashOn: phase < 0.125,
      color: '#e10600',
    };
  }

  if (wet > 0.20) {
    const phase = t % 0.50;
    return {
      mode: 'WET',
      flashOn: phase < 0.40,
      color: '#dc0000',
    };
  }

  return {
    mode: 'OFF',
    flashOn: false,
    color: '#3a0a0a',
  };
}

/**
 * Advances the Power Unit, all-auto 8-speed gearbox, MGU-K, ERS energy ledger,
 * per-car 2026 PU traits, adjustable engine braking, and rear warning lights.
 */
export function stepPowerUnit(car, dt, regSpec, opts) {
  const spec = getRegSpec(regSpec);
  const safeDt = clamp(safeNum(dt, 0), 0, 0.2);

  const options = opts || {};
  const throttle = clamp(safeNum(options.throttle, safeNum(car.throttle, 0)), 0, 1);
  const brake = clamp(safeNum(options.brake, safeNum(car.brake, 0)), 0, 1);
  const wetnessVal = options.wetness !== undefined ? clamp(safeNum(options.wetness, 0), 0, 1) : (options.inWet ? 0.55 : 0);
  const inWet = Boolean(options.inWet || wetnessVal > 0.35);
  const inLights = Boolean(options.inLights);
  const isAccelZone = options.isAccelZone !== undefined ? Boolean(options.isAccelZone) : true;
  const speedMs = Math.max(0, safeNum(options.speed, safeNum(car.speed, 0)));
  const speedKmh = speedMs * MS_TO_KMH;
  const demandIn = safeNum(options.brakeTorqueDemandN, 0);
  const brakeDemandN = demandIn > 0 ? demandIn : brake * MAX_DEFAULT_BRAKE_FORCE_N;

  // Guard uninitialized cars cleanly
  if (!Number.isFinite(car.batteryMJ)) {
    initPowerUnitState(car, spec);
  }

  const capMJ = Math.max(0.1, safeNum(spec.batteryCapacityMJ, 4.0));
  car.batteryMJ = clamp(safeNum(car.batteryMJ, 0), 0, capMJ);
  car.lapHarvestMJ = Math.max(0, safeNum(car.lapHarvestMJ, 0));
  car.lapDeployMJ = Math.max(0, safeNum(car.lapDeployMJ, 0));
  car.totalHarvestMJ = Math.max(0, safeNum(car.totalHarvestMJ, 0));
  car.totalDeployMJ = Math.max(0, safeNum(car.totalDeployMJ, 0));
  car.turboSpool = clamp(safeNum(car.turboSpool, 0.25), 0, 1);

  if (!DEPLOY_MODES[car.deployMode]) car.deployMode = 'HIGH';
  if (!ERS_MODES[car.ersMode]) car.ersMode = 'BAL';
  car.engineBrake = clamp(
    Math.round(safeNum(car.engineBrake, CAR_CONSTANTS.defaultEngineBrake)),
    CAR_CONSTANTS.minEngineBrake,
    CAR_CONSTANTS.maxEngineBrake
  );

  if (safeDt <= 0) {
    return {
      wheelForceN: 0,
      engineBrakeN: 0,
      regenBrakeForceN: 0,
      hydraulicBrakeFraction: 1.0,
      upshifted: false,
      downshifted: false,
      shiftPop: false,
    };
  }

  car._puLightClock = safeNum(car._puLightClock, 0) + safeDt;
  car.shiftTimer = Math.max(0, safeNum(car.shiftTimer, 0) - safeDt);
  car._shiftCooldown = Math.max(0, safeNum(car._shiftCooldown, 0) - safeDt);

  const puEff = clamp(safeNum(car.team && car.team.puEfficiency, 1.0), 0.85, 1.15);
  const traits = car.team && car.team.traits;
  const hasIceTrait = traits && Number.isFinite(traits.iceMult);
  const iceMult = clamp(safeNum(hasIceTrait ? traits.iceMult : 1.0, 1.0), 0.75, 1.25);
  const harvestEff = clamp(safeNum(traits && traits.harvestEff, 1.0), 0.75, 1.25);
  const clipLossMult = clamp(safeNum(traits && traits.clipLossMult, 1.0), 0.50, 1.50);
  const launchMult = clamp(safeNum(traits && traits.launchMult, 1.0), 0.75, 1.25);

  const ersMode = getErsModeSpec(car.ersMode);
  const deployMode = getDeployModeSpec(car.deployMode);
  const pitLimited = Boolean(car.pitLimiter);
  const hasFuel = car.fuelKg === undefined || car.fuelKg > 0;

  // ── 1. All-Auto 8-Speed Seamless Gearbox (anti-stall & crisp hysteresis) ──
  // Manual shifting inputs (shiftUp/shiftDown/manualGear) are intentionally ignored.
  let gear = clamp(Math.round(safeNum(car.gear, 1)), 0, 8);
  let upshifted = false;
  let downshifted = false;
  let shiftPop = false;

  if (gear === 0 && (throttle > 0.08 || speedMs > 0.4)) {
    gear = 1;
  }

  const wheelRpm = wheelSpeedToCrankRpm(speedMs, gear);
  const revLimiterHit = gear >= 1 && gear < 8 && wheelRpm >= CAR_CONSTANTS.iceMaxRpm - 180;
  const stallThreat = gear > 1 && speedKmh < 38;

  if (gear >= 1 && car._shiftCooldown <= 0) {
    if (stallThreat) {
      gear = 1;
      downshifted = true;
      shiftPop = true;
      car.shiftTimer = DOWNSHIFT_DURATION_S;
      car._shiftCooldown = AUTO_SHIFT_COOLDOWN_S;
    } else if (
      gear < 8 &&
      (revLimiterHit || (throttle > 0.2 && wheelRpm >= AUTO_UPSHIFT_RPM[gear]))
    ) {
      gear += 1;
      upshifted = true;
      shiftPop = true;
      car.shiftTimer = UPSHIFT_DURATION_S;
      car._shiftCooldown = AUTO_SHIFT_COOLDOWN_S;
    } else if (
      gear > 1 &&
      wheelRpm <= AUTO_DOWNSHIFT_RPM[gear] &&
      wheelSpeedToCrankRpm(speedMs, gear - 1) <= AUTO_UPSHIFT_RPM[gear - 1] - 400
    ) {
      gear -= 1;
      downshifted = true;
      shiftPop = true;
      car.shiftTimer = DOWNSHIFT_DURATION_S;
      car._shiftCooldown = AUTO_SHIFT_COOLDOWN_S;
    }
  }

  car.gear = gear;

  // ── 2. Engine RPM (with launch clutch slip & anti-stall idle floor) ──
  const gearRatio = getGearRatio(gear);
  const wheelCrankRpm = gear >= 1 ? wheelSpeedToCrankRpm(speedMs, gear) : 0;

  let rpm;
  if (gear === 0) {
    rpm = CAR_CONSTANTS.iceIdleRpm + throttle * 7400;
  } else if (gear === 1 && speedMs < 31) {
    const clutchTarget =
      throttle > 0.05
        ? CAR_CONSTANTS.iceIdleRpm + (10850 - CAR_CONSTANTS.iceIdleRpm) * Math.pow(throttle, 0.58)
        : CAR_CONSTANTS.iceIdleRpm;
    const launchRpm = brake > 0.25 && speedMs < 1.0 ? Math.min(11500, clutchTarget + 400 * throttle) : clutchTarget;
    rpm = Math.max(wheelCrankRpm, launchRpm);
  } else {
    rpm = Math.max(CAR_CONSTANTS.iceIdleRpm, wheelCrankRpm);
  }
  rpm = clamp(rpm, CAR_CONSTANTS.iceIdleRpm, CAR_CONSTANTS.iceMaxRpm);
  car.rpm = rpm;

  const rpmNorm = clamp(
    (rpm - CAR_CONSTANTS.iceIdleRpm) / (CAR_CONSTANTS.iceShiftRpm - CAR_CONSTANTS.iceIdleRpm),
    0,
    1
  );

  // Crankshaft angular velocity (used for exact torque-limited ES bookkeeping)
  const omegaCrank = Math.max(CAR_CONSTANTS.iceIdleRpm, rpm) * TWO_PI_OVER_60;

  // ── 3. Turbo Spool Dynamics (no MGU-H in 2026 -> corner-exit lag, reaches 1.00!) ──
  const fullThrottleSpoolTarget = clamp(0.45 + rpmNorm * 0.72, 0, 1);
  const targetSpool =
    throttle > 0.04
      ? clamp(0.18 + (fullThrottleSpoolTarget - 0.18) * Math.min(1, throttle / 0.85), 0, 1)
      : 0.06 + 0.12 * rpmNorm;
  const spoolRate = targetSpool >= car.turboSpool ? 2.1 + 2.8 * rpmNorm : 2.25;
  car.turboSpool = clamp(
    car.turboSpool + (targetSpool - car.turboSpool) * Math.min(1, spoolRate * safeDt),
    0,
    1
  );

  // ── 4. 1.6L V6 Turbo ICE Output (iceMult on ICE; puEff applied cleanly once on drivetrain) ──
  const maxIceKW = Math.max(1, safeNum(spec.iceMaxKW, 400)) * iceMult;
  const icePowerFactor = computeIcePowerFactor(rpm);
  const spoolMult = 0.58 + 0.42 * car.turboSpool;
  const iceKW = hasFuel && gear >= 1 ? maxIceKW * throttle * icePowerFactor * spoolMult : 0;
  car.iceKW = iceKW;

  // ── 5. Energy Ledger Caps & April 2026 Safety Detection ──
  const maxLapHarvestMJ =
    Math.max(0, safeNum(spec.maxHarvestPerLapMJ, 7.0)) +
    (car.overtakeEligible ? Math.max(0, safeNum(spec.overtakeExtraHarvestMJ, 0.5)) : 0);
  const harvestRemainingMJ = Math.max(0, maxLapHarvestMJ - car.lapHarvestMJ);
  const batteryHeadroomMJ = Math.max(0, capMJ - car.batteryMJ);
  const maxHarvestThisStepMJ = Math.min(harvestRemainingMJ, batteryHeadroomMJ);
  const maxHarvestByCapKW = (maxHarvestThisStepMJ * 1000) / safeDt;

  const maxDeployByBatteryKW = (car.batteryMJ * 1000) / safeDt;
  const socFrac = car.batteryMJ / capMJ;

  // Low-power start safety detection (FIA April 2026; guarded during LIGHTS/brake/idle)
  const isStartWindow =
    !inLights &&
    !car.inPitLane &&
    !car.finished &&
    (car.lap === undefined || car.lap <= 1) &&
    safeNum(car.totalDistance, 0) < 220;
  const guardedIdleOrHold = inLights || brake > 0.5 || (speedMs < 0.5 && throttle < 0.4);
  const slowLaunchRisk =
    isStartWindow &&
    !guardedIdleOrHold &&
    brake < 0.12 &&
    throttle > 0.25 &&
    speedKmh < 42 &&
    (gear >= 3 || car.turboSpool < 0.48 || (car.ax !== undefined && car.ax < 3.5 && speedKmh < 32));

  if (guardedIdleOrHold || !isStartWindow || speedKmh >= 65 || brake > 0.4) {
    car._lowStartTimer = 0;
    car.lowPowerStart = false;
  } else if (slowLaunchRisk) {
    car._lowStartTimer = safeNum(car._lowStartTimer, 0) + safeDt;
    if (car._lowStartTimer >= 0.45) {
      car.lowPowerStart = true;
    }
  } else {
    car._lowStartTimer = Math.max(0, safeNum(car._lowStartTimer, 0) - safeDt * 0.5);
  }

  // Validate Boost button availability (disabled cleanly at <= 0.02 MJ or pit limiter)
  let boostActive = Boolean(car.boostActive) && !pitLimited && gear >= 1;
  if (boostActive && car.batteryMJ <= BOOST_MIN_SOC_MJ) {
    boostActive = false;
  }
  car.boostActive = boostActive;

  // ── 6. Single Bidirectional MGU-K (consistent REGEN_MECH_EFF & zero-cliff bands) ──
  const maxMgukDeployKW = Math.max(0, safeNum(spec.mgukMaxDeployKW, 350));
  const maxMgukRegenKW = Math.max(0, safeNum(spec.mgukMaxRegenKW, 350));
  const normalZoneKW = Math.min(maxMgukDeployKW, Math.max(0, safeNum(spec.mgukNormalZoneKW, maxMgukDeployKW)));
  const boostExtraKW = Math.max(0, safeNum(spec.boostRaceExtraKW, 150));
  const superClipCapKW = Math.min(maxMgukRegenKW, Math.max(0, safeNum(spec.superClipMaxKW, 250)));

  // Torque-derived power caps prevent any ES-to-wheel energy leak at low RPM
  const regenMechEff = clamp(REGEN_MECH_EFF * harvestEff, 0.70, 0.985);
  const maxDeployByTorqueKW = (MGUK_DEPLOY_TORQUE_LIMIT_NM * omegaCrank) / 1000;
  const maxHarvestByTorqueKW = (MGUK_REGEN_TORQUE_LIMIT_NM * omegaCrank * regenMechEff) / 1000;

  // Boost removes any LOW/MED negative taper offset (without nerfing HOTLAP +8 km/h)
  const taperOffset = boostActive
    ? Math.max(0, safeNum(deployMode.taperOffsetKmh, 0))
    : safeNum(deployMode.taperOffsetKmh, 0);

  const normalStartKmh = safeNum(spec.normalTaperStartKmh, 290) + taperOffset;
  const normalEndKmh = Math.max(normalStartKmh + 5, safeNum(spec.normalTaperEndKmh, 345) + taperOffset);
  const overtakeStartKmh = safeNum(spec.overtakeTaperStartKmh, 337) + taperOffset;
  const overtakeEndKmh = Math.max(overtakeStartKmh + 5, safeNum(spec.overtakeTaperEndKmh, 355) + taperOffset);

  const normalTaper = computeDeployTaper(speedKmh, normalStartKmh, normalEndKmh);
  const overtakeEligible = Boolean(car.overtakeEligible) && !pitLimited;
  const useOvertakeTaper = overtakeEligible && (car.ersMode !== 'CHRG' || boostActive);
  const overtakeTaper = computeDeployTaper(speedKmh, overtakeStartKmh, overtakeEndKmh);
  const activeTaper = useOvertakeTaper ? overtakeTaper : normalTaper;
  const activeEndKmh = useOvertakeTaper ? overtakeEndKmh : normalEndKmh;

  // Wet-race drivability cap (FIA April 2026: ~82% peak MGU-K torque/power)
  const wetDeployMult = inWet ? WET_CAP_FACTOR : 1.0;

  let mgukKW = 0;
  let brakingRegen = false;
  let liftRegen = false;
  let superClipping = false;
  let isDerating = false;
  let overtakeActive = false;
  let regenBrakeForceN = 0;
  let wheelHarvestPowerKW = 0;

  const canHarvest = maxHarvestThisStepMJ > 1e-9 && maxHarvestByCapKW > 0.01;
  const rearShare = clamp(1 - safeNum(car.brakeBias, CAR_CONSTANTS.defaultBrakeBias), 0.30, 0.55);

  if (brake > 0.03 && speedMs > 0.5) {
    // ── Regen Path 1: Braking Regen (Brake-by-Wire, rear axle only) ──
    if (canHarvest) {
      const lowSpeedFade = clamp((speedKmh - 5) / (40 - 5), 0, 1);
      const wheelTargetKW = maxMgukRegenKW * clamp(brake * 1.15, 0, 1) * lowSpeedFade;
      const rearDemandN = Math.max(0, brakeDemandN * rearShare);
      const maxWheelByRearAxleKW = (rearDemandN * speedMs) / 1000;
      const rawWheelKW = Math.min(wheelTargetKW, maxWheelByRearAxleKW);
      const esFromWheelKW = rawWheelKW * regenMechEff;
      const actualHarvestKW = Math.min(esFromWheelKW, maxMgukRegenKW, maxHarvestByCapKW, maxHarvestByTorqueKW);
      if (actualHarvestKW > 0.01) {
        const harvestedMJ = Math.min(maxHarvestThisStepMJ, (actualHarvestKW * safeDt) / 1000);
        const appliedEsKW = (harvestedMJ * 1000) / safeDt;
        car.batteryMJ = clamp(car.batteryMJ + harvestedMJ, 0, capMJ);
        car.lapHarvestMJ = Math.min(maxLapHarvestMJ, car.lapHarvestMJ + harvestedMJ);
        car.totalHarvestMJ += harvestedMJ;
        mgukKW = -appliedEsKW;
        wheelHarvestPowerKW = appliedEsKW / regenMechEff;
        regenBrakeForceN = clamp((wheelHarvestPowerKW * 1000) / speedMs, 0, brakeDemandN);
        brakingRegen = true;
      }
    }
  } else if (throttle < 0.08 && brake <= 0.03 && speedKmh > 70) {
    // ── Regen Path 2: Lift-and-Coast Regen (consistent REGEN_MECH_EFF) ──
    if (canHarvest && gear >= 1) {
      const speedFactor = clamp((speedKmh - 70) / 150, 0.25, 1.0);
      const liftStrength = 1 - throttle / 0.08;
      const modeScale = 0.22 + 0.63 * ersMode.harvestAggression;
      const wheelTargetKW = maxMgukRegenKW * speedFactor * liftStrength * modeScale;
      const esFromWheelKW = wheelTargetKW * regenMechEff;
      const actualHarvestKW = Math.min(esFromWheelKW, maxMgukRegenKW, maxHarvestByCapKW, maxHarvestByTorqueKW);
      if (actualHarvestKW > 0.01) {
        const harvestedMJ = Math.min(maxHarvestThisStepMJ, (actualHarvestKW * safeDt) / 1000);
        const appliedEsKW = (harvestedMJ * 1000) / safeDt;
        car.batteryMJ = clamp(car.batteryMJ + harvestedMJ, 0, capMJ);
        car.lapHarvestMJ = Math.min(maxLapHarvestMJ, car.lapHarvestMJ + harvestedMJ);
        car.totalHarvestMJ += harvestedMJ;
        mgukKW = -appliedEsKW;
        wheelHarvestPowerKW = appliedEsKW / regenMechEff;
        liftRegen = true;
      }
    }
  } else if (
    car.lowPowerStart &&
    throttle > 0.2 &&
    gear >= 1 &&
    car.batteryMJ > 0.005
  ) {
    // ── Safety Override: Low-Power Start Automatic MGU-K Deploy ──
    const safetyTargetKW = Math.min(190, maxMgukDeployKW * 0.58) * wetDeployMult;
    const actualDeployKW = Math.min(safetyTargetKW, maxMgukDeployKW, maxDeployByBatteryKW, maxDeployByTorqueKW);
    if (actualDeployKW > 0.01) {
      const usedMJ = Math.min(car.batteryMJ, (actualDeployKW * safeDt) / 1000);
      const appliedDeployKW = (usedMJ * 1000) / safeDt;
      car.batteryMJ = clamp(car.batteryMJ - usedMJ, 0, capMJ);
      car.lapDeployMJ += usedMJ;
      car.totalDeployMJ += usedMJ;
      mgukKW = appliedDeployKW;
    }
  } else if (throttle > 0.08 && gear >= 1 && !pitLimited) {
    const overtakePush = useOvertakeTaper && (car.ersMode === 'OVTK' || boostActive) && car.batteryMJ > BOOST_MIN_SOC_MJ;
    const emptyBattery = car.batteryMJ <= BOOST_MIN_SOC_MJ;

    // ── Cliff-free Super-Clip Zero-Crossing Schedule ──
    // Deploy ramps smoothly down to 0 across [clipZeroKmh - 15, clipZeroKmh];
    // super-clip ramps gently upward from 0 above clipZeroKmh.
    const canClip =
      canHarvest &&
      socFrac < SUPERCLIP_MAX_SOC_FRAC &&
      !boostActive &&
      !overtakePush &&
      speedKmh > SUPERCLIP_MIN_KMH - SUPERCLIP_BAND_KMH;

    let clipZeroKmh = 9999;
    let clipSpanKmh = 30;
    if (canClip) {
      if (emptyBattery) {
        clipZeroKmh = SUPERCLIP_MIN_KMH;
        clipSpanKmh = 25;
      } else if (car.ersMode === 'CHRG') {
        clipZeroKmh = SUPERCLIP_MIN_KMH + SUPERCLIP_BAND_KMH; // fades 250->265, clips 265->290
        clipSpanKmh = 25;
      } else if (car.ersMode === 'BAL') {
        // Light clipping in BAL starts at 312 km/h (or 265 if SoC < 30%) so Monza runs 332-342 km/h!
        clipZeroKmh = socFrac < 0.30 ? 265 : 312;
        clipSpanKmh = socFrac < 0.30 ? 30 : 40;
      } else if (car.ersMode === 'QUAL') {
        // Follow activeTaper (honoring Overtake Mode!): fades into 0 at end of taper
        const taperSpan = useOvertakeTaper ? (overtakeEndKmh - overtakeStartKmh) : (normalEndKmh - normalStartKmh);
        clipZeroKmh = activeEndKmh - Math.min(8, taperSpan * 0.14);
        clipSpanKmh = 24;
      } else if (car.ersMode === 'OVTK') {
        // Soft tail ramp strictly past activeEndKmh so low-drag cars (MCL40) pull past W17!
        clipZeroKmh = activeEndKmh;
        clipSpanKmh = 22;
      }
    }

    const fullThrottleClipBlend = clamp((throttle - 0.85) / 0.10, 0, 1);
    const superClipRamp =
      canClip && fullThrottleClipBlend > 0 && speedKmh > clipZeroKmh
        ? clamp((speedKmh - clipZeroKmh) / clipSpanKmh, 0, 1) * fullThrottleClipBlend
        : 0;

    // Smooth 15 km/h deploy-to-0 ramp right before clipZeroKmh (eliminates 251 kW cliff!)
    const preClipDeployMult =
      canClip && fullThrottleClipBlend > 0
        ? 1 - fullThrottleClipBlend * (1 - clamp((clipZeroKmh - speedKmh) / SUPERCLIP_BAND_KMH, 0, 1))
        : 1.0;

    // ── Cliff-free Part-Throttle Zero-Crossing Schedule ──
    const ptZeroThrottle =
      car.ersMode === 'CHRG' ? 0.50 :
      car.ersMode === 'BAL' ? 0.40 : 0.28;
    const ptActive =
      !boostActive &&
      superClipRamp <= 0 &&
      canHarvest &&
      speedKmh > 55;
    const ptHarvestStrength =
      ptActive && throttle < ptZeroThrottle
        ? clamp((ptZeroThrottle - throttle) / Math.max(0.01, ptZeroThrottle - 0.08), 0, 1)
        : 0;
    const ptDeployBlend =
      ptActive && throttle < ptZeroThrottle + 0.16
        ? clamp((throttle - ptZeroThrottle) / 0.16, 0, 1)
        : 1.0;

    if (superClipRamp > 0) {
      // ── Regen Path 4: Super-Clipping (honest energy: wheel extract >= ES stored) ──
      // clipLossMult scales the car's super-clip intensity (RB22 0.78 clips lighter than W17/AMR26)
      const clipFactor = Math.max(emptyBattery ? 0.25 : 0, ersMode.superClipFactor) * clipLossMult;
      const wheelTargetKW = superClipCapKW * clipFactor * superClipRamp;
      const iceSafeWheelKW = iceKW > 0 ? iceKW * 0.90 : superClipCapKW;
      const rawWheelKW = Math.min(wheelTargetKW, iceSafeWheelKW);
      const esFromWheelKW = rawWheelKW * regenMechEff;
      const actualHarvestKW = Math.min(esFromWheelKW, maxMgukRegenKW, maxHarvestByCapKW, maxHarvestByTorqueKW);
      if (actualHarvestKW > 0.01) {
        const harvestedMJ = Math.min(maxHarvestThisStepMJ, (actualHarvestKW * safeDt) / 1000);
        const appliedEsKW = (harvestedMJ * 1000) / safeDt;
        car.batteryMJ = clamp(car.batteryMJ + harvestedMJ, 0, capMJ);
        car.lapHarvestMJ = Math.min(maxLapHarvestMJ, car.lapHarvestMJ + harvestedMJ);
        car.totalHarvestMJ += harvestedMJ;
        mgukKW = -appliedEsKW;
        wheelHarvestPowerKW = appliedEsKW / regenMechEff;
        superClipping = true;
        isDerating = true;
      }
    } else if (ptHarvestStrength > 0) {
      // ── Regen Path 3: Part-Throttle Regen (consistent REGEN_MECH_EFF) ──
      const spdFactor = clamp((speedKmh - 55) / 95, 0.2, 1.0);
      const wheelTargetKW = 95 * ersMode.harvestAggression * ptHarvestStrength * spdFactor;
      const iceSafeWheelKW = iceKW > 0 ? iceKW * 0.65 : 0;
      const rawWheelKW = Math.min(wheelTargetKW, iceSafeWheelKW);
      const esFromWheelKW = rawWheelKW * regenMechEff;
      const actualHarvestKW = Math.min(esFromWheelKW, maxMgukRegenKW, maxHarvestByCapKW, maxHarvestByTorqueKW);
      if (actualHarvestKW > 0.01) {
        const harvestedMJ = Math.min(maxHarvestThisStepMJ, (actualHarvestKW * safeDt) / 1000);
        const appliedEsKW = (harvestedMJ * 1000) / safeDt;
        car.batteryMJ = clamp(car.batteryMJ + harvestedMJ, 0, capMJ);
        car.lapHarvestMJ = Math.min(maxLapHarvestMJ, car.lapHarvestMJ + harvestedMJ);
        car.totalHarvestMJ += harvestedMJ;
        mgukKW = -appliedEsKW;
        wheelHarvestPowerKW = appliedEsKW / regenMechEff;
        liftRegen = true;
      }
    } else if (car.batteryMJ > BOOST_MIN_SOC_MJ) {
      // ── MGU-K Deployment (smoothly tapered before clip & part-throttle boundaries) ──
      const zoneCapKW =
        isAccelZone || boostActive || useOvertakeTaper ? maxMgukDeployKW : normalZoneKW;
      const throttleMap = clamp((throttle - 0.08) / 0.80, 0, 1);
      const deployFrac = clamp(safeNum(deployMode.powerFrac, 0.92), 0, 1);

      let targetKW = zoneCapKW * ersMode.deployScale * deployFrac * throttleMap;

      // Boost overrides deployMode/ersMode/normalZoneCap to full legal max
      if (boostActive) {
        const baseNormalKW = isAccelZone ? maxMgukDeployKW : normalZoneKW;
        const boostTargetKW = Math.min(maxMgukDeployKW, baseNormalKW + boostExtraKW) * throttleMap;
        targetKW = Math.max(targetKW, boostTargetKW);
      } else if (useOvertakeTaper && speedKmh > safeNum(spec.normalTaperStartKmh, 290)) {
        targetKW = Math.max(targetKW, maxMgukDeployKW * deployFrac * throttleMap);
      }

      // Low-speed launch torque ramp (anti-wheelspin < 50 km/h, softened in wet)
      const launchEndKmh = inWet ? 65 : 50;
      const launchBase = inWet ? 0.30 : 0.45;
      const launchRamp = speedKmh >= launchEndKmh ? 1.0 : launchBase + (1.0 - launchBase) * (speedKmh / launchEndKmh);

      targetKW *= activeTaper * wetDeployMult * launchRamp * preClipDeployMult * ptDeployBlend;

      if ((activeTaper < 0.99 || preClipDeployMult < 0.99) && throttle > 0.7) {
        isDerating = true;
      }
      if (boostActive && activeTaper <= 0.005) {
        car.boostActive = false;
      }

      // Clamp by 320 Nm crank torque limit BEFORE deducting ES energy (fixes energy leak!)
      const actualDeployKW = Math.min(targetKW, maxMgukDeployKW, maxDeployByBatteryKW, maxDeployByTorqueKW);
      if (actualDeployKW > 0.01) {
        const usedMJ = Math.min(car.batteryMJ, (actualDeployKW * safeDt) / 1000);
        const appliedDeployKW = (usedMJ * 1000) / safeDt;
        car.batteryMJ = clamp(car.batteryMJ - usedMJ, 0, capMJ);
        car.lapDeployMJ += usedMJ;
        car.totalDeployMJ += usedMJ;
        mgukKW = appliedDeployKW;

        if (useOvertakeTaper && speedKmh > safeNum(spec.normalTaperStartKmh, 290) && activeTaper > 0.01) {
          overtakeActive = true;
        }
      }
    } else {
      car.boostActive = false;
      isDerating = throttle > 0.7;
    }
  } else if (throttle > 0.5 && car.batteryMJ <= BOOST_MIN_SOC_MJ) {
    car.boostActive = false;
    isDerating = true;
  }

  // Final safety clamps on energy fields
  car.batteryMJ = clamp(car.batteryMJ, 0, capMJ);
  car.mgukKW = mgukKW;
  car.brakingRegen = brakingRegen;
  car.liftRegen = liftRegen;
  car.superClipping = superClipping;
  car.isDerating = isDerating;
  car.overtakeActive = overtakeActive;

  // ── 7. Convert Crank Power & Torque -> Longitudinal Wheel Force ──
  // Apply puEff cleanly ONCE here (no triple-stacking with ICE power/torque cap!)
  const effDrivetrain = DRIVETRAIN_EFF * puEff;
  let wheelForceN = 0;

  if (gear >= 1 && gearRatio > 0) {
    const totalRatio = gearRatio * CAR_CONSTANTS.finalDrive;

    const maxIceTorqueNm = (maxIceKW * 1000) / (10800 * TWO_PI_OVER_60) * 1.09;
    const iceTorqueNm = clamp((iceKW * 1000) / omegaCrank, 0, maxIceTorqueNm);

    // Seamless shift brief ICE ignition cut (MGU-K stays exact so zero ES mismatch)
    const shiftDip = car.shiftTimer > 0 && upshifted ? 0.78 : (car.shiftTimer > 0 ? 0.85 : 1.0);

    // MGU-K torque matches exact applied ES power (deploy) or exact wheel extract (regen)
    let driveMgukTorqueNm = 0;
    if (mgukKW > 0) {
      driveMgukTorqueNm = clamp((mgukKW * 1000) / omegaCrank, 0, MGUK_DEPLOY_TORQUE_LIMIT_NM);
    } else if (!brakingRegen && wheelHarvestPowerKW > 0) {
      driveMgukTorqueNm = -clamp((wheelHarvestPowerKW * 1000) / omegaCrank, 0, MGUK_REGEN_TORQUE_LIMIT_NM);
    }

    let netCrankTorqueNm = iceTorqueNm * shiftDip + driveMgukTorqueNm;
    // Keep super-clipping from driving negative net force on full throttle
    if (superClipping && iceTorqueNm > 0) {
      netCrankTorqueNm = Math.max(iceTorqueNm * 0.05, netCrankTorqueNm);
    }

    // Apply real 2026 per-car launchMult trait smoothly below 120 km/h
    const launchBlend =
      speedKmh <= LAUNCH_FADE_START_KMH
        ? 1.0
        : clamp((LAUNCH_FADE_END_KMH - speedKmh) / (LAUNCH_FADE_END_KMH - LAUNCH_FADE_START_KMH), 0, 1);
    const launchFactor = netCrankTorqueNm > 0 ? 1 + (launchMult - 1) * launchBlend : 1.0;

    wheelForceN = (netCrankTorqueNm * totalRatio * effDrivetrain) / CAR_CONSTANTS.wheelRadiusRearM;

    if (speedMs < 0.8 && wheelForceN < 0) {
      wheelForceN = 0;
    }

    // Raised ceiling [-6500, 19500] lets 1st/2nd gear PU differences show cleanly
    wheelForceN = clamp(wheelForceN, -6500, 19500) * launchFactor;
  }

  // ── 8. Adjustable Engine Braking Force (1=0.50x loose .. 5=1.50x strong bite) ──
  let engineBrakeN = 0;
  if (gear >= 1 && throttle < 0.08 && speedMs > 1.0) {
    const offScale = 1 - throttle / 0.08;
    const ebScale = 0.50 + (car.engineBrake - 1) * 0.25;
    const engBrakeKW = (18 + 52 * rpmNorm) * offScale * ebScale;
    engineBrakeN = clamp((engBrakeKW * 1000) / Math.max(speedMs, 4.0), 0, 4800);
  }

  // ── 9. Hydraulic Brake Fraction (Brake-by-Wire balance) ──
  const hydraulicBrakeFraction =
    brakeDemandN > 1e-3 ? clamp(1 - regenBrakeForceN / brakeDemandN, 0, 1) : 1.0;

  // ── 10. Rear / Lateral FIA Warning Light State ──
  const lightState = getRearLightState(car, wetnessVal);
  car.rearLightMode = lightState.mode;

  return {
    wheelForceN: Number.isFinite(wheelForceN) ? wheelForceN : 0,
    engineBrakeN: Number.isFinite(engineBrakeN) ? engineBrakeN : 0,
    regenBrakeForceN: Number.isFinite(regenBrakeForceN) ? regenBrakeForceN : 0,
    hydraulicBrakeFraction: Number.isFinite(hydraulicBrakeFraction) ? hydraulicBrakeFraction : 1.0,
    upshifted,
    downshifted,
    shiftPop,
  };
}
