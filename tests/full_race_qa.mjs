/**
 * F1 2026-2027 Full-Grid Multi-Circuit QA Verification Script
 * Simulates ALL 22 cars racing 3 full laps on ALL 7 calendar tracks
 * using the real simulation modules, matching src/main.js stepping order.
 *
 * Run: node tests/full_race_qa.mjs
 */

import { performance } from 'node:perf_hooks';
import {
  REG_SPECS,
  CAR_CONSTANTS,
  TEAMS_2026,
  TYRE_COMPOUNDS,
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
import { resetLapEnergy } from '../src/powerunit.js';
import { fitTyreCompound } from '../src/tyres.js';
import { computeTrafficAero } from '../src/aero.js';

const FIXED_DT = 1 / 120;
const LAP_LIMIT = 3;
const MAX_SIM_SECONDS = 540; // generous safety ceiling (9 min sim time for 3 laps)
const STUCK_SPEED_MS = 2.0;
const STUCK_DURATION_SEC = 5.0;
const EXPECTED_TRACKS = ['melbourne', 'suzuka', 'monaco', 'silverstone', 'spa', 'monza', 'abudhabi'];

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

function buildAllAICars(trackId, regSpec, diff, weather, lapLimit) {
  const startWet = weather.startWetness || 0;
  const cars = [];
  let idx = 0;

  for (let t = 0; t < TEAMS_2026.length; t++) {
    const team = TEAMS_2026[t];
    for (let d = 0; d < team.drivers.length; d++) {
      const driver = team.drivers[d];
      let tyreCompound;
      if (startWet >= 0.60) {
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
        isPlayer: false, // Headless all-AI: lets all 22 cars complete all 3 laps!
        team,
        driver,
        regSpec,
        tyreCompound,
        fuelKg: Math.min(CAR_CONSTANTS.maxFuelKg, 12 + lapLimit * 2.2),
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
    }
  }
  return cars;
}

function checkCarFinite(car, tick, phase, trackId, issues) {
  let bad = 0;
  for (let f = 0; f < NUMERIC_CAR_FIELDS.length; f++) {
    const key = NUMERIC_CAR_FIELDS[f];
    const val = car[key];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      bad++;
      if (issues.length < 10) {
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
          if (issues.length < 10) {
            issues.push(`${trackId} tick=${tick} phase=${phase} ${car.id} tyres.${TYRE_CORNERS[c]}.${key}=${val}`);
          }
        }
      }
    }
  }
  return bad;
}

function verifyModuleExportsSanity() {
  // Quick direct smoke check for tyres.js, aero.js, powerunit.js helpers
  const spec = REG_SPECS.SPEC_2027;
  const dummy = createCarState({ id: 'SANITY', index: 0, regSpec: spec, tyreCompound: 'SOFT' });
  fitTyreCompound(dummy, 'MEDIUM');
  if (dummy.tyreCompound !== 'MEDIUM') {
    throw new Error(`fitTyreCompound failed: expected MEDIUM, got ${dummy.tyreCompound}`);
  }
  dummy.lapHarvestMJ = 5.0;
  dummy.lapDeployMJ = 2.0;
  const battBefore = dummy.batteryMJ;
  resetLapEnergy(dummy, spec);
  if (dummy.lapHarvestMJ !== 0 || dummy.lapDeployMJ !== 0 || dummy.batteryMJ !== battBefore) {
    throw new Error('resetLapEnergy failed conservation check');
  }
  const track = buildTrack('monza');
  computeTrafficAero(dummy, [dummy], track);
  if (!Number.isFinite(dummy.slipstreamFactor) || !Number.isFinite(dummy.dirtyAirFactor)) {
    throw new Error('computeTrafficAero produced non-finite value');
  }
}

