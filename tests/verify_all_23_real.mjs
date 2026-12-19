/**
 * F1 2026-2027 Full 23-Circuit Geometry, Solo AI & Pack QA Verification Script
 *
 * Read-only verification against real simulation modules (matching src/main.js).
 * Does NOT modify src/.
 *
 * Usage:
 *   node tests/verify_all_23_real.mjs
 *   node tests/verify_all_23_real.mjs --geometry-only
 *   node tests/verify_all_23_real.mjs --solo-only
 *   node tests/verify_all_23_real.mjs --pack-only
 *   node tests/verify_all_23_real.mjs --tracks=melbourne,monaco,spa
 *   node tests/verify_all_23_real.mjs --reg=SPEC_2027 --diff=INTERMEDIATE --weather=DRY --pack-laps=2
 */

import { performance } from 'node:perf_hooks';
import {
  REG_SPECS,
  CAR_CONSTANTS,
  TEAMS_2026,
  DIFFICULTY_PRESETS,
  WEATHER_PRESETS,
  TRACK_LIST,
} from '../src/constants.js';
import { buildTrack, sampleTrack } from '../src/tracks.js';
import { createCarState, stepCarPhysics, resolveCarCollisions } from '../src/physics.js';
import { createAIProfile, computeAIControls } from '../src/ai.js';
import {
  createRaceState,
  startRaceLights,
  stepRaceDirector,
  requestPitStop,
  triggerQuickPitService,
} from '../src/rules.js';

const DEFAULT_PACK_TRACKS = ['melbourne', 'monaco', 'silverstone', 'monza', 'baku'];

const LENGTH_TOLERANCE_PCT = 2.0;
const MIN_RADIUS_LIMIT_M = 9.0;
const GEOM_RADIUS_WARN_M = 9.0;
const GEOM_RADIUS_FAIL_M = 7.0;
const WINDING_TOLERANCE = 0.12;      // | |turns| - 1.0 | <= 0.12
const FIG8_WINDING_TOLERANCE = 0.25; // | turns | <= 0.25 for Suzuka

const MIN_ELEVATION_RANGE_M = {
  spa: 85,
  spielberg: 50,
  monaco: 35,
  austin: 30,
  interlagos: 30,
  suzuka: 30,
};

// Real-world circuit direction (CW, CCW, or FIG8)
const EXPECTED_DIRECTION = {
  melbourne: 'CW',
  shanghai: 'CW',
  suzuka: 'FIG8',
  miami: 'CCW',
  montreal: 'CW',
  monaco: 'CW',
  barcelona: 'CW',
  spielberg: 'CW',
  silverstone: 'CW',
  spa: 'CW',
  budapest: 'CW',
  zandvoort: 'CW',
  monza: 'CW',
  madrid: 'CW',
  baku: 'CCW',
  sepang: 'CW',
  singapore: 'CCW',
  austin: 'CCW',
  mexico: 'CW',
  interlagos: 'CCW',
  lasvegas: 'CCW',
  lusail: 'CW',
  abudhabi: 'CCW',
};

const NUMERIC_CAR_FIELDS = [
  's', 'prevS', 'd', 'yawErr', 'vx', 'vy', 'yawRate', 'speed',
  'ax', 'ay', 'roll', 'pitch', 'heave', 'elevation',
  'steerInput', 'steerAngle', 'steerWheelDeg', 'throttle', 'brake',
  'gear', 'rpm', 'shiftTimer', 'fuelKg',
  'batteryMJ', 'lapHarvestMJ', 'lapDeployMJ', 'totalHarvestMJ', 'totalDeployMJ',
  'iceKW', 'mgukKW', 'turboSpool',
  'aeroOpen', 'slipstreamFactor', 'dirtyAirFactor',
  'downforceN', 'dragN', 'frontDownforceN', 'rearDownforceN',
  'avgTyreTemp', 'avgTyreWear', 'brakeTempF', 'brakeTempR',
  'brakeBias', 'diffLock', 'engineBrake',
  'offTrackWheels', 'kerbRumble', 'pitTimer',
  'lap', 'maxLapReached', 'totalDistance', 'raceTime', 'lapStartTime',
  'position', 'gapToLeader', 'intervalAhead', 'distAheadM',
  'warnings', 'penaltySec', 'sparkTimer', 'smokeLevel', 'sprayLevel',
];

const TYRE_CORNERS = ['fl', 'fr', 'rl', 'rr'];
const TYRE_FIELDS = ['temp', 'surfTemp', 'wear', 'flatSpot', 'slip', 'lockup', 'load'];

const STUCK_SPEED_MS = 3.5;
const STUCK_EVENT_SEC = 2.0;
const STUCK_FOREVER_SEC = 5.0;
const SOLO_MAX_SIM_SEC = 210;
const PACK_MAX_SIM_SEC = 360;

function parseArgs(argv) {
  const opts = {
    geometry: true,
    solo: true,
    pack: true,
    tracks: null,
    regId: 'SPEC_2027',
    diffId: 'INTERMEDIATE',
    weatherId: 'DRY',
    packLaps: 2,
    hz: 120,
  };

  let explicitMode = false;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      console.log('Usage: node tests/verify_all_23_real.mjs [--geometry-only|--solo-only|--pack-only] [--tracks=id1,id2] [--reg=SPEC_2027] [--diff=INTERMEDIATE] [--weather=DRY] [--pack-laps=2] [--hz=120]');
      process.exit(0);
    } else if (arg === '--geometry-only') {
      if (!explicitMode) { opts.geometry = false; opts.solo = false; opts.pack = false; explicitMode = true; }
      opts.geometry = true;
    } else if (arg === '--solo-only') {
      if (!explicitMode) { opts.geometry = false; opts.solo = false; opts.pack = false; explicitMode = true; }
      opts.solo = true;
    } else if (arg === '--pack-only') {
      if (!explicitMode) { opts.geometry = false; opts.solo = false; opts.pack = false; explicitMode = true; }
      opts.pack = true;
    } else if (arg.startsWith('--tracks=')) {
      opts.tracks = arg.slice('--tracks='.length).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    } else if (arg.startsWith('--reg=')) {
      opts.regId = arg.slice('--reg='.length).trim();
    } else if (arg.startsWith('--diff=')) {
      opts.diffId = arg.slice('--diff='.length).trim();
    } else if (arg.startsWith('--weather=')) {
      opts.weatherId = arg.slice('--weather='.length).trim();
    } else if (arg.startsWith('--pack-laps=')) {
      opts.packLaps = Math.max(1, Math.round(Number(arg.slice('--pack-laps='.length)) || 2));
    } else if (arg.startsWith('--hz=')) {
      opts.hz = Math.max(30, Math.round(Number(arg.slice('--hz='.length)) || 120));
    } else {
      throw new Error(`Unknown CLI option: ${arg}`);
    }
  }
  return opts;
}

