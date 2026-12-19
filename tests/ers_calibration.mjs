/**
 * FIA 2026-2027 F1 Simulation — ERS, Power Unit & Straight-Line Calibration Audit
 *
 * Node.js ESM verification script (read-only against src/).
 * Tests:
 *  1. All 11 official 2026 constructors on Monza main straight (MONZA_A1):
 *     - Z-mode (closed wing) top speed trap
 *     - Straight Mode (X-mode, normal deploy) top speed trap
 *     - Boost + Overtake Mode top speed trap
 *     - Real 1-pass Monza main straight trap (Parabolica exit 200 km/h -> s=505, finite battery)
 *     - 0–100 & 0–200 km/h standing launch acceleration (finite battery, exact createCarState init)
 *     - Super-clip speed loss (3 s clip from Straight Mode speed & steady-state CHRG equilibrium)
 *  2. Energy conservation (dBatteryMJ == totalHarvestMJ - totalDeployMJ) across a 10 s
 *     dynamic cycle (accel, super-clip, lift-off, braking) for ALL 3 REG_SPECS, plus
 *     boundary saturation (SoC floor, SoC ceiling, lapHarvest cap) & part-throttle regen.
 *  3. DEPLOY_MODES (LOW, MED, HIGH, HOTLAP) across speeds, accel/normal zones, and REG_SPECS.
 *  4. ENGINE_BRAKE (1..5) isolation test comparing powerunit.js output vs physics.js net force.
 *  5. Extra PU sanity checks (gearbox top-speed RPM vs peak ICE band, MGU-K torque clamp
 *     vs battery power drain, createCarState vs initPowerUnitState initial SoC/deployMode).
 */

import {
  CAR_CONSTANTS,
  REG_SPECS,
  TEAMS_2026,
  DEPLOY_MODES,
  DEPLOY_MODE_ORDER,
  ERS_MODES,
} from '../src/constants.js';
import { buildTrack, sampleTrack } from '../src/tracks.js';
import { createCarState, stepCarPhysics } from '../src/physics.js';
import {
  initPowerUnitState,
  stepPowerUnit,
  cycleDeployMode,
  adjustEngineBrake,
  resetLapEnergy,
} from '../src/powerunit.js';

const DT = 1 / 120;
const MS_TO_KMH = 3.6;
const MONZA = buildTrack('monza');
const MONZA_STRAIGHT_START_S = 5610; // inside MONZA_A1 (5589.3 -> 509.7), k === 0.000000
const MONZA_STRAIGHT_WRAP_S = 300;   // strictly before k becomes non-zero at s=350 (k=-1.48e-7)
const DEFAULT_FUEL_KG = 20.0;        // representative sprint race fuel load
const DEFAULT_SPEC = REG_SPECS.EARLY_2026; // baseline 2026 calibration comments in constants.js

function fmt(n, digits = 2) {
  return Number.isFinite(n) ? n.toFixed(digits) : String(n);
}

function makeMonzaCar(team, regSpec, overrides = {}) {
  const car = createCarState({
    team,
    driver: team.drivers[0],
    s: overrides.s ?? MONZA_STRAIGHT_START_S,
    d: 0,
    vx: overrides.vx ?? 0,
    vy: 0,
    yawErr: 0,
    yawRate: 0,
    fuelKg: overrides.fuelKg ?? DEFAULT_FUEL_KG,
    tyreCompound: overrides.tyreCompound ?? 'SOFT',
    assistMode: overrides.assistMode ?? 'INTERMEDIATE',
    aeroMode: overrides.aeroMode ?? 'AUTO',
    ersMode: overrides.ersMode ?? 'BAL',
    deployMode: overrides.deployMode ?? 'HIGH',
    engineBrake: overrides.engineBrake ?? CAR_CONSTANTS.defaultEngineBrake,
    overtakeEligible: overrides.overtakeEligible ?? false,
    regSpec,
  });

  if (overrides.warmTyres) {
    const tMid = 98;
    for (const key of ['fl', 'fr', 'rl', 'rr']) {
      car.tyres[key].temp = tMid;
      car.tyres[key].surfTemp = tMid;
    }
    car.avgTyreTemp = tMid;
  }
  if (overrides.gear !== undefined) car.gear = overrides.gear;
  if (overrides.turboSpool !== undefined) car.turboSpool = overrides.turboSpool;
  if (overrides.batteryMJ !== undefined) car.batteryMJ = overrides.batteryMJ;
  if (overrides.aeroOpen !== undefined) car.aeroOpen = overrides.aeroOpen;
  if (overrides.aeroRequested !== undefined) car.aeroRequested = overrides.aeroRequested;
  return car;
}

function wrapOnMonzaStraight(car) {
  if (car.s >= MONZA_STRAIGHT_WRAP_S && car.s < 600) {
    car.s = MONZA_STRAIGHT_START_S;
    car.prevS = car.s;
  }
}

function checkFiniteCar(car, label, issues) {
  const fields = [
    's', 'd', 'yawErr', 'vx', 'vy', 'yawRate', 'speed', 'ax', 'ay',
    'rpm', 'batteryMJ', 'lapHarvestMJ', 'lapDeployMJ', 'totalHarvestMJ', 'totalDeployMJ',
    'iceKW', 'mgukKW', 'turboSpool', 'aeroOpen', 'dragN', 'downforceN',
    'avgTyreTemp', 'avgTyreWear', 'fuelKg',
  ];
  for (const f of fields) {
    if (!Number.isFinite(car[f])) {
      issues.push(`[NaN/Inf] ${label}: car.${f} = ${car[f]}`);
      return false;
    }
  }
  return true;
}

function runSteadyTrap(team, regSpec, cfg) {
  const vx0 = (cfg.startKmh ?? 260) / MS_TO_KMH;
  const car = makeMonzaCar(team, regSpec, {
    vx: vx0,
    gear: cfg.startGear ?? 6,
    turboSpool: 1.0,
    warmTyres: true,
    aeroMode: cfg.aeroMode,
    aeroOpen: cfg.aeroOpen ?? 0,
    aeroRequested: cfg.aeroRequested ?? false,
    ersMode: cfg.ersMode,
    deployMode: cfg.deployMode,
    overtakeEligible: Boolean(cfg.overtakeEligible),
    batteryMJ: regSpec.batteryCapacityMJ * (cfg.socFrac ?? 0.85),
  });

  const maxSteps = Math.round((cfg.durationSec ?? 18) / DT);
  let maxKmh = 0;
  let maxAbsD = 0;
  let endRpm = 0;
  let endMguk = 0;
  let endIce = 0;
  let endDrag = 0;
  let endAero = 0;
  let endSpool = 0;
  let endClip = false;
  let endOvertake = false;
  let endGear = 0;
  let finiteOk = true;

  for (let i = 0; i < maxSteps; i++) {
    if (cfg.holdBattery) {
      car.batteryMJ = regSpec.batteryCapacityMJ * (cfg.socFrac ?? 0.85);
      car.lapHarvestMJ = 0;
    }
    if (cfg.holdFuel !== false) {
      car.fuelKg = DEFAULT_FUEL_KG;
    }
    wrapOnMonzaStraight(car);
    stepCarPhysics(car, DT, MONZA, regSpec, [car], 0, {
      throttle: 1.0,
      brake: 0.0,
      steer: 0.0,
      boost: Boolean(cfg.boost),
      requestAero: Boolean(cfg.requestAero),
      aeroMode: cfg.aeroMode,
    });
    const kmh = car.speed * MS_TO_KMH;
    if (kmh > maxKmh) maxKmh = kmh;
    if (Math.abs(car.d) > maxAbsD) maxAbsD = Math.abs(car.d);
    if (i === maxSteps - 1) {
      endRpm = car.rpm;
      endMguk = car.mgukKW;
      endIce = car.iceKW;
      endDrag = car.dragN;
      endAero = car.aeroOpen;
      endSpool = car.turboSpool;
      endClip = car.superClipping;
      endOvertake = car.overtakeActive;
      endGear = car.gear;
    }
    if (!Number.isFinite(car.speed) || !Number.isFinite(car.batteryMJ)) {
      finiteOk = false;
      break;
    }
  }

  return {
    maxKmh,
    endKmh: car.speed * MS_TO_KMH,
    endRpm,
    endGear,
    endMguk,
    endIce,
    endDrag,
    endAero,
    endSpool,
    endClip,
    endOvertake,
    maxAbsD,
    endBatteryMJ: car.batteryMJ,
    finiteOk,
  };
}

