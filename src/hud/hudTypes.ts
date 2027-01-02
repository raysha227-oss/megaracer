import type { TyreCompound } from '../car/carRig2026';
import type { PitState, PitTurnInQuality } from '../physics/types';

export type SessionMode = 'PRACTICE' | 'QUALIFYING' | 'RACE';
export type PowerMode = 'SILENT' | 'BALANCED' | 'SHARP';
export type AssistMode = 'EASY' | 'BALANCED' | 'SIM';
export type AiDifficulty = 'INTERMEDIATE' | 'PRO' | 'REAL';
export type RaceFlag =
  | 'NONE'
  | 'GREEN'
  | 'YELLOW'
  | 'BLUE'
  | 'RED'
  | 'BLACK_WHITE'
  | 'VSC'
  | 'SC'
  | 'CHEQUERED';

export type SectorStatus = 'NONE' | 'SLOWER' | 'PERSONAL_BEST' | 'OVERALL_BEST';
export type WeatherState = 'DRY' | 'DAMP' | 'WET';
export type RadioPriority = 1 | 2 | 3;

export interface RadioMessage {
  id: number;
  category: 'DAMAGE' | 'FLAG' | 'WEATHER' | 'PIT' | 'RIVAL' | 'TARGET' | 'REWARD' | 'AUTOPILOT';
  priority: RadioPriority;
  text: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface EngineerTargets {
  targetLapTimeSec: number | null;
  targetPosition: number;
  lapTargetMet: boolean;
  positionTargetMet: boolean;
}

export interface EngineerRewards {
  pitStopBonusSec: number;
  teamConfidence: number;
  pointsMultiplier: number;
  lastRewardBanner: string | null;
  lastRewardExpiresMs: number;
}

export interface CarDamageStatus {
  frontWingDamage: number; // 0..1
  frontWingDamageL?: number;
  frontWingDamageR?: number;
  rearWingDamage?: number;
  sidepodDamageL?: number;
  sidepodDamageR?: number;
  floorDamage?: number;
  suspensionDamage?: [number, number, number, number]; // [FL, FR, RL, RR]
  tyreFlatSpot?: number;
  tyreTempC?: number;
  tyreWearWheels?: [number, number, number, number]; // [FL, FR, RL, RR] 0..1
  steeringPull: number;    // -1..1
  puncture: boolean;
  overheatLevel: number;   // 0..1
  breakdownLabel: string | null;
}

export interface UpcomingCornerCue {
  active: boolean;
  direction: 'LEFT' | 'RIGHT';
  distanceM: number;
  stage: 'APPROACH' | 'BRAKE' | 'TURN_IN';
}

export interface TimingTowerEntry {
  pos: number;
  code: string;
  teamHex: string;
  isPlayer: boolean;
  compound?: 'SOFT' | 'MEDIUM' | 'HARD' | 'INTER' | 'WET';
  bestLapSec: number | null;
  gapSec: number | null;
  inPit: boolean;
  outLap: boolean;
  retired: boolean;
  eliminated?: boolean;
  inDangerZone?: boolean;
}

export interface MinimapDot {
  t: number;
  x?: number;
  y?: number;
  colorHex: string;
  isPlayer: boolean;
  retired: boolean;
}

export interface FastHudFrame {
  speedKmh: number;
  gear: number;
  inReverse?: boolean;
  rpmNorm: number; // 0..1
  throttle: number; // 0..1
  brake: number; // 0..1
  ersCharge: number; // 0..100
  ersActiveState: 'CHARGING' | 'BALANCED' | 'DEPLOYING';
  overtakeActive: boolean;
  overtakeEligible?: boolean;
  superClipping?: boolean;
  drsAvailable?: boolean;
  drsActive?: boolean;
  offTrack?: boolean;
  currentLapSec?: number;
  lapDeltaSec?: number | null;
  vscDeltaSec?: number | null;
  upcomingCorner?: UpcomingCornerCue | null;
  pitState?: PitState;
  pitSide?: 'left' | 'right';
  pitBoxSide?: 'left' | 'right';
  pitSpeedLimitKmh?: number;
  pitTurnInCountdownSec?: number | null;
  pitTurnInQuality?: PitTurnInQuality;
  pitTurnInBonusSec?: number;
  pitTimerSec?: number;
  pitPenaltyRemainingSec?: number;
  pitSpeedingPenalty?: boolean;
  pitDoubleStackWaiting?: boolean;
  pitReleaseHold?: boolean;
  launchPhase?: 'COUNTDOWN' | 'HOLD_CLUTCH' | 'GO' | 'HIDDEN';
  launchRpmNorm?: number;
  launchClutchHeld?: boolean;
  playerT?: number;
  playerYaw?: number;
  formationPhase?: 'NONE' | 'FORMATION_LAP' | 'GRID_BOX_PARKING' | 'GRID_READY';
  gridBoxDistM?: number | null;
  gridBoxLatErrM?: number | null;
  gridBoxQuality?: 'NONE' | 'OPTIMAL' | 'CLOSE' | 'OFF';
}

export interface CalmHudSnapshot {
  sessionMode: SessionMode;
  position: number;
  totalCars: number;
  lap: number;
  totalLaps: number;
  intervalAheadSec: number | null;
  lapDeltaSec: number | null;
  playerBestLapSec?: number | null;
  sectorTimesSec: [number | null, number | null, number | null];
  sectorStatuses: [SectorStatus, SectorStatus, SectorStatus];
  fastestLapSec: number | null;
  fastestQualiSec: number | null;
  qualiPhase?: 'QUALI' | 'Q1' | 'Q2' | 'Q3';
  qualiRunState?: 'OUT_LAP' | 'FLYING' | 'COOL_LAP';
  qualiAbortPending?: boolean;
  qualiCutPosition?: number | null;
  qualiActiveCount?: number;
  timingTower?: TimingTowerEntry[];
  flag: RaceFlag;
  greenClearActive?: boolean;
  lappingCarAheadCode?: string | null;
  aiDifficulty?: AiDifficulty;
  incidentSector?: 1 | 2 | 3 | null;
  scPhase?: 'NONE' | 'DEPLOYED' | 'IN_THIS_LAP';
  noOvertakeWarning?: string | null;
  weather: WeatherState;
  trackTempC?: number;
  airTempC?: number;
  rainChancePct?: number;
  windKmh?: number;
  windDeg?: number;
  windDir?: string;
  trackWetness?: number;
  weatherForecast?: string;
  radarCells?: Array<{ x: number; y: number; rx: number; ry: number; intensity: number }>;
  preGridBriefingActive?: boolean;
  formationPhase?: 'NONE' | 'FORMATION_LAP' | 'GRID_BOX_PARKING' | 'GRID_READY';
  gridBoxQuality?: 'NONE' | 'OPTIMAL' | 'CLOSE' | 'OFF';
  autopilotActive: boolean;
  lapInvalidated: boolean;
  offTrack?: boolean;
  overtakeEligible?: boolean;
  drsAvailable?: boolean;
  drsActive?: boolean;
  timePenaltySec: number;
  trackLimitWarnings: number;
  stewardNotice?: { text: string; tone: 'nfa' | 'warn' | 'pen' } | null;
  pitState: PitState;
  pitSide: 'left' | 'right';
  pitSpeedLimitKmh: number;
  pitTimerSec: number;
  pitPenaltyRemainingSec?: number;
  pitTurnInCountdownSec?: number | null;
  pitTurnInQuality?: PitTurnInQuality;
  pitTurnInBonusSec?: number;
  pitSpeedingPenalty?: boolean;
  distanceToPitEntryM: number | null;
  missedPitEntry?: boolean;
  nextTyre: TyreCompound;
  currentTyre: TyreCompound;
  tyreWearPct: number; // 0..100
  ersMode: 'HARVEST' | 'BALANCED' | 'DEPLOY';
  stratMode?: number;
  stratLabel?: string;
  minimapPath?: Array<[number, number]>;
  minimapZones?: {
    sm: Array<{ startT: number; lowGripStartT?: number | null; endT: number }>;
    otDetT?: number;
    otActT?: number;
  };
  brakeBiasPct: number;
  tcAbsLevel: 'OFF' | 'LOW' | 'HIGH';
  damage: CarDamageStatus;
  targets: EngineerTargets;
  rewards: EngineerRewards;
  radioMessage: RadioMessage | null;
  engineerMuted: boolean;
  cameraLabel: string;
  haloMode: 'solid' | 'translucent' | 'hidden';
  vscDeltaSec: number | null;
  retiredCount: number;
  activePitCars: number;
  fpsDisplay: number;
  frameMsDisplay: number;
  powerMode: PowerMode;
  steerSensitivity?: number;
  startLightsState: { phase: 'COUNTDOWN' | 'HOLD_CLUTCH' | 'GO' | 'HIDDEN'; redLit: number; launchText?: string | null };
}

export interface RearMirrorBlip {
  relDistM: number; // negative = behind car (-80..0)
  relLatM: number;  // relative lateral offset (-12..+12)
  colorHex: string;
  closingMs: number;
}

import type { ProjectedDriverTag } from './driverTags2D';

export interface HudBridge {
  publishFast: (frame: FastHudFrame) => void;
  publishCalm: (snapshot: CalmHudSnapshot) => void;
  publishRearMirror: (blips: RearMirrorBlip[], count: number) => void;
  publishDriverTags: (tags: ProjectedDriverTag[], count: number) => void;
  publishMinimap: (dots: MinimapDot[], count: number) => void;
  subscribeFast: (cb: (frame: FastHudFrame) => void) => () => void;
  subscribeCalm: (cb: (snapshot: CalmHudSnapshot) => void) => () => void;
  subscribeRearMirror: (cb: (blips: RearMirrorBlip[], count: number) => void) => () => void;
  subscribeDriverTags: (cb: (tags: ProjectedDriverTag[], count: number) => void) => () => void;
  subscribeMinimap: (cb: (dots: MinimapDot[], count: number) => void) => () => void;
}

export function createHudBridge(): HudBridge {
  const fastSubs = new Set<(f: FastHudFrame) => void>();
  const calmSubs = new Set<(s: CalmHudSnapshot) => void>();
  const mirrorSubs = new Set<(blips: RearMirrorBlip[], count: number) => void>();
  const tagSubs = new Set<(tags: ProjectedDriverTag[], count: number) => void>();
  const mapSubs = new Set<(dots: MinimapDot[], count: number) => void>();

  return {
    publishFast(frame) {
      fastSubs.forEach((cb) => cb(frame));
    },
    publishCalm(snapshot) {
      calmSubs.forEach((cb) => cb(snapshot));
    },
    publishRearMirror(blips, count) {
      mirrorSubs.forEach((cb) => cb(blips, count));
    },
    publishDriverTags(tags, count) {
      tagSubs.forEach((cb) => cb(tags, count));
    },
    publishMinimap(dots, count) {
      mapSubs.forEach((cb) => cb(dots, count));
    },
    subscribeFast(cb) {
      fastSubs.add(cb);
      return () => fastSubs.delete(cb);
    },
    subscribeCalm(cb) {
      calmSubs.add(cb);
      return () => calmSubs.delete(cb);
    },
    subscribeRearMirror(cb) {
      mirrorSubs.add(cb);
      return () => mirrorSubs.delete(cb);
    },
    subscribeDriverTags(cb) {
      tagSubs.add(cb);
      return () => tagSubs.delete(cb);
    },
    subscribeMinimap(cb) {
      mapSubs.add(cb);
      return () => mapSubs.delete(cb);
    },
  };
}
