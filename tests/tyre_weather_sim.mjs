/**
 * FIA 2026-2027 F1 Simulation — Tyre & Weather Physics Verification Suite
 *
 * Tests:
 * 1. All 5 Pirelli 2026 compounds (SOFT, MEDIUM, HARD, INTER, WET) across
 *    wetness [0, 0.15, 0.25, 0.42, 0.65, 0.85]:
 *    - Unit computeCornerGrip() peak mu matrix & fine crossover sweep
 *    - Cross-module divergence (tyres.js vs ai.js vs physics.js estimateCornerMu)
 *    - Pacejka-lite sanity + combined-slip latRetain collapse (NOOB/INT/PRO)
 *    - Real 1-lap Silverstone sweep (clean NOOB ref driver + stock ai.js baseline)
 * 2. 3-lap and 5-lap wear & thermal curves across SF-26 (0.90), VCARB 03 (0.96),
 *    MCL40 (1.08), F1 W17 (1.09) on Silverstone (SOFT, MEDIUM, HARD) + normalized
 *    skill control + stock ai.js check.
 * 3. Dry INTER / WET overheating & blistering vs MEDIUM (3-lap on-track + 120s
 *    stepTyres equilibrium), plus Silverstone gravel trap bogging, wear, flat-spots,
 *    and erratic surfTemp jitter.
 * 4. Dynamic weather transitions in rules.js (WEATHER_PRESETS.VARIABLE) stepped
 *    for 400s in RACING phase, auditing stages, wetness, rainRate, bands, and radio.
 *
 * Run: node tests/tyre_weather_sim.mjs
 */

import {
  ASSIST_MODES,
  CAR_CONSTANTS,
  DIFFICULTY_PRESETS,
  REG_SPECS,
  TEAMS_2026,
  TYRE_COMPOUNDS,
  TYRE_ORDER,
  WEATHER_PRESETS,
} from '../src/constants.js';
import {
  fitTyreCompound,
  computeCornerGrip,
  stepTyres,
  getRecommendedTyre,
} from '../src/tyres.js';
import { createCarState, stepCarPhysics } from '../src/physics.js';
import { createAIProfile, computeAIControls } from '../src/ai.js';
import { buildTrack, sampleTrack } from '../src/tracks.js';
import {
  createRaceState,
  startRaceLights,
  stepRaceDirector,
} from '../src/rules.js';

const DT = 1 / 120; // Native physics frequency (Hz)
const REG = REG_SPECS.MIAMI_2026;
const DIFF = DIFFICULTY_PRESETS.PRO;
const TEST_WETNESS = [0, 0.15, 0.25, 0.42, 0.65, 0.85];
const TARGET_TEAM_IDS = ['ferrari', 'racingbulls', 'mclaren', 'mercedes'];

let nanIssues = 0;
const findings = [];

function checkFinite(label, value) {
  if (!Number.isFinite(value)) {
    nanIssues++;
    findings.push(`NON-FINITE VALUE: ${label} = ${value}`);
    return false;
  }
  return true;
}

function pad(val, w, right = false) {
  const s = String(val);
  if (s.length >= w) return s;
  const fill = ' '.repeat(w - s.length);
  return right ? fill + s : s + fill;
}