function fmt(n, digits = 2) {
  return Number.isFinite(n) ? n.toFixed(digits) : 'N/A';
}

function wrapS(s, L) {
  if (!(L > 0) || !Number.isFinite(s)) return NaN;
  return ((s % L) + L) % L;
}

function wrapForwardDist(a, b, L) {
  if (!(L > 0) || !Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  let d = b - a;
  while (d < 0) d += L;
  while (d >= L) d -= L;
  return d;
}

function signedAngleDelta(ax, az, bx, bz) {
  const cross = ax * bz - az * bx;
  const dot = ax * bx + az * bz;
  return Math.atan2(cross, dot);
}

function circumradius2D(ax, az, bx, bz, cx, cz) {
  const abx = bx - ax;
  const abz = bz - az;
  const bcx = cx - bx;
  const bcz = cz - bz;
  const cax = ax - cx;
  const caz = az - cz;
  const aLen = Math.hypot(abx, abz);
  const bLen = Math.hypot(bcx, bcz);
  const cLen = Math.hypot(cax, caz);
  const area2 = Math.abs(abx * (cz - az) - abz * (cx - ax));
  if (area2 < 1e-9 || aLen < 1e-6 || bLen < 1e-6 || cLen < 1e-6) return Infinity;
  return (aLen * bLen * cLen) / (2 * area2);
}

function checkCarFinite(car, tick, phase, trackId, issues) {
  let bad = 0;
  for (let f = 0; f < NUMERIC_CAR_FIELDS.length; f++) {
    const key = NUMERIC_CAR_FIELDS[f];
    const val = car[key];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      bad++;
      if (issues.length < 12) {
        issues.push(`${trackId} tick=${tick} phase=${phase} ${car.id} ${key}=${val}`);
      }
    }
  }
  const tyres = car.tyres;
  if (tyres) {
    for (let c = 0; c < 4; c++) {
      const corner = tyres[TYRE_CORNERS[c]];
      if (!corner) continue;
      for (let tf = 0; tf < TYRE_FIELDS.length; tf++) {
        const key = TYRE_FIELDS[tf];
        const val = corner[key];
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          bad++;
          if (issues.length < 12) {
            issues.push(`${trackId} tick=${tick} phase=${phase} ${car.id} tyres.${TYRE_CORNERS[c]}.${key}=${val}`);
          }
        }
      }
    }
  }
  return bad;
}

function buildCars(trackId, regSpec, diff, weather, lapLimit, solo = false) {
  const startWet = weather.startWetness || 0;
  const cars = [];
  let idx = 0;

  for (let t = 0; t < TEAMS_2026.length; t++) {
    const team = TEAMS_2026[t];
    for (let d = 0; d < team.drivers.length; d++) {
      const driver = team.drivers[d];
      let tyreCompound;
      if (solo) {
        tyreCompound = startWet >= 0.60 ? 'WET' : startWet >= 0.22 ? 'INTER' : 'SOFT';
      } else if (startWet >= 0.60) {
        tyreCompound = 'WET';
      } else if (startWet >= 0.22) {
        tyreCompound = 'INTER';
      } else {
        const mod = idx % 3;
        tyreCompound = mod === 0 ? 'SOFT' : mod === 1 ? 'MEDIUM' : 'HARD';
      }

      const car = createCarState({
        id: `${team.short}-${driver.code}`,
        index: idx,
        isPlayer: false,
        team,
        driver,
        regSpec,
        tyreCompound,
        fuelKg: Math.min(CAR_CONSTANTS.maxFuelKg, Math.max(18, 12 + lapLimit * 2.5)),
        assistMode: (driver.skill >= 1.003 && diff.id !== 'INTERMEDIATE') ? 'PRO' : 'INTERMEDIATE',
        aeroMode: 'AUTO',
        deployMode: 'HIGH',
        engineBrake: (trackId === 'monza' || trackId === 'monaco') ? 4 : CAR_CONSTANTS.defaultEngineBrake,
        ersMode: 'BAL',
      });

      car.ai = createAIProfile(team, driver, diff, idx);
      car.pitStopsDone = 0;
      car.mandatoryPitDone = false;
      car.usedCompounds = [tyreCompound];
      car.nextPitCompound = tyreCompound === 'SOFT' ? 'MEDIUM' : 'SOFT';
      car.isSpinning = false;
      cars.push(car);
      idx++;
      if (solo) return cars;
    }
  }
  return cars;
}