function runCircuitQA(trackId, regSpec, diff, weather) {
  const track = buildTrack(trackId);
  const cars = buildAllAICars(trackId, regSpec, diff, weather, LAP_LIMIT);
  const raceState = createRaceState(
    {
      lapLimit: LAP_LIMIT,
      weather,
      weatherId: weather.id,
      startPos: 10,
      trackId,
      regSpecId: regSpec.id,
    },
    track,
    regSpec,
  );

  startRaceLights(raceState, cars, track, 10);

  const nCars = cars.length;
  const initBatteryMJ = new Float64Array(nCars);
  const prevLap = new Int32Array(nCars);
  const prevTotalHarvest = new Float64Array(nCars);
  const prevTotalDeploy = new Float64Array(nCars);
  const prevSurface = new Array(nCars).fill('ASPHALT');
  const prevWall = new Uint8Array(nCars);
  const prevSpin = new Uint8Array(nCars);
  const prevSpinPhys = new Uint8Array(nCars);
  const stuckTimer = new Float64Array(nCars);
  const maxStuckSec = new Float64Array(nCars);
  const stuckEvents = new Int32Array(nCars);
  const stuckActive = new Uint8Array(nCars);
  const wallHitByCar = new Int32Array(nCars);
  const wallHardByCar = new Int32Array(nCars);
  const gravelByCar = new Int32Array(nCars);
  const spinByCar = new Int32Array(nCars);
  const maxGravelStreakSec = new Float64Array(nCars);
  const gravelStreakSec = new Float64Array(nCars);
  const wantPitSeen = new Uint8Array(nCars);
  const pitRequestedSeen = new Uint8Array(nCars);
  const pitTriggerAttempted = new Uint8Array(nCars);
  const lapTimesPerCar = Array.from({ length: nCars }, () => []);
  const lapHarvestPerCar = Array.from({ length: nCars }, () => []);
  const lapDeployPerCar = Array.from({ length: nCars }, () => []);
  const prevBatteryBeforeDirector = new Float64Array(nCars);
  const prevLapHarvestBeforeDirector = new Float64Array(nCars);
  const prevLapDeployBeforeDirector = new Float64Array(nCars);

  for (let i = 0; i < nCars; i++) {
    initBatteryMJ[i] = cars[i].batteryMJ;
    prevLap[i] = cars[i].lap;
  }

  let nonFiniteCount = 0;
  const nonFiniteIssues = [];
  let lightsTicks = 0;
  let racingTicks = 0;
  let simWallClockMs = 0;
  let collisionsTotal = 0;
  let jumpStarts = 0;

  let maxSpeedKmh = 0;
  let maxSpeedDetail = '';

  let wallHitEvents = 0;
  let wallHitTicks = 0;
  let gravelVisitEvents = 0;
  let gravelTicks = 0;
  let spinEvents = 0;
  let spinEventsPhys = 0;
  let spinTicks = 0;
  let maxBattConservationErr = 0;
  let maxLapHarvestSeen = 0;
  let maxLapHarvestCapExceeded = 0;
  let resetLapEnergyChecks = 0;
  let resetLapEnergyFailures = 0;
  let maxAeroOpen = 0;
  let aeroOpenTicks = 0;
  let superClipTicks = 0;
  let overtakeEligibleTicks = 0;
  let boostTicks = 0;
  let maxTyreTemp = -Infinity;
  let maxTyreWear = 0;
  let minFuelKg = Infinity;
  let sameCompoundPitCount = 0;
  let reverseProgressCount = 0;
  let maxSpeedAtWallKmh = 0;

  const maxTicks = Math.ceil((MAX_SIM_SECONDS + 10) / FIXED_DT);
  const maxAllowedHarvestCap = regSpec.maxHarvestPerLapMJ + (regSpec.overtakeExtraHarvestMJ || 0);

  let tick = 0;
  while (tick < maxTicks && raceState.phase !== 'FINISHED') {
    const inLights = raceState.phase === 'LIGHTS';
    const inFinished = raceState.phase === 'FINISHED';

    const t0 = performance.now();

    for (let i = 0; i < nCars; i++) {
      const car = cars[i];
      // Exact main.js AI stepping path
      const aiCtrl = computeAIControls(car, cars, track, regSpec, raceState, FIXED_DT);
      car.ersMode = aiCtrl.ersMode || car.ersMode;
      car.deployMode = aiCtrl.deployMode || car.deployMode || 'HIGH';
      car.engineBrake = aiCtrl.engineBrake ?? car.engineBrake ?? 3;
      car.aeroMode = 'AUTO';

      if (aiCtrl.wantPit && !inFinished && raceState.phase === 'RACING' && car.pitState === 'NONE') {
        wantPitSeen[i] = 1;
        requestPitStop(car, raceState, aiCtrl.pitCompound);
        pitRequestedSeen[i] = 1;
        // Bots execute stops realistically when crossing pit entry/box (identical to main.js)
        const sInfo = sampleTrack(track, car.s);
        if (sInfo && (sInfo.isPitEntry || sInfo.isPitBox || car.inPitLane)) {
          pitTriggerAttempted[i] = 1;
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
      };

      const prevSpeed = car.speed;
      const prevD = car.d;
      stepCarPhysics(car, FIXED_DT, track, regSpec, cars, raceState.wetness || 0, controls);

      if (!inLights && !car.finished) {
        if (car.hitWall) {
          wallHitTicks++;
          if (!prevWall[i]) {
            wallHitEvents++;
            wallHitByCar[i]++;
            const spdKmh = Math.max(prevSpeed, car.speed) * 3.6;
            if (spdKmh > maxSpeedAtWallKmh) maxSpeedAtWallKmh = spdKmh;
            if (Math.abs(prevSpeed - car.speed) > 5.0 || spdKmh > 120) {
              wallHardByCar[i]++;
            }
          }
        }
        prevWall[i] = car.hitWall ? 1 : 0;

        if (car.isSpinning && !prevSpinPhys[i]) {
          spinEventsPhys++;
        }
        prevSpinPhys[i] = car.isSpinning ? 1 : 0;

        if (car.surface === 'GRAVEL') {
          gravelTicks++;
          gravelStreakSec[i] += FIXED_DT;
          if (gravelStreakSec[i] > maxGravelStreakSec[i]) {
            maxGravelStreakSec[i] = gravelStreakSec[i];
          }
          if (prevSurface[i] !== 'GRAVEL') {
            gravelVisitEvents++;
            gravelByCar[i]++;
          }
        } else {
          gravelStreakSec[i] = 0;
        }
        prevSurface[i] = car.surface;
      }

      prevBatteryBeforeDirector[i] = car.batteryMJ;
      prevLapHarvestBeforeDirector[i] = car.lapHarvestMJ;
      prevLapDeployBeforeDirector[i] = car.lapDeployMJ;
      prevLap[i] = car.lap;

      // Capture max lap harvest BEFORE resetLapEnergy can clear it on S/F crossing
      if (car.lapHarvestMJ > maxLapHarvestSeen) {
        maxLapHarvestSeen = car.lapHarvestMJ;
      }
      if (car.lapHarvestMJ > maxAllowedHarvestCap + 1e-5) {
        maxLapHarvestCapExceeded++;
      }
      void prevD;
    }

    if (!inLights) {
      collisionsTotal += resolveCarCollisions(cars, track, FIXED_DT);
    }

    stepRaceDirector(raceState, cars, track, regSpec, FIXED_DT);

    const t1 = performance.now();
    simWallClockMs += (t1 - t0);

    if (inLights) {
      lightsTicks++;
    } else {
      racingTicks++;
    }

    // Post-step telemetry & invariant verification
    for (let i = 0; i < nCars; i++) {
      const car = cars[i];
      nonFiniteCount += checkCarFinite(car, tick, raceState.phase, trackId, nonFiniteIssues);

      if (!inLights) {
        const kmh = car.speed * 3.6;
        if (kmh > maxSpeedKmh) {
          maxSpeedKmh = kmh;
          maxSpeedDetail = `${car.id} L${car.lap} s=${car.s.toFixed(0)}m`;
        }

        if (car.aeroOpen > maxAeroOpen) maxAeroOpen = car.aeroOpen;
        if (car.aeroOpen > 0.25) aeroOpenTicks++;
        if (car.superClipping) superClipTicks++;
        if (car.overtakeEligible) overtakeEligibleTicks++;
        if (car.boostActive) boostTicks++;
        if (car.avgTyreTemp > maxTyreTemp) maxTyreTemp = car.avgTyreTemp;
        if (car.avgTyreWear > maxTyreWear) maxTyreWear = car.avgTyreWear;
        if (car.fuelKg < minFuelKg) minFuelKg = car.fuelKg;

        // Conservation check: batteryMJ == initBatteryMJ + totalHarvestMJ - totalDeployMJ
        const expectedBatt = initBatteryMJ[i] + car.totalHarvestMJ - car.totalDeployMJ;
        const battErr = Math.abs(car.batteryMJ - expectedBatt);
        if (battErr > maxBattConservationErr) maxBattConservationErr = battErr;

        if (!car.finished) {
          if (car.isSpinning) {
            spinTicks++;
            if (!prevSpin[i]) {
              spinEvents++;
              spinByCar[i]++;
            }
          }
          prevSpin[i] = car.isSpinning ? 1 : 0;

          if (car.vx < -0.5) reverseProgressCount++;

          // Stuck detection (exclude stationary pit service and first 2.5s of launch)
          if (raceState.raceTime > 2.5 && car.pitState !== 'STOPPING') {
            if (car.speed < STUCK_SPEED_MS) {
              stuckTimer[i] += FIXED_DT;
              if (stuckTimer[i] > maxStuckSec[i]) maxStuckSec[i] = stuckTimer[i];
              if (stuckTimer[i] >= STUCK_DURATION_SEC && !stuckActive[i]) {
                stuckActive[i] = 1;
                stuckEvents[i]++;
              }
            } else {
              stuckTimer[i] = 0;
              stuckActive[i] = 0;
            }
          } else {
            stuckTimer[i] = 0;
          }
        }

        // Lap completion detection (record exact lap times & per-lap energy deltas)
        if (car.lap > prevLap[i]) {
          // Verify resetLapEnergy fired cleanly inside stepRaceDirector
          resetLapEnergyChecks++;
          if (
            Math.abs(car.lapHarvestMJ) > 1e-9 ||
            Math.abs(car.lapDeployMJ) > 1e-9 ||
            Math.abs(car.batteryMJ - prevBatteryBeforeDirector[i]) > 1e-9
          ) {
            resetLapEnergyFailures++;
          }

          if (car.lastLapTime !== null && Number.isFinite(car.lastLapTime)) {
            lapTimesPerCar[i].push(car.lastLapTime);
          }
          const dHarv = car.totalHarvestMJ - prevTotalHarvest[i];
          const dDep = car.totalDeployMJ - prevTotalDeploy[i];
          lapHarvestPerCar[i].push(dHarv);
          lapDeployPerCar[i].push(dDep);
          prevTotalHarvest[i] = car.totalHarvestMJ;
          prevTotalDeploy[i] = car.totalDeployMJ;
        }
      }
    }

    tick++;
  }

  // Final metrics aggregation
  let finishedCount = 0;
  let mandatoryPitCount = 0;
  let totalPitStops = 0;
  let totalWarnings = 0;
  let totalPenaltiesSec = 0;
  let totalStuckEvents = 0;
  const stuckCars = [];
  const missedPitCars = [];
  const wallHeavyCars = [];
  const spinHeavyCars = [];
  const unfinishedCars = [];
  const allLapTimes = [];
  const flyingLapTimes = [];
  const standingLapTimes = [];
  const allLapHarvest = [];
  const allLapDeploy = [];

  for (let i = 0; i < nCars; i++) {
    const car = cars[i];
    if (car.jumpStart) jumpStarts++;
    if (car.finished) finishedCount++;
    else {
      unfinishedCars.push(`${car.id}(L${car.lap} s=${car.s.toFixed(0)} spd=${(car.speed * 3.6).toFixed(1)}km/h pit=${car.pitState})`);
    }
    if (car.mandatoryPitDone) mandatoryPitCount++;
    else {
      missedPitCars.push(
        `${car.id}(aiPitL=${car.ai?.pitLap} wantPit=${wantPitSeen[i]} req=${pitRequestedSeen[i]} trig=${pitTriggerAttempted[i]} pitSt=${car.pitState} fin=${car.finished} L${car.lap})`,
      );
    }
    if (car.pitStopsDone > 0 && car.usedCompounds.length < 2) {
      sameCompoundPitCount++;
    }
    totalPitStops += car.pitStopsDone || 0;
    totalWarnings += car.warnings || 0;
    totalPenaltiesSec += car.penaltySec || 0;
    if (stuckEvents[i] > 0) {
      totalStuckEvents += stuckEvents[i];
      stuckCars.push(`${car.id}(max=${maxStuckSec[i].toFixed(1)}s x${stuckEvents[i]})`);
    }
    if (wallHitByCar[i] >= 5) {
      wallHeavyCars.push(`${car.id}(${wallHitByCar[i]})`);
    }
    if (spinByCar[i] >= 2) {
      spinHeavyCars.push(`${car.id}(${spinByCar[i]})`);
    }

    const lts = lapTimesPerCar[i];
    for (let l = 0; l < lts.length; l++) {
      allLapTimes.push(lts[l]);
      if (l === 0) standingLapTimes.push(lts[l]);
      else flyingLapTimes.push(lts[l]);
    }
    const lhs = lapHarvestPerCar[i];
    const lds = lapDeployPerCar[i];
    for (let l = 0; l < lhs.length; l++) {
      allLapHarvest.push(lhs[l]);
      allLapDeploy.push(lds[l]);
    }
  }

  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : NaN);
  const minVal = (arr) => (arr.length ? Math.min(...arr) : NaN);
  const maxVal = (arr) => (arr.length ? Math.max(...arr) : NaN);

  const totalTicks = lightsTicks + racingTicks;
  const msPer1000Ticks = totalTicks > 0 ? (simWallClockMs / totalTicks) * 1000 : NaN;
  const carsHitWall = wallHitByCar.filter((x) => x > 0).length;
  const carsVisitedGravel = gravelByCar.filter((x) => x > 0).length;
  const carsSpun = spinByCar.filter((x) => x > 0).length;
  const timedOut = raceState.phase !== 'FINISHED';

  // Circuit defect flags
  const flags = [];
  if (nonFiniteCount > 0) flags.push(`NON_FINITE(${nonFiniteCount})`);
  if (timedOut || finishedCount < nCars) flags.push(`UNFINISHED(${finishedCount}/${nCars})`);
  if (mandatoryPitCount < nCars) flags.push(`MISSED_PITS(${mandatoryPitCount}/${nCars})`);
  if (totalStuckEvents > 0) flags.push(`STUCK(${totalStuckEvents} events)`);
  if (wallHitEvents >= 22) flags.push(`HIGH_WALL_HITS(${wallHitEvents})`);
  if (spinEvents >= 6) flags.push(`EXCESSIVE_SPINS(${spinEvents})`);
  if (maxBattConservationErr > 1e-4) flags.push(`ENERGY_CONSERVATION_ERR(${maxBattConservationErr.toExponential(2)} MJ)`);
  if (maxLapHarvestCapExceeded > 0) flags.push(`HARVEST_CAP_EXCEEDED(${maxLapHarvestCapExceeded} ticks)`);
  if (resetLapEnergyFailures > 0) flags.push(`RESET_LAP_ENERGY_FAIL(${resetLapEnergyFailures})`);
  if (sameCompoundPitCount > 0) flags.push(`SAME_COMPOUND_PIT(${sameCompoundPitCount})`);
  if (jumpStarts > 0) flags.push(`JUMP_STARTS(${jumpStarts})`);

  // Also grab sample winner & last place
  const cls = raceState.classification;
  const winner = cls[0];
  const last = cls[cls.length - 1];

  return {
    trackId,
    trackName: track.name || trackId,
    trackLenM: track.length,
    timedOut,
    raceTimeSec: raceState.raceTime,
    lightsTicks,
    racingTicks,
    totalTicks,
    simWallClockMs,
    msPer1000Ticks,
    nonFiniteCount,
    nonFiniteIssues,
    finishedCount,
    nCars,
    unfinishedCars,
    avgLapSec: avg(allLapTimes),
    avgStandingLapSec: avg(standingLapTimes),
    avgFlyingLapSec: avg(flyingLapTimes),
    fastestLapSec: minVal(allLapTimes),
    slowestLapSec: maxVal(allLapTimes),
    sessionBestLapSec: raceState.sessionBestLap,
    sessionBestDriver: raceState.sessionBestDriverCode,
    maxSpeedKmh,
    maxSpeedDetail,
    maxSpeedAtWallKmh,
    wallHitEvents,
    wallHitTicks,
    carsHitWall,
    wallHeavyCars,
    gravelVisitEvents,
    gravelTicks,
    carsVisitedGravel,
    maxGravelStreakSec: Math.max(...maxGravelStreakSec),
    spinEvents,
    spinEventsPhys,
    spinTicks,
    carsSpun,
    spinHeavyCars,
    collisionsTotal,
    mandatoryPitCount,
    totalPitStops,
    missedPitCars,
    sameCompoundPitCount,
    avgHarvestMJPerLap: avg(allLapHarvest),
    minHarvestMJPerLap: minVal(allLapHarvest),
    maxHarvestMJPerLap: maxVal(allLapHarvest),
    avgDeployMJPerLap: avg(allLapDeploy),
    minDeployMJPerLap: minVal(allLapDeploy),
    maxDeployMJPerLap: maxVal(allLapDeploy),
    maxLapHarvestSeen,
    maxAllowedHarvestCap,
    maxLapHarvestCapExceeded,
    maxBattConservationErr,
    resetLapEnergyChecks,
    resetLapEnergyFailures,
    maxAeroOpen,
    aeroOpenPct: racingTicks > 0 ? (aeroOpenTicks / (racingTicks * nCars)) * 100 : 0,
    superClipPct: racingTicks > 0 ? (superClipTicks / (racingTicks * nCars)) * 100 : 0,
    overtakeEligPct: racingTicks > 0 ? (overtakeEligibleTicks / (racingTicks * nCars)) * 100 : 0,
    boostPct: racingTicks > 0 ? (boostTicks / (racingTicks * nCars)) * 100 : 0,
    maxTyreTemp,
    maxTyreWear,
    minFuelKg,
    totalWarnings,
    totalPenaltiesSec,
    jumpStarts,
    reverseProgressCount,
    totalStuckEvents,
    stuckCars,
    winner: winner ? `${winner.id} (${(winner.finishTime ?? winner.raceTime).toFixed(2)}s +${winner.penaltySec}s pits=${winner.pitStopsDone} [${winner.usedCompounds.join('->')}])` : 'N/A',
    last: last ? `${last.id} (${(last.finishTime ?? last.raceTime).toFixed(2)}s +${last.penaltySec}s pits=${last.pitStopsDone} [${last.usedCompounds.join('->')}])` : 'N/A',
    flags,
  };
}