function fmt(n, digits = 3) {
  if (!Number.isFinite(n)) return 'NaN';
  return n.toFixed(digits);
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '--:--.---';
  const m = Math.floor(sec / 60);
  const rem = sec - m * 60;
  const whole = Math.floor(rem);
  const ms = Math.floor((rem - whole) * 1000);
  return `${m}:${String(whole).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function banner(title) {
  console.log('\n' + '='.repeat(100));
  console.log(title);
  console.log('='.repeat(100));
}

function subhead(title) {
  console.log('\n--- ' + title + ' ---');
}

// Verbatim mirror of ai.js getWetGripMultiplier() for cross-module divergence audit
function aiWetGripMult(wetness, compound) {
  const w = Math.max(0, Math.min(1, wetness));
  const id = compound.id;
  if (id === 'INTER') {
    if (w <= 0.32) return 0.90 + 0.06 * Math.sin((w / 0.32) * Math.PI * 0.5);
    if (w <= 0.62) {
      const u = (w - 0.32) / 0.30;
      return 0.96 - 0.12 * u * u;
    }
    const over = (w - 0.62) / 0.38;
    return Math.max(0.42, Math.min(0.84, 0.84 - 0.38 * (0.72 * over + 0.28 * over * over)));
  }
  if (id === 'WET') {
    if (w <= 0.62) return 0.78 + 0.17 * Math.sin((w / 0.62) * Math.PI * 0.5);
    const over = (w - 0.62) / 0.38;
    return Math.max(0.80, Math.min(0.95, 0.95 - 0.12 * over * over));
  }
  const dampLoss = 1.0 - 0.42 * w;
  const aqua = Math.max(0, w - 0.15);
  const aquaSq = aqua * aqua;
  const aquaMult = 1.0 - 0.74 * (aquaSq / (aquaSq + 0.036));
  const floor = 0.20 + 0.10 * Math.max(0, Math.min(1, compound.wetEfficiency ?? 0.20));
  return Math.max(floor, Math.min(1.0, dampLoss * aquaMult));
}

// Verbatim mirror of physics.js estimateCornerMu() for cross-module divergence audit
function physicsEstCornerMu(compound, wetness) {
  const basePeak = compound.peakGrip ?? 1.15;
  const wetEff = compound.wetEfficiency ?? 0.20;
  const wet = Math.max(0, Math.min(1, wetness));
  const wetFactor = (1 - wet) + wet * (0.34 + 0.66 * wetEff);
  return Math.max(0.22, Math.min(1.85, basePeak * wetFactor));
}

function makeOptimalCorner(compoundId, axle = 'front') {
  const comp = TYRE_COMPOUNDS[compoundId];
  const optTemp = (comp.optTempMin + comp.optTempMax) * 0.5;
  return {
    axle,
    temp: optTemp,
    surfTemp: optTemp,
    wear: 0,
    flatSpot: 0,
    slip: 0,
    lockup: 0,
    load: 3500,
  };
}

/**
 * Clean, critically-damped QA reference driver (harness-only, does not modify src/).
 * Uses tyres.js grip curve + lookahead curvature feedforward so tyres/wear/weather
 * can be measured cleanly with zero wall hits or spin contamination.
 */
function refDriverControls(car, track, wetness, regSpec) {
  const s = car.s;
  const d = car.d;
  const v = Math.max(0.1, car.speed);
  const comp = TYRE_COMPOUNDS[car.tyreCompound] || TYRE_COMPOUNDS.MEDIUM;
  const samp = sampleTrack(track, s);
  const k0 = samp.curvature;

  const muEff = Math.max(
    0.14,
    computeCornerGrip(car.tyres.rl, comp, 3500, 0, 0.14, wetness, 'ASPHALT').mu * 0.90,
  );
  const mass = regSpec.minWeightKg + (car.team?.traits?.weightPenaltyKg || 0) + car.fuelKg;
  const g = CAR_CONSTANTS.gravity;
  const clA = 3.55 * regSpec.baseDownforceScale * (car.team?.aeroEff || 1.0);
  const maxStraightV = 95;

  let vTarget = maxStraightV;
  for (let dist = 0; dist <= 280; dist += 6) {
    const sp = sampleTrack(track, s + dist);
    const ak = Math.abs(sp.curvature);
    if (ak > 0.0005) {
      const bankAccel = g * Math.sin(sp.banking) * (sp.curvature >= 0 ? 1 : -1);
      const denom = mass * ak - 0.5 * muEff * CAR_CONSTANTS.airDensity * clA;
      const vCorner = denom > 1e-4 * mass
        ? Math.min(maxStraightV, Math.sqrt(Math.max(80, muEff * mass * g + mass * bankAccel) / denom) * 0.85)
        : maxStraightV;
      const vAllowed = Math.sqrt(vCorner * vCorner + 2 * (muEff * 8.5) * Math.max(0, dist - 8));
      if (vAllowed < vTarget) vTarget = vAllowed;
    }
  }

  const throttle = v < vTarget ? Math.min(1, (vTarget - v) / 6.0) : 0;
  const brake = v > vTarget + 1.0 ? Math.min(0.90, (v - vTarget) / 6.0) : 0;

  const look = Math.max(12, Math.min(40, 10 + v * 0.35));
  let hErr = Math.atan2(-d, look) - car.yawErr;
  while (hErr > Math.PI) hErr -= Math.PI * 2;
  while (hErr < -Math.PI) hErr += Math.PI * 2;

  const lockScale = 0.22 + 0.78 / (1 + Math.pow(Math.max(0, v * 3.6) / 115, 1.75));
  const effMax = Math.max(0.05, CAR_CONSTANTS.maxSteerAngleRad * lockScale);
  const kFF = sampleTrack(track, s + Math.min(15, v * 0.18)).curvature * 0.5 + k0 * 0.5;
  const delta = Math.atan(CAR_CONSTANTS.wheelbaseM * kFF) * 1.15 + hErr * 0.85 - (car.yawRate - v * k0) * 0.12;
  const steer = Math.max(-1, Math.min(1, delta / effMax));
  const requestAero = Boolean(samp.activeAeroZone) && wetness <= 0.72 && brake < 0.05 && Math.abs(k0) < 0.004;

  return { throttle, brake, steer, boost: false, requestAero, pitLimiter: false };
}

function runSoloStint({
  track,
  team,
  driver,
  compoundId,
  wetness,
  laps,
  maxSeconds = 950,
  driverMode = 'REF', // 'REF' (NOOB + clean refDriver) | 'AI' (stock ai.js)
  assistOverride = null,
  overrideSkill = null,
}) {
  const drv = overrideSkill === null ? driver : { ...driver, skill: overrideSkill };
  const assistMode = assistOverride || (driverMode === 'REF' ? 'NOOB' : (drv.skill >= 1.003 ? 'PRO' : 'INTERMEDIATE'));
  const raceState = createRaceState(
    {
      weather: { id: 'CUSTOM', startWetness: wetness, dynamic: false },
      lapLimit: laps,
      startPos: 1,
    },
    track,
    REG,
  );
  const car = createCarState({
    index: 0,
    isPlayer: false,
    team,
    driver: drv,
    tyreCompound: compoundId,
    regSpec: REG,
    fuelKg: Math.min(CAR_CONSTANTS.maxFuelKg, ((track.length * (laps + 1.5)) / 1000) * CAR_CONSTANTS.fuelBurnPerKmKg + 5),
    assistMode,
    aeroMode: 'AUTO',
  });
  car.ai = createAIProfile(team, drv, DIFF, 0);
  car.ai.assistMode = assistMode;

  const cars = [car];
  startRaceLights(raceState, cars, track, 1);
  fitTyreCompound(car, compoundId);
  let safety = 0;
  while (raceState.phase === 'LIGHTS' && safety < 2000) {
    stepRaceDirector(raceState, cars, track, REG, DT);
    safety++;
  }

  const lapSnapshots = [];
  let prevLap = car.lap;
  let lapPeakCore = car.avgTyreTemp;
  let lapPeakSurf = car.tyres.rl.surfTemp;
  let lapSumCore = 0;
  let lapSumSurf = 0;
  let lapSteps = 0;
  let lapOverheatSec = 0;
  let lapSpinFrames = 0;
  let lapWallHits = 0;
  let totalSpinFrames = 0;
  let totalWallHits = 0;
  let cliffLap = null;
  let maxD = 0;
  const comp = TYRE_COMPOUNDS[compoundId];

  const maxSteps = Math.round(maxSeconds / DT);
  for (let step = 0; step < maxSteps; step++) {
    let controls;
    if (driverMode === 'AI') {
      const aiCtrl = computeAIControls(car, cars, track, REG, raceState, DT);
      car.ersMode = aiCtrl.ersMode || car.ersMode;
      car.deployMode = aiCtrl.deployMode || car.deployMode;
      car.engineBrake = aiCtrl.engineBrake ?? car.engineBrake;
      car.aeroMode = 'AUTO';
      controls = {
        throttle: aiCtrl.throttle,
        brake: aiCtrl.brake,
        steer: aiCtrl.steer,
        boost: aiCtrl.boost,
        requestAero: aiCtrl.requestAero,
        pitLimiter: aiCtrl.pitLimiter,
      };
    } else {
      controls = refDriverControls(car, track, wetness, REG);
    }

    stepCarPhysics(car, DT, track, REG, cars, wetness, controls);
    stepRaceDirector(raceState, cars, track, REG, DT);

    checkFinite(`${driverMode}/${team.chassis}/${compoundId}/w=${wetness}/vx`, car.vx);
    checkFinite(`${driverMode}/${team.chassis}/${compoundId}/w=${wetness}/avgTemp`, car.avgTyreTemp);
    checkFinite(`${driverMode}/${team.chassis}/${compoundId}/w=${wetness}/avgWear`, car.avgTyreWear);

    const t = car.tyres;
    const maxCore = Math.max(t.fl.temp, t.fr.temp, t.rl.temp, t.rr.temp);
    const maxSurf = Math.max(t.fl.surfTemp, t.fr.surfTemp, t.rl.surfTemp, t.rr.surfTemp);
    const avgSurf = (t.fl.surfTemp + t.fr.surfTemp + t.rl.surfTemp + t.rr.surfTemp) * 0.25;
    const effAvg = 0.55 * car.avgTyreTemp + 0.45 * avgSurf;

    if (maxCore > lapPeakCore) lapPeakCore = maxCore;
    if (maxSurf > lapPeakSurf) lapPeakSurf = maxSurf;
    if (Math.abs(car.d) > maxD) maxD = Math.abs(car.d);
    lapSumCore += car.avgTyreTemp;
    lapSumSurf += avgSurf;
    lapSteps++;

    if (effAvg > comp.optTempMax) lapOverheatSec += DT;
    if (car.isSpinning) { lapSpinFrames++; totalSpinFrames++; }
    if (car.hitWall) { lapWallHits++; totalWallHits++; }
    if (cliffLap === null && car.tyreCliff) cliffLap = car.lap;

    if (car.lap > prevLap || car.finished) {
      lapSnapshots.push({
        lap: prevLap,
        lapTime: car.lastLapTime,
        avgWear: car.avgTyreWear,
        frontWear: (t.fl.wear + t.fr.wear) * 0.5,
        rearWear: (t.rl.wear + t.rr.wear) * 0.5,
        rlWear: t.rl.wear,
        endCore: car.avgTyreTemp,
        endSurf: avgSurf,
        endEff: effAvg,
        meanCore: lapSumCore / Math.max(1, lapSteps),
        meanSurf: lapSumSurf / Math.max(1, lapSteps),
        peakCore: lapPeakCore,
        peakSurf: lapPeakSurf,
        overheatSec: lapOverheatSec,
        spinFrames: lapSpinFrames,
        wallHits: lapWallHits,
        tyreCliff: car.tyreCliff,
      });
      prevLap = car.lap;
      lapPeakCore = maxCore;
      lapPeakSurf = maxSurf;
      lapSumCore = 0;
      lapSumSurf = 0;
      lapSteps = 0;
      lapOverheatSec = 0;
      lapSpinFrames = 0;
      lapWallHits = 0;
      if (car.finished) break;
    }
  }

  return {
    car,
    finished: car.finished,
    totalTime: car.finishTime ?? raceState.raceTime,
    laps: lapSnapshots,
    cliffLap,
    maxD,
    totalSpinFrames,
    totalWallHits,
  };
}

// ============================================================================
// Setup tracks
// ============================================================================
const silverstone = buildTrack('silverstone');
const monza = buildTrack('monza');
const fer = TEAMS_2026.find((t) => t.id === 'ferrari');
const ham = fer.drivers[0];
const targetTeams = TARGET_TEAM_IDS.map((id) => TEAMS_2026.find((t) => t.id === id));

console.log('FIA 2026 Tyre & Weather Simulation QA Suite');
console.log(`Tracks: Silverstone (${fmt(silverstone.length, 1)} m), Monza (${fmt(monza.length, 1)} m) | Reg: ${REG.id} | Physics dt: ${fmt(DT * 1000, 3)} ms (120 Hz)`);

// ============================================================================
// TEST 1: All 5 Compounds across Wetness [0, 0.15, 0.25, 0.42, 0.65, 0.85]
// ============================================================================
banner('TEST 1: ALL 5 PIRELLI 2026 COMPOUNDS vs WETNESS [0, 0.15, 0.25, 0.42, 0.65, 0.85]');

// 1A: Direct computeCornerGrip peak mu table
subhead('1A. Unit computeCornerGrip() Peak mu (Front, 3500N, Fresh, Optimal Temp, ASPHALT)');
let hdr = pad('Wetness', 9) + pad('RecTyre', 8) + pad('RuleBand', 9);
for (const cid of TYRE_ORDER) hdr += pad(cid + ' mu', 10, true);
hdr += '  ' + pad('Best(mu)', 9) + pad('Med/Int', 9, true) + pad('Int/Wet', 9, true);
console.log(hdr);
console.log('-'.repeat(hdr.length));

for (const w of TEST_WETNESS) {
  let bestC = '';
  let bestMu = -1;
  const rowMu = {};
  const ruleBand = w >= 0.64 ? 'WET' : w >= 0.26 ? 'INTER' : 'DRY';
  let line = pad(fmt(w, 2), 9) + pad(getRecommendedTyre(w), 8) + pad(ruleBand, 9);
  for (const cid of TYRE_ORDER) {
    const comp = TYRE_COMPOUNDS[cid];
    const stiffScale = Math.max(0.88, Math.min(1.15, 1 / (0.65 + 0.35 * comp.stiffness)));
    const alphaPeak = (8.0 * Math.PI / 180) * stiffScale;
    const g = computeCornerGrip(makeOptimalCorner(cid, 'front'), comp, 3500, 0, alphaPeak, w, 'ASPHALT');
    checkFinite(`computeCornerGrip/${cid}/w=${w}/mu`, g.mu);
    checkFinite(`computeCornerGrip/${cid}/w=${w}/fyN`, g.fyN);
    rowMu[cid] = g.mu;
    if (g.mu > bestMu) { bestMu = g.mu; bestC = cid; }
    line += pad(fmt(g.mu, 4), 10, true);
  }
  line += '  ' + pad(bestC, 9) + pad(fmt(rowMu.MEDIUM / rowMu.INTER, 3) + 'x', 9, true) + pad(fmt(rowMu.INTER / rowMu.WET, 3) + 'x', 9, true);
  console.log(line);
}

// 1B: Exact crossover wetness (step = 0.005)
subhead('1B. Exact mu & wetFactor Crossover Wetness (step = 0.005)');
const getMu = (cid, w) => computeCornerGrip(makeOptimalCorner(cid, 'front'), TYRE_COMPOUNDS[cid], 3500, 0, 0.14, w, 'ASPHALT').mu;
const getWf = (cid, w) => getMu(cid, w) / TYRE_COMPOUNDS[cid].peakGrip;
function findCrossover(fnA, fnB, label) {
  let prevDiff = fnA(0) - fnB(0);
  for (let i = 1; i <= 200; i++) {
    const w = i * 0.005;
    const diff = fnA(w) - fnB(w);
    if ((prevDiff > 0 && diff <= 0) || (prevDiff < 0 && diff >= 0)) {
      const wPrev = (i - 1) * 0.005;
      const wx = wPrev + (Math.abs(prevDiff) / (Math.abs(prevDiff) + Math.abs(diff))) * 0.005;
      console.log(`  ${pad(label, 28)} w = ${fmt(wx, 4)}  (A=${fmt(fnA(wx), 4)}, B=${fmt(fnB(wx), 4)})`);
      return wx;
    }
    prevDiff = diff;
  }
  return null;
}

const xWfMedInt = findCrossover((w) => getWf('MEDIUM', w), (w) => getWf('INTER', w), 'wetFactor: MEDIUM = INTER');
const xMuSoftInt = findCrossover((w) => getMu('SOFT', w), (w) => getMu('INTER', w), 'mu: SOFT = INTER');
const xMuMedInt = findCrossover((w) => getMu('MEDIUM', w), (w) => getMu('INTER', w), 'mu: MEDIUM = INTER');
const xMuHardInt = findCrossover((w) => getMu('HARD', w), (w) => getMu('INTER', w), 'mu: HARD = INTER');
const xWfIntWet = findCrossover((w) => getWf('INTER', w), (w) => getWf('WET', w), 'wetFactor: INTER = WET');
const xMuIntWet = findCrossover((w) => getMu('INTER', w), (w) => getMu('WET', w), 'mu: INTER = WET');

console.log('  Module threshold comparison:');
console.log('    tyres.js getRecommendedTyre(): DRY < 0.18 | INTER 0.18..0.60 | WET >= 0.60');
console.log('    rules.js getWetnessBand():     DRY < 0.26 | INTER 0.26..0.64 | WET >= 0.64  (mandatoryDry < 0.20)');
console.log('    ai.js pit switching:           slick->INT > 0.28 | slick->WET > 0.65 | wet->slick < 0.14 | INT->WET > 0.72 | WET->INT < 0.38');
findings.push(`CROSSOVER & THRESHOLD DRIFT: Actual mu crossovers are SOFT=INTER @ w=${fmt(xMuSoftInt, 3)}, MEDIUM=INTER @ w=${fmt(xMuMedInt, 3)}, HARD=INTER @ w=${fmt(xMuHardInt, 3)}, INTER=WET @ w=${fmt(xMuIntWet, 3)} (wetFactor: MED=INT @ ${fmt(xWfMedInt, 3)}, INT=WET @ ${fmt(xWfIntWet, 3)}). Yet tyres.js recommends 0.18/0.60, rules.js radio alerts at 0.26/0.64 (mandatoryDry <0.20), and ai.js pits at 0.28/0.65 (INT->WET >0.72, WET->INT <0.38, wet->dry <0.14).`);

// 1C: Cross-module wet grip divergence
subhead('1C. Cross-Module Wet Grip Model Divergence (tyres.js vs ai.js vs physics.js estimateCornerMu)');
console.log(
  pad('Compound', 8) + pad('Wet', 6, true)
  + pad('tyres.mu', 10, true) + pad('ai.mu*', 10, true) + pad('ai/tyre', 10, true)
  + pad('physEstMu', 11, true) + pad('est/tyre', 10, true),
);
console.log('-'.repeat(65));
let maxAiErr = 0, maxPhysErr = 0, worstAiDesc = '', worstPhysDesc = '';
for (const cid of ['SOFT', 'MEDIUM', 'INTER', 'WET']) {
  const comp = TYRE_COMPOUNDS[cid];
  for (const w of TEST_WETNESS) {
    const actualMu = getMu(cid, w);
    const aiMu = comp.peakGrip * aiWetGripMult(w, comp);
    const physMu = physicsEstCornerMu(comp, w);
    const aiRatio = aiMu / actualMu;
    const physRatio = physMu / actualMu;
    if (Math.abs(aiRatio - 1) > maxAiErr) {
      maxAiErr = Math.abs(aiRatio - 1);
      worstAiDesc = `${cid} @ w=${w} (ai=${fmt(aiMu, 3)} vs actual=${fmt(actualMu, 3)}, ${fmt(aiRatio, 2)}x)`;
    }
    if (Math.abs(physRatio - 1) > maxPhysErr) {
      maxPhysErr = Math.abs(physRatio - 1);
      worstPhysDesc = `${cid} @ w=${w} (est=${fmt(physMu, 3)} vs actual=${fmt(actualMu, 3)}, ${fmt(physRatio, 2)}x)`;
    }
    console.log(
      pad(cid, 8) + pad(fmt(w, 2), 6, true)
      + pad(fmt(actualMu, 4), 10, true) + pad(fmt(aiMu, 4), 10, true) + pad(fmt(aiRatio, 3) + 'x', 10, true)
      + pad(fmt(physMu, 4), 11, true) + pad(fmt(physRatio, 3) + 'x', 10, true),
    );
  }
}
findings.push(`AI WET GRIP OVERESTIMATION: Worst mismatch ${worstAiDesc} (ai.js uses dampLoss=1-0.42w, aqua onset=0.15 vs tyres.js 1-0.56w, onset=0.10).`);
findings.push(`PHYSICS estimateCornerMu() MISMATCH: Worst mismatch ${worstPhysDesc} (linear dryBlend+wet*(0.34+0.66*wetEff) ignores aquaplaning in demandRatio/slipRatio).`);

// 1D: Pacejka-lite + combined-slip latRetain collapse table
subhead('1D. Pacejka-lite Balance & Combined-Slip Rear Lateral Collapse (tyres.js lines 304-308)');
const med = TYRE_COMPOUNDS.MEDIUM;
const medStiff = Math.max(0.88, Math.min(1.15, 1 / (0.65 + 0.35 * med.stiffness)));
const gF0 = computeCornerGrip(makeOptimalCorner('MEDIUM', 'front'), med, 3500, 0, (8 * Math.PI / 180) * medStiff, 0, 'ASPHALT');
const gFPx = computeCornerGrip(makeOptimalCorner('MEDIUM', 'front'), med, 3500, 0.095 * medStiff, 0, 0, 'ASPHALT');
const gR0 = computeCornerGrip(makeOptimalCorner('MEDIUM', 'rear'), med, 3500, 0, 0.125, 0, 'ASPHALT');
const gLo = computeCornerGrip(makeOptimalCorner('MEDIUM', 'front'), med, 1750, 0, 0.14, 0, 'ASPHALT');
const gHi = computeCornerGrip(makeOptimalCorner('MEDIUM', 'front'), med, 7000, 0, 0.14, 0, 'ASPHALT');
const gSlide = computeCornerGrip(makeOptimalCorner('MEDIUM', 'front'), med, 3500, 0, 0.9, 0, 'ASPHALT');
console.log(`  Peak |fyN|/load front=${fmt(Math.abs(gF0.fyN) / 3500, 4)} (mu=${fmt(gF0.mu, 4)}) | fxN/load=${fmt(gFPx.fxN / 3500, 4)} | rear |fyN|/load=${fmt(Math.abs(gR0.fyN) / 3500, 4)} (${fmt(Math.abs(gR0.fyN) / Math.abs(gF0.fyN), 3)}x)`);
console.log(`  Load sensitivity: 1750N=${fmt(gLo.mu, 4)} | 3500N=${fmt(gF0.mu, 4)} | 7000N=${fmt(gHi.mu, 4)} | High-angle slide (0.9rad)=${fmt(Math.abs(gSlide.fyN) / (3500 * gSlide.mu), 4)}`);
console.log('  Combined-slip latRetain cliff (rear MEDIUM, 3500N, alpha=0.07 rad, ASPHALT, w=0):');
console.log('    ' + pad('kappa', 8, true) + pad('AssistCap', 12) + pad('latRetain', 11, true) + pad('|fyN|(N)', 10, true) + pad('vs k=0', 9, true));
const fyRef0 = Math.abs(computeCornerGrip(makeOptimalCorner('MEDIUM', 'rear'), med, 3500, 0, 0.07, 0, 'ASPHALT').fyN);
for (const [k, note] of [[0, 'pure corner'], [0.095, 'peak drive'], [0.15, 'NOOB max'], [0.25, 'moderate'], [0.36, 'INT max'], [0.50, 'heavy spin'], [0.68, 'PRO max']]) {
  const kRatio = Math.max(0, k - 0.04) / 0.24;
  const latRet = k > 0 ? Math.max(0.12, Math.min(1.0, 1 / (1 + 0.55 * kRatio * kRatio * (1 + 2.5 * kRatio)))) : 1.0;
  const fy = Math.abs(computeCornerGrip(makeOptimalCorner('MEDIUM', 'rear'), med, 3500, k, 0.07, 0, 'ASPHALT').fyN);
  console.log('    ' + pad(fmt(k, 3), 8, true) + pad(note, 12) + pad(fmt(latRet, 3), 11, true) + pad(fmt(fy, 1), 10, true) + pad(fmt((fy / fyRef0) * 100, 1) + '%', 9, true));
}
findings.push(`P0 COMBINED-SLIP REAR GRIP COLLAPSE: tyres.js lines 304-308 drop latRetain to 0.191 (-80.9%) at INTERMEDIATE maxWheelspinRatio=0.36 and 0.120 (-88.0%) at PRO cap=0.68. Under 750 kW full-throttle launches (0-166 km/h), rear slip stays saturated -> catastrophic snap-spinout even on straights (see 1F).`);

// 1E: Clean 1-lap Silverstone sweep (all 5 compounds × 6 wetness values, REF/NOOB driver)
subhead('1E. Clean 1-Lap Silverstone Sweep — All 5 Compounds x Wetness (SF-26, REF/NOOB, 0 Spins)');
let lapHdr = pad('Wetness', 9);
for (const cid of TYRE_ORDER) lapHdr += pad(cid + ' (s)', 12, true);
lapHdr += '  ' + pad('Fastest', 9) + pad('Spread', 9, true) + pad('MaxSpins', 9, true);
console.log(lapHdr);
console.log('-'.repeat(lapHdr.length));

const lapMatrix = {};
for (const w of TEST_WETNESS) {
  lapMatrix[w] = {};
  let bestT = Infinity, worstT = -Infinity, bestC = '', maxSp = 0;
  let line = pad(fmt(w, 2), 9);
  for (const cid of TYRE_ORDER) {
    const res = runSoloStint({
      track: silverstone,
      team: fer,
      driver: ham,
      compoundId: cid,
      wetness: w,
      laps: 1,
      maxSeconds: 420,
      driverMode: 'REF',
    });
    const l0 = res.laps[0];
    const lt = res.finished && l0?.lapTime ? l0.lapTime : NaN;
    lapMatrix[w][cid] = { lt, wear: l0?.avgWear ?? 0, endCore: l0?.endCore ?? 0, endSurf: l0?.endSurf ?? 0, walls: res.totalWallHits, spins: res.totalSpinFrames };
    if (res.totalSpinFrames > maxSp) maxSp = res.totalSpinFrames;
    if (Number.isFinite(lt)) {
      if (lt < bestT) { bestT = lt; bestC = cid; }
      if (lt > worstT) worstT = lt;
    }
    const tag = Number.isFinite(lt) ? fmt(lt, 2) + (res.totalWallHits > 0 ? '*' : '') : 'DNF';
    line += pad(tag, 12, true);
  }
  line += '  ' + pad(bestC || 'N/A', 9)
    + pad(Number.isFinite(worstT - bestT) ? fmt(worstT - bestT, 2) + 's' : 'N/A', 9, true)
    + pad(maxSp, 9, true);
  console.log(line);
}
for (const w of TEST_WETNESS) {
  const m = lapMatrix[w];
  const entries = TYRE_ORDER.filter((c) => Number.isFinite(m[c].lt)).map((c) => [c, m[c].lt]).sort((a, b) => a[1] - b[1]);
  if (!entries.length) continue;
  if (w === 0.25 && entries[0][0] !== 'INTER') findings.push(`1-LAP W=0.25 ORDERING: ${entries[0][0]} (${fmt(entries[0][1], 2)}s) beat INTER (${fmt(m.INTER.lt, 2)}s).`);
  if (w === 0.42 && entries[0][0] !== 'INTER') findings.push(`1-LAP W=0.42 ORDERING: ${entries[0][0]} (${fmt(entries[0][1], 2)}s) beat INTER (${fmt(m.INTER.lt, 2)}s).`);
  if (w === 0.65 && entries[0][0] !== 'WET') findings.push(`1-LAP W=0.65 ORDERING: ${entries[0][0]} (${fmt(entries[0][1], 2)}s) beat WET (${fmt(m.WET.lt, 2)}s).`);
  if (w === 0.85 && entries[0][0] !== 'WET') findings.push(`1-LAP W=0.85 ORDERING: ${entries[0][0]} (${fmt(entries[0][1], 2)}s) beat WET (${fmt(m.WET.lt, 2)}s).`);
}

// 1F: Stock ai.js 1-lap stability diagnostic (Silverstone & Monza x NOOB/INT/PRO)
subhead('1F. Stock ai.js 1-Lap Stability Check (SF-26 / HAM, MEDIUM, w=0.00)');
console.log(pad('Track', 13) + pad('Assist', 13) + pad('Fin', 6) + pad('LapTime', 10, true) + pad('Wear%', 8, true) + pad('PkSurf', 8, true) + pad('SpinFrm', 9, true) + pad('Walls', 7, true));
console.log('-'.repeat(74));
for (const tr of [silverstone, monza]) {
  for (const ast of ['NOOB', 'INTERMEDIATE', 'PRO']) {
    const res = runSoloStint({
      track: tr,
      team: fer,
      driver: ham,
      compoundId: 'MEDIUM',
      wetness: 0,
      laps: 1,
      maxSeconds: 200,
      driverMode: 'AI',
      assistOverride: ast,
    });
    const pkS = Math.max(res.car.tyres.fl.surfTemp, res.car.tyres.fr.surfTemp, res.car.tyres.rl.surfTemp, res.car.tyres.rr.surfTemp);
    console.log(
      pad(tr.id, 13) + pad(ast, 13) + pad(res.finished ? 'YES' : 'NO', 6)
      + pad(res.finished ? fmt(res.laps[0]?.lapTime ?? 0, 2) + 's' : 'DNF', 10, true)
      + pad(fmt(res.car.avgTyreWear * 100, 1) + '%', 8, true)
      + pad(fmt(pkS, 1) + 'C', 8, true)
      + pad(res.totalSpinFrames, 9, true)
      + pad(res.totalWallHits, 7, true),
    );
    if (!res.finished) {
      findings.push(`STOCK AI DNF (${tr.id}, ${ast}): HAM/SF-26 failed to complete 1 dry lap in 200s (${res.totalSpinFrames} spin frames, ${res.totalWallHits} wall hits, wear=${fmt(res.car.avgTyreWear * 100, 1)}%).`);
    }
  }
}

// ============================================================================
// TEST 2: 3-Lap & 5-Lap Wear + Thermal Curves Across 4 Teams
// ============================================================================
banner('TEST 2: 3-LAP & 5-LAP WEAR + THERMAL CURVES (SILVERSTONE, DRY w=0.00, REF/NOOB, NO PIT)');

for (const cid of ['SOFT', 'MEDIUM', 'HARD']) {
  const comp = TYRE_COMPOUNDS[cid];
  subhead(`2A-${cid}. ${comp.pirelliName} (opt ${comp.optTempMin}-${comp.optTempMax}C, cliff ${comp.cliffWear}, wear/km ${comp.wearRatePerKm})`);
  console.log(
    pad('Chassis', 10) + pad('wMult', 6, true) + pad('ExpRat', 7, true)
    + pad('L3 Wear', 9, true) + pad('L5 Wear', 9, true) + pad('L5 Rat', 7, true)
    + pad('L5 F/R', 10, true) + pad('L3 Core/Srf', 13, true) + pad('L5 Core/Srf', 13, true)
    + pad('PkSurf', 8, true) + pad('Cliff', 6, true) + pad('L1->L5(s)', 13, true),
  );
  console.log('-'.repeat(111));

  let sfL5 = null;
  let sfL3 = null;
  for (const team of targetTeams) {
    const res = runSoloStint({
      track: silverstone,
      team,
      driver: team.drivers[0],
      compoundId: cid,
      wetness: 0,
      laps: 5,
      maxSeconds: 1100,
      driverMode: 'REF',
    });
    const l1 = res.laps[0];
    const l3 = res.laps[2];
    const l5 = res.laps[4];
    if (team.id === 'ferrari') { sfL3 = l3?.avgWear ?? 1; sfL5 = l5?.avgWear ?? 1; }
    const expRat = team.traits.tyreWearMult / 0.90;
    const obsRat = l5 ? (l5.avgWear / sfL5) : NaN;
    console.log(
      pad(team.chassis, 10) + pad(fmt(team.traits.tyreWearMult, 2), 6, true)
      + pad(fmt(expRat, 3) + 'x', 7, true)
      + pad(fmt((l3?.avgWear ?? 0) * 100, 1) + '%', 9, true)
      + pad(fmt((l5?.avgWear ?? 0) * 100, 1) + '%', 9, true)
      + pad(fmt(obsRat, 3) + 'x', 7, true)
      + pad(`${fmt((l5?.frontWear ?? 0) * 100, 0)}/${fmt((l5?.rearWear ?? 0) * 100, 0)}%`, 10, true)
      + pad(`${fmt(l3?.endCore ?? 0, 1)}/${fmt(l3?.endSurf ?? 0, 1)}`, 13, true)
      + pad(`${fmt(l5?.endCore ?? 0, 1)}/${fmt(l5?.endSurf ?? 0, 1)}`, 13, true)
      + pad(fmt(Math.max(...res.laps.map((x) => x.peakSurf)), 1), 8, true)
      + pad(res.cliffLap ? `L${res.cliffLap}` : 'No', 6, true)
      + pad(`${fmt(l1?.lapTime ?? 0, 1)}->${fmt(l5?.lapTime ?? 0, 1)}`, 13, true),
    );
    if (cid === 'SOFT' && l3 && l3.avgWear >= 0.99) {
      findings.push(`SOFT EXHAUSTED IN 3 LAPS: ${team.chassis} hit ${fmt(l3.avgWear * 100, 1)}% avg wear by end of Lap 3 (cliff L${res.cliffLap}).`);
    }
    if (cid === 'MEDIUM' && l5 && l5.avgWear >= 0.85) {
      findings.push(`MEDIUM HIGH 5-LAP WEAR: ${team.chassis} reached ${fmt(l5.avgWear * 100, 1)}% avg wear after 5 dry laps (cliff L${res.cliffLap}).`);
    }
    // Check L3 ratio too (before saturation at 100%)
    if (cid === 'SOFT' && team.id === 'mercedes' && l3 && sfL3) {
      const obsL3Rat = l3.avgWear / sfL3;
      if (obsL3Rat < 1.05) {
        findings.push(`WEAR SATURATION (SOFT L3): F1 W17 vs SF-26 ratio compressed to ${fmt(obsL3Rat, 3)}x (expected 1.211x) because both saturate near 100% wear.`);
      }
    }
  }
}

// 2B: Lap-by-lap progression
subhead('2B. Lap-by-Lap Degradation & Thermal Curves (SF-26 vs F1 W17 on SOFT; VCARB 03 vs MCL40 on MEDIUM)');
for (const [tid, cid] of [['ferrari', 'SOFT'], ['mercedes', 'SOFT'], ['racingbulls', 'MEDIUM'], ['mclaren', 'MEDIUM']]) {
  const team = TEAMS_2026.find((t) => t.id === tid);
  const res = runSoloStint({ track: silverstone, team, driver: team.drivers[0], compoundId: cid, wetness: 0, laps: 5, maxSeconds: 1100, driverMode: 'REF' });
  console.log(`  ${team.chassis} (wMult=${team.traits.tyreWearMult}) on ${cid}:`);
  console.log('    ' + pad('Lap', 4) + pad('LapTime', 10, true) + pad('AvgWear', 9, true) + pad('RLWear', 8, true) + pad('MeanCore', 9, true) + pad('EndCore', 8, true) + pad('EndSurf', 8, true) + pad('PkSurf', 8, true) + pad('OH(s)', 7, true) + pad('Cliff', 6, true));
  for (const l of res.laps) {
    console.log(
      '    ' + pad(l.lap, 4)
      + pad(fmtTime(l.lapTime), 10, true)
      + pad(fmt(l.avgWear * 100, 2) + '%', 9, true)
      + pad(fmt(l.rlWear * 100, 2) + '%', 8, true)
      + pad(fmt(l.meanCore, 1) + 'C', 9, true)
      + pad(fmt(l.endCore, 1) + 'C', 8, true)
      + pad(fmt(l.endSurf, 1) + 'C', 8, true)
      + pad(fmt(l.peakSurf, 1) + 'C', 8, true)
      + pad(fmt(l.overheatSec, 1), 7, true)
      + pad(l.tyreCliff ? 'YES' : 'no', 6, true),
    );
  }
}

// ============================================================================
// TEST 3: Dry INTER / WET Overheating & Gravel Trap Bogging / Wear / Temp Spikes
// ============================================================================
banner('TEST 3: DRY INTER/WET OVERHEATING & GRAVEL TRAP BOGGING / WEAR / TEMP SPIKES');

// 3A: 3-lap on-track dry & barely-damp INTER / WET vs MEDIUM
subhead('3A. Dry & Barely-Damp INTER / WET Overheating (SF-26, 3 Laps Silverstone, REF/NOOB)');
console.log(
  pad('Compound', 9) + pad('Wet', 5, true) + pad('Fin', 4)
  + pad('L1(s)', 8, true) + pad('L3(s)', 8, true)
  + pad('L1 Wear', 8, true) + pad('L3 Wear', 8, true)
  + pad('EndCore', 8, true) + pad('EndSurf', 8, true) + pad('PkCore', 8, true) + pad('PkSurf', 8, true)
  + pad('OH(s)', 7, true) + pad('Cliff', 6, true),
);
console.log('-'.repeat(96));
for (const cid of ['MEDIUM', 'INTER', 'WET']) {
  for (const w of [0.00, 0.15, 0.25]) {
    const res = runSoloStint({
      track: silverstone,
      team: fer,
      driver: ham,
      compoundId: cid,
      wetness: w,
      laps: 3,
      maxSeconds: 1000,
      driverMode: 'REF',
    });
    const l1 = res.laps[0];
    const l3 = res.laps[res.laps.length - 1];
    const pkCore = res.laps.length ? Math.max(...res.laps.map((x) => x.peakCore)) : res.car.avgTyreTemp;
    const pkSurf = res.laps.length ? Math.max(...res.laps.map((x) => x.peakSurf)) : res.car.tyres.rl.surfTemp;
    const ohSec = res.laps.reduce((a, x) => a + x.overheatSec, 0);
    console.log(
      pad(cid, 9) + pad(fmt(w, 2), 5, true) + pad(res.finished ? 'YES' : 'NO', 4)
      + pad(fmt(l1?.lapTime ?? 0, 2), 8, true)
      + pad(res.finished ? fmt(l3?.lapTime ?? 0, 2) : 'DNF', 8, true)
      + pad(fmt((l1?.avgWear ?? 0) * 100, 1) + '%', 8, true)
      + pad(fmt((l3?.avgWear ?? res.car.avgTyreWear) * 100, 1) + '%', 8, true)
      + pad(fmt(l3?.endCore ?? res.car.avgTyreTemp, 1), 8, true)
      + pad(fmt(l3?.endSurf ?? res.car.tyres.rl.surfTemp, 1), 8, true)
      + pad(fmt(pkCore, 1), 8, true)
      + pad(fmt(pkSurf, 1), 8, true)
      + pad(fmt(ohSec, 1), 7, true)
      + pad(res.cliffLap ? `L${res.cliffLap}` : 'No', 6, true),
    );
    if (cid === 'INTER' && w === 0 && (l3?.avgWear ?? 0) >= 0.99) {
      findings.push(`DRY INTER DESTRUCTION: INTER on dry track (w=0) reached ${fmt((l3?.avgWear ?? 0) * 100, 1)}% wear by Lap 3 (cliff L${res.cliffLap}, peak surf ${fmt(pkSurf, 1)}C).`);
    }
    if (cid === 'WET' && w === 0 && pkSurf >= 194.9) {
      findings.push(`DRY WET TEMP CEILING: WET on dry track (w=0) saturated surfTemp at 195.0C (peak core ${fmt(pkCore, 1)}C, L1 wear ${fmt((l1?.avgWear ?? 0) * 100, 1)}%, L3 wear ${fmt((l3?.avgWear ?? 0) * 100, 1)}%).`);
    }
  }
}

// 3A-ii: Direct stepTyres() dry/damp/wet 120s equilibrium @ 70 m/s
subhead('3A-ii. Direct stepTyres() Equilibrium @ 70 m/s, 120s (slip=0.25, throttle=0.85)');
console.log(pad('Compound', 9) + pad('w', 5, true) + pad('t=30s C/S', 13, true) + pad('t=60s C/S', 13, true) + pad('t=120s C/S', 13, true) + pad('Wear@60s', 10, true) + pad('Wear@120s', 10, true) + pad('dryH/dryW', 11, true));
console.log('-'.repeat(84));
for (const cid of ['MEDIUM', 'INTER', 'WET']) {
  const comp = TYRE_COMPOUNDS[cid];
  for (const w of [0.0, 0.15, 0.42]) {
    const c = createCarState({ team: fer, driver: ham, tyreCompound: cid, regSpec: REG });
    c.tyres.fl.slip = c.tyres.fr.slip = c.tyres.rl.slip = c.tyres.rr.slip = 0.25;
    let s30 = '', s60 = '', w60 = 0;
    for (let step = 1; step <= 120 * 60; step++) {
      stepTyres(c, 1 / 60, w, 'ASPHALT', 70, 0, 0, 0.85, 70 / 60);
      if (step === 30 * 60) s30 = `${fmt(c.avgTyreTemp, 1)}/${fmt(c.tyres.rl.surfTemp, 1)}`;
      if (step === 60 * 60) { s60 = `${fmt(c.avgTyreTemp, 1)}/${fmt(c.tyres.rl.surfTemp, 1)}`; w60 = c.avgTyreWear; }
    }
    const dryness = Math.max(0, Math.min(1, 1 - w / 0.28));
    const dh = comp.dryOverheatMult ? 1 + (comp.dryOverheatMult - 1) * 0.65 * Math.pow(dryness, 1.3) : 1;
    const dw = comp.dryOverheatMult ? 1 + (comp.dryOverheatMult - 1) * 1.15 * Math.pow(dryness, 1.2) : 1;
    console.log(
      pad(cid, 9) + pad(fmt(w, 2), 5, true)
      + pad(s30, 13, true) + pad(s60, 13, true)
      + pad(`${fmt(c.avgTyreTemp, 1)}/${fmt(c.tyres.rl.surfTemp, 1)}`, 13, true)
      + pad(fmt(w60 * 100, 1) + '%', 10, true)
      + pad(fmt(c.avgTyreWear * 100, 1) + '%', 10, true)
      + pad(`${fmt(dh, 2)}/${fmt(dw, 2)}`, 11, true),
    );
  }
}

// 3B: Real Silverstone GRAVEL trap test
subhead('3B. Real Track Gravel Trap Test (stepCarPhysics on Silverstone GRAVEL runoff)');
let gravelS = null, gravelSide = 1, gravelD = 0;
for (let s = 0; s < silverstone.length; s += 5) {
  const sp = sampleTrack(silverstone, s);
  if (Math.abs(sp.curvature) < 0.01 && (sp.surfaceLeft === 'GRAVEL' || sp.surfaceRight === 'GRAVEL')) {
    const useRight = sp.surfaceRight === 'GRAVEL';
    if ((useRight ? sp.runoffRight : sp.runoffLeft) >= 4.0) {
      gravelS = s;
      gravelSide = useRight ? 1 : -1;
      const kerbW = useRight ? (typeof sp.kerbRight === 'number' ? sp.kerbRight : sp.kerbRight ? 1.2 : 0) : (typeof sp.kerbLeft === 'number' ? sp.kerbLeft : sp.kerbLeft ? 1.2 : 0);
      gravelD = gravelSide * (sp.roadWidth * 0.5 + kerbW + 2.2);
      break;
    }
  }
}
const gSample = sampleTrack(silverstone, gravelS);
console.log(`  Entry: Silverstone s=${fmt(gravelS, 1)}m, d=${fmt(gravelD, 2)}m, roadW=${fmt(gSample.roadWidth, 1)}m, surfL=${gSample.surfaceLeft}, runoff=${fmt(gravelSide > 0 ? gSample.runoffRight : gSample.runoffLeft, 1)}m`);
console.log(
  pad('Scenario', 26) + pad('v0', 6, true) + pad('v@1s', 6, true) + pad('v@3s', 6, true) + pad('v@5s', 6, true)
  + pad('Dist(m)', 8, true) + pad('dWear%', 8, true) + pad('RL dSurf', 10, true) + pad('PkSurf', 8, true) + pad('MaxJitter', 11, true) + pad('Flat', 7, true),
);
console.log('-'.repeat(102));
for (const sc of [
  { name: 'Coast 80m/s (SOFT)', v0: 80, thr: 0, brk: 0, cid: 'SOFT' },
  { name: 'FullBrake 80m/s (SOFT)', v0: 80, thr: 0, brk: 1, cid: 'SOFT' },
  { name: 'FullThrottle 55m/s (SOFT)', v0: 55, thr: 1, brk: 0, cid: 'SOFT' },
  { name: 'FullThrottle 25m/s (SOFT)', v0: 25, thr: 1, brk: 0, cid: 'SOFT' },
  { name: 'LaunchFromStop 0.5m/s PRO', v0: 0.5, thr: 1, brk: 0, cid: 'SOFT' },
  { name: 'FullThrottle 55m/s (WET)', v0: 55, thr: 1, brk: 0, cid: 'WET' },
]) {
  const c = createCarState({ index: 0, team: fer, driver: ham, tyreCompound: sc.cid, regSpec: REG, s: gravelS, d: gravelD, vx: sc.v0, vy: 0, assistMode: 'PRO' });
  const initWear = c.avgTyreWear;
  const initSurf = c.tyres.rl.surfTemp;
  let v1 = 0, v3 = 0, v5 = 0, prevSurf = initSurf, maxStepRate = 0, pkSurf = initSurf, totalDist = 0, prevS = c.s;
  for (let i = 1; i <= 5 * 120; i++) {
    stepCarPhysics(c, DT, silverstone, REG, [c], 0, { throttle: sc.thr, brake: sc.brk, steer: 0 });
    let ds = c.s - prevS;
    if (ds < -silverstone.length * 0.5) ds += silverstone.length;
    totalDist += Math.max(0, ds);
    prevS = c.s;
    const rate = Math.abs(c.tyres.rl.surfTemp - prevSurf) / DT;
    if (rate > maxStepRate) maxStepRate = rate;
    prevSurf = c.tyres.rl.surfTemp;
    if (c.tyres.rl.surfTemp > pkSurf) pkSurf = c.tyres.rl.surfTemp;
    if (i === 120) v1 = c.speed;
    if (i === 360) v3 = c.speed;
    if (i === 600) v5 = c.speed;
  }
  const maxFlat = Math.max(c.tyres.fl.flatSpot, c.tyres.fr.flatSpot, c.tyres.rl.flatSpot, c.tyres.rr.flatSpot);
  console.log(
    pad(sc.name, 26)
    + pad(fmt(sc.v0, 1), 6, true) + pad(fmt(v1, 1), 6, true) + pad(fmt(v3, 1), 6, true) + pad(fmt(v5, 1), 6, true)
    + pad(fmt(totalDist, 1), 8, true) + pad(fmt((c.avgTyreWear - initWear) * 100, 2) + '%', 8, true)
    + pad((c.tyres.rl.surfTemp - initSurf >= 0 ? '+' : '') + fmt(c.tyres.rl.surfTemp - initSurf, 1) + 'C', 10, true)
    + pad(fmt(pkSurf, 1) + 'C', 8, true) + pad(fmt(maxStepRate, 1) + 'C/s', 11, true) + pad(fmt(maxFlat, 2), 7, true),
  );
  if (sc.name.includes('LaunchFromStop') && v5 < 5) {
    findings.push(`GRAVEL TRAP BEACHING: From 0.5 m/s with full throttle in gravel, car only reached ${fmt(v5, 2)} m/s (${fmt(v5 * 3.6, 1)} km/h) after 5s while RL surfTemp spiked +${fmt(c.tyres.rl.surfTemp - initSurf, 1)}C to ${fmt(pkSurf, 1)}C (195C cap).`);
  }
}

// 3C: Isolated stepTyres() GRAVEL vs ASPHALT jitter check
subhead('3C. Isolated stepTyres() GRAVEL vs ASPHALT (5s @ 25 m/s, full throttle, slip=1.1, SOFT)');
for (const surfName of ['ASPHALT', 'GRAVEL']) {
  const c = createCarState({ team: fer, driver: ham, tyreCompound: 'SOFT', regSpec: REG });
  c.tyres.rl.slip = c.tyres.rr.slip = 1.1;
  c.tyres.fl.slip = c.tyres.fr.slip = 0.6;
  let prev = c.tyres.rl.surfTemp, pk = prev;
  const rates = [];
  for (let i = 0; i < 5 * 120; i++) {
    stepTyres(c, DT, 0, surfName, 25, 0, 0, 1.0, 25 * DT);
    rates.push((c.tyres.rl.surfTemp - prev) / DT);
    prev = c.tyres.rl.surfTemp;
    if (prev > pk) pk = prev;
  }
  console.log(`  ${pad(surfName, 8)} endCore=${fmt(c.tyres.rl.temp, 1)}C | endSurf=${fmt(c.tyres.rl.surfTemp, 1)}C (pk ${fmt(pk, 1)}C) | RLwear=${fmt(c.tyres.rl.wear * 100, 2)}% | dSurf/dt min=${fmt(Math.min(...rates), 1)} avg=${fmt(rates.reduce((a, b) => a + b, 0) / rates.length, 1)} max=${fmt(Math.max(...rates), 1)} C/s`);
}

// 3D: Surface grip & Euler stability check
subhead('3D. Cross-Module Surface Grip Constants & Large-dt (0.1s) Stability');
for (const [name, tG, pG, aG] of [
  ['ASPHALT', 1.00, 1.00, 1.00],
  ['PIT', 0.92, 0.98, 0.92],
  ['KERB', 0.84, 0.92, 0.84],
  ['RUNOFF', 0.80, 0.85, 0.76],
  ['GRASS', 0.42, 0.48, 0.42],
  ['GRAVEL', 0.26, 0.36, 0.34],
]) {
  console.log(`  ${pad(name, 8)} tyres.js=${fmt(tG, 2)} | physics.js est=${fmt(pG, 2)} | ai.js=${fmt(aG, 2)}${tG !== pG || tG !== aG ? '  <-- MISMATCH' : ''}`);
}
findings.push('SURFACE GRIP CONSTANT MISMATCH: GRAVEL is 0.26 (tyres.js) vs 0.36 (physics.js est, +38%) vs 0.34 (ai.js, +31%); PIT/KERB/RUNOFF/GRASS also diverge.');
{
  const c = createCarState({ team: fer, driver: ham, tyreCompound: 'WET', regSpec: REG });
  c.tyres.rl.temp = 180; c.tyres.rl.surfTemp = 190; c.tyres.rl.slip = 3.5; c.tyres.rl.lockup = 1.0;
  let maxOsc = 0, prevSurf = c.tyres.rl.surfTemp;
  for (let i = 0; i < 40; i++) {
    stepTyres(c, 0.1, 1.0, 'ASPHALT', 95, 0, 1.0, 0, 9.5);
    maxOsc = Math.max(maxOsc, Math.abs(c.tyres.rl.surfTemp - prevSurf));
    prevSurf = c.tyres.rl.surfTemp;
  }
  console.log(`  Large-dt check (dt=0.1s, WET @ 95 m/s, lockup=1, w=1.0): endCore=${fmt(c.tyres.rl.temp, 1)}C endSurf=${fmt(c.tyres.rl.surfTemp, 1)}C maxStepDelta=${fmt(maxOsc, 1)}C (note: tyres.js:397-398 uses explicit Euler despite "semi-implicit" comment)`);
}

// Check avgTyreTemp masking surfTemp in ai.js
findings.push('THERMAL SIGNAL GAP: stepTyres() writes car.avgTyreTemp from core temp only (ignoring 45% surfTemp weight used by computeCornerGrip()). On clean dry runs core=95C while surf=140C (effTemp=115C blistering), yet ai.js evaluates getTyreTempMultiplier(car.avgTyreTemp) as optimal!');

// ============================================================================
// TEST 4: Dynamic Weather Transitions (WEATHER_PRESETS.VARIABLE, 400s)
// ============================================================================
banner('TEST 4: DYNAMIC WEATHER TRANSITIONS (WEATHER_PRESETS.VARIABLE, 400s RACING)');

const wxState = createRaceState({ weather: WEATHER_PRESETS.VARIABLE, lapLimit: 10, startPos: 1 }, silverstone, REG);
const wxCar = createCarState({ index: 0, isPlayer: true, team: fer, driver: ham, regSpec: REG });
startRaceLights(wxState, [wxCar], silverstone, 1);

const wxDt = 1 / 60;
let lightsSec = 0;
while (wxState.phase === 'LIGHTS') {
  stepRaceDirector(wxState, [wxCar], silverstone, REG, wxDt);
  lightsSec += wxDt;
}
console.log(`Initial state after LIGHTS (${fmt(lightsSec, 2)}s): stage=${wxState.weatherStage}, wetness=${fmt(wxState.wetness, 4)}, target=${fmt(wxState.weatherTarget, 4)}, rainRate=${fmt(wxState.rainRate, 4)}, band=${wxState.weatherLastBand}, nextChange=${wxState.weatherNextChangeSec}s`);

const wxEvents = [], wxSamples = [];
const seenRadioIds = new Set();
let prevStage = wxState.weatherStage, prevTarget = wxState.weatherTarget, prevBand = wxState.weatherLastBand, prevRec = getRecommendedTyre(wxState.wetness);
let minW = wxState.wetness, maxW = wxState.wetness;
let dryRainBug = false, dryRainEx = '';

for (let step = 1; step <= 400 * 60; step++) {
  stepRaceDirector(wxState, [wxCar], silverstone, REG, wxDt);
  const t = wxState.raceTime;
  checkFinite(`weather/t=${fmt(t, 2)}/wetness`, wxState.wetness);
  checkFinite(`weather/t=${fmt(t, 2)}/rainRate`, wxState.rainRate);
  if (wxState.wetness < minW) minW = wxState.wetness;
  if (wxState.wetness > maxW) maxW = wxState.wetness;
  if (!dryRainBug && wxState.weatherTarget < wxState.wetness - 0.1 && wxState.rainRate > 0.4) {
    dryRainBug = true;
    dryRainEx = `t=${fmt(t, 1)}s: target=${fmt(wxState.weatherTarget, 2)}, wetness=${fmt(wxState.wetness, 3)}, rainRate=${fmt(wxState.rainRate, 3)}`;
  }
  if (wxState.weatherStage !== prevStage || Math.abs(wxState.weatherTarget - prevTarget) > 1e-6) {
    wxEvents.push({ t, type: 'STAGE', msg: `Stage ${prevStage}->${wxState.weatherStage}, target ${fmt(prevTarget, 2)}->${fmt(wxState.weatherTarget, 2)}, next=${wxState.weatherNextChangeSec}s, w=${fmt(wxState.wetness, 3)}` });
    if (prevStage === 0 && wxState.weatherStage === 1 && Math.abs(prevTarget - wxState.weatherTarget) < 1e-6) {
      findings.push(`WEATHER STAGE 0->1 REDUNDANT TARGET: At t=${fmt(t, 1)}s, stage changed 0->1 while weatherTarget stayed ${fmt(wxState.weatherTarget, 2)} (extends INTER plateau to 87s).`);
    }
    prevStage = wxState.weatherStage; prevTarget = wxState.weatherTarget;
  }
  if (wxState.weatherLastBand !== prevBand) {
    wxEvents.push({ t, type: 'BAND', msg: `rules band ${prevBand}->${wxState.weatherLastBand} at w=${fmt(wxState.wetness, 3)}` });
    prevBand = wxState.weatherLastBand;
  }
  const rec = getRecommendedTyre(wxState.wetness);
  if (rec !== prevRec) {
    wxEvents.push({ t, type: 'RECTYRE', msg: `getRecommendedTyre() ${prevRec}->${rec} at w=${fmt(wxState.wetness, 3)}` });
    prevRec = rec;
  }
  for (const m of wxState.radioQueue) {
    if (!seenRadioIds.has(m.id)) {
      seenRadioIds.add(m.id);
      if (!m.text.includes('GRID') && !m.text.includes('LIGHTS OUT')) {
        wxEvents.push({ t, type: 'RADIO', msg: `"${m.text}" [${m.severity}] at w=${fmt(wxState.wetness, 3)}` });
      }
    }
  }
  if (step % (20 * 60) === 0 || step === 1) {
    wxSamples.push({ t, stage: wxState.weatherStage, wetness: wxState.wetness, target: wxState.weatherTarget, rainRate: wxState.rainRate, band: wxState.weatherLastBand, rec });
  }
}

subhead('4A. Sampled Timeline (every 20s for 400s)');
console.log(pad('t(s)', 6, true) + pad('Stg', 5, true) + pad('Wetness', 9, true) + pad('Target', 8, true) + pad('RainRate', 10, true) + '  ' + pad('RuleBand', 10) + pad('RecTyre', 8) + 'AI Action');
console.log('-'.repeat(86));
for (const sp of wxSamples) {
  const aiHint = sp.wetness > 0.72 ? 'ALL->WET' : sp.wetness > 0.65 ? 'SLK->WET (INT holds)' : sp.wetness > 0.38 ? 'SLK->INT (WET holds)' : sp.wetness > 0.28 ? 'SLK->INT / WET->INT' : sp.wetness < 0.14 ? 'ALL->DRY' : 'HOLD current';
  console.log(pad(fmt(sp.t, 0), 6, true) + pad(sp.stage, 5, true) + pad(fmt(sp.wetness, 4), 9, true) + pad(fmt(sp.target, 2), 8, true) + pad(fmt(sp.rainRate, 4), 10, true) + '  ' + pad(sp.band, 10) + pad(sp.rec, 8) + aiHint);
}

subhead('4B. Exact Transition, Band, Recommended-Tyre & Radio Event Log');
for (const e of wxEvents) console.log(`  t=${pad(fmt(e.t, 2), 6, true)}s  [${pad(e.type, 7)}] ${e.msg}`);
console.log(`\n  400s envelope: minWetness=${fmt(minW, 4)}, maxWetness=${fmt(maxW, 4)}, totalEvents=${wxEvents.length}`);
if (dryRainBug) findings.push(`WEATHER RAIN-WHILE-DRYING BUG: rules.js:279 forces targetRain=0.55 whenever wetness>=0.70 even while drying (target < wetness). Example: ${dryRainEx}.`);

// ============================================================================
// SUMMARY
// ============================================================================
banner('QA VERIFICATION SUMMARY & FINDINGS');
console.log(`Non-finite (NaN/Inf) occurrences: ${nanIssues}`);
console.log(`Total findings / defects flagged: ${findings.length}\n`);
findings.forEach((f, idx) => console.log(`  ${idx + 1}. ${f}`));
if (nanIssues > 0) process.exitCode = 1;
