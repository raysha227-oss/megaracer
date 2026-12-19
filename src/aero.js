/**
 * FIA 2026-2027 Formula 1 Active Aerodynamics, Slipstream & Dirty Air
 * Zero-dependency pure ES module. Safe for browser ES modules and Node.js ESM.
 *
 * Implements dual-wing Active Aero:
 *   - Corner Mode (Z-mode, aeroOpen = 0): high downforce (Cl_A ~ 3.55), high drag (Cd_A ~ 1.12)
 *   - Straight Mode (X-mode, aeroOpen = 1): low drag (Cd_A ~ 0.74), low downforce (Cl_A ~ 1.55)
 *     with forward center-of-pressure shift so braking with open flaps feels edgy.
 *   - Supports MANUAL and AUTO modes (AERO_MODES): stays open through steering and gentle
 *     throttle lifts/feathering, closing only on manual close, heavy braking
 *     (brake > drsHardBrakeCloseThreshold), zone exit, or heavy rain
 *     (wetness >= WET_THRESHOLDS.aeroWetLockout). Manual close in AUTO overrides auto-reopen
 *     for the rest of the current zone.
 *   - Applies 2026 per-chassis aero traits (downforceMult, dragMult) and lightweight
 *     damage effects (wingDamage, floorDamage).
 *   - Exact FIA actuator ramp rates (300 ms for 2026 specs, 400 ms for 2027 spec).
 *   - Traffic aerodynamics: slipstream drag tow (5..85m, <2.6m lat, up to -22% drag)
 *     and 2026 reduced dirty-air wake (5..28m, <3.5m lat, up to -24% front downforce).
 */

import { CAR_CONSTANTS, WET_THRESHOLDS } from './constants.js';

// Effective aerodynamic areas (C_L * A and C_D * A in m^2)
const CL_A_CORNER = 3.55;
const CL_A_STRAIGHT = 1.55;
const CD_A_CORNER = 1.12;
const CD_A_STRAIGHT = 0.74;

// Front axle share of total clean-air downforce (static weight dist = 0.46)
// Z-mode keeps the rear planted; X-mode unloads the rear wing slightly more than
// the floor/front, shifting CoP forward and making hard braking with open wings edgy.
const COP_FRONT_CORNER = 0.445;
const COP_FRONT_STRAIGHT = 0.490;

// FIA Active Aero legality thresholds & actuator fallback
const DEFAULT_TRANSITION_SEC = 0.30;
const HARD_BRAKE_CLOSE_THRESHOLD = Number.isFinite(CAR_CONSTANTS.drsHardBrakeCloseThreshold)
  ? CAR_CONSTANTS.drsHardBrakeCloseThreshold
  : 0.35;
const MIN_SPEED_MS = 28.0;       // 100.8 km/h
const WET_LOCKOUT_THRESHOLD = Number.isFinite(WET_THRESHOLDS?.aeroWetLockout)
  ? WET_THRESHOLDS.aeroWetLockout
  : 0.68;

// Car aero damage penalties (0..1 damage state)
const WING_DAMAGE_FRONT_DF_CUT = 0.32;
const WING_DAMAGE_DRAG_ADD = 0.10;
const FLOOR_DAMAGE_DF_CUT = 0.22;

// Traffic aero envelopes (m) & peak multipliers
// Min gap 5.0m (car length 5.45m) prevents false tow/wake when side-by-side.
const SLIPSTREAM_MIN_GAP_M = 5.0;
const SLIPSTREAM_MAX_GAP_M = 85.0;
const SLIPSTREAM_LAT_CORE_M = 0.5;
const SLIPSTREAM_MAX_LAT_M = 2.6;
const SLIPSTREAM_MAX_DRAG_CUT = 0.22;

