import type { TyreCompound } from '../car/carRig2026';

export type SurfaceType = 'asphalt' | 'kerb' | 'grass' | 'gravel' | 'painted' | 'sand';
export type PitState = 'ON_TRACK' | 'REQUESTED' | 'ENTERING' | 'AUTO_DRIVE_IN' | 'SERVICING' | 'AUTO_DRIVE_OUT';
export type ErsSetting = 'HARVEST' | 'BALANCED' | 'DEPLOY';
export type TcAbsLevel = 'OFF' | 'LOW' | 'HIGH';

export interface DriverInput {
  throttle: number; // 0..1 (W / Up / LMB hold)
  brake: number;    // 0..1 (S / Down / RMB hold)
  steer: number;    // -1..1 (A/D, Arrows, or Mouse X)
  deploy: boolean;  // Space / E (Manual Override / Push)
  togglePit: boolean; // P (Request / Cancel Box)
}

export interface SurfacePhysics {
  grip: number;
  drag: number;
  bump: number;
  spinRisk: number;
  sinkFactor?: number;
}

export const SURFACE_PRESETS: Record<SurfaceType, SurfacePhysics> = {
  asphalt: { grip: 1.00, drag: 0.00, bump: 0.015, spinRisk: 0.05 },
  kerb:    { grip: 0.88, drag: 0.02, bump: 0.34, spinRisk: 0.24 },
  grass:   { grip: 0.42, drag: 0.30, bump: 0.24, spinRisk: 0.72 },
  gravel:  { grip: 0.32, drag: 0.88, bump: 0.62, spinRisk: 0.35, sinkFactor: 0.72 },
  painted: { grip: 0.85, drag: 0.05, bump: 0.04, spinRisk: 0.14 },
  sand:    { grip: 0.36, drag: 0.76, bump: 0.44, spinRisk: 0.42, sinkFactor: 0.56 },
};

export const COMPOUND_GRIP: Record<TyreCompound, number> = {
  SOFT: 1.08,
  MEDIUM: 1.00,
  HARD: 0.94,
  INTER: 0.88,
  WET: 0.82,
};

export const COMPOUND_WEAR_RATE: Record<TyreCompound, number> = {
  SOFT: 0.0068,
  MEDIUM: 0.0044,
  HARD: 0.0028,
  INTER: 0.0040,
  WET: 0.0032,
};

export interface TeamPerfTraits {
  highSpeedCorner: number;
  midSpeedCorner: number;
  lowSpeedCorner: number;
  straightLine: number;
  tyrePreservation: number;
}

export interface CarState {
  // Track-relative coordinates (Frenet frame)
  t: number;             // 0..1 progress along circuit spline
  lateralOffset: number; // meters from centerline (-left, +right)
  headingOffset: number; // radians relative to track tangent
  speedMs: number;       // forward speed in m/s (1 m/s = 3.6 km/h)
  lateralVel: number;    // m/s sideways slide
  slipAngle: number;     // radians (visual rear-end step-out)
  yawRate: number;       // rad/s rotational velocity around vertical axis
  wheelAngleDeg: number; // -180..+180 for cockpit steering wheel
  steerApplied: number;  // -1..1 last effective steering input

  // Tyres, ERS & Powertrain
  compound: TyreCompound;
  nextCompound: TyreCompound;
  tyreWear: number;      // 0 (fresh) .. 1 (dead)
  compoundGrip: number;
  ersCharge: number;     // 0..100 (%)
  ersSetting: ErsSetting;
  ersMode: 'HARVEST' | 'BALANCED' | 'DEPLOY';
  overtakeActive: boolean;
  brakeBiasPct: number;
  tcAbsLevel: TcAbsLevel;
  gear: number;
  rpmNorm: number;
  surface: SurfaceType;
  bumpIntensity: number; // 0..1 for camera/wheel vibration
  cornerLoad: number;    // 0..1 current lateral load factor