// ============================================================================
// 1. GEOMETRY & METADATA VERIFICATION (ALL 23 CIRCUITS)
// ============================================================================
function verifyTrackGeometry(entry) {
  const track = buildTrack(entry.id);
  const samples = track.samples || [];
  const n = samples.length;
  const L = track.length;
  const targetM = entry.lengthHintKm * 1000;
  const lenErrPct = Number.isFinite(L) && targetM > 0 ? ((L - targetM) / targetM) * 100 : NaN;
  const flags = [];
  const notes = [];

  if (!Number.isFinite(L) || L <= 0) {
    flags.push(`BAD_LENGTH(${L})`);
  } else if (Math.abs(lenErrPct) > LENGTH_TOLERANCE_PCT) {
    flags.push(`LEN_ERR(${fmt(lenErrPct, 2)}%, got=${fmt(L, 1)}m vs target=${fmt(targetM, 0)}m)`);
  }

  if (n < 50) {
    flags.push(`TOO_FEW_SAMPLES(${n})`);
  }

  let sampleNonFinite = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  let maxAbsCurv = 0;
  let minRadiusCurvAtS = 0;
  let sumCurvDs = 0;
  let sumTanDelta = 0;
  let sumChordDelta = 0;
  let minRadiusGeom1 = Infinity;
  let minRadiusGeom1AtS = 0;
  let minRadiusGeom2 = Infinity;
  let minRadiusGeom2AtS = 0;
  let minRoadWidth = Infinity;
  let hasPitEntrySample = false;
  let hasPitBoxSample = false;
  let hasPitExitSample = false;

  const spacing = Number.isFinite(track.sampleSpacing) && track.sampleSpacing > 0
    ? track.sampleSpacing
    : (n > 0 ? L / n : 1);

  for (let i = 0; i < n; i++) {
    const cur = samples[i];
    const nxt = samples[(i + 1) % n];
    const prv = samples[(i - 1 + n) % n];
    const nxt2 = samples[(i + 2) % n];
    const prv2 = samples[(i - 2 + n) % n];

    const checkFields = ['s', 'x', 'y', 'z', 'dx', 'dz', 'nx', 'nz', 'curvature', 'slope', 'banking', 'roadWidth'];
    for (let f = 0; f < checkFields.length; f++) {
      const k = checkFields[f];
      if (!Number.isFinite(cur[k])) {
        sampleNonFinite++;
        if (notes.length < 6) notes.push(`sample[${i}].${k}=${cur[k]}`);
      }
    }

    if (cur.y < minY) minY = cur.y;
    if (cur.y > maxY) maxY = cur.y;
    if (cur.roadWidth < minRoadWidth) minRoadWidth = cur.roadWidth;
    if (cur.isPitEntry) hasPitEntrySample = true;
    if (cur.isPitBox) hasPitBoxSample = true;
    if (cur.isPitExit) hasPitExitSample = true;

    const absC = Math.abs(cur.curvature || 0);
    if (absC > maxAbsCurv) {
      maxAbsCurv = absC;
      minRadiusCurvAtS = cur.s;
    }

    const ds = (i < n - 1) ? (nxt.s - cur.s) : Math.max(0.01, L - cur.s);
    const safeDs = ds > 0 && ds < L * 0.1 ? ds : spacing;
    sumCurvDs += (cur.curvature || 0) * safeDs;

    sumTanDelta += signedAngleDelta(cur.dx, cur.dz, nxt.dx, nxt.dz);

    const c1x = cur.x - prv.x;
    const c1z = cur.z - prv.z;
    const c2x = nxt.x - cur.x;
    const c2z = nxt.z - cur.z;
    if (Math.hypot(c1x, c1z) > 1e-5 && Math.hypot(c2x, c2z) > 1e-5) {
      sumChordDelta += signedAngleDelta(c1x, c1z, c2x, c2z);
    }

    const r1 = circumradius2D(prv.x, prv.z, cur.x, cur.z, nxt.x, nxt.z);
    if (r1 < minRadiusGeom1) {
      minRadiusGeom1 = r1;
      minRadiusGeom1AtS = cur.s;
    }
    const r2 = circumradius2D(prv2.x, prv2.z, cur.x, cur.z, nxt2.x, nxt2.z);
    if (r2 < minRadiusGeom2) {
      minRadiusGeom2 = r2;
      minRadiusGeom2AtS = cur.s;
    }
  }

  if (sampleNonFinite > 0) flags.push(`SAMPLE_NAN(${sampleNonFinite})`);

  // Seam closure check
  let closureGapM = NaN;
  let seamHeadingDeg = NaN;
  if (n >= 2) {
    const first = samples[0];
    const last = samples[n - 1];
    const remDs = Math.max(0, L - last.s);
    const rawGap = Math.hypot(first.x - last.x, first.z - last.z);
    closureGapM = Math.max(0, rawGap - remDs * 1.15);
    const seamAng = Math.abs(signedAngleDelta(last.dx, last.dz, first.dx, first.dz)) * (180 / Math.PI);
    seamHeadingDeg = seamAng;
    const elevGap = Math.abs(first.y - last.y);
    if (rawGap > Math.max(12, spacing * 4.0)) {
      flags.push(`SEAM_POS_GAP(${fmt(rawGap, 2)}m)`);
    }
    if (elevGap > 1.5) {
      flags.push(`SEAM_ELEV_GAP(${fmt(elevGap, 2)}m)`);
    }
    if (seamAng > 15) {
      flags.push(`SEAM_HEADING_JUMP(${fmt(seamAng, 1)}deg)`);
    }
  }

  // Curvature / minimum radius check
  const minRadiusCurvM = maxAbsCurv > 1e-9 ? 1 / maxAbsCurv : Infinity;
  if (minRadiusCurvM < MIN_RADIUS_LIMIT_M) {
    flags.push(`MIN_RADIUS_CURV(${fmt(minRadiusCurvM, 2)}m<${MIN_RADIUS_LIMIT_M}m @s=${fmt(minRadiusCurvAtS, 0)}m)`);
  }
  if (minRadiusGeom1 < GEOM_RADIUS_FAIL_M) {
    flags.push(`GEOM_KINK(${fmt(minRadiusGeom1, 2)}m<${GEOM_RADIUS_FAIL_M}m @s=${fmt(minRadiusGeom1AtS, 0)}m)`);
  } else if (minRadiusGeom1 < GEOM_RADIUS_WARN_M) {
    notes.push(`geomR1=${fmt(minRadiusGeom1, 2)}m @s=${fmt(minRadiusGeom1AtS, 0)}m (r2=${fmt(minRadiusGeom2, 2)}m)`);
  }

  // Winding direction check
  const turnsCurv = sumCurvDs / (2 * Math.PI);
  const turnsTan = sumTanDelta / (2 * Math.PI);
  const turnsChord = sumChordDelta / (2 * Math.PI);
  const expectedDir = EXPECTED_DIRECTION[entry.id] || 'CW';
  const normalCross = n > 0 ? (samples[0].dx * samples[0].nz - samples[0].dz * samples[0].nx) : 0;

  if (expectedDir === 'FIG8') {
    if (Math.abs(turnsTan) > FIG8_WINDING_TOLERANCE) {
      flags.push(`WINDING_FIG8_BAD(tan=${fmt(turnsTan, 3)}, curv=${fmt(turnsCurv, 3)})`);
    }
  } else {
    if (Math.abs(Math.abs(turnsTan) - 1.0) > WINDING_TOLERANCE) {
      flags.push(`WINDING_MAG(tan=${fmt(turnsTan, 3)}, curv=${fmt(turnsCurv, 3)})`);
    }
    if (Math.abs(turnsCurv - turnsTan) > 0.25 && Math.abs(turnsCurv + turnsTan) > 0.25) {
      flags.push(`WINDING_CURV_DISAGREE(tan=${fmt(turnsTan, 3)}, curv=${fmt(turnsCurv, 3)})`);
    }
    if (Math.abs(turnsChord - turnsTan) > 0.15) {
      notes.push(`turnsChord=${fmt(turnsChord, 3)} vs turnsTan=${fmt(turnsTan, 3)}`);
    }
  }

  // Elevation check
  const elevRangeSamples = (Number.isFinite(minY) && Number.isFinite(maxY)) ? (maxY - minY) : NaN;
  const elevRange = Number.isFinite(track.elevationRange) ? track.elevationRange : elevRangeSamples;
  const minElevReq = MIN_ELEVATION_RANGE_M[entry.id];
  if (!Number.isFinite(elevRangeSamples)) {
    flags.push('ELEV_NAN');
  } else if (minElevReq !== undefined && elevRangeSamples < minElevReq) {
    flags.push(`ELEV_LOW(${fmt(elevRangeSamples, 1)}m<${minElevReq}m)`);
  }

  // Active Aero zones check
  const zones = Array.isArray(track.activeAeroZones) ? track.activeAeroZones : [];
  const aeroCount = zones.length;
  if (entry.id === 'monaco' && aeroCount !== 0) {
    flags.push(`AERO_ZONES_MONACO(${aeroCount}!==0)`);
  } else if (entry.id === 'silverstone' && aeroCount !== 4) {
    flags.push(`AERO_ZONES_SILVERSTONE(${aeroCount}!==4)`);
  } else if (entry.id === 'monza' && aeroCount < 2) {
    flags.push(`AERO_ZONES_MONZA(${aeroCount}<2)`);
  }
  for (let z = 0; z < zones.length; z++) {
    const zn = zones[z];
    if (!Number.isFinite(zn.startS) || !Number.isFinite(zn.endS) || zn.startS < -0.5 || zn.startS > L + 0.5 || zn.endS < -0.5 || zn.endS > L + 0.5) {
      flags.push(`AERO_ZONE_RANGE(${zn.id || z}: ${fmt(zn.startS, 1)}->${fmt(zn.endS, 1)})`);
    } else {
      const zLen = wrapForwardDist(wrapS(zn.startS, L), wrapS(zn.endS, L), L);
      if (zLen < 50 || zLen > L * 0.45) {
        notes.push(`aeroZone ${zn.id || z} len=${fmt(zLen, 0)}m`);
      }
    }
  }

  // Pit lane check
  const pit = track.pitLane;
  let pitSpanM = NaN;
  let pitEntryToBoxM = NaN;
  let pitBoxLenM = NaN;
  let pitBoxToExitM = NaN;
  if (!pit) {
    flags.push('PIT_MISSING');
  } else {
    if (pit.side !== 'LEFT' && pit.side !== 'RIGHT') {
      flags.push(`PIT_SIDE_BAD(${pit.side})`);
    }
    if (!Number.isFinite(pit.offsetD) || pit.offsetD <= 0 || !Number.isFinite(pit.width) || pit.width <= 0) {
      flags.push(`PIT_DIM_BAD(offsetD=${pit.offsetD}, width=${pit.width})`);
    }
    const keys = ['entryS', 'boxStartS', 'boxEndS', 'exitS'];
    let pitCoordsValid = true;
    for (const k of keys) {
      const v = pit[k];
      if (!Number.isFinite(v) || v < 0 || v >= L + 1e-3) {
        flags.push(`PIT_${k}_RANGE(${fmt(v, 1)} not in [0,${fmt(L, 1)}))`);
        pitCoordsValid = false;
      }
    }
    if (pitCoordsValid) {
      pitEntryToBoxM = wrapForwardDist(wrapS(pit.entryS, L), wrapS(pit.boxStartS, L), L);
      pitBoxLenM = wrapForwardDist(wrapS(pit.boxStartS, L), wrapS(pit.boxEndS, L), L);
      pitBoxToExitM = wrapForwardDist(wrapS(pit.boxEndS, L), wrapS(pit.exitS, L), L);
      pitSpanM = pitEntryToBoxM + pitBoxLenM + pitBoxToExitM;

      if (pitEntryToBoxM <= 10 || pitBoxLenM <= 30 || pitBoxToExitM <= 10) {
        flags.push(`PIT_SEG_ORDER_BAD(e2b=${fmt(pitEntryToBoxM, 0)}m box=${fmt(pitBoxLenM, 0)}m b2x=${fmt(pitBoxToExitM, 0)}m)`);
      }
      if (pitSpanM < 100 || pitSpanM > L * 0.45) {
        flags.push(`PIT_SPAN_BAD(${fmt(pitSpanM, 0)}m on L=${fmt(L, 0)}m)`);
      }
    }
    if (!hasPitEntrySample || !hasPitBoxSample || !hasPitExitSample) {
      flags.push(`PIT_SAMPLE_FLAGS_MISSING(entry=${hasPitEntrySample}, box=${hasPitBoxSample}, exit=${hasPitExitSample})`);
    }
  }

  return {
    id: entry.id,
    round: entry.round,
    name: track.name || entry.name,
    lengthM: L,
    targetM,
    lenErrPct,
    samples: n,
    spacing,
    minRoadWidth,
    minY,
    maxY,
    elevRangeSamples,
    elevRange,
    minElevReq,
    turnsCurv,
    turnsTan,
    turnsChord,
    expectedDir,
    normalCross,
    aeroCount,
    minRadiusCurvM,
    minRadiusCurvAtS,
    minRadiusGeom1,
    minRadiusGeom1AtS,
    minRadiusGeom2,
    minRadiusGeom2AtS,
    closureGapM,
    seamHeadingDeg,
    pitSide: pit?.side || 'N/A',
    pitOffsetD: pit?.offsetD,
    pitSpanM,
    pitEntryToBoxM,
    pitBoxLenM,
    pitBoxToExitM,
    pitLane: pit,
    flags,
    notes,
  };
}