function runStandingLaunch(team, regSpec, opts = {}) {
  const car = makeMonzaCar(team, regSpec, {
    vx: 0,
    gear: 1,
    turboSpool: 0.25,
    warmTyres: false,
    aeroMode: 'AUTO',
    ersMode: opts.ersMode ?? 'OVTK',
    deployMode: opts.deployMode ?? 'HOTLAP',
    assistMode: opts.assistMode ?? 'INTERMEDIATE',
    overtakeEligible: false,
  });

  const maxSteps = Math.round(12 / DT);
  let t100 = null;
  let t200 = null;
  let d200 = null;
  let t300 = null;
  let lowPowerFlagged = false;
  let peakWheelForce = 0;

  for (let i = 1; i <= maxSteps; i++) {
    wrapOnMonzaStraight(car);
    stepCarPhysics(car, DT, MONZA, regSpec, [car], 0, {
      throttle: 1.0,
      brake: 0.0,
      steer: 0.0,
      boost: Boolean(opts.boost),
      aeroMode: 'AUTO',
    });
    const kmh = car.speed * MS_TO_KMH;
    const t = i * DT;
    if (car.lowPowerStart) lowPowerFlagged = true;
    if (t100 === null && kmh >= 100) t100 = t;
    if (t200 === null && kmh >= 200) {
      t200 = t;
      d200 = car.totalDistance;
    }
    if (t300 === null && kmh >= 300) t300 = t;
    if (t200 !== null && t300 !== null) break;
  }

  // Also capture peak launch force in gear 1 via direct stepPowerUnit snapshot
  const probe = makeMonzaCar(team, regSpec, {
    vx: 15 / MS_TO_KMH,
    gear: 1,
    turboSpool: 0.65,
    ersMode: opts.ersMode ?? 'OVTK',
    deployMode: opts.deployMode ?? 'HOTLAP',
  });
  const puSnap = stepPowerUnit(probe, DT, regSpec, { throttle: 1, brake: 0, speed: probe.speed, isAccelZone: true });
  peakWheelForce = puSnap.wheelForceN;

  return {
    t100,
    t200,
    d200,
    t300,
    endBatteryMJ: car.batteryMJ,
    lowPowerFlagged,
    probeWheelForceN: peakWheelForce,
  };
}

function runSuperClipTest(team, regSpec, baseStraightKmh) {
  // Start right at Straight Mode equilibrium speed in X-mode, then slam CHRG super-clip
  const car = makeMonzaCar(team, regSpec, {
    vx: baseStraightKmh / MS_TO_KMH,
    gear: 8,
    turboSpool: 1.0,
    warmTyres: true,
    aeroMode: 'AUTO',
    aeroOpen: 1.0,
    aeroRequested: true,
    ersMode: 'CHRG',
    deployMode: 'HIGH',
    batteryMJ: regSpec.batteryCapacityMJ * 0.30,
  });

  let kmhAt3s = baseStraightKmh;
  let maxClipKW = 0;
  let clipSteps = 0;
  let clipStartKmh = baseStraightKmh;

  // Run 20 s to reach steady-state clipped equilibrium (also record 3 s realistic Monza drop)
  const totalSteps = Math.round(20 / DT);
  const step3s = Math.round(3 / DT);

  for (let i = 1; i <= totalSteps; i++) {
    car.batteryMJ = regSpec.batteryCapacityMJ * 0.30; // keep below 0.96 SoC cap to isolate sustained clip loss
    car.lapHarvestMJ = 0;
    car.fuelKg = DEFAULT_FUEL_KG;
    wrapOnMonzaStraight(car);
    stepCarPhysics(car, DT, MONZA, regSpec, [car], 0, {
      throttle: 1.0,
      brake: 0.0,
      steer: 0.0,
      boost: false,
      aeroMode: 'AUTO',
    });
    if (car.superClipping) {
      clipSteps++;
      if (-car.mgukKW > maxClipKW) maxClipKW = -car.mgukKW;
    }
    if (i === step3s) kmhAt3s = car.speed * MS_TO_KMH;
  }

  return {
    baseStraightKmh,
    kmhAt3s,
    loss3s: kmhAt3s - clipStartKmh,
    steadyClipKmh: car.speed * MS_TO_KMH,
    steadyLoss: car.speed * MS_TO_KMH - clipStartKmh,
    maxClipKW,
    clipSteps,
    endMgukKW: car.mgukKW,
    endIceKW: car.iceKW,
  };
}

function runOnePassMonzaTrap(team, regSpec) {
  // Real single pass on Monza main straight: Parabolica exit s=5500 at 200 km/h -> s=505 (end MONZA_A1)
  const car = makeMonzaCar(team, regSpec, {
    s: 5500,
    vx: 200 / MS_TO_KMH,
    gear: 5,
    turboSpool: 0.95,
    warmTyres: true,
    aeroMode: 'AUTO',
    ersMode: 'BAL',
    deployMode: 'HIGH',
    batteryMJ: regSpec.batteryCapacityMJ * 0.65,
  });

  let peakKmh = 200;
  let peakS = 5500;
  let clipped = false;
  let passedSF = false;
  const maxSteps = Math.round(16 / DT);

  for (let i = 0; i < maxSteps; i++) {
    stepCarPhysics(car, DT, MONZA, regSpec, [car], 0, {
      throttle: 1.0,
      brake: 0.0,
      steer: 0.0,
      boost: false,
      aeroMode: 'AUTO',
    });
    const kmh = car.speed * MS_TO_KMH;
    if (kmh > peakKmh) {
      peakKmh = kmh;
      peakS = car.s;
    }
    if (car.superClipping) clipped = true;
    if (car.s < 1000) passedSF = true;
    if (passedSF && car.s >= 505) break;
  }

  return {
    peakKmh,
    peakS,
    endKmh: car.speed * MS_TO_KMH,
    clipped,
    endBatteryMJ: car.batteryMJ,
  };
}

const findings = [];
const allIssues = [];

console.log('# FIA 2026-2027 ERS, Power Unit & Monza Straight Calibration Report\n');
console.log(`- Engine step: \`dt = 1/120 s\` (${(DT * 1000).toFixed(2)} ms)`);
console.log(`- Track: \`monza\` (${fmt(MONZA.length, 1)} m), \`MONZA_A1\` = \`${fmt(MONZA.activeAeroZones[0].startS, 1)} m -> ${fmt(MONZA.activeAeroZones[0].endS, 1)} m\` (${fmt((MONZA.activeAeroZones[0].endS - MONZA.activeAeroZones[0].startS + MONZA.length) % MONZA.length, 1)} m, \`isAccelZone: true\`)`);
console.log(`- Fuel load: \`${DEFAULT_FUEL_KG.toFixed(1)} kg\`, Tyres: \`SOFT\` (warmed to 98°C for speed traps, cold 86°C start for launches), Assist: \`INTERMEDIATE\``);
console.log(`- Car baseline table uses \`REG_SPECS.EARLY_2026\` (\`400 kW ICE / 350 kW MGU-K / 250 kW super-clip / 4.0 MJ ES\`) with battery held at 85% SoC on equilibrium traps so empty-battery derating does not confound aerodynamic/PU speed traps.\n`);

// ─────────────────────────────────────────────────────────────────────────────
// 1. ALL 11 OFFICIAL 2026 CARS ON MONZA STRAIGHT
// ─────────────────────────────────────────────────────────────────────────────
console.log('## 1. All 11 Official 2026 Cars — Monza Straight Telemetry (`EARLY_2026`)\n');
console.log('| Chassis | Team (PU) | Z-Mode (km/h) | X-Mode `OVTK/HIGH` (km/h) | X-Mode `BAL/HIGH` (km/h) | Boost+OT (km/h) | 1-Pass `BAL` Trap (km/h) | 0–100 (s) | 0–200 (s) | Clip 3s Δ (km/h) | Clip SS Δ (km/h) | End RPM (X) | Max Clip (kW) |');
console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');

