import {
  COMPOUND_GRIP,
  COMPOUND_WEAR_RATE,
  SURFACE_PRESETS,
  type CarState,
  type DriverInput,
} from './types';
import { isInRangeT, forwardDeltaT, wrapT } from '../track/trackRuntime2026';

export interface TrackPhysicsContext {
  lengthMeters: number;
  widthMeters: number;
  pitLane: {
    side: 'left' | 'right';
    entryT: number;
    entryLineT: number;
    boxStopT: number;
    exitLineT: number;
    speedLimitKmh: number;
    optimalTurnInSpeedKmh?: number;
  };
  weather: 'DRY' | 'DAMP' | 'WET';
  weatherGripMult: number; // 1.0 dry, 0.78 damp, 0.62 wet
  slipstreamBonus: number; // 0..0.11 when towing closely behind a rival
  speedCapMs?: number;     // optional SC/VSC speed limiter cap
  getSurfaceAt: (t: number, lateralOffset: number) => CarState['surface'];
  roadCurvature?: number;   // signed curvature (+ right, - left) in rad/m
  rewardPitBonusSec?: number; // earned from engineer targets
}

const MAX_SPEED_MS = 96.5; // ~347 km/h
const WHEELBASE_M = 3.4;
const CAR_HALF_WIDTH = 0.95;

export function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

/** Auto gearbox curve mapped across 8 forward gears. */
export function updateGearAndRpm(car: CarState): void {
  const kmh = car.speedMs * 3.6;
  if (kmh < 2) {
    car.gear = 1;
    car.rpmNorm = 0.14;
    return;
  }
  const shifts = [0, 88, 132, 174, 214, 250, 286, 318, 355];
  let g = 1;
  while (g < 8 && kmh > shifts[g]) g++;
  car.gear = g;
  const lo = g === 1 ? 0 : shifts[g - 1] * 0.78;
  const hi = shifts[g];
  car.rpmNorm = clamp((kmh - lo) / Math.max(10, hi - lo), 0.18, 1.0);
}

/**
 * Zero-allocation fixed-timestep vehicle physics step.
 * - Dead-straight stability when |steer| < 0.04
 * - Corner-only slip scaled by team low/mid/high speed traits
 * - Gravel quadratic drag & sink bog
 * - Solid outer barriers + solid pit dividing wall
 * - Strict 6-stage pit lane state machine
 */