function applyWindingSignChecks(geomResults) {
  // Determine CW sign from the canonical CW tracks (melbourne, monza, silverstone) or majority of CW tracks
  const cwSamples = geomResults.filter(
    (r) => r.expectedDir === 'CW' && Math.abs(Math.abs(r.turnsTan) - 1.0) <= 0.25,
  );
  if (cwSamples.length === 0) return { cwSign: 1, basis: 'default' };
  let sumSign = 0;
  for (const r of cwSamples) sumSign += Math.sign(r.turnsTan);
  const cwSign = sumSign >= 0 ? 1 : -1;

  for (const r of geomResults) {
    if (r.expectedDir === 'FIG8') {
      r.detectedDir = Math.abs(r.turnsTan) <= FIG8_WINDING_TOLERANCE ? 'FIG8' : (Math.sign(r.turnsTan) === cwSign ? 'CW?' : 'CCW?');
      continue;
    }
    const sign = Math.sign(r.turnsTan);
    r.detectedDir = Math.abs(Math.abs(r.turnsTan) - 1.0) > 0.35
      ? `BAD(${fmt(r.turnsTan, 2)})`
      : (sign === cwSign ? 'CW' : 'CCW');
    if (r.detectedDir !== r.expectedDir && !r.flags.some((f) => f.startsWith('WINDING_MAG'))) {
      r.flags.push(`WINDING_DIR(got=${r.detectedDir} tan=${fmt(r.turnsTan, 3)}, exp=${r.expectedDir})`);
    }
  }
  return { cwSign, basis: `${cwSamples.length} CW tracks (${cwSign > 0 ? '+1=CW, -1=CCW' : '-1=CW, +1=CCW'})` };
}