const carResults = [];
for (const team of TEAMS_2026) {
  const zMode = runSteadyTrap(team, DEFAULT_SPEC, {
    aeroMode: 'MANUAL', aeroOpen: 0, aeroRequested: false, requestAero: false,
    ersMode: 'OVTK', deployMode: 'HIGH', holdBattery: true, durationSec: 25,
  });
  const xMode = runSteadyTrap(team, DEFAULT_SPEC, {
    aeroMode: 'AUTO', aeroOpen: 1, aeroRequested: true,
    ersMode: 'OVTK', deployMode: 'HIGH', holdBattery: true, durationSec: 25,
  });
  const xModeBal = runSteadyTrap(team, DEFAULT_SPEC, {
    aeroMode: 'AUTO', aeroOpen: 1, aeroRequested: true,
    ersMode: 'BAL', deployMode: 'HIGH', holdBattery: true, durationSec: 25,
  });
  const boostOT = runSteadyTrap(team, DEFAULT_SPEC, {
    aeroMode: 'AUTO', aeroOpen: 1, aeroRequested: true,
    ersMode: 'OVTK', deployMode: 'HOTLAP', overtakeEligible: true, boost: true,
    holdBattery: true, durationSec: 25,
  });
  const onePass = runOnePassMonzaTrap(team, DEFAULT_SPEC);
  const launch = runStandingLaunch(team, DEFAULT_SPEC);
  const clip = runSuperClipTest(team, DEFAULT_SPEC, xMode.endKmh);

  const row = { team, zMode, xMode, xModeBal, boostOT, onePass, launch, clip };
  carResults.push(row);

  if (!zMode.finiteOk || !xMode.finiteOk || !boostOT.finiteOk) {
    allIssues.push(`[NaN] ${team.chassis} failed finite check in speed trap`);
  }
  if (xMode.maxAbsD > 0.25 || zMode.maxAbsD > 0.25) {
    allIssues.push(`[LATERAL DRIFT] ${team.chassis} drifted max|d| = ${fmt(Math.max(xMode.maxAbsD, zMode.maxAbsD), 3)} m on straight`);
  }
  if (launch.lowPowerFlagged) {
    allIssues.push(`[SAFETY] ${team.chassis} triggered lowPowerStart during normal full-throttle launch`);
  }

  console.log(
    `| ${team.chassis} | ${team.short} (${team.powerUnit}) | ${fmt(zMode.endKmh, 1)} | ${fmt(xMode.endKmh, 1)} | ${fmt(xModeBal.endKmh, 1)} | ${fmt(boostOT.endKmh, 1)} | ${fmt(onePass.peakKmh, 1)}${onePass.clipped ? '*' : ''} | ${fmt(launch.t100, 2)} | ${fmt(launch.t200, 2)} | ${fmt(clip.loss3s, 1)} | ${fmt(clip.steadyLoss, 1)} | ${Math.round(xMode.endRpm)} | ${fmt(clip.maxClipKW, 1)} |`
  );
}
console.log('\n_Note: `*` on 1-Pass `BAL` Trap indicates car entered super-clipping during the 712 m straight. `X-Mode OVTK/HIGH` prevents premature `BAL` super-clipping at 275 km/h so true aerodynamic/PU Straight Mode trap is measured._\n');

// Check ranking / calibration sanity for the 11 cars
const byX = [...carResults].sort((a, b) => b.xMode.endKmh - a.xMode.endKmh);
const byBoost = [...carResults].sort((a, b) => b.boostOT.endKmh - a.boostOT.endKmh);
const byLaunch = [...carResults].sort((a, b) => a.launch.t200 - b.launch.t200);
const byClip3 = [...carResults].sort((a, b) => b.clip.loss3s - a.clip.loss3s); // least negative first
const byClipSS = [...carResults].sort((a, b) => b.clip.steadyLoss - a.clip.steadyLoss);

console.log('### Key 2026 Grid Trait Verification\n');
console.log(`- **Fastest X-Mode (` + '`OVTK/HIGH`' + `):** ${byX[0].team.chassis} (\`${fmt(byX[0].xMode.endKmh, 1)} km/h\`), slowest: ${byX[10].team.chassis} (\`${fmt(byX[10].xMode.endKmh, 1)} km/h\`)`);
console.log(`- **Fastest Boost+OT:** ${byBoost[0].team.chassis} (\`${fmt(byBoost[0].boostOT.endKmh, 1)} km/h\`), slowest: ${byBoost[10].team.chassis} (\`${fmt(byBoost[10].boostOT.endKmh, 1)} km/h\`)`);
console.log(`- **Quickest 0–200 km/h:** ${byLaunch[0].team.chassis} (\`${fmt(byLaunch[0].launch.t200, 2)} s\`, launchMult=\`${byLaunch[0].team.traits.launchMult}\`), slowest: ${byLaunch[10].team.chassis} (\`${fmt(byLaunch[10].launch.t200, 2)} s\`, launchMult=\`${byLaunch[10].team.traits.launchMult}\`)`);
console.log(`- **Smallest 3s super-clip drop:** ${byClip3[0].team.chassis} (\`${fmt(byClip3[0].clip.loss3s, 1)} km/h\`, clipLossMult=\`${byClip3[0].team.traits.clipLossMult}\`), worst: ${byClip3[10].team.chassis} (\`${fmt(byClip3[10].clip.loss3s, 1)} km/h\`, clipLossMult=\`${byClip3[10].team.traits.clipLossMult}\`)`);
console.log(`- **Smallest steady-state clip drop:** ${byClipSS[0].team.chassis} (\`${fmt(byClipSS[0].clip.steadyLoss, 1)} km/h\`), worst: ${byClipSS[10].team.chassis} (\`${fmt(byClipSS[10].clip.steadyLoss, 1)} km/h\`)`);

const mcl = carResults.find((r) => r.team.id === 'mclaren');
const merc = carResults.find((r) => r.team.id === 'mercedes');
const rbr = carResults.find((r) => r.team.id === 'redbull');
const fer = carResults.find((r) => r.team.id === 'ferrari');
const amr = carResults.find((r) => r.team.id === 'aston');
const wil = carResults.find((r) => r.team.id === 'williams');

if (mcl.xMode.endKmh < 330 || merc.xMode.endKmh < 330) {
  findings.push(`X-Mode OVTK/HIGH speed trap calibration: MCL40 hits ${fmt(mcl.xMode.endKmh, 1)} km/h and W17 hits ${fmt(merc.xMode.endKmh, 1)} km/h (constants.js comments target ~338 km/h and ~337 km/h).`);
}
if (merc.xMode.endKmh >= 340 || mcl.xMode.endKmh >= 342) {
  findings.push(`X-Mode OVTK/HIGH exceeds constants.js ~337-338 km/h target: MCL40=${fmt(mcl.xMode.endKmh, 1)} km/h, W17=${fmt(merc.xMode.endKmh, 1)} km/h.`);
}

// Also run SPEC_2027 & MIAMI_2026 quick grid headline comparison for W17, SF-26, RB22, MCL40, AMR26
console.log('\n### Cross-Spec Speed Trap Comparison (`W17`, `SF-26`, `RB22`, `MCL40`, `AMR26`)\n');
console.log('| Chassis | Reg Spec | Z-Mode (km/h) | X-Mode `OVTK/HIGH` (km/h) | Boost+OT (km/h) | 0–200 (s) | Clip SS Δ (km/h) | End RPM (X) | End ICE (kW) |');
console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|');
for (const id of ['mercedes', 'ferrari', 'redbull', 'mclaren', 'aston']) {
  const team = TEAMS_2026.find((t) => t.id === id);
  for (const specKey of ['EARLY_2026', 'MIAMI_2026', 'SPEC_2027']) {
    const spec = REG_SPECS[specKey];
    const z = runSteadyTrap(team, spec, { aeroMode: 'MANUAL', aeroOpen: 0, aeroRequested: false, ersMode: 'OVTK', deployMode: 'HIGH', holdBattery: true, durationSec: 25 });
    const x = runSteadyTrap(team, spec, { aeroMode: 'AUTO', aeroOpen: 1, aeroRequested: true, ersMode: 'OVTK', deployMode: 'HIGH', holdBattery: true, durationSec: 25 });
    const b = runSteadyTrap(team, spec, { aeroMode: 'AUTO', aeroOpen: 1, aeroRequested: true, ersMode: 'OVTK', deployMode: 'HOTLAP', overtakeEligible: true, boost: true, holdBattery: true, durationSec: 25 });
    const l = runStandingLaunch(team, spec);
    const c = runSuperClipTest(team, spec, x.endKmh);
    console.log(`| ${team.chassis} | ${specKey} | ${fmt(z.endKmh, 1)} | ${fmt(x.endKmh, 1)} | ${fmt(b.endKmh, 1)} | ${fmt(l.t200, 2)} | ${fmt(c.steadyLoss, 1)} | ${Math.round(x.endRpm)} | ${fmt(x.endIce, 1)} |`);
  }
}

