import type { TyreCompound } from '../car/carRig2026';

export type SurfaceType = 'asphalt' | 'kerb' | 'grass' | 'gravel' | 'painted' | 'sand';
export type PitState =
  | 'ON_TRACK'
  | 'REQUESTED'
  | 'ENTERING'
  | 'FAST_LANE'
  | 'BOX_TURN_IN'
  | 'SERVICING'
  | 'BOX_RELEASE'
  | 'PIT_EXIT_DRIVE'
  | 'PIT_EXIT_TUNNEL';
export type PitTurnInQuality = 'NONE' | 'OPTIMAL' | 'EARLY' | 'LATE' | 'MISSED';
export type ErsSetting = 'HARVEST' | 'BALANCED' | 'DEPLOY';
export type TcAbsLevel = 'OFF' | 'LOW' | 'HIGH';

export interface DriverInput {
  throttle: number; // 0..1 (W / Up / LMB hold)
  brake: number;    // 0..1 (S / Down / RMB hold)
  steer: number;    // -1..1 (A/D, Arrows, or Mouse X)
  deploy: boolean;  // Space (Overtake / ERS Deploy push)
  togglePit: boolean; // P (Request / Cancel Box / Pit Turn-In)
  toggleDrs?: boolean; // Legacy toggle for automated tests
  closeDrs?: boolean; // F (Manual Active Aero close — auto-opens in SM zones)
  clutch?: boolean;    // Shift (Standing-start launch clutch)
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
  kerb:    { grip: 0.93, drag: 0.02, bump: 0.34, spinRisk: 0.22 },
  grass:   { grip: 0.42, drag: 0.34, bump: 0.24, spinRisk: 0.70 },
  gravel:  { grip: 0.33, drag: 0.88, bump: 0.62, spinRisk: 0.35, sinkFactor: 0.72 },
  painted: { grip: 0.85, drag: 0.05, bump: 0.04, spinRisk: 0.14 },
  sand:    { grip: 0.36, drag: 0.76, bump: 0.44, spinRisk: 0.42, sinkFactor: 0.56 },
};

export const COMPOUND_GRIP: Record<TyreCompound, number> = {
  SOFT: 1.06,
  MEDIUM: 1.00,
  HARD: 0.955,
  INTER: 0.89,
  WET: 0.83,
};

export const COMPOUND_WEAR_RATE: Record<TyreCompound, number> = {
  SOFT: 0.0068,
  MEDIUM: 0.0044,
  HARD: 0.0028,
  INTER: 0.0040,
  WET: 0.0032,
};

/** Full-GP (305 km / 260 km Monaco) wear multiplier per 100% race distance based on real Pirelli F1 data. */
export const COMPOUND_FULL_GP_WEAR: Record<TyreCompound, number> = {
  SOFT: 2.85,   // ~15-17 lap stint at Monza (~5.4%/lap; ~27% over 5 laps, ~16% over 3 laps)
  MEDIUM: 1.75, // ~25-27 lap stint (~3.3%/lap; ~17% over 5 laps, ~10% over 3 laps)
  HARD: 1.10,   // ~40-42 lap stint (~2.1%/lap; ~10% over 5 laps, ~6% over 3 laps)
  INTER: 1.70,
  WET: 1.25,
};

export interface TeamPerfTraits {
  highSpeedCorner: number;
  midSpeedCorner: number;
  lowSpeedCorner: number;
  straightLine: number;
  tyrePreservation: number;
  // Distinct 2026 chassis engineering traits (all have safe defaults if omitted)
  wheelbaseM?: number;        // 3.34 (nimble) .. 3.44 (stable)
  aeroDownforce?: number;     // 0.89 .. 1.07 high-speed aero load
  aeroDrag?: number;          // 0.92 (low-drag missile) .. 1.05 (draggy)
  mechGrip?: number;          // 0.91 .. 1.06 low-speed mechanical & kerb bite
  aeroBalanceFront?: number;  // -0.035 (understeery push) .. +0.045 (pointy front)
  puTorqueLow?: number;       // 0.93 .. 1.06 low-gear punch
  ersEfficiency?: number;     // 0.92 .. 1.08 MGU-K harvest & deploy efficiency
  handlingSummary?: string;
}