  // Damage, Breakdowns & Recovery
  frontWingDamage: number; // 0..1 combined front wing damage
  frontWingDamageL: number; // 0..1 left wing/endplate
  frontWingDamageR: number; // 0..1 right wing/endplate
  rearWingDamage: number;  // 0..1 rear wing / DRS damage
  sidepodDamageL: number;  // 0..1 left sidepod & radiator
  sidepodDamageR: number;  // 0..1 right sidepod & radiator
  floorDamage: number;     // 0..1 Venturi floor / diffuser
  suspensionDamage: [number, number, number, number]; // [FL, FR, RL, RR] 0..1
  tyreFlatSpot: number;    // 0..1 flat-spot vibration & grip loss
  tyreTempC: number;       // 60..135 C operating window ~95-108 C
  steeringPull: number;    // -1..1
  puncture: boolean;
  overheatLevel: number;   // 0..1
  breakdownLabel: string | null;
  retired: boolean;
  ghostTimerSec: number;   // > 0 grants brief collision ghosting after reset

  // Pit State Machine
  pitState: PitState;
  pitTimerSec: number;
  pitTurnInBonusSec: number; // -0.5s (clean) to +1.5s (sloppy)
  teamBaseStopSec: number;
  pitCrewErrorProb: number;
  pitStopsDone: number;
  pitExitMergeTimer: number; // > 0 smoothly blends laterally out of pit exit
  missedPitEntryTimer: number; // > 0 informs driver they stayed out past entry line

  // Progress & Race Stats
  lap: number;
  totalProgress: number; // continuous lap + t progress
  lapTimeSec: number;
  currentSectorIdx: 0 | 1 | 2;
  sectorStartSec: number;
  sectorTimesSec: [number | null, number | null, number | null];
  bestLapSec: number | null;
  lapInvalidated: boolean;
  trackLimitWarnings: number;
  timePenaltySec: number;
  lastLimitFlagT: number;

  // Team Performance (silent)
  teamPerf: TeamPerfTraits;
}

export function createInitialCarState(opts: {
  t: number;
  lateralOffset: number;
  compound: TyreCompound;
  teamBaseStopSec: number;
  pitCrewErrorProb: number;
  teamPerf: TeamPerfTraits;
}): CarState {
  return {
    t: opts.t,
    lateralOffset: opts.lateralOffset,
    headingOffset: 0,
    speedMs: 0,
    lateralVel: 0,
    slipAngle: 0,
    yawRate: 0,
    wheelAngleDeg: 0,
    steerApplied: 0,
    compound: opts.compound,
    nextCompound: opts.compound === 'SOFT' ? 'MEDIUM' : 'SOFT',
    tyreWear: 0,
    compoundGrip: COMPOUND_GRIP[opts.compound],
    ersCharge: 90,
    ersSetting: 'BALANCED',
    ersMode: 'BALANCED',
    overtakeActive: false,
    brakeBiasPct: 56,
    tcAbsLevel: 'LOW',
    gear: 1,
    rpmNorm: 0.16,
    surface: 'asphalt',
    bumpIntensity: 0,
    cornerLoad: 0,
    frontWingDamage: 0,
    frontWingDamageL: 0,
    frontWingDamageR: 0,
    rearWingDamage: 0,
    sidepodDamageL: 0,
    sidepodDamageR: 0,
    floorDamage: 0,
    suspensionDamage: [0, 0, 0, 0],
    tyreFlatSpot: 0,
    tyreTempC: 92,
    steeringPull: 0,
    puncture: false,
    overheatLevel: 0,
    breakdownLabel: null,
    retired: false,
    ghostTimerSec: 0,
    pitState: 'ON_TRACK',
    pitTimerSec: 0,
    pitTurnInBonusSec: 0,
    teamBaseStopSec: opts.teamBaseStopSec,
    pitCrewErrorProb: opts.pitCrewErrorProb,
    pitStopsDone: 0,
    pitExitMergeTimer: 0,
    missedPitEntryTimer: 0,
    lap: 1,
    totalProgress: opts.t,
    lapTimeSec: 0,
    currentSectorIdx: 0,
    sectorStartSec: 0,
    sectorTimesSec: [null, null, null],
    bestLapSec: null,
    lapInvalidated: false,
    trackLimitWarnings: 0,
    timePenaltySec: 0,
    lastLimitFlagT: -1,
    teamPerf: opts.teamPerf,
  };
}