// ============================================================================
// 2 & 3. SIMULATION RUNNER (SOLO 1-LAP & 22-CAR PACK)
// ============================================================================
function runSimulation({ trackId, regSpec, diff, weather, lapLimit, solo, hz }) {
  const fixedDt = 1 / hz;
  const maxSimSec = solo ? SOLO_MAX_SIM_SEC : PACK_MAX_SIM_SEC;
  const maxTicks = Math.ceil((maxSimSec + 10) / fixedDt);
  const maxAllowedHarvestCap = regSpec.maxHarvestPerLapMJ + (regSpec.overtakeExtraHarvestMJ || 0);

  const track = buildTrack(trackId);
  const cars = buildCars(trackId, regSpec, diff, weather, lapLimit, solo);
  const nCars = cars.length;
  const startPos = solo ? 1 : Math.min(10, nCars);

  const raceState = createRaceState(
    {
      lapLimit,
      weather,
      weatherId: weather.id,
      startPos,
      sessionMode: 'RACE',
      difficultyPreset: diff,
      trackId,
      regSpecId: regSpec.id,
    },
    track,
    regSpec,
  );
  raceState.difficultyPreset = diff;
  raceState.sessionMode = 'RACE';

  startRaceLights(raceState, cars, track, startPos);

  const initBatteryMJ = new Float64Array(nCars);
  const prevWall = new Uint8Array(nCars);
  const prevSpin = new Uint8Array(nCars);
  const prevSurface = new Array(nCars).fill('ASPHALT');
  const prevInPitFlag = new Uint8Array(nCars);
  const stuckTimer = new Float64Array(nCars);
  const maxStuckSec = new Float64Array(nCars);
  const stuck2sEvents = new Int32Array(nCars);
  const stuck2sActive = new Uint8Array(nCars);
  const stuckForeverEvents = new Int32Array(nCars);
  const stuckForeverActive = new Uint8Array(nCars);
  const wallHitByCar = new Int32Array(nCars);
  const spinByCar = new Int32Array(nCars);
  const gravelByCar = new Int32Array(nCars);
  const prevLap = new Int32Array(nCars);
  const prevTotalHarvest = new Float64Array(nCars);
  const prevTotalDeploy = new Float64Array(nCars);
  const prevBatteryBeforeDir = new Float64Array(nCars);
  const lapTimes = [];
  const lapHarvest = [];
  const lapDeploy = [];

  for (let i = 0; i < nCars; i++) {
    initBatteryMJ[i] = cars[i].batteryMJ;
    prevLap[i] = cars[i].lap;
  }

  let nonFiniteCount = 0;
  const nonFiniteIssues = [];
  let collisionsTotal = 0;
  let wallHitEvents = 0;
  let wallHitTicks = 0;
  let maxWallSpeedKmh = 0;
  let spinEvents = 0;
  let spinTicks = 0;
  let gravelEvents = 0;
  let gravelTicks = 0;
  let maxSpeedKmh = 0;
  let maxSpeedDetail = '';
  let maxBattErr = 0;
  let maxLapHarvestSeen = 0;
  let harvestCapExceededTicks = 0;
  let resetChecks = 0;
  let resetFailures = 0;
  let aeroOpenTicks = 0;
  let racingTicks = 0;
  let lightsTicks = 0;
  let jumpStarts = 0;

  const bogusLap1InPit = [];
  const legitLap1Pits = [];
  const stuckDetails = [];

  const tStart = performance.now();
  let tick = 0;
  while (tick < maxTicks && raceState.phase !== 'FINISHED') {
    const inLights = raceState.phase === 'LIGHTS';
    const inFinished = raceState.phase === 'FINISHED';

    for (let i = 0; i < nCars; i++) {
      const car = cars[i];
      const aiCtrl = computeAIControls(car, cars, track, regSpec, raceState, fixedDt);
      car.ersMode = aiCtrl.ersMode || car.ersMode;
      car.deployMode = aiCtrl.deployMode || car.deployMode || 'HIGH';
      car.engineBrake = aiCtrl.engineBrake ?? car.engineBrake ?? 3;
      car.aeroMode = 'AUTO';

      if (aiCtrl.wantPit && !inFinished && raceState.phase === 'RACING' && car.pitState === 'NONE' && !car.dnf) {
        requestPitStop(car, raceState, aiCtrl.pitCompound);
        const sInfo = sampleTrack(track, car.s);
        const pastLaunch = (car.totalDistance || 0) > track.length * 0.30;
        if (pastLaunch && sInfo && (sInfo.isPitEntry || sInfo.isPitBox || car.inPitLane)) {
          triggerQuickPitService(car, raceState, aiCtrl.pitCompound);
        }
      }

      const controls = {
        throttle: aiCtrl.throttle,
        brake: aiCtrl.brake,
        steer: aiCtrl.steer,
        boost: aiCtrl.boost,
        requestAero: aiCtrl.requestAero,
        pitLimiter: aiCtrl.pitLimiter,
        inLights,
      };

      const prevSpeed = car.speed;
      stepCarPhysics(car, fixedDt, track, regSpec, cars, raceState.wetness || 0, controls);

      if (!inLights && !car.finished && !car.dnf) {
        if (car.hitWall) {
          wallHitTicks++;
          if (!prevWall[i]) {
            wallHitEvents++;
            wallHitByCar[i]++;
            const spdKmh = Math.max(prevSpeed, car.speed) * 3.6;
            if (spdKmh > maxWallSpeedKmh) maxWallSpeedKmh = spdKmh;
          }
        }
        prevWall[i] = car.hitWall ? 1 : 0;

        if (car.isSpinning) {
          spinTicks++;
          if (!prevSpin[i]) {
            spinEvents++;
            spinByCar[i]++;
          }
        }
        prevSpin[i] = car.isSpinning ? 1 : 0;

        if (car.surface === 'GRAVEL') {
          gravelTicks++;
          if (prevSurface[i] !== 'GRAVEL') {
            gravelEvents++;
            gravelByCar[i]++;
          }
        }
        prevSurface[i] = car.surface;
      }

      prevBatteryBeforeDir[i] = car.batteryMJ;
      prevLap[i] = car.lap;

      if (car.lapHarvestMJ > maxLapHarvestSeen) maxLapHarvestSeen = car.lapHarvestMJ;
      if (car.lapHarvestMJ > maxAllowedHarvestCap + 1e-5) harvestCapExceededTicks++;
    }

    if (!inLights && nCars > 1) {
      collisionsTotal += resolveCarCollisions(cars, track, fixedDt, regSpec);
    }

    stepRaceDirector(raceState, cars, track, regSpec, fixedDt);

    if (inLights) lightsTicks++;
    else racingTicks++;

    for (let i = 0; i < nCars; i++) {
      const car = cars[i];
      nonFiniteCount += checkCarFinite(car, tick, raceState.phase, trackId, nonFiniteIssues);

      // Lap 1 bogus IN PIT check (matches HUD predicate: inPitLane || pitState === 'STOPPING')
      const isInPitNow = Boolean(car.inPitLane || car.pitState === 'STOPPING');
      const lap1Window = car.lap <= 1 || (car.totalDistance || 0) < track.length * 0.99;
      if (isInPitNow && !prevInPitFlag[i] && lap1Window && !car.dnf) {
        const detail = `${car.id}(t=${fmt(raceState.raceTime, 2)}s phase=${raceState.phase} L${car.lap} s=${fmt(car.s, 1)}m d=${fmt(car.d, 2)}m dist=${fmt(car.totalDistance || 0, 0)}m pitSt=${car.pitState} inPit=${car.inPitLane} req=${!!car.pitRequested} aiPitL=${car.ai?.pitLap})`;
        const isBogus = inLights
          || raceState.raceTime < 5.0
          || !car.pitRequested
          || (car.totalDistance || 0) < track.length * 0.72
          || solo;
        if (isBogus) {
          if (bogusLap1InPit.length < 25) bogusLap1InPit.push(detail);
          else bogusLap1InPit._overflow = (bogusLap1InPit._overflow || 0) + 1;
        } else {
          if (legitLap1Pits.length < 15) legitLap1Pits.push(detail);
        }
      }
      prevInPitFlag[i] = isInPitNow ? 1 : 0;

      if (!inLights) {
        const kmh = car.speed * 3.6;
        if (kmh > maxSpeedKmh) {
          maxSpeedKmh = kmh;
          maxSpeedDetail = `${car.id} L${car.lap} s=${fmt(car.s, 0)}m`;
        }
        if (car.aeroOpen > 0.25) aeroOpenTicks++;

        const expectedBatt = initBatteryMJ[i] + car.totalHarvestMJ - car.totalDeployMJ;
        const battErr = Math.abs(car.batteryMJ - expectedBatt);
        if (battErr > maxBattErr) maxBattErr = battErr;

        if (!car.finished && !car.dnf) {
          if (raceState.raceTime > 2.0 && car.pitState !== 'STOPPING') {
            if (car.speed < STUCK_SPEED_MS) {
              stuckTimer[i] += fixedDt;
              if (stuckTimer[i] > maxStuckSec[i]) maxStuckSec[i] = stuckTimer[i];
              if (stuckTimer[i] > STUCK_EVENT_SEC && !stuck2sActive[i]) {
                stuck2sActive[i] = 1;
                stuck2sEvents[i]++;
                if (stuckDetails.length < 16) {
                  stuckDetails.push(`${car.id}(t=${fmt(raceState.raceTime, 1)}s L${car.lap} s=${fmt(car.s, 0)}m d=${fmt(car.d, 2)}m spd=${fmt(kmh, 1)}km/h surf=${car.surface} pit=${car.pitState})`);
                }
              }
              if (stuckTimer[i] >= STUCK_FOREVER_SEC && !stuckForeverActive[i]) {
                stuckForeverActive[i] = 1;
                stuckForeverEvents[i]++;
              }
            } else {
              stuckTimer[i] = 0;
              stuck2sActive[i] = 0;
              stuckForeverActive[i] = 0;
            }
          } else {
            stuckTimer[i] = 0;
          }
        }

        if (car.lap > prevLap[i]) {
          resetChecks++;
          if (
            Math.abs(car.lapHarvestMJ) > 1e-9 ||
            Math.abs(car.lapDeployMJ) > 1e-9 ||
            Math.abs(car.batteryMJ - prevBatteryBeforeDir[i]) > 1e-9
          ) {
            resetFailures++;
          }
          if (car.lastLapTime !== null && Number.isFinite(car.lastLapTime)) {
            lapTimes.push(car.lastLapTime);
          }
          lapHarvest.push(car.totalHarvestMJ - prevTotalHarvest[i]);
          lapDeploy.push(car.totalDeployMJ - prevTotalDeploy[i]);
          prevTotalHarvest[i] = car.totalHarvestMJ;
          prevTotalDeploy[i] = car.totalDeployMJ;
        }
      }
    }

    tick++;
  }

  const wallMs = performance.now() - tStart;
  const totalTicks = lightsTicks + racingTicks;
  const msPer1kTicks = totalTicks > 0 ? (wallMs / totalTicks) * 1000 : NaN;

  let finishedCount = 0;
  let dnfCount = 0;
  const dnfReasons = {};
  const dnfCars = [];
  const unfinishedCars = [];
  let totalPitStops = 0;
  let totalStuck2s = 0;
  let totalStuckForever = 0;
  const stuckCars = [];

  for (let i = 0; i < nCars; i++) {
    const car = cars[i];
    if (car.jumpStart) jumpStarts++;
    totalPitStops += car.pitStopsDone || 0;
    if (car.dnf) {
      dnfCount++;
      const reason = car.dnfReason || 'UNKNOWN';
      dnfReasons[reason] = (dnfReasons[reason] || 0) + 1;
      dnfCars.push(`${car.id}(${reason} L${car.lap} s=${fmt(car.s, 0)}m)`);
    } else if (car.finished) {
      finishedCount++;
    } else {
      unfinishedCars.push(`${car.id}(L${car.lap} s=${fmt(car.s, 0)}m spd=${fmt(car.speed * 3.6, 1)}km/h pit=${car.pitState} surf=${car.surface})`);
    }
    if (stuck2sEvents[i] > 0) {
      totalStuck2s += stuck2sEvents[i];
      stuckCars.push(`${car.id}(max=${fmt(maxStuckSec[i], 2)}s x${stuck2sEvents[i]})`);
    }
    if (stuckForeverEvents[i] > 0) {
      totalStuckForever += stuckForeverEvents[i];
    }
  }

  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  const timedOut = raceState.phase !== 'FINISHED';
  const bogusCount = bogusLap1InPit.length + (bogusLap1InPit._overflow || 0);
  const activeFinishedOrDnf = finishedCount + dnfCount;

  const flags = [];
  if (nonFiniteCount > 0) flags.push(`NAN(${nonFiniteCount})`);
  if (solo) {
    if (dnfCount > 0) flags.push(`DNF(${dnfCars.join(',')})`);
    if (finishedCount < 1) flags.push(`UNFINISHED(L${cars[0].lap} s=${fmt(cars[0].s, 0)}m)`);
    if (totalStuck2s > 0) flags.push(`STUCK_2S(${totalStuck2s} max=${fmt(maxStuckSec[0], 2)}s)`);
    if (wallHitEvents > 0) flags.push(`WALL_HITS(${wallHitEvents})`);
    if (spinEvents > 0) flags.push(`SPINS(${spinEvents})`);
  } else {
    if (totalStuckForever > 0) flags.push(`STUCK_FOREVER(${totalStuckForever})`);
    if (timedOut || unfinishedCars.length > 0) flags.push(`UNFINISHED(${unfinishedCars.length} non-DNF)`);
    if (dnfCount > 6) flags.push(`HIGH_DNF(${dnfCount}/${nCars})`);
    if (totalStuck2s > 0) flags.push(`STUCK_2S(${totalStuck2s})`);
  }
  if (bogusCount > 0) flags.push(`BOGUS_LAP1_IN_PIT(${bogusCount})`);
  if (maxBattErr > 1e-4) flags.push(`BATT_ERR(${maxBattErr.toExponential(2)})`);
  if (harvestCapExceededTicks > 0) flags.push(`HARV_CAP_EXCEEDED(${harvestCapExceededTicks})`);
  if (resetFailures > 0) flags.push(`RESET_ENERGY_FAIL(${resetFailures})`);
  if (jumpStarts > 0) flags.push(`JUMP_STARTS(${jumpStarts})`);

  return {
    trackId,
    trackName: track.name || trackId,
    trackLenM: track.length,
    pitSide: track.pitLane?.side || 'N/A',
    solo,
    lapLimit,
    nCars,
    finishedCount,
    dnfCount,
    dnfReasons,
    dnfCars,
    activeFinishedOrDnf,
    unfinishedCars,
    timedOut,
    raceTimeSec: raceState.raceTime,
    totalTicks,
    wallMs,
    msPer1kTicks,
    nonFiniteCount,
    nonFiniteIssues,
    totalStuck2s,
    totalStuckForever,
    maxStuckSecAny: Math.max(...maxStuckSec),
    stuckCars,
    stuckDetails,
    wallHitEvents,
    wallHitTicks,
    maxWallSpeedKmh,
    spinEvents,
    spinTicks,
    gravelEvents,
    gravelTicks,
    collisionsTotal,
    totalPitStops,
    bogusCount,
    bogusLap1InPit,
    legitLap1Pits,
    maxSpeedKmh,
    maxSpeedDetail,
    avgLapSec: avg(lapTimes),
    fastestLapSec: lapTimes.length ? Math.min(...lapTimes) : NaN,
    soloLapSec: solo ? (lapTimes[0] ?? raceState.raceTime) : NaN,
    avgHarvestMJ: avg(lapHarvest),
    avgDeployMJ: avg(lapDeploy),
    maxLapHarvestSeen,
    maxAllowedHarvestCap,
    harvestCapExceededTicks,
    maxBattErr,
    resetChecks,
    resetFailures,
    aeroOpenPct: racingTicks > 0 ? (aeroOpenTicks / (racingTicks * nCars)) * 100 : 0,
    jumpStarts,
    flags,
  };
}