export interface CarState {
  // True Euclidean World-Space coordinates (zero spline auto-turning!)
  worldX: number;
  worldZ: number;
  worldYaw: number;       // radians in Three.js world frame (forward = (-sin(yaw), -cos(yaw)))
  worldInitialized: boolean;
  worldVx: number;        // world X velocity m/s
  worldVz: number;        // world Z velocity m/s
  vLong: number;          // signed body-forward speed m/s (negative = reverse)
  vLat: number;           // signed body-right lateral slide speed m/s
  inReverse: boolean;

  // Projected Track-relative coordinates (derived from worldX/worldZ via TrackRuntime)
  t: number;             // 0..1 progress along circuit spline
  lateralOffset: number; // meters from centerline (-left, +right)
  headingOffset: number; // radians relative to track tangent (unclamped ±PI)
  speedMs: number;       // |vLong| speed magnitude in m/s (1 m/s = 3.6 km/h)
  lateralVel: number;    // m/s sideways slide (mirrors vLat)
  slipAngle: number;     // radians body slip angle atan2(vLat, |vLong|)
  yawRate: number;       // rad/s rotational velocity around vertical axis (+ right turn)
  wheelAngleDeg: number; // -90..+90 for cockpit steering wheel
  steerApplied: number;  // -1..1 last effective steering input
  frontSlipRatio: number; // |alphaF| / alphaPeakF (0..2+)
  rearSlipRatio: number;  // |alphaR| / alphaPeakR (0..2+)
  lateralG: number;       // current lateral G load
  longitudinalG: number;  // current longitudinal G load

  // 2026 FIA Active Aero (Straight Mode SM / Corner Mode CM) & Overtake Mode
  drsAvailable: boolean;    // true when car is inside a Straight Mode (SM) activation zone
  drsActive: boolean;       // true when Active Aero wings are open in Straight Mode (SM)
  drsArmedZoneIdx: number;  // legacy compatibility (-1 when idle)
  overtakeEligible: boolean; // true in Race (Lap 2+) when within 1.0s at detection line (+0.5 MJ electrical override)
  overtakePending?: boolean; // latched at OT D until car crosses OT A
  offTrack: boolean;       // true when all 4 wheels are outside white lines

  // Tyres, ERS & Powertrain
  compound: TyreCompound;
  nextCompound: TyreCompound;
  tyreWear: number;      // 0 (fresh) .. 1 (dead)
  compoundGrip: number;
  ersCharge: number;     // 0..100 (%)
  lapHarvestedMj: number; // MJ harvested this lap (8.5 MJ standard | 9.0 MJ chasing <= 1.0s)
  ersSetting: ErsSetting;
  ersMode: 'HARVEST' | 'BALANCED' | 'DEPLOY';
  overtakeActive: boolean;
  superClipping?: boolean;
  collisionPenaltyCooldownSec?: number;
  contactDamageCooldownSec?: number;
  contactScrubSec?: number;
  stewardWarnings?: number;
  recentContactGraceSec?: number;
  stratMode?: number; // 1..10 (5 = STANDARD)
  stopAndGoPending?: boolean;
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
  tyreWearWheels?: [number, number, number, number]; // [FL, FR, RL, RR] 0..1
  steeringPull: number;    // -1..1
  puncture: boolean;
  overheatLevel: number;   // 0..1
  breakdownLabel: string | null;
  retired: boolean;
  retiredTimerSec: number;
  retiredCleared: boolean;
  ghostTimerSec: number;   // > 0 grants brief collision ghosting after reset

