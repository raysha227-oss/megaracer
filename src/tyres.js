/**
 * FIA 2026-2027 Formula 1 Simulation — Pirelli 18-inch Narrow Tyre Physics Model
 * Pure zero-dependency ES module. Safe for browser ESM and headless Node.js.
 *
 * Implements:
 * - Combined-slip Pacejka-lite magic formula traction circle (peak ~8-11% long.
 *   slip / ~6-8 deg lat. slip, graceful falloff past peak for catchable slides).
 * - Vertical load sensitivity (power-law diminishing marginal grip).
 * - Dual-node thermal model (core `temp` + faster `surfTemp`) with optimal plateau,
 *   cold rubber drop-off, overheating slip loss, and blistering wear spikes.
 * - Compound-specific wet water-clearing & aquaplaning physics (Slick / Inter / Wet).
 * - Surface friction/wear/thermal modifiers (ASPHALT, KERB, RUNOFF, GRAVEL, GRASS, PIT).
 * - Progressive wear degradation with strategic grip cliff past `compound.cliffWear`.
 * - Lockup detection & flat-spot accumulation at speed.
 */

import { CAR_CONSTANTS, SURFACE_PHYSICS, TYRE_COMPOUNDS, WET_THRESHOLDS } from './constants.js';

const DEG_TO_RAD = Math.PI / 180;

// Nominal static single-corner loads (~768 kg car + ~30 kg fuel @ 46/54 split)
const STATIC_TOTAL_LOAD_N = (768 + 30) * CAR_CONSTANTS.gravity;
const NOM_STATIC_FRONT_N = STATIC_TOTAL_LOAD_N * CAR_CONSTANTS.frontWeightDist * 0.5;
const NOM_STATIC_REAR_N = STATIC_TOTAL_LOAD_N * (1 - CAR_CONSTANTS.frontWeightDist) * 0.5;

// Nominal cornering vertical load (static + mid-speed 2026 aero) where mu == compound.peakGrip
const NOMINAL_REF_LOAD_N = 3500;
const LOAD_SENSITIVITY_EXP = 0.09; // mu scales as (loadN / 3500)^-0.09

// Combined-slip Pacejka-lite parameters (normalized so peak g(1.0) = 1.0)
// C = 1.40 gives stronger launch bite across 0.12-0.35 slip & ~0.81 sliding floor (catchable, NOT ice)
// E = -0.45 shapes smooth falloff past peak while keeping linear response crisp
const PACEJKA_C = 1.40;
const PACEJKA_E = -0.45;
// Solve B so B - E*(B - atan(B)) = tan(pi / (2 * C)) = 2.0777 -> B = 1.760
const PACEJKA_B = 1.760;
const BASE_PEAK_SLIP_RATIO = 0.095;              // 9.5% baseline longitudinal peak
const BASE_PEAK_SLIP_ANGLE_RAD = 8.0 * DEG_TO_RAD; // 8.0 deg baseline lateral peak

// 2026 narrow tyres: 375mm rear is 34% wider than 280mm front -> authentic positive understeer margin
const REAR_LAT_GRIP_MULT = 1.12;  // +12% rear lateral peak grip
const REAR_LAT_STIFF_MULT = 1.18; // +18% rear linear cornering stiffness C_alpha

// Thermal boundaries and clamping
const MIN_TYRE_TEMP_C = 15;
const MAX_TYRE_TEMP_C = 195;

// Extra wet slip penalty per surface (base grip, wearMult, heatMult come directly from SURFACE_PHYSICS)
const SURFACE_WET_DROP = {
  ASPHALT: 0.00,
  PIT:     0.04,
  KERB:    0.14,
  RUNOFF:  0.06,
  GRASS:   0.12,
  GRAVEL:  0.06,
};

// Derived once at module load so constants.js remains the single source of truth
const SURFACE_PROPS = Object.fromEntries(
  Object.keys(SURFACE_PHYSICS).map((id) => {
    const sp = SURFACE_PHYSICS[id];
    return [id, {
      grip: sp.grip,
      wear: sp.wearMult,
      heat: sp.heatMult,
      wetExtraDrop: SURFACE_WET_DROP[id] ?? 0,
    }];
  })
);

