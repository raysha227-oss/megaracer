/**
 * FIA 2026-2027 Formula 1 Simulation — Race Director & Sporting Regulations
 *
 * Pure, zero-dependency ES module safe for both browsers and headless Node.js.
 * Single owner of `car.totalDistance` progression.
 *
 * Handles:
 *  - 3 Weekend Sessions: PRACTICE (solo/sparse), QUALI (Out-Lap -> Hotlap -> Grid), RACE (5-light start)
 *  - Authentic 5-red-light FIA start procedure (1.0s intervals, 0.4-1.9s hold)
 *  - Throttle-evade-proof jump-start detection (>0.35m displacement or >0.5 m/s)
 *  - Staggered 2x2 starting grid behind the S/F line (default player P10)
 *  - Sector splits (S1/S2/S3) with broadcast purple / green / yellow tracking
 *  - 2026 Overtake Mode (<1.0s) detection (excluding pit-lane cars)
 *  - FIA track limits (fast-cut 0.22s, gravel/spin exempt, B&W on 3, +5s on 4+)
 *  - Mandatory dry 2-compound rule (>=2 distinct dry compounds unless wetRaceDeclared or wet tyre fitted)
 *  - Pit-lane drive-through & quick pit service (2.2-2.9s + 2.2s wing repair) & pitExit clearing
 *  - Venue climate weather (REALISTIC rainChance) & calm-dry VARIABLE storm start (~65s dry)
 *  - Analytical AI finish projection on player finish (no frozen classification/penalties)
 *  - GREEN / YELLOW (9.5 m/s hairpin-safe, spin/gravel) / BLUE (top-3 lappers) / CHEQUERED flags
 */

import {
  CAR_CONSTANTS,
  DIFFICULTY_PRESETS,
  SESSION_MODES,
  TRACK_LIST,
  TYRE_COMPOUNDS,
  WEATHER_PRESETS,
  WET_THRESHOLDS,
} from './constants.js';
import { getGapDistance, sampleTrack } from './tracks.js';
import { resetLapEnergy } from './powerunit.js';
import { fitTyreCompound, getRecommendedTyre } from './tyres.js';

const GRID_LONGITUDINAL_M = 8.0;
const GRID_LATERAL_M = 2.4;
const LIGHT_INTERVAL_SEC = 1.0;            // Authentic FIA 1.0s interval per red light
const LIGHTS_ALL_ON_SEC = LIGHT_INTERVAL_SEC * 5; // 5.0s
const JUMP_START_DISP_M = 0.35;
const JUMP_START_SPEED_MS = 0.5;
const TRACK_LIMIT_HOLD_SEC = 0.35;
const TRACK_LIMIT_FAST_HOLD_SEC = 0.22;    // Tighter hold when cutting at >45 m/s
const TRACK_LIMIT_FAST_SPEED_MS = 45.0;
const TRACK_LIMIT_CORNER_DIST_M = 140;
const TRACK_LIMIT_COOLDOWN_SEC = 4.0;
const OVERTAKE_GAP_SEC = 1.0;
const BLUE_FLAG_DIST_M = 25.0;
const BLUE_FLAG_PASS_M = 10.0;
const YELLOW_SPEED_THRESHOLD_MS = 9.5;     // Hairpin-safe (avoids Monaco false yellows)
const QUALI_OUTLAP_BACK_M = 450.0;
const QUALI_ROLLING_SPEED_MS = 190 / 3.6;  // ~52.78 m/s (190 km/h)
const VARIABLE_INITIAL_DRY_SEC = 65.0;
const WING_REPAIR_THRESHOLD = 0.25;
const WING_REPAIR_EXTRA_SEC = 2.2;
const MAX_RADIO_QUEUE = 5;

const DRY_COMPOUNDS = new Set(['SOFT', 'MEDIUM', 'HARD']);
const WET_COMPOUNDS = new Set(['INTER', 'WET']);