function fmt(n, digits = 2) {
  return Number.isFinite(n) ? n.toFixed(digits) : 'N/A';
}

function main() {
  verifyModuleExportsSanity();

  const regSpec = REG_SPECS.SPEC_2027;
  const diff = DIFFICULTY_PRESETS.INTERMEDIATE;
  const weather = WEATHER_PRESETS.DRY;

  console.log('='.repeat(112));
  console.log(`F1 2026-2027 FULL RACE QA | 22 Cars x ${LAP_LIMIT} Laps x 7 Tracks | dt=1/120s`);
  console.log(`Spec=${regSpec.id} | Difficulty=${diff.id} (aiPaceMult=${diff.aiPaceMult}) | Weather=${weather.id} | MaxHarvCap=${regSpec.maxHarvestPerLapMJ}+${regSpec.overtakeExtraHarvestMJ} MJ | Batt=${regSpec.batteryCapacityMJ} MJ`);
  console.log('='.repeat(112));

  // Verify calendar track list matches prompt
  const trackIds = TRACK_LIST.map((t) => t.id);
  const missing = EXPECTED_TRACKS.filter((id) => !trackIds.includes(id));
  if (missing.length > 0) {
    console.log(`[DEFECT] TRACK_LIST missing expected tracks: ${missing.join(', ')}`);
  }

  const results = [];
  let totalWallClockAll = 0;

  for (const trackId of EXPECTED_TRACKS) {
    const r = runCircuitQA(trackId, regSpec, diff, weather);
    results.push(r);
    totalWallClockAll += r.simWallClockMs;

    const status = r.flags.length === 0 ? 'PASS' : 'FLAGGED';
    console.log(`\n[${status}] ${trackId.toUpperCase()} (${r.trackName}, ${fmt(r.trackLenM, 1)} m)`);
    console.log(`  Finish / RaceTime : ${r.finishedCount}/${r.nCars} cars | raceTime=${fmt(r.raceTimeSec, 2)}s | ticks=${r.totalTicks} (${r.lightsTicks} lights + ${r.racingTicks} racing) | timedOut=${r.timedOut}`);
    console.log(`  NaN / Inf Checks  : ${r.nonFiniteCount} non-finite values`);
    if (r.nonFiniteIssues.length) console.log(`    First issues    : ${r.nonFiniteIssues.join(' | ')}`);
    console.log(`  Lap Times (s)     : avg=${fmt(r.avgLapSec, 3)}s (L1 stand=${fmt(r.avgStandingLapSec, 3)}s, L2-3 fly=${fmt(r.avgFlyingLapSec, 3)}s) | fastest=${fmt(r.fastestLapSec, 3)}s (${r.sessionBestDriver}, director=${fmt(r.sessionBestLapSec, 3)}s) | slowest=${fmt(r.slowestLapSec, 3)}s`);
    console.log(`  Max Speed         : ${fmt(r.maxSpeedKmh, 1)} km/h (${r.maxSpeedDetail}) | maxWallImpactSpd=${fmt(r.maxSpeedAtWallKmh, 1)} km/h`);
    console.log(`  Incidents         : wallHits=${r.wallHitEvents} events (${r.wallHitTicks} ticks, ${r.carsHitWall} cars) | gravel=${r.gravelVisitEvents} visits (${r.gravelTicks} ticks, ${r.carsVisitedGravel} cars, maxStreak=${fmt(r.maxGravelStreakSec, 2)}s) | spins=${r.spinEvents} events (phys=${r.spinEventsPhys}, ${r.spinTicks} ticks, ${r.carsSpun} cars) | carCollisions=${r.collisionsTotal}`);
    console.log(`  Mandatory Pits    : ${r.mandatoryPitCount}/${r.nCars} | totalStops=${r.totalPitStops} | sameCompPits=${r.sameCompoundPitCount} | warnings=${r.totalWarnings} | penalties=${fmt(r.totalPenaltiesSec, 1)}s | jumpStarts=${r.jumpStarts}`);
    console.log(`  Energy (MJ/car/L) : harvest avg=${fmt(r.avgHarvestMJPerLap, 3)} [${fmt(r.minHarvestMJPerLap, 3)}..${fmt(r.maxHarvestMJPerLap, 3)}] | deploy avg=${fmt(r.avgDeployMJPerLap, 3)} [${fmt(r.minDeployMJPerLap, 3)}..${fmt(r.maxDeployMJPerLap, 3)}]`);
    console.log(`  Energy Invariants : maxLapHarvest=${fmt(r.maxLapHarvestSeen, 4)}/${fmt(r.maxAllowedHarvestCap, 2)} MJ (exceeded=${r.maxLapHarvestCapExceeded}) | maxBattErr=${r.maxBattConservationErr.toExponential(3)} MJ | resetChecks=${r.resetLapEnergyChecks} (fail=${r.resetLapEnergyFailures})`);
    console.log(`  Systems Telemetry : aeroOpen=${fmt(r.aeroOpenPct, 1)}% (max=${fmt(r.maxAeroOpen, 2)}) | superClip=${fmt(r.superClipPct, 1)}% | otElig=${fmt(r.overtakeEligPct, 1)}% | boost=${fmt(r.boostPct, 1)}% | maxTyreT=${fmt(r.maxTyreTemp, 1)}C | maxWear=${fmt(r.maxTyreWear * 100, 1)}% | minFuel=${fmt(r.minFuelKg, 2)}kg | revTicks=${r.reverseProgressCount}`);
    console.log(`  Perf (22 cars)    : ${fmt(r.msPer1000Ticks, 2)} ms / 1000 ticks | circuitSimWall=${fmt(r.simWallClockMs, 1)} ms`);
    console.log(`  Classification    : P1=${r.winner} | P${r.nCars}=${r.last}`);
    if (r.flags.length > 0) console.log(`  FLAGS             : ${r.flags.join(', ')}`);
    if (r.unfinishedCars.length > 0) console.log(`  Unfinished        : ${r.unfinishedCars.join(', ')}`);
    if (r.missedPitCars.length > 0) console.log(`  Missed Pits       : ${r.missedPitCars.join(', ')}`);
    if (r.stuckCars.length > 0) console.log(`  Stuck Cars        : ${r.stuckCars.join(', ')}`);
    if (r.wallHeavyCars.length > 0) console.log(`  Wall-Heavy (>=5)  : ${r.wallHeavyCars.join(', ')}`);
    if (r.spinHeavyCars.length > 0) console.log(`  Spin-Heavy (>=2)  : ${r.spinHeavyCars.join(', ')}`);
  }

  console.log('\n' + '='.repeat(112));
  console.log('SUMMARY TABLE');
  console.log('Track        | Fin   | NaN | AvgLap  | FastLap | MaxKmh | Walls | Gravel | Spins | Pits  | HarvMJ | DepMJ  | ms/1kT | Status');
  console.log('-'.repeat(112));
  for (const r of results) {
    console.log(
      `${r.trackId.padEnd(12)} | ` +
      `${(`${r.finishedCount}/${r.nCars}`).padEnd(5)} | ` +
      `${String(r.nonFiniteCount).padEnd(3)} | ` +
      `${fmt(r.avgLapSec, 2).padStart(6)}s | ` +
      `${fmt(r.fastestLapSec, 2).padStart(6)}s | ` +
      `${fmt(r.maxSpeedKmh, 1).padStart(6)} | ` +
      `${String(r.wallHitEvents).padStart(5)} | ` +
      `${String(r.gravelVisitEvents).padStart(6)} | ` +
      `${String(r.spinEvents).padStart(5)} | ` +
      `${(`${r.mandatoryPitCount}/${r.nCars}`).padEnd(5)} | ` +
      `${fmt(r.avgHarvestMJPerLap, 3).padStart(6)} | ` +
      `${fmt(r.avgDeployMJPerLap, 3).padStart(6)} | ` +
      `${fmt(r.msPer1000Ticks, 1).padStart(6)} | ` +
      `${r.flags.length === 0 ? 'PASS' : r.flags.join('; ')}`,
    );
  }
  console.log('-'.repeat(112));
  console.log(`Total sim wall-clock time across all 7 circuits (22 cars x 3 laps each): ${fmt(totalWallClockAll, 1)} ms (${fmt(totalWallClockAll / 1000, 2)} s)`);
  const flaggedCount = results.filter((r) => r.flags.length > 0).length;
  console.log(`Circuits passing: ${results.length - flaggedCount}/${results.length} | Flagged: ${flaggedCount}/${results.length}`);
}

main();