// ============================================================================
// MAIN
// ============================================================================
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const regSpec = REG_SPECS[opts.regId] || REG_SPECS.SPEC_2027;
  const diff = DIFFICULTY_PRESETS[opts.diffId] || DIFFICULTY_PRESETS.INTERMEDIATE;
  const weather = WEATHER_PRESETS[opts.weatherId] || WEATHER_PRESETS.DRY;

  const selectedEntries = opts.tracks
    ? TRACK_LIST.filter((t) => opts.tracks.includes(t.id))
    : TRACK_LIST;
  const selectedPackIds = opts.tracks
    ? opts.tracks.filter((id) => TRACK_LIST.some((t) => t.id === id))
    : DEFAULT_PACK_TRACKS.filter((id) => TRACK_LIST.some((t) => t.id === id));

  console.log('='.repeat(126));
  console.log(`F1 2026-2027 ALL-23-CIRCUIT REAL VERIFICATION`);
  console.log(`Calendar=${TRACK_LIST.length} tracks | Selected=${selectedEntries.length} | Spec=${regSpec.id} | Diff=${diff.id} | Weather=${weather.id} | Hz=${opts.hz} | PackLaps=${opts.packLaps}`);
  console.log('='.repeat(126));

  let totalFlagged = 0;

  if (TRACK_LIST.length !== 23) {
    console.log(`[DEFECT] Expected 23 circuits in TRACK_LIST, found ${TRACK_LIST.length}`);
    totalFlagged++;
  }

  // --- SECTION 1: GEOMETRY ---
  if (opts.geometry) {
    console.log('\n' + '-'.repeat(126));
    console.log('1) TRACK GEOMETRY & METADATA CHECK');
    console.log('-'.repeat(126));
    const geomResults = selectedEntries.map((entry) => verifyTrackGeometry(entry));
    const windingInfo = applyWindingSignChecks(geomResults);
    console.log(`Inferred winding convention: ${windingInfo.basis}`);
    console.log('Track        | Len(m)  | Err%   | Dir/Exp    | TurnsTan | Elev(m) | Aero | MinR_C | MinR_G | PitSide | PitSpan | Status');
    console.log('-'.repeat(126));
    for (const r of geomResults) {
      const status = r.flags.length === 0 ? 'PASS' : r.flags.join('; ');
      if (r.flags.length > 0) totalFlagged++;
      console.log(
        `${r.id.padEnd(12)} | ` +
        `${fmt(r.lengthM, 1).padStart(7)} | ` +
        `${fmt(r.lenErrPct, 2).padStart(6)} | ` +
        `${(`${r.detectedDir}/${r.expectedDir}`).padEnd(10)} | ` +
        `${fmt(r.turnsTan, 3).padStart(8)} | ` +
        `${fmt(r.elevRangeSamples, 1).padStart(7)} | ` +
        `${String(r.aeroCount).padStart(4)} | ` +
        `${fmt(r.minRadiusCurvM, 1).padStart(6)} | ` +
        `${fmt(r.minRadiusGeom1, 1).padStart(6)} | ` +
        `${r.pitSide.padEnd(7)} | ` +
        `${fmt(r.pitSpanM, 0).padStart(7)} | ` +
        `${status}`,
      );
      if (r.flags.length > 0 || r.notes.length > 0) {
        const extra = [];
        if (r.pitLane) {
          extra.push(`pit[e=${fmt(r.pitLane.entryS, 0)} b0=${fmt(r.pitLane.boxStartS, 0)} b1=${fmt(r.pitLane.boxEndS, 0)} x=${fmt(r.pitLane.exitS, 0)}]`);
        }
        extra.push(`y=[${fmt(r.minY, 1)},${fmt(r.maxY, 1)}]`);
        extra.push(`turnsCurv=${fmt(r.turnsCurv, 3)}`);
        extra.push(`seamAngle=${fmt(r.seamHeadingDeg, 1)}deg`);
        if (r.notes.length) extra.push(`notes: ${r.notes.join('; ')}`);
        console.log(`   -> ${extra.join(' | ')}`);
      }
    }
    const geomPass = geomResults.filter((r) => r.flags.length === 0).length;
    console.log(`Geometry summary: ${geomPass}/${geomResults.length} PASS`);
  }

  // --- SECTION 2: SOLO 1-LAP AI ---
  if (opts.solo) {
    console.log('\n' + '-'.repeat(126));
    console.log('2) 1-LAP SOLO AI CHECK (1 car, standing start, RACE mode)');
    console.log('-'.repeat(126));
    console.log('Track        | Fin | NaN | Pit   | Lap(s) | TopKmh | Walls | Spins | Grvl | Stk2s | BogPit | Aero% | HarvMJ | DepMJ | ms     | Status');
    console.log('-'.repeat(126));
    const soloResults = [];
    for (const entry of selectedEntries) {
      const r = runSimulation({
        trackId: entry.id,
        regSpec,
        diff,
        weather,
        lapLimit: 1,
        solo: true,
        hz: opts.hz,
      });
      soloResults.push(r);
      if (r.flags.length > 0) totalFlagged++;
      const status = r.flags.length === 0 ? 'PASS' : r.flags.join('; ');
      console.log(
        `${r.trackId.padEnd(12)} | ` +
        `${(`${r.finishedCount}/1`).padEnd(3)} | ` +
        `${String(r.nonFiniteCount).padStart(3)} | ` +
        `${r.pitSide.padEnd(5)} | ` +
        `${fmt(r.soloLapSec, 2).padStart(6)} | ` +
        `${fmt(r.maxSpeedKmh, 1).padStart(6)} | ` +
        `${String(r.wallHitEvents).padStart(5)} | ` +
        `${String(r.spinEvents).padStart(5)} | ` +
        `${String(r.gravelEvents).padStart(4)} | ` +
        `${String(r.totalStuck2s).padStart(5)} | ` +
        `${String(r.bogusCount).padStart(6)} | ` +
        `${fmt(r.aeroOpenPct, 1).padStart(5)} | ` +
        `${fmt(r.avgHarvestMJ, 2).padStart(6)} | ` +
        `${fmt(r.avgDeployMJ, 2).padStart(5)} | ` +
        `${fmt(r.wallMs, 0).padStart(6)} | ` +
        `${status}`,
      );
      if (r.flags.length > 0) {
        if (r.nonFiniteIssues.length) console.log(`   -> NaN: ${r.nonFiniteIssues.join(' | ')}`);
        if (r.stuckDetails.length) console.log(`   -> Stuck: ${r.stuckDetails.join(' | ')}`);
        if (r.bogusLap1InPit.length) console.log(`   -> BogusL1Pit: ${r.bogusLap1InPit.join(' | ')}`);
        if (r.wallHitEvents > 0) console.log(`   -> MaxWallImpactSpd: ${fmt(r.maxWallSpeedKmh, 1)} km/h`);
      }
    }
    const soloPass = soloResults.filter((r) => r.flags.length === 0).length;
    console.log(`Solo 1-lap summary: ${soloPass}/${soloResults.length} PASS`);
  }

  // --- SECTION 3: 22-CAR x N-LAP PACK ---
  if (opts.pack) {
    console.log('\n' + '-'.repeat(126));
    console.log(`3) 22-CAR x ${opts.packLaps}-LAP PACK CHECK (${selectedPackIds.join(', ')})`);
    console.log('-'.repeat(126));
    console.log('Track        | Fin   | DNF | Unf | NaN | Stk2s | Stk5s | Colls | Walls | Spins | BogPit | Pits | FastL  | TopKmh | ms/1kT | Status');
    console.log('-'.repeat(126));
    const packResults = [];
    for (const trackId of selectedPackIds) {
      const r = runSimulation({
        trackId,
        regSpec,
        diff,
        weather,
        lapLimit: opts.packLaps,
        solo: false,
        hz: opts.hz,
      });
      packResults.push(r);
      if (r.flags.length > 0) totalFlagged++;
      const status = r.flags.length === 0 ? 'PASS' : r.flags.join('; ');
      console.log(
        `${r.trackId.padEnd(12)} | ` +
        `${(`${r.finishedCount}/${r.nCars}`).padEnd(5)} | ` +
        `${String(r.dnfCount).padStart(3)} | ` +
        `${String(r.unfinishedCars.length).padStart(3)} | ` +
        `${String(r.nonFiniteCount).padStart(3)} | ` +
        `${String(r.totalStuck2s).padStart(5)} | ` +
        `${String(r.totalStuckForever).padStart(5)} | ` +
        `${String(r.collisionsTotal).padStart(5)} | ` +
        `${String(r.wallHitEvents).padStart(5)} | ` +
        `${String(r.spinEvents).padStart(5)} | ` +
        `${String(r.bogusCount).padStart(6)} | ` +
        `${String(r.totalPitStops).padStart(4)} | ` +
        `${fmt(r.fastestLapSec, 2).padStart(6)} | ` +
        `${fmt(r.maxSpeedKmh, 1).padStart(6)} | ` +
        `${fmt(r.msPer1kTicks, 1).padStart(6)} | ` +
        `${status}`,
      );
      console.log(
        `   -> raceT=${fmt(r.raceTimeSec, 1)}s | wall=${fmt(r.wallMs, 0)}ms | avgLap=${fmt(r.avgLapSec, 2)}s | gravel=${r.gravelEvents} | aero=${fmt(r.aeroOpenPct, 1)}% | harv=${fmt(r.avgHarvestMJ, 2)}/${fmt(r.maxAllowedHarvestCap, 2)}MJ | dep=${fmt(r.avgDeployMJ, 2)}MJ | battErr=${r.maxBattErr.toExponential(2)} | resetFail=${r.resetFailures}/${r.resetChecks}`,
      );
      if (r.dnfCount > 0) {
        console.log(`   -> DNFs (${JSON.stringify(r.dnfReasons)}): ${r.dnfCars.join(', ')}`);
      }
      if (r.unfinishedCars.length > 0) {
        console.log(`   -> Unfinished: ${r.unfinishedCars.join(', ')}`);
      }
      if (r.nonFiniteIssues.length > 0) {
        console.log(`   -> NaN: ${r.nonFiniteIssues.join(' | ')}`);
      }
      if (r.stuckDetails.length > 0) {
        console.log(`   -> Stuck>2s (<${STUCK_SPEED_MS}m/s): ${r.stuckDetails.join(' | ')}`);
      }
      if (r.bogusLap1InPit.length > 0) {
        console.log(`   -> Bogus Lap1 IN PIT (${r.bogusCount}): ${r.bogusLap1InPit.join(' | ')}`);
      }
      if (r.legitLap1Pits.length > 0) {
        console.log(`   -> Legit end-of-L1 pits: ${r.legitLap1Pits.join(' | ')}`);
      }
    }
    const packPass = packResults.filter((r) => r.flags.length === 0).length;
    console.log(`Pack summary: ${packPass}/${packResults.length} PASS`);
  }

  console.log('\n' + '='.repeat(126));
  console.log(`OVERALL: ${totalFlagged === 0 ? 'ALL CHECKS PASSED' : `${totalFlagged} FLAGGED ITEM(S)`}`);
  console.log('='.repeat(126));
  process.exitCode = totalFlagged > 0 ? 1 : 0;
}

main();