export function stepCarPhysics(
  car: CarState,
  input: DriverInput,
  track: TrackPhysicsContext,
  dt: number
): boolean {
  const stepDt = Math.min(dt, 0.05);
  if (car.ghostTimerSec > 0) car.ghostTimerSec = Math.max(0, car.ghostTimerSec - stepDt);

  if (car.retired) {
    car.speedMs *= Math.exp(-3.5 * stepDt);
    car.lateralVel *= Math.exp(-8 * stepDt);
    car.overtakeActive = false;
    car.bumpIntensity = 0;
    updateGearAndRpm(car);
    return false;
  }

  // Pit Request toggle (driver can always override team strategy while on track)
  if (input.togglePit) {
    if (car.pitState === 'ON_TRACK') car.pitState = 'REQUESTED';
    else if (car.pitState === 'REQUESTED') car.pitState = 'ON_TRACK';
  }

  // Strict 6-stage pit-lane automation takes over inside pit lane
  if (handlePitLaneStateMachine(car, input, track, stepDt)) {
    updateGearAndRpm(car);
    return true;
  }

  const prevT = car.t;

  // 1. Surface, Weather & Team Cornering Grip Evaluation
  car.surface = track.getSurfaceAt(car.t, car.lateralOffset);
  const surf = SURFACE_PRESETS[car.surface];
  const speedKmh = car.speedMs * 3.6;
  const speedRatio = clamp(car.speedMs / MAX_SPEED_MS, 0, 1);

  // Weather/compound mismatch grip curve
  let weatherMatch = 1.0;
  if (track.weather === 'WET') {
    weatherMatch = car.compound === 'WET' ? 1.24 : car.compound === 'INTER' ? 1.05 : 0.62;
  } else if (track.weather === 'DAMP') {
    weatherMatch = car.compound === 'INTER' ? 1.18 : car.compound === 'WET' ? 0.98 : 0.80;
  } else {
    weatherMatch = car.compound === 'WET' ? 0.72 : car.compound === 'INTER' ? 0.86 : 1.0;
  }

  // Silently apply researched 2026 team low/mid/high-speed cornering rating
  const cornerTrait =
    speedKmh < 120
      ? car.teamPerf.lowSpeedCorner
      : speedKmh < 210
        ? car.teamPerf.midSpeedCorner
        : car.teamPerf.highSpeedCorner;

  // Smoothly blend laterally onto main track after pit exit (no instant teleport!)
  if (car.pitExitMergeTimer > 0) {
    car.pitExitMergeTimer = Math.max(0, car.pitExitMergeTimer - stepDt);
    const pitDir = track.pitLane.side === 'right' ? 1 : -1;
    const mergeTarget = pitDir * (track.widthMeters * 0.22);
    car.lateralOffset += (mergeTarget - car.lateralOffset) * Math.min(1, 2.2 * stepDt);
  }

  const wingPenalty = 1.0 - car.frontWingDamage * 0.24;
  const puncturePenalty = car.puncture ? 0.52 : 1.0;
  // Realistic 2026 F1 aero downforce progression (~2.3G slow -> ~3.4G mid -> ~5.1G high speed)
  const aeroDownforce = 1.0 + 1.55 * speedRatio * speedRatio;
  const tyreGrip = car.compoundGrip * (1.0 - 0.34 * car.tyreWear) * weatherMatch;
  const availableGrip = surf.grip * tyreGrip * track.weatherGripMult * aeroDownforce * cornerTrait * wingPenalty * puncturePenalty;
  const maxLatAccel = availableGrip * 21.5; // m/s^2 peak lateral tyre acceleration

  // 2. 2026 Power Unit: MGU-K Harvest, ERS Mode & Manual Override / Push
  let ersPowerBoost = 0;
  car.overtakeActive = false;
  if (input.deploy && car.ersCharge > 1.0) {
    ersPowerBoost = 1.0;
    car.overtakeActive = true;
    car.ersCharge = Math.max(0, car.ersCharge - 18.5 * stepDt);
    car.ersMode = 'DEPLOY';
  } else if (car.ersSetting === 'DEPLOY' && input.throttle > 0.55 && car.ersCharge > 4) {
    ersPowerBoost = 0.55;
    car.ersCharge = Math.max(0, car.ersCharge - 7.5 * stepDt);
    car.ersMode = 'DEPLOY';
  } else if (input.brake > 0.12 && car.speedMs > 12 && car.ersCharge < 99.5) {
    car.ersCharge = Math.min(100, car.ersCharge + (15.5 * input.brake + 2.5) * stepDt);
    car.ersMode = 'HARVEST';
  } else if (car.ersSetting === 'HARVEST' && input.throttle < 0.75 && car.speedMs > 16 && car.ersCharge < 99.5) {
    car.ersCharge = Math.min(100, car.ersCharge + 8.0 * stepDt);
    car.ersMode = 'HARVEST';
  } else {
    car.ersMode = 'BALANCED';
  }

  // Overheat cooling / rising on hard deploy + puncture speed cut
  if (car.overtakeActive) car.overheatLevel = Math.min(1, car.overheatLevel + 0.032 * stepDt);
  else car.overheatLevel = Math.max(0, car.overheatLevel - 0.022 * stepDt);
  const overheatCut = car.overheatLevel > 0.85 ? 0.86 : 1.0;

  // 3. Longitudinal Acceleration, Braking & Gravel Quadratic Drag
  const tcAssist = car.tcAbsLevel === 'HIGH' ? 1.12 : car.tcAbsLevel === 'LOW' ? 1.03 : 0.94;
  const effectiveStraightCap = MAX_SPEED_MS * (0.94 + (car.teamPerf.straightLine - 0.90) * 0.58) * (1 + track.slipstreamBonus * 0.65 + (car.overtakeActive ? 0.05 : 0));
  const finalMaxMs = Math.min(
    track.speedCapMs ?? 120,
    car.puncture ? 48 : effectiveStraightCap * overheatCut
  );

  // Authentic F1 launch + aero-limited acceleration (slightly gentler below 40 km/h for clean launches)
  const baseAccel = (19.6 * (1 - 0.44 * speedRatio) * (0.92 + (car.teamPerf.straightLine - 0.9) * 0.6) + ersPowerBoost * 4.4) * overheatCut;
  const brakeBiasScale = 1.0 - Math.abs(car.brakeBiasPct - 56) * 0.012;
  const brakeDecel = 22.0 * Math.min(2.4, availableGrip) * brakeBiasScale * (car.tcAbsLevel === 'HIGH' ? 1.06 : 1.0);
  const aeroDrag = 0.00044 * (1 - track.slipstreamBonus) * car.speedMs * car.speedMs;

  // Gravel / Grass / Sand quadratic drag (bogs car down instead of ice-skating)
  const surfaceDrag = surf.drag * 0.026 * car.speedMs * car.speedMs;
  const bogPenalty = surf.sinkFactor && speedKmh < 35 ? 1 - surf.sinkFactor * 0.5 : 1.0;

  const accel = input.throttle * baseAccel * bogPenalty - input.brake * brakeDecel - aeroDrag - surfaceDrag;
  car.speedMs = clamp(car.speedMs + accel * stepDt, 0, finalMaxMs);

  // 4. Natural Speed-Sensitive F1 Bicycle Steering + Curvature Coupling (NO snap-back!)
  const steerWithPull = clamp(input.steer + car.steeringPull * 0.07, -1, 1);
  const shapedSteer = Math.sign(steerWithPull) * Math.pow(Math.abs(steerWithPull), 1.48);
  const surfaceSteerAuth = car.surface === 'gravel' ? 0.52 : car.surface === 'sand' ? 0.56 : 1.0;
  // Progressive steering lock: handles Monaco hairpin (0.36 rad) while staying surgical at 347 km/h (~0.065 rad)
  const maxFrontAngle = 0.36 * (1 - 0.82 * Math.pow(speedRatio, 0.68)) * surfaceSteerAuth;
  const frontWheelAngle = shapedSteer * maxFrontAngle;
  car.steerApplied = shapedSteer;

  // Cockpit steering wheel strictly -180..+180 deg with smooth rack inertia
  const targetWheelDeg = clamp(input.steer * 180, -180, 180);
  car.wheelAngleDeg += (targetWheelDeg - car.wheelAngleDeg) * Math.min(1, 12 * stepDt);

  const roadCurv = track.roadCurvature ?? 0;
  const absSpeed = Math.max(0.1, car.speedMs);

  if (car.speedMs < 0.8) {
    car.yawRate = 0;
    car.slipAngle *= Math.exp(-10 * stepDt);
    car.lateralVel *= Math.exp(-10 * stepDt);
    car.cornerLoad *= Math.exp(-10 * stepDt);
  } else {
    // Kinematic bicycle yaw rate capped smoothly by real F1 tyre lateral grip
    const rawYawRate = (car.speedMs / WHEELBASE_M) * Math.tan(frontWheelAngle);
    const desiredLatAccel = car.speedMs * Math.abs(rawYawRate);
    const gripYawCap = (maxLatAccel * tcAssist) / Math.max(8, absSpeed);
    const targetYawRate = clamp(rawYawRate, -gripYawCap, gripYawCap);

    // Corner load ratio (0..1)
    car.cornerLoad = clamp(Math.max(desiredLatAccel, car.speedMs * Math.abs(car.yawRate)) / Math.max(10, maxLatAccel), 0, 1);

    // First-order tyre lateral build-up (smooth inertia, zero instantaneous teleportation!)
    const tyreResp = car.surface === 'asphalt' || car.surface === 'kerb' ? 8.8 : 4.2;
    car.yawRate += (targetYawRate - car.yawRate) * (1 - Math.exp(-tyreResp * stepDt));

    // Cornering-only slip & subtle rear step-out under high load + throttle/braking
    const isCornering = Math.abs(frontWheelAngle) > 0.015 || Math.abs(car.yawRate) > 0.06;
    if (isCornering && desiredLatAccel > maxLatAccel * tcAssist * 0.92) {
      const spinScale = car.tcAbsLevel === 'HIGH' ? 0.20 : car.tcAbsLevel === 'LOW' ? 0.52 : 0.95;
      const excessRatio = (desiredLatAccel - maxLatAccel * tcAssist * 0.92) / Math.max(12, maxLatAccel);
      const slideDir = Math.sign(frontWheelAngle || car.yawRate);
      const pedalFactor = 0.5 + 0.5 * input.throttle + 0.35 * input.brake;
      car.slipAngle = clamp(car.slipAngle + slideDir * excessRatio * pedalFactor * (1 + surf.spinRisk) * spinScale * 0.55 * stepDt, -0.34, 0.34);
      car.lateralVel = clamp(car.lateralVel + slideDir * excessRatio * 3.6 * spinScale * stepDt, -6.5, 6.5);
    } else {
      car.slipAngle *= Math.exp(-7.5 * stepDt);
      car.lateralVel *= Math.exp(-9.0 * stepDt);
    }

    // Apply true Frenet relative heading rate: car yaw minus road turning rate!
    // (+curv = right turn, so straight car heading drifts left relative to curving road)
    const vForward = car.speedMs * Math.cos(car.headingOffset);
    const curveYaw = roadCurv * vForward;
    car.headingOffset = clamp(car.headingOffset + (car.yawRate - curveYaw) * stepDt, -0.78, 0.78);

    // True directional stability on straights: damp yawRate/oscillation without forcing headingOffset back to centerline
    if (Math.abs(steerWithPull) < 0.03 && Math.abs(roadCurv) < 0.0018) {
      car.yawRate *= Math.exp(-10.5 * stepDt);
    }
  }

  // 5. Integrate Track-Space Position
  const forwardDist = car.speedMs * Math.cos(car.headingOffset) * stepDt;
  const distFrac = forwardDist / track.lengthMeters;
  car.t = wrapT(car.t + distFrac);
  if (car.totalProgress < 0) {
    car.totalProgress += distFrac;
    if (car.totalProgress >= 0) {
      car.totalProgress = car.t;
    }
  } else {
    if (prevT > 0.85 && car.t < 0.15 && car.totalProgress >= 0.45) {
      car.lap += 1;
    }
    car.totalProgress = car.lap - 1 + car.t;
  }

  const lateralMove = (car.speedMs * Math.sin(car.headingOffset) + car.lateralVel) * stepDt;
  const prevLat = car.lateralOffset;
  car.lateralOffset += lateralMove;

  // 6. Solid Pit Dividing Wall (prevents sideways clipping across wall during box zone)
  const pit = track.pitLane;
  const pitDir = pit.side === 'right' ? 1 : -1;
  const wallTStart = wrapT(pit.entryLineT + 0.005);
  const wallTEnd = wrapT(pit.exitLineT - 0.005);
  if (isInRangeT(car.t, wallTStart, wallTEnd)) {
    const wallOffset = pitDir * (track.widthMeters * 0.5 + 1.85);
    const wasTrackSide = prevLat * pitDir <= wallOffset * pitDir;
    if (wasTrackSide && car.lateralOffset * pitDir > wallOffset * pitDir - CAR_HALF_WIDTH) {
      car.lateralOffset = wallOffset - pitDir * CAR_HALF_WIDTH;
      car.lateralVel = 0;
      car.yawRate *= 0.25;
      car.headingOffset *= 0.40;
      car.speedMs *= 0.92;
    }
  }

  // 7. Solid Outer Barrier Hull (smooth glancing slide, zero clipping / zero weird bounce)
  const maxLateral = track.widthMeters * 0.5 + (car.surface === 'asphalt' ? 1.7 : 5.8);
  if (Math.abs(car.lateralOffset) > maxLateral) {
    const impactSpeed = Math.abs(car.lateralVel) + Math.abs(car.speedMs * Math.sin(car.headingOffset));
    const wallSide = Math.sign(car.lateralOffset);
    car.lateralOffset = wallSide * maxLateral;
    car.lateralVel = 0;
    car.yawRate *= 0.2;
    // Align heading smoothly along barrier if nosing into it
    if (car.headingOffset * wallSide > 0) car.headingOffset *= 0.28;
    car.speedMs *= impactSpeed > 14 ? 0.68 : impactSpeed > 6 ? 0.84 : 0.94;
    if (impactSpeed > 7) {
      const dmgAdd = clamp((impactSpeed - 6) * 0.022, 0, 0.45);
      car.frontWingDamage = Math.min(1, car.frontWingDamage + dmgAdd);
      car.steeringPull = clamp(car.steeringPull - wallSide * dmgAdd * 0.65, -1, 1);
      if (impactSpeed > 28) car.puncture = true;
    }
  }

  // 8. Progressive Tyre Wear (higher under corner load / gravel / wrong weather)
  const loadMult = 0.75 + car.cornerLoad * 1.45 + (car.surface === 'gravel' ? 2.2 : 0) + (car.surface === 'kerb' ? 0.5 : 0);
  const presMult = 1.0 / Math.max(0.85, car.teamPerf.tyrePreservation);
  if (car.speedMs > 5) {
    car.tyreWear = Math.min(1, car.tyreWear + COMPOUND_WEAR_RATE[car.compound] * loadMult * presMult * (car.speedMs / 65) * stepDt);
  }

  car.bumpIntensity = surf.bump * Math.min(1, car.speedMs / 38) + (car.puncture ? 0.35 * Math.min(1, car.speedMs / 25) : 0);
  updateGearAndRpm(car);
  return false;
}