  // Pit State Machine (F1 25 two-lane pit lane + holographic box turn-in)
  pitState: PitState;
  pitTimerSec: number;
  pitPenaltyRemainingSec: number;
  pitTurnInBonusSec: number; // -0.35s (optimal) to +1.65s (missed)
  teamPitBoxT: number;       // team-specific garage box stop t (0..1, or -1 to fall back to track boxStopT)
  pitTurnInCountdownSec: number | null; // live countdown inside FAST_LANE down to 0.0s
  pitTurnInQuality: PitTurnInQuality;
  pitTurnInFeedbackTimer: number;
  pitSpeedingPenalty: boolean;
  pitSpeedingOverKmh?: number;
  pitExitBlendPenaltyIssued?: boolean;
  pitBoxStartT: number;
  pitBoxStartLat: number;
  teamBaseStopSec: number;
  pitCrewErrorProb: number;
  pitStopsDone: number;
  pitExitMergeTimer: number;
  missedPitEntryTimer: number; // > 0 informs driver they stayed out past entry line
  pitDoubleStackWaiting: boolean; // true while queuing in fast lane for teammate in team pit box
  pitReleaseHoldSec: number;   // > 0 while held in box waiting for passing fast-lane traffic
  tunnelYOffset: number;       // vertical dip in meters during Yas Marina underground pit-exit tunnel
  launchTorqueMult: number;    // standing-start clutch launch torque multiplier (1.0 neutral)
  launchEffectTimerSec: number;// remaining duration of clutch launch effect
  launchWheelspin: number;     // 0..1 rear wheelspin intensity on over-revved start

  // Progress & Race Stats
  lap: number;
  totalProgress: number; // continuous lap + t progress
  lapTimeSec: number;
  totalRaceTimeSec: number;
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
    worldX: 0,
    worldZ: 0,
    worldYaw: 0,
    worldInitialized: false,
    worldVx: 0,
    worldVz: 0,
    vLong: 0,
    vLat: 0,
    inReverse: false,
    t: opts.t,
    lateralOffset: opts.lateralOffset,
    headingOffset: 0,
    speedMs: 0,
    lateralVel: 0,
    slipAngle: 0,
    yawRate: 0,
    wheelAngleDeg: 0,
    steerApplied: 0,
    frontSlipRatio: 0,
    rearSlipRatio: 0,
    lateralG: 0,
    longitudinalG: 0,
    drsAvailable: false,
    drsActive: false,
    drsArmedZoneIdx: -1,
    overtakeEligible: false,
    overtakePending: false,
    offTrack: false,
    compound: opts.compound,
    nextCompound: opts.compound === 'SOFT' ? 'MEDIUM' : 'SOFT',
    tyreWear: 0,
    compoundGrip: COMPOUND_GRIP[opts.compound],
    ersCharge: 90,
    lapHarvestedMj: 0,
    ersSetting: 'BALANCED',
    ersMode: 'BALANCED',
    overtakeActive: false,
    collisionPenaltyCooldownSec: 0,
    stewardWarnings: 0,
    recentContactGraceSec: 0,
    stratMode: 5,
    stopAndGoPending: false,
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
    tyreTempC: 96,
    steeringPull: 0,
    puncture: false,
    overheatLevel: 0,
    breakdownLabel: null,
    retired: false,
    retiredTimerSec: 0,
    retiredCleared: false,
    ghostTimerSec: 0,
    pitState: 'ON_TRACK',
    pitTimerSec: 0,
    pitPenaltyRemainingSec: 0,
    pitTurnInBonusSec: 0,
    teamPitBoxT: -1,
    pitTurnInCountdownSec: null,
    pitTurnInQuality: 'NONE',
    pitTurnInFeedbackTimer: 0,
    pitSpeedingPenalty: false,
    pitBoxStartT: 0,
    pitBoxStartLat: 0,
    teamBaseStopSec: opts.teamBaseStopSec,
    pitCrewErrorProb: opts.pitCrewErrorProb,
    pitStopsDone: 0,
    pitExitMergeTimer: 0,
    missedPitEntryTimer: 0,
    pitDoubleStackWaiting: false,
    pitReleaseHoldSec: 0,
    tunnelYOffset: 0,
    launchTorqueMult: 1.0,
    launchEffectTimerSec: 0,
    launchWheelspin: 0,
    lap: 1,
    totalProgress: opts.t,
    lapTimeSec: 0,
    totalRaceTimeSec: 0,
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