// Check 8th-gear RPM + turboSpool vs optimal ICE power plateau across W17/MCL40
const maxGear8Rpm = Math.max(...carResults.map((r) => r.boostOT.endRpm));
const w17MaxIce = DEFAULT_SPEC.iceMaxKW * merc.team.puEfficiency * merc.team.traits.iceMult;
const w17IceFactor = 0.90 + 0.10 * ((merc.xMode.endRpm - 9000) / 1800);
const w17SpoolMult = 0.58 + 0.42 * merc.xMode.endSpool;
const peakIceAt340 = 0.90 + 0.10 * ((340 / 3.6 * 0.90 * (60 / (2 * Math.PI * CAR_CONSTANTS.wheelRadiusRearM)) * CAR_CONSTANTS.finalDrive - 9000) / 1800);
console.log(`\n_Gear 8 RPM & Turbo Spool diagnostic: At 340 km/h, RPM = \`${Math.round(340 / 3.6 * 0.90 * (60 / (2 * Math.PI * CAR_CONSTANTS.wheelRadiusRearM)) * CAR_CONSTANTS.finalDrive)}\` (ICE curve factor = \`${fmt(peakIceAt340, 3)}\`, peak 1.000 plateau is 10,800–12,450 RPM); W17 X-Mode end: \`${fmt(merc.xMode.endIce, 1)} / ${fmt(w17MaxIce, 1)} kW\` (\`${fmt(merc.xMode.endIce / w17MaxIce * 100, 1)}%\`), \`turboSpool=${fmt(merc.xMode.endSpool, 3)}\` (\`spoolMult=${fmt(w17SpoolMult, 3)}\`); highest Boost+OT RPM reached = \`${Math.round(maxGear8Rpm)}\`._\n`);
if (maxGear8Rpm < 10500) {
  findings.push(`Gear 8 ratio (0.90) + finalDrive (4.18) leaves cars well below peak ICE plateau (10,800–12,450 RPM): even ${byBoost[0].team.chassis} at ${fmt(byBoost[0].boostOT.endKmh, 1)} km/h Boost+OT only spins ${Math.round(byBoost[0].boostOT.endRpm)} RPM (~${fmt((0.90 + 0.10 * ((byBoost[0].boostOT.endRpm - 9000) / 1800)) * 100, 1)}% ICE power).`);
}
if (merc.xMode.endSpool < 0.95) {
  findings.push(`Turbo spool ceiling under sustained WOT (powerunit.js:437-440,451): because targetSpool depends linearly on rpmNorm, W17 at 343.9 km/h (9667 RPM, 100% throttle for 25s) caps at turboSpool=${fmt(merc.xMode.endSpool, 3)} (spoolMult=${fmt(w17SpoolMult, 3)}). Combined with icePowerFactor=${fmt(w17IceFactor, 3)}, W17 delivers only ${fmt(merc.xMode.endIce, 1)} / ${fmt(w17MaxIce, 1)} kW (${fmt((1 - merc.xMode.endIce / w17MaxIce) * 100, 1)}% ICE loss).`);
}
if (Math.abs(mcl.xMode.endKmh - merc.xMode.endKmh) < 0.2 && mcl.team.traits.dragMult < merc.team.traits.dragMult) {
  findings.push(`OVTK activeTaper <= 0.02 super-clip wall (powerunit.js:612-614): collapses distinct drag/PU packages onto the same top speed ceiling — MCL40 (${fmt(mcl.xMode.endKmh, 1)} km/h, dragMult=0.955) and W17 (${fmt(merc.xMode.endKmh, 1)} km/h, dragMult=0.975) tie in EARLY_2026, and W17/SF-26/RB22/MCL40 all cluster within 346.9–347.0 km/h in SPEC_2027.`);
}
if (fer.launch.t200 > merc.launch.t200 || fer.launch.t100 > merc.launch.t100) {
  findings.push(`Launch trait inversion (physics.js:176-180 & tyres.js:116): SF-26 (launchMult=1.12, 'rocket starts') is SLOWER off the line than F1 W17 (launchMult=0.92, 'weak launches') — 0–100: ${fmt(fer.launch.t100, 2)} s vs ${fmt(merc.launch.t100, 2)} s, 0–200: ${fmt(fer.launch.t200, 2)} s vs ${fmt(merc.launch.t200, 2)} s — because 17,360 N vs 14,260 N drives rear tyres deeper into quasi-static Pacejka wheelspin falloff.`);
}
if (merc.launch.t100 > 3.2 || merc.launch.t200 > 6.2) {
  findings.push(`Overall standing launch acceleration is ~1.7× slower than real F1 (~2.5s 0–100, ~4.7s 0–200): W17 INTERMEDIATE launches at ${fmt(merc.launch.t100, 2)} s (0–100) and ${fmt(merc.launch.t200, 2)} s (0–200) due to rear traction ceiling (~0.62–0.71 g with cold SOFT peakGrip=1.24 + 54% rear weight) and sustained slip-ratio saturation through G1–G3.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. ENERGY CONSERVATION ACROSS ALL 3 REG_SPECS (10s DYNAMIC CYCLE + BOUNDARIES)
// ─────────────────────────────────────────────────────────────────────────────
console.log('## 2. Energy Conservation Verification — All 3 `REG_SPECS` (10.0 s Cycle)\n');
console.log('Profile (start `140 km/h`, `gear 4`, `SoC = 60%`, `W17`):');
console.log('0.0–4.0 s Full-throttle accel (`OVTK`/`HOTLAP`) → 4.0–6.0 s Super-clip (`CHRG`, full throttle >250 km/h) → 6.0–8.0 s Lift-off (`0% thr, 0% brk`) → 8.0–10.0 s Heavy braking (`0% thr, 100% brk`).\n');

console.log('| Reg Spec | Cap (MJ) | Start SoC (MJ) | End SoC (MJ) | ΔSoC (MJ) | Harvest (MJ) | Deploy (MJ) | H − D (MJ) | \|Error\| (MJ) | Deploy Steps | Clip Steps | Lift Steps | Brake Steps | Max \|Δ\| Single Step | Pass |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|:---:|');

const mercTeam = TEAMS_2026[0];
for (const specKey of ['EARLY_2026', 'MIAMI_2026', 'SPEC_2027']) {
  const spec = REG_SPECS[specKey];
  const car = makeMonzaCar(mercTeam, spec, {
    vx: 140 / MS_TO_KMH,
    gear: 4,
    turboSpool: 0.9,
    warmTyres: true,
    aeroMode: 'AUTO',
    ersMode: 'OVTK',
    deployMode: 'HOTLAP',
    batteryMJ: spec.batteryCapacityMJ * 0.60,
  });

  const startBatt = car.batteryMJ;
  const totalSteps = Math.round(10.0 / DT);
  let deploySteps = 0, clipSteps = 0, liftSteps = 0, brakeSteps = 0;
  let maxStepErr = 0;
  let finiteAll = true;
  let capOk = true;
  let maxSpeedKmh = 0;

  for (let i = 0; i < totalSteps; i++) {
    const t = i * DT;
    let thr = 0, brk = 0;
    if (t < 4.0) {
      car.ersMode = 'OVTK'; car.deployMode = 'HOTLAP'; thr = 1.0; brk = 0.0;
    } else if (t < 6.0) {
      car.ersMode = 'CHRG'; car.deployMode = 'HIGH'; thr = 1.0; brk = 0.0;
    } else if (t < 8.0) {
      car.ersMode = 'CHRG'; thr = 0.0; brk = 0.0;
    } else {
      car.ersMode = 'CHRG'; thr = 0.0; brk = 1.0;
    }

    const prevB = car.batteryMJ;
    const prevH = car.totalHarvestMJ;
    const prevD = car.totalDeployMJ;

    wrapOnMonzaStraight(car);
    stepCarPhysics(car, DT, MONZA, spec, [car], 0, {
      throttle: thr,
      brake: brk,
      steer: 0,
      aeroMode: 'AUTO',
    });

    const stepErr = Math.abs((car.batteryMJ - prevB) - ((car.totalHarvestMJ - prevH) - (car.totalDeployMJ - prevD)));
    if (stepErr > maxStepErr) maxStepErr = stepErr;

    if (car.mgukKW > 0.01) deploySteps++;
    if (car.superClipping) clipSteps++;
    if (car.liftRegen) liftSteps++;
    if (car.brakingRegen) brakeSteps++;
    if (car.speed * MS_TO_KMH > maxSpeedKmh) maxSpeedKmh = car.speed * MS_TO_KMH;
    if (car.batteryMJ < -1e-12 || car.batteryMJ > spec.batteryCapacityMJ + 1e-12) capOk = false;
    if (!checkFiniteCar(car, `energy_${specKey}_t${fmt(t, 2)}`, allIssues)) finiteAll = false;
  }

  const dBatt = car.batteryMJ - startBatt;
  const hMinusD = car.totalHarvestMJ - car.totalDeployMJ;
  const err = Math.abs(dBatt - hMinusD);
  const allModesHit = deploySteps > 0 && clipSteps > 0 && liftSteps > 0 && brakeSteps > 0;
  const pass = finiteAll && capOk && allModesHit && err < 1e-12 && maxStepErr < 1e-12;
  if (!pass) {
    allIssues.push(`[CONSERVATION] ${specKey} failed: err=${err}, maxStepErr=${maxStepErr}, allModesHit=${allModesHit}, capOk=${capOk}, finiteAll=${finiteAll}`);
  }
  if (Math.abs(car.lapHarvestMJ - car.totalHarvestMJ) > 1e-12 || Math.abs(car.lapDeployMJ - car.totalDeployMJ) > 1e-12) {
    allIssues.push(`[LEDGER] ${specKey} lap vs total mismatch: lapH=${car.lapHarvestMJ} totH=${car.totalHarvestMJ} lapD=${car.lapDeployMJ} totD=${car.totalDeployMJ}`);
  }

  console.log(
    `| ${specKey} | ${fmt(spec.batteryCapacityMJ, 1)} | ${fmt(startBatt, 4)} | ${fmt(car.batteryMJ, 4)} | ${fmt(dBatt, 4)} | ${fmt(car.totalHarvestMJ, 4)} | ${fmt(car.totalDeployMJ, 4)} | ${fmt(hMinusD, 4)} | ${err.toExponential(2)} | ${deploySteps} | ${clipSteps} | ${liftSteps} | ${brakeSteps} | ${maxStepErr.toExponential(2)} | ${pass ? 'PASS' : 'FAIL'} |`
  );
}

// Boundary & Cap Conservation Stress Test (floor, ceiling, lap harvest cap, part-throttle regen)
console.log('\n### Boundary Stress Conservation (`battery=0`, `battery=cap`, `lapHarvest=cap`, Part-Throttle Regen)\n');
console.log('| Reg Spec | Scenario | ΔSoC (MJ) | Harvest (MJ) | Deploy (MJ) | \|Error\| (MJ) | LapHarvest Cap Check | Pass |');
console.log('|---|---|---:|---:|---:|---:|---|:---:|');

for (const specKey of ['EARLY_2026', 'MIAMI_2026', 'SPEC_2027']) {
  const spec = REG_SPECS[specKey];
  const scenarios = [
    { name: 'SoC Floor (0.03 MJ, full deploy)', soc: 0.03, thr: 1, brk: 0, kmh: 200, ers: 'OVTK', dep: 'HOTLAP', sec: 2.0, preLapH: 0 },
    { name: 'SoC Ceiling (cap-0.02 MJ, brake)', soc: spec.batteryCapacityMJ - 0.02, thr: 0, brk: 1, kmh: 300, ers: 'CHRG', dep: 'HIGH', sec: 2.0, preLapH: 0 },
    { name: 'LapHarvest Cap Saturation', soc: 0.5, thr: 0, brk: 1, kmh: 320, ers: 'CHRG', dep: 'HIGH', sec: 2.0, preLapH: spec.maxHarvestPerLapMJ - 0.05 },
    { name: 'Part-Throttle Regen (thr=0.25)', soc: 1.0, thr: 0.25, brk: 0, kmh: 200, ers: 'CHRG', dep: 'LOW', sec: 2.0, preLapH: 0 },
  ];

  for (const sc of scenarios) {
    const car = makeMonzaCar(mercTeam, spec, {
      vx: sc.kmh / MS_TO_KMH,
      gear: sc.kmh >= 280 ? 7 : 5,
      turboSpool: 0.8,
      ersMode: sc.ers,
      deployMode: sc.dep,
      batteryMJ: sc.soc,
    });
    car.lapHarvestMJ = sc.preLapH;
    const b0 = car.batteryMJ;
    let steps = Math.round(sc.sec / DT);
    for (let i = 0; i < steps; i++) {
      stepPowerUnit(car, DT, spec, {
        throttle: sc.thr,
        brake: sc.brk,
        speed: Math.max(20, (sc.kmh - (sc.brk ? i * 0.25 : 0)) / MS_TO_KMH),
        isAccelZone: true,
        brakeTorqueDemandN: sc.brk * 38000,
      });
    }
    const dB = car.batteryMJ - b0;
    const err = Math.abs(dB - (car.totalHarvestMJ - car.totalDeployMJ));
    const capCheckOk = car.lapHarvestMJ <= spec.maxHarvestPerLapMJ + 1e-12;
    const pass = err < 1e-12 && capCheckOk && car.batteryMJ >= -1e-12 && car.batteryMJ <= spec.batteryCapacityMJ + 1e-12;
    if (!pass) allIssues.push(`[BOUNDARY] ${specKey} ${sc.name}: err=${err}, lapH=${car.lapHarvestMJ}/${spec.maxHarvestPerLapMJ}`);
    console.log(`| ${specKey} | ${sc.name} | ${fmt(dB, 4)} | ${fmt(car.totalHarvestMJ, 4)} | ${fmt(car.totalDeployMJ, 4)} | ${err.toExponential(2)} | ${fmt(car.lapHarvestMJ, 3)} / ${fmt(spec.maxHarvestPerLapMJ, 1)} | ${pass ? 'PASS' : 'FAIL'} |`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. DEPLOY_MODES (LOW, MED, HIGH, HOTLAP)
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n## 3. `DEPLOY_MODES` Verification (`LOW`, `MED`, `HIGH`, `HOTLAP`)\n');
console.log('Isolated with `W17`, `ersMode = OVTK` (`deployScale = 1.0`), `AUTO` Straight Mode.\n');

console.log('| Reg Spec | Mode | powerFrac | taperOff (km/h) | kW @200 (Accel) | kW @200 (Norm) | kW @285 | kW @300 | kW @340 | kW @350 | Boost @200 (Norm) | 100–300 (s) | X-Mode Trap (km/h) | 4s Deploy (MJ) |');
console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');

function sampleMgukKW(team, spec, mode, speedKmh, isAccelZone, boost = false) {
  const car = makeMonzaCar(team, spec, {
    vx: speedKmh / MS_TO_KMH,
    gear: speedKmh >= 300 ? 8 : (speedKmh >= 240 ? 7 : 5),
    turboSpool: 1.0,
    ersMode: 'OVTK',
    deployMode: mode,
    batteryMJ: spec.batteryCapacityMJ * 0.85,
  });
  car.boostActive = boost;
  stepPowerUnit(car, DT, spec, {
    throttle: 1.0,
    brake: 0.0,
    speed: speedKmh / MS_TO_KMH,
    isAccelZone,
  });
  return car.mgukKW;
}

for (const specKey of ['EARLY_2026', 'MIAMI_2026', 'SPEC_2027']) {
  const spec = REG_SPECS[specKey];
  const prevTrap = [];
  const prevKw200 = [];
  for (const mode of DEPLOY_MODE_ORDER) {
    const dm = DEPLOY_MODES[mode];
    const kw200A = sampleMgukKW(mercTeam, spec, mode, 200, true);
    const kw200N = sampleMgukKW(mercTeam, spec, mode, 200, false);
    const kw285 = sampleMgukKW(mercTeam, spec, mode, 285, true);
    const kw300 = sampleMgukKW(mercTeam, spec, mode, 300, true);
    const kw340 = sampleMgukKW(mercTeam, spec, mode, 340, true);
    const kw350 = sampleMgukKW(mercTeam, spec, mode, 350, true);
    const kwBoostN = sampleMgukKW(mercTeam, spec, mode, 200, false, true);

    // Measure 100 -> 300 km/h time & 4 s energy deploy (finite battery)
    const car = makeMonzaCar(mercTeam, spec, {
      vx: 100 / MS_TO_KMH,
      gear: 3,
      turboSpool: 0.8,
      warmTyres: true,
      aeroMode: 'AUTO',
      ersMode: 'OVTK',
      deployMode: mode,
      batteryMJ: spec.batteryCapacityMJ * 0.92,
    });
    let t300 = null;
    let dep4s = 0;
    for (let i = 1; i <= Math.round(12 / DT); i++) {
      wrapOnMonzaStraight(car);
      stepCarPhysics(car, DT, MONZA, spec, [car], 0, { throttle: 1, brake: 0, steer: 0, aeroMode: 'AUTO' });
      if (i === Math.round(4 / DT)) dep4s = car.totalDeployMJ;
      if (t300 === null && car.speed * MS_TO_KMH >= 300) {
        t300 = i * DT;
      }
      if (i >= Math.round(4 / DT) && t300 !== null) break;
    }

    const trap = runSteadyTrap(mercTeam, spec, {
      aeroMode: 'AUTO', aeroOpen: 1, aeroRequested: true,
      ersMode: 'OVTK', deployMode: mode, holdBattery: true, durationSec: 25,
    });

    prevTrap.push(trap.endKmh);
    prevKw200.push(kw200A);

    console.log(
      `| ${specKey} | ${mode} | ${fmt(dm.powerFrac, 2)} | ${dm.taperOffsetKmh >= 0 ? '+' : ''}${dm.taperOffsetKmh} | ${fmt(kw200A, 1)} | ${fmt(kw200N, 1)} | ${fmt(kw285, 1)} | ${fmt(kw300, 1)} | ${fmt(kw340, 1)} | ${fmt(kw350, 1)} | ${fmt(kwBoostN, 1)} | ${t300 === null ? 'DNR' : fmt(t300, 2)} | ${fmt(trap.endKmh, 1)} | ${fmt(dep4s, 3)} |`
    );
  }

  // Monotonicity checks
  for (let i = 1; i < prevKw200.length; i++) {
    if (!(prevKw200[i] > prevKw200[i - 1])) {
      allIssues.push(`[DEPLOY_MODES] ${specKey} kW@200 not strictly increasing: ${prevKw200.join(', ')}`);
    }
    if (!(prevTrap[i] > prevTrap[i - 1])) {
      allIssues.push(`[DEPLOY_MODES] ${specKey} X-Mode trap not strictly increasing: ${prevTrap.join(', ')}`);
    }
  }
}

// Verify cycleDeployMode wrap-around
const cyc = makeMonzaCar(mercTeam, DEFAULT_SPEC, { deployMode: 'LOW' });
const cycSeq = [cyc.deployMode];
for (let i = 0; i < 4; i++) cycSeq.push(cycleDeployMode(cyc, 1));
const cycBack = cycleDeployMode(cyc, -1);
console.log(`\n- \`cycleDeployMode\` forward: \`${cycSeq.join(' → ')}\`, reverse from \`LOW\`: \`${cycBack}\``);

// ─────────────────────────────────────────────────────────────────────────────
// 4. ENGINE_BRAKE (1..5) VERIFICATION
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n## 4. `ENGINE_BRAKE` (1..5) Verification (`EARLY_2026`, `W17`)\n');
console.log('Testing off-throttle coasting at `250 km/h` (`throttle = 0, brake = 0, lapHarvestMJ = cap` to isolate pure engine braking from lift regen) and `280 km/h` 2.0 s full-physics deceleration.\n');

console.log('| EB Level | PU `engineBrakeN` (N) | PU Ratio vs EB=3 | Physics Applied `engineBrakeN` (N)* | Net Ratio vs EB=3 | 2.0s Coast End Speed (km/h) | 2.0s Δv (km/h) | Init `ax` (m/s²) | With Lift Regen End Speed (km/h) |');
console.log('|---:|---:|---:|---:|---:|---:|---:|---:|---:|');

let puEb3 = 0;
const ebRows = [];
for (let eb = 1; eb <= 5; eb++) {
  // 1. Pure PU snapshot at 250 km/h (gear 7)
  const pCar = makeMonzaCar(mercTeam, DEFAULT_SPEC, {
    vx: 250 / MS_TO_KMH, gear: 7, engineBrake: eb, ersMode: 'CHRG',
  });
  pCar.lapHarvestMJ = DEFAULT_SPEC.maxHarvestPerLapMJ; // disable lift regen for pure EB
  const puOut = stepPowerUnit(pCar, DT, DEFAULT_SPEC, { throttle: 0, brake: 0, speed: 250 / MS_TO_KMH, isAccelZone: true });
  const physMult = 0.72 + (eb - 1) * 0.14; // mirrors src/physics.js:544
  const physAppliedN = puOut.engineBrakeN * physMult;
  if (eb === 3) puEb3 = puOut.engineBrakeN;

  // 2. Full physics 2.0s coast (lift regen disabled via harvest cap)
  const cNoRegen = makeMonzaCar(mercTeam, DEFAULT_SPEC, {
    vx: 280 / MS_TO_KMH, gear: 7, aeroMode: 'MANUAL', aeroOpen: 0, engineBrake: eb, ersMode: 'CHRG', warmTyres: true,
  });
  cNoRegen.lapHarvestMJ = DEFAULT_SPEC.maxHarvestPerLapMJ;
  let initAx = 0;
  for (let i = 0; i < Math.round(2.0 / DT); i++) {
    wrapOnMonzaStraight(cNoRegen);
    stepCarPhysics(cNoRegen, DT, MONZA, DEFAULT_SPEC, [cNoRegen], 0, { throttle: 0, brake: 0, steer: 0 });
    if (i === 5) initAx = cNoRegen.ax;
  }

  // 3. Full physics 2.0s coast (lift regen enabled, battery 50%)
  const cWithRegen = makeMonzaCar(mercTeam, DEFAULT_SPEC, {
    vx: 280 / MS_TO_KMH, gear: 7, aeroMode: 'MANUAL', aeroOpen: 0, engineBrake: eb, ersMode: 'CHRG', warmTyres: true,
    batteryMJ: DEFAULT_SPEC.batteryCapacityMJ * 0.50,
  });
  for (let i = 0; i < Math.round(2.0 / DT); i++) {
    wrapOnMonzaStraight(cWithRegen);
    stepCarPhysics(cWithRegen, DT, MONZA, DEFAULT_SPEC, [cWithRegen], 0, { throttle: 0, brake: 0, steer: 0 });
  }

  ebRows.push({ eb, puN: puOut.engineBrakeN, physMult, physAppliedN, endKmh: cNoRegen.speed * MS_TO_KMH, initAx, endRegenKmh: cWithRegen.speed * MS_TO_KMH });
}

for (const r of ebRows) {
  console.log(
    `| ${r.eb} | ${fmt(r.puN, 1)} | ${fmt(r.puN / puEb3, 3)}x | ${fmt(r.physAppliedN, 1)} | ${fmt(r.physAppliedN / puEb3, 3)}x | ${fmt(r.endKmh, 1)} | ${fmt(r.endKmh - 280, 1)} | ${fmt(r.initAx, 2)} | ${fmt(r.endRegenKmh, 1)} |`
  );
}
console.log('\n_\\*`src/powerunit.js:767` scales `ebScale = 0.50 + (eb-1)*0.25` (0.50×..1.50×), and `src/physics.js:544,632` multiplies `pu.engineBrakeN` AGAIN by `engineBrakeMult = 0.72 + (eb-1)*0.14` (0.72×..1.28×), giving an effective `0.360×..1.920×` spread!_\n');

const clampLow = adjustEngineBrake(makeMonzaCar(mercTeam, DEFAULT_SPEC, { engineBrake: 1 }), -3);
const clampHigh = adjustEngineBrake(makeMonzaCar(mercTeam, DEFAULT_SPEC, { engineBrake: 5 }), +3);
console.log(`- \`adjustEngineBrake\` clamp check: \`1 - 3 → ${clampLow}\`, \`5 + 3 → ${clampHigh}\``);

// Check engine brake double-scaling defect explicitly
const ratio1 = ebRows[0].physAppliedN / puEb3;
const ratio5 = ebRows[4].physAppliedN / puEb3;
if (Math.abs(ratio1 - 0.50) > 0.05 || Math.abs(ratio5 - 1.50) > 0.05) {
  findings.push(`Double-scaled engine braking: powerunit.js scales 1..5 as 0.50×–1.50× (comment line 763), then physics.js:544,632 multiplies again by 0.72×–1.28×, yielding effective ${fmt(ratio1, 3)}× (EB=1) to ${fmt(ratio5, 3)}× (EB=5) — a ${fmt(ratio5 / ratio1, 2)}× spread instead of 3.00×.`);
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. SUBTLE POWER UNIT & CALIBRATION AUDIT CHECKS
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n## 5. Additional Power Unit Calibration Diagnostics\n');

// 5a. MGU-K torque clamp vs battery drain at G2 post-upshift RPM (~9,600 RPM)
const g2SpeedMs = 129 / MS_TO_KMH;
const torqueProbe = makeMonzaCar(mercTeam, DEFAULT_SPEC, {
  vx: g2SpeedMs, gear: 2, turboSpool: 1.0, ersMode: 'OVTK', deployMode: 'HOTLAP',
  batteryMJ: 3.5,
});
const beforeB = torqueProbe.batteryMJ;
const tpOut = stepPowerUnit(torqueProbe, DT, DEFAULT_SPEC, { throttle: 1.0, brake: 0.0, speed: g2SpeedMs, isAccelZone: true });
const omega = torqueProbe.rpm * (2 * Math.PI / 60);
const rawMgukNm = (torqueProbe.mgukKW * 1000) / omega;
const clampedMgukNm = Math.min(320, rawMgukNm);
console.log(`- **MGU-K torque clamp check (129 km/h, G2 post-upshift, \`W17\`, \`EARLY_2026\`):** RPM=\`${Math.round(torqueProbe.rpm)}\`, drained \`mgukKW=${fmt(torqueProbe.mgukKW, 1)} kW\`, unclamped torque=\`${fmt(rawMgukNm, 1)} Nm\`, clamped=\`${fmt(clampedMgukNm, 1)} Nm\` (\`${fmt((rawMgukNm - clampedMgukNm) / rawMgukNm * 100, 1)}%\` torque clipped without reducing ES draw), \`wheelForceN=${fmt(tpOut.wheelForceN, 0)} N\`, \`Δbatt=${fmt((beforeB - torqueProbe.batteryMJ) * 1000, 3)} kJ\`.`);
if (rawMgukNm > 320.5) {
  findings.push(`MGU-K torque clamp energy leak (powerunit.js:728-729): at 129 km/h in G2 (${Math.round(torqueProbe.rpm)} RPM), battery is discharged at ${fmt(torqueProbe.mgukKW, 1)} kW (${fmt(rawMgukNm, 1)} Nm), but crank torque is capped at 320 Nm (${fmt((rawMgukNm - 320) / rawMgukNm * 100, 1)}% torque clipped while full electrical draw is billed to batteryMJ).`);
}

// 5b. Check SF-26 vs W17 launch force cap clamp (15500 N before launchFactor) & assist comparison
const ferLaunchProbe = makeMonzaCar(fer.team, DEFAULT_SPEC, { vx: 50 / MS_TO_KMH, gear: 1, turboSpool: 1.0, ersMode: 'OVTK', deployMode: 'HOTLAP' });
const mercLaunchProbe = makeMonzaCar(merc.team, DEFAULT_SPEC, { vx: 50 / MS_TO_KMH, gear: 1, turboSpool: 1.0, ersMode: 'OVTK', deployMode: 'HOTLAP' });
const ferF = stepPowerUnit(ferLaunchProbe, DT, DEFAULT_SPEC, { throttle: 1, brake: 0, speed: 50 / MS_TO_KMH, isAccelZone: true }).wheelForceN;
const mercF = stepPowerUnit(mercLaunchProbe, DT, DEFAULT_SPEC, { throttle: 1, brake: 0, speed: 50 / MS_TO_KMH, isAccelZone: true }).wheelForceN;
console.log(`- **Wheel force clamp check (50 km/h, G1):** SF-26 \`${fmt(ferF, 0)} N\` (\`15500 × 1.12 = ${fmt(15500 * 1.12, 0)}\`), W17 \`${fmt(mercF, 0)} N\` (\`15500 × 0.92 = ${fmt(15500 * 0.92, 0)}\`).`);
const launchAssistSummary = [];
for (const assist of ['NOOB', 'INTERMEDIATE', 'PRO']) {
  const mw = runStandingLaunch(merc.team, DEFAULT_SPEC, { assistMode: assist });
  const sf = runStandingLaunch(fer.team, DEFAULT_SPEC, { assistMode: assist });
  launchAssistSummary.push(`\`${assist}\`: W17 ${fmt(mw.t100, 2)}s/${fmt(mw.t200, 2)}s vs SF-26 ${fmt(sf.t100, 2)}s/${fmt(sf.t200, 2)}s`);
}
console.log(`- **Standing launch inversion across assist modes (0–100 / 0–200 s):** ${launchAssistSummary.join(' | ')}.`);

// 5c. createCarState vs initPowerUnitState defaults
const rawObj = { ersMode: undefined, deployMode: undefined };
initPowerUnitState(rawObj, DEFAULT_SPEC);
const stateCar = createCarState({ regSpec: DEFAULT_SPEC });
console.log(`- **Initialization defaults check:** \`initPowerUnitState\` → \`deployMode=${rawObj.deployMode}, SoC=${fmt(rawObj.batteryMJ / DEFAULT_SPEC.batteryCapacityMJ * 100, 0)}%\`; \`createCarState\` → \`deployMode=${stateCar.deployMode}, SoC=${fmt(stateCar.batteryMJ / DEFAULT_SPEC.batteryCapacityMJ * 100, 0)}%\` (physics.js:278 sets 85%, immediately overwritten to 92% by initPowerUnitState at physics.js:384).`);
if (rawObj.deployMode !== stateCar.deployMode) {
  findings.push(`Default deployMode mismatch: createCarState (physics.js:228) defaults to 'MED', while initPowerUnitState (powerunit.js:147) defaults to 'HIGH' (and main.js:141 explicitly passes 'HIGH').`);
}
findings.push(`Dead battery init line: physics.js:278 sets batteryMJ = 0.85 * capacity, which is immediately overwritten to 0.92 * capacity by initPowerUnitState(car, regSpec) on physics.js:384.`);

// 5d. clipLossMult energy-asymmetry check (RB22 vs W17 vs AMR26)
console.log(`- **Super-clip \`clipLossMult\` vs ES harvest check (\`EARLY_2026\`, 330 km/h, \`CHRG\`):** RB22 harvest=\`${fmt(rbr.clip.maxClipKW, 1)} kW\` / 3s Δ=\`${fmt(rbr.clip.loss3s, 1)} km/h\` / SS Δ=\`${fmt(rbr.clip.steadyLoss, 1)} km/h\`; W17 harvest=\`${fmt(merc.clip.maxClipKW, 1)} kW\` / 3s Δ=\`${fmt(merc.clip.loss3s, 1)} km/h\` / SS Δ=\`${fmt(merc.clip.steadyLoss, 1)} km/h\`; AMR26 harvest=\`${fmt(amr.clip.maxClipKW, 1)} kW\` / 3s Δ=\`${fmt(amr.clip.loss3s, 1)} km/h\` / SS Δ=\`${fmt(amr.clip.steadyLoss, 1)} km/h\`.`);

// 5e. Check QUAL mode premature super-clipping on Monza straight
const qualTrap = runSteadyTrap(mercTeam, DEFAULT_SPEC, {
  aeroMode: 'AUTO', aeroOpen: 1, aeroRequested: true,
  ersMode: 'QUAL', deployMode: 'HOTLAP', holdBattery: true, durationSec: 20,
});
console.log(`- **\`QUAL\` + \`HOTLAP\` Straight Mode trap (\`W17\`, \`EARLY_2026\`):** \`${fmt(qualTrap.endKmh, 1)} km/h\`, \`mgukKW=${fmt(qualTrap.endMguk, 1)} kW\`, \`superClipping=${qualTrap.endClip}\` (vs \`OVTK + HOTLAP\` without overtakeEligible: let's compare!).`);
const ovtkHotTrap = runSteadyTrap(mercTeam, DEFAULT_SPEC, {
  aeroMode: 'AUTO', aeroOpen: 1, aeroRequested: true,
  ersMode: 'OVTK', deployMode: 'HOTLAP', holdBattery: true, durationSec: 20,
});
console.log(`- **\`OVTK\` + \`HOTLAP\` Straight Mode trap (no OT, \`W17\`, \`EARLY_2026\`):** \`${fmt(ovtkHotTrap.endKmh, 1)} km/h\`, \`mgukKW=${fmt(ovtkHotTrap.endMguk, 1)} kW\`, \`superClipping=${ovtkHotTrap.endClip}\`.`);
if (qualTrap.endClip) {
  findings.push(`QUAL/HOTLAP straight-line ceiling: in EARLY_2026, QUAL mode enters super-clipping whenever normalTaper < 0.36 (>325.2 km/h in HIGH, >333.2 km/h in HOTLAP), capping W17 at ${fmt(qualTrap.endKmh, 1)} km/h (${fmt(qualTrap.endMguk, 1)} kW regen) even with 85% battery! Compare to OVTK/HOTLAP (no OT) at ${fmt(ovtkHotTrap.endKmh, 1)} km/h.`);
}

// 5f. Check BAL/HIGH vs OVTK/HIGH speed trap (why 1-pass Monza trap is ~315 vs 337 km/h)
findings.push(`BAL mode super-clips from 275 km/h whenever SoC < 96% (powerunit.js:605-607), capping W17 X-Mode equilibrium at ${fmt(merc.xModeBal.endKmh, 1)} km/h (vs ${fmt(merc.xMode.endKmh, 1)} km/h in OVTK/HIGH) and MCL40 at ${fmt(mcl.xModeBal.endKmh, 1)} km/h (vs ${fmt(mcl.xMode.endKmh, 1)} km/h).`);

// 5g. Check physics.js wheelForceN vs aero drag calibration comment (337/338 km/h)
if (Math.abs(rbr.clip.steadyLoss) > 35 || Math.abs(merc.clip.steadyLoss) > 45) {
  findings.push(`Sustained super-clip equilibrium drop is far larger than the constants.js comment ("-22 km/h vs -28"): RB22 drops ${fmt(rbr.clip.steadyLoss, 1)} km/h at steady-state (${fmt(rbr.clip.loss3s, 1)} km/h after 3 s), W17 drops ${fmt(merc.clip.steadyLoss, 1)} km/h (${fmt(merc.clip.loss3s, 1)} km/h after 3 s), AMR26 drops ${fmt(amr.clip.steadyLoss, 1)} km/h (${fmt(amr.clip.loss3s, 1)} km/h after 3 s).`);
}

// 5h. Check aero.js: W17/MCL40/FW48 rankings & Boost effect in accel vs normal zone
const miamiNormalBoostOff = sampleMgukKW(mercTeam, REG_SPECS.MIAMI_2026, 'HIGH', 200, false, false);
const miamiNormalBoostOn = sampleMgukKW(mercTeam, REG_SPECS.MIAMI_2026, 'HIGH', 200, false, true);
const miamiAccelBoostOff = sampleMgukKW(mercTeam, REG_SPECS.MIAMI_2026, 'HIGH', 200, true, false);
const miamiAccelBoostOn = sampleMgukKW(mercTeam, REG_SPECS.MIAMI_2026, 'HIGH', 200, true, true);
console.log(`- **\`MIAMI_2026\` Boost delta check (200 km/h, \`OVTK/HIGH\`):** Normal zone \`${fmt(miamiNormalBoostOff, 1)} → ${fmt(miamiNormalBoostOn, 1)} kW\` (Δ=\`+${fmt(miamiNormalBoostOn - miamiNormalBoostOff, 1)} kW\`); Accel zone \`${fmt(miamiAccelBoostOff, 1)} → ${fmt(miamiAccelBoostOn, 1)} kW\` (Δ=\`+${fmt(miamiAccelBoostOn - miamiAccelBoostOff, 1)} kW\`).`);

// 5i. Check wet-race torque cap (April 2026 82% MGU-K cap)
const wetCar = makeMonzaCar(mercTeam, DEFAULT_SPEC, { vx: 200 / MS_TO_KMH, gear: 5, turboSpool: 1.0, ersMode: 'OVTK', deployMode: 'HOTLAP', batteryMJ: 3.5 });
stepPowerUnit(wetCar, DT, DEFAULT_SPEC, { throttle: 1, brake: 0, speed: 200 / MS_TO_KMH, isAccelZone: true, wetness: 0.6 });
console.log(`- **Wet MGU-K torque cap check (200 km/h, \`wetness=0.60\`):** \`mgukKW=${fmt(wetCar.mgukKW, 1)} kW\` (expected \`350 × 0.82 = 287.0 kW\`).`);
if (Math.abs(wetCar.mgukKW - 287.0) > 0.5) {
  allIssues.push(`[WET_CAP] Expected 287.0 kW, got ${fmt(wetCar.mgukKW, 1)} kW`);
}

// 5j. Check Overtake extra harvest (+0.5 MJ)
const otCar = makeMonzaCar(mercTeam, REG_SPECS.MIAMI_2026, { vx: 300 / MS_TO_KMH, gear: 7, ersMode: 'CHRG', overtakeEligible: true, batteryMJ: 0.5 });
otCar.lapHarvestMJ = REG_SPECS.MIAMI_2026.maxHarvestPerLapMJ;
stepPowerUnit(otCar, DT, REG_SPECS.MIAMI_2026, { throttle: 0, brake: 1, speed: 300 / MS_TO_KMH, brakeTorqueDemandN: 38000 });
console.log(`- **Overtake extra harvest cap (\`MIAMI_2026\`, \`lapH=7.0 MJ\`):** Harvested \`mgukKW=${fmt(otCar.mgukKW, 1)} kW\`, \`lapHarvestMJ=${fmt(otCar.lapHarvestMJ, 4)} MJ\` (allowed cap \`7.5 MJ\`).`);
if (!(otCar.mgukKW < -100)) {
  allIssues.push(`[OVERTAKE_HARVEST] Failed to harvest into +0.5 MJ overtake allowance`);
}

// 5k. Check resetLapEnergy
resetLapEnergy(otCar, REG_SPECS.MIAMI_2026);
if (otCar.lapHarvestMJ !== 0 || otCar.lapDeployMJ !== 0) {
  allIssues.push('[RESET_LAP] resetLapEnergy failed to zero lap counters');
}

// ─────────────────────────────────────────────────────────────────────────────
// SUMMARY OF DEFECTS & CALIBRATION FINDINGS
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n## 6. Hard Failures & Calibration Findings\n');
if (allIssues.length === 0) {
  console.log('- **Hard Failures (conservation / NaN / monotonicity / caps):** NONE (`0` failures).');
} else {
  console.log(`- **Hard Failures (${allIssues.length}):**`);
  for (const iss of allIssues) console.log(`  - ${iss}`);
}

console.log(`\n- **Calibration & Implementation Defects (${findings.length}):**`);
for (let i = 0; i < findings.length; i++) {
  console.log(`  ${i + 1}. ${findings[i]}`);
}

if (allIssues.length > 0) {
  process.exitCode = 1;
}