function clamp(v, lo, hi) {
  if (v !== v) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function resolveCompound(compoundOrId) {
  if (compoundOrId && typeof compoundOrId === 'object' && compoundOrId.peakGrip !== undefined) {
    return compoundOrId;
  }
  if (typeof compoundOrId === 'string' && TYRE_COMPOUNDS[compoundOrId]) {
    return TYRE_COMPOUNDS[compoundOrId];
  }
  return TYRE_COMPOUNDS.MEDIUM;
}

function resolveSurface(surface) {
  return (surface && SURFACE_PROPS[surface]) || SURFACE_PROPS.ASPHALT;
}

function makeCorner(startTemp, initLoad, axle) {
  return {
    axle,
    temp: startTemp,
    surfTemp: startTemp,
    wear: 0,
    flatSpot: 0,
    slip: 0,
    lockup: 0,
    load: initLoad,
  };
}

/**
 * Thermal grip multiplier from effective rubber temperature (55% core + 45% surface).
 * Returns exactly 1.0 inside [optTempMin, optTempMax].
 */
function computeThermalFactor(effTemp, optMin, optMax) {
  if (effTemp < optMin) {
    const t = clamp((optMin - effTemp) / 55, 0, 1);
    return 1.0 - 0.26 * (0.65 * t + 0.35 * t * t);
  }
  if (effTemp > optMax) {
    const t = clamp((effTemp - optMax) / 48, 0, 1);
    return 1.0 - 0.28 * (0.55 * t + 0.45 * t * t);
  }
  return 1.0;
}

/**
 * Wear degradation multiplier including sharp strategic cliff past compound.cliffWear.
 * Monotonically decreasing from 1.0 (fresh) -> 0.88 (at cliff) -> 0.42 (exhausted).
 */
function computeWearFactor(wear, cliffWear) {
  const w = clamp(wear, 0, 1);
  const cliff = clamp(cliffWear, 0.25, 0.95);
  if (w <= cliff) {
    const norm = w / cliff;
    return 1.0 - 0.12 * (0.45 * norm + 0.55 * norm * norm);
  }
  const over = (w - cliff) / (1.0 - cliff);
  return 0.88 - 0.46 * (0.55 * over + 0.45 * Math.pow(over, 1.8));
}

/**
 * Compound-specific wet water-clearing & aquaplaning curve.
 * - Slicks (SOFT/MEDIUM/HARD): peak on dry, steep aquaplaning drop beyond wetness 0.25.
 * - INTER: shines across 0.18-0.65 wetness, lower mechanical grip on dry.
 * - WET: dominates above 0.60 wetness, poor dry baseline.
 */
function computeWetFactor(compound, wetness) {
  const w = clamp(wetness, 0, 1);
  const id = compound.id;
  const interPeakEnd = WET_THRESHOLDS.wetOpt + 0.02;  // 0.62
  const interRampEnd = WET_THRESHOLDS.interOpt + 0.06; // 0.32

  if (id === 'INTER') {
    if (w <= interRampEnd) {
      // Dry block squirm (0.90) warming smoothly up to optimal damp clearing (0.96)
      const u = w / interRampEnd;
      return 0.90 + 0.06 * Math.sin(u * Math.PI * 0.5);
    }
    if (w <= interPeakEnd) {
      // Productive operating band from 0.32 -> 0.62 (0.96 -> 0.84)
      const u = (w - interRampEnd) / (interPeakEnd - interRampEnd);
      return 0.96 - 0.12 * u * u;
    }
    // Groove saturation beyond 0.62 -> rapid water lift in heavy standing water
    const over = (w - interPeakEnd) / (1.0 - interPeakEnd);
    return clamp(0.84 - 0.38 * (0.72 * over + 0.28 * over * over), 0.42, 0.84);
  }

  if (id === 'WET') {
    if (w <= interPeakEnd) {
      // Deep tread squirm on dry (0.78) ramping to peak water evacuation (0.95)
      const u = w / interPeakEnd;
      return 0.78 + 0.17 * Math.sin(u * Math.PI * 0.5);
    }
    // Dominates standing water >= wetOpt (0.60), gentle taper only at monsoon extremes
    const over = (w - interPeakEnd) / (1.0 - interPeakEnd);
    return clamp(0.95 - 0.12 * over * over, 0.80, 0.95);
  }

  // Slick compounds (SOFT / MEDIUM / HARD): zero drainage grooves
  const effBonus = (compound.wetEfficiency || 0.20) - 0.20; // slight C5/C3/C1 spread
  const dampLoss = 1.0 - 0.56 * w;
  const aqua = Math.max(0, w - (WET_THRESHOLDS.interOn - 0.08)); // onset 0.10
  const aquaSq = aqua * aqua;
  // Steep Hill sigmoid onset: crosses INTER near interOn (0.18-0.20), collapses past 0.25
  const aquaMult = 1.0 - 0.72 * (aquaSq / (aquaSq + 0.028));
  const floor = 0.17 + 0.08 * (compound.wetEfficiency || 0.20) - 0.03 * w;
  return clamp(dampLoss * aquaMult + effBonus * w * 0.35, floor, 1.0);
}

/**
 * Normalized Pacejka-lite curve g(s): 0 at s=0, peaks at g(1.0)=1.0,
 * decays smoothly to ~0.81 sliding floor for strong launch traction & catchable slides.
 */
function pacejkaNormalized(s) {
  if (s <= 0) return 0;
  const bs = PACEJKA_B * s;
  const phi = bs - PACEJKA_E * (bs - Math.atan(bs));
  return Math.sin(PACEJKA_C * Math.atan(phi));
}

/**
 * Create a fresh 4-corner Pirelli 2026 tyre set.
 * @param {string} compoundId - 'SOFT' | 'MEDIUM' | 'HARD' | 'INTER' | 'WET'
 * @returns {{ fl: object, fr: object, rl: object, rr: object }}
 */
export function createTyreSet(compoundId) {
  const compound = resolveCompound(compoundId);
  const t = compound.startTemp;
  return {
    fl: makeCorner(t, NOM_STATIC_FRONT_N, 'front'),
    fr: makeCorner(t, NOM_STATIC_FRONT_N, 'front'),
    rl: makeCorner(t, NOM_STATIC_REAR_N, 'rear'),
    rr: makeCorner(t, NOM_STATIC_REAR_N, 'rear'),
  };
}

/**
 * Swap a car onto a fresh set of the specified compound and reset aggregate stats.
 * @param {object} car
 * @param {string} compoundId
 * @returns {{ fl: object, fr: object, rl: object, rr: object }}
 */
export function fitTyreCompound(car, compoundId) {
  const compound = resolveCompound(compoundId);
  car.tyreCompound = compound.id;
  car.tyres = createTyreSet(compound.id);
  car.avgTyreTemp = compound.startTemp;
  car.avgTyreWear = 0;
  car.tyreCliff = false;
  return car.tyres;
}

/**
 * Compute single-corner combined-slip tyre forces using Pacejka-lite magic formula.
 *
 * Sign convention:
 * - `slipRatio > 0` (wheelspin / drive) -> `fxN > 0` (forward force).
 * - `slipRatio < 0` (braking / lockup) -> `fxN < 0` (retarding force).
 * - `slipAngleRad = atan2(v_lat_wheel, |v_lon_wheel|)` -> `fyN` opposes `slipAngleRad`
 *   (restoring lateral force; positive slip angle gives negative fyN).
 *
 * @param {object} corner - { temp, surfTemp, wear, flatSpot, slip, lockup, load }
 * @param {object|string} compound - TYRE_COMPOUNDS entry or compound ID string
 * @param {number} loadN - vertical normal load on this wheel (N)
 * @param {number} slipRatio - longitudinal slip ratio (kappa)
 * @param {number} slipAngleRad - lateral slip angle in radians (alpha)
 * @param {number} wetness - track surface wetness [0..1]
 * @param {string} surface - 'ASPHALT'|'KERB'|'RUNOFF'|'GRAVEL'|'GRASS'|'PIT'
 * @returns {{ fxN: number, fyN: number, mu: number, slipMag: number, lockup: number, overheated: boolean, cold: boolean }}
 */
export function computeCornerGrip(corner, compound, loadN, slipRatio, slipAngleRad, wetness, surface) {
  const comp = resolveCompound(compound);
  const surf = resolveSurface(surface);

  const safeLoad = Number.isFinite(loadN) ? loadN : 0;
  const w = clamp(Number.isFinite(wetness) ? wetness : 0, 0, 1);
  const kappa = clamp(Number.isFinite(slipRatio) ? slipRatio : 0, -4.0, 4.0);
  const alpha = clamp(Number.isFinite(slipAngleRad) ? slipAngleRad : 0, -Math.PI * 0.5, Math.PI * 0.5);

  const coreTemp = corner && Number.isFinite(corner.temp) ? corner.temp : comp.startTemp;
  const surfTemp = corner && Number.isFinite(corner.surfTemp) ? corner.surfTemp : coreTemp;
  const wear = corner && Number.isFinite(corner.wear) ? corner.wear : 0;
  const flatSpot = corner && Number.isFinite(corner.flatSpot) ? corner.flatSpot : 0;

  const effTemp = 0.55 * coreTemp + 0.45 * surfTemp;
  const cold = effTemp < comp.optTempMin;
  const overheated = effTemp > comp.optTempMax;
  const lockup = kappa < -0.22 ? clamp((-kappa - 0.22) / 0.48, 0, 1) : 0;

  if (safeLoad <= 1e-3) {
    return { fxN: 0, fyN: 0, mu: 0, slipMag: 0, lockup, overheated, cold };
  }

  // Peak slip shifts slightly with compound tread stiffness (~8.9%-10.4% long, ~7.1-8.8 deg lat)
  // Rear 375mm tyres carry +12% lateral peak grip & +18% cornering stiffness vs 280mm fronts
  const isRear = corner?.axle === 'rear';
  const rearLatGrip = isRear ? REAR_LAT_GRIP_MULT : 1.0;
  const rearPeakAngleScale = isRear ? (REAR_LAT_GRIP_MULT / REAR_LAT_STIFF_MULT) : 1.0;

  const stiffScale = clamp(1.0 / (0.65 + 0.35 * (comp.stiffness || 1.0)), 0.88, 1.15);
  const peakSlipX = BASE_PEAK_SLIP_RATIO * stiffScale;
  const peakSlipY = BASE_PEAK_SLIP_ANGLE_RAD * stiffScale * rearPeakAngleScale;

  const sx = kappa / peakSlipX;
  const sy = alpha / peakSlipY;
  const slipMag = Math.hypot(sx, sy);

  // Load sensitivity: mu decreases mildly under higher vertical loads so transfer matters
  const loadNorm = clamp(safeLoad / NOMINAL_REF_LOAD_N, 0.15, 4.5);
  const loadFactor = clamp(Math.pow(loadNorm, -LOAD_SENSITIVITY_EXP), 0.82, 1.19);

  const thermalFactor = computeThermalFactor(effTemp, comp.optTempMin, comp.optTempMax);
  const wearFactor = computeWearFactor(wear, comp.cliffWear);
  const wetFactor = computeWetFactor(comp, w);
  const surfaceFactor = surf.grip * (1.0 - surf.wetExtraDrop * w);
  const flatSpotFactor = 1.0 - 0.09 * clamp(flatSpot, 0, 1);

  const mu = Math.max(0.08, comp.peakGrip * loadFactor * thermalFactor * wearFactor * wetFactor * surfaceFactor * flatSpotFactor);

  if (slipMag < 1e-6) {
    return { fxN: 0, fyN: 0, mu, slipMag: 0, lockup, overheated, cold };
  }

  // Mild extra breakaway loss for slicks sliding heavily on standing water
  const isSlick = comp.id !== 'INTER' && comp.id !== 'WET';
  const aquaOnset = WET_THRESHOLDS.wetRaceDeclared + 0.05; // 0.25
  const aquaSlidePenalty = isSlick && w > aquaOnset && slipMag > 1.0
    ? clamp(1.0 - 0.20 * (w - aquaOnset) * clamp((slipMag - 1.0) / 3.0, 0, 1), 0.82, 1.0)
    : 1.0;

  // Loose gravel stones scrub extra speed/grip when sliding or spinning wheels
  const isGravel = surface === 'GRAVEL';
  const gravelSlidePenalty = isGravel && slipMag > 0.7
    ? clamp(1.0 - 0.14 * (slipMag - 0.7), 0.78, 1.0)
    : 1.0;

  const baseMaxN = safeLoad * mu * aquaSlidePenalty * gravelSlidePenalty;
  const gx = pacejkaNormalized(slipMag) / slipMag;
  let fxNorm = sx * gx;

  // Two-stage smooth Pacejka-lite combined-slip lateral retention:
  // - Moderate throttle (kappa 0.15..0.36): keeps ~0.42..0.75 lateral grip so INTERMEDIATE TC
  //   slides progressively and catchably!
  // - Heavy wheelspin (kappa > 0.45, PRO TC OFF): breaks rear lateral grip sharply into real spin-outs.
  // - Trail braking (kappa < 0): retains strong 0.85 longitudinal/lateral lockup coupling.
  const sLat = Math.hypot(sx * (kappa < 0 ? 0.85 : 0.18), sy);
  let fyNorm = sLat > 1e-6 ? -sy * (pacejkaNormalized(sLat) / sLat) : 0;
  if (kappa > 0) {
    const tMod = clamp((kappa - 0.06) / 0.30, 0, 1);
    const modRetain = 1.0 - 0.34 * (tMod * tMod * (3 - 2 * tMod));
    const tSpin = clamp((kappa - 0.38) / 0.16, 0, 1);
    const spinDrop = 1.0 - 0.80 * (tSpin * tSpin * (3 - 2 * tSpin));
    fyNorm *= modRetain * spinDrop;
  }

  // Softly bound combined envelope so diagonal slip never exceeds realistic tyre capacity
  const env = Math.hypot(fxNorm, fyNorm);
  if (env > 1.06) {
    const invEnv = 1.06 / env;
    fxNorm *= invEnv;
    fyNorm *= invEnv;
  }

  const fxN = fxNorm * baseMaxN;
  const fyN = fyNorm * baseMaxN * rearLatGrip;
  const reportedSlipMag = isGravel ? slipMag * 1.15 : slipMag;

  return { fxN, fyN, mu, slipMag: reportedSlipMag, lockup, overheated, cold };
}

/**
 * Advance a single corner's dual-node temperatures, wear, and flat-spot state.
 */
function stepSingleCorner(
  corner,
  comp,
  surf,
  isGravel,
  dt,
  w,
  speed,
  dKm,
  brakeLoad,
  driveLoad,
  nomLoad,
  trackTemp,
  airTemp,
  coolSinkTemp,
  wetCoolMult,
  dryHeatMult,
  dryWearMult,
  wetLubrication,
  teamWearMult
) {
  const loadVal = Number.isFinite(corner.load) && corner.load > 0 ? corner.load : nomLoad;
  const loadRatio = clamp(loadVal / nomLoad, 0.20, 3.20);
  const slipMag = clamp(Number.isFinite(corner.slip) ? Math.abs(corner.slip) : 0, 0, 3.5);
  const lockupVal = clamp(Number.isFinite(corner.lockup) ? corner.lockup : 0, 0, 1);

  const coreT = clamp(Number.isFinite(corner.temp) ? corner.temp : comp.startTemp, MIN_TYRE_TEMP_C, MAX_TYRE_TEMP_C);
  const surfT = clamp(Number.isFinite(corner.surfTemp) ? corner.surfTemp : coreT, MIN_TYRE_TEMP_C, MAX_TYRE_TEMP_C);
  const currWear = clamp(Number.isFinite(corner.wear) ? corner.wear : 0, 0, 1);
  const currFlat = clamp(Number.isFinite(corner.flatSpot) ? corner.flatSpot : 0, 0, 1);

  // Heat generation into fast-responding tread surface (deg C / s)
  // Soft/wet compounds have lower thermal inertia (heatRate scales responsiveness more than equilibrium)
  const heatScale = 0.74 + 0.26 * comp.heatRate;
  const flexHeat = 0.044 * loadRatio * speed;
  const slipHeat = 0.088 * loadRatio * slipMag * speed;
  const lockHeat = speed > 10 ? 28.0 * lockupVal * clamp(speed / 60, 0.25, 1.5) : 0;
  const brakeHeat = 9.5 * brakeLoad * clamp(speed / 45, 0.1, 1.8);
  const driveHeat = 3.2 * driveLoad * clamp(speed / 45, 0.1, 1.8);

  // Heavy erratic surface heating jitter when spinning wheels or scrubbing in a gravel trap
  let gravelSpinActivity = 0;
  let gravelSpinHeat = 0;
  if (isGravel) {
    gravelSpinActivity = clamp(driveLoad * 1.4 + Math.max(0, slipMag - 0.25) * 0.65, 0, 2.2);
    if (gravelSpinActivity > 0.12) {
      const jitterWave = 0.5 + 0.5 * Math.sin(surfT * 37.3 + coreT * 19.7 + speed * 5.13 + currWear * 91.7);
      const jitter = 0.65 + 0.85 * jitterWave;
      gravelSpinHeat = (16.0 * gravelSpinActivity + 0.18 * gravelSpinActivity * speed) * jitter;
    }
  }

  const totalSurfHeat = (flexHeat + slipHeat + brakeHeat + driveHeat) * heatScale * surf.heat * dryHeatMult
    + lockHeat * surf.heat
    + gravelSpinHeat;

  // Convective + track + spray cooling
  const surfCoolCoeff = comp.coolRate * (0.044 + 0.00142 * speed) * wetCoolMult;
  const coreCoolCoeff = comp.coolRate * (0.0075 + 0.00024 * speed) * (1.0 + 0.55 * w);

  // Asymmetric dual-node conduction (surface has ~1/3 thermal mass of carcass core)
  const tempDiff = surfT - coreT;
  const kSurfToCore = 0.17;
  const kCoreToSurf = 0.058;

  // Semi-implicit step prevents overshoot on stiff cooling terms even at large dt
  const surfRate = totalSurfHeat - surfCoolCoeff * (surfT - coolSinkTemp) - kSurfToCore * tempDiff;
  const coreRate = kCoreToSurf * tempDiff - coreCoolCoeff * (coreT - airTemp) + 0.0085 * heatScale * loadRatio * speed * dryHeatMult;

  const nextSurfT = clamp(surfT + surfRate * dt, MIN_TYRE_TEMP_C, MAX_TYRE_TEMP_C);
  const nextCoreT = clamp(coreT + coreRate * dt, MIN_TYRE_TEMP_C, MAX_TYRE_TEMP_C);

  // Effective temperature drives blistering wear & cold graining
  const effTemp = 0.55 * nextCoreT + 0.45 * nextSurfT;
  let blisterMult = 1.0;
  if (effTemp > comp.optTempMax) {
    const over = effTemp - comp.optTempMax;
    blisterMult = clamp(1.0 + 0.038 * over + 0.0012 * over * over, 1.0, 6.0);
  }
  let coldGrainMult = 1.0;
  if (effTemp < comp.optTempMin - 12) {
    coldGrainMult = 1.0 + clamp((comp.optTempMin - 12 - effTemp) / 40, 0, 0.5);
  }

  // Distance-based tread wear (scaled by compound, load, slip, surface, temp, and 2026 car trait)
  const loadWearMult = Math.pow(loadRatio, 0.72);
  const slipWearMult = clamp(1.0 + 1.35 * Math.max(0, slipMag - 0.15), 1.0, 4.5);
  let wearDelta = dKm * comp.wearRatePerKm * loadWearMult * slipWearMult * surf.wear * blisterMult * coldGrainMult * dryWearMult * wetLubrication * teamWearMult;

  // Extra abrasive stone churn wear while spinning wheels in gravel
  if (isGravel && gravelSpinActivity > 0.2) {
    wearDelta += 0.004 * gravelSpinActivity * teamWearMult * dt;
  }

  // Flat-spot accumulation and instant scrape wear when locked up at speed
  let nextFlat = currFlat;
  if (lockupVal > 0 && speed > 12) {
    const speedScale = clamp(speed / 55, 0.25, 1.5);
    const flatRate = 0.085 * lockupVal * speedScale * surf.wear * (1.0 - 0.35 * w);
    nextFlat = clamp(currFlat + flatRate * dt, 0, 1);
    wearDelta += 0.0045 * lockupVal * speedScale * surf.wear * dt;
  }

  // Decay stale lockup flag gently when off the brakes (physics overwrites when active)
  const nextLockup = brakeLoad < 0.01 ? Math.max(0, lockupVal - dt * 6.0) : lockupVal;

  corner.temp = nextCoreT;
  corner.surfTemp = nextSurfT;
  corner.wear = clamp(currWear + wearDelta, 0, 1);
  corner.flatSpot = nextFlat;
  corner.lockup = nextLockup;
}

/**
 * Step thermal, wear, and flat-spot physics for all 4 tyres on a car.
 * Mutates car.tyres and summary fields in-place with zero heap allocations.
 *
 * @param {object} car
 * @param {number} dt - timestep (s)
 * @param {number} wetness - track wetness [0..1]
 * @param {string} surface - current primary surface
 * @param {number} vx - car forward velocity (m/s)
 * @param {number} vy - car rightward velocity (m/s)
 * @param {number} brakeNorm - normalized brake input [0..1]
 * @param {number} throttleNorm - normalized throttle input [0..1]
 * @param {number} distanceDeltaM - distance covered during this step (m)
 */
export function stepTyres(car, dt, wetness, surface, vx, vy, brakeNorm, throttleNorm, distanceDeltaM) {
  if (!car || !car.tyres || !Number.isFinite(dt) || dt <= 0) return;

  const stepDt = clamp(dt, 0, 0.1);
  const comp = resolveCompound(car.tyreCompound);
  const surfaceId = surface || car.surface;
  const surf = resolveSurface(surfaceId);
  const isGravel = surfaceId === 'GRAVEL';
  const w = clamp(Number.isFinite(wetness) ? wetness : 0, 0, 1);
  const rawTeamWearMult = car.team?.traits?.tyreWearMult;
  const teamWearMult = clamp(Number.isFinite(rawTeamWearMult) ? rawTeamWearMult : 1.0, 0.5, 2.0);

  const safeVx = Number.isFinite(vx) ? vx : 0;
  const safeVy = Number.isFinite(vy) ? vy : 0;
  const speed = Math.hypot(safeVx, safeVy);

  const brake = clamp(Number.isFinite(brakeNorm) ? brakeNorm : 0, 0, 1);
  const throttle = clamp(Number.isFinite(throttleNorm) ? throttleNorm : 0, 0, 1);

  // Guard against lap-wrap jumps or negative distanceDeltaM
  const rawDist = Number.isFinite(distanceDeltaM) ? Math.abs(distanceDeltaM) : speed * stepDt;
  const maxStepDist = Math.max(0.5, speed * stepDt * 2.0 + 0.5);
  const dKm = clamp(rawDist, 0, Math.min(20, maxStepDist)) * 0.001;

  // Environmental temperatures (wet track significantly cooler)
  const trackTemp = 34.0 - 16.0 * w;
  const airTemp = 27.0 - 11.0 * w;
  const coolSinkTemp = 0.60 * trackTemp + 0.40 * airTemp;

  // Compound-specific wet cooling & dry overheating/shredding multipliers
  const isWet = comp.id === 'WET';
  const isInter = comp.id === 'INTER';
  const wetCoolMult = isWet
    ? 1.0 + 0.78 * w
    : isInter
      ? 1.0 + 1.05 * w
      : 1.0 + 1.75 * w;

  let dryHeatMult = 1.0;
  let dryWearMult = 1.0;
  if (comp.dryOverheatMult) {
    const dryness = clamp(1.0 - w / (WET_THRESHOLDS.interOpt + 0.02), 0, 1);
    dryHeatMult = 1.0 + (comp.dryOverheatMult - 1.0) * 0.65 * Math.pow(dryness, 1.3);
    dryWearMult = 1.0 + (comp.dryOverheatMult - 1.0) * 1.15 * Math.pow(dryness, 1.2);
  }
  const wetLubrication = 1.0 - 0.18 * w;

  // Axle brake bias & drive allocation
  const brakeBias = clamp(
    Number.isFinite(car.brakeBias) ? car.brakeBias : CAR_CONSTANTS.defaultBrakeBias,
    CAR_CONSTANTS.minBrakeBias,
    CAR_CONSTANTS.maxBrakeBias
  );
  const diffLock = clamp(
    Number.isFinite(car.diffLock) ? car.diffLock : CAR_CONSTANTS.defaultDiffLock,
    0.25,
    0.90
  );
  const frontBrake = brake * brakeBias;
  const rearBrake = brake * (1.0 - brakeBias);
  const rearDrive = throttle * (0.94 + 0.12 * diffLock);

  const tyres = car.tyres;
  const fl = tyres.fl;
  const fr = tyres.fr;
  const rl = tyres.rl;
  const rr = tyres.rr;

  stepSingleCorner(
    fl, comp, surf, isGravel, stepDt, w, speed, dKm, frontBrake, 0, NOM_STATIC_FRONT_N,
    trackTemp, airTemp, coolSinkTemp, wetCoolMult, dryHeatMult, dryWearMult, wetLubrication, teamWearMult
  );
  stepSingleCorner(
    fr, comp, surf, isGravel, stepDt, w, speed, dKm, frontBrake, 0, NOM_STATIC_FRONT_N,
    trackTemp, airTemp, coolSinkTemp, wetCoolMult, dryHeatMult, dryWearMult, wetLubrication, teamWearMult
  );
  stepSingleCorner(
    rl, comp, surf, isGravel, stepDt, w, speed, dKm, rearBrake, rearDrive, NOM_STATIC_REAR_N,
    trackTemp, airTemp, coolSinkTemp, wetCoolMult, dryHeatMult, dryWearMult, wetLubrication, teamWearMult
  );
  stepSingleCorner(
    rr, comp, surf, isGravel, stepDt, w, speed, dKm, rearBrake, rearDrive, NOM_STATIC_REAR_N,
    trackTemp, airTemp, coolSinkTemp, wetCoolMult, dryHeatMult, dryWearMult, wetLubrication, teamWearMult
  );

  // Update car-level summary telemetry
  car.avgTyreTemp = (fl.temp + fr.temp + rl.temp + rr.temp) * 0.25;
  car.avgTyreWear = (fl.wear + fr.wear + rl.wear + rr.wear) * 0.25;
  const maxWear = Math.max(fl.wear, fr.wear, rl.wear, rr.wear);
  car.tyreCliff = car.avgTyreWear >= comp.cliffWear || maxWear >= comp.cliffWear + 0.04;
}

/**
 * Recommend the optimal Pirelli compound for the current track wetness.
 * @param {number} wetness - track surface wetness [0..1]
 * @returns {'MEDIUM'|'INTER'|'WET'}
 */
export function getRecommendedTyre(wetness) {
  const w = clamp(Number.isFinite(wetness) ? wetness : 0, 0, 1);
  if (w < WET_THRESHOLDS.interOn) return 'MEDIUM';
  if (w < WET_THRESHOLDS.wetOpt) return 'INTER';
  return 'WET';
}