function clamp(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function finiteOr(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

function wrapS(s, len) {
  if (!(len > 1e-6)) return 0;
  const r = s % len;
  return r < 0 ? r + len : r;
}

function safeTrackLength(track, raceState = null) {
  return Math.max(100, finiteOr(track?.length ?? raceState?.trackLength, 5500));
}

function getSessionMode(config) {
  const raw = typeof config?.sessionMode === 'string' ? config.sessionMode.toUpperCase() : 'RACE';
  return SESSION_MODES[raw] ? raw : 'RACE';
}

function findTrackClimate(track, config) {
  if (track?.climate && typeof track.climate === 'object') {
    return track.climate;
  }
  const id = track?.id || config?.trackId;
  if (id) {
    for (let i = 0; i < TRACK_LIST.length; i++) {
      if (TRACK_LIST[i].id === id && TRACK_LIST[i].climate) {
        return TRACK_LIST[i].climate;
      }
    }
  }
  return { rainChance: 0.25, trackTempC: 30, label: 'Temperate' };
}

function getWeatherPreset(config) {
  const w = config?.weather;
  if (w && typeof w === 'object') {
    const startWetness = clamp(finiteOr(w.startWetness, 0), 0, 1);
    return {
      id: w.id || (w.useClimate ? 'REALISTIC' : w.dynamic ? 'VARIABLE' : startWetness >= WET_THRESHOLDS.wetOpt ? 'WET' : startWetness >= WET_THRESHOLDS.interOpt ? 'DAMP' : 'DRY'),
      startWetness,
      dynamic: !!w.dynamic,
      useClimate: !!w.useClimate,
    };
  }
  if (typeof w === 'string') {
    const key = w.toUpperCase();
    if (WEATHER_PRESETS[key]) return WEATHER_PRESETS[key];
  }
  return WEATHER_PRESETS.DRY;
}

function getWetnessBand(wetness) {
  if (wetness >= WET_THRESHOLDS.wetOpt) return 'WET';
  if (wetness >= WET_THRESHOLDS.interOpt) return 'INTER';
  return 'DRY';
}

function initWeatherFromPreset(preset, climate) {
  if (preset.useClimate) {
    const rainChance = clamp(finiteOr(climate?.rainChance, 0.25), 0, 1);
    const roll = Math.random();
    if (roll < rainChance * 0.28) {
      // Starting damp/wet directly based on venue rain probability
      const startWet = clamp(0.24 + Math.random() * 0.26 * (0.6 + rainChance * 0.6), 0.22, 0.65);
      const targetWet = clamp(0.36 + rainChance * 0.42, 0.36, 0.88);
      return {
        startWetness: startWet,
        weatherTarget: targetWet,
        weatherDynamic: true,
        weatherStage: 1,
        weatherNextChangeSec: 55,
        rainRate: clamp(startWet * 0.65, 0.2, 0.7),
        rainChance,
        climateWillRain: true,
      };
    }
    if (roll < rainChance) {
      // Begins dry, authentic shower arrives later in session
      return {
        startWetness: 0.0,
        weatherTarget: 0.0,
        weatherDynamic: true,
        weatherStage: 0,
        weatherNextChangeSec: 48 + Math.random() * 32,
        rainRate: 0.0,
        rainChance,
        climateWillRain: true,
      };
    }
    // Venue stays dry
    return {
      startWetness: 0.0,
      weatherTarget: 0.0,
      weatherDynamic: false,
      weatherStage: 0,
      weatherNextChangeSec: 9999,
      rainRate: 0.0,
      rainChance,
      climateWillRain: false,
    };
  }

  const startWet = clamp(finiteOr(preset.startWetness, 0), 0, 1);
  if (preset.dynamic) {
    // Calm dry opening (~65s) before dynamic storm rolls in
    return {
      startWetness: startWet,
      weatherTarget: startWet,
      weatherDynamic: true,
      weatherStage: 0,
      weatherNextChangeSec: VARIABLE_INITIAL_DRY_SEC,
      rainRate: 0.0,
      rainChance: 1.0,
      climateWillRain: true,
    };
  }

  return {
    startWetness: startWet,
    weatherTarget: startWet,
    weatherDynamic: false,
    weatherStage: 0,
    weatherNextChangeSec: 9999,
    rainRate: startWet >= WET_THRESHOLDS.wetOpt ? 0.8 : startWet >= WET_THRESHOLDS.interOpt ? 0.28 : 0.0,
    rainChance: startWet >= WET_THRESHOLDS.interOn ? 1.0 : 0.0,
    climateWillRain: startWet >= WET_THRESHOLDS.interOn,
  };
}

function normalizeCompoundId(compoundId, wetness) {
  if (typeof compoundId === 'string') {
    const upper = compoundId.toUpperCase();
    if (TYRE_COMPOUNDS[upper]) return upper;
  }
  const rec = getRecommendedTyre(clamp(finiteOr(wetness, 0), 0, 1));
  return TYRE_COMPOUNDS[rec] ? rec : 'MEDIUM';
}

function getSectorEnds(track, trackLen, outArr) {
  const sectors = track?.sectors;
  let s1 = trackLen / 3;
  let s2 = (trackLen * 2) / 3;
  if (Array.isArray(sectors) && sectors.length >= 2) {
    const first = sectors[0];
    const second = sectors[1];
    if (typeof first === 'number' && typeof second === 'number') {
      if (sectors.length >= 3 && first < trackLen * 0.02 && typeof sectors[2] === 'number') {
        // tracks.js format: sector START distances [0, s1End, s2End]
        s1 = second;
        s2 = sectors[2];
      } else {
        // End distances [s1End, s2End, trackLen]
        s1 = first;
        s2 = second;
      }
    } else if (first && typeof first === 'object' && second && typeof second === 'object') {
      s1 = finiteOr(first.endS, s1);
      s2 = finiteOr(second.endS, s2);
    }
  }
  outArr[0] = clamp(s1, trackLen * 0.05, trackLen * 0.85);
  outArr[1] = clamp(s2, outArr[0] + trackLen * 0.05, trackLen * 0.96);
  outArr[2] = trackLen;
  return outArr;
}

function getSectorIndex(s, sectorEnds, trackLen) {
  const ws = wrapS(finiteOr(s, 0), trackLen);
  if (ws < sectorEnds[0]) return 0;
  if (ws < sectorEnds[1]) return 1;
  return 2;
}

function crossedSForward(prevS, currS, targetS, trackLen) {
  let ds = currS - prevS;
  if (ds < -trackLen * 0.5) ds += trackLen;
  else if (ds > trackLen * 0.5) return false; // moved backward across wrap
  if (ds <= 0) return false;
  const relTarget = wrapS(targetS - prevS, trackLen);
  return relTarget > 0 && relTarget <= ds;
}

function signedForwardDelta(fromS, toS, trackLen) {
  let ds = toS - fromS;
  if (ds < -trackLen * 0.5) ds += trackLen;
  else if (ds > trackLen * 0.5) ds -= trackLen;
  return ds;
}

function formatLapShort(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '--:--.---';
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  const whole = Math.floor(rem);
  const ms = Math.floor((rem - whole) * 1000);
  const wStr = whole < 10 ? `0${whole}` : `${whole}`;
  const mStr = ms < 10 ? `00${ms}` : ms < 100 ? `0${ms}` : `${ms}`;
  return `${mins}:${wStr}.${mStr}`;
}

function setPenaltyToast(raceState, text, severity = 'penalty', ttl = 4.2) {
  if (!raceState) return;
  const dur = Math.max(0.5, finiteOr(ttl, 4.2));
  raceState.playerPenaltyToast = {
    text: String(text),
    severity,
    ttl: dur,
    maxTtl: dur,
  };
}

function ensureCarTimingArrays(car) {
  if (!Array.isArray(car.sectorTimes) || car.sectorTimes.length < 3) {
    car.sectorTimes = [null, null, null];
  }
  if (!Array.isArray(car.personalBestSectors) || car.personalBestSectors.length < 3) {
    car.personalBestSectors = [null, null, null];
  }
  if (!Array.isArray(car.lastSectorColors) || car.lastSectorColors.length < 3) {
    car.lastSectorColors = ['', '', ''];
  }
  if (!Array.isArray(car.sectorStartTimes) || car.sectorStartTimes.length < 3) {
    car.sectorStartTimes = [0, 0, 0];
  }
}

function ensureUsedCompounds(car) {
  if (!Array.isArray(car.usedCompounds)) {
    car.usedCompounds = car.tyreCompound ? [car.tyreCompound] : [];
  }
  return car.usedCompounds;
}

/**
 * Checks whether a car has satisfied the FIA mandatory dry 2-compound rule.
 * Exempt in PRACTICE/QUALI, when wetRaceDeclared latched true, or if INTER/WET fitted.
 */
function hasSatisfiedMandatoryDryRule(car, raceState) {
  if (raceState.sessionMode !== 'RACE') return true;
  if (raceState.wetRaceDeclared) return true;
  const used = ensureUsedCompounds(car);
  let dryCount = 0;
  const seen = new Set();
  for (let i = 0; i < used.length; i++) {
    const c = used[i];
    if (WET_COMPOUNDS.has(c)) return true;
    if (DRY_COMPOUNDS.has(c) && !seen.has(c)) {
      seen.add(c);
      dryCount++;
    }
  }
  return dryCount >= 2;
}

function hasFittedTwoDryOrWet(car) {
  const used = ensureUsedCompounds(car);
  let dryCount = 0;
  const seen = new Set();
  for (let i = 0; i < used.length; i++) {
    const c = used[i];
    if (WET_COMPOUNDS.has(c)) return true;
    if (DRY_COMPOUNDS.has(c) && !seen.has(c)) {
      seen.add(c);
      dryCount++;
    }
  }
  return dryCount >= 2;
}

function applyMandatoryPitPenaltyIfNeeded(car, raceState) {
  if (!car || car._mandatoryPenaltyChecked) return;
  car._mandatoryPenaltyChecked = true;
  if (raceState.sessionMode !== 'RACE' || (raceState.lapLimit > 0 && raceState.lapLimit <= 1)) return;
  if (hasSatisfiedMandatoryDryRule(car, raceState)) {
    car.mandatoryPitDone = true;
    return;
  }
  car.penaltySec = finiteOr(car.penaltySec, 0) + 30;
  if (car.isPlayer) {
    pushRadio(raceState, 'MANDATORY PIT SKIPPED • +30S PENALTY', 'penalty', 5.5);
    setPenaltyToast(raceState, 'MANDATORY PIT  +30.0s', 'penalty', 5.0);
  }
}

function recordSector(raceState, car, sectorIdx, raceTime) {
  ensureCarTimingArrays(car);
  const startT = finiteOr(car.sectorStartTimes[sectorIdx], 0);
  const secTime = raceTime - startT;
  if (!(secTime > 0.25) || !Number.isFinite(secTime)) return;

  const prevSessionBest = raceState.sessionBestSectors[sectorIdx];
  const prevPersonalBest = car.personalBestSectors[sectorIdx];
  let color = 'yellow';

  if (prevSessionBest === null || secTime < prevSessionBest) {
    color = 'purple';
    raceState.sessionBestSectors[sectorIdx] = secTime;
    raceState.sessionBestSectorDrivers[sectorIdx] = car.driver?.code || '';
    if (prevPersonalBest === null || secTime < prevPersonalBest) {
      car.personalBestSectors[sectorIdx] = secTime;
    }
  } else if (prevPersonalBest === null || secTime < prevPersonalBest) {
    color = 'green';
    car.personalBestSectors[sectorIdx] = secTime;
  }

  car.sectorTimes[sectorIdx] = secTime;
  car.lastSectorColors[sectorIdx] = color;
}

function resetTyreCornerConditions(car) {
  if (!car?.tyres) return;
  const corners = ['fl', 'fr', 'rl', 'rr'];
  for (let i = 0; i < 4; i++) {
    const c = car.tyres[corners[i]];
    if (c) {
      c.wear = 0;
      c.flatSpot = 0;
      c.lockup = 0;
      c.slip = 0;
    }
  }
  car.avgTyreWear = 0;
  car.tyreCliff = false;
}

function beginPitService(car, raceState, compoundId, isQuick) {
  const target = normalizeCompoundId(compoundId ?? car.nextPitCompound, raceState?.wetness ?? 0);
  let stopDur = 2.2 + Math.random() * 0.7; // Authentic 2.2-2.9s stationary wheel-gun stop
  const needsWingRepair = finiteOr(car.wingDamage, 0) > WING_REPAIR_THRESHOLD;
  if (needsWingRepair) {
    stopDur += WING_REPAIR_EXTRA_SEC;
  }

  car.pitRequested = false;
  car.nextPitCompound = target;
  car.pitState = 'STOPPING';
  car.pitTimer = stopDur;
  car._pitServiceTotal = stopDur;
  car._pitWasQuick = !!isQuick;
  car._replacingWing = needsWingRepair;
  car._doneClearTimer = 0;
  car.pitLimiter = true;
  car.inPitLane = true;
  return target;
}

function updateDynamicWeather(raceState, dt) {
  const current = clamp(finiteOr(raceState.wetness, 0), 0, 1);

  if (!raceState.weatherDynamic) {
    raceState.wetness = current;
    raceState.weatherTarget = current;
    raceState.rainRate = current >= WET_THRESHOLDS.wetOpt
      ? 0.8
      : current >= WET_THRESHOLDS.interOpt
        ? 0.28
        : 0.0;
    if (current >= WET_THRESHOLDS.wetRaceDeclared) {
      raceState.wetRaceDeclared = true;
    }
    return;
  }

  raceState.weatherTimer = finiteOr(raceState.weatherTimer, 0) + dt;
  const stage = raceState.weatherStage | 0;

  if (raceState.weatherTimer >= finiteOr(raceState.weatherNextChangeSec, VARIABLE_INITIAL_DRY_SEC)) {
    raceState.weatherTimer = 0;
    const rc = clamp(finiteOr(raceState.rainChance, 1.0), 0, 1);
    if (stage === 0) {
      // Calm dry opening -> incoming shower (inter crossover)
      raceState.weatherStage = 1;
      raceState.weatherTarget = clamp(0.42 + rc * 0.14, 0.42, 0.58);
      raceState.weatherNextChangeSec = 55;
      raceState._rainApproachAlerted = false;
    } else if (stage === 1) {
      // Shower -> heavier rain (scaled by venue climate)
      raceState.weatherStage = 2;
      raceState.weatherTarget = clamp(0.55 + rc * 0.33, 0.55, 0.88);
      raceState.weatherNextChangeSec = 60;
    } else if (stage === 2) {
      // Peak rain -> easing / drying line
      raceState.weatherStage = 3;
      raceState.weatherTarget = 0.32;
      raceState.weatherNextChangeSec = 65;
    } else {
      // Drying line -> dry again; only cycle into another shower if climate supports it
      raceState.weatherStage = 0;
      raceState.weatherTarget = 0.04;
      raceState._rainApproachAlerted = false;
      if (Math.random() > clamp(rc * 1.4, 0.0, 1.0)) {
        raceState.weatherDynamic = false;
        raceState.weatherNextChangeSec = 9999;
      } else {
        raceState.weatherNextChangeSec = VARIABLE_INITIAL_DRY_SEC + 15 + (1 - rc) * 60;
      }
    }
  }

  const target = clamp(finiteOr(raceState.weatherTarget, current), 0, 1);
  const prevBand = raceState.weatherLastBand || getWetnessBand(current);
  let next = current;

  if (target > current) {
    next = Math.min(target, current + 0.012 * dt); // Rain wets faster than drying line clears
  } else if (target < current) {
    next = Math.max(target, current - 0.008 * dt);
  }

  raceState.wetness = clamp(next, 0, 1);

  if (raceState.wetness >= WET_THRESHOLDS.wetRaceDeclared) {
    raceState.wetRaceDeclared = true;
  }

  // Smooth rain precipitation intensity leading the wetness curve (stops raining while drying!)
  let targetRain = 0;
  if (target > raceState.wetness + 0.02) {
    targetRain = clamp((target - raceState.wetness) * 2.2 + 0.22, 0.22, 1.0);
  } else if (target >= raceState.wetness - 0.02 && raceState.wetness >= WET_THRESHOLDS.wetOpt + 0.1) {
    targetRain = 0.55;
  } else if (target >= raceState.wetness - 0.02 && target >= WET_THRESHOLDS.interOpt + 0.18 && raceState.wetness >= WET_THRESHOLDS.interOpt + 0.14) {
    targetRain = 0.22;
  }
  const rainRate = clamp(finiteOr(raceState.rainRate, 0), 0, 1);
  raceState.rainRate = clamp(rainRate + (targetRain - rainRate) * clamp(dt * 0.6, 0, 1), 0, 1);

  // Crossover radio alerts
  if (
    target >= WET_THRESHOLDS.wetDeployCap &&
    raceState.wetness >= WET_THRESHOLDS.interOn - 0.04 &&
    raceState.wetness < WET_THRESHOLDS.interOn &&
    !raceState._rainApproachAlerted
  ) {
    raceState._rainApproachAlerted = true;
    pushRadio(raceState, 'RAIN APPROACHING • INTER WINDOW', 'warning', 4.5);
  }

  const newBand = getWetnessBand(raceState.wetness);
  if (newBand !== prevBand) {
    raceState.weatherLastBand = newBand;
    if (prevBand === 'DRY' && newBand === 'INTER') {
      pushRadio(raceState, 'TRACK DAMP • INTERS OPTIMAL', 'warning', 4.5);
    } else if (prevBand === 'INTER' && newBand === 'WET') {
      pushRadio(raceState, 'HEAVY RAIN • FULL WET WINDOW', 'warning', 4.5);
    } else if (prevBand === 'WET' && newBand === 'INTER') {
      pushRadio(raceState, 'RAIN EASING • INTER WINDOW', 'info', 4.2);
    } else if (prevBand === 'INTER' && newBand === 'DRY') {
      pushRadio(raceState, 'DRYING LINE • SLICK WINDOW', 'info', 4.2);
    }
  }
}

function estimatePoleLapSec(track, wetness, config) {
  const trackLen = safeTrackLength(track);
  const km = trackLen / 1000;
  const corners = finiteOr(track?.totalCorners, 15);
  const cornersPerKm = clamp(corners / Math.max(2.0, km), 1.5, 6.2);
  const baseAvgSpeedMs = clamp(76.5 - (cornersPerKm - 1.8) * 6.5, 45.0, 74.0);
  const wetMult = 1.0 + clamp(finiteOr(wetness, 0), 0, 1) * 0.16;
  const diffKey = typeof config?.difficulty === 'string' ? config.difficulty.toUpperCase() : 'PRO';
  const diffPace = finiteOr(DIFFICULTY_PRESETS[diffKey]?.aiPaceMult, 1.0);
  const diffScale = diffPace > 0.5 ? Math.pow(1.0 / diffPace, 0.35) : 1.0;
  return (trackLen / baseAvgSpeedMs) * wetMult * diffScale;
}

function finalizeQualiGrid(raceState, cars, activeTrack) {
  const carList = Array.isArray(cars) ? cars : [];
  const basePoleSec = estimatePoleLapSec(activeTrack, raceState.wetness, raceState.config);

  let topPace = 0.01;
  for (let i = 0; i < carList.length; i++) {
    const c = carList[i];
    if (!c) continue;
    const p = clamp(finiteOr(c.team?.basePace, 1.0), 0.90, 1.08) *
      clamp(finiteOr(c.driver?.skill, 1.0), 0.90, 1.08);
    if (p > topPace) topPace = p;
  }

  for (let i = 0; i < carList.length; i++) {
    const c = carList[i];
    if (!c) continue;
    if (!c.isPlayer) {
      const pace = clamp(finiteOr(c.team?.basePace, 1.0), 0.90, 1.08) *
        clamp(finiteOr(c.driver?.skill, 1.0), 0.90, 1.08);
      const consistency = clamp(finiteOr(c.driver?.consistency, 0.90), 0.65, 1.0);
      const paceRatio = Math.max(0.95, topPace / Math.max(0.85, pace));
      // Compound delta vs track wetness
      let tyreMult = 1.0;
      const comp = c.tyreCompound || 'SOFT';
      if (raceState.wetness >= WET_THRESHOLDS.wetOpt) {
        tyreMult = comp === 'WET' ? 1.0 : comp === 'INTER' ? 1.045 : 1.18;
      } else if (raceState.wetness >= WET_THRESHOLDS.interOpt) {
        tyreMult = comp === 'INTER' ? 1.0 : comp === 'WET' ? 1.03 : 1.12;
      } else {
        tyreMult = comp === 'SOFT' ? 1.0 : comp === 'MEDIUM' ? 1.008 : comp === 'HARD' ? 1.016 : 1.09;
      }
      const jitter = (Math.random() - 0.5) * 0.005 * (2.0 - consistency);
      const simTime = basePoleSec * Math.pow(paceRatio, 0.65) * tyreMult * (1.0 + jitter);
      if (!Number.isFinite(c.qualiTime) || c.qualiTime <= 0 || simTime < c.qualiTime) {
        c.qualiTime = simTime;
      }
      c.lastLapTime = c.qualiTime;
      c.bestLapTime = c.qualiTime;
      c.qualiPhase = 'DONE';
      c.finished = true;
      c.finishTime = c.qualiTime;
    } else if (!Number.isFinite(c.qualiTime) || c.qualiTime <= 0) {
      c.qualiTime = basePoleSec * 1.12;
      c.finishTime = c.qualiTime;
    }
  }

  const cls = raceState.classification;
  cls.length = 0;
  for (let i = 0; i < carList.length; i++) {
    if (carList[i]) cls.push(carList[i]);
  }
  cls.sort((a, b) => {
    const qa = Number.isFinite(a.qualiTime) && a.qualiTime > 0 ? a.qualiTime : Infinity;
    const qb = Number.isFinite(b.qualiTime) && b.qualiTime > 0 ? b.qualiTime : Infinity;
    if (qa !== qb) return qa - qb;
    return (a.index ?? 0) - (b.index ?? 0);
  });

  const poleTime = cls.length > 0 && Number.isFinite(cls[0].qualiTime) ? cls[0].qualiTime : 0;
  if (poleTime > 0) {
    raceState.sessionBestLap = poleTime;
    raceState.sessionBestDriverCode = cls[0].driver?.code || '';
    raceState.fastestLapCarId = cls[0].id;
  }

  const grid = [];
  for (let i = 0; i < cls.length; i++) {
    const c = cls[i];
    const qt = Number.isFinite(c.qualiTime) ? c.qualiTime : poleTime;
    const gap = i === 0 ? 0 : Math.max(0, qt - poleTime);
    const prevT = i === 0 ? qt : (Number.isFinite(cls[i - 1].qualiTime) ? cls[i - 1].qualiTime : poleTime);
    c.position = i + 1;
    c.gapToLeader = gap;
    c.intervalAhead = i === 0 ? 0 : Math.max(0, qt - prevT);
    c.distAheadM = 0;
    grid.push({
      pos: i + 1,
      carId: c.id,
      code: c.driver?.code || c.id || 'DRV',
      name: c.driver?.name || '',
      teamShort: c.team?.short || '',
      teamColor: c.team?.primary || '#ffffff',
      tyreCompound: c.tyreCompound || 'SOFT',
      qualiTime: qt,
      gapToPole: gap,
      isPlayer: !!c.isPlayer,
    });
  }

  raceState.qualiGrid = grid;
  raceState.chequeredActive = true;
  raceState.phase = 'FINISHED';
  raceState.flag = 'CHEQUERED';
  if (raceState.events) raceState.events.chequered = true;
}

function projectRemainingAIFinishTimes(raceState, carList, trackLen) {
  const raceTime = raceState.raceTime;
  const targetRaceDist = trackLen * raceState.lapLimit;
  for (let i = 0; i < carList.length; i++) {
    const c = carList[i];
    if (!c || c.finished) continue;

    const totalDist = finiteOr(c.totalDistance, 0);
    const distRemaining = Math.max(0, targetRaceDist - Math.max(0, totalDist));
    const avgPaceSoFar = (raceTime > 5 && totalDist > 100) ? totalDist / raceTime : 0;
    const estSpeed = Math.max(42, finiteOr(c.speed, 0), avgPaceSoFar);
    let projTime = raceTime + distRemaining / estSpeed;

    // If car was mid-stop inside pit box, count remaining service time and pending tyre swap
    if (c.pitState === 'STOPPING') {
      projTime += Math.max(0, finiteOr(c.pitTimer, 0));
      const pendingComp = normalizeCompoundId(c.nextPitCompound, raceState.wetness);
      const used = ensureUsedCompounds(c);
      if (!used.includes(pendingComp)) used.push(pendingComp);
      c.pitStopsDone = finiteOr(c.pitStopsDone, 0) + 1;
      if (hasSatisfiedMandatoryDryRule(c, raceState)) {
        c.mandatoryPitDone = true;
      }
    }

    c.finished = true;
    c.finishTime = projTime;
    c.lap = Math.max(finiteOr(c.lap, 1), raceState.lapLimit + 1);
    c.maxLapReached = Math.max(finiteOr(c.maxLapReached, 1), c.lap);
    applyMandatoryPitPenaltyIfNeeded(c, raceState);
  }
}

function compareCarsClassification(a, b) {
  const aDnf = !!a.dnf;
  const bDnf = !!b.dnf;
  if (aDnf !== bDnf) return aDnf ? 1 : -1;
  if (aDnf && bDnf) {
    const distDiff = finiteOr(b.totalDistance, 0) - finiteOr(a.totalDistance, 0);
    if (Math.abs(distDiff) > 1e-4) return distDiff;
    return (a.index ?? 0) - (b.index ?? 0);
  }
  const aFin = !!a.finished;
  const bFin = !!b.finished;
  if (aFin !== bFin) return aFin ? -1 : 1;
  if (aFin && bFin) {
    const aTime = finiteOr(a.finishTime, Infinity) + finiteOr(a.penaltySec, 0);
    const bTime = finiteOr(b.finishTime, Infinity) + finiteOr(b.penaltySec, 0);
    if (aTime !== bTime) return aTime - bTime;
  }
  const distDiff = finiteOr(b.totalDistance, 0) - finiteOr(a.totalDistance, 0);
  if (Math.abs(distDiff) > 1e-4) return distDiff;
  return (a.index ?? 0) - (b.index ?? 0);
}

/**
 * Creates a fresh race director state object.
 */
export function createRaceState(config, track, regSpec) {
  const cfg = config || {};
  const sessionMode = getSessionMode(cfg);
  const preset = getWeatherPreset(cfg);
  const climate = findTrackClimate(track, cfg);
  const wx = initWeatherFromPreset(preset, climate);
  const rawLapLimit = sessionMode === 'QUALI' ? 1 : (cfg.lapLimit ?? cfg.laps ?? 5);
  const lapLimit = clamp(Math.round(finiteOr(rawLapLimit, 5)), 1, 78);
  const rawStartPos = cfg.startPos ?? cfg.playerStartPos ?? 10;
  const startPos = Math.max(1, Math.round(finiteOr(rawStartPos, 10)));
  const trackLength = safeTrackLength(track);

  return {
    sessionMode, // 'PRACTICE' | 'QUALI' | 'RACE'
    phase: 'MENU', // 'MENU' | 'LIGHTS' | 'RACING' | 'FINISHED'
    lightsCount: 0,
    lightsTimer: 0,
    lightsHoldDuration: 0.4 + Math.random() * 1.5,
    lightsOutTime: 0,
    lightsOutFlashTimer: 0,
    startPos,
    time: 0,
    raceTime: 0,
    lapLimit,
    leaderLap: 1,
    chequeredActive: false,
    qualiGrid: [],

    // Weather & Venue Climate
    weatherPresetId: preset.id,
    climate,
    rainChance: wx.rainChance,
    climateWillRain: wx.climateWillRain,
    wetness: wx.startWetness,
    weatherTarget: wx.weatherTarget,
    rainRate: wx.rainRate,
    weatherDynamic: wx.weatherDynamic,
    weatherStage: wx.weatherStage,
    weatherTimer: 0,
    weatherNextChangeSec: wx.weatherNextChangeSec,
    weatherLastBand: getWetnessBand(wx.startWetness),
    wetRaceDeclared: wx.startWetness >= WET_THRESHOLDS.wetRaceDeclared,
    _rainApproachAlerted: false,

    // Flags
    flag: 'GREEN', // 'GREEN' | 'YELLOW' | 'BLUE' | 'CHEQUERED'
    yellowSectors: [false, false, false],
    blueFlagActive: false,

    // Timing & Best Splits
    sessionBestSectors: [null, null, null],
    sessionBestSectorDrivers: ['', '', ''],
    sessionBestLap: null,
    sessionBestDriverCode: '',
    fastestLapCarId: null,
    classification: [],

    // Communications
    radioQueue: [],
    nextRadioId: 1,
    playerPenaltyToast: null,

    // Single-frame event pulses for audio/UI
    events: {
      lightBeep: false,
      lightsOut: false,
      chequered: false,
      pitComplete: false,
      fastestLap: false,
      radioNew: false,
    },

    // Reusable scratch buffer to eliminate per-frame GC allocations
    _sectorEnds: [trackLength / 3, (trackLength * 2) / 3, trackLength],
    _track: track || null,
    trackId: track?.id || cfg.trackId || 'monza',
    trackLength,
    regSpecId: regSpec?.id || cfg.regSpecId || 'MIAMI_2026',
    config: { ...cfg },
  };
}

/**
 * Adds a concise race-engineer message to the radio queue.
 */
export function pushRadio(raceState, text, severity = 'info', ttl = 4.2) {
  if (!raceState || !text) return null;
  if (!Array.isArray(raceState.radioQueue)) {
    raceState.radioQueue = [];
  }
  const msgText = String(text);
  const dur = Math.max(0.5, finiteOr(ttl, 4.2));
  const q = raceState.radioQueue;

  if (q.length > 0) {
    const last = q[q.length - 1];
    if (last && last.text === msgText && last.ttl > 1.2) {
      last.ttl = dur;
      last.maxTtl = dur;
      last.severity = severity;
      return last;
    }
  }

  const msg = {
    id: raceState.nextRadioId = (raceState.nextRadioId || 0) + 1,
    text: msgText,
    severity,
    ttl: dur,
    maxTtl: dur,
    createdAt: finiteOr(raceState.time, 0),
  };

  q.push(msg);
  while (q.length > MAX_RADIO_QUEUE) {
    q.shift();
  }
  if (raceState.events) {
    raceState.events.radioNew = true;
  }
  return msg;
}

function resetCommonCarFields(car, raceState, trackLen) {
  if (!Number.isFinite(car.fuelKg) || car.fuelKg <= 0) {
    const estKm = (trackLen * (raceState.lapLimit + 0.6)) / 1000;
    car.fuelKg = clamp(estKm * CAR_CONSTANTS.fuelBurnPerKmKg + 3.0, 6.0, CAR_CONSTANTS.maxFuelKg);
  }
  car.boostActive = false;
  car.overtakeEligible = false;
  car.overtakeActive = false;
  car.aeroRequested = false;
  car.aeroOpen = 0;
  car.aeroForceCloseReason = '';
  car.slipstreamFactor = 0;
  car.dirtyAirFactor = 0;

  if (!car.tyreCompound || !TYRE_COMPOUNDS[car.tyreCompound]) {
    fitTyreCompound(car, getRecommendedTyre(raceState.wetness));
  } else if (raceState.wetness >= WET_THRESHOLDS.wetOpt && car.tyreCompound !== 'WET') {
    fitTyreCompound(car, 'WET');
  } else if (raceState.wetness >= WET_THRESHOLDS.interOn && car.tyreCompound !== 'INTER' && car.tyreCompound !== 'WET') {
    fitTyreCompound(car, 'INTER');
  }

  car.surface = 'ASPHALT';
  car.offTrackWheels = 0;
  car.hitWall = false;
  car.kerbRumble = 0;
  car.inPitLane = false;
  car.pitLimiter = false;
  car.pitRequested = false;
  car.nextPitCompound = null;
  car.pitState = 'NONE';
  car.pitTimer = 0;
  car.pitStopsDone = 0;
  car.usedCompounds = [car.tyreCompound];
  car.mandatoryPitDone = false;
  car.wingDamage = 0;
  car.floorDamage = 0;
  car.isSpinning = false;

  car.raceTime = 0;
  car.lapStartTime = 0;
  car.lastLapTime = null;
  car.bestLapTime = null;
  car.sectorTimes = [null, null, null];
  car.personalBestSectors = [null, null, null];
  car.lastSectorColors = ['', '', ''];
  car.sectorStartTimes = [0, 0, 0];

  car.warnings = 0;
  car.penaltySec = 0;
  car.blueFlag = false;
  car.jumpStart = false;
  car.finished = false;
  car.finishTime = null;
  car.qualiTime = null;
  car.qualiPhase = 'NONE';
  car.dnf = false;
  car.dnfReason = '';
  car.engineStress = 0;
  car.gravelStuckTimer = 0;
  car.puncture = false;
  car.punctureCorner = '';
  car._punctureRadioDone = false;
  car._wingRadioDone = false;
  car._floorRadioDone = false;
  car._puRadioWarned = false;
  car._dnfAnnounced = false;

  car.sparkTimer = 0;
  car.smokeLevel = 0;
  car.sprayLevel = 0;

  car._offTrackTimer = 0;
  car._cornerWarningCooldown = 0;
  car._lastWarningS = -9999;
  car._pitServiceTotal = 0;
  car._pitReleaseCooldown = 0;
  car._pitWasQuick = false;
  car._replacingWing = false;
  car._doneClearTimer = 0;
  car._prevInPitBox = false;
  car._prevInPitSpan = false;
  car._lastBlueRadioTime = -999;
  car._mandatoryPenaltyChecked = false;
  car._prevSInitialized = true;
}

function resetRaceDirectorCounters(raceState, orderedCars) {
  raceState.lightsCount = 0;
  raceState.lightsTimer = 0;
  raceState.lightsHoldDuration = 0.4 + Math.random() * 1.5;
  raceState.lightsOutTime = 0;
  raceState.lightsOutFlashTimer = 0;
  raceState.raceTime = 0;
  raceState.leaderLap = 1;
  raceState.chequeredActive = false;
  raceState.playerDnfTimer = 0;
  raceState._playerDnfFinished = false;
  raceState.weatherTimer = 0;
  raceState.weatherLastBand = getWetnessBand(raceState.wetness);
  raceState._rainApproachAlerted = false;
  raceState.qualiGrid = [];
  raceState.wetRaceDeclared = raceState.wetness >= WET_THRESHOLDS.wetRaceDeclared;
  raceState.flag = 'GREEN';
  raceState.yellowSectors[0] = false;
  raceState.yellowSectors[1] = false;
  raceState.yellowSectors[2] = false;
  raceState.blueFlagActive = false;
  raceState.sessionBestSectors[0] = null;
  raceState.sessionBestSectors[1] = null;
  raceState.sessionBestSectors[2] = null;
  raceState.sessionBestSectorDrivers[0] = '';
  raceState.sessionBestSectorDrivers[1] = '';
  raceState.sessionBestSectorDrivers[2] = '';
  raceState.sessionBestLap = null;
  raceState.sessionBestDriverCode = '';
  raceState.fastestLapCarId = null;
  raceState.radioQueue = [];
  raceState.playerPenaltyToast = null;

  if (!Array.isArray(raceState.classification)) {
    raceState.classification = [];
  }
  raceState.classification.length = 0;
  for (let i = 0; i < orderedCars.length; i++) {
    raceState.classification.push(orderedCars[i]);
  }

  if (raceState.events) {
    raceState.events.lightBeep = false;
    raceState.events.lightsOut = false;
    raceState.events.chequered = false;
    raceState.events.pitComplete = false;
    raceState.events.fastestLap = false;
    raceState.events.radioNew = false;
  }
}

/**
 * Starts the active weekend session:
 *  - PRACTICE: rolling start straight on track with sparse traffic
 *  - QUALI: rolling OUT_LAP (~190 km/h, 450m before S/F) -> HOT_LAP -> qualiGrid
 *  - RACE: staggered 2x2 starting grid behind S/F line + 5-red-light procedure
 */
export function startRaceLights(
  raceState,
  cars,
  track,
  playerStartPos = raceState?.startPos ?? 10
) {
  if (!raceState) return;
  const activeTrack = track || raceState._track || null;
  if (activeTrack) {
    raceState._track = activeTrack;
    raceState.trackId = activeTrack.id || raceState.trackId;
  }
  const trackLen = safeTrackLength(activeTrack, raceState);
  raceState.trackLength = trackLen;
  getSectorEnds(activeTrack, trackLen, raceState._sectorEnds || (raceState._sectorEnds = [0, 0, 0]));

  const mode = raceState.sessionMode || getSessionMode(raceState.config);
  raceState.sessionMode = mode;

  const carList = Array.isArray(cars) ? cars : [];
  const totalCars = carList.length;
  const clampedStartPos = totalCars > 0
    ? clamp(Math.round(finiteOr(playerStartPos, 10)), 1, totalCars)
    : 10;

  // Separate player & AI cars without mutating caller's array
  let playerCar = null;
  const others = [];
  for (let i = 0; i < totalCars; i++) {
    const c = carList[i];
    if (c?.isPlayer && !playerCar) playerCar = c;
    else if (c) others.push(c);
  }

  // --- PRACTICE MODE: straight on track, rolling, no mandatory pit ---
  if (mode === 'PRACTICE') {
    const ordered = playerCar ? [playerCar, ...others] : others.slice();
    const startS = wrapS(Math.min(120, trackLen * 0.04), trackLen);
    const botSpan = Math.max(trackLen * 0.65, 1000);
    for (let i = 0; i < ordered.length; i++) {
      const car = ordered[i];
      const isP = car === playerCar;
      const s = isP
        ? startS
        : wrapS(startS + trackLen * 0.16 + ((i - (playerCar ? 1 : 0)) / Math.max(1, others.length)) * botSpan, trackLen);
      const sample = activeTrack ? sampleTrack(activeTrack, s) : null;

      resetCommonCarFields(car, raceState, trackLen);
      car.s = s;
      car.prevS = s;
      car.d = 0;
      car.yawErr = 0;
      car.vx = QUALI_ROLLING_SPEED_MS;
      car.vy = 0;
      car.yawRate = 0;
      car.speed = QUALI_ROLLING_SPEED_MS;
      car.ax = 0;
      car.ay = 0;
      car.roll = 0;
      car.pitch = 0;
      car.heave = 0;
      car.elevation = finiteOr(sample?.y, 0);
      car.steerInput = 0;
      car.steerAngle = 0;
      car.steerWheelDeg = 0;
      car.throttle = 0.7;
      car.brake = 0;
      car.gear = 5;
      car.rpm = 10800;
      car.shiftTimer = 0;
      car.lap = 1;
      car.maxLapReached = 1;
      car.totalDistance = isP ? 0 : -(i * 20);
      car.currentSector = 0;
      car.position = i + 1;
      car.gapToLeader = 0;
      car.intervalAhead = 0;
      car.distAheadM = 0;
      car._gridStartS = s;
      car._gridLaunchPending = false;
      car._lastRuleS = s;
    }

    resetRaceDirectorCounters(raceState, ordered);
    raceState.phase = 'RACING';
    raceState.startPos = 1;
    pushRadio(raceState, `FREE PRACTICE • ${raceState.lapLimit} LAPS`, 'info', 4.0);
    return;
  }

  // --- QUALI MODE: rolling OUT_LAP -> HOT_LAP -> simulated grid ---
  if (mode === 'QUALI') {
    const ordered = playerCar ? [playerCar, ...others] : others.slice();
    const outBack = Math.min(QUALI_OUTLAP_BACK_M, trackLen * 0.40);
    const playerStartS = wrapS(trackLen - outBack, trackLen);

    for (let i = 0; i < ordered.length; i++) {
      const car = ordered[i];
      const isP = car === playerCar;
      const botIdx = playerCar ? i - 1 : i;
      // Keep AI traffic far clear of player's out-lap/hot-lap zone
      const s = isP
        ? playerStartS
        : wrapS(trackLen * 0.25 + (botIdx / Math.max(1, others.length)) * (trackLen * 0.50), trackLen);
      const sample = activeTrack ? sampleTrack(activeTrack, s) : null;

      resetCommonCarFields(car, raceState, trackLen);
      car.s = s;
      car.prevS = s;
      car.d = 0;
      car.yawErr = 0;
      car.vx = QUALI_ROLLING_SPEED_MS;
      car.vy = 0;
      car.yawRate = 0;
      car.speed = QUALI_ROLLING_SPEED_MS;
      car.ax = 0;
      car.ay = 0;
      car.roll = 0;
      car.pitch = 0;
      car.heave = 0;
      car.elevation = finiteOr(sample?.y, 0);
      car.steerInput = 0;
      car.steerAngle = 0;
      car.steerWheelDeg = 0;
      car.throttle = 0.7;
      car.brake = 0;
      car.gear = 5;
      car.rpm = 10800;
      car.shiftTimer = 0;
      car.lap = 1;
      car.maxLapReached = 1;
      car.totalDistance = isP ? -outBack : -(outBack + 120 + botIdx * 40);
      car.currentSector = 2; // Final sector warming tyres for hotlap
      car.qualiPhase = 'OUT_LAP';
      car.qualiTime = null;
      car.position = i + 1;
      car.gapToLeader = 0;
      car.intervalAhead = 0;
      car.distAheadM = 0;
      car._gridStartS = s;
      car._gridLaunchPending = false;
      car._lastRuleS = s;
    }

    resetRaceDirectorCounters(raceState, ordered);
    raceState.phase = 'RACING';
    raceState.startPos = 1;
    pushRadio(raceState, 'OUT LAP • WARM TYRES & CHARGE', 'info', 4.5);
    return;
  }

  // --- RACE MODE: staggered 2x2 starting grid + 5-red-light start ---
  others.sort((a, b) => {
    const paceA = finiteOr(a?.team?.basePace, 1.0) * finiteOr(a?.driver?.skill, 1.0);
    const paceB = finiteOr(b?.team?.basePace, 1.0) * finiteOr(b?.driver?.skill, 1.0);
    if (Math.abs(paceB - paceA) > 1e-6) return paceB - paceA;
    return (a?.index ?? 0) - (b?.index ?? 0);
  });

  const gridOrder = [];
  for (let i = 0; i < others.length; i++) gridOrder.push(others[i]);
  if (playerCar) {
    gridOrder.splice(Math.min(clampedStartPos - 1, gridOrder.length), 0, playerCar);
  }

  const slotSpacing = finiteOr(activeTrack?.startGridSpacing, GRID_LONGITUDINAL_M) > 0
    ? activeTrack.startGridSpacing
    : GRID_LONGITUDINAL_M;

  for (let slotIdx = 0; slotIdx < gridOrder.length; slotIdx++) {
    const car = gridOrder[slotIdx];
    const distBehind = GRID_LONGITUDINAL_M + slotIdx * slotSpacing;
    const s = wrapS(trackLen - distBehind, trackLen);
    const sample = activeTrack ? sampleTrack(activeTrack, s) : null;
    const rawD = slotIdx % 2 === 0 ? -GRID_LATERAL_M : GRID_LATERAL_M;
    const maxSafeD = sample?.roadWidth ? Math.max(1.8, sample.roadWidth * 0.5 - 1.3) : GRID_LATERAL_M;
    const d = clamp(rawD, -maxSafeD, maxSafeD);

    resetCommonCarFields(car, raceState, trackLen);
    car.s = s;
    car.prevS = s;
    car.d = d;
    car.yawErr = 0;
    car.vx = 0;
    car.vy = 0;
    car.yawRate = 0;
    car.speed = 0;
    car.ax = 0;
    car.ay = 0;
    car.roll = 0;
    car.pitch = 0;
    car.heave = 0;
    car.elevation = finiteOr(sample?.y, 0);
    car.steerInput = 0;
    car.steerAngle = 0;
    car.steerWheelDeg = 0;
    car.throttle = 0;
    car.brake = 0;
    car.gear = 1;
    car.rpm = CAR_CONSTANTS.iceIdleRpm;
    car.shiftTimer = 0;
    car.lap = 1;
    car.maxLapReached = 1;
    car.totalDistance = -distBehind;
    car.currentSector = 0;
    car.position = slotIdx + 1;
    car.gapToLeader = 0;
    car.intervalAhead = 0;
    car.distAheadM = slotIdx === 0 ? 0 : slotSpacing;
    car._gridStartS = s;
    car._gridLaunchPending = true;
    car._lastRuleS = s;
  }

  resetRaceDirectorCounters(raceState, gridOrder);
  raceState.phase = 'LIGHTS';
  raceState.startPos = clampedStartPos;

  const startLabel = playerCar ? playerCar.position : clampedStartPos;
  pushRadio(raceState, `GRID P${startLabel} • HOLD FOR LIGHTS`, 'info', 4.0);
}

/**
 * Arms a pit stop request for the car's next pass into the pit lane/box.
 */
export function requestPitStop(car, raceState, compoundId) {
  if (!car || car.finished || car.dnf) return null;
  const target = normalizeCompoundId(compoundId, raceState?.wetness ?? 0);
  car.pitRequested = true;
  car.nextPitCompound = target;
  if (car.isPlayer && raceState) {
    pushRadio(raceState, `BOX THIS LAP • ${target}`, 'info', 3.5);
  }
  return target;
}

/**
 * Triggers an immediate animated pit stop service (2.2-2.9s, +2.2s if wing repair).
 */
export function triggerQuickPitService(car, raceState, compoundId) {
  if (!car || car.finished || car.dnf || car.pitState === 'STOPPING') return false;
  if (raceState && raceState.phase !== 'RACING') return false;
  const target = beginPitService(car, raceState, compoundId, true);
  if (car.isPlayer && raceState) {
    const suffix = car._replacingWing ? ' + WING' : '';
    pushRadio(raceState, `BOXING • FITTING ${target}${suffix}`, 'info', 3.2);
  }
  return true;
}

/**
 * Advances race director rules, lights, weather, timing, overtake detection,
 * track limits, pit stops, flags, and live race classification.
 */
export function stepRaceDirector(raceState, cars, track, regSpec, dt) {
  if (!raceState) return raceState;
  const safeDt = clamp(finiteOr(dt, 0), 0, 0.25);
  const activeTrack = track || raceState._track || null;
  const trackLen = safeTrackLength(activeTrack, raceState);
  raceState.trackLength = trackLen;
  if (!raceState._sectorEnds || raceState._sectorEnds.length < 3) {
    raceState._sectorEnds = [trackLen / 3, (trackLen * 2) / 3, trackLen];
  }
  const sectorEnds = getSectorEnds(activeTrack, trackLen, raceState._sectorEnds);

  // Reset per-frame event pulses
  const ev = raceState.events || (raceState.events = {});
  ev.lightBeep = false;
  ev.lightsOut = false;
  ev.chequered = false;
  ev.pitComplete = false;
  ev.fastestLap = false;
  ev.radioNew = false;

  // Decay radio messages in place (no per-frame allocation)
  const q = raceState.radioQueue;
  if (Array.isArray(q) && q.length > 0) {
    let write = 0;
    for (let i = 0; i < q.length; i++) {
      const m = q[i];
      if (!m) continue;
      m.ttl -= safeDt;
      if (m.ttl > 0) q[write++] = m;
    }
    q.length = write;
  }

  if (raceState.playerPenaltyToast) {
    raceState.playerPenaltyToast.ttl -= safeDt;
    if (raceState.playerPenaltyToast.ttl <= 0) {
      raceState.playerPenaltyToast = null;
    }
  }

  if (raceState.lightsOutFlashTimer > 0) {
    raceState.lightsOutFlashTimer = Math.max(0, raceState.lightsOutFlashTimer - safeDt);
  }

  raceState.time = finiteOr(raceState.time, 0) + safeDt;
  const carList = Array.isArray(cars) ? cars : [];

  if (!Array.isArray(raceState.classification)) {
    raceState.classification = [];
  }
  const cls = raceState.classification;
  if (cls.length !== carList.length) {
    cls.length = 0;
    for (let i = 0; i < carList.length; i++) cls.push(carList[i]);
  }

  if (raceState.phase === 'MENU') {
    return raceState;
  }

  // --- LIGHTS SEQUENCE & THROTTLE-EVADE-PROOF JUMP START ---
  if (raceState.phase === 'LIGHTS') {
    raceState.lightsTimer += safeDt;
    const desiredLights = Math.min(5, Math.floor(raceState.lightsTimer / LIGHT_INTERVAL_SEC));
    if (desiredLights > raceState.lightsCount) {
      raceState.lightsCount = desiredLights;
      ev.lightBeep = true;
    }

    for (let i = 0; i < carList.length; i++) {
      const car = carList[i];
      if (!car) continue;

      const currS = wrapS(finiteOr(car.s, 0), trackLen);
      const prevS = car._prevSInitialized
        ? finiteOr(car._lastRuleS, currS)
        : wrapS(finiteOr(car.prevS, currS), trackLen);
      const ds = signedForwardDelta(prevS, currS, trackLen);
      car.totalDistance = finiteOr(car.totalDistance, 0) + ds;
      car._lastRuleS = currS;
      car._prevSInitialized = true;

      // Handle an early S/F cross during lights without eating Lap 1
      if (car._gridLaunchPending && crossedSForward(prevS, currS, 0, trackLen)) {
        car._gridLaunchPending = false;
      }

      if (!car.jumpStart) {
        const startS = finiteOr(car._gridStartS, currS);
        const fwdDisp = signedForwardDelta(startS, currS, trackLen);
        if (fwdDisp > JUMP_START_DISP_M || finiteOr(car.speed, 0) > JUMP_START_SPEED_MS) {
          car.jumpStart = true;
          car.penaltySec = finiteOr(car.penaltySec, 0) + 5;
          if (car.isPlayer) {
            pushRadio(raceState, 'JUMP START • +5S PENALTY', 'penalty', 5.0);
            setPenaltyToast(raceState, 'JUMP START  +5.0s', 'penalty', 4.6);
          }
        }
      }
    }

    if (
      raceState.lightsCount >= 5 &&
      raceState.lightsTimer >= LIGHTS_ALL_ON_SEC + raceState.lightsHoldDuration
    ) {
      raceState.phase = 'RACING';
      raceState.lightsCount = 0;
      raceState.lightsOutTime = raceState.time;
      raceState.lightsOutFlashTimer = 1.6;
      raceState.raceTime = 0;
      ev.lightsOut = true;

      for (let i = 0; i < carList.length; i++) {
        const car = carList[i];
        if (!car) continue;
        car.raceTime = 0;
        car.lapStartTime = 0;
        ensureCarTimingArrays(car);
        car.sectorStartTimes[0] = 0;
        car.sectorStartTimes[1] = 0;
        car.sectorStartTimes[2] = 0;
        car._lastRuleS = wrapS(finiteOr(car.s, 0), trackLen);
        car._prevSInitialized = true;
        car.reactionMs = null;
        car._reactionPending = Boolean(car.isPlayer && !car.jumpStart);
      }

      pushRadio(raceState, 'LIGHTS OUT • AWAY WE GO!', 'success', 3.2);
    }

    return raceState;
  }

  // --- RACING / FINISHED ---
  const sessionMode = raceState.sessionMode || 'RACE';
  const isQuali = sessionMode === 'QUALI';
  const isPractice = sessionMode === 'PRACTICE';
  const isRace = sessionMode === 'RACE';

  if (raceState.phase === 'RACING') {
    raceState.raceTime = finiteOr(raceState.raceTime, 0) + safeDt;
    // Measure player lights-out reaction time on first throttle application
    for (let i = 0; i < carList.length; i++) {
      const c = carList[i];
      if (!c || !c._reactionPending) continue;
      if (finiteOr(c.throttle, 0) > 0.15) {
        c._reactionPending = false;
        const rxSec = Math.max(0.012, raceState.raceTime);
        c.reactionMs = Math.round(rxSec * 1000);
        const tag = rxSec <= 0.22 ? 'ROCKET START!' : rxSec <= 0.45 ? 'GOOD START' : 'SLOW GETAWAY';
        const sev = rxSec <= 0.22 ? 'green' : rxSec <= 0.45 ? 'info' : 'warning';
        pushRadio(raceState, `REACTION ${rxSec.toFixed(3)}s • ${tag}`, sev, 3.8);
        setPenaltyToast(raceState, `REACTION ${rxSec.toFixed(3)}s • ${tag}`, sev, 3.4);
      } else if (raceState.raceTime > 3.0) {
        c._reactionPending = false;
      }
    }
    updateDynamicWeather(raceState, safeDt);
  }

  if (raceState.wetness >= WET_THRESHOLDS.wetRaceDeclared) {
    raceState.wetRaceDeclared = true;
  }

  const raceTime = raceState.raceTime;
  const detectS = wrapS(finiteOr(activeTrack?.overtakeDetectionS, trackLen * 0.90), trackLen);
  const yellow = raceState.yellowSectors;
  yellow[0] = false;
  yellow[1] = false;
  yellow[2] = false;

  const isRacing = raceState.phase === 'RACING';
  const yellowSpeedArmed = raceTime > 5.0;
  let allFinished = carList.length > 0;
  let hasPlayer = false;
  let playerFinishedThisTick = false;

  for (let i = 0; i < carList.length; i++) {
    const car = carList[i];
    if (!car) continue;
    if (car.isPlayer) hasPlayer = true;
    ensureCarTimingArrays(car);

    if (!car.finished) {
      allFinished = false;
      if (isRacing) car.raceTime = raceTime;
    }

    const currS = wrapS(finiteOr(car.s, 0), trackLen);
    const prevS = car._prevSInitialized
      ? finiteOr(car._lastRuleS, currS)
      : wrapS(finiteOr(car.prevS, currS), trackLen);

    // rules.js is the single owner of car.totalDistance
    const ds = signedForwardDelta(prevS, currS, trackLen);
    car.totalDistance = finiteOr(car.totalDistance, 0) + ds;
    car._lastRuleS = currS;
    car._prevSInitialized = true;

    const sample = activeTrack ? sampleTrack(activeTrack, currS) : null;
    const inPitBoxNow = !!(sample && sample.isPitBox);
    const inPitSpanNow = !!(sample && (sample.isPitEntry || sample.isPitBox || sample.isPitExit));
    const pitSideSign = String(activeTrack?.pitLane?.side || 'RIGHT').toUpperCase() === 'LEFT' ? -1 : 1;
    const halfTrackW = sample ? Math.max(4.0, finiteOr(sample.roadWidth, 12) * 0.5) : 6.0;
    const pitSideDist = pitSideSign * finiteOr(car.d, 0);
    const pitLimitMs = finiteOr(activeTrack?.pitLane?.speedLimitMs, CAR_CONSTANTS.pitSpeedLimitMs);
    const pitLimitKmh = Math.round(finiteOr(activeTrack?.pitLane?.speedLimitKmh, pitLimitMs * 3.6));

    // Pit release cooldown & DONE state clear timer
    if (car._pitReleaseCooldown > 0) {
      car._pitReleaseCooldown = Math.max(0, car._pitReleaseCooldown - safeDt);
    }
    if (car.pitState === 'DONE') {
      car._doneClearTimer = Math.max(0, finiteOr(car._doneClearTimer, 0) - safeDt);
      if (car._doneClearTimer <= 0) {
        car.pitState = 'NONE';
      }
    }

    // Real physical pit-lane entry: strictly via the open pitEntry gap AFTER launch (prevents Monaco back-row grid overlap!)
    if (
      isRacing &&
      !car.finished &&
      !car.dnf &&
      !car.inPitLane &&
      car.pitState !== 'STOPPING' &&
      !(car._pitReleaseCooldown > 0) &&
      (car.totalDistance || 0) > trackLen * 0.15 &&
      sample?.isPitEntry
    ) {
      const crossedIntoPit = pitSideDist > halfTrackW - 0.85;
      const armedInEntry = Boolean(car.pitRequested && pitSideDist > halfTrackW * 0.25);
      if (crossedIntoPit || armedInEntry) {
        car.inPitLane = true;
        car._pitSpeedPenaltyGiven = false;
        if (!car.isPlayer) {
          car.pitLimiter = true;
        }
        if (car.isPlayer) {
          pushRadio(
            raceState,
            `IN PIT LANE • LIMIT ${pitLimitKmh} KM/H`,
            'info',
            2.6
          );
        }
      }
    }

    // Pit-lane speeding penalty (+5s once per pit visit if overspeeding > limit + 2.5 m/s)
    if (
      isRacing &&
      !car.finished &&
      !car.dnf &&
      car.inPitLane &&
      car.pitState !== 'STOPPING' &&
      !car._pitSpeedPenaltyGiven &&
      finiteOr(car.speed, 0) > pitLimitMs + 2.5
    ) {
      car._pitSpeedPenaltyGiven = true;
      car.penaltySec = finiteOr(car.penaltySec, 0) + 5;
      if (car.isPlayer) {
        raceState.playerPenaltyToast = { text: 'PIT SPEEDING • +5s PENALTY', severity: 'red', ttl: 4.0 };
        pushRadio(raceState, 'SPEEDING IN PIT LANE • +5s', 'warning', 3.5);
      }
    }

    // Missed pit entry notification if player stayed on track past pit span
    if (
      car.isPlayer &&
      isRacing &&
      !car.finished &&
      !car.dnf &&
      car.pitRequested &&
      !car.inPitLane &&
      car._prevInPitSpan &&
      !inPitSpanNow
    ) {
      pushRadio(raceState, 'MISSED PIT ENTRY • BOX NEXT LAP', 'warning', 3.0);
    }

    // Clear inPitLane cleanly after exiting drive-through pitExit onto track
    if (
      car.inPitLane &&
      car.pitState !== 'STOPPING' &&
      car._prevInPitSpan &&
      !inPitSpanNow
    ) {
      car.inPitLane = false;
      car.pitLimiter = false;
      car._pitSpeedPenaltyGiven = false;
    }
    car._prevInPitSpan = inPitSpanNow;

    // Drive-through pit-box stop (strictly requires physically being in car.inPitLane & speed < 35)
    if (
      isRacing &&
      !car.finished &&
      !car.dnf &&
      inPitBoxNow &&
      (!car._prevInPitBox || car.pitRequested) &&
      car.pitState !== 'STOPPING' &&
      !(car._pitReleaseCooldown > 0) &&
      car.inPitLane &&
      finiteOr(car.speed, 0) < 35
    ) {
      const target = beginPitService(car, raceState, car.nextPitCompound, false);
      // Slide cleanly into working pit box lane so crew/gantry line up realistically
      car.d = pitSideSign * (halfTrackW + 7.2);
      car.yawErr = 0;
      car.yawRate = 0;
      if (car.isPlayer) {
        const suffix = car._replacingWing ? ' + WING' : '';
        pushRadio(raceState, `STOPPING • ${target}${suffix}`, 'info', 2.8);
      }
    }
    car._prevInPitBox = inPitBoxNow;

    // Active pit-stop service animation
    if (car.pitState === 'STOPPING') {
      car.vx = finiteOr(car.vx, 0) * Math.max(0, 1 - 7.5 * safeDt);
      if (car.vx < 0.25) car.vx = 0;
      car.vy = 0;
      car.yawRate = 0;
      car.speed = Math.abs(car.vx);
      car.throttle = 0;
      car.brake = 1.0;
      car.pitLimiter = true;
      car.inPitLane = true;
      car.isSpinning = false;

      car.pitTimer = Math.max(0, finiteOr(car.pitTimer, 0) - safeDt);
      if (car.pitTimer <= 0) {
        const fitted = normalizeCompoundId(car.nextPitCompound, raceState.wetness);
        const replacedWing = !!car._replacingWing;
        fitTyreCompound(car, fitted);
        resetTyreCornerConditions(car);
        // Repair wing & floor damage and replace punctured tyres in pit box
        car.wingDamage = 0;
        car.floorDamage = 0;
        car.puncture = false;
        car.punctureCorner = '';
        car.engineStress = Math.min(car.engineStress || 0, 0.35);
        car._punctureRadioDone = false;
        car._wingRadioDone = false;
        car._floorRadioDone = false;
        car._puRadioWarned = false;
        car._replacingWing = false;

        car.pitStopsDone = finiteOr(car.pitStopsDone, 0) + 1;
        const used = ensureUsedCompounds(car);
        if (!used.includes(fitted)) {
          used.push(fitted);
        }
        car.mandatoryPitDone = hasSatisfiedMandatoryDryRule(car, raceState);

        car.pitState = 'DONE';
        car.pitTimer = 0;
        car._doneClearTimer = 1.5;
        car._pitReleaseCooldown = 8.0;
        car.pitRequested = false;
        car.brake = 0;
        // Keep inPitLane & pitLimiter active until car physically clears isPitExit!
        if (!inPitSpanNow) {
          car.inPitLane = false;
          car.pitLimiter = false;
          car._pitSpeedPenaltyGiven = false;
        } else {
          car.inPitLane = true;
          car.pitLimiter = true;
        }
        car._pitWasQuick = false;

        if (car.isPlayer) {
          ev.pitComplete = true;
          const needSecondDry = isRace && !raceState.wetRaceDeclared && !hasFittedTwoDryOrWet(car);
          if (replacedWing) {
            pushRadio(raceState, 'FRONT WING REPLACED', 'info', 3.4);
          }
          pushRadio(
            raceState,
            needSecondDry
              ? `BOX DONE • ${fitted} FITTED (NEED 2ND COMPOUND)`
              : `BOX DONE • ${fitted} FITTED`,
            needSecondDry ? 'warning' : 'success',
            3.8
          );
        }
      }
    }

    if (isRacing && !car.finished) {
      // --- OVERTAKE MODE (<1.0s) DETECTION (RACE/PRACTICE, excludes pit-lane cars) ---
      if (!isQuali && crossedSForward(prevS, currS, detectS, trackLen) && car.totalDistance > 50) {
        let bestAheadDist = Infinity;
        let aheadCar = null;
        for (let j = 0; j < carList.length; j++) {
          if (i === j) continue;
          const other = carList[j];
          if (!other || other.finished || other.pitState === 'STOPPING' || other.inPitLane) continue;
          const g = activeTrack
            ? getGapDistance(activeTrack, finiteOr(other.s, 0), currS)
            : wrapS(finiteOr(other.s, 0) - currS, trackLen);
          if (g > 0.5 && g < bestAheadDist) {
            bestAheadDist = g;
            aheadCar = other;
          }
        }

        if (aheadCar && bestAheadDist < 120) {
          const refSpeed = Math.max(25, (finiteOr(car.speed, 0) + finiteOr(aheadCar.speed, 0)) * 0.5);
          const gapTimeSec = bestAheadDist / refSpeed;
          if (gapTimeSec > 0 && gapTimeSec <= OVERTAKE_GAP_SEC) {
            const wasEligible = !!car.overtakeEligible;
            car.overtakeEligible = true;
            if (car.isPlayer && !wasEligible) {
              pushRadio(raceState, 'OVERTAKE ENABLED • +0.5 MJ', 'overtake', 3.8);
            }
          } else {
            car.overtakeEligible = false;
          }
        } else {
          car.overtakeEligible = false;
        }
      }

      // --- QUALI OUT_LAP -> HOT_LAP TRANSITION ---
      if (isQuali && car.qualiPhase === 'OUT_LAP') {
        if (crossedSForward(prevS, currS, 0, trackLen)) {
          car.qualiPhase = 'HOT_LAP';
          car.lap = 1;
          car.maxLapReached = 1;
          car.lapStartTime = raceTime;
          car.currentSector = 0;
          car.sectorStartTimes[0] = raceTime;
          car.sectorStartTimes[1] = raceTime;
          car.sectorStartTimes[2] = raceTime;
          car._lastWarningS = -9999;
          if (regSpec) resetLapEnergy(car, regSpec);
          if (car.isPlayer) {
            pushRadio(raceState, 'HOT LAP • PUSH! FULL DEPLOY', 'purple', 4.0);
          }
        }
      } else {
        // --- SECTOR SPLITS ---
        if (!car._gridLaunchPending) {
          if (car.currentSector === 0 && crossedSForward(prevS, currS, sectorEnds[0], trackLen)) {
            recordSector(raceState, car, 0, raceTime);
            car.currentSector = 1;
            car.sectorStartTimes[1] = raceTime;
          }
          if (car.currentSector === 1 && crossedSForward(prevS, currS, sectorEnds[1], trackLen)) {
            recordSector(raceState, car, 1, raceTime);
            car.currentSector = 2;
            car.sectorStartTimes[2] = raceTime;
          }
        }

        // --- S/F LINE & LAP COMPLETION ---
        if (crossedSForward(prevS, currS, 0, trackLen)) {
          if (car._gridLaunchPending) {
            car._gridLaunchPending = false;
            car.currentSector = 0;
            car.maxLapReached = Math.max(car.maxLapReached || 1, car.lap);
          } else if (car.totalDistance > trackLen * 0.4) {
            if (car.currentSector === 2) {
              recordSector(raceState, car, 2, raceTime);
            }

            const lapTime = raceTime - finiteOr(car.lapStartTime, 0);
            const minLapSec = Math.max(5, trackLen / 130);
            if (lapTime >= minLapSec && Number.isFinite(lapTime)) {
              car.lastLapTime = lapTime;
              if (car.bestLapTime === null || car.bestLapTime <= 0 || lapTime < car.bestLapTime) {
                car.bestLapTime = lapTime;
              }
              if (raceState.sessionBestLap === null || lapTime < raceState.sessionBestLap) {
                raceState.sessionBestLap = lapTime;
                raceState.sessionBestDriverCode = car.driver?.code || '';
                raceState.fastestLapCarId = car.id;
                ev.fastestLap = true;
                if (car.isPlayer && (car.lap >= 2 || isQuali)) {
                  pushRadio(raceState, `FASTEST LAP • ${formatLapShort(lapTime)}`, 'purple', 3.6);
                }
              }
            }

            if (regSpec) resetLapEnergy(car, regSpec);

            // --- QUALI HOT_LAP COMPLETION ---
            if (isQuali && car.qualiPhase === 'HOT_LAP') {
              car.qualiTime = (lapTime >= minLapSec && Number.isFinite(lapTime)) ? lapTime : estimatePoleLapSec(activeTrack, raceState.wetness, raceState.config) * 1.1;
              car.qualiPhase = 'DONE';
              car.finished = true;
              car.finishTime = car.qualiTime;
              if (car.isPlayer) {
                finalizeQualiGrid(raceState, carList, activeTrack);
                const pPos = car.position || 1;
                pushRadio(
                  raceState,
                  `P${pPos} QUALIFIED • ${formatLapShort(car.qualiTime)}`,
                  pPos <= 3 ? 'purple' : 'success',
                  5.0
                );
                return raceState;
              }
            } else {
              // --- PRACTICE / RACE LAP ADVANCEMENT ---
              car.lap = finiteOr(car.lap, 1) + 1;
              car.maxLapReached = Math.max(car.maxLapReached || 0, car.lap);
              car.lapStartTime = raceTime;
              car.currentSector = 0;
              car.sectorStartTimes[0] = raceTime;
              car.sectorStartTimes[1] = raceTime;
              car.sectorStartTimes[2] = raceTime;
              car._lastWarningS = -9999;

              if (raceState.lapLimit > 0 && car.lap > raceState.lapLimit) {
                car.finished = true;
                car.finishTime = raceTime;

                if (isRace) {
                  applyMandatoryPitPenaltyIfNeeded(car, raceState);
                }

                if (!raceState.chequeredActive) {
                  raceState.chequeredActive = true;
                  raceState.flag = 'CHEQUERED';
                  ev.chequered = true;
                  if (isRace) {
                    pushRadio(
                      raceState,
                      car.isPlayer ? 'P1 • CHEQUERED FLAG! GET IN THERE!' : 'CHEQUERED FLAG • BRING IT HOME',
                      car.isPlayer ? 'purple' : 'info',
                      4.5
                    );
                  }
                }
                if (car.isPlayer) {
                  raceState.phase = 'FINISHED';
                  raceState.flag = 'CHEQUERED';
                  playerFinishedThisTick = true;
                }
              } else if (car.isPlayer && isRace) {
                const needMandatory = !hasSatisfiedMandatoryDryRule(car, raceState);
                if (raceState.lapLimit >= 2 && car.lap === raceState.lapLimit - 1 && needMandatory) {
                  pushRadio(raceState, 'BOX THIS LAP • MANDATORY STOP', 'warning', 4.5);
                } else if (car.lap === raceState.lapLimit) {
                  if (needMandatory) {
                    pushRadio(raceState, 'BOX THIS LAP • MANDATORY STOP', 'warning', 4.5);
                  } else {
                    pushRadio(raceState, 'FINAL LAP • PUSH NOW!', 'info', 3.8);
                  }
                }
              }
            }
          }
        }
      }

      // --- SPIN-OUT / GRAVEL SAFETY ---
      const inBoxOrPit = car.inPitLane || car.pitState === 'STOPPING';
      car.isSpinning = !inBoxOrPit && (
        Math.abs(finiteOr(car.yawErr, 0)) > 0.65 ||
        Math.abs(finiteOr(car.vy, 0)) > 12
      );

      // --- TRACK LIMITS (fast-cut 0.22s, gravel/spin exempt, B&W on 3, +5s on 4+) ---
      if (car._cornerWarningCooldown > 0) {
        car._cornerWarningCooldown = Math.max(0, car._cornerWarningCooldown - safeDt);
      }

      const eligibleForLimits = !inBoxOrPit && car.surface !== 'GRAVEL' && !car.isSpinning;
      if (eligibleForLimits && finiteOr(car.offTrackWheels, 0) >= 4 && finiteOr(car.speed, 0) > 5) {
        car._offTrackTimer = finiteOr(car._offTrackTimer, 0) + safeDt;
        const holdReq = finiteOr(car.speed, 0) > TRACK_LIMIT_FAST_SPEED_MS
          ? TRACK_LIMIT_FAST_HOLD_SEC
          : TRACK_LIMIT_HOLD_SEC;

        const lastWarnS = finiteOr(car._lastWarningS, -9999);
        let distFromLast = 9999;
        if (lastWarnS >= 0) {
          const fwd = activeTrack ? getGapDistance(activeTrack, currS, lastWarnS) : wrapS(currS - lastWarnS, trackLen);
          const bwd = activeTrack ? getGapDistance(activeTrack, lastWarnS, currS) : wrapS(lastWarnS - currS, trackLen);
          distFromLast = Math.min(fwd, bwd);
        }

        if (
          car._offTrackTimer > holdReq &&
          !(car._cornerWarningCooldown > 0) &&
          distFromLast > TRACK_LIMIT_CORNER_DIST_M
        ) {
          car.warnings = finiteOr(car.warnings, 0) + 1;
          car._lastWarningS = currS;
          car._cornerWarningCooldown = TRACK_LIMIT_COOLDOWN_SEC;
          car._offTrackTimer = 0;

          if (car.warnings <= 2) {
            if (car.isPlayer) {
              pushRadio(raceState, `TRACK LIMITS ${car.warnings}/3 • STAY INSIDE`, 'warning', 3.4);
              setPenaltyToast(raceState, `TRACK LIMITS  ${car.warnings}/3`, 'warning', 2.8);
            }
          } else if (car.warnings === 3) {
            // Real FIA rule: Black-and-White Flag on strike 3 (no penalty yet)
            if (car.isPlayer) {
              pushRadio(raceState, 'B&W FLAG (3/3) • NEXT IS +5S', 'warning', 4.5);
              setPenaltyToast(raceState, 'B&W FLAG  3/3', 'warning', 4.0);
            }
          } else if (isRace) {
            // Strike 4+ -> +5s every strike
            car.penaltySec = finiteOr(car.penaltySec, 0) + 5;
            if (car.isPlayer) {
              pushRadio(raceState, `TRACK LIMITS (${car.warnings}) • +5S PENALTY`, 'penalty', 4.8);
              setPenaltyToast(raceState, 'TRACK LIMITS  +5.0s', 'penalty', 4.5);
            }
          } else if (car.isPlayer) {
            pushRadio(raceState, `TRACK LIMITS (${car.warnings}) • LAP WIDE`, 'warning', 3.0);
          }
        }
      } else {
        car._offTrackTimer = 0;
      }

      // --- YELLOW FLAG SECTORS (9.5 m/s hairpin-safe, spin/gravel/wall) ---
      const boggedInGravel = car.surface === 'GRAVEL' && finiteOr(car.speed, 0) < 20;
      // --- PLAYER TEAM RADIO ALERTS (puncture, damage, PU overheat) ---
      if (car.isPlayer && !car.dnf) {
        if (car.puncture && !car._punctureRadioDone) {
          car._punctureRadioDone = true;
          pushRadio(raceState, `PUNCTURE ${car.punctureCorner || 'TYRE'}! BOX THIS LAP`, 'penalty', 5.2);
          setPenaltyToast(raceState, `PUNCTURE ${car.punctureCorner || ''} • BOX`, 'amber', 4.0);
        }
        if (finiteOr(car.wingDamage, 0) > WING_REPAIR_THRESHOLD && !car._wingRadioDone) {
          car._wingRadioDone = true;
          pushRadio(raceState, 'FRONT WING DAMAGE • BOX FOR NEW NOSE', 'warning', 4.5);
        }
        if (finiteOr(car.floorDamage, 0) > 0.32 && !car._floorRadioDone) {
          car._floorRadioDone = true;
          pushRadio(raceState, 'FLOOR DAMAGE • WATCH HIGH-SPEED GRIP', 'warning', 4.2);
        }
        const stress = finiteOr(car.engineStress, 0);
        if (stress >= 0.70 && !car._puRadioWarned) {
          car._puRadioWarned = true;
          pushRadio(raceState, 'PU TEMP CRITICAL • SWITCH TO BAL/LOW', 'warning', 4.5);
        } else if (stress < 0.55 && car._puRadioWarned) {
          car._puRadioWarned = false;
        }
      }
      if (car.dnf && !car._dnfAnnounced) {
        car._dnfAnnounced = true;
        car.finished = true;
        const secIdx = getSectorIndex(currS, sectorEnds, trackLen);
        yellow[secIdx] = true;
        const reason = car.dnfReason || 'RETIRED';
        const code = car.driver?.code || 'CAR';
        if (car.isPlayer) {
          pushRadio(raceState, `DNF • ${reason} • RETIRED FROM SESSION`, 'penalty', 6.0);
          setPenaltyToast(raceState, `RETIRED • ${reason}`, 'penalty', 6.0);
          raceState.playerDnfTimer = 2.2;
        } else {
          pushRadio(raceState, `YELLOW S${secIdx + 1} • ${code} OUT (${reason})`, 'warning', 3.8);
        }
      }
      if (
        car.dnf ||
        car.hitWall ||
        (!inBoxOrPit && (car.isSpinning || boggedInGravel || (yellowSpeedArmed && finiteOr(car.speed, 0) < YELLOW_SPEED_THRESHOLD_MS)))
      ) {
        const secIdx = getSectorIndex(currS, sectorEnds, trackLen);
        yellow[secIdx] = true;
      }
    }
  }

  // Player DNF countdown -> show results / retirement screen cleanly after brief coast-down
  if (raceState.playerDnfTimer > 0 && raceState.phase === 'RACING') {
    raceState.playerDnfTimer -= safeDt;
    if (raceState.playerDnfTimer <= 0) {
      raceState.playerDnfTimer = 0;
      if (isRace) projectRemainingAIFinishTimes(raceState, carList, trackLen);
      raceState.phase = 'FINISHED';
      raceState.flag = 'RED';
      raceState._playerDnfFinished = true;
    }
  }

  // Player finished in RACE -> analytically project remaining AI finish times & mandatory penalties
  if (playerFinishedThisTick && isRace) {
    projectRemainingAIFinishTimes(raceState, carList, trackLen);
  }

  // Headless all-AI session completion
  if (!hasPlayer && allFinished && raceState.phase === 'RACING') {
    if (isQuali) {
      finalizeQualiGrid(raceState, carList, activeTrack);
      return raceState;
    }
    raceState.phase = 'FINISHED';
    raceState.flag = 'CHEQUERED';
  }

  // --- LIVE CLASSIFICATION, GAPS & INTERVALS ---
  cls.sort(compareCarsClassification);
  const leader = cls.length > 0 ? cls[0] : null;
  if (leader) {
    raceState.leaderLap = finiteOr(leader.lap, 1);
  }

  let anyBlueFlag = false;
  let playerBlueFlag = false;
  const topCount = Math.min(3, cls.length);

  for (let i = 0; i < cls.length; i++) {
    const car = cls[i];
    if (!car) continue;
    car.position = i + 1;
    car.blueFlag = false;

    if (i === 0 || !leader) {
      car.gapToLeader = 0;
      car.intervalAhead = 0;
      car.distAheadM = 0;
      continue;
    }

    const ahead = cls[i - 1];
    if (car.finished && ahead.finished) {
      car.gapToLeader = Math.max(0, (finiteOr(car.finishTime, 0) + finiteOr(car.penaltySec, 0)) - (finiteOr(leader.finishTime, 0) + finiteOr(leader.penaltySec, 0)));
      car.intervalAhead = Math.max(0, (finiteOr(car.finishTime, 0) + finiteOr(car.penaltySec, 0)) - (finiteOr(ahead.finishTime, 0) + finiteOr(ahead.penaltySec, 0)));
      car.distAheadM = 0;
    } else if (!car.finished && leader.finished) {
      const distBehindLeader = Math.max(0, finiteOr(leader.totalDistance, 0) - finiteOr(car.totalDistance, 0));
      const refSpeed = Math.max(30, finiteOr(leader.speed, 55), finiteOr(car.speed, 55));
      car.gapToLeader = Math.max(0, (raceTime - finiteOr(leader.finishTime, 0)) + distBehindLeader / refSpeed);
      const distAhead = Math.max(0, finiteOr(ahead.totalDistance, 0) - finiteOr(car.totalDistance, 0));
      car.distAheadM = distAhead;
      car.intervalAhead = ahead.finished
        ? Math.max(0, (raceTime - finiteOr(ahead.finishTime, 0)) + distAhead / refSpeed)
        : distAhead / Math.max(25, (finiteOr(car.speed, 55) + finiteOr(ahead.speed, 55)) * 0.5);
    } else {
      const distBehindLeader = Math.max(0, finiteOr(leader.totalDistance, 0) - finiteOr(car.totalDistance, 0));
      const distAhead = Math.max(0, finiteOr(ahead.totalDistance, 0) - finiteOr(car.totalDistance, 0));
      const refLeader = Math.max(30, (finiteOr(leader.speed, 55) + finiteOr(car.speed, 55)) * 0.5);
      const refAhead = Math.max(25, (finiteOr(ahead.speed, 55) + finiteOr(car.speed, 55)) * 0.5);
      car.gapToLeader = distBehindLeader / refLeader;
      car.intervalAhead = distAhead / refAhead;
      car.distAheadM = distAhead;
    }

    // --- BLUE FLAG (lapped car within 25m of any active top-3 car) ---
    if (
      isRace &&
      isRacing &&
      !car.finished &&
      !car.inPitLane &&
      car.pitState !== 'STOPPING'
    ) {
      const carS = wrapS(finiteOr(car.s, 0), trackLen);
      const carDist = finiteOr(car.totalDistance, 0);
      let triggerBlue = false;

      for (let t = 0; t < topCount; t++) {
        const frontCar = cls[t];
        if (!frontCar || frontCar === car || frontCar.finished || frontCar.inPitLane || frontCar.pitState === 'STOPPING') {
          continue;
        }
        const lapsDownDist = finiteOr(frontCar.totalDistance, 0) - carDist;
        if (lapsDownDist > trackLen * 0.5) {
          const fS = wrapS(finiteOr(frontCar.s, 0), trackLen);
          const distAheadOfFront = activeTrack
            ? getGapDistance(activeTrack, carS, fS)
            : wrapS(carS - fS, trackLen);
          const distPassed = activeTrack
            ? getGapDistance(activeTrack, fS, carS)
            : wrapS(fS - carS, trackLen);

          if (distAheadOfFront <= BLUE_FLAG_DIST_M || distPassed <= BLUE_FLAG_PASS_M) {
            triggerBlue = true;
            break;
          }
        }
      }

      if (triggerBlue) {
        car.blueFlag = true;
        anyBlueFlag = true;
        if (car.isPlayer) {
          playerBlueFlag = true;
          if (raceTime - finiteOr(car._lastBlueRadioTime, -999) > 12.0) {
            car._lastBlueRadioTime = raceTime;
            pushRadio(raceState, 'BLUE FLAG • LET LEADER PASS', 'warning', 3.5);
          }
        }
      }
    }
  }

  raceState.blueFlagActive = anyBlueFlag;

  // --- OVERALL FLAG STATE ---
  if (raceState._playerDnfFinished) {
    raceState.flag = 'RED';
  } else if (raceState.chequeredActive || raceState.phase === 'FINISHED') {
    raceState.flag = 'CHEQUERED';
  } else if (yellow[0] || yellow[1] || yellow[2]) {
    raceState.flag = 'YELLOW';
  } else if (playerBlueFlag || anyBlueFlag) {
    raceState.flag = 'BLUE';
  } else {
    raceState.flag = 'GREEN';
  }

  return raceState;
}