const DIRTY_AIR_MIN_GAP_M = 5.0;
const DIRTY_AIR_MAX_GAP_M = 28.0;
const DIRTY_AIR_LAT_CORE_M = 0.8;
const DIRTY_AIR_MAX_LAT_M = 3.5;
const DIRTY_AIR_MAX_FRONT_CUT = 0.24;
const DIRTY_AIR_MAX_REAR_CUT = 0.07;

// Secondary car compounding inside multi-car trains (fraction of remaining headroom)
const TRAIN_SLIP_BONUS = 0.12;
const TRAIN_WAKE_BONUS = 0.15;

// Speed fade-in for wake formation (prevents false tow/wake while stationary on grid)
const WAKE_SPEED_ZERO_MS = 2.0;
const WAKE_SPEED_FULL_MS = 15.0;

// Numerical safety clamps
const MAX_SPEED_MS = 160.0;
const MAX_DT_SEC = 1.0;
const HALF_RHO = 0.5 * CAR_CONSTANTS.airDensity;

// Module-level zero-allocation scalar transfer registers (written & read synchronously)
let _dragN = 0;
let _downforceN = 0;
let _frontDF = 0;
let _rearDF = 0;
let _copFrontFrac = COP_FRONT_CORNER;

function clampFinite(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function smoothstep01(t) {
  return t * t * (3 - 2 * t);
}

/**
 * Pure scalar aero evaluation storing results in module registers (zero allocations).
 */
function evaluateAeroScalars(car, regSpec, speedMs) {
  const rawSpeed = Number.isFinite(speedMs)
    ? speedMs
    : (car && Number.isFinite(car.speed) ? car.speed : 0);
  const v = clampFinite(rawSpeed, 0, MAX_SPEED_MS, 0);

  const open = car ? clampFinite(car.aeroOpen, 0, 1, 0) : 0;
  const slipstream = car ? clampFinite(car.slipstreamFactor, 0, 1, 0) : 0;
  const dirtyAir = car ? clampFinite(car.dirtyAirFactor, 0, 1, 0) : 0;

  const baseDfScale = (regSpec && Number.isFinite(regSpec.baseDownforceScale) && regSpec.baseDownforceScale > 0)
    ? regSpec.baseDownforceScale
    : 1.0;
  const baseCdScale = (regSpec && Number.isFinite(regSpec.baseDragScale) && regSpec.baseDragScale > 0)
    ? regSpec.baseDragScale
    : 1.0;

  const teamAeroEff = (car && car.team && Number.isFinite(car.team.aeroEff))
    ? clampFinite(car.team.aeroEff, 0.7, 1.3, 1.0)
    : 1.0;

  const traits = (car && car.team && car.team.traits) ? car.team.traits : null;
  const downforceMult = (traits && Number.isFinite(traits.downforceMult))
    ? clampFinite(traits.downforceMult, 0.7, 1.3, 1.0)
    : 1.0;
  const dragMult = (traits && Number.isFinite(traits.dragMult))
    ? clampFinite(traits.dragMult, 0.7, 1.3, 1.0)
    : 1.0;

  // Higher aero efficiency lifts downforce directly and trims drag slightly (exact 1.0 at aeroEff = 1.0)
  const dragEffMult = clampFinite(1.0 + (1.0 - teamAeroEff) * 0.6, 0.94, 1.06, 1.0);

  const clA = (CL_A_CORNER + (CL_A_STRAIGHT - CL_A_CORNER) * open) * baseDfScale * teamAeroEff * downforceMult;
  const cdA = (CD_A_CORNER + (CD_A_STRAIGHT - CD_A_CORNER) * open) * baseCdScale * dragEffMult * dragMult;

  const wingDmg = car ? clampFinite(car.wingDamage, 0, 1, 0) : 0;
  const floorDmg = car ? clampFinite(car.floorDamage, 0, 1, 0) : 0;

  const q = HALF_RHO * v * v;
  const dragN = q * cdA * (1.0 - SLIPSTREAM_MAX_DRAG_CUT * slipstream) * (1.0 + WING_DAMAGE_DRAG_ADD * wingDmg);

  const baseDownforceN = q * clA;
  const baseCopFront = COP_FRONT_CORNER + (COP_FRONT_STRAIGHT - COP_FRONT_CORNER) * open;
  const floorDfMult = 1.0 - FLOOR_DAMAGE_DF_CUT * floorDmg;

  const frontDF = baseDownforceN * baseCopFront
    * (1.0 - DIRTY_AIR_MAX_FRONT_CUT * dirtyAir)
    * (1.0 - WING_DAMAGE_FRONT_DF_CUT * wingDmg)
    * floorDfMult;
  const rearDF = baseDownforceN * (1.0 - baseCopFront)
    * (1.0 - DIRTY_AIR_MAX_REAR_CUT * dirtyAir)
    * floorDfMult;
  const downforceN = frontDF + rearDF;
  const copFrontFrac = downforceN > 1e-6 ? frontDF / downforceN : baseCopFront;

  _dragN = Number.isFinite(dragN) ? dragN : 0;
  _downforceN = Number.isFinite(downforceN) ? downforceN : 0;
  _frontDF = Number.isFinite(frontDF) ? frontDF : 0;
  _rearDF = Number.isFinite(rearDF) ? rearDF : 0;
  _copFrontFrac = Number.isFinite(copFrontFrac) ? copFrontFrac : baseCopFront;
}

/**
 * Computes instantaneous aerodynamic drag, downforce, axle split, and center of pressure.
 * Pass optional `out` object in hot loops to avoid allocations.
 *
 * @param {object} car
 * @param {object} regSpec
 * @param {number} speedMs
 * @param {object} [out]
 * @returns {{ dragN: number, downforceN: number, frontDF: number, rearDF: number, copFrontFrac: number }}
 */
export function getAeroForces(car, regSpec, speedMs, out) {
  evaluateAeroScalars(car, regSpec, speedMs);
  if (out) {
    out.dragN = _dragN;
    out.downforceN = _downforceN;
    out.frontDF = _frontDF;
    out.rearDF = _rearDF;
    out.copFrontFrac = _copFrontFrac;
    return out;
  }
  return {
    dragN: _dragN,
    downforceN: _downforceN,
    frontDF: _frontDF,
    rearDF: _rearDF,
    copFrontFrac: _copFrontFrac,
  };
}

/**
 * Steps dual-wing Active Aero actuator and updates aerodynamic forces on `car`.
 * Zero per-frame allocations.
 *
 * @param {object} car
 * @param {number} dt
 * @param {object} regSpec
 * @param {object|null} trackSample
 * @param {number} wetness
 */
export function stepActiveAero(car, dt, regSpec, trackSample, wetness) {
  if (!car) return;

  const safeDt = clampFinite(dt, 0, MAX_DT_SEC, 0);
  const wet = clampFinite(wetness, 0, 1, 0);
  const speed = clampFinite(car.speed, 0, MAX_SPEED_MS, 0);
  const brake = clampFinite(car.brake, 0, 1, 0);
  const prevOpen = clampFinite(car.aeroOpen, 0, 1, 0);
  const aeroMode = car.aeroMode === 'AUTO' ? 'AUTO' : 'MANUAL';
  let requested = Boolean(car.aeroRequested);

  const transitionSec = (regSpec && Number.isFinite(regSpec.aeroTransitionSec) && regSpec.aeroTransitionSec > 0.01)
    ? regSpec.aeroTransitionSec
    : DEFAULT_TRANSITION_SEC;

  const inZone = Boolean(trackSample && trackSample.activeAeroZone);
  const inPitLane = Boolean(car.inPitLane);
  const wasInZone = Boolean(car.inAeroZone);
  const speedLegal = speed > MIN_SPEED_MS;
  const prevCloseReason = typeof car.aeroForceCloseReason === 'string' ? car.aeroForceCloseReason : '';

  // Gentle manual-close override tracking in AUTO mode:
  // resets when leaving the zone, switching to MANUAL, or manually re-opening.
  let autoOverride = Boolean(car.aeroAutoOverride);
  if (!inZone || aeroMode !== 'AUTO' || requested) {
    autoOverride = false;
  } else if (wasInZone && prevOpen > 0.0001 && !requested && prevCloseReason === '') {
    autoOverride = true;
  }

  // Real F1 DRS/Active Aero safety closure rules: NEVER close on steering or gentle throttle lift.
  // Close only on heavy rain (>= 0.68), hard braking (> 0.35), zone exit, or explicit manual close.
  let blockReason = '';
  if (wet >= WET_LOCKOUT_THRESHOLD) {
    blockReason = 'WET';
  } else if (brake > HARD_BRAKE_CLOSE_THRESHOLD) {
    blockReason = 'BRAKE';
  } else if (!inZone || inPitLane) {
    blockReason = 'ZONE_END';
  }

  // AUTO mode automatically opens in legal Straight Mode zones unless manually closed in this zone
  if (
    aeroMode === 'AUTO' &&
    !autoOverride &&
    blockReason === '' &&
    speedLegal
  ) {
    requested = true;
  }

  const canOpen = blockReason === '' && speedLegal;
  const wasActiveOrRequested = prevOpen > 0.0001 || requested;

  let nextRequested = requested;
  let closeReason = prevCloseReason;

  if (blockReason !== '') {
    if (wasActiveOrRequested) {
      closeReason = blockReason;
      nextRequested = false;
    } else if (closeReason !== blockReason) {
      // Clear stale reason once the triggering condition ends and wings are fully closed
      closeReason = '';
    }
  } else {
    // No blocking condition: clear any previous forced-close reason (request stays armed if speed <= 28 m/s)
    closeReason = '';
  }

  const targetOpen = (canOpen && nextRequested) ? 1.0 : 0.0;
  const maxStep = safeDt / transitionSec;

  let nextOpen = prevOpen;
  if (targetOpen > prevOpen) {
    nextOpen = prevOpen + maxStep;
    if (nextOpen > 1.0) nextOpen = 1.0;
  } else if (targetOpen < prevOpen) {
    nextOpen = prevOpen - maxStep;
    if (nextOpen < 0.0) nextOpen = 0.0;
  }

  car.inAeroZone = inZone;
  car.aeroAutoOverride = autoOverride;
  car.aeroRequested = nextRequested;
  car.aeroOpen = nextOpen;
  car.aeroForceCloseReason = closeReason;

  // Refresh cached aero forces directly from scalar registers (zero allocation)
  evaluateAeroScalars(car, regSpec, speed);
  car.dragN = _dragN;
  car.downforceN = _downforceN;
  car.frontDownforceN = _frontDF;
  car.rearDownforceN = _rearDF;
}

/**
 * Computes slipstream drag reduction and dirty-air front downforce washout
 * from traffic ahead on track. Handles S/F line wraparound with zero allocations.
 *
 * @param {object} car
 * @param {Array<object>} allCars
 * @param {object} track
 */
export function computeTrafficAero(car, allCars, track) {
  if (!car) return;

  if (
    !allCars ||
    !track ||
    !Number.isFinite(track.length) ||
    track.length <= 0 ||
    !Number.isFinite(car.s) ||
    !Number.isFinite(car.d) ||
    car.inPitLane
  ) {
    car.slipstreamFactor = 0;
    car.dirtyAirFactor = 0;
    return;
  }

  // Wake vanishes when car is nearly stationary (e.g., sitting on start grid).
  // Omit gate only if car.speed is undefined (minimal geometry test mocks).
  let speedGate = 1.0;
  if (Number.isFinite(car.speed)) {
    if (car.speed <= WAKE_SPEED_ZERO_MS) {
      car.slipstreamFactor = 0;
      car.dirtyAirFactor = 0;
      return;
    }
    if (car.speed < WAKE_SPEED_FULL_MS) {
      speedGate = (car.speed - WAKE_SPEED_ZERO_MS) / (WAKE_SPEED_FULL_MS - WAKE_SPEED_ZERO_MS);
    }
  }

  const trackLen = track.length;
  const carS = car.s;
  const carD = car.d;
  const slipLongSpan = SLIPSTREAM_MAX_GAP_M - SLIPSTREAM_MIN_GAP_M;
  const dirtyLongSpan = DIRTY_AIR_MAX_GAP_M - DIRTY_AIR_MIN_GAP_M;
  const slipLatSpan = SLIPSTREAM_MAX_LAT_M - SLIPSTREAM_LAT_CORE_M;
  const dirtyLatSpan = DIRTY_AIR_MAX_LAT_M - DIRTY_AIR_LAT_CORE_M;

  let maxSlip = 0;
  let secondSlip = 0;
  let maxDirty = 0;
  let secondDirty = 0;

  for (let i = 0, n = allCars.length; i < n; i++) {
    const other = allCars[i];
    if (!other || other === car || other.inPitLane) continue;
    if (!Number.isFinite(other.s) || !Number.isFinite(other.d)) continue;

    // Positive wrapped forward gap along track centerline
    let gap = (other.s - carS) % trackLen;
    if (gap < 0) gap += trackLen;

    if (gap < SLIPSTREAM_MIN_GAP_M || gap > SLIPSTREAM_MAX_GAP_M) continue;

    const latDist = Math.abs(other.d - carD);
    if (latDist >= DIRTY_AIR_MAX_LAT_M) continue;

    // Slipstream tow: 5..85m ahead, < 2.6m lateral
    if (latDist < SLIPSTREAM_MAX_LAT_M) {
      const longNorm = 1.0 - (gap - SLIPSTREAM_MIN_GAP_M) / slipLongSpan;
      const longFactor = Math.pow(longNorm > 0 ? longNorm : 0, 0.72);
      const uLat = latDist <= SLIPSTREAM_LAT_CORE_M
        ? 0.0
        : (latDist - SLIPSTREAM_LAT_CORE_M) / slipLatSpan;
      const latFactor = 1.0 - smoothstep01(uLat);
      const sFactor = longFactor * latFactor * speedGate;

      if (sFactor > maxSlip) {
        secondSlip = maxSlip;
        maxSlip = sFactor;
      } else if (sFactor > secondSlip) {
        secondSlip = sFactor;
      }
    }

    // Dirty air wake: 5..28m ahead, < 3.5m lateral
    if (gap <= DIRTY_AIR_MAX_GAP_M) {
      const longNorm = 1.0 - (gap - DIRTY_AIR_MIN_GAP_M) / dirtyLongSpan;
      const longFactor = Math.pow(longNorm > 0 ? longNorm : 0, 0.85);
      const uLat = latDist <= DIRTY_AIR_LAT_CORE_M
        ? 0.0
        : (latDist - DIRTY_AIR_LAT_CORE_M) / dirtyLatSpan;
      const latFactor = 1.0 - smoothstep01(uLat);
      const dFactor = longFactor * latFactor * speedGate;

      if (dFactor > maxDirty) {
        secondDirty = maxDirty;
        maxDirty = dFactor;
      } else if (dFactor > secondDirty) {
        secondDirty = dFactor;
      }
    }
  }

  const slipTotal = maxSlip + secondSlip * TRAIN_SLIP_BONUS * (1.0 - maxSlip);
  const dirtyTotal = maxDirty + secondDirty * TRAIN_WAKE_BONUS * (1.0 - maxDirty);

  car.slipstreamFactor = clampFinite(slipTotal, 0, 1, 0);
  car.dirtyAirFactor = clampFinite(dirtyTotal, 0, 1, 0);
}
