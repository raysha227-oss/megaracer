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
  getHalfWidthAt?: (t: number) => number;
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
  assistMode?: 'EASY' | 'BALANCED' | 'SIM';
  steerSensMult?: number;  // 0.82 (1/5) .. 1.22 (5/5), live [ / ] tuning
  maxBarrierOffset?: number; // exact distance from centerline to visible barrier wall
  rewardPitBonusSec?: number; // earned from engineer targets
}

const MAX_SPEED_MS = 96.5; // ~347 km/h
const WHEELBASE_M = 3.4;
const CAR_HALF_WIDTH = 0.95;

export function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

function smoothstep(x: number): number {
  const c = clamp(x, 0, 1);
  return c * c * (3 - 2 * c);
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
 * - Real 2026 F1 traction circle + speed-scaled Anti-Ackermann steering geometry
 * - Smooth progressive slip ramp (zero binary snap/jolt cliff!)
 * - Full per-component damage (FW L/R, RW, sidepods L/R, floor, 4-corner suspension, flat spot, tyre temp)
 * - 1:1 dynamic track width & solid outer barriers + strict manual pit entry
 */
export function stepCarPhysics(
  car: CarState,
  input: DriverInput,
  track: TrackPhysicsContext,
  dt: number
): boolean {
  const clampedDt = Math.min(Math.max(dt, 0), 0.05);
  const substeps = clampedDt > 0.022 ? Math.ceil(clampedDt / 0.0167) : 1;
  const subDt = clampedDt / substeps;

  // Toggle Pit Request ONCE per frame (never per substep — fixes ON->OFF double-toggle at <45 FPS!)
  if (!car.retired && input.togglePit) {
    if (car.pitState === 'ON_TRACK') car.pitState = 'REQUESTED';
    else if (car.pitState === 'REQUESTED') car.pitState = 'ON_TRACK';
  }

  let inPit = false;
  for (let s = 0; s < substeps; s++) {
    inPit = stepCarPhysicsSingle(car, input, track, subDt) || inPit;
  }
  return inPit;
}

function getTrackHalfW(track: TrackPhysicsContext, t: number): number {
  return track.getHalfWidthAt ? track.getHalfWidthAt(t) : track.widthMeters * 0.5;
}

function stepCarPhysicsSingle(
  car: CarState,
  input: DriverInput,
  track: TrackPhysicsContext,
  stepDt: number
): boolean {
  if (car.ghostTimerSec > 0) car.ghostTimerSec = Math.max(0, car.ghostTimerSec - stepDt);
  if (car.missedPitEntryTimer > 0) car.missedPitEntryTimer = Math.max(0, car.missedPitEntryTimer - stepDt);

  if (car.retired) {
    car.speedMs *= Math.exp(-3.0 * stepDt);
    car.lateralVel *= Math.exp(-8 * stepDt);
    car.overtakeActive = false;
    car.bumpIntensity = 0;
    updateGearAndRpm(car);
    return false;
  }

  // Strict 6-stage pit-lane automation takes over inside pit lane
  if (handlePitLaneStateMachine(car, input, track, stepDt)) {
    updateGearAndRpm(car);
    return true;
  }

  const prevT = car.t;
  const halfW = getTrackHalfW(track, car.t);

  // 1. Surface, Weather, Component Damage & Team Cornering Grip Evaluation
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

  // Tyre temperature operating window (optimal 92..108 C)
  const targetTemp = 76 + car.cornerLoad * 32 + (car.surface === 'kerb' ? 6 : 0) + (track.weather === 'WET' ? -14 : 0) + car.tyreFlatSpot * 18;
  car.tyreTempC += (clamp(targetTemp, 62, 134) - car.tyreTempC) * Math.min(1, 0.25 * stepDt);
  const tempPenalty = car.tyreTempC < 78 ? 0.93 : car.tyreTempC > 118 ? 0.91 : 1.0;

  // Researched 2026 team low/mid/high-speed cornering rating (silent)
  const cornerTrait =
    speedKmh < 120
      ? car.teamPerf.lowSpeedCorner
      : speedKmh < 210
        ? car.teamPerf.midSpeedCorner
        : car.teamPerf.highSpeedCorner;

  // Smoothly blend laterally onto main track after pit exit (zero instant teleport!)
  if (car.pitExitMergeTimer > 0) {
    car.pitExitMergeTimer = Math.max(0, car.pitExitMergeTimer - stepDt);
    const pitDir = track.pitLane.side === 'right' ? 1 : -1;
    const mergeTarget = pitDir * (halfW * 0.44);
    car.lateralOffset += (mergeTarget - car.lateralOffset) * Math.min(1, 2.2 * stepDt);
  }

  const assist = track.assistMode ?? 'SIM';
  // True physical 2026 F1 mechanical + v^2 aero downforce grip + Traction Circle:
  // BALANCED & SIM both share 100% honest cornering speeds (NO fake numbing rails!)
  const gripAssist = assist === 'EASY' ? 1.03 : 1.00;
  const spinAssist = assist === 'EASY' ? 0.22 : assist === 'BALANCED' ? 0.56 : 0.88;
  const steerPow = assist === 'EASY' ? 1.05 : assist === 'BALANCED' ? 1.08 : 1.14;

  // Derive combined front wing damage & per-component aero/mechanical penalties
  car.frontWingDamage = Math.max(car.frontWingDamageL, car.frontWingDamageR, (car.frontWingDamageL + car.frontWingDamageR) * 0.65);
  const suspAvg = (car.suspensionDamage[0] + car.suspensionDamage[1] + car.suspensionDamage[2] + car.suspensionDamage[3]) * 0.25;
  const sidepodDmg = Math.max(car.sidepodDamageL, car.sidepodDamageR);
  const wingPenalty = 1.0 - car.frontWingDamage * (assist === 'EASY' ? 0.14 : 0.24);
  const floorPenalty = 1.0 - car.floorDamage * 0.22 * speedRatio;
  const rearWingPenalty = 1.0 - car.rearWingDamage * 0.20 * speedRatio;
  const suspPenalty = 1.0 - suspAvg * 0.24;
  const flatSpotPenalty = 1.0 - car.tyreFlatSpot * 0.10;
  const puncturePenalty = car.puncture ? 0.52 : 1.0;

  const tyreGrip = car.compoundGrip * (1.0 - 0.30 * car.tyreWear) * weatherMatch * tempPenalty * flatSpotPenalty;
  const aeroLat = 34.0 * speedRatio * speedRatio * floorPenalty * wingPenalty * (0.65 + 0.35 * rearWingPenalty);
  const baseLatAccel = 13.5 + aeroLat;

  // Subtle real F1 Anti-Ackermann efficiency curve:
  // Outside tyre carries heavy aero load at high speed -> negative Ackermann keeps it at optimal slip angle (+2.5% peak high-speed bite)
  const antiAckGain = 1.0 + (speedRatio > 0.35 ? 0.025 * smoothstep((speedRatio - 0.35) / 0.45) : -0.01 * (1 - speedRatio / 0.35));

  const roadCurv = track.roadCurvature ?? 0;
  const absCurv = Math.abs(roadCurv);
  const steerSens = track.steerSensMult ?? 1.0;

  // Invisible geometric racing-line grip differential (ZERO painted line on asphalt!):
  // In corners, the natural rubbered apex band has +4.5% bite; drifting wide onto dirty outside marbles costs -5%.
  let lineGripMult = 1.0;
  if (car.surface === 'asphalt' && absCurv > 0.008) {
    const curvSign = Math.sign(roadCurv);
    const idealApexLat = curvSign * halfW * 0.66;
    const distFromApex = Math.abs(car.lateralOffset - idealApexLat);
    if (distFromApex < halfW * 0.50) {
      lineGripMult = 1.045 - (distFromApex / (halfW * 0.50)) * 0.045;
    } else if (car.lateralOffset * curvSign < -halfW * 0.28) {
      const marbleDepth = clamp((-car.lateralOffset * curvSign - halfW * 0.28) / Math.max(1.5, halfW * 0.72), 0, 1);
      lineGripMult = 1.0 - marbleDepth * 0.05;
    }
  }

  // Dynamic out-in-out trajectory radius bonus: cutting across the apex (moving toward/away from inside kerb) opens effective radius!
  const lineCrossGain =
    absCurv > 0.008 && car.speedMs > 14
      ? clamp((Math.abs(car.lateralVel) + Math.abs(car.speedMs * Math.sin(car.headingOffset))) * 0.018, 0, 0.085)
      : 0;
  const effLineBonus = 1.0 + (car.surface === 'asphalt' ? lineCrossGain : 0);

  // Mid-corner lift-to-rotate weight transfer: lifting off W shifts load onto the front axle (+8% bite)
  const liftToRotate = input.throttle < 0.28 && car.cornerLoad > 0.22 && car.surface === 'asphalt'
    ? 1.0 + (0.28 - input.throttle) * 0.28
    : 1.0;

  const availableGrip =
    surf.grip *
    tyreGrip *
    track.weatherGripMult *
    cornerTrait *
    suspPenalty *
    puncturePenalty *
    gripAssist *
    antiAckGain *
    lineGripMult *
    effLineBonus *
    liftToRotate;
  const maxLatAccel = baseLatAccel * availableGrip;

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

  // Sidepod damage reduces radiator cooling -> faster overheat!
  const coolingPenalty = 1.0 + sidepodDmg * 1.45;
  if (car.overtakeActive || (sidepodDmg > 0.45 && input.throttle > 0.85)) {
    car.overheatLevel = Math.min(1, car.overheatLevel + 0.032 * coolingPenalty * stepDt);
  } else {
    car.overheatLevel = Math.max(0, car.overheatLevel - (0.022 / coolingPenalty) * stepDt);
  }
  const overheatCut = car.overheatLevel > 0.85 ? 0.85 : 1.0;

  // 3. Longitudinal Acceleration, Non-Linear Throttle Torque, Lift-Off Engine Braking & Drag
  const tcAssist = car.tcAbsLevel === 'HIGH' ? 1.12 : car.tcAbsLevel === 'LOW' ? 1.04 : 0.96;
  const dmgDragMult = 1.0 + sidepodDmg * 0.14 + car.rearWingDamage * 0.08 + car.frontWingDamage * 0.06;
  const effectiveStraightCap = MAX_SPEED_MS * (0.94 + (car.teamPerf.straightLine - 0.90) * 0.58) * (1 + track.slipstreamBonus * 0.65 + (car.overtakeActive ? 0.05 : 0));
  const finalMaxMs = Math.min(
    track.speedCapMs ?? 120,
    car.puncture ? 48 : (effectiveStraightCap * overheatCut) / (1 + sidepodDmg * 0.06)
  );

  // Expressive non-linear throttle pedal map: feathering 50-70% feels noticeably gentler & smoother than mashing 100%!
  const effThrottle = Math.pow(clamp(input.throttle, 0, 1), 1.28);
  const lowGearTorque = car.gear <= 3 ? 1.10 : 1.0;
  const baseAccel = (19.6 * lowGearTorque * (1 - 0.45 * speedRatio) * (0.92 + (car.teamPerf.straightLine - 0.9) * 0.6) + ersPowerBoost * 4.5) * overheatCut;
  const brakeBiasScale = 1.0 - Math.abs(car.brakeBiasPct - 56) * 0.012;
  const brakeDecel = (23.0 + 26.5 * speedRatio * speedRatio) * Math.min(1.35, availableGrip) * brakeBiasScale * (car.tcAbsLevel === 'HIGH' ? 1.06 : 1.0);
  const aeroDrag = 0.00044 * dmgDragMult * (1 - track.slipstreamBonus) * car.speedMs * car.speedMs;
  // Real F1 lift-off engine braking / MGU-K regeneration drag when off throttle
  const engineBrake = car.speedMs > 4 ? (1 - input.throttle) * (2.6 + 4.8 * (car.rpmNorm * 0.6 + speedRatio * 0.4)) : 0;

  // Heavy braking lockup flat-spot damage (if ABS OFF/LOW while turning hard)
  if (car.surface === 'asphalt' && input.brake > 0.88 && car.cornerLoad > 0.52 && car.speedMs > 28 && car.tcAbsLevel !== 'HIGH') {
    car.tyreFlatSpot = Math.min(1, car.tyreFlatSpot + 0.09 * stepDt);
  }

  // Gravel / Grass / Sand quadratic drag (bogs car down instead of ice-skating)
  const surfaceDrag = surf.drag * 0.026 * car.speedMs * car.speedMs;
  const bogPenalty = surf.sinkFactor && speedKmh < 35 ? 1 - surf.sinkFactor * 0.5 : 1.0;

  const accel = effThrottle * baseAccel * bogPenalty - input.brake * brakeDecel - engineBrake - aeroDrag - surfaceDrag;
  car.speedMs = clamp(car.speedMs + accel * stepDt, 0, finalMaxMs);

  // 4. Crisp GoRaceF1-Inspired Left/Right Steering + Anti-Ackermann + Persistent Heading
  const wingPull = (car.frontWingDamageR - car.frontWingDamageL) * 0.25;
  const suspPull = ((car.suspensionDamage[1] + car.suspensionDamage[3]) - (car.suspensionDamage[0] + car.suspensionDamage[2])) * 0.14;
  const totalPull = clamp(car.steeringPull + wingPull + suspPull, -1, 1);
  const steerWithPull = clamp(input.steer * steerSens + totalPull * 0.075, -1, 1);
  const shapedSteer = Math.sign(steerWithPull) * Math.pow(Math.abs(steerWithPull), steerPow);
  const surfaceSteerAuth = car.surface === 'gravel' ? 0.48 : car.surface === 'sand' ? 0.52 : car.surface === 'grass' ? 0.62 : 1.0;

  // Refined speed-sensitive F1 rack: 25° low-speed hairpin lock -> 4.8° surgical high-speed line placement (no mush!)
  const maxFrontAngle = Math.max(0.084, 0.44 - 0.355 * Math.pow(speedRatio, 0.56)) * surfaceSteerAuth;
  // Average bicycle angle weighted by loaded outside tyre (Anti-Ackermann shifts outside ~14% sharper at speed)
  const antiAck = 0.02 + 0.14 * speedRatio;
  const effOutsideScale = 1 + antiAck * 0.18 * speedRatio;
  const frontWheelAngle = shapedSteer * maxFrontAngle * effOutsideScale;
  car.steerApplied = shapedSteer;

  // Cockpit steering wheel strictly clamped ±90 deg max either side (180 deg lock-to-lock)!
  const targetWheelDeg = clamp(input.steer * 90, -90, 90);
  car.wheelAngleDeg += (targetWheelDeg - car.wheelAngleDeg) * Math.min(1, 15 * stepDt);

  const absSpeed = Math.max(0.1, car.speedMs);

  if (car.speedMs < 0.8) {
    car.yawRate = 0;
    car.slipAngle *= Math.exp(-12 * stepDt);
    car.lateralVel *= Math.exp(-14 * stepDt);
    car.cornerLoad *= Math.exp(-10 * stepDt);
  } else {
    // Expressive traction-circle budget: mashing 100% throttle in low gears while turning noticeably eats lateral grip!
    const lowGearSpinMult = car.gear <= 3 ? 1.25 : 1.0;
    const longDemand = clamp(input.brake * 0.84 + effThrottle * 0.54 * lowGearSpinMult * (1 - speedRatio * 0.40), 0, 0.94);
    const latCircleScale = Math.sqrt(Math.max(0.24, 1 - 0.60 * longDemand * longDemand));
    const effectiveMaxLat = maxLatAccel * latCircleScale;

    const rawYawRate = (car.speedMs / WHEELBASE_M) * Math.tan(frontWheelAngle);
    const desiredLatAccel = car.speedMs * Math.abs(rawYawRate);
    const gripYawCap = (effectiveMaxLat * tcAssist) / Math.max(8, absSpeed);
    const yawLimit = Math.min(gripYawCap, 1.48);
    // Smooth soft-knee saturation prevents abrupt snap when passing limit
    const rawRatio = Math.abs(rawYawRate) / Math.max(0.05, yawLimit);
    const targetYawRate = Math.sign(rawYawRate) * yawLimit * Math.tanh(rawRatio * 0.98) / Math.max(0.75, Math.tanh(0.98));
    const clampedTargetYaw = clamp(targetYawRate, -yawLimit, yawLimit);

    car.cornerLoad = clamp(Math.max(desiredLatAccel, car.speedMs * Math.abs(car.yawRate)) / Math.max(10, effectiveMaxLat), 0, 1);

    // Crisp GoRaceF1-style front-end turn-in bite on asphalt (no sluggish steering lag!)
    const tyreResp = car.surface === 'asphalt' || car.surface === 'kerb'
      ? (assist === 'EASY' ? 12.6 : assist === 'BALANCED' ? 12.0 : 11.4)
      : 4.8;
    car.yawRate += (clampedTargetYaw - car.yawRate) * (1 - Math.exp(-tyreResp * stepDt));

    // Smooth continuous slip ramp past traction limit (clear rear step-out under full throttle in low gears!)
    const isDryAsphalt = (car.surface === 'asphalt' || car.surface === 'painted') && track.weather === 'DRY';
    const slipThreshold = effectiveMaxLat * tcAssist * (isDryAsphalt ? 0.82 : 0.74);
    const rawExcess = (desiredLatAccel - slipThreshold) / Math.max(12, effectiveMaxLat);
    const smoothExcess = smoothstep(rawExcess * 1.35) * Math.max(0, rawExcess);
    const aeroStableDamp = (isDryAsphalt ? 12.5 : 8.0) + speedRatio * speedRatio * 4.8;

    if (smoothExcess > 0.0005 && (Math.abs(frontWheelAngle) > 0.014 || Math.abs(car.yawRate) > 0.05)) {
      const spinScale = (car.tcAbsLevel === 'HIGH' ? 0.14 : car.tcAbsLevel === 'LOW' ? 0.44 : 0.88) * spinAssist;
      const slideDir = Math.sign(frontWheelAngle || car.yawRate);
      // Rear wing damage & full throttle in low gear amplify tail-happy oversteer!
      const rwBias = car.rearWingDamage * 0.65 * speedRatio;
      const rearOversteerFactor = Math.max(0.10, effThrottle * (car.gear <= 3 ? 1.05 : 0.82) - input.brake * 0.34 + surf.spinRisk * 0.42 + rwBias);
      car.slipAngle = clamp(car.slipAngle + slideDir * smoothExcess * rearOversteerFactor * spinScale * 0.28 * stepDt, -0.25, 0.25);
      car.lateralVel = clamp(car.lateralVel + slideDir * smoothExcess * 1.95 * (0.45 + spinScale * 0.55) * stepDt, -3.9, 3.9);
    } else {
      car.slipAngle *= Math.exp(-aeroStableDamp * stepDt);
      car.lateralVel *= Math.exp(-(aeroStableDamp + 1.5) * stepDt);
    }

    // Pure Newtonian Frenet relative heading rate — heading PERSISTS when A/D is released!
    const vForward = car.speedMs * Math.cos(car.headingOffset);
    const curveYaw = roadCurv * vForward;
    car.headingOffset = clamp(car.headingOffset + (car.yawRate - curveYaw) * stepDt, -0.82, 0.82);
  }

  // Gentle floor/suspension wear from aggressive high-speed kerb riding
  if (car.surface === 'kerb' && car.speedMs > 42 && Math.abs(car.lateralOffset) > halfW + 0.55) {
    car.floorDamage = Math.min(1, car.floorDamage + 0.018 * stepDt);
    const kSide = car.lateralOffset >= 0 ? 1 : 0;
    car.suspensionDamage[kSide] = Math.min(1, car.suspensionDamage[kSide] + 0.010 * stepDt);
  }

  // 5. Integrate Track-Space Position with EXACT Curved-Track Arc-Length Metric!
  // Right turn (roadCurv > 0): hugging inside right kerb (lateralOffset > 0) travels a SHORTER arc (arcScale < 1)!
  const forwardDist = car.speedMs * Math.cos(car.headingOffset) * stepDt;
  const arcScale = clamp(1 - roadCurv * car.lateralOffset, 0.72, 1.32);
  const distFrac = forwardDist / (track.lengthMeters * arcScale);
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

  // 6. Solid Pit Dividing Wall — strictly starts AFTER entryLineT (zero snag in entry spur!)
  const pit = track.pitLane;
  const pitDir = pit.side === 'right' ? 1 : -1;
  const wallTStart = wrapT(pit.entryLineT + 0.008);
  const wallTEnd = wrapT(pit.exitLineT - 0.006);
  if (isInRangeT(car.t, wallTStart, wallTEnd)) {
    const newHW = getTrackHalfW(track, car.t);
    const wallOffset = pitDir * (newHW + 2.05);
    const wasTrackSide = prevLat * pitDir <= wallOffset * pitDir;
    if (wasTrackSide && car.lateralOffset * pitDir > wallOffset * pitDir - CAR_HALF_WIDTH) {
      car.lateralOffset = wallOffset - pitDir * CAR_HALF_WIDTH;
      car.lateralVel = 0;
      car.yawRate *= 0.25;
      car.headingOffset *= 0.40;
      car.speedMs *= 0.90;
    }
  }

  // 7. Solid Outer Barrier Hull (matches dynamic 1:1 visible barriers; zero clipping!)
  const currHW = getTrackHalfW(track, car.t);
  const inPitOpening = isInRangeT(car.t, pit.entryT, pit.exitLineT) && Math.sign(car.lateralOffset) === pitDir;
  const fallbackMax = currHW + (inPitOpening ? 8.2 : car.surface === 'asphalt' ? 1.55 : 5.8);
  const maxLateral = (!inPitOpening && track.maxBarrierOffset !== undefined)
    ? track.maxBarrierOffset - CAR_HALF_WIDTH
    : fallbackMax;

  if (Math.abs(car.lateralOffset) > maxLateral) {
    const impactSpeed = Math.abs(car.lateralVel) + Math.abs(car.speedMs * Math.sin(car.headingOffset));
    const wallSide = Math.sign(car.lateralOffset); // +1 right, -1 left
    car.lateralOffset = wallSide * maxLateral;
    car.lateralVel = 0;
    car.yawRate *= 0.2;
    if (car.headingOffset * wallSide > 0) car.headingOffset *= 0.28;
    const hardScrub = assist === 'EASY' ? 0.88 : impactSpeed > 14 ? 0.68 : 0.84;
    car.speedMs *= impactSpeed > 6 ? hardScrub : 0.95;

    // Proportional directional F1 component damage!
    if (impactSpeed > (assist === 'EASY' ? 12 : 6.5)) {
      const dmgAdd = clamp((impactSpeed - 5.5) * (assist === 'EASY' ? 0.011 : 0.024), 0, 0.48);
      if (wallSide < 0) {
        car.frontWingDamageL = Math.min(1, car.frontWingDamageL + dmgAdd * 0.9);
        car.sidepodDamageL = Math.min(1, car.sidepodDamageL + dmgAdd * 0.65);
        car.suspensionDamage[0] = Math.min(1, car.suspensionDamage[0] + dmgAdd * 0.80);
        car.suspensionDamage[2] = Math.min(1, car.suspensionDamage[2] + dmgAdd * 0.35);
      } else {
        car.frontWingDamageR = Math.min(1, car.frontWingDamageR + dmgAdd * 0.9);
        car.sidepodDamageR = Math.min(1, car.sidepodDamageR + dmgAdd * 0.65);
        car.suspensionDamage[1] = Math.min(1, car.suspensionDamage[1] + dmgAdd * 0.80);
        car.suspensionDamage[3] = Math.min(1, car.suspensionDamage[3] + dmgAdd * 0.35);
      }
      car.floorDamage = Math.min(1, car.floorDamage + dmgAdd * 0.30);
      car.steeringPull = clamp(car.steeringPull - wallSide * dmgAdd * (assist === 'EASY' ? 0.25 : 0.65), -1, 1);

      if (impactSpeed > 26 && assist !== 'EASY') car.puncture = true;
      const maxSusp = Math.max(car.suspensionDamage[0], car.suspensionDamage[1], car.suspensionDamage[2], car.suspensionDamage[3]);
      if (maxSusp >= 0.94 && assist !== 'EASY') {
        car.retired = true;
        car.breakdownLabel = 'SUSPENSION FAILURE';
      }
    }
  }

  // 8. Progressive Tyre Wear (higher under corner load / flat spot / gravel / wrong weather)
  const loadMult = 0.75 + car.cornerLoad * 1.45 + (car.surface === 'gravel' ? 2.2 : 0) + (car.surface === 'kerb' ? 0.5 : 0) + car.tyreFlatSpot * 0.9;
  const presMult = 1.0 / Math.max(0.85, car.teamPerf.tyrePreservation);
  if (car.speedMs > 5) {
    car.tyreWear = Math.min(1, car.tyreWear + COMPOUND_WEAR_RATE[car.compound] * loadMult * presMult * (car.speedMs / 65) * stepDt);
  }

  const flatSpotRumble = car.tyreFlatSpot > 0.1 ? car.tyreFlatSpot * 0.32 * Math.sin(car.t * 2800) * Math.min(1, car.speedMs / 35) : 0;
  car.bumpIntensity = surf.bump * Math.min(1, car.speedMs / 38) + Math.abs(flatSpotRumble) + (car.puncture ? 0.35 * Math.min(1, car.speedMs / 25) : 0) + suspAvg * 0.25 * Math.min(1, car.speedMs / 35);
  updateGearAndRpm(car);
  return false;
}

/**
 * Strict 6-stage Pit-Lane State Machine:
 * ON_TRACK -> REQUESTED -> ENTERING -> AUTO_DRIVE_IN -> SERVICING -> AUTO_DRIVE_OUT -> ON_TRACK
 * Requires genuine manual steering turn-in inside entry window (NO wall snag, NO auto-turn-in!).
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
  const halfW = getTrackHalfW(track, car.t);

  // Stage 1: Driver requested pit -> MUST manually steer right/left into the open pit entry spur!
  if (car.pitState === 'REQUESTED') {
    const inEntryWindow = isInRangeT(car.t, wrapT(pit.entryT - 0.008), pit.entryLineT);
    const steeringIntoPit = input.steer * pitDir > 0.18;
    const nearPitEdge = car.lateralOffset * pitDir > halfW * 0.56;

    if (inEntryWindow && steeringIntoPit && nearPitEdge) {
      car.pitState = 'ENTERING';
      const optSpeed = pit.optimalTurnInSpeedKmh ?? (pit.speedLimitKmh === 60 ? 105 : 125);
      const speedKmh = car.speedMs * 3.6;
      const speedError = Math.abs(speedKmh - optSpeed);
      car.pitTurnInBonusSec = clamp((speedError - 15) * 0.025, -0.5, 1.5);
    } else if (isInRangeT(car.t, wrapT(pit.entryLineT + 0.006), wrapT(pit.entryLineT + 0.026)) && car.lateralOffset * pitDir < halfW + 1.4) {
      // Driver stayed on track past pit-entry line -> graceful cancel + reminder instead of barrier snag!
      car.pitState = 'ON_TRACK';
      car.missedPitEntryTimer = 3.5;
    }
    return false;
  }

  // Stage 2: Smooth manual entry through open spur until crossing speed-limit line -> engage auto-limiter!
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
    const targetLaneOffset = pitDir * (halfW + 5.6);
    car.lateralOffset += (targetLaneOffset - car.lateralOffset) * Math.min(1, 5.5 * dt);
    car.headingOffset *= Math.exp(-10 * dt);
    car.slipAngle = 0;
    car.bumpIntensity = 0;
    car.ersMode = 'BALANCED';
    car.overtakeActive = false;

    car.t = wrapT(car.t + (car.speedMs * dt) / track.lengthMeters);
    if (prevT > 0.85 && car.t < 0.15) car.lap += 1;
    car.totalProgress = car.lap - 1 + car.t;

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

  // Stage 3: Stationary tyre swap (+ wing/puncture repair + partial sidepod/floor check)
  if (car.pitState === 'SERVICING') {
    car.speedMs = 0;
    car.pitTimerSec -= dt;
    if (car.pitTimerSec <= 0) {
      car.compound = car.nextCompound;
      car.compoundGrip = COMPOUND_GRIP[car.compound];
      car.tyreWear = 0;
      car.tyreFlatSpot = 0;
      car.tyreTempC = 88;
      car.puncture = false;
      car.frontWingDamage = 0;
      car.frontWingDamageL = 0;
      car.frontWingDamageR = 0;
      car.sidepodDamageL *= 0.55;
      car.sidepodDamageR *= 0.55;
      car.floorDamage *= 0.55;
      car.steeringPull = 0;
      car.overheatLevel = Math.max(0, car.overheatLevel - 0.55);
      car.pitStopsDone += 1;
      car.pitState = 'AUTO_DRIVE_OUT';
    }
    return true;
  }

  // Stage 4: Auto-drive to pit exit line -> auto release limiter
  if (car.pitState === 'AUTO_DRIVE_OUT') {
    const prevT = car.t;
    car.speedMs += (pitLimitMs - car.speedMs) * Math.min(1, 8 * dt);
    const targetLaneOffset = pitDir * (halfW + 5.2);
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