/**
 * Strict 6-stage Pit-Lane State Machine:
 * ON_TRACK -> REQUESTED -> ENTERING -> AUTO_DRIVE_IN -> SERVICING -> AUTO_DRIVE_OUT -> ON_TRACK
 * Handles wrap-around pit lanes crossing t = 0.0 (e.g. Melbourne/Monaco/Suzuka).
 */
function handlePitLaneStateMachine(
  car: CarState,
  input: DriverInput,
  track: TrackPhysicsContext,
  dt: number
): boolean {
  const pit = track.pitLane;
  const pitDir = pit.side === 'right' ? 1 : -1;
  const pitLimitMs = pit.speedLimitKmh / 3.6;

  // Stage 1: Driver requested pit and reached manual turn-in window
  if (car.pitState === 'REQUESTED') {
    const inEntryWindow = isInRangeT(car.t, pit.entryT, pit.entryLineT);
    const steeringIntoPit = input.steer * pitDir > 0.22;
    const nearPitEdge = car.lateralOffset * pitDir > track.widthMeters * 0.32;

    if (inEntryWindow && (steeringIntoPit || nearPitEdge)) {
      car.pitState = 'ENTERING';
      const optSpeed = pit.optimalTurnInSpeedKmh ?? (pit.speedLimitKmh === 60 ? 105 : 125);
      const speedKmh = car.speedMs * 3.6;
      const speedError = Math.abs(speedKmh - optSpeed);
      // Clean entry saves up to 0.5s; sloppy/overshot entry costs up to 1.5s
      car.pitTurnInBonusSec = clamp((speedError - 15) * 0.025, -0.5, 1.5);
    }
    return false; // Manual control required to turn in!
  }

  // Stage 2: Driver entered pit window -> cross entryLineT engages auto limiter + auto-drive
  if (car.pitState === 'ENTERING') {
    if (isInRangeT(car.t, pit.entryLineT, pit.exitLineT)) {
      car.pitState = 'AUTO_DRIVE_IN';
    } else {
      return false;
    }
  }

  if (car.pitState === 'AUTO_DRIVE_IN') {
    const prevT = car.t;
    car.speedMs += (pitLimitMs - car.speedMs) * Math.min(1, 6.5 * dt);
    const targetLaneOffset = pitDir * (track.widthMeters * 0.5 + 5.2);
    car.lateralOffset += (targetLaneOffset - car.lateralOffset) * Math.min(1, 5.5 * dt);
    car.headingOffset *= Math.exp(-10 * dt);
    car.slipAngle = 0;
    car.bumpIntensity = 0;
    car.ersMode = 'BALANCED';
    car.overtakeActive = false;

    car.t = wrapT(car.t + (car.speedMs * dt) / track.lengthMeters);
    if (prevT > 0.85 && car.t < 0.15) car.lap += 1;
    car.totalProgress = car.lap - 1 + car.t;

    // Arrived at team pit box
    const distToBox = forwardDeltaT(car.t, pit.boxStopT);
    const passedBox = distToBox > 0.5 || distToBox < 0.005;
    if (passedBox) {
      car.t = pit.boxStopT;
      car.pitState = 'SERVICING';
      car.speedMs = 0;
      const crewErr = Math.random() < car.pitCrewErrorProb ? 1.2 + Math.random() * 1.8 : 0;
      const wingFix = car.frontWingDamage >= 0.25 ? 4.5 : 0;
      const bonus = track.rewardPitBonusSec ?? 0;
      car.pitTimerSec = Math.max(1.75, car.teamBaseStopSec + car.pitTurnInBonusSec + bonus + crewErr + wingFix);
    }
    return true;
  }

  // Stage 3: Stationary tyre swap (+ wing/puncture repair)
  if (car.pitState === 'SERVICING') {
    car.speedMs = 0;
    car.pitTimerSec -= dt;
    if (car.pitTimerSec <= 0) {
      car.compound = car.nextCompound;
      car.compoundGrip = COMPOUND_GRIP[car.compound];
      car.tyreWear = 0;
      car.puncture = false;
      car.frontWingDamage = 0;
      car.steeringPull = 0;
      car.overheatLevel = Math.max(0, car.overheatLevel - 0.5);
      car.pitStopsDone += 1;
      car.pitState = 'AUTO_DRIVE_OUT';
    }
    return true;
  }

  // Stage 4: Auto-drive to pit exit line -> auto release limiter
  if (car.pitState === 'AUTO_DRIVE_OUT') {
    const prevT = car.t;
    car.speedMs += (pitLimitMs - car.speedMs) * Math.min(1, 8 * dt);
    const targetLaneOffset = pitDir * (track.widthMeters * 0.5 + 5.0);
    car.lateralOffset += (targetLaneOffset - car.lateralOffset) * Math.min(1, 5 * dt);
    car.t = wrapT(car.t + (car.speedMs * dt) / track.lengthMeters);
    if (prevT > 0.85 && car.t < 0.15 && car.totalProgress >= 0.45) car.lap += 1;
    car.totalProgress = car.lap - 1 + car.t;

    const remaining = forwardDeltaT(car.t, pit.exitLineT);
    if (remaining > 0.5 || remaining < 0.005) {
      car.pitState = 'ON_TRACK';
      car.pitExitMergeTimer = 1.6;
    }
    return true;
  }

  return false;
}

/** Clean recovery reset (`R` key) facing forward on track with brief collision ghosting. */
export function resetCarToTrack(car: CarState): void {
  if (car.retired) return;
  car.lateralOffset = 0;
  car.headingOffset = 0;
  car.lateralVel = 0;
  car.slipAngle = 0;
  car.yawRate = 0;
  car.pitExitMergeTimer = 0;
  car.speedMs = Math.max(0, Math.min(car.speedMs * 0.55, 22));
  car.pitState = 'ON_TRACK';
  car.bumpIntensity = 0;
  car.ghostTimerSec = 2.6;
}
