import type { AiDifficulty, AssistMode, RaceFlag, SectorStatus, SessionMode, TimingTowerEntry, WeatherState } from '../hud/hudTypes';
import type { CarState, DriverInput, PitState, TeamPerfTraits } from '../physics/types';
import { createInitialCarState, COMPOUND_GRIP } from '../physics/types';
import type { TyreCompound } from '../car/carRig2026';
import { stepCarPhysics, syncWorldFromTrack, isOnPitRoadSurface, clamp, getPitFastLaneExtra, getPitBoxTurnDir, type TrackPhysicsContext } from '../physics/f1Physics';
import { deltaT, forwardDeltaT, getTeamGarageFrac, isInRangeT, wrapT, type FrenetSample, type TrackData2026, type TrackRuntime2026 } from '../track/trackRuntime2026';
import { driverFullName, type RaceEngineer } from '../radio/raceEngineer';
import type { QualifyingGridSlot } from '../hub/SessionHub';
import {
  buildCornerFeatures,
  RL_NUM_FEATURES,
  selectCornerRacingLine,
  type RacingLineId,
} from './racingLinePolicy';

export type { RacingLineId };
export type FormationLapMode = 'OFF' | 'SHORT' | 'FULL';

export interface CornerZone {
  id: number;
  entryT: number;
  apexT: number;
  exitT: number;
  turnDir: -1 | 1;
  peakCurv: number;
  minSpeedMs: number;
  isTurn1: boolean;
  isChicane: boolean;
  isHeavyBraking: boolean;
  exitStraightM: number;
}

interface LineLut {
  lat: Float32Array;
  curv: Float32Array;
  slope: Float32Array;
  speed: Float32Array;
}

const REAL_F1_POLE_SEC: Record<string, number> = {
  melbourne: 78.518, shanghai: 92.064, suzuka: 88.778, miami: 87.798, montreal: 72.578,
  monaco: 72.051, barcelona: 74.679, spielberg: 66.113, silverstone: 88.111, spa: 104.361,
  budapest: 77.207, zandvoort: 71.163, monza: 81.786, madrid: 91.824, baku: 102.526,
  sepang: 95.130, singapore: 91.373, austin: 94.035, mexico: 76.514, interlagos: 70.100,
  lasvegas: 93.893, lusail: 81.695, abudhabi: 83.956,
};

function isInsidePitLane(pitState: PitState): boolean {
  return (
    pitState === 'FAST_LANE' ||
    pitState === 'BOX_TURN_IN' ||
    pitState === 'SERVICING' ||
    pitState === 'BOX_RELEASE' ||
    pitState === 'PIT_EXIT_DRIVE' ||
    pitState === 'PIT_EXIT_TUNNEL'
  );
}

function pickTeamBadgeHex(livery: { primary: string; secondary: string; accent: string }): string {
  const candidates = [livery.primary, livery.secondary, livery.accent];
  for (const hex of candidates) {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) continue;
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const satRange = max - min;
    if (lum <= 0.84 && lum >= 0.12 && satRange >= 0.15) {
      return hex;
    }
  }
  return livery.primary;
}

export type AiBrainState =
  | 'START_AVOID'
  | 'RACE_AND_DEFEND'
  | 'HAZARD_REACT'
  | 'PIT_STRATEGY'
  | 'ERROR_RECOVERY';

export interface FullTeamEntry {
  id: string;
  name: string;
  shortName: string;
  chassis: string;
  powerUnit: string;
  livery: { primary: string; secondary: string; accent: string };
  performance: TeamPerfTraits;
  pitCrew: { baseStopSec: number; errorProb: number };
  reliability: { puFailureProb: number; chassisFailureProb: number };
  strategy: { profile: string; undercutAggression: number; fakePitProb: number };
  drivers: Array<{
    id: string;
    name: string;
    code: string;
    number: number;
    paceMult: number;
    wetSkill: number;
    errorRate: number;
    aggression?: number;
    defendSkill?: number;
  }>;
}

export interface GridRacer {
  isPlayer: boolean;
  driverId: string;
  driverCode: string;
  driverName: string;
  number: number;
  teamId: string;
  teamShortName: string;
  colorHex: number;
  secondaryHex: number;
  accentHex: number;
  badgeHex: string;
  paceMult: number;
  wetSkill: number;
  errorRate: number;
  aggression: number;
  defendSkill: number;
  reliabilityPu: number;
  reliabilityChassis: number;
  undercutAggression: number;
  fakePitProb: number;
  state: CarState;
  brain: AiBrainState;
  preferredLane: number;
  defendUsed: boolean;
  defendLane: number;
  defendHoldSec: number;
  defendCooldownSec: number;
  errorTimerSec: number;
  wheelSpin: number;
  startReactionSec: number;
  fakePitAnnounced: boolean;
  bestQualiLapSec: number | null;
  defendUsedThisStraight: boolean;
  smoothedTargetLat: number;
  prevSteer: number;
  passCommitLane: number | null;
  passCommitTimerSec: number;
  defendActiveOnStraight: boolean;
  straightLaneMoves: number;
  passCommitSide: -1 | 0 | 1;
  passTargetId: string | null;
  towTargetId: string | null;
  towLockedLat: number | null;
  cornerTravelSec: number;
  prevOffTrack: boolean;
  straightWeaveAnchorLat: number;
  straightWeaveDir: -1 | 0 | 1;
  straightWeaveMoves: number;
  straightWeaveWindowSec: number;
  weaveWarnings: number;
  weavePenaltyCooldownSec: number;
  qualiRunState: 'OUT_LAP' | 'FLYING' | 'COOL_LAP';
  qualiPlan?: 'OUT_HOT_COOL' | 'OUT_HOT_HOT' | 'OUT_OUT_HOT';
  qualiSlowTimerSec?: number;
  startingGridPos?: number;
  qualiEliminated: boolean;
  qualiEliminatedIn: 'Q1' | 'Q2' | null;
  qualiLockedPos: number | null;
  qualiLockedBestLapSec: number | null;
  teamOrderYieldTimerSec?: number;
  teamOrderYieldTargetId?: string | null;
  teamOrderYieldSide?: -1 | 0 | 1;
  activeLine: RacingLineId;
  prevLine: RacingLineId;
  lineBlend: number;
  committedCornerId: number;
  reEvalCornerId?: number;
  lineSelectSeed: number;
  diveTendency: number;
  switchbackTendency: number;
  exitDefendTendency: number;
  cornerCorridor?: 'NONE' | 'INNER' | 'OUTER';
  cornerCorridorId?: number;
  yieldSwitchbackTimerSec?: number;
}

export interface QualiStageSummary {
  completedPhase: 'Q1' | 'Q2' | 'Q3';
  nextPhase: 'Q2' | 'Q3' | null;
  playerPos: number;
  playerBestLapSec: number | null;
  playerAdvanced: boolean;
  eliminatedCodes: string[];
  standings: Array<{
    pos: number;
    code: string;
    name: string;
    team: string;
    teamHex: string;
    bestLap: number | null;
    eliminated: boolean;
    eliminatedIn: 'Q1' | 'Q2' | null;
    isPlayer: boolean;
  }>;
}

export class RaceControl2026 {
  public readonly racers: GridRacer[] = [];
  public readonly player: GridRacer;
  public flag: RaceFlag = 'NONE';
  public weather: WeatherState = 'DRY';
  public weatherProgress = 0; // 0..1 smooth transition driver
  public lightsTimerSec = 0;
  public lightsOutAtSec = 4.35 + Math.random() * 2.65;
  public lightsLit = 0;
  public greenLightTimerSec = 0;
  public jumpStartPenalty = false;
  public playerReactionSec: number | null = null;
  public launchBannerTimerSec = 0;
  public launchRpmNorm = 0.22;
  public launchClutchHeld = false;
  public launchPhase: 'COUNTDOWN' | 'HOLD_CLUTCH' | 'GO' | 'HIDDEN' = 'HIDDEN';
  private launchClutchEngaged = false;
  private launchResolved = false;
  private launchQuality: 'NONE' | 'OPTIMAL' | 'GOOD' | 'WHEELSPIN' | 'BOGGED' | 'JUMP' = 'NONE';
  public raceStarted = false;
  public raceFinished = false;
  public scActive = false;
  public scT = 0.05;
  public scTimerSec = 0;
  public scLatOffset = 0;
  public scTunnelYOffset = 0;
  public scSpeedMs = 46;
  public scWheelSpin = 0;
  public scPhase: 'NONE' | 'DEPLOYED' | 'IN_THIS_LAP' = 'NONE';
  public scPitSubPhase: 'NONE' | 'PIT_EXIT' | 'ON_TRACK' | 'PIT_ENTRY' = 'NONE';
  public incidentSector: 1 | 2 | 3 | null = null;
  public noOvertakeWarning: string | null = null;
  public stewardNotice: { text: string; tone: 'nfa' | 'warn' | 'pen' } | null = null;
  private stewardNoticeTimerSec = 0;
  private blackWhiteTimerSec = 0;
  private offTrackAdvantage: { rivalId: string; rivalCode: string; timerSec: number } | null = null;
  private giveBackImmunitySec = 0;
  private playerWasOffTrack = false;
  private preOffTrackAhead = new Map<string, string>();
  private blueFlagViolations = 0;
  private teamOrderCooldownSec = 0;
  private stratCallCooldownSec = 10;
  private neutralizedOrder = new Map<string, number>();
  private yellowSectorAheadIds = new Set<string>();
  private playerWasInYellowSector = false;
  private illegalOvertakeGraceSec = 0;
  private illegalOvertakeDriverId: string | null = null;
  public vscTimerSec = 0;
  public vscDeltaSec: number | null = null;
  public yellowTimerSec = 0;

  private activeRecoveryRacer: GridRacer | null = null;
  private readonly recoveryTruckPose = { visible: false, x: 0, y: 0, z: 0, yaw: 0 };

  public fastestLapSec: number | null = null;
  public fastestQualiSec: number | null = null;
  public overallBestSectors: [number | null, number | null, number | null] = [null, null, null];
  public personalBestSectors: [number | null, number | null, number | null] = [null, null, null];
  public playerSectorStatuses: [SectorStatus, SectorStatus, SectorStatus] = ['NONE', 'NONE', 'NONE'];

  public readonly sessionMode: SessionMode;
  public readonly totalLaps: number;
  public assistMode: AssistMode = 'BALANCED';
  public aiDifficulty: AiDifficulty = 'PRO';
  public greenClearTimerSec = 0;
  public lappingCarAheadCode: string | null = null;
  private playerBlueFlagIgnoreSec = 0;
  private prevActiveFlag: RaceFlag = 'NONE';
  private realTrackGripComp = 1.0;
  private realTrackPowerComp = 1.0;
  private readonly idealN = 1024;
  private readonly idealLat = new Float32Array(1024);
  private readonly idealCurv = new Float32Array(1024);
  private readonly idealSlopeRad = new Float32Array(1024);
  private readonly idealSpeedBase = new Float32Array(1024);
  private readonly safeMinLatLut = new Float32Array(1024);
  private readonly safeMaxLatLut = new Float32Array(1024);
  private readonly refTimeFrac = new Float32Array(1024);
  private readonly racingLines: [LineLut, LineLut, LineLut, LineLut] = [
    { lat: this.idealLat, curv: this.idealCurv, slope: this.idealSlopeRad, speed: this.idealSpeedBase },
    { lat: new Float32Array(1024), curv: new Float32Array(1024), slope: new Float32Array(1024), speed: new Float32Array(1024) },
    { lat: new Float32Array(1024), curv: new Float32Array(1024), slope: new Float32Array(1024), speed: new Float32Array(1024) },
    { lat: new Float32Array(1024), curv: new Float32Array(1024), slope: new Float32Array(1024), speed: new Float32Array(1024) },
  ];
  public corners: CornerZone[] = [];
  private readonly tmpIdeal = { lat: 0, curv: 0, slope: 0, speed: 60 };
  private readonly tmpSel = { lat: 0, curv: 0, slope: 0, speed: 60 };
  private readonly tmpSelFf = { lat: 0, curv: 0, slope: 0, speed: 60 };
  private readonly tmpLineA = { lat: 0, curv: 0, slope: 0, speed: 60 };
  private readonly tmpLineB = { lat: 0, curv: 0, slope: 0, speed: 60 };
  private readonly tmpRlFeatures = new Float64Array(RL_NUM_FEATURES);
  public rlActionSampler?: (
    r: GridRacer,
    corner: CornerZone,
    features: Float64Array,
    legalMask: readonly [boolean, boolean, boolean, boolean]
  ) => RacingLineId;
  private readonly tmpBounds = { minLat: -4.0, maxLat: 4.0 };
  public qualiPhase: 'QUALI' | 'Q1' | 'Q2' | 'Q3' = 'QUALI';
  public qualiCutPosition: number | null = null;
  public qualiStageComplete = false;
  public qualiPlayerEliminated = false;
  public qualiStageSummary: QualiStageSummary | null = null;
  private qualiImpedeSec = 0;
  public qualiAbortConfirmTimerSec = 0;
  private scGapTimerSec = 0;
  private scGapWarned = false;
  public formationPhase: 'NONE' | 'FORMATION_LAP' | 'GRID_BOX_PARKING' | 'GRID_READY' = 'NONE';
  public gridBoxDistM: number | null = null;
  public gridBoxLatErrM: number | null = null;
  public gridBoxQuality: 'NONE' | 'OPTIMAL' | 'CLOSE' | 'OFF' = 'NONE';
  private playerGridSlotT = 0.99;
  private playerGridSlotLat = 0;
  private aiGridSlots = new Map<string, { t: number; lat: number }>();
  private activeIncidentCause: 'DEBRIS_SWEEP' | 'MECHANICAL_OFFLINE' | 'STOPPED_ON_LINE' | 'HEAVY_COLLISION' | null = null;
  private vscEnding = false;
  private vscEndingAnnounced = false;
  private scInThisLapAnnounced = false;
  private recoveryLoadEndSec = 10;
  private recoveryHaulEndSec = 22;
  private recoveryOnTrackAnnouncedFor: string | null = null;
  private formationMode: FormationLapMode = 'FULL';
  private formationProgressMap = new Map<string, number>();
  private formationDrivenMap = new Map<string, number>();
  private formationElapsedSec = 0;
  private formationPlayerStalledSec = 0;
  private formationPackPassWarned = false;
  private formationSettlingSec = 0;
  private formationSettleFrom: { t: number; lat: number; hdg: number } | null = null;
  public airTempC = 24;
  public trackTempC = 34;
  public rainChancePct = 10;
  public windDeg = 0;
  public windDir = 'N';
  public windKmh = 12;
  private windDriftX = 0;
  private windDriftY = 1;
  public trackWetness = 0; // 0..1 continuous wetness
  public weatherForecast = 'CLEAR SKIES';
  public radarCells: Array<{ x: number; y: number; rx: number; ry: number; intensity: number }> = [];
  private weatherCellSpeed = 0.008;
  private lastAnnouncedWeather: WeatherState = 'DRY';
  private baseEstLapSec = 85;
  private readonly track: TrackRuntime2026;
  private readonly engineer: RaceEngineer;
  private readonly weatherShiftLap: number;
  private readonly targetWeather: WeatherState;
  private playerManualDrsClosedZone = -1;
  private playerOverheatSec = 0;
  private playerRetiredTimerSec = 0;
  private aiRetirementCount = 0;
  private avgLapSpeedMs = 58;

  // Scratch structs (zero per-frame allocations)
  private readonly tmpSample: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
  private readonly aiInput: DriverInput = { throttle: 0, brake: 0, steer: 0, deploy: false, togglePit: false, toggleDrs: false };
  private readonly physicsCtx: TrackPhysicsContext;

  constructor(opts: {
    sessionMode: SessionMode;
    totalLaps: number;
    track: TrackRuntime2026;
    teams: FullTeamEntry[];
    playerTeamId: string;
    playerDriverId: string;
    qualifyingGrid?: QualifyingGridSlot[];
    startingGridMode?: 'CUSTOM' | 'QUALI';
    customGridPosition?: number;
    engineer: RaceEngineer;
    assistMode?: AssistMode;
    aiDifficulty?: AiDifficulty;
  }) {
    this.sessionMode = opts.sessionMode;
    this.totalLaps = opts.totalLaps;
    this.track = opts.track;
    this.engineer = opts.engineer;
    this.assistMode = opts.assistMode ?? 'BALANCED';
    this.aiDifficulty = opts.aiDifficulty ?? 'PRO';

    this.precomputeIdealRacingLine();

    // Seed realistic per-circuit climate & rain probability for all 23 circuits
    const TRACK_CLIMATE_2026: Record<string, { rainPct: number; airC: number; trackC: number }> = {
      melbourne: { rainPct: 20, airC: 21, trackC: 33 },
      shanghai: { rainPct: 24, airC: 17, trackC: 27 },
      suzuka: { rainPct: 26, airC: 19, trackC: 31 },
      miami: { rainPct: 18, airC: 29, trackC: 44 },
      montreal: { rainPct: 24, airC: 20, trackC: 32 },
      monaco: { rainPct: 14, airC: 22, trackC: 37 },
      barcelona: { rainPct: 10, airC: 24, trackC: 41 },
      spielberg: { rainPct: 22, airC: 22, trackC: 36 },
      silverstone: { rainPct: 30, airC: 18, trackC: 28 },
      spa: { rainPct: 38, airC: 16, trackC: 24 },
      budapest: { rainPct: 15, airC: 27, trackC: 43 },
      zandvoort: { rainPct: 26, airC: 17, trackC: 27 },
      monza: { rainPct: 12, airC: 26, trackC: 40 },
      madrid: { rainPct: 8, airC: 27, trackC: 42 },
      baku: { rainPct: 7, airC: 24, trackC: 36 },
      sepang: { rainPct: 42, airC: 31, trackC: 45 },
      singapore: { rainPct: 22, airC: 29, trackC: 35 },
      austin: { rainPct: 12, airC: 26, trackC: 40 },
      mexico: { rainPct: 10, airC: 22, trackC: 38 },
      interlagos: { rainPct: 32, airC: 22, trackC: 35 },
      lasvegas: { rainPct: 4, airC: 12, trackC: 16 },
      lusail: { rainPct: 3, airC: 26, trackC: 32 },
      abudhabi: { rainPct: 3, airC: 27, trackC: 33 },
      bahrain: { rainPct: 4, airC: 25, trackC: 31 },
    };
    const id = opts.track.data.id;
    const climate = TRACK_CLIMATE_2026[id] ?? { rainPct: 12, airC: 23, trackC: 34 };
    const isCoastal = ['zandvoort', 'silverstone', 'baku', 'melbourne', 'miami', 'monaco'].includes(id);
    this.rainChancePct = climate.rainPct;
    this.airTempC = climate.airC + Math.round((Math.random() - 0.5) * 6);
    this.trackTempC = Math.max(this.airTempC + 2, climate.trackC + Math.round((Math.random() - 0.5) * 8));

    // Truly random wind bearing & speed (blowing FROM windDeg, pushing clouds TOWARD windDeg + 180°)
    const windDirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
    this.windDeg = Math.floor(Math.random() * 360);
    this.windDir = windDirs[Math.round(this.windDeg / 45) % 8];
    this.windKmh = Math.round(6 + Math.random() * 22 + (isCoastal ? 6 : 0));
    const driftRad = ((this.windDeg + 180) * Math.PI) / 180;
    this.windDriftX = Math.sin(driftRad);
    this.windDriftY = -Math.cos(driftRad);
    const perpX = -this.windDriftY;
    const perpY = this.windDriftX;
    this.weatherCellSpeed = 0.0038 + (this.windKmh / 35) * 0.0075;

    // 5 stochastic F1 weather scenarios weighted by circuit climate + daily pressure variance
    const effRainPct = clamp(climate.rainPct + (Math.random() - 0.5) * 12, 2, 78);
    const roll = Math.random() * 100;
    this.radarCells = [];
    this.trackWetness = 0;
    this.weather = 'DRY';
    this.targetWeather = 'DRY';
    this.weatherForecast = 'CLEAR SKIES';
    this.weatherShiftLap = 999;

    if (roll < effRainPct) {
      const scenarioRoll = Math.random();
      if (scenarioRoll < 0.34) {
        // Scenario 1: Dry start -> Approaching shower / heavy storm cell upwind
        this.targetWeather = Math.random() < 0.42 ? 'WET' : 'DAMP';
        this.weatherForecast = 'CELL APPROACHING';
        const dist = 0.58 + Math.random() * 0.42;
        const side = (Math.random() - 0.5) * 0.24;
        this.radarCells.push({
          x: -this.windDriftX * dist + perpX * side,
          y: -this.windDriftY * dist + perpY * side,
          rx: 0.28 + Math.random() * 0.16,
          ry: 0.24 + Math.random() * 0.14,
          intensity: this.targetWeather === 'WET' ? 0.85 + Math.random() * 0.15 : 0.48 + Math.random() * 0.20,
        });
        if (Math.random() < 0.65) {
          this.radarCells.push({
            x: -this.windDriftX * (dist + 0.42) + perpX * (side + (Math.random() - 0.5) * 0.32),
            y: -this.windDriftY * (dist + 0.42) + perpY * (side + (Math.random() - 0.5) * 0.32),
            rx: 0.20 + Math.random() * 0.14,
            ry: 0.18 + Math.random() * 0.12,
            intensity: 0.38 + Math.random() * 0.34,
          });
        }
        this.weatherShiftLap = Math.max(2, Math.floor(opts.totalLaps * (0.28 + Math.random() * 0.30)));
      } else if (scenarioRoll < 0.62) {
        // Scenario 2: Fast passing shower mid-session then drying out
        this.targetWeather = 'DAMP';
        this.weatherForecast = 'PASSING SHOWER';
        const dist = 0.48 + Math.random() * 0.28;
        this.radarCells.push({
          x: -this.windDriftX * dist,
          y: -this.windDriftY * dist,
          rx: 0.20 + Math.random() * 0.10,
          ry: 0.18 + Math.random() * 0.08,
          intensity: 0.56 + Math.random() * 0.22,
        });
        this.weatherShiftLap = Math.max(2, Math.floor(opts.totalLaps * (0.25 + Math.random() * 0.22)));
      } else if (scenarioRoll < 0.82) {
        // Scenario 3: Damp start -> Drying out (cell already clearing downwind!)
        this.weather = 'DAMP';
        this.targetWeather = 'DRY';
        this.trackWetness = 0.38 + Math.random() * 0.14;
        this.weatherForecast = 'TRACK DRYING';
        this.radarCells.push({
          x: this.windDriftX * (0.22 + Math.random() * 0.24),
          y: this.windDriftY * (0.22 + Math.random() * 0.24),
          rx: 0.28 + Math.random() * 0.12,
          ry: 0.24 + Math.random() * 0.10,
          intensity: 0.44 + Math.random() * 0.18,
        });
      } else {
        // Scenario 4: Wet start with heavy storm core over the circuit
        this.weather = 'WET';
        this.targetWeather = 'WET';
        this.trackWetness = 0.72 + Math.random() * 0.20;
        this.weatherForecast = 'HEAVY RAIN CELL';
        this.radarCells.push({
          x: (Math.random() - 0.5) * 0.16,
          y: (Math.random() - 0.5) * 0.16,
          rx: 0.36 + Math.random() * 0.14,
          ry: 0.32 + Math.random() * 0.12,
          intensity: 0.88 + Math.random() * 0.12,
        });
        this.radarCells.push({
          x: -this.windDriftX * 0.52 + perpX * (Math.random() - 0.5) * 0.26,
          y: -this.windDriftY * 0.52 + perpY * (Math.random() - 0.5) * 0.26,
          rx: 0.26 + Math.random() * 0.12,
          ry: 0.24 + Math.random() * 0.10,
          intensity: 0.60 + Math.random() * 0.25,
        });
      }
    } else if (Math.random() < 0.38) {
      // Scenario 5: Dry with harmless peripheral radar cell passing well off-circuit
      const sideSign = Math.random() < 0.5 ? -1 : 1;
      this.radarCells.push({
        x: -this.windDriftX * 0.35 + perpX * sideSign * (0.68 + Math.random() * 0.22),
        y: -this.windDriftY * 0.35 + perpY * sideSign * (0.68 + Math.random() * 0.22),
        rx: 0.18 + Math.random() * 0.10,
        ry: 0.16 + Math.random() * 0.08,
        intensity: 0.34 + Math.random() * 0.18,
      });
    }
    this.lastAnnouncedWeather = this.weather;
    this.weatherProgress = this.trackWetness;

    this.physicsCtx = {
      lengthMeters: opts.track.lengthMeters,
      widthMeters: opts.track.widthMeters,
      getHalfWidthAt: (t) => opts.track.getHalfWidthAt(t),
      getBarrierHalfWidthAt: (t, side) => opts.track.getBarrierHalfWidthAt(t, side),
      sampleAt: (t, out) => opts.track.sampleAt(t, out),
      projectWorldToTrack: (wx, wz, ht, out, outP) => opts.track.projectWorldToTrack(wx, wz, ht, out, outP),
      pitLane: opts.track.data.pitLane,
      weather: this.weather,
      weatherGripMult: this.weather === 'WET' ? 0.64 : this.weather === 'DAMP' ? 0.80 : 1.0,
      slipstreamBonus: 0,
      speedCapMs: undefined,
      getSurfaceAt: (t, lat) => opts.track.getSurfaceAt(t, lat),
      rewardPitBonusSec: 0,
      isRaceSession: opts.sessionMode === 'RACE',
      isQualifyingSession: opts.sessionMode === 'QUALIFYING',
      fullGpDistM:
        opts.sessionMode === 'RACE'
          ? Math.max(2, opts.totalLaps) * opts.track.lengthMeters
          : opts.track.data.id === 'monaco'
            ? 260000
            : 305000,
    };

    // Build all 22 entries and map each team to its exact garage boxStopT along the pit building!
    const flat: GridRacer[] = [];
    let playerRef: GridRacer | null = null;
    const pit = opts.track.data.pitLane;
    const entryPadT = Math.min(0.015, 34 / Math.max(500, opts.track.lengthMeters));
    const garageStartT = wrapT(pit.entryLineT + entryPadT);
    const pitSpanT = Math.max(0.012, forwardDeltaT(garageStartT, pit.exitLineT) - 0.008);
    const numTeams = Math.max(1, opts.teams.length);

    for (let teamIdx = 0; teamIdx < opts.teams.length; teamIdx++) {
      const team = opts.teams[teamIdx];
      const boxFrac = getTeamGarageFrac(opts.track.data.id, teamIdx, numTeams);
      const teamBoxT = wrapT(garageStartT + boxFrac * pitSpanT);
      const colorHex = parseInt(team.livery.primary.replace('#', ''), 16);
      const secondaryHex = parseInt(team.livery.secondary.replace('#', ''), 16);
      const accentHex = parseInt(team.livery.accent.replace('#', ''), 16);
      const badgeHex = pickTeamBadgeHex(team.livery);
      for (const drv of team.drivers) {
        const isPlayer = team.id === opts.playerTeamId && drv.id === opts.playerDriverId;
        const r: GridRacer = {
          isPlayer,
          driverId: drv.id,
          driverCode: drv.code,
          driverName: drv.name,
          number: drv.number,
          teamId: team.id,
          teamShortName: team.shortName,
          colorHex,
          secondaryHex,
          accentHex,
          badgeHex,
          paceMult: drv.paceMult,
          wetSkill: drv.wetSkill,
          errorRate: drv.errorRate,
          aggression: drv.aggression ?? 0.80,
          defendSkill: drv.defendSkill ?? 0.80,
          reliabilityPu: team.reliability.puFailureProb,
          reliabilityChassis: team.reliability.chassisFailureProb,
          undercutAggression: team.strategy.undercutAggression,
          fakePitProb: team.strategy.fakePitProb,
          state: createInitialCarState({
            t: 0,
            lateralOffset: 0,
            compound:
              this.weather === 'WET'
                ? 'WET'
                : this.weather === 'DAMP'
                  ? 'INTER'
                  : isPlayer || opts.sessionMode === 'QUALIFYING'
                    ? 'SOFT'
                    : (drv.number % 2 === 0 ? 'SOFT' : 'MEDIUM'),
            teamBaseStopSec: team.pitCrew.baseStopSec,
            pitCrewErrorProb: team.pitCrew.errorProb,
            teamPerf: team.performance,
          }),
          brain: 'START_AVOID',
          preferredLane: 0,
          defendUsed: false,
          defendLane: 0,
          defendHoldSec: 0,
          defendCooldownSec: 0,
          errorTimerSec: 0,
          wheelSpin: 0,
          startReactionSec: 0.075 + Math.random() * 0.075,
          fakePitAnnounced: false,
          bestQualiLapSec: null,
          defendUsedThisStraight: false,
          smoothedTargetLat: 0,
          prevSteer: 0,
          passCommitLane: null,
          passCommitTimerSec: 0,
          defendActiveOnStraight: false,
          straightLaneMoves: 0,
          passCommitSide: 0,
          passTargetId: null,
          towTargetId: null,
          towLockedLat: null,
          cornerTravelSec: 0,
          prevOffTrack: false,
          straightWeaveAnchorLat: 0,
          straightWeaveDir: 0,
          straightWeaveMoves: 0,
          straightWeaveWindowSec: 0,
          weaveWarnings: 0,
          weavePenaltyCooldownSec: 0,
          qualiRunState: isPlayer ? 'FLYING' : 'OUT_LAP',
          qualiEliminated: false,
          qualiEliminatedIn: null,
          qualiLockedPos: null,
          qualiLockedBestLapSec: null,
          teamOrderYieldTargetId: null,
          teamOrderYieldSide: 0,
          activeLine: 0,
          prevLine: 0,
          lineBlend: 1,
          committedCornerId: -1,
          lineSelectSeed: ((drv.number * 37 + flat.length * 13) % 97) / 97,
          diveTendency: clamp(0.35 + (drv.aggression ?? 0.8) * 0.55 + ((drv.number * 11) % 10) * 0.015, 0.25, 0.98),
          switchbackTendency: clamp(0.30 + (drv.paceMult - 0.96) * 6.0 + ((drv.number * 17) % 10) * 0.02, 0.22, 0.95),
          exitDefendTendency: clamp(0.32 + (drv.defendSkill ?? 0.8) * 0.58 + ((drv.number * 7) % 10) * 0.012, 0.25, 0.96),
        };
        r.state.teamPitBoxT = teamBoxT;
        flat.push(r);
        if (isPlayer) playerRef = r;
      }
    }

    if (!playerRef) {
      playerRef = flat[0];
      playerRef.isPlayer = true;
    }
    this.player = playerRef;

    // Order grid: carry over Qualifying results when requested, or apply custom Race starting position!
    const useQualiGrid =
      opts.sessionMode === 'RACE' &&
      opts.startingGridMode === 'QUALI' &&
      opts.qualifyingGrid &&
      opts.qualifyingGrid.length > 0;
    if (useQualiGrid) {
      const orderMap = new Map(opts.qualifyingGrid!.map((s) => [s.driverId, s.position]));
      flat.sort((a, b) => (orderMap.get(a.driverId) ?? 99) - (orderMap.get(b.driverId) ?? 99));
    } else {
      // Natural team-pace order with player inserted at exact custom grid position (1..22)
      flat.sort((a, b) => b.paceMult * b.state.teamPerf.highSpeedCorner - a.paceMult * a.state.teamPerf.highSpeedCorner);
      const pIdx = flat.indexOf(this.player);
      if (opts.sessionMode === 'RACE' && pIdx >= 0) {
        const targetSlot = Math.max(0, Math.min(flat.length - 1, (opts.customGridPosition ?? 10) - 1));
        flat.splice(pIdx, 1);
        flat.splice(targetSlot, 0, this.player);
      }
    }

    const lenM = opts.track.lengthMeters;
    let curvSum = 0;
    for (let k = 0; k < 64; k++) {
      opts.track.sampleAt(k / 64, this.tmpSample);
      curvSum += Math.abs(this.tmpSample.curv);
    }
    const avgCurv = curvSum / 64;
    // Maps Monza (low avgCurv ~0.0029 -> ~13.4 s/km = 78-82s) to Monaco (high avgCurv ~0.0111 -> ~17.2 s/km)
    const secPerKm = clamp(11.4 + avgCurv * 520, 13.4, 21.0);
    const baseEstLapSec =
      this.aiDifficulty === 'REAL'
        ? (REAL_F1_POLE_SEC[opts.track.data.id] ?? opts.track.data.lengthKm * secPerKm)
        : opts.track.data.lengthKm * secPerKm;
    this.baseEstLapSec = baseEstLapSec;
    this.avgLapSpeedMs = lenM / Math.max(40, baseEstLapSec);
    if (opts.sessionMode === 'RACE') {
      // Authentic 2x2 standing starting grid safely behind the start gantry
      const spacingM = 8.2;
      for (let i = 0; i < flat.length; i++) {
        const r = flat[i];
        const backM = (i + 1) * spacingM + 4;
        r.state.t = wrapT(1.0 - backM / lenM);
        r.state.lateralOffset = i % 2 === 0 ? -2.8 : 2.8;
        r.startingGridPos = i + 1;
        this.aiGridSlots.set(r.driverId, { t: r.state.t, lat: r.state.lateralOffset });
        if (r.isPlayer) {
          this.playerGridSlotT = r.state.t;
          this.playerGridSlotLat = r.state.lateralOffset;
        }
        r.smoothedTargetLat = r.state.lateralOffset;
        r.preferredLane = r.state.lateralOffset;
        r.state.lap = 1;
        r.state.totalProgress = -backM / lenM;
        if (r.isPlayer) {
          r.state.tcAbsLevel = this.assistMode === 'SIM' ? 'OFF' : this.assistMode === 'EASY' ? 'HIGH' : 'LOW';
        } else {
          r.state.tcAbsLevel = 'LOW';
        }
        r.state.vLong = r.state.speedMs;
        syncWorldFromTrack(r.state, this.physicsCtx);
        this.racers.push(r);
      }
    } else {
      for (const r of flat) this.racers.push(r);
      if (opts.sessionMode === 'QUALIFYING') {
        this.qualiPhase = 'QUALI';
        this.qualiCutPosition = null;
      }
      this.setupNonRaceGrid(true);
    }

    // Put Race into clean 5-red-light start sequence with randomized F1 hold; Practice/Quali go green immediately
    if (opts.sessionMode === 'RACE') {
      this.raceStarted = false;
      this.lightsTimerSec = 0;
      this.lightsOutAtSec = 4.35 + Math.random() * 2.65;
      this.lightsLit = 0;
      this.jumpStartPenalty = false;
      this.playerReactionSec = null;
      this.launchBannerTimerSec = 0;
      this.launchRpmNorm = 0.22;
      this.launchClutchHeld = false;
      this.launchPhase = 'COUNTDOWN';
      this.launchClutchEngaged = false;
      this.launchResolved = false;
      this.launchQuality = 'NONE';
      this.flag = 'NONE';
    } else {
      this.raceStarted = true;
      this.lightsLit = 0;
      this.launchPhase = 'HIDDEN';
      this.launchResolved = true;
      this.flag = 'GREEN';
    }
  }

  public getTrackLength(): number {
    return this.track.lengthMeters;
  }

  private getSafeLatBoundsAt(t: number): { minLat: number; maxLat: number } {
    const wt = wrapT(t);
    const hw = this.track.getHalfWidthAt(wt);
    const pit = this.track.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const lenM = this.track.lengthMeters;
    this.track.sampleAt(wt, this.tmpSample);
    const localCurv = this.tmpSample.curv;
    const insideSign = Math.abs(localCurv) > 0.012 ? Math.sign(localCurv) : 0;
    let mn = -1.0;
    let mx = 1.0;
    for (const s of [-1, 1] as const) {
      const bSide = this.track.getBarrierHalfWidthAt ? this.track.getBarrierHalfWidthAt(wt, s) : hw + 4.0;
      const wallSafe = Math.max(0.8, bSide - 1.56);
      const surfEdge = this.track.getSurfaceAt(wt, s * (hw + 0.18));
      const surfOuter = this.track.getSurfaceAt(wt, s * (hw + 0.55));
      const surfFar = this.track.getSurfaceAt(wt, s * (hw + 0.92));
      void surfFar;
      const isInnerApex = insideSign !== 0 && s === insideSign && bSide - hw >= 2.15;
      let bound: number;
      if (bSide - hw < 2.4 || hw < 5.2) {
        bound = Math.min(hw - (isInnerApex ? 1.08 : 1.28), wallSafe);
      } else if (
        (surfEdge === 'kerb' || surfEdge === 'painted') &&
        (surfOuter === 'kerb' || surfOuter === 'painted')
      ) {
        bound = Math.min(hw - (isInnerApex ? 0.50 : 0.62), wallSafe);
      } else if (surfEdge === 'kerb' || surfEdge === 'painted') {
        bound = Math.min(hw - (isInnerApex ? 0.72 : 0.92), wallSafe);
      } else {
        bound = Math.min(hw - (isInnerApex ? 1.15 : 1.38), wallSafe);
      }
      bound = Math.max(0.8, bound);
      if (s < 0) mn = -bound;
      else mx = bound;
    }
    if (isInRangeT(wt, wrapT(pit.entryT - 35 / lenM), pit.entryLineT)) {
      const pitSafe = Math.max(1.0, hw - 1.45);
      if (pitDir > 0) mx = Math.min(mx, pitSafe);
      else mn = Math.max(mn, -pitSafe);
    }
    return { minLat: mn, maxLat: mx };
  }

  private precomputeIdealRacingLine(): void {
    const N = this.idealN;
    const M = 512;
    const lenM = this.track.lengthMeters;
    const ds0 = Math.max(1.0, lenM / M);

    const cxM = new Float64Array(M);
    const czM = new Float64Array(M);
    const rxM = new Float64Array(M);
    const rzM = new Float64Array(M);
    const trkCurvM = new Float64Array(M);
    const wLenM = new Float64Array(M);
    const boundL = new Float64Array(M);
    const boundR = new Float64Array(M);
    const minLatM = new Float64Array(M);
    const maxLatM = new Float64Array(M);

    for (let i = 0; i < M; i++) {
      const t = i / M;
      this.track.sampleAt(t, this.tmpSample);
      cxM[i] = this.tmpSample.px;
      czM[i] = this.tmpSample.pz;
      rxM[i] = this.tmpSample.rx;
      rzM[i] = this.tmpSample.rz;
      trkCurvM[i] = Math.abs(this.tmpSample.curv);
      const b = this.getSafeLatBoundsAt(t);
      boundL[i] = -b.minLat;
      boundR[i] = b.maxLat;
    }

    for (let i = 0; i < M; i++) {
      const smC =
        (trkCurvM[(i - 2 + M) % M] +
          trkCurvM[(i - 1 + M) % M] +
          trkCurvM[i] +
          trkCurvM[(i + 1) % M] +
          trkCurvM[(i + 2) % M]) *
        0.2;
      wLenM[i] = 0.000015 + (smC > 0.025 ? 0.0028 * clamp((smC - 0.025) / 0.018, 0, 1) : 0);
    }

    // 2-pass inward ramp-rate smoothing: eliminates kerb step-cliffs without ever expanding into grass/gravel!
    const maxStep = 0.045 * ds0;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < M; i++) {
        const p = (i - 1 + M) % M;
        boundL[i] = Math.min(boundL[i], boundL[p] + maxStep);
        boundR[i] = Math.min(boundR[i], boundR[p] + maxStep);
      }
      for (let i = M - 1; i >= 0; i--) {
        const n = (i + 1) % M;
        boundL[i] = Math.min(boundL[i], boundL[n] + maxStep);
        boundR[i] = Math.min(boundR[i], boundR[n] + maxStep);
      }
    }
    for (let i = 0; i < M; i++) {
      minLatM[i] = -boundL[i];
      maxLatM[i] = boundR[i];
    }

    // Exact multi-chord Menger minimum-curvature + curvature-gated hairpin apex pull FISTA solver with restart
    const latM = new Float64Array(M);
    const yLat = new Float64Array(M);
    const prevLat = new Float64Array(M);
    const pxM = new Float64Array(M);
    const pzM = new Float64Array(M);
    const gx = new Float64Array(M);
    const gz = new Float64Array(M);
    const grad = new Float64Array(M);
    const strides: ReadonlyArray<readonly [number, number]> = [
      [1, 1.0],
      [2, 0.85],
      [4, 0.65],
      [8, 0.45],
      [12, 0.28],
    ];
    const step = 6000 * Math.pow(ds0 / 10, 4);

    for (let it = 0; it < 360; it++) {
      for (let i = 0; i < M; i++) {
        pxM[i] = cxM[i] + rxM[i] * yLat[i];
        pzM[i] = czM[i] + rzM[i] * yLat[i];
        gx[i] = 0;
        gz[i] = 0;
      }
      for (let si = 0; si < strides.length; si++) {
        const h = strides[si][0];
        const w = strides[si][1];
        for (let i = 0; i < M; i++) {
          const a = (i - h + M) % M;
          const b = i;
          const c = (i + h) % M;
          const ux = pxM[b] - pxM[a];
          const uz = pzM[b] - pzM[a];
          const vx = pxM[c] - pxM[b];
          const vz = pzM[c] - pzM[b];
          const wx = pxM[c] - pxM[a];
          const wz = pzM[c] - pzM[a];
          const lu2 = Math.max(0.25, ux * ux + uz * uz);
          const lv2 = Math.max(0.25, vx * vx + vz * vz);
          const lw2 = Math.max(0.25, wx * wx + wz * wz);
          const lu = Math.sqrt(lu2);
          const lv = Math.sqrt(lv2);
          const lw = Math.sqrt(lw2);
          const D = lu * lv * lw;
          const k = (2 * (ux * vz - uz * vx)) / D;
          const k2 = k * k;
          const dJdk = w * (2 * k + 180 * k * k2);
          const invD2 = (2 * dJdk) / D;
          const ku = (dJdk * k) / lu2;
          const kv = (dJdk * k) / lv2;
          const kw = (dJdk * k) / lw2;
          const gux = invD2 * vz - ku * ux;
          const guz = -invD2 * vx - ku * uz;
          const gvx = -invD2 * uz - kv * vx;
          const gvz = invD2 * ux - kv * vz;
          const gwx = -kw * wx;
          const gwz = -kw * wz;
          gx[a] -= gux + gwx;
          gz[a] -= guz + gwz;
          gx[b] += gux - gvx;
          gz[b] += guz - gvz;
          gx[c] += gvx + gwx;
          gz[c] += gvz + gwz;
        }
      }
      // Curvature-gated arc-length gradient: keeps fast sweepers out-in-out while pulling 180° hairpins to inside apex
      for (let i = 0; i < M; i++) {
        const nxt = (i + 1) % M;
        const dx = pxM[nxt] - pxM[i];
        const dz = pzM[nxt] - pzM[i];
        const l = Math.max(0.5, Math.hypot(dx, dz));
        const wl = 0.5 * (wLenM[i] + wLenM[nxt]);
        const fx = (wl * dx) / l;
        const fz = (wl * dz) / l;
        gx[i] -= fx;
        gz[i] -= fz;
        gx[nxt] += fx;
        gz[nxt] += fz;
      }
      let maxG = 0;
      for (let i = 0; i < M; i++) {
        const pm = (i - 1 + M) % M;
        const pp = (i + 1) % M;
        grad[i] = gx[i] * rxM[i] + gz[i] * rzM[i] + 1e-6 * (2 * yLat[i] - yLat[pm] - yLat[pp]);
        const ag = Math.abs(grad[i]);
        if (ag > maxG) maxG = ag;
      }
      const effStep = Math.min(step, 0.35 / Math.max(1e-9, maxG));
      for (let i = 0; i < M; i++) {
        prevLat[i] = latM[i];
        const next = yLat[i] - effStep * grad[i];
        latM[i] = next < minLatM[i] ? minLatM[i] : next > maxLatM[i] ? maxLatM[i] : next;
      }
      let dot = 0;
      for (let i = 0; i < M; i++) dot += (yLat[i] - latM[i]) * (latM[i] - prevLat[i]);
      const beta = dot > 0 ? 0 : 0.85;
      for (let i = 0; i < M; i++) {
        const y = latM[i] + beta * (latM[i] - prevLat[i]);
        yLat[i] = y < minLatM[i] ? minLatM[i] : y > maxLatM[i] ? maxLatM[i] : y;
      }
    }

    // Periodic Catmull-Rom cubic upsampling M=512 -> idealN=1024 clamped to smooth ramped bounds
    const px = new Float64Array(N);
    const pz = new Float64Array(N);
    const txArr = new Float64Array(N);
    const tzArr = new Float64Array(N);
    const rxArr = new Float64Array(N);
    const rzArr = new Float64Array(N);
    const bank = new Float64Array(N);
    const trkCurvN = new Float64Array(N);
    const ds = new Float64Array(N);
    const rawCurv = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const f = (i / N) * M;
      const i1 = Math.floor(f) % M;
      const i0 = (i1 - 1 + M) % M;
      const i2 = (i1 + 1) % M;
      const i3 = (i1 + 2) % M;
      const u = f - Math.floor(f);
      const u2 = u * u;
      const u3 = u2 * u;
      const cat =
        0.5 *
        (2 * latM[i1] +
          (-latM[i0] + latM[i2]) * u +
          (2 * latM[i0] - 5 * latM[i1] + 4 * latM[i2] - latM[i3]) * u2 +
          (-latM[i0] + 3 * latM[i1] - 3 * latM[i2] + latM[i3]) * u3);
      const mn = minLatM[i1] + (minLatM[i2] - minLatM[i1]) * u;
      const mx = maxLatM[i1] + (maxLatM[i2] - maxLatM[i1]) * u;
      this.safeMinLatLut[i] = mn;
      this.safeMaxLatLut[i] = mx;
      const lat = clamp(cat, mn, mx);
      this.idealLat[i] = lat;
      this.track.sampleAt(i / N, this.tmpSample);
      txArr[i] = this.tmpSample.tx;
      tzArr[i] = this.tmpSample.tz;
      rxArr[i] = this.tmpSample.rx;
      rzArr[i] = this.tmpSample.rz;
      bank[i] = this.tmpSample.bankRad;
      trkCurvN[i] = this.tmpSample.curv;
      px[i] = this.tmpSample.px + this.tmpSample.rx * lat;
      pz[i] = this.tmpSample.pz + this.tmpSample.rz * lat;
    }

    // World driven segment lengths, signed chord curvature & exact path tangent slope
    const dsNom = Math.max(1.0, lenM / N);
    const spanWide = Math.max(2, Math.round(15.0 / dsNom));
    const spanMed = Math.max(2, Math.round(10.0 / dsNom));
    const spanTight = Math.max(1, Math.round(6.0 / dsNom));
    const calcChordCurv = (pxA: Float64Array, pzA: Float64Array, i: number, sp: number): number => {
      const a = (i - sp + N) % N;
      const b = (i + sp) % N;
      const v1x = pxA[i] - pxA[a];
      const v1z = pzA[i] - pzA[a];
      const v2x = pxA[b] - pxA[i];
      const v2z = pzA[b] - pzA[i];
      const l1 = Math.max(0.5, Math.hypot(v1x, v1z));
      const l2 = Math.max(0.5, Math.hypot(v2x, v2z));
      const t1x = v1x / l1;
      const t1z = v1z / l1;
      const t2x = v2x / l2;
      const t2z = v2z / l2;
      return ((t2x - t1x) * (-t1z) + (t2z - t1z) * t1x) / (0.5 * (l1 + l2));
    };

    const solveLineKinematics = (latIn: ArrayLike<number>, lut: LineLut): number => {
      for (let i = 0; i < N; i++) {
        const lat = clamp(latIn[i], this.safeMinLatLut[i], this.safeMaxLatLut[i]);
        lut.lat[i] = lat;
        this.track.sampleAt(i / N, this.tmpSample);
        px[i] = this.tmpSample.px + this.tmpSample.rx * lat;
        pz[i] = this.tmpSample.pz + this.tmpSample.rz * lat;
      }
      for (let i = 0; i < N; i++) {
        const nxt = (i + 1) % N;
        ds[i] = Math.max(0.5, Math.hypot(px[nxt] - px[i], pz[nxt] - pz[i]));
        const kw = calcChordCurv(px, pz, i, spanWide);
        const km = calcChordCurv(px, pz, i, spanMed);
        const kt = calcChordCurv(px, pz, i, spanTight);
        const blend = clamp((Math.abs(km) - 0.022) / 0.016, 0, 1);
        rawCurv[i] = kw * (1 - blend) + kt * blend;
      }
      for (let i = 0; i < N; i++) {
        const cSm = 0.25 * rawCurv[(i - 1 + N) % N] + 0.5 * rawCurv[i] + 0.25 * rawCurv[(i + 1) % N];
        lut.curv[i] = clamp(cSm, -0.14, 0.14);
        const m2 = (i - 2 + N) % N;
        const p2 = (i + 2) % N;
        const dpx = px[p2] - px[m2];
        const dpz = pz[p2] - pz[m2];
        lut.slope[i] = clamp(Math.atan2(dpx * rxArr[i] + dpz * rzArr[i], dpx * txArr[i] + dpz * tzArr[i]), -0.28, 0.28);
      }

      const v = new Float64Array(N);
      const envG = 1.00;
      const m = 18.4;
      for (let i = 0; i < N; i++) {
        let absC = Math.abs(lut.curv[i]);
        const nxtC = lut.curv[(i + spanTight) % N];
        // Light S-bend transient weight-transfer factor ONLY on actual straightened path curvature
        if (lut.curv[i] * nxtC < 0 && absC > 0.028 && Math.abs(nxtC) > 0.028) {
          absC *= 1.12;
        }
        if (absC < 0.001) {
          v[i] = 99;
          continue;
        }
        let vc = 45;
        for (let k = 0; k < 4; k++) {
          const aeroSq = Math.min(1.52, (vc / 75) * (vc / 75));
          const aeroA = 3.88 * 9.81 * aeroSq;
          const fCap = 0.482 * m * Math.pow((0.482 * m + 0.43 * aeroA) / (0.482 * m), 0.90) * envG;
          const rCap = 0.518 * m * Math.pow((0.518 * m + 0.57 * aeroA) / (0.518 * m), 0.90) * envG;
          const bankHelp =
            Math.abs(bank[i]) > 0.002
              ? -Math.sin(bank[i]) * 9.81 * Math.sign(lut.curv[i])
              : 0;
          vc = clamp(Math.sqrt(Math.max(4, fCap + rCap + bankHelp) / absC), 10, 99);
        }
        // Genuine flat-out fast corners & straightened chicanes!
        if (vc >= 80.5 && absC <= 0.0175) {
          v[i] = 99;
        } else {
          const hwHere = this.track.getHalfWidthAt(i / N);
          const margin =
            hwHere < 5.2 && absC > 0.022
              ? 0.85
              : absC > 0.036
                ? 0.90
                : absC > 0.022
                  ? 0.94
                  : 0.992;
          v[i] = vc * margin;
        }
      }
      for (let pass = 0; pass < 2; pass++) {
        for (let i = N - 1; i >= 0; i--) {
          const nxt = (i + 1) % N;
          const vRef = v[nxt];
          const vMid = Math.min(92, vRef + 1.8);
          const aeroSq = Math.min(1.52, (vMid / 75) * (vMid / 75));
          const aeroDragB = 0.000738 * vMid * vMid;
          const engBrkB = 2.6 + 3.8 * Math.min(1, vMid / 85);
          const aBrk = (17.6 + 3.95 * 3.88 * aeroSq) * 0.96 + 0.88 * (aeroDragB + engBrkB);
          v[i] = Math.min(v[i], Math.sqrt(vRef * vRef + 2 * aBrk * ds[i]));
        }
      }
      const vEst = new Float64Array(v);
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < N; i++) {
          const nxt = (i + 1) % N;
          const sp = vEst[i];
          const drive = Math.min(20.5, 680 / Math.max(12, sp)) - 0.000738 * 0.86 * sp * sp;
          vEst[nxt] = Math.min(vEst[nxt], Math.sqrt(Math.max(1, sp * sp + 2 * Math.max(1.4, drive) * ds[i])));
        }
      }
      let lapSec = 0;
      const fillRef = lut === this.racingLines[0];
      for (let i = 0; i < N; i++) {
        lut.speed[i] = v[i];
        if (fillRef) this.refTimeFrac[i] = lapSec;
        lapSec += ds[i] / Math.max(5, vEst[i]);
      }
      if (fillRef && lapSec > 1e-3) {
        for (let i = 0; i < N; i++) this.refTimeFrac[i] /= lapSec;
      }
      return lapSec;
    };

    // Solve Line 0 (OPTIMAL Menger minimum-curvature line)
    const optLapSec = solveLineKinematics(this.idealLat, this.racingLines[0]);

    // Extract CornerZone topology from Line 0
    const rawCorners: Array<{ sIdx: number; eIdx: number; apexIdx: number; dir: -1 | 1; peakC: number; minV: number }> = [];
    let cStart = -1;
    let cDir: -1 | 1 = 1;
    let cPeak = 0;
    let cApex = 0;
    let cMinV = 999;
    const thrC = 0.013;
    for (let i = 0; i < N; i++) {
      const cv = this.idealCurv[i];
      const ac = Math.abs(cv);
      const sd: -1 | 1 = cv >= 0 ? 1 : -1;
      if (ac > thrC) {
        if (cStart < 0) {
          cStart = i;
          cDir = sd;
          cPeak = ac;
          cApex = i;
          cMinV = this.idealSpeedBase[i];
        } else if (sd === cDir) {
          if (ac > cPeak) {
            cPeak = ac;
            cApex = i;
          }
          if (this.idealSpeedBase[i] < cMinV) cMinV = this.idealSpeedBase[i];
        } else {
          rawCorners.push({ sIdx: cStart, eIdx: (i - 1 + N) % N, apexIdx: cApex, dir: cDir, peakC: cPeak, minV: cMinV });
          cStart = i;
          cDir = sd;
          cPeak = ac;
          cApex = i;
          cMinV = this.idealSpeedBase[i];
        }
      } else if (cStart >= 0) {
        rawCorners.push({ sIdx: cStart, eIdx: (i - 1 + N) % N, apexIdx: cApex, dir: cDir, peakC: cPeak, minV: cMinV });
        cStart = -1;
      }
    }
    if (cStart >= 0) {
      rawCorners.push({ sIdx: cStart, eIdx: N - 1, apexIdx: cApex, dir: cDir, peakC: cPeak, minV: cMinV });
    }
    // Merge same-sign segments separated by < 22m
    const merged: typeof rawCorners = [];
    for (const rc of rawCorners) {
      const prev = merged[merged.length - 1];
      if (prev && prev.dir === rc.dir && forwardDeltaT(prev.eIdx / N, rc.sIdx / N) * lenM < 22) {
        prev.eIdx = rc.eIdx;
        if (rc.peakC > prev.peakC) {
          prev.peakC = rc.peakC;
          prev.apexIdx = rc.apexIdx;
        }
        prev.minV = Math.min(prev.minV, rc.minV);
      } else {
        merged.push({ ...rc });
      }
    }
    this.corners = [];
    let t1Assigned = false;
    for (let k = 0; k < merged.length; k++) {
      const c = merged[k];
      const nxt = merged[(k + 1) % merged.length];
      const gapToNextM = forwardDeltaT(c.eIdx / N, nxt.sIdx / N) * lenM;
      const isChicane = c.dir !== nxt.dir && gapToNextM < 45;
      const apexT = c.apexIdx / N;
      const isTurn1 = !t1Assigned && apexT > 0.015 && c.minV < 65;
      if (isTurn1) t1Assigned = true;
      this.corners.push({
        id: k,
        entryT: c.sIdx / N,
        apexT,
        exitT: c.eIdx / N,
        turnDir: c.dir,
        peakCurv: c.peakC * c.dir,
        minSpeedMs: c.minV,
        isTurn1,
        isChicane,
        isHeavyBraking: c.minV < 48,
        exitStraightM: Math.max(0, Math.min(lenM * 0.4, gapToNextM)),
      });
    }

    // Build smooth periodic helper for alternate racing lines 1 (INSIDE), 2 (OUTSIDE), 3 (SWITCHBACK)
    const smoothPeriodic = (arr: Float64Array, passes: number): void => {
      const tmp = new Float64Array(N);
      for (let p = 0; p < passes; p++) {
        for (let i = 0; i < N; i++) {
          tmp[i] = 0.25 * arr[(i - 1 + N) % N] + 0.5 * arr[i] + 0.25 * arr[(i + 1) % N];
        }
        for (let i = 0; i < N; i++) {
          arr[i] = clamp(tmp[i], this.safeMinLatLut[i], this.safeMaxLatLut[i]);
        }
      }
    };

    const latInside = new Float64Array(this.idealLat);
    const latOutside = new Float64Array(this.idealLat);
    const latSwitch = new Float64Array(this.idealLat);

    const smoothstepLocal = (x: number): number => {
      const cx = x < 0 ? 0 : x > 1 ? 1 : x;
      return cx * cx * (3 - 2 * cx);
    };

    const C = this.corners.length;
    for (let ci = 0; ci < C; ci++) {
      const c = this.corners[ci];
      const prev = this.corners[(ci - 1 + C) % C];
      const next = this.corners[(ci + 1) % C];
      const prevGapM = C > 1 ? forwardDeltaT(prev.exitT, c.entryT) * lenM : 200;
      const nextGapM = C > 1 ? forwardDeltaT(c.exitT, next.entryT) * lenM : 200;
      const d = c.turnDir; // +1 right turn, -1 left turn
      const inEntryM = clamp(prevGapM * 0.48, 8, c.isHeavyBraking ? 115 : 80);
      const inExitM = clamp(nextGapM * 0.42, 4, 34);
      const outEntryM = clamp(prevGapM * 0.44, 8, 60);
      const outExitM = clamp(nextGapM * 0.42, 4, 30);
      const swEntryM = clamp(prevGapM * 0.45, 8, 68);
      const swExitM = clamp(nextGapM * 0.58, 8, 88);
      const cornerSpanM = Math.max(8, forwardDeltaT(c.entryT, c.exitT) * lenM);
      const lateApexShiftM = clamp(5 + (c.isHeavyBraking ? 4 : 2), 4, Math.min(11, cornerSpanM * 0.32));
      const lateApexT = wrapT(c.apexT + lateApexShiftM / lenM);

      const applyEnvelope = (
        arr: Float64Array,
        startT: number,
        endT: number,
        fn: (u: number, idx: number, opt: number, mn: number, mx: number) => number
      ): void => {
        const span = Math.max(1e-4, forwardDeltaT(startT, endT));
        const steps = Math.max(4, Math.ceil(span * N));
        for (let s = 0; s <= steps; s++) {
          const u = s / steps;
          const t = wrapT(startT + u * span);
          const idx = Math.floor(t * N) % N;
          const opt = this.idealLat[idx];
          arr[idx] = clamp(fn(u, idx, opt, this.safeMinLatLut[idx], this.safeMaxLatLut[idx]), this.safeMinLatLut[idx], this.safeMaxLatLut[idx]);
        }
      };

      // Line 1: INSIDE defensive / dive-bomb apex line (moves inside early in braking, holds tight on inner kerb through apex, releases smoothly on exit!)
      applyEnvelope(latInside, wrapT(c.entryT - inEntryM / lenM), wrapT(c.exitT + inExitM / lenM), (u, _idx, opt, mn, mx) => {
        const env =
          u < 0.24
            ? smoothstepLocal(u / 0.24)
            : u > 0.66
              ? 1 - smoothstepLocal((u - 0.66) / 0.34)
              : 1.0;
        const target = d > 0 ? mx - 0.10 : mn + 0.10;
        return opt + (target - opt) * env * 0.96;
      });

      // Line 2: OUTSIDE high-momentum carry (stays >= 1.15m inside extreme outer limit to prevent runoff pushes!)
      applyEnvelope(latOutside, wrapT(c.entryT - outEntryM / lenM), wrapT(c.exitT + outExitM / lenM), (u, _idx, opt, mn, mx) => {
        const env = 0.5 * (1 - Math.cos(Math.PI * 2 * u));
        const shift = -d * 2.4;
        const target = d > 0 ? Math.max(mn + 1.15, opt + shift) : Math.min(mx - 1.15, opt + shift);
        return opt + (target - opt) * env * 0.88;
      });

      // Line 3: SWITCHBACK V-line (controlled wide entry -> gentle rotation to apex -> long straight-out exit drive!)
      const swStartT = wrapT(c.entryT - swEntryM / lenM);
      const swEndT = wrapT(c.exitT + swExitM / lenM);
      const swSpan = Math.max(1e-4, forwardDeltaT(swStartT, swEndT));
      const apexFrac = clamp(forwardDeltaT(swStartT, lateApexT) / swSpan, 0.32, 0.68);
      applyEnvelope(latSwitch, swStartT, swEndT, (u, _idx, opt, mn, mx) => {
        const wideTarget = d > 0 ? Math.max(mn + 1.25, opt - d * 1.65) : Math.min(mx - 1.25, opt - d * 1.65);
        const insideTarget = d > 0 ? mx - 0.18 : mn + 0.18;
        const exitOuter = d > 0 ? Math.max(mn + 1.05, opt - d * 0.6) : Math.min(mx - 1.05, opt - d * 0.6);
        if (u < apexFrac) {
          const v = u / apexFrac;
          const entryWide = Math.sin(Math.min(1, v * 1.35) * Math.PI * 0.5);
          const cutIn = v > 0.35 ? smoothstepLocal((v - 0.35) / 0.65) : 0;
          const goal = wideTarget * (1 - cutIn) + insideTarget * cutIn;
          return opt + (goal - opt) * (0.20 + 0.80 * entryWide);
        }
        const v = (u - apexFrac) / Math.max(1e-4, 1 - apexFrac);
        const trackOut = smoothstepLocal(Math.min(1, v * 1.4));
        const backToOpt = v > 0.55 ? smoothstepLocal((v - 0.55) / 0.45) : 0;
        const target = insideTarget * (1 - trackOut) + exitOuter * trackOut;
        return target * (1 - backToOpt) + opt * backToOpt;
      });
    }

    smoothPeriodic(latInside, 3);
    smoothPeriodic(latOutside, 3);
    smoothPeriodic(latSwitch, 4);
    solveLineKinematics(latInside, this.racingLines[1]);
    solveLineKinematics(latOutside, this.racingLines[2]);
    solveLineKinematics(latSwitch, this.racingLines[3]);

    // Mild equal Real-F1 calibration ONLY if GeoJSON track geometry is slightly slow vs official 2026 F1 pole
    const poleSec = REAL_F1_POLE_SEC[this.track.data.id] ?? 85;
    const qualiEst = optLapSec * 0.945;
    const ratio = qualiEst / poleSec;
    this.realTrackGripComp = clamp(ratio > 0.97 ? 1 + (ratio - 0.97) * 1.35 : 1.0, 1.0, 1.16);
    this.realTrackPowerComp = clamp(ratio > 0.97 ? 1 + (ratio - 0.97) * 0.75 : 1.0, 1.0, 1.08);
  }

  private sampleSafeBounds(t: number): { minLat: number; maxLat: number } {
    const N = this.idealN;
    const f = wrapT(t) * N;
    const i0 = Math.floor(f) % N;
    const i1 = (i0 + 1) % N;
    const a = f - Math.floor(f);
    this.tmpBounds.minLat = this.safeMinLatLut[i0] + (this.safeMinLatLut[i1] - this.safeMinLatLut[i0]) * a;
    this.tmpBounds.maxLat = this.safeMaxLatLut[i0] + (this.safeMaxLatLut[i1] - this.safeMaxLatLut[i0]) * a;
    return this.tmpBounds;
  }

  /** Returns normalized cumulative lap-time fraction (0..1) along the optimal line at spline coordinate t. */
  public getRefTimeFracAt(t: number): number {
    const N = this.idealN;
    const f = wrapT(t) * N;
    const i0 = Math.floor(f) % N;
    const i1 = (i0 + 1) % N;
    const a = f - Math.floor(f);
    const v0 = this.refTimeFrac[i0];
    const v1 = i1 === 0 ? 1.0 : this.refTimeFrac[i1];
    return v0 + (v1 - v0) * a;
  }

  private sampleIdealLine(t: number): { lat: number; curv: number; slope: number; speed: number } {
    const N = this.idealN;
    const f = wrapT(t) * N;
    const i0 = Math.floor(f) % N;
    const i1 = (i0 + 1) % N;
    const a = f - Math.floor(f);
    this.tmpIdeal.lat = this.idealLat[i0] + (this.idealLat[i1] - this.idealLat[i0]) * a;
    this.tmpIdeal.curv = this.idealCurv[i0] + (this.idealCurv[i1] - this.idealCurv[i0]) * a;
    this.tmpIdeal.slope = this.idealSlopeRad[i0] + (this.idealSlopeRad[i1] - this.idealSlopeRad[i0]) * a;
    this.tmpIdeal.speed = this.idealSpeedBase[i0] + (this.idealSpeedBase[i1] - this.idealSpeedBase[i0]) * a;
    return this.tmpIdeal;
  }

  public sampleRacingLine(
    lineId: RacingLineId,
    t: number,
    out: { lat: number; curv: number; slope: number; speed: number }
  ): { lat: number; curv: number; slope: number; speed: number } {
    const lut = this.racingLines[lineId] ?? this.racingLines[0];
    const N = this.idealN;
    const f = wrapT(t) * N;
    const i0 = Math.floor(f) % N;
    const i1 = (i0 + 1) % N;
    const a = f - Math.floor(f);
    out.lat = lut.lat[i0] + (lut.lat[i1] - lut.lat[i0]) * a;
    out.curv = lut.curv[i0] + (lut.curv[i1] - lut.curv[i0]) * a;
    out.slope = lut.slope[i0] + (lut.slope[i1] - lut.slope[i0]) * a;
    out.speed = lut.speed[i0] + (lut.speed[i1] - lut.speed[i0]) * a;
    return out;
  }

  private sampleBlendedLine(
    fromId: RacingLineId,
    toId: RacingLineId,
    alpha: number,
    t: number,
    out: { lat: number; curv: number; slope: number; speed: number }
  ): { lat: number; curv: number; slope: number; speed: number } {
    const u = clamp(alpha, 0, 1);
    if (fromId === toId || u >= 0.999) {
      return this.sampleRacingLine(toId, t, out);
    }
    if (u <= 0.001) {
      return this.sampleRacingLine(fromId, t, out);
    }
    const su = u * u * (3 - 2 * u);
    const a = this.sampleRacingLine(fromId, t, this.tmpLineA);
    const b = this.sampleRacingLine(toId, t, this.tmpLineB);
    out.lat = a.lat + (b.lat - a.lat) * su;
    out.curv = a.curv + (b.curv - a.curv) * su;
    out.slope = a.slope + (b.slope - a.slope) * su;
    out.speed = a.speed + (b.speed - a.speed) * su;
    return out;
  }

  private getQualiStageEvolution(phase: 'QUALI' | 'Q1' | 'Q2' | 'Q3' = this.qualiPhase): number {
    return phase === 'Q1' ? 1.0 : phase === 'Q2' ? 0.994 : 0.988;
  }

  private computeSimulatedQualiLap(r: GridRacer, phase: 'QUALI' | 'Q1' | 'Q2' | 'Q3'): number {
    const stageEvo = this.getQualiStageEvolution(phase);
    const paceFactor = r.paceMult * (0.55 * r.state.teamPerf.highSpeedCorner + 0.45 * r.state.teamPerf.straightLine);
    return this.baseEstLapSec * stageEvo * (1.03 - (paceFactor - 0.90) * 0.14) + Math.random() * 0.35;
  }

  /** Curvature-aware scan picking a long straight/gentle sweep in the requested t-window (zero wall spawns!). */
  public findSafeStraightSpawnT(minT = 0.50, maxT = 0.88): number {
    const lenM = this.track.lengthMeters;
    const pit = this.track.data.pitLane;
    const pitStart = wrapT(pit.entryT - 0.03);
    const pitEnd = wrapT(pit.exitLineT + 0.025);
    let bestT = 0.52;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let t = minT; t <= maxT; t += 0.005) {
      const wt = wrapT(t);
      if (isInRangeT(wt, pitStart, pitEnd)) continue;
      let immCurv = 0;
      let lookCurv = 0;
      for (let dm = -15; dm <= 140; dm += 10) {
        this.track.sampleAt(wrapT(wt + dm / lenM), this.tmpSample);
        const ac = Math.abs(this.tmpSample.curv);
        if (dm >= 0 && dm <= 75 && ac > immCurv) immCurv = ac;
        if (ac > lookCurv) lookCurv = ac;
      }
      const score = immCurv * 2.4 + lookCurv;
      if (score < bestScore) {
        bestScore = score;
        bestT = wt;
      }
    }
    return bestT;
  }

  /**
   * Curvature-verified straight spawn in the final sector (last few corners) for fast Formation Lap.
   * Ensures enough room for the full 22-car formation pack, real corners ahead to warm tyres,
   * and zero wall/corner spawns on all 23 F1 circuits.
   */
  public findSafeFormationShortSpawnT(): number {
    const lenM = this.track.lengthMeters;
    const pit = this.track.data.pitLane;
    const pitStart = wrapT(pit.entryT - 0.025);
    const pitEnd = wrapT(pit.exitLineT + 0.025);
    const minDistM = Math.max(820, lenM * 0.18);
    const maxDistM = Math.min(2150, lenM * 0.44);
    const targetDistM = clamp(lenM * 0.28, 900, 1550);
    const minT = Math.max(0.50, 1.0 - maxDistM / lenM);
    const maxT = Math.min(0.86, 1.0 - minDistM / lenM);

    let bestT = clamp(1.0 - targetDistM / lenM, minT, maxT);
    let bestScore = Number.POSITIVE_INFINITY;
    for (let t = minT; t <= maxT; t += 0.004) {
      const wt = wrapT(t);
      if (isInRangeT(wt, pitStart, pitEnd)) continue;
      const distToFinishM = (1.0 - wt) * lenM;
      let immCurv = 0;
      let lookCurv = 0;
      for (let dm = -25; dm <= 170; dm += 10) {
        this.track.sampleAt(wrapT(wt + dm / lenM), this.tmpSample);
        const ac = Math.abs(this.tmpSample.curv);
        if (dm >= -20 && dm <= 115 && ac > immCurv) immCurv = ac;
        if (ac > lookCurv) lookCurv = ac;
      }
      // Require real corners remaining between spawn+90m and final straight so tyres warm meaningfully
      let remCornerCurv = 0;
      const remEndM = distToFinishM - 120;
      for (let dm = 90; dm < remEndM; dm += 25) {
        this.track.sampleAt(wrapT(wt + dm / lenM), this.tmpSample);
        const ac = Math.abs(this.tmpSample.curv);
        if (ac > remCornerCurv) remCornerCurv = ac;
      }
      const noCornerPenalty = remCornerCurv < 0.010 ? 0.045 : 0;
      const distPenalty = (Math.abs(distToFinishM - targetDistM) / 2500) * 0.004;
      const score = immCurv * 4.2 + lookCurv * 0.7 + distPenalty + noCornerPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestT = wt;
      }
    }
    return bestT;
  }

  private setupNonRaceGrid(seedBankers: boolean): void {
    const lenM = this.track.lengthMeters;
    const isQuali = this.sessionMode === 'QUALIFYING';
    const aiList = this.racers.filter((r) => !r.isPlayer && !r.qualiEliminated);
    const numAi = Math.max(1, aiList.length);
    const isQualiOutStart = isQuali && this.totalLaps >= 3;
    const safePlayerSpawnT = isQualiOutStart ? this.findSafeStraightSpawnT(0.50, 0.88) : wrapT(1.0 - (isQuali ? 155 : 145) / lenM);
    const spanStart = isQuali ? 0.06 : 0.055;
    const spanLen = isQuali ? 0.88 : 0.865;
    const qualiPlans: ReadonlyArray<'OUT_HOT_COOL' | 'OUT_HOT_HOT' | 'OUT_OUT_HOT'> = [
      'OUT_HOT_HOT',
      'OUT_HOT_COOL',
      'OUT_OUT_HOT',
    ];

    for (let aiIdx = 0; aiIdx < aiList.length; aiIdx++) {
      const r = aiList[aiIdx];
      let startT: number;
      if (isQualiOutStart) {
        startT = wrapT(safePlayerSpawnT + 0.09 + (aiIdx / numAi) * 0.82);
        if (Math.abs(deltaT(startT, safePlayerSpawnT)) < 0.045) {
          startT = wrapT(safePlayerSpawnT + 0.08 + aiIdx * 0.015);
        }
      } else {
        startT = wrapT(spanStart + (aiIdx / numAi) * spanLen);
      }
      let maxAbsC = 0;
      for (const dm of [0, 25, 50, 75]) {
        this.track.sampleAt(wrapT(startT + dm / lenM), this.tmpSample);
        maxAbsC = Math.max(maxAbsC, Math.abs(this.tmpSample.curv));
      }
      const safeCorner =
        maxAbsC > 0.0022 ? Math.sqrt((17.8 * 0.85) / Math.max(0.001, maxAbsC)) * 0.62 : 46;
      const startSpeedMs = clamp(safeCorner, 16, 46);
      r.state.t = startT;
      r.state.lateralOffset = 0;
      r.state.headingOffset = 0;
      r.smoothedTargetLat = 0;
      r.preferredLane = (aiIdx % 3 - 1) * 1.1;
      r.state.lap = 1;
      r.state.totalProgress = startT;
      r.state.speedMs = startSpeedMs;
      r.state.vLong = startSpeedMs;
      r.state.lapTimeSec = 0;
      r.state.sectorStartSec = 0;
      r.state.currentSectorIdx = 0;
      r.state.lapInvalidated = false;
      r.state.sectorTimesSec = [null, null, null];
      r.state.tyreWear = 0;
      r.state.tyreWearWheels = [0, 0, 0, 0];
      r.state.ersCharge = 100;
      r.state.pitState = 'ON_TRACK';
      r.state.frontWingDamage = 0;
      r.state.frontWingDamageL = 0;
      r.state.frontWingDamageR = 0;
      r.state.rearWingDamage = 0;
      r.state.sidepodDamageL = 0;
      r.state.sidepodDamageR = 0;
      r.state.floorDamage = 0;
      r.state.retired = false;
      r.state.retiredCleared = false;
      r.state.tcAbsLevel = 'LOW';
      r.defendUsedThisStraight = false;
      r.defendActiveOnStraight = false;
      r.straightLaneMoves = 0;
      r.passCommitLane = null;
      r.passCommitTimerSec = 0;
      r.passCommitSide = 0;
      r.passTargetId = null;
      r.towTargetId = null;
      r.towLockedLat = null;
      r.cornerTravelSec = 0;
      r.prevOffTrack = false;
      r.straightWeaveAnchorLat = 0;
      r.straightWeaveDir = 0;
      r.straightWeaveMoves = 0;
      r.straightWeaveWindowSec = 0;
      r.weaveWarnings = 0;
      r.weavePenaltyCooldownSec = 0;
      r.qualiPlan = qualiPlans[aiIdx % qualiPlans.length];
      r.qualiSlowTimerSec = 0;
      r.qualiRunState = isQuali ? 'OUT_LAP' : 'FLYING';

      if (isQuali) {
        r.state.compound = 'SOFT';
        r.state.compoundGrip = 1.06;
      }

      if (seedBankers && aiIdx % 7 !== 0 && aiIdx % 5 !== 0) {
        const banker = this.computeSimulatedQualiLap(r, this.qualiPhase);
        r.state.bestLapSec = banker;
        if (isQuali && (r.bestQualiLapSec === null || banker < r.bestQualiLapSec)) {
          r.bestQualiLapSec = banker;
        }
        if (this.fastestLapSec === null || banker < this.fastestLapSec) this.fastestLapSec = banker;
        if (isQuali && (this.fastestQualiSec === null || banker < this.fastestQualiSec)) {
          this.fastestQualiSec = banker;
        }
      }
      syncWorldFromTrack(r.state, this.physicsCtx);
    }

    // Player starts on a curvature-verified straight in the 2nd half of the circuit (never into a wall!)
    const p = this.player;
    p.state.t = safePlayerSpawnT;
    p.state.totalProgress = isQualiOutStart ? safePlayerSpawnT : -((isQuali ? 155 : 145) / lenM);
    let pLookCurv = 0;
    for (const dm of [0, 20, 45, 70, 95]) {
      this.track.sampleAt(wrapT(safePlayerSpawnT + dm / lenM), this.tmpSample);
      pLookCurv = Math.max(pLookCurv, Math.abs(this.tmpSample.curv));
    }
    const pSafeCorner = pLookCurv > 0.002 ? Math.sqrt((17.8 * 0.80) / Math.max(0.001, pLookCurv)) * 0.65 : 34;
    p.state.lateralOffset = 0;
    p.state.headingOffset = 0;
    p.smoothedTargetLat = 0;
    p.preferredLane = 0;
    p.state.lap = 1;
    p.state.speedMs = isQuali ? clamp(pSafeCorner, 18, 34) : 34;
    p.state.vLong = p.state.speedMs;
    p.state.lapTimeSec = 0;
    p.state.sectorStartSec = 0;
    p.state.currentSectorIdx = 0;
    p.state.lapInvalidated = false;
    p.state.sectorTimesSec = [null, null, null];
    p.state.tyreWear = 0;
    p.state.tyreWearWheels = [0, 0, 0, 0];
    p.state.ersCharge = isQualiOutStart ? 65 : 100;
    p.state.pitState = 'ON_TRACK';
    p.state.frontWingDamage = 0;
    p.state.frontWingDamageL = 0;
    p.state.frontWingDamageR = 0;
    p.state.rearWingDamage = 0;
    p.state.sidepodDamageL = 0;
    p.state.sidepodDamageR = 0;
    p.state.floorDamage = 0;
    p.state.retired = false;
    p.state.retiredCleared = false;
    p.state.tcAbsLevel = this.assistMode === 'SIM' ? 'OFF' : this.assistMode === 'EASY' ? 'HIGH' : 'LOW';
    p.defendUsedThisStraight = false;
    p.defendActiveOnStraight = false;
    p.straightLaneMoves = 0;
    p.passCommitLane = null;
    p.passCommitTimerSec = 0;
    p.passCommitSide = 0;
    p.passTargetId = null;
    p.towTargetId = null;
    p.towLockedLat = null;
    p.cornerTravelSec = 0;
    p.prevOffTrack = false;
    p.straightWeaveAnchorLat = 0;
    p.straightWeaveDir = 0;
    p.straightWeaveMoves = 0;
    p.straightWeaveWindowSec = 0;
    p.weaveWarnings = 0;
    p.weavePenaltyCooldownSec = 0;
    p.qualiSlowTimerSec = 0;
    this.qualiAbortConfirmTimerSec = 0;
    p.qualiRunState = isQualiOutStart ? 'OUT_LAP' : 'FLYING';
    if (isQuali) {
      p.state.compound = 'SOFT';
      p.state.compoundGrip = 1.06;
    }
    syncWorldFromTrack(p.state, this.physicsCtx);
  }

  private completeQualiStage(_nowMs: number): void {
    if (this.sessionMode !== 'QUALIFYING') return;
    for (const r of this.racers) {
      if (!r.isPlayer && r.state.bestLapSec === null) {
        const simTime = this.computeSimulatedQualiLap(r, 'Q3');
        r.state.bestLapSec = simTime;
        if (r.bestQualiLapSec === null || simTime < r.bestQualiLapSec) {
          r.bestQualiLapSec = simTime;
        }
      }
      if (r.isPlayer && r.state.bestLapSec === null) {
        const fallback = this.computeSimulatedQualiLap(r, 'Q3') + 0.65;
        r.state.bestLapSec = fallback;
        r.bestQualiLapSec = fallback;
      }
    }
    const sorted = [...this.racers].sort((a, b) => {
      const ta = a.state.bestLapSec;
      const tb = b.state.bestLapSec;
      if (ta !== null && tb !== null) return ta - tb;
      if (ta !== null) return -1;
      if (tb !== null) return 1;
      return b.paceMult - a.paceMult;
    });

    for (let i = 0; i < sorted.length; i++) {
      const r = sorted[i];
      r.qualiEliminated = false;
      r.qualiEliminatedIn = null;
      r.qualiLockedPos = i + 1;
      r.qualiLockedBestLapSec = r.state.bestLapSec;
      if (this.fastestQualiSec === null || (r.state.bestLapSec !== null && r.state.bestLapSec < this.fastestQualiSec)) {
        this.fastestQualiSec = r.state.bestLapSec;
      }
    }
    this.qualiPlayerEliminated = false;
    this.qualiStageComplete = false;
    this.qualiStageSummary = null;
    this.raceFinished = true;
    this.flag = 'CHEQUERED';
  }

  public advanceToNextQualiStage(): boolean {
    if (this.sessionMode !== 'QUALIFYING' || !this.qualiStageComplete || this.qualiPhase === 'Q3') {
      return false;
    }
    if (this.qualiPhase === 'Q1') {
      this.qualiPhase = 'Q2';
      this.qualiCutPosition = 10;
    } else {
      this.qualiPhase = 'Q3';
      this.qualiCutPosition = null;
    }
    this.qualiStageComplete = false;
    this.qualiStageSummary = null;
    this.fastestQualiSec = null;
    this.fastestLapSec = null;
    this.overallBestSectors = [null, null, null];
    this.personalBestSectors = [null, null, null];
    this.playerSectorStatuses = ['NONE', 'NONE', 'NONE'];

    for (const r of this.racers) {
      if (!r.qualiEliminated) {
        r.state.bestLapSec = null;
        r.state.lap = 1;
        r.state.lapTimeSec = 0;
        r.state.tyreWear = 0;
        r.state.compound = 'SOFT';
        r.state.compoundGrip = 1.06;
        r.state.ersCharge = 100;
        r.state.lapInvalidated = false;
        r.state.sectorTimesSec = [null, null, null];
        r.state.pitState = 'ON_TRACK';
        r.state.frontWingDamage = 0;
        r.state.frontWingDamageL = 0;
        r.state.frontWingDamageR = 0;
      }
    }
    this.setupNonRaceGrid(true);
    return true;
  }

  public skipQualiStage(nowMs = performance.now()): boolean {
    if (this.sessionMode !== 'QUALIFYING' || this.raceFinished || this.qualiStageComplete) {
      return false;
    }
    this.completeQualiStage(nowMs);
    return true;
  }

  public getSectorForT(t: number): 1 | 2 | 3 {
    const s1 = this.track.data.sectors[0];
    const s2 = this.track.data.sectors[1];
    if (t < s1) return 1;
    if (t < s2) return 2;
    return 3;
  }

  private captureNeutralizedOrder(): void {
    this.neutralizedOrder.clear();
    const standings = [...this.racers]
      .filter((r) => !r.state.retired && !isInsidePitLane(r.state.pitState))
      .sort((a, b) => b.state.totalProgress - a.state.totalProgress);
    for (let i = 0; i < standings.length; i++) {
      this.neutralizedOrder.set(standings[i].driverId, i + 1);
    }
  }

  public computeCautionDurationSec(
    kind: 'VSC' | 'SC',
    cause: 'DEBRIS_SWEEP' | 'MECHANICAL_OFFLINE' | 'STOPPED_ON_LINE' | 'HEAVY_COLLISION'
  ): number {
    const refLapSec = this.baseEstLapSec ?? 90;
    const scLapSec = refLapSec * 1.48;
    const laps = this.totalLaps;
    if (kind === 'VSC') {
      if (cause === 'DEBRIS_SWEEP') {
        return laps <= 5 ? 42 + Math.random() * 14 : laps <= 15 ? 62 + Math.random() * 20 : 80 + Math.random() * 28;
      }
      if (cause === 'MECHANICAL_OFFLINE') {
        return laps <= 5 ? 50 + Math.random() * 16 : laps <= 15 ? 78 + Math.random() * 24 : 100 + Math.random() * 38;
      }
      return laps <= 5 ? 60 + Math.random() * 18 : laps <= 15 ? 95 + Math.random() * 28 : 120 + Math.random() * 42;
    }
    if (cause === 'HEAVY_COLLISION') {
      return laps <= 5 ? 88 + Math.random() * 22 : laps <= 15 ? 160 + Math.random() * 40 : scLapSec * (3.4 + Math.random() * 1.6);
    }
    return laps <= 5 ? 70 + Math.random() * 18 : laps <= 15 ? 122 + Math.random() * 36 : scLapSec * (2.6 + Math.random() * 1.2);
  }

  public deploySafetyCar(
    sector: 1 | 2 | 3,
    durationSec?: number,
    nowMs = performance.now(),
    cause: 'DEBRIS_SWEEP' | 'MECHANICAL_OFFLINE' | 'STOPPED_ON_LINE' | 'HEAVY_COLLISION' = 'STOPPED_ON_LINE'
  ): void {
    const pit = this.track.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const lenM = this.track.lengthMeters;
    this.scTimerSec = durationSec ?? this.computeCautionDurationSec('SC', cause);
    this.scActive = true;
    this.scPhase = 'DEPLOYED';
    this.scPitSubPhase = 'PIT_EXIT';
    this.scTunnelYOffset = 0;
    this.scInThisLapAnnounced = false;
    this.activeIncidentCause = cause;
    this.incidentSector = null; // SC is strictly whole-track!
    this.flag = 'SC';
    this.vscTimerSec = 0;
    this.vscEnding = false;
    this.vscEndingAnnounced = false;
    this.vscDeltaSec = null;
    this.scGapTimerSec = 0;
    this.scGapWarned = false;
    this.noOvertakeWarning = 'SAFETY CAR — NO OVERTAKING';
    this.illegalOvertakeDriverId = null;
    this.illegalOvertakeGraceSec = 0;
    this.yellowSectorAheadIds.clear();
    this.playerWasInYellowSector = false;
    // Spawn Aston Martin Vantage F1 Safety Car inside the pit fast lane before the exit line
    this.scT = wrapT(pit.exitLineT - Math.min(75, Math.max(25, lenM * 0.014)) / lenM);
    const scHW = this.track.getHalfWidthAt(this.scT);
    this.scLatOffset = pitDir * (scHW + getPitFastLaneExtra(pit));
    this.scSpeedMs = Math.min(22, pit.speedLimitKmh / 3.6);
    this.captureNeutralizedOrder();
    this.engineer.reportSafetyCarCause?.(
      cause === 'DEBRIS_SWEEP' ? 'STOPPED_ON_LINE' : cause,
      sector,
      nowMs
    );
  }

  public deployVsc(
    sector: 1 | 2 | 3,
    durationSec?: number,
    nowMs = performance.now(),
    cause: 'DEBRIS_SWEEP' | 'MECHANICAL_OFFLINE' | 'STOPPED_ON_LINE' | 'HEAVY_COLLISION' = 'MECHANICAL_OFFLINE'
  ): void {
    if (this.scActive) return;
    this.vscTimerSec = durationSec ?? this.computeCautionDurationSec('VSC', cause);
    this.vscEnding = false;
    this.vscEndingAnnounced = false;
    this.activeIncidentCause = cause;
    this.vscDeltaSec = 0.45;
    this.incidentSector = null; // VSC is strictly whole-track!
    this.flag = 'VSC';
    this.noOvertakeWarning = 'VSC — NO OVERTAKING';
    this.illegalOvertakeDriverId = null;
    this.illegalOvertakeGraceSec = 0;
    this.captureNeutralizedOrder();
    this.engineer.reportVscCause?.(
      cause === 'HEAVY_COLLISION' ? 'STOPPED_ON_LINE' : cause,
      sector,
      nowMs
    );
  }

  public setStartingCompound(compound: TyreCompound): void {
    const p = this.player.state;
    p.compound = compound;
    p.nextCompound = compound;
    p.compoundGrip = COMPOUND_GRIP[compound];
    p.tyreWear = 0;
    p.tyreWearWheels = [0, 0, 0, 0];
    p.tyreTempC = compound === 'WET' ? 62 : compound === 'INTER' ? 68 : 66;
  }

  public getPlayerGridSlot(): { t: number; lat: number } {
    return { t: this.playerGridSlotT, lat: this.playerGridSlotLat };
  }

  /** Two-tap Tab manual qualifying lap abort: 1st tap arms 4s confirmation, 2nd tap aborts into COOL_LAP. */
  public handleQualiAbortPress(): 'IGNORED' | 'ARMED' | 'CONFIRMED' {
    if (
      this.sessionMode !== 'QUALIFYING' ||
      this.qualiStageComplete ||
      this.raceFinished ||
      this.player.state.retired ||
      this.player.qualiRunState !== 'FLYING'
    ) {
      return 'IGNORED';
    }
    if (this.qualiAbortConfirmTimerSec <= 0) {
      this.qualiAbortConfirmTimerSec = 4.0;
      this.emitStewardNotice('PRESS TAB AGAIN TO CONFIRM ABORT LAP', 'warn', 4.0);
      return 'ARMED';
    }
    this.qualiAbortConfirmTimerSec = 0;
    this.player.qualiRunState = 'COOL_LAP';
    this.player.state.lapInvalidated = true;
    this.player.qualiSlowTimerSec = 0;
    this.emitStewardNotice('LAP ABORTED — COOL / RECHARGE LAP', 'warn', 3.6);
    return 'CONFIRMED';
  }

  public startFormationLap(mode: FormationLapMode = 'FULL'): void {
    if (this.sessionMode !== 'RACE' || mode === 'OFF') return;
    const lenM = this.track.lengthMeters;
    this.formationMode = mode;
    this.formationProgressMap.clear();
    this.formationDrivenMap.clear();

    if (mode === 'SHORT') {
      // FAST FINAL-SECTOR FORMATION: rolling pack on a curvature-verified straight before the last few corners!
      const playerSpawnT = this.findSafeFormationShortSpawnT();
      const playerGridPos = this.player.startingGridPos ?? 10;
      const slotSpacingM = 12.5;
      for (const r of this.racers) {
        const gridPos = r.startingGridPos ?? 10;
        const deltaSlots = playerGridPos - gridPos;
        const spawnT = wrapT(playerSpawnT + (deltaSlots * slotSpacingM) / lenM);
        const halfW = this.track.getHalfWidthAt(spawnT);
        const staggerLat = r.isPlayer
          ? 0
          : (gridPos % 2 === 1 ? -1 : 1) * Math.min(1.6, Math.max(0.5, halfW - 2.6));
        let maxC = 0;
        for (const dm of [0, 20, 45, 75, 110]) {
          this.track.sampleAt(wrapT(spawnT + dm / lenM), this.tmpSample);
          maxC = Math.max(maxC, Math.abs(this.tmpSample.curv));
        }
        const initSpeed = clamp(Math.sqrt(9.5 / Math.max(0.0025, maxC)), 16, 27);
        r.state.t = spawnT;
        r.state.lateralOffset = staggerLat;
        r.state.headingOffset = 0;
        r.state.speedMs = initSpeed;
        r.state.vLong = initSpeed;
        r.state.vLat = 0;
        r.state.lap = 1;
        r.state.gear = initSpeed > 22 ? 3 : 2;
        const backM = forwardDeltaT(spawnT, 0) * lenM;
        r.state.totalProgress = backM < lenM * 0.5 ? -backM / lenM : 0;
        r.state.tyreTempC = r.state.compound === 'WET' ? 54 : r.state.compound === 'INTER' ? 64 : 75;
        const slot = this.aiGridSlots.get(r.driverId);
        const initDistToSlotM = slot ? forwardDeltaT(spawnT, slot.t) * lenM : backM;
        this.formationProgressMap.set(r.driverId, Math.max(0, lenM - initDistToSlotM));
        this.formationDrivenMap.set(r.driverId, 0);
        syncWorldFromTrack(r.state, this.physicsCtx);
      }
    } else {
      // TRUE STANDING START FROM ACTUAL GRID BOXES (never rolling!)
      for (const r of this.racers) {
        const slot = this.aiGridSlots.get(r.driverId);
        if (slot) {
          r.state.t = slot.t;
          r.state.lateralOffset = slot.lat;
        }
        r.state.headingOffset = 0;
        r.state.speedMs = 0;
        r.state.vLong = 0;
        r.state.vLat = 0;
        r.state.lap = 1;
        const backM = forwardDeltaT(r.state.t, 0) * lenM;
        r.state.totalProgress = backM < lenM * 0.5 ? -backM / lenM : 0;
        r.state.tyreTempC = r.state.compound === 'WET' ? 50 : r.state.compound === 'INTER' ? 58 : 66;
        this.formationProgressMap.set(r.driverId, 0);
        this.formationDrivenMap.set(r.driverId, 0);
        syncWorldFromTrack(r.state, this.physicsCtx);
      }
    }
    this.formationPhase = 'FORMATION_LAP';
    this.formationElapsedSec = 0;
    this.formationPlayerStalledSec = 0;
    this.formationPackPassWarned = false;
    this.formationSettlingSec = 0;
    this.formationSettleFrom = null;
    this.raceStarted = false;
    this.launchPhase = 'HIDDEN';
    this.lightsLit = 0;
    this.flag = 'GREEN';
    this.gridBoxDistM = null;
    this.gridBoxLatErrM = null;
    this.gridBoxQuality = 'NONE';
    this.emitStewardNotice(
      mode === 'SHORT'
        ? 'FINAL SECTOR FORMATION — WARM TYRES THROUGH LAST CORNERS'
        : 'FORMATION LAP — PULL AWAY FROM GRID, WARM TYRES',
      'nfa',
      4.5
    );
    this.engineer.reportFormationStart?.(performance.now());
  }

  public skipFormationLap(): void {
    if (this.formationPhase === 'NONE') return;
    for (const r of this.racers) {
      const slot = this.aiGridSlots.get(r.driverId);
      if (!slot) continue;
      r.state.t = slot.t;
      r.state.lateralOffset = slot.lat;
      r.state.headingOffset = 0;
      r.state.speedMs = 0;
      r.state.vLong = 0;
      r.state.vLat = 0;
      r.state.lap = 1;
      const backM = forwardDeltaT(slot.t, 0) * this.track.lengthMeters;
      r.state.totalProgress = backM < this.track.lengthMeters * 0.5 ? -backM / this.track.lengthMeters : 0;
      r.state.tyreTempC = Math.max(r.state.tyreTempC, 90);
      syncWorldFromTrack(r.state, this.physicsCtx);
    }
    this.formationPhase = 'NONE';
    this.formationSettlingSec = 0;
    this.formationSettleFrom = null;
    this.gridBoxDistM = null;
    this.gridBoxLatErrM = null;
    this.stewardNotice = null;
    this.stewardNoticeTimerSec = 0;
    this.raceStarted = false;
    this.lightsTimerSec = 0;
    this.lightsOutAtSec = 4.35 + Math.random() * 2.65;
    this.lightsLit = 0;
    this.launchPhase = 'COUNTDOWN';
    this.launchRpmNorm = 0.22;
    this.launchClutchHeld = false;
    this.launchClutchEngaged = false;
    this.launchResolved = false;
    this.flag = 'NONE';
  }

  public step(
    playerInput: DriverInput,
    autopilotActive: boolean,
    autopilotInvalidated: boolean,
    dt: number,
    nowMs: number,
    steerSensMult = 1.0
  ): void {
    const stepDt = Math.min(dt, 0.05);
    if (this.qualiStageComplete) return;

    // 0. Standing-Start Formation / Warm-Up Lap -> Natural Grid Box Docking -> 5 Red Lights Launch
    if (this.sessionMode === 'RACE' && this.formationPhase !== 'NONE') {
      const lenM = this.track.lengthMeters;
      const p = this.player;
      this.formationElapsedSec += stepDt;

      // Smooth 0.65s docking settle into the exact grid box once player pulls in
      if (this.formationSettlingSec > 0 && this.formationSettleFrom) {
        this.formationSettlingSec = Math.max(0, this.formationSettlingSec - stepDt);
        const u = clamp(1.0 - this.formationSettlingSec / 0.65, 0, 1);
        const ease = u * u * (3 - 2 * u);
        const dT = deltaT(this.formationSettleFrom.t, this.playerGridSlotT);
        p.state.t = wrapT(this.formationSettleFrom.t + dT * ease);
        p.state.lateralOffset = this.formationSettleFrom.lat + (this.playerGridSlotLat - this.formationSettleFrom.lat) * ease;
        p.state.headingOffset = this.formationSettleFrom.hdg * (1 - ease);
        p.state.speedMs = p.state.speedMs * (1 - ease);
        p.state.vLong = p.state.speedMs;
        syncWorldFromTrack(p.state, this.physicsCtx);
        if (this.formationSettlingSec <= 0) {
          this.skipFormationLap();
        }
        return;
      }

      const distToBoxM = forwardDeltaT(p.state.t, this.playerGridSlotT) * lenM;
      const signedDistM = distToBoxM > lenM * 0.5 ? distToBoxM - lenM : distToBoxM;
      let pProg = this.formationProgressMap.get(p.driverId) ?? 0;
      let pDriven = this.formationDrivenMap.get(p.driverId) ?? 0;
      const isShortForm = this.formationMode === 'SHORT';

      // Track if player is stalled/super-slow after 4.5s launch grace
      if (this.formationElapsedSec > 4.5 && this.formationPhase === 'FORMATION_LAP' && p.state.speedMs < 6.0) {
        this.formationPlayerStalledSec += stepDt;
      } else {
        this.formationPlayerStalledSec = Math.max(0, this.formationPlayerStalledSec - stepDt * 1.5);
      }

      // Only open GRID_BOX_PARKING after player has driven most of the formation lap (or final sector corners)!
      if (
        this.formationPhase === 'FORMATION_LAP' &&
        pProg > lenM * 0.65 &&
        pDriven > (isShortForm ? 180 : 300) &&
        signedDistM <= 220 &&
        signedDistM > -12
      ) {
        this.formationPhase = 'GRID_BOX_PARKING';
        this.emitStewardNotice('PULL INTO YOUR GRID BOX', 'nfa', 3.6);
      }

      const ordered = [...this.racers].sort((a, b) => (a.startingGridPos ?? 99) - (b.startingGridPos ?? 99));
      const playerGridPos = p.startingGridPos ?? 10;

      // Advance AI smoothly from standing grid (or rolling pack in SHORT) with visible tyre-warming weave & waiting behind player
      for (let idx = 0; idx < ordered.length; idx++) {
        const r = ordered[idx];
        if (r.isPlayer) continue;
        const gridPos = r.startingGridPos ?? (idx + 1);
        const slot = this.aiGridSlots.get(r.driverId);
        let rProg = this.formationProgressMap.get(r.driverId) ?? 0;
        let rDriven = this.formationDrivenMap.get(r.driverId) ?? 0;

        // Staggered standing pull-away from grid boxes (FULL formation only)
        if (!isShortForm && this.formationElapsedSec < (gridPos - 1) * 0.18) {
          r.state.speedMs = 0;
          r.state.vLong = 0;
          r.state.headingOffset = 0;
          continue;
        }

        const rDistM = slot ? forwardDeltaT(r.state.t, slot.t) * lenM : 999;
        const rSignedM = rDistM > lenM * 0.5 ? rDistM - lenM : rDistM;

        // Park neatly into exact grid slot at end of formation lap
        if (rProg > lenM * 0.65 && rDriven > 120 && slot && rSignedM <= 18 && rSignedM > -6) {
          r.state.t = slot.t;
          r.state.lateralOffset = slot.lat;
          r.state.headingOffset = 0;
          r.state.speedMs = 0;
          r.state.vLong = 0;
          r.state.vLat = 0;
          r.state.tyreTempC = Math.min(96, r.state.tyreTempC + 1.5 * stepDt);
          syncWorldFromTrack(r.state, this.physicsCtx);
          continue;
        }

        // Corner-aware formation speed limit
        let maxAbsC = 0;
        for (const dm of [20, 50]) {
          this.track.sampleAt(wrapT(r.state.t + dm / lenM), this.tmpSample);
          maxAbsC = Math.max(maxAbsC, Math.abs(this.tmpSample.curv));
        }
        let targetSpeed = clamp(Math.sqrt(10.5 / Math.max(0.0025, maxAbsC)), 15, 34);
        if (rProg > lenM * 0.65 && rSignedM < 90) {
          targetSpeed = Math.min(targetSpeed, clamp(rSignedM * 0.40 + 5, 6, 26));
        }

        // Car immediately ahead in formation order
        const aheadRacer = idx > 0 ? ordered[idx - 1] : null;
        if (aheadRacer) {
          const rawAhead = forwardDeltaT(r.state.t, aheadRacer.state.t) * lenM;
          const gapAheadM = rawAhead > lenM * 0.5 ? rawAhead - lenM : rawAhead;
          if (gridPos > playerGridPos) {
            const rawP = forwardDeltaT(r.state.t, p.state.t) * lenM;
            const gapPM = rawP > lenM * 0.5 ? rawP - lenM : rawP;
            if (this.formationPlayerStalledSec < 4.0) {
              // AI behind player WAITS in formation without overtaking!
              if (gapAheadM > -4 && gapAheadM < 24) {
                targetSpeed = Math.min(targetSpeed, gapAheadM < 12 ? 0 : Math.max(0, aheadRacer.state.speedMs * 0.92));
              }
              if (gapPM > -5 && gapPM < 26) {
                targetSpeed = Math.min(targetSpeed, gapPM < 14 ? 0 : Math.max(0, p.state.speedMs * 0.94));
              }
            } else if (!this.formationPackPassWarned && gapPM > -2 && gapPM < 22) {
              this.formationPackPassWarned = true;
              this.emitStewardNotice('PACK PASSING — MAINTAIN FORMATION PACE', 'warn', 3.6);
            }
          } else {
            // AI ahead of player maintains tidy spacing and moderates if far ahead
            if (gapAheadM > -4 && gapAheadM < 20) {
              targetSpeed = Math.min(targetSpeed, gapAheadM < 10 ? 0 : aheadRacer.state.speedMs * 0.94);
            }
            const rawBehindP = forwardDeltaT(p.state.t, r.state.t) * lenM;
            if (this.formationPlayerStalledSec < 4.0 && rawBehindP < lenM * 0.5 && rawBehindP > 260) {
              targetSpeed = Math.min(targetSpeed, 22);
            }
          }
        }

        // Smooth physical acceleration / braking (zero instant jumps)
        if (r.state.speedMs < targetSpeed) {
          r.state.speedMs = Math.min(targetSpeed, r.state.speedMs + 7.5 * stepDt);
        } else {
          r.state.speedMs = Math.max(targetSpeed, r.state.speedMs - 11.0 * stepDt);
        }
        r.state.vLong = r.state.speedMs;
        r.state.t = wrapT(r.state.t + (r.state.speedMs / lenM) * stepDt);
        const rStepM = r.state.speedMs * stepDt;
        rProg += rStepM;
        rDriven += rStepM;
        this.formationProgressMap.set(r.driverId, rProg);
        this.formationDrivenMap.set(r.driverId, rDriven);

        // Realistic F1 AI tyre-warming weave: moderate cadence, tapers smoothly & STOPS once tyres reach operating temp!
        const halfW = this.track.getHalfWidthAt(r.state.t);
        const prevLat = r.state.lateralOffset;
        const targetWarmTemp = r.state.compound === 'WET' ? 62 : r.state.compound === 'INTER' ? 72 : 86;
        const tempDeficit = targetWarmTemp - r.state.tyreTempC;
        let targetLat = slot?.lat ?? 0;
        let weaveActive = false;
        if (
          tempDeficit > 0.8 &&
          r.state.speedMs > 12 &&
          rDriven > (isShortForm ? 15 : 45) &&
          !(rProg > lenM * 0.65 && rSignedM < 130) &&
          maxAbsC < 0.0085
        ) {
          weaveActive = true;
          const warmFactor = clamp(tempDeficit / 22, 0.25, 1.0);
          const weaveAmp = Math.min(halfW - 2.4, 2.05) * warmFactor;
          const weaveFreq = 0.34 + (gridPos % 5) * 0.035;
          const phase = gridPos * 1.15;
          targetLat = Math.sin(this.formationElapsedSec * Math.PI * 2 * weaveFreq + phase) * weaveAmp;
        } else if (this.formationPlayerStalledSec >= 4.0 && gridPos > playerGridPos) {
          const passSign = p.state.lateralOffset >= 0 ? -1 : 1;
          targetLat = passSign * Math.min(halfW - 2.0, 3.4);
        }
        const blendRate = weaveActive ? 2.4 : 2.0;
        r.state.lateralOffset += (targetLat - r.state.lateralOffset) * Math.min(1, blendRate * stepDt);
        const vLatEst = (r.state.lateralOffset - prevLat) / Math.max(stepDt, 1e-4);
        r.state.headingOffset = r.state.speedMs > 4 ? clamp(vLatEst / Math.max(10, r.state.speedMs), -0.16, 0.16) : 0;
        // Realistic tyre warming from scrubbing (slightly brisker in SHORT final-sector mode so tyres hit green temp!)
        const warmMult = isShortForm ? 1.35 : 1.0;
        const scrubWarm = (weaveActive ? 2.45 : 0.45) * warmMult;
        r.state.tyreTempC = Math.min(targetWarmTemp + 4, r.state.tyreTempC + scrubWarm * stepDt);
        syncWorldFromTrack(r.state, this.physicsCtx);
      }

      // Advance player under full real physics during Formation Lap / Grid Box Parking
      this.physicsCtx.speedCapMs = 46; // ~165 km/h formation lap speed guidance
      stepCarPhysics(p.state, playerInput, this.physicsCtx, stepDt);
      const pStepM = Math.max(0, p.state.speedMs) * stepDt;
      pProg += pStepM;
      pDriven += pStepM;
      this.formationProgressMap.set(p.driverId, pProg);
      this.formationDrivenMap.set(p.driverId, pDriven);
      const pWarmMult = isShortForm ? 1.35 : 1.0;
      const weaveWarm = Math.abs(playerInput.steer) * 2.1 + playerInput.brake * 2.6;
      p.state.tyreTempC = clamp(p.state.tyreTempC + (0.35 + weaveWarm) * pWarmMult * stepDt, 50, 112);

      const pDistAfter = forwardDeltaT(p.state.t, this.playerGridSlotT) * lenM;
      const pSignedAfter = pDistAfter > lenM * 0.5 ? pDistAfter - lenM : pDistAfter;
      this.gridBoxDistM = this.formationPhase === 'GRID_BOX_PARKING' ? pSignedAfter : null;
      this.gridBoxLatErrM = this.formationPhase === 'GRID_BOX_PARKING' ? p.state.lateralOffset - this.playerGridSlotLat : null;

      if (this.formationPhase === 'GRID_BOX_PARKING') {
        const absD = Math.abs(pSignedAfter);
        const absLat = Math.abs(p.state.lateralOffset - this.playerGridSlotLat);
        const enteringBox = absD <= 3.8 && absLat <= 2.4 && (p.state.speedMs <= 6.5 || playerInput.brake > 0.25);
        const stoppedNearBox = absD <= 6.0 && p.state.speedMs < 1.8;
        const overshotBox = pSignedAfter < -6.5;
        if (enteringBox || stoppedNearBox || overshotBox) {
          this.gridBoxQuality = absD <= 1.8 && absLat <= 0.9 ? 'OPTIMAL' : absD <= 4.2 ? 'CLOSE' : 'OFF';
          const qualityLabel =
            this.gridBoxQuality === 'OPTIMAL'
              ? 'OPTIMAL GRID POSITION'
              : this.gridBoxQuality === 'CLOSE'
                ? 'GOOD GRID POSITION'
                : 'SLIGHTLY OFF MARK';
          this.emitStewardNotice(qualityLabel, this.gridBoxQuality === 'OPTIMAL' ? 'nfa' : 'warn', 3.4);
          this.formationSettlingSec = 0.65;
          this.formationSettleFrom = { t: p.state.t, lat: p.state.lateralOffset, hdg: p.state.headingOffset };
        }
      }
      return;
    }

    // 1. 5-red-light -> Random Hold -> Realistic Clutch Launch (Shift + W) -> GREEN GO!
    if (this.sessionMode === 'RACE') {
      this.lightsTimerSec += stepDt;
    }
    if (!this.raceStarted) {
      this.lightsLit = Math.min(5, Math.floor(this.lightsTimerSec / 1.0) + 1);
      const clutchHeld = Boolean(playerInput.clutch);
      const throttleHeld = playerInput.throttle > 0.08;
      this.launchPhase = 'COUNTDOWN';
      this.launchClutchHeld = clutchHeld;

      if (clutchHeld) {
        this.launchClutchEngaged = true;
        if (throttleHeld) {
          // Shift + W revs aggressively toward redline with subtle limiter bounce
          const bounce = this.launchRpmNorm > 0.93 ? Math.sin(this.lightsTimerSec * 52) * 0.022 : 0;
          this.launchRpmNorm = clamp(this.launchRpmNorm + (0.98 - this.launchRpmNorm) * Math.min(1, 2.15 * stepDt) + bounce * 0.25, 0.22, 0.99);
        } else {
          // Shift alone builds cleanly into the optimal bite-point window (~0.74 rpmNorm)
          const flutter = Math.sin(this.lightsTimerSec * 28) * 0.008;
          this.launchRpmNorm = clamp(this.launchRpmNorm + (0.74 - this.launchRpmNorm) * Math.min(1, 1.35 * stepDt) + flutter * 0.2, 0.22, 0.82);
        }
      } else {
        this.launchRpmNorm = clamp(this.launchRpmNorm + (0.22 - this.launchRpmNorm) * Math.min(1, 2.6 * stepDt), 0.22, 1.0);
        // Detect early jump-start if player mashes W WITHOUT holding the clutch before lights out
        if (!autopilotActive && !this.jumpStartPenalty && this.lightsLit >= 3 && playerInput.throttle > 0.35) {
          this.jumpStartPenalty = true;
          this.launchQuality = 'JUMP';
          this.player.state.timePenaltySec += 5;
          this.launchBannerTimerSec = 4.2;
          this.emitStewardNotice('5s TIME PENALTY — FALSE START', 'pen', 5.2);
          this.engineer.reportPenalty?.(5, 'FALSE START', nowMs);
        }
      }

      // Live RPM LEDs + cockpit wheel vibration on the grid
      this.player.state.rpmNorm = this.launchRpmNorm;
      this.player.state.gear = clutchHeld ? 1 : 0;
      this.player.state.bumpIntensity = clutchHeld ? 0.035 * this.launchRpmNorm : 0;

      if (this.lightsTimerSec >= this.lightsOutAtSec) {
        this.lightsLit = 0;
        this.raceStarted = true;
        this.greenLightTimerSec = 3.2;
        if (!this.scActive && this.vscTimerSec <= 0) this.flag = 'GREEN';
        for (const r of this.racers) {
          if (r.isPlayer) continue;
          r.state.launchTorqueMult = clamp(1.21 + (r.paceMult - 1.005) * 1.6 + (Math.random() - 0.5) * 0.04, 1.18, 1.26);
          r.state.launchEffectTimerSec = 1.75;
          r.state.launchWheelspin = 0.05;
        }
      }
      this.track.updateStartLights(this.lightsLit, this.raceStarted);
      return;
    }

    // Resolve standing-start clutch launch bite-point right after lights out
    let playerHoldOnClutch = false;
    if (this.sessionMode === 'RACE' && !this.launchResolved) {
      const sinceGreen = Math.max(0, this.lightsTimerSec - this.lightsOutAtSec);
      if (autopilotActive) {
        this.launchResolved = true;
        this.launchClutchHeld = false;
        this.launchPhase = 'GO';
      } else if (this.launchClutchEngaged && Boolean(playerInput.clutch) && sinceGreen < 1.15) {
        // Still holding Shift clutch on green -> keep poised, revving, waiting for clutch release!
        playerHoldOnClutch = true;
        this.launchPhase = 'HOLD_CLUTCH';
        this.launchClutchHeld = true;
        if (playerInput.throttle > 0.08) {
          const bounce = this.launchRpmNorm > 0.93 ? Math.sin(this.lightsTimerSec * 52) * 0.022 : 0;
          this.launchRpmNorm = clamp(this.launchRpmNorm + (0.98 - this.launchRpmNorm) * Math.min(1, 2.15 * stepDt) + bounce * 0.25, 0.22, 0.99);
        } else {
          this.launchRpmNorm = clamp(this.launchRpmNorm + (0.74 - this.launchRpmNorm) * Math.min(1, 1.35 * stepDt), 0.22, 0.82);
        }
        this.player.state.rpmNorm = this.launchRpmNorm;
        this.player.state.gear = 1;
        this.player.state.bumpIntensity = 0.035 * this.launchRpmNorm;
      } else if (this.launchClutchEngaged || playerInput.throttle > 0.12 || sinceGreen >= 1.15) {
        this.launchResolved = true;
        this.launchClutchHeld = false;
        this.launchPhase = 'GO';
        this.launchBannerTimerSec = 4.0;
        const reaction = Math.max(0.05, sinceGreen);
        this.playerReactionSec = reaction;
        const ps = this.player.state;
        if (!this.launchClutchEngaged) {
          // Failed to engage Shift clutch to spin up engine -> sluggish anti-stall bog off the line!
          this.launchQuality = 'BOGGED';
          ps.launchTorqueMult = 0.36;
          ps.launchEffectTimerSec = 2.6;
          ps.launchWheelspin = 0;
        } else if (this.launchRpmNorm >= 0.62 && this.launchRpmNorm <= 0.85) {
          this.launchQuality = 'OPTIMAL';
          ps.launchTorqueMult = reaction < 0.35 ? 1.24 : 1.16;
          ps.launchEffectTimerSec = 1.65;
          ps.launchWheelspin = 0.12;
        } else if (this.launchRpmNorm > 0.85) {
          this.launchQuality = 'WHEELSPIN';
          ps.launchTorqueMult = 0.72;
          ps.launchEffectTimerSec = 1.65;
          ps.launchWheelspin = 0.88;
        } else if (this.launchRpmNorm >= 0.46) {
          this.launchQuality = 'GOOD';
          ps.launchTorqueMult = 1.0;
          ps.launchEffectTimerSec = 0.9;
          ps.launchWheelspin = 0;
        } else {
          this.launchQuality = 'BOGGED';
          ps.launchTorqueMult = 0.44;
          ps.launchEffectTimerSec = 2.2;
          ps.launchWheelspin = 0;
        }
      }
    }
    if (this.launchBannerTimerSec > 0) this.launchBannerTimerSec = Math.max(0, this.launchBannerTimerSec - stepDt);
    if (this.greenLightTimerSec > 0) {
      this.greenLightTimerSec = Math.max(0, this.greenLightTimerSec - stepDt);
      this.track.updateStartLights(0, this.greenLightTimerSec > 0);
    }
    if (this.launchResolved && this.greenLightTimerSec <= 0 && this.launchBannerTimerSec <= 0) {
      this.launchPhase = 'HIDDEN';
    }

    // 2. Live O(1) Multi-Cell Doppler Weather & Wind Drift (works smoothly in Race, Quali & Practice!)
    let maxRainHere = 0;
    let cellApproaching = false;
    for (let i = 0; i < this.radarCells.length; i++) {
      const cell = this.radarCells[i];
      if (this.raceStarted || this.sessionMode !== 'RACE') {
        cell.x += this.windDriftX * this.weatherCellSpeed * stepDt;
        cell.y += this.windDriftY * this.weatherCellSpeed * stepDt;
      }
      const nx = cell.x / Math.max(0.08, cell.rx);
      const ny = cell.y / Math.max(0.08, cell.ry);
      const dSq = nx * nx + ny * ny;
      if (dSq < 1.0) {
        const rate = cell.intensity * (1.0 - dSq);
        if (rate > maxRainHere) maxRainHere = rate;
      } else {
        // Check if cell is upwind and moving toward circuit center (0, 0)
        const dotToward = (-cell.x * this.windDriftX + -cell.y * this.windDriftY) / Math.max(0.01, Math.hypot(cell.x, cell.y));
        const dist = Math.hypot(cell.x, cell.y);
        if (dotToward > 0.45 && dist < 1.15 && cell.intensity >= 0.42) {
          cellApproaching = true;
        }
      }
    }
    if (this.raceStarted || this.sessionMode !== 'RACE') {
      if (maxRainHere > 0.05) {
        this.trackWetness = Math.min(1, this.trackWetness + 0.022 * maxRainHere * stepDt);
      } else {
        const dryRate = 0.008 * (0.7 + this.trackTempC / 50);
        this.trackWetness = Math.max(0, this.trackWetness - dryRate * stepDt);
      }
    }
    this.weatherProgress = this.trackWetness;
    const prevWx = this.weather;
    this.weather = this.trackWetness >= 0.65 ? 'WET' : this.trackWetness >= 0.24 ? 'DAMP' : 'DRY';
    if (maxRainHere >= 0.62) this.weatherForecast = 'HEAVY RAIN CELL';
    else if (maxRainHere >= 0.14) this.weatherForecast = 'RAIN OVER CIRCUIT';
    else if (cellApproaching) this.weatherForecast = 'CELL APPROACHING';
    else if (this.trackWetness > 0.08) this.weatherForecast = 'TRACK DRYING';
    else this.weatherForecast = 'CLEAR SKIES';

    if (this.weather !== prevWx && this.weather !== this.lastAnnouncedWeather) {
      this.lastAnnouncedWeather = this.weather;
      const noticeText =
        this.weather === 'WET'
          ? 'WEATHER: HEAVY RAIN — FULL WET CONDITIONS'
          : this.weather === 'DAMP'
            ? prevWx === 'WET'
              ? 'WEATHER: RAIN EASING — TRACK DAMP'
              : 'WEATHER: RAIN ARRIVING — INTERSWindow'
            : 'WEATHER: TRACK DRY — SLICK CONDITIONS';
      this.emitStewardNotice(noticeText.replace('INTERSWindow', 'INTERS RECOMMENDED'), this.weather === 'DRY' ? 'nfa' : 'warn', 4.0);
    }
    this.physicsCtx.weather = this.weather;
    this.physicsCtx.weatherGripMult = this.weather === 'WET' ? 0.64 : this.weather === 'DAMP' ? 0.80 : 1.0;

    // 3. Flags, VSC Live Delta & Physical Aston Martin Vantage GT3 Safety Car Timers
    let speedCap: number | undefined = undefined;
    if (this.scActive) {
      const pit = this.track.data.pitLane;
      const pitDir = pit.side === 'right' ? 1 : -1;
      const lenM = this.track.lengthMeters;
      const exitMergeM = pit.exitMergeM ?? 185;
      const exitMergeT = wrapT(pit.exitLineT + exitMergeM / lenM);
      const isYasTun = pit.exitStyle === 'yas_marina_tunnel';
      const yasTunLenM = pit.tunnelLengthM ?? 185;
      const yasTunEndT = isYasTun ? wrapT(pit.exitLineT + yasTunLenM / lenM) : pit.exitLineT;
      const yasRejoinDir = (pit.exitRejoinSide ?? 'left') === 'right' ? 1 : -1;

      this.scTimerSec -= stepDt;
      this.scActive = true;
      this.flag = 'SC';
      this.vscDeltaSec = null;
      this.track.sampleAt(this.scT, this.tmpSample);
      const scHW = this.track.getHalfWidthAt(this.scT);
      const pitLimitMs = pit.speedLimitKmh / 3.6;

      if (this.scPitSubPhase === 'PIT_EXIT') {
        this.scPhase = 'DEPLOYED';
        const inFastLane = forwardDeltaT(this.scT, pit.exitLineT) > 0 && forwardDeltaT(this.scT, pit.exitLineT) < 0.15;
        if (inFastLane) {
          this.scSpeedMs = pitLimitMs;
          let scFastExtra = getPitFastLaneExtra(pit);
          if (pit.garagesTrackSide) {
            const remExitM = forwardDeltaT(this.scT, pit.exitLineT) * lenM;
            if (remExitM >= 0 && remExitM < 38.0) {
              const u = clamp(1.0 - remExitM / 38.0, 0, 1);
              const su = u * u * (3 - 2 * u);
              scFastExtra = scFastExtra * (1 - su) + 4.0 * su;
            }
          }
          this.scLatOffset = pitDir * (scHW + scFastExtra);
          this.scTunnelYOffset = 0;
        } else if (isYasTun && isInRangeT(this.scT, pit.exitLineT, yasTunEndT)) {
          const u = clamp((forwardDeltaT(pit.exitLineT, this.scT) * lenM) / yasTunLenM, 0, 1);
          const sCurve = u * u * (3 - 2 * u);
          const startLat = pitDir * (scHW + 4.15);
          const endLat = yasRejoinDir * (scHW + 4.15);
          this.scLatOffset = startLat + (endLat - startLat) * sCurve;
          this.scTunnelYOffset = -4.2 * Math.pow(Math.sin(Math.PI * u), 1.35);
          this.scSpeedMs = Math.min(37.0, this.scSpeedMs + 5.8 * stepDt);
        } else {
          this.scTunnelYOffset = 0;
          this.scSpeedMs = Math.min(37.0, this.scSpeedMs + 5.8 * stepDt);
          this.scLatOffset += (0 - this.scLatOffset) * Math.min(1, 2.2 * stepDt);
          const pastMerge = forwardDeltaT(exitMergeT, this.scT) < 0.18;
          if (pastMerge && Math.abs(this.scLatOffset) < 0.8) {
            this.scPitSubPhase = 'ON_TRACK';
            this.scLatOffset = 0;
          }
        }
      } else if (this.scPitSubPhase === 'PIT_ENTRY') {
        this.scPhase = 'IN_THIS_LAP';
        this.scTunnelYOffset = 0;
        const targetLat = pitDir * (scHW + getPitFastLaneExtra(pit));
        this.scLatOffset += (targetLat - this.scLatOffset) * Math.min(1, 2.8 * stepDt);
        this.scSpeedMs = Math.max(pitLimitMs, this.scSpeedMs - 11.5 * stepDt);
        const pastEntryLine = isInRangeT(this.scT, pit.entryLineT, wrapT(pit.exitLineT - 0.004));
        const nearBox = forwardDeltaT(pit.boxStopT, this.scT) < 0.04;
        if (pastEntryLine && nearBox) {
          this.scTimerSec = -99; // cleanly parked inside pit lane
        }
      } else {
        // ON_TRACK cruising: authentic Aston Martin Vantage F1 Safety Car pace (54-66 m/s = 195-238 km/h straights!)
        this.scTunnelYOffset = 0;
        let maxAbsC = Math.abs(this.tmpSample.curv);
        for (const dm of [25, 55, 90]) {
          this.track.sampleAt(wrapT(this.scT + dm / lenM), this.tmpSample);
          maxAbsC = Math.max(maxAbsC, Math.abs(this.tmpSample.curv));
        }
        const gt3CornerMs = clamp(Math.sqrt(15.2 / Math.max(0.0022, maxAbsC)), 18.0, 66.0);
        let minBehindM = 9999;
        for (let i = 0; i < this.racers.length; i++) {
          const o = this.racers[i];
          if (o.state.retired || isInsidePitLane(o.state.pitState)) continue;
          const behindM = forwardDeltaT(o.state.t, this.scT) * lenM;
          if (behindM >= 0 && behindM < minBehindM) minBehindM = behindM;
        }
        const bunchCapMs = minBehindM > 90 ? 46.0 : 66.0;
        const targetScSpeed = Math.min(gt3CornerMs, bunchCapMs);
        if (this.scSpeedMs < targetScSpeed) {
          this.scSpeedMs = Math.min(targetScSpeed, this.scSpeedMs + 8.5 * stepDt);
        } else {
          this.scSpeedMs = Math.max(targetScSpeed, this.scSpeedMs - 14.0 * stepDt);
        }

        // Prevent SC ending prematurely while recovery truck is still clearing a stranded car
        if (this.activeRecoveryRacer && !this.activeRecoveryRacer.state.retiredCleared && this.scTimerSec < 13.0) {
          this.scTimerSec = 13.0;
        }
        if (this.scTimerSec <= 10.0) {
          if (!this.scInThisLapAnnounced) {
            this.scInThisLapAnnounced = true;
            this.emitStewardNotice('SAFETY CAR IN THIS LAP', 'warn', 4.0);
            this.engineer.reportScInThisLap?.(nowMs);
          }
          this.scPhase = 'IN_THIS_LAP';
          const approachStartT = wrapT(pit.entryT - 100 / lenM);
          if (isInRangeT(this.scT, approachStartT, pit.entryLineT)) {
            this.scPitSubPhase = 'PIT_ENTRY';
          } else {
            this.scLatOffset += (pitDir * scHW * 0.25 - this.scLatOffset) * Math.min(1, 0.8 * stepDt);
          }
        } else {
          this.scPhase = 'DEPLOYED';
          this.scLatOffset += (0 - this.scLatOffset) * Math.min(1, 1.5 * stepDt);
        }
      }

      this.scT = wrapT(this.scT + (this.scSpeedMs / lenM) * stepDt);
      this.scWheelSpin -= (this.scSpeedMs / 0.34) * stepDt;
      // No artificial hard speedCap under SC — drivers manage pace naturally behind the Safety Car!
      speedCap = undefined;

      // FIA 10-car-length Safety Car gap check (> 65m gap while driving slowly under SC)
      if (
        this.scPitSubPhase === 'ON_TRACK' &&
        !autopilotActive &&
        !this.player.state.retired &&
        !isInsidePitLane(this.player.state.pitState)
      ) {
        let gapAheadM = forwardDeltaT(this.player.state.t, this.scT) * lenM;
        for (let i = 0; i < this.racers.length; i++) {
          const o = this.racers[i];
          if (o.isPlayer || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
          const d = forwardDeltaT(this.player.state.t, o.state.t) * lenM;
          if (d > 2 && d < gapAheadM) gapAheadM = d;
        }
        if (gapAheadM > 65 && this.player.state.speedMs < 38) {
          this.scGapTimerSec += stepDt;
          if (this.scGapTimerSec > 4.0 && !this.scGapWarned) {
            this.scGapWarned = true;
            this.emitStewardNotice('STAY WITHIN 10 CAR LENGTHS OF SAFETY CAR', 'warn', 3.6);
          } else if (this.scGapTimerSec > 7.5) {
            this.scGapTimerSec = 0;
            this.player.state.timePenaltySec += 5;
            this.emitStewardNotice('5s TIME PENALTY — SAFETY CAR GAP INFRINGEMENT', 'pen', 5.0);
            this.engineer.reportPenalty?.(5, 'SAFETY CAR GAP INFRINGEMENT', nowMs);
          }
        } else {
          this.scGapTimerSec = Math.max(0, this.scGapTimerSec - stepDt);
        }
      }

      if (this.scTimerSec <= -18 || (this.scPitSubPhase === 'PIT_ENTRY' && this.scTimerSec <= -50)) {
        this.scActive = false;
        this.scPhase = 'NONE';
        this.scPitSubPhase = 'NONE';
        this.scLatOffset = 0;
        this.scTunnelYOffset = 0;
        this.scGapTimerSec = 0;
        this.scGapWarned = false;
        this.scInThisLapAnnounced = false;
        this.activeIncidentCause = null;
        this.incidentSector = null;
        this.noOvertakeWarning = null;
        this.neutralizedOrder.clear();
        this.yellowSectorAheadIds.clear();
        this.playerWasInYellowSector = false;
        this.illegalOvertakeDriverId = null;
        this.illegalOvertakeGraceSec = 0;
        this.flag = 'GREEN';
        this.engineer.reportTrackGreen?.(nowMs);
      }
    } else if (this.vscTimerSec > 0) {
      this.vscTimerSec -= stepDt;
      // Prevent VSC ending prematurely while recovery truck is still on track clearing a car
      if (this.activeRecoveryRacer && !this.activeRecoveryRacer.state.retiredCleared && this.vscTimerSec < 13.5) {
        this.vscTimerSec = 13.5;
      }
      if (this.vscTimerSec <= 12.0 && !this.vscEndingAnnounced) {
        this.vscEnding = true;
        this.vscEndingAnnounced = true;
        this.emitStewardNotice('VSC ENDING — PREPARE FOR GREEN', 'warn', 4.5);
        this.engineer.reportVscEnding?.(nowMs);
      }
      this.flag = 'VSC';
      this.incidentSector = null;
      const targetVscSpeedMs = 50;
      const prevDelta = this.vscDeltaSec ?? 0.35;
      this.vscDeltaSec = clamp(
        prevDelta + ((targetVscSpeedMs - this.player.state.speedMs) * stepDt) / targetVscSpeedMs,
        -5.0,
        5.0
      );
      if (this.vscTimerSec <= 0) {
        // FIA VSC infringement check: negative delta below -0.2s at VSC end -> 5s/10s penalty + steward notice
        if (this.vscDeltaSec < -0.2 && !autopilotActive) {
          const vscPen = this.vscDeltaSec < -1.5 ? 10 : 5;
          this.player.state.timePenaltySec += vscPen;
          this.emitStewardNotice(`${vscPen}s TIME PENALTY — VSC DELTA INFRINGEMENT`, 'pen', 5.0);
          this.engineer.reportPenalty?.(vscPen, 'VSC DELTA INFRINGEMENT', nowMs);
        }
        this.vscDeltaSec = null;
        this.vscEnding = false;
        this.vscEndingAnnounced = false;
        this.activeIncidentCause = null;
        this.incidentSector = null;
        this.noOvertakeWarning = null;
        this.neutralizedOrder.clear();
        this.yellowSectorAheadIds.clear();
        this.playerWasInYellowSector = false;
        this.illegalOvertakeDriverId = null;
        this.illegalOvertakeGraceSec = 0;
        this.flag = 'GREEN';
        this.engineer.reportTrackGreen?.(nowMs);
      }
    } else if (this.yellowTimerSec > 0) {
      if (this.prevActiveFlag !== 'YELLOW') {
        this.captureNeutralizedOrder();
        this.yellowSectorAheadIds.clear();
        this.playerWasInYellowSector = false;
      }
      this.yellowTimerSec -= stepDt;
      this.vscDeltaSec = null;
      const pInYellow =
        this.incidentSector !== null && this.getSectorForT(this.player.state.t) === this.incidentSector;
      this.noOvertakeWarning = pInYellow
        ? 'NO OVERTAKING'
        : this.incidentSector !== null
          ? `YELLOW SECTOR ${this.incidentSector}`
          : 'NO OVERTAKING';
      this.flag = 'YELLOW';
      if (this.yellowTimerSec <= 0) {
        this.incidentSector = null;
        this.noOvertakeWarning = null;
        this.neutralizedOrder.clear();
        this.yellowSectorAheadIds.clear();
        this.playerWasInYellowSector = false;
        this.flag = 'GREEN';
      }
    }
    this.stewardNoticeTimerSec = Math.max(0, this.stewardNoticeTimerSec - stepDt);
    if (this.stewardNoticeTimerSec <= 0) {
      this.stewardNotice = null;
    }
    this.blackWhiteTimerSec = Math.max(0, this.blackWhiteTimerSec - stepDt);
    if (this.raceFinished) {
      this.vscDeltaSec = null;
      this.noOvertakeWarning = null;
      this.flag = 'CHEQUERED';
    } else if (this.flag !== 'SC' && this.flag !== 'VSC' && this.flag !== 'YELLOW') {
      this.vscDeltaSec = null;
      this.noOvertakeWarning = null;
      this.lappingCarAheadCode = null;
      if (this.blackWhiteTimerSec > 0) {
        this.flag = 'BLACK_WHITE';
      } else {
        let playerBlue = false;
        let playerQualiBlue = false;
        let closestLapperBehindM = 999;
        const lenM = this.track.lengthMeters;
        if (!isInsidePitLane(this.player.state.pitState) && !this.player.state.retired) {
          if (this.sessionMode === 'RACE') {
            for (let i = 0; i < this.racers.length; i++) {
              const o = this.racers[i];
              if (o.isPlayer || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
              if (o.state.totalProgress - this.player.state.totalProgress > 0.65) {
                const behindM = forwardDeltaT(o.state.t, this.player.state.t) * lenM;
                if (behindM > 0 && behindM < 105) {
                  playerBlue = true;
                  closestLapperBehindM = Math.min(closestLapperBehindM, behindM);
                }
              } else if (this.player.state.totalProgress - o.state.totalProgress > 0.65) {
                const aheadM = forwardDeltaT(this.player.state.t, o.state.t) * lenM;
                if (aheadM > 0 && aheadM < 95 && !this.lappingCarAheadCode) {
                  this.lappingCarAheadCode = o.driverCode;
                }
              }
            }
          } else if (this.sessionMode === 'QUALIFYING') {
            for (let i = 0; i < this.racers.length; i++) {
              const o = this.racers[i];
              if (o.isPlayer || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
              if (this.player.qualiRunState !== 'FLYING' && o.qualiRunState === 'FLYING') {
                const behindM = forwardDeltaT(o.state.t, this.player.state.t) * lenM;
                if (behindM > 0 && behindM < 95) {
                  playerQualiBlue = true;
                  closestLapperBehindM = Math.min(closestLapperBehindM, behindM);
                }
              } else if (this.player.qualiRunState === 'FLYING' && o.qualiRunState !== 'FLYING') {
                const aheadM = forwardDeltaT(this.player.state.t, o.state.t) * lenM;
                if (aheadM > 0 && aheadM < 95 && !this.lappingCarAheadCode) {
                  this.lappingCarAheadCode = o.driverCode;
                }
              }
            }
          }
        }
        if (playerBlue) {
          this.flag = 'BLUE';
          this.noOvertakeWarning = 'BLUE FLAG — LET FASTER CAR PASS';
          const pHW = this.track.getHalfWidthAt(this.player.state.t);
          if (!autopilotActive && closestLapperBehindM < 45 && Math.abs(this.player.state.lateralOffset) < pHW - 2.1) {
            // 2026 FIA Penalty Guidelines: failing to respect blue flags (~8 panels = 7.2s) or delaying with Overtake Mode
            const rateMult = this.player.state.overtakeActive || playerInput.deploy ? 1.8 : 1.0;
            this.playerBlueFlagIgnoreSec += stepDt * rateMult;
            if (this.playerBlueFlagIgnoreSec >= 7.2) {
              this.blueFlagViolations += 1;
              const isStopGo = this.blueFlagViolations >= 3;
              const bfPen = this.blueFlagViolations >= 2 ? 10 : 5;
              this.player.state.timePenaltySec += bfPen;
              if (isStopGo) this.player.state.stopAndGoPending = true;
              const label = isStopGo
                ? '10s STOP-AND-GO — FAILING TO RESPECT BLUE FLAGS'
                : `${bfPen}s TIME PENALTY — FAILING TO RESPECT BLUE FLAGS`;
              this.emitStewardNotice(label, 'pen', 5.0);
              this.engineer.reportPenalty?.(bfPen, 'FAILING TO RESPECT BLUE FLAGS', nowMs);
              this.playerBlueFlagIgnoreSec = 0;
            }
          } else {
            this.playerBlueFlagIgnoreSec = Math.max(0, this.playerBlueFlagIgnoreSec - stepDt * 0.6);
          }
        } else if (playerQualiBlue) {
          this.flag = 'BLUE';
          this.noOvertakeWarning = 'BLUE FLAG — FAST CAR ON HOT LAP';
          const pHW = this.track.getHalfWidthAt(this.player.state.t);
          if (!autopilotActive && closestLapperBehindM < 25 && Math.abs(this.player.state.lateralOffset) < pHW - 2.0) {
            this.qualiImpedeSec += stepDt;
            if (this.qualiImpedeSec >= 2.5) {
              this.qualiImpedeSec = 0;
              this.player.state.timePenaltySec += 5;
              this.emitStewardNotice('3-PLACE GRID PENALTY (5s) — IMPEDING IN QUALIFYING', 'pen', 5.2);
              this.engineer.reportPenalty?.(5, 'IMPEDING IN QUALIFYING', nowMs);
            }
          } else {
            this.qualiImpedeSec = Math.max(0, this.qualiImpedeSec - stepDt * 0.7);
          }
        } else {
          this.playerBlueFlagIgnoreSec = 0;
          this.qualiImpedeSec = 0;
          this.flag = 'GREEN';
        }
      }
    }
    if (
      (this.prevActiveFlag === 'YELLOW' || this.prevActiveFlag === 'VSC' || this.prevActiveFlag === 'SC') &&
      this.flag === 'GREEN'
    ) {
      this.greenClearTimerSec = 2.5;
    }
    this.greenClearTimerSec = Math.max(0, this.greenClearTimerSec - stepDt);
    this.prevActiveFlag = this.flag;
    this.physicsCtx.speedCapMs = speedCap;

    // 4. Advance Every Car (Player + 21 AI)
    const drsZones = this.track.data.drsZones ?? [];
    const otDetT = this.track.data.overtakeDetectionT ?? drsZones[0]?.detectionT;
    const otActT = this.track.data.overtakeActivationT;
    const hasSeparateOtAct = otDetT !== undefined && otActT !== undefined && Math.abs(deltaT(otDetT, otActT)) > 0.001;
    const lowGripSm = this.weather === 'DAMP';
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      if (r.qualiEliminated) continue;
      const prevT = r.state.t;
      const prevLap = r.state.lap;
      const prevTotalProgress = r.state.totalProgress;

      // Smooth slipstream behind car directly ahead within 34 m & lateral 2.6 m
      this.physicsCtx.slipstreamBonus = this.computeSlipstream(r);
      this.physicsCtx.rewardPitBonusSec = r.isPlayer ? this.engineer.rewards.pitStopBonusSec : 0;
      this.track.sampleAt(r.state.t, this.tmpSample);
      this.physicsCtx.roadCurvature = this.tmpSample.curv;
      // Decrement FIA stewards collision penalty cooldown & post-contact track-limits grace
      r.state.collisionPenaltyCooldownSec = Math.max(0, (r.state.collisionPenaltyCooldownSec ?? 0) - stepDt);
      r.state.recentContactGraceSec = Math.max(0, (r.state.recentContactGraceSec ?? 0) - stepDt);

      // 2026 FIA Active Aero Straight Mode (SM): STRICTLY inside published FIA zones only!
      const drsZone = this.track.getDrsZoneAt(r.state.t, lowGripSm);
      const smZone = Boolean(drsZone);
      const canUseSm =
        this.weather !== 'WET' &&
        (this.flag === 'GREEN' || this.flag === 'BLUE' || this.flag === 'BLACK_WHITE') &&
        (r.state.pitState === 'ON_TRACK' || r.state.pitState === 'REQUESTED');
      if (smZone && canUseSm) {
        r.state.drsAvailable = true;
      } else {
        r.state.drsAvailable = false;
        r.state.drsActive = false;
        if (!smZone && r.isPlayer) this.playerManualDrsClosedZone = -1;
      }
      if (this.flag === 'SC' || this.flag === 'VSC' || this.weather === 'WET') {
        r.state.overtakeEligible = false;
        r.state.overtakePending = false;
        r.state.overtakeActive = false;
      }
      this.physicsCtx.drsZoneActive = r.state.drsAvailable;
      this.physicsCtx.overtakeEligible = r.state.overtakeEligible;

      // Per-car pit traffic context (double-stack queuing, fast-lane spacing & safe release hold)
      if (isInsidePitLane(r.state.pitState)) {
        const pitCfg = this.track.data.pitLane;
        const lenM = this.track.lengthMeters;
        const fastLaneOff = (pitCfg.side === 'right' ? 1 : -1) * (this.track.getHalfWidthAt(r.state.t) + getPitFastLaneExtra(pitCfg));
        const boxT = r.state.teamPitBoxT >= 0 ? r.state.teamPitBoxT : pitCfg.boxStopT;
        let boxOcc = false;
        let leadGapM: number | undefined;
        let relBlocked = false;
        const checkRel = r.state.pitState === 'SERVICING' && r.state.pitTimerSec <= 0.05;
        for (let k = 0; k < this.racers.length; k++) {
          const o = this.racers[k];
          if (o === r || o.state.retired) continue;
          const os = o.state.pitState;
          if (!boxOcc && o.teamId === r.teamId) {
            if (
              os === 'BOX_TURN_IN' ||
              os === 'SERVICING' ||
              (os === 'BOX_RELEASE' && forwardDeltaT(boxT, o.state.t) * lenM < 9.5)
            ) {
              boxOcc = true;
            }
          }
          const oWaitingOnApron =
            Boolean(o.state.pitDoubleStackWaiting) ||
            (os === 'FAST_LANE' && Math.abs(o.state.lateralOffset - fastLaneOff) > 2.2);
          if (os === 'ENTERING' || os === 'FAST_LANE' || os === 'BOX_RELEASE' || os === 'PIT_EXIT_DRIVE') {
            if (!(oWaitingOnApron && o.teamId !== r.teamId)) {
              const aheadM = forwardDeltaT(r.state.t, o.state.t) * lenM;
              if (aheadM > 0.1 && aheadM < 26 && Math.abs(o.state.lateralOffset - r.state.lateralOffset) < 2.6) {
                if (leadGapM === undefined || aheadM < leadGapM) leadGapM = aheadM;
              }
            }
          }
          if (
            checkRel &&
            !o.state.pitDoubleStackWaiting &&
            (os === 'FAST_LANE' || os === 'BOX_RELEASE' || os === 'PIT_EXIT_DRIVE') &&
            o.state.speedMs > 3.0
          ) {
            const dLong = deltaT(r.state.t, o.state.t) * lenM;
            if (dLong >= -15.0 && dLong <= 6.5) {
              relBlocked = true;
            }
          }
        }
        this.physicsCtx.pitBoxOccupied = boxOcc;
        this.physicsCtx.pitFastLaneLeadGapM = leadGapM;
        this.physicsCtx.pitReleaseBlocked = relBlocked;
      } else {
        this.physicsCtx.pitBoxOccupied = false;
        this.physicsCtx.pitFastLaneLeadGapM = undefined;
        this.physicsCtx.pitReleaseBlocked = false;
      }

      const useRealF1 = this.aiDifficulty === 'REAL';
      if (r.isPlayer && !autopilotActive) {
        this.physicsCtx.assistMode = this.assistMode;
        this.physicsCtx.steerSensMult = steerSensMult;
        this.physicsCtx.isPlayer = true;
        this.physicsCtx.realF1GripMult = useRealF1 ? this.realTrackGripComp : 1.0;
        this.physicsCtx.realF1PowerMult = useRealF1 ? this.realTrackPowerComp : 1.0;
        // 2026 Active Aero Straight Mode (SM): auto-opens inside SM zones; F closes manually (braking also closes)
        const zoneKey = drsZone ? drsZone.index : 99;
        if ((playerInput.closeDrs || playerInput.toggleDrs) && r.state.drsActive && smZone) {
          r.state.drsActive = false;
          this.playerManualDrsClosedZone = zoneKey;
        } else if (
          r.state.drsAvailable &&
          !r.state.drsActive &&
          smZone &&
          this.playerManualDrsClosedZone !== zoneKey &&
          playerInput.brake < 0.05 &&
          Math.abs(playerInput.steer) < 0.36
        ) {
          r.state.drsActive = true;
        }
        if (playerHoldOnClutch) {
          // Hold stationary on the grid without engaging reverse gear!
          r.state.speedMs = 0;
          r.state.vLong = 0;
          r.state.vLat = 0;
          r.state.yawRate = 0;
          r.state.inReverse = false;
          r.state.rpmNorm = this.launchRpmNorm;
          r.state.gear = 1;
        } else {
          stepCarPhysics(r.state, playerInput, this.physicsCtx, stepDt);
        }
        if (autopilotInvalidated) r.state.lapInvalidated = true;
      } else {
        this.physicsCtx.assistMode = 'BALANCED';
        this.physicsCtx.steerSensMult = 1.0;
        this.physicsCtx.isPlayer = r.isPlayer;
        this.physicsCtx.realF1GripMult = useRealF1 ? this.realTrackGripComp : 1.0;
        this.physicsCtx.realF1PowerMult = useRealF1 ? this.realTrackPowerComp : 1.0;
        this.computeAiInput(r, stepDt, nowMs);
        if (r.isPlayer && autopilotActive && playerInput.togglePit) {
          this.aiInput.togglePit = true;
        }
        stepCarPhysics(r.state, this.aiInput, this.physicsCtx, stepDt);
        if (r.isPlayer && autopilotActive) r.state.lapInvalidated = true;
      }

      // 2026 FIA Overtake Mode 2-stage Detection (OT D) -> Activation (OT A) Check
      if (otDetT !== undefined && this.crossedT(prevT, r.state.t, otDetT)) {
        const qualified =
          this.weather !== 'WET' &&
          this.flag === 'GREEN' &&
          this.sessionMode === 'RACE' &&
          r.state.lap >= 1 &&
          r.state.totalRaceTimeSec > 10 &&
          this.getGapToAheadSec(r) <= 1.0;
        if (hasSeparateOtAct) {
          r.state.overtakePending = qualified;
        } else {
          r.state.overtakeEligible = qualified;
          r.state.overtakePending = false;
        }
      }
      if (hasSeparateOtAct && otActT !== undefined && this.crossedT(prevT, r.state.t, otActT)) {
        r.state.overtakeEligible =
          Boolean(r.state.overtakePending) &&
          this.weather !== 'WET' &&
          this.flag === 'GREEN' &&
          this.sessionMode === 'RACE';
        r.state.overtakePending = false;
      }

      // Update wheel spin visual & elapsed race clock
      r.wheelSpin -= (r.state.vLong / 0.36) * stepDt;
      if (!r.state.retired && !this.raceFinished) {
        r.state.totalRaceTimeSec += stepDt;
      }

      // Timing & Sectors
      r.state.lapTimeSec += stepDt;
      if (prevTotalProgress < 0 && prevT > 0.5 && r.state.t < 0.5) {
        r.state.lap = 1;
        if (this.sessionMode !== 'RACE') {
          r.state.lapTimeSec = 0;
          r.state.sectorStartSec = 0;
        }
        r.state.currentSectorIdx = 0;
        r.state.totalProgress = r.state.t;
      } else {
        const s1 = this.track.data.sectors[0];
        const s2 = this.track.data.sectors[1];
        if (r.state.currentSectorIdx === 0 && prevT < s1 && r.state.t >= s1) {
          this.recordSector(r, 0, r.state.lapTimeSec - r.state.sectorStartSec);
          r.state.sectorStartSec = r.state.lapTimeSec;
          r.state.currentSectorIdx = 1;
        } else if (r.state.currentSectorIdx === 1 && prevT < s2 && r.state.t >= s2) {
          this.recordSector(r, 1, r.state.lapTimeSec - r.state.sectorStartSec);
          r.state.sectorStartSec = r.state.lapTimeSec;
          r.state.currentSectorIdx = 2;
        }
      }

      // Auto-recharge battery gently during player Qualifying OUT_LAP / COOL_LAP
      if (r.isPlayer && this.sessionMode === 'QUALIFYING' && r.qualiRunState !== 'FLYING') {
        r.state.ersCharge = Math.min(100, r.state.ersCharge + 7.5 * stepDt);
      }

      // Tick down two-tap Tab abort confirmation timer (no automatic speed-based aborts!)
      if (r.isPlayer && this.qualiAbortConfirmTimerSec > 0) {
        this.qualiAbortConfirmTimerSec = Math.max(0, this.qualiAbortConfirmTimerSec - stepDt);
      }

      // Lap Completion (guard staggered Practice/Quali AI out-laps & player 3-lap Quali Lap 1 recharge out-lap)
      if (r.state.lap > prevLap) {
        if (r.isPlayer) this.qualiAbortConfirmTimerSec = 0;
        const lapTime = r.state.lapTimeSec;
        const isAiStaggeredOutLap = !r.isPlayer && this.sessionMode !== 'RACE' && prevLap === 1;
        const isPlayerQualiOutLap =
          r.isPlayer && this.sessionMode === 'QUALIFYING' && r.qualiRunState !== 'FLYING';
        const minFullLapSec = Math.max(30, this.track.data.lengthKm * 11.5);
        const countsAsFullLap = !isAiStaggeredOutLap && !isPlayerQualiOutLap && lapTime >= minFullLapSec;

        if (isPlayerQualiOutLap) {
          const finishedStage = this.sessionMode === 'QUALIFYING' && r.state.lap > this.totalLaps;
          if (finishedStage) {
            this.completeQualiStage(nowMs);
          } else {
            r.qualiRunState = 'FLYING';
            r.qualiSlowTimerSec = 0;
            r.state.ersCharge = 100;
            r.state.lapInvalidated = false;
          }
        } else if (countsAsFullLap) {
          this.recordSector(r, 2, lapTime - r.state.sectorStartSec);
          const valid = !r.state.lapInvalidated && !(r.isPlayer && autopilotInvalidated);

          if (valid) {
            if (r.state.bestLapSec === null || lapTime < r.state.bestLapSec) r.state.bestLapSec = lapTime;
            if (this.fastestLapSec === null || lapTime < this.fastestLapSec) this.fastestLapSec = lapTime;
            if (this.sessionMode === 'QUALIFYING') {
              if (r.bestQualiLapSec === null || lapTime < r.bestQualiLapSec) r.bestQualiLapSec = lapTime;
              if (this.fastestQualiSec === null || lapTime < this.fastestQualiSec) this.fastestQualiSec = lapTime;
            }
          }

          if (r.isPlayer) {
            const finishedStage = this.sessionMode === 'QUALIFYING' && r.state.lap > this.totalLaps;
            const finishedRace = this.sessionMode === 'RACE' && r.state.lap > this.totalLaps;
            if (finishedRace) this.raceFinished = true;
            if (finishedStage) this.completeQualiStage(nowMs);
            this.engineer.onLapCompleted({
              lapTimeSec: lapTime,
              lapInvalidated: !valid,
              position: this.getPlayerPosition(),
              isRaceFinish: finishedRace || (finishedStage && this.raceFinished),
              nowMs,
            });
          }
        } else if (r.isPlayer && lapTime > 20) {
          const finishedStage = this.sessionMode === 'QUALIFYING' && r.state.lap > this.totalLaps;
          const finishedRace = this.sessionMode === 'RACE' && r.state.lap > this.totalLaps;
          if (finishedRace) this.raceFinished = true;
          if (finishedStage) this.completeQualiStage(nowMs);
          this.engineer.onLapCompleted({
            lapTimeSec: lapTime,
            lapInvalidated: true,
            position: this.getPlayerPosition(),
            isRaceFinish: finishedRace || (finishedStage && this.raceFinished),
            nowMs,
          });
        }

        if (!r.isPlayer && this.sessionMode === 'QUALIFYING') {
          const plan = r.qualiPlan ?? 'OUT_HOT_HOT';
          const nextLap = r.state.lap;
          if (plan === 'OUT_HOT_COOL') {
            r.qualiRunState = nextLap === 2 ? 'FLYING' : 'COOL_LAP';
          } else if (plan === 'OUT_OUT_HOT') {
            r.qualiRunState = nextLap >= 3 ? 'FLYING' : 'OUT_LAP';
          } else {
            r.qualiRunState = nextLap >= 2 ? 'FLYING' : 'OUT_LAP';
          }
          if (r.qualiRunState === 'FLYING') {
            r.state.ersCharge = 100;
            r.state.tyreWear = 0;
            r.state.tyreWearWheels = [0, 0, 0, 0];
          }
        }

        r.state.lapTimeSec = 0;
        r.state.lapHarvestedMj = 0;
        r.state.sectorStartSec = 0;
        r.state.currentSectorIdx = 0;
        r.state.lapInvalidated = false;
        r.defendUsed = false;
        r.defendUsedThisStraight = false;
        r.defendActiveOnStraight = false;
        r.straightLaneMoves = 0;
        r.passCommitSide = 0;
        r.passTargetId = null;
        r.towTargetId = null;
        r.towLockedLat = null;
        r.fakePitAnnounced = false;
      }

      // 2026 FIA Stewarding: non-contact forcing-off-track detection (exempts forced victim from track-limit strikes!)
      this.evaluateForcingOffTrack(r, nowMs);

      // FIA Track Limits Detection (all 4 wheels outside white line)
      this.checkTrackLimits(r);

      // FIA Pit Lane Speeding Steward Notices (with exact km/h over!)
      if (r.isPlayer && r.state.pitSpeedingOverKmh && r.state.pitSpeedingOverKmh > 1.0) {
        const over = r.state.pitSpeedingOverKmh;
        r.state.pitSpeedingOverKmh = 0;
        if (this.sessionMode === 'RACE') {
          if (over > 15) {
            this.emitStewardNotice(`10s STOP-AND-GO — PIT LANE SPEEDING (+${over.toFixed(1)} KM/H)`, 'pen', 5.4);
            this.engineer.reportPenalty?.(10, 'PIT LANE SPEEDING', nowMs);
          } else if (over > 6) {
            this.emitStewardNotice(`10s TIME PENALTY — PIT LANE SPEEDING (+${over.toFixed(1)} KM/H)`, 'pen', 5.2);
            this.engineer.reportPenalty?.(10, 'PIT LANE SPEEDING', nowMs);
          } else {
            this.emitStewardNotice(`5s TIME PENALTY — PIT LANE SPEEDING (+${over.toFixed(1)} KM/H)`, 'pen', 5.0);
            this.engineer.reportPenalty?.(5, 'PIT LANE SPEEDING', nowMs);
          }
        } else {
          this.emitStewardNotice(`PIT LANE SPEEDING (+${over.toFixed(1)} KM/H) — REPRIMAND`, 'warn', 4.0);
        }
      }

      // FIA Appendix L Ch. IV Art. 4: Crossing solid pit-exit blend line (+5s)
      if (
        r.isPlayer &&
        this.sessionMode === 'RACE' &&
        !autopilotActive &&
        r.state.pitExitMergeTimer > 2.2 &&
        !r.state.pitExitBlendPenaltyIssued &&
        r.state.pitState === 'ON_TRACK' &&
        this.track.data.pitLane.exitStyle !== 'yas_marina_tunnel' &&
        this.track.data.pitLane.exitStyle !== 'monaco_ste_devote'
      ) {
        const pDir = this.track.data.pitLane.side === 'right' ? 1 : -1;
        const eHW = this.track.getHalfWidthAt(r.state.t);
        if (r.state.lateralOffset * pDir < eHW - 0.25) {
          r.state.pitExitBlendPenaltyIssued = true;
          r.state.timePenaltySec += 5;
          this.emitStewardNotice('5s TIME PENALTY — CROSSING PIT EXIT LINE', 'pen', 5.0);
          this.engineer.reportPenalty?.(5, 'CROSSING PIT EXIT LINE', nowMs);
        }
      }

      // Yas Marina Race Director Notes: No overtaking inside the pit-exit tunnel
      if (r.isPlayer && r.state.pitState === 'PIT_EXIT_TUNNEL' && !autopilotActive && !r.state.pitExitBlendPenaltyIssued) {
        for (let k = 0; k < this.racers.length; k++) {
          const o = this.racers[k];
          if (o.isPlayer || o.state.pitState !== 'PIT_EXIT_TUNNEL') continue;
          if (forwardDeltaT(o.state.t, r.state.t) * this.track.lengthMeters > 1.5 && r.state.speedMs > o.state.speedMs + 2.0) {
            r.state.pitExitBlendPenaltyIssued = true;
            r.state.timePenaltySec += 5;
            this.emitStewardNotice('5s TIME PENALTY — OVERTAKING IN PIT EXIT TUNNEL', 'pen', 5.0);
            this.engineer.reportPenalty?.(5, 'OVERTAKING IN PIT EXIT TUNNEL', nowMs);
            break;
          }
        }
      }

      // Official FIA SC2 Line arbitration when exiting pit lane under SC/VSC
      if ((this.flag === 'SC' || this.flag === 'VSC') && !isInsidePitLane(r.state.pitState)) {
        const sc2T = this.track.getSc2T();
        const crossedSc2 = isInRangeT(sc2T, prevT, r.state.t) && forwardDeltaT(prevT, r.state.t) < 0.15;
        if (crossedSc2 && r.state.pitExitMergeTimer > 0) {
          this.captureNeutralizedOrder();
        }
      }

      // FIA Appendix L Ch. IV Art. 2(b): Straight-line weaving steward check
      this.evaluateStraightWeaving(r, stepDt, nowMs);

      // Organic Mechanical Reliability Check (AI weighted by real 2026 reliability; capped at 2 per race)
      if (
        !r.isPlayer &&
        !r.state.retired &&
        this.sessionMode === 'RACE' &&
        r.state.lap >= 2 &&
        this.aiRetirementCount < 2 &&
        Math.random() < (r.reliabilityPu + r.reliabilityChassis) * 0.0014 * stepDt
      ) {
        this.aiRetirementCount += 1;
        r.state.retired = true;
        r.state.retiredTimerSec = 0;
        r.state.retiredCleared = false;
        const roll = Math.random();
        r.state.breakdownLabel = roll < 0.55 ? 'POWER UNIT FAILURE' : roll < 0.82 ? 'HYDRAULIC FAILURE' : 'GEARBOX FAILURE';
        const sec = this.getSectorForT(r.state.t);
        const tid = this.track.data.id;
        const isNarrowStreet =
          tid === 'monaco' || tid === 'baku' || tid === 'singapore' || tid === 'lasvegas' ||
          tid === 'melbourne' || tid === 'montreal' || tid === 'miami';
        const hw = this.track.getHalfWidthAt(r.state.t);
        const onLine = Math.abs(r.state.lateralOffset) < hw * 0.72;
        const incidentRoll = Math.random();
        if (isNarrowStreet || onLine) {
          if (!this.scActive && incidentRoll < 0.55) {
            this.deploySafetyCar(sec, undefined, nowMs, 'STOPPED_ON_LINE');
          } else {
            this.deployVsc(sec, undefined, nowMs, 'STOPPED_ON_LINE');
          }
        } else {
          if (!this.scActive && incidentRoll < 0.30) {
            this.deploySafetyCar(sec, undefined, nowMs, 'MECHANICAL_OFFLINE');
          } else if (incidentRoll < 0.85) {
            this.deployVsc(sec, undefined, nowMs, 'MECHANICAL_OFFLINE');
          } else {
            this.incidentSector = sec;
            this.yellowTimerSec = Math.max(this.yellowTimerSec, 22);
            this.noOvertakeWarning = 'NO OVERTAKING';
          }
        }
        this.engineer.reportCarStopped?.(r.driverCode, r.state.breakdownLabel, nowMs, sec);
      }

      // Player Mechanical Breakdowns in RACE (overheat failure in all modes; rare reliability failure in BALANCED/SIM)
      if (r.isPlayer && this.sessionMode === 'RACE') {
        if (!r.state.retired) {
          if (r.state.overheatLevel >= 0.98) {
            this.playerOverheatSec += stepDt;
            if (this.playerOverheatSec >= 3.0) {
              r.state.retired = true;
              r.state.breakdownLabel = 'POWER UNIT FAILURE';
              this.incidentSector = this.getSectorForT(r.state.t);
              this.yellowTimerSec = Math.max(this.yellowTimerSec, 15);
            }
          } else {
            this.playerOverheatSec = Math.max(0, this.playerOverheatSec - stepDt * 0.5);
          }

          if (
            !r.state.retired &&
            this.assistMode !== 'EASY' &&
            r.state.lap >= 2 &&
            Math.random() < (r.reliabilityPu + r.reliabilityChassis) * 0.0008 * stepDt
          ) {
            r.state.retired = true;
            r.state.breakdownLabel = Math.random() < 0.6 ? 'POWER UNIT FAILURE' : 'HYDRAULIC FAILURE';
            this.incidentSector = this.getSectorForT(r.state.t);
            this.yellowTimerSec = Math.max(this.yellowTimerSec, 15);
          }
        } else if (!this.raceFinished) {
          this.playerRetiredTimerSec += stepDt;
          if (this.playerRetiredTimerSec >= 3.5) {
            this.raceFinished = true;
            this.flag = 'CHEQUERED';
          }
        }
      }
    }

    // 4b. Trackside Recovery Flatbed Tow Truck hauling retired cars off-circuit
    this.updateRecoverySequence(stepDt, nowMs);

    // 4c. Strict FIA VSC / Safety Car NO-OVERTAKING Enforcement & Lasting Advantage (Art. B1.8.6 / B1.9.6)
    this.enforceNoOvertaking(stepDt, autopilotActive, nowMs);
    this.enforceLastingAdvantage(stepDt, autopilotActive, nowMs);
    this.updateTeamOrdersAndStrat(stepDt, autopilotActive, nowMs);

    // 5. Car-to-Car Solid Collisions (skip ghosted/pit/cleared retired cars)
    this.resolveCollisions();
  }

  private enforceNoOvertaking(stepDt: number, autopilotActive: boolean, nowMs: number): void {
    const inYellowSector =
      this.flag === 'YELLOW' &&
      this.incidentSector !== null &&
      this.getSectorForT(this.player.state.t) === this.incidentSector;
    if (this.flag !== 'SC' && this.flag !== 'VSC' && !inYellowSector) {
      if (this.flag !== 'YELLOW') {
        this.yellowSectorAheadIds.clear();
        this.playerWasInYellowSector = false;
      } else {
        this.playerWasInYellowSector = false;
      }
      this.illegalOvertakeDriverId = null;
      this.illegalOvertakeGraceSec = 0;
      return;
    }
    if (autopilotActive || this.player.state.retired || isInsidePitLane(this.player.state.pitState)) {
      this.noOvertakeWarning = 'NO OVERTAKING';
      return;
    }
    const lenM = this.track.lengthMeters;

    // Under YELLOW, snapshot healthy ahead cars ONLY at the instant the player enters incidentSector
    if (inYellowSector && !this.playerWasInYellowSector) {
      this.playerWasInYellowSector = true;
      this.yellowSectorAheadIds.clear();
      for (let i = 0; i < this.racers.length; i++) {
        const o = this.racers[i];
        if (o.isPlayer || o.state.retired || o.state.offTrack || isInsidePitLane(o.state.pitState)) continue;
        if (o.state.speedMs < 24 || o.state.frontWingDamage > 0.55 || o.state.puncture) continue;
        const aheadM = (o.state.totalProgress - this.player.state.totalProgress) * lenM;
        if (aheadM > 0 && aheadM < 450) {
          this.yellowSectorAheadIds.add(o.driverId);
        }
      }
    }

    const prevIllegalId = this.illegalOvertakeDriverId;
    let illegalId: string | null = null;
    let illegalCode = '';

    // 1. Never overtake the Aston Martin Vantage GT3 Safety Car while ON_TRACK and DEPLOYED
    if (this.scActive && this.scPhase === 'DEPLOYED' && this.scPitSubPhase === 'ON_TRACK') {
      const aheadOfSc = deltaT(this.scT, this.player.state.t) * lenM;
      if (aheadOfSc > 3.0 && aheadOfSc < 120) {
        illegalId = '__SC__';
        illegalCode = 'SAFETY CAR';
      }
    }

    // 2. If already giving back a specific rival's position, accept return the instant their nose is ahead (<= -0.15m)!
    if (!illegalId && prevIllegalId && prevIllegalId !== '__SC__') {
      const prevRival = this.racers.find((o) => o.driverId === prevIllegalId);
      if (
        prevRival &&
        !prevRival.state.retired &&
        !prevRival.state.offTrack &&
        !isInsidePitLane(prevRival.state.pitState)
      ) {
        if ((this.player.state.totalProgress - prevRival.state.totalProgress) * lenM > -0.15) {
          illegalId = prevRival.driverId;
          illegalCode = prevRival.driverCode;
        }
      }
    }

    // 3. Never overtake healthy moving cars that were ahead (exempting slow/damaged/off-track/retired/pit cars!)
    if (!illegalId && this.giveBackImmunitySec <= 0) {
      if (this.flag === 'YELLOW') {
        for (let i = 0; i < this.racers.length; i++) {
          const o = this.racers[i];
          if (o.isPlayer || o.state.retired || o.state.offTrack || isInsidePitLane(o.state.pitState)) continue;
          if (o.state.speedMs < 24 || o.state.frontWingDamage > 0.55 || o.state.puncture) continue;
          if (!this.yellowSectorAheadIds.has(o.driverId)) continue;
          if ((this.player.state.totalProgress - o.state.totalProgress) * lenM > 4.5) {
            illegalId = o.driverId;
            illegalCode = o.driverCode;
            break;
          }
        }
      } else {
        const playerRank = this.neutralizedOrder.get(this.player.driverId);
        if (playerRank !== undefined) {
          for (let i = 0; i < this.racers.length; i++) {
            const o = this.racers[i];
            if (o.isPlayer || o.state.retired || o.state.offTrack || isInsidePitLane(o.state.pitState)) continue;
            if (o.state.speedMs < 24 || o.state.frontWingDamage > 0.55 || o.state.puncture) continue;
            const oRank = this.neutralizedOrder.get(o.driverId);
            if (oRank === undefined || oRank >= playerRank) continue;
            if ((this.player.state.totalProgress - o.state.totalProgress) * lenM > 4.5) {
              illegalId = o.driverId;
              illegalCode = o.driverCode;
              break;
            }
          }
        }
      }
    }

    if (illegalId) {
      if (this.illegalOvertakeDriverId !== illegalId) {
        this.illegalOvertakeDriverId = illegalId;
        this.illegalOvertakeGraceSec = this.flag === 'YELLOW' ? 9.0 : 7.5;
        this.engineer.reportNoOvertake?.(
          illegalId === '__SC__'
            ? 'Do not pass the safety car — drop back immediately.'
            : `No overtaking under the flag — give the place back to ${driverFullName(illegalCode)}.`,
          nowMs,
          illegalId === '__SC__' ? undefined : illegalCode
        );
      }
      this.illegalOvertakeGraceSec -= stepDt;
      this.noOvertakeWarning =
        illegalId === '__SC__'
          ? 'DO NOT PASS SAFETY CAR'
          : `NO OVERTAKING · GIVE BACK TO ${illegalCode} (${Math.max(1, Math.ceil(this.illegalOvertakeGraceSec))}s)`;
      if (this.illegalOvertakeGraceSec <= 0) {
        const isScPass = illegalId === '__SC__';
        this.player.state.timePenaltySec += 10;
        if (isScPass) {
          this.player.state.stopAndGoPending = true;
          this.emitStewardNotice('10s STOP-AND-GO — OVERTAKING THE SAFETY CAR', 'pen', 5.4);
          this.engineer.reportPenalty(10, 'OVERTAKING THE SAFETY CAR', nowMs);
        } else if (this.flag === 'YELLOW') {
          this.emitStewardNotice('10s TIME PENALTY — FAILING TO RESPECT YELLOW FLAGS', 'pen', 5.4);
          this.engineer.reportPenalty(10, 'FAILING TO RESPECT YELLOW FLAGS', nowMs);
        } else {
          this.emitStewardNotice('10s TIME PENALTY — OVERTAKING UNDER SAFETY CAR', 'pen', 5.4);
          this.engineer.reportPenalty(10, 'OVERTAKING UNDER SAFETY CAR', nowMs);
        }
        if (this.flag === 'YELLOW') {
          this.yellowSectorAheadIds.delete(illegalId);
        } else {
          this.captureNeutralizedOrder();
        }
        this.illegalOvertakeDriverId = null;
        this.illegalOvertakeGraceSec = 0;
      }
    } else {
      if (prevIllegalId !== null && prevIllegalId !== '__SC__') {
        this.emitStewardNotice('NO FURTHER ACTION — POSITION RETURNED', 'nfa', 3.6);
        this.engineer.reportStewardDecision?.('NFA', 'Position returned — no further action.', nowMs);
        this.giveBackImmunitySec = 3.5;
      }
      this.illegalOvertakeDriverId = null;
      this.illegalOvertakeGraceSec = 0;
      this.noOvertakeWarning = 'NO OVERTAKING';
    }
  }

  /**
   * 2026 FIA Art. B1.8.6 / B1.9.6 & Driving Standards Point F:
   * Leaving the track and gaining a lasting advantage -> 10.0s give-back window.
   * Giving the place back = No Further Action; keeping it = 10s Time Penalty.
   */
  private enforceLastingAdvantage(stepDt: number, autopilotActive: boolean, nowMs: number): void {
    this.giveBackImmunitySec = Math.max(0, this.giveBackImmunitySec - stepDt);
    if (this.sessionMode !== 'RACE' || !this.raceStarted || autopilotActive || this.player.state.retired || isInsidePitLane(this.player.state.pitState)) {
      this.offTrackAdvantage = null;
      this.playerWasOffTrack = false;
      this.preOffTrackAhead.clear();
      return;
    }
    const lenM = this.track.lengthMeters;
    const pOff = this.player.state.offTrack;
    const inContactGrace = (this.player.state.recentContactGraceSec ?? 0) > 0;

    if (this.offTrackAdvantage) {
      const adv = this.offTrackAdvantage;
      const rival = this.racers.find((r) => r.driverId === adv.rivalId);
      if (!rival || rival.state.retired || isInsidePitLane(rival.state.pitState)) {
        this.offTrackAdvantage = null;
        if (this.flag === 'GREEN' || this.flag === 'NONE') this.noOvertakeWarning = null;
      } else {
        const aheadM = (this.player.state.totalProgress - rival.state.totalProgress) * lenM;
        if (aheadM <= -0.15) {
          this.offTrackAdvantage = null;
          this.giveBackImmunitySec = 3.5;
          if (this.flag === 'GREEN' || this.flag === 'NONE') this.noOvertakeWarning = null;
          this.emitStewardNotice('NO FURTHER ACTION — ADVANTAGE RETURNED', 'nfa', 3.8);
          this.engineer.reportStewardDecision('NFA', `Place returned to ${driverFullName(adv.rivalCode)} — no further action.`, nowMs);
          return;
        }
        adv.timerSec -= stepDt;
        this.noOvertakeWarning = `LEAVE TRACK ADVANTAGE — GIVE PLACE BACK TO ${adv.rivalCode} (${Math.max(1, Math.ceil(adv.timerSec))}s)`;
        if (adv.timerSec <= 0) {
          this.player.state.timePenaltySec += 10;
          if (this.flag === 'GREEN' || this.flag === 'NONE') this.noOvertakeWarning = null;
          this.emitStewardNotice('10s TIME PENALTY — LEAVING THE TRACK AND GAINING A LASTING ADVANTAGE', 'pen', 5.4);
          this.engineer.reportPenalty(10, 'LEAVING THE TRACK AND GAINING AN ADVANTAGE', nowMs);
          this.offTrackAdvantage = null;
        }
      }
      return;
    }

    if (pOff && !this.playerWasOffTrack && !inContactGrace && this.giveBackImmunitySec <= 0) {
      this.playerWasOffTrack = true;
      this.preOffTrackAhead.clear();
      for (let i = 0; i < this.racers.length; i++) {
        const o = this.racers[i];
        if (o.isPlayer || o.qualiEliminated || o.state.retired || o.state.offTrack || isInsidePitLane(o.state.pitState) || o.state.speedMs < 20) continue;
        const aheadM = (o.state.totalProgress - this.player.state.totalProgress) * lenM;
        if (aheadM >= -3.0 && aheadM <= 14.0) {
          this.preOffTrackAhead.set(o.driverId, o.driverCode);
        }
      }
    } else if (!pOff && this.playerWasOffTrack) {
      this.playerWasOffTrack = false;
      if (!inContactGrace && this.giveBackImmunitySec <= 0) {
        for (const [rid, rcode] of this.preOffTrackAhead.entries()) {
          const rival = this.racers.find((r) => r.driverId === rid);
          if (!rival || rival.state.retired || isInsidePitLane(rival.state.pitState) || rival.state.speedMs < 20) continue;
          const nowAheadM = (this.player.state.totalProgress - rival.state.totalProgress) * lenM;
          if (nowAheadM > 1.8) {
            this.offTrackAdvantage = { rivalId: rid, rivalCode: rcode, timerSec: 10.0 };
            this.noOvertakeWarning = `LEAVE TRACK ADVANTAGE — GIVE PLACE BACK TO ${rcode} (10s)`;
            this.engineer.reportNoOvertake(`Give the place back to ${driverFullName(rcode)} — gained advantage off track.`, nowMs, rcode);
            break;
          }
        }
      }
      this.preOffTrackAhead.clear();
    }
  }

  /**
   * Pace-based Team Orders & Smart Race Engineer Strat Mode suggestions.
   */
  private updateTeamOrdersAndStrat(stepDt: number, autopilotActive: boolean, nowMs: number): void {
    this.teamOrderCooldownSec = Math.max(0, this.teamOrderCooldownSec - stepDt);
    this.stratCallCooldownSec = Math.max(0, this.stratCallCooldownSec - stepDt);
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      if ((r.teamOrderYieldTimerSec ?? 0) > 0) {
        r.teamOrderYieldTimerSec = Math.max(0, (r.teamOrderYieldTimerSec ?? 0) - stepDt);
      }
    }
    if (this.sessionMode !== 'RACE' || !this.raceStarted || autopilotActive || this.player.state.retired || isInsidePitLane(this.player.state.pitState)) {
      return;
    }

    const lenM = this.track.lengthMeters;
    const p = this.player;
    if (this.teamOrderCooldownSec <= 0 && this.flag === 'GREEN' && (p.state.lap >= 2 || p.state.totalProgress * lenM > 900)) {
      const mate = this.racers.find((o) => !o.isPlayer && o.teamId === p.teamId && !o.state.retired && !isInsidePitLane(o.state.pitState));
      if (mate) {
        const gapM = (mate.state.totalProgress - p.state.totalProgress) * lenM;
        this.track.sampleAt(mate.state.t, this.tmpSample);
        const curvAtMate = Math.abs(this.tmpSample.curv);
        const playerFaster =
          p.state.tyreWear + 0.10 < mate.state.tyreWear ||
          (p.state.speedMs > mate.state.speedMs + 2.2 && curvAtMate < 0.012);
        const mateFaster = mate.state.speedMs > p.state.speedMs + 2.8 && mate.state.tyreWear + 0.14 < p.state.tyreWear;
        // Never trigger team orders if a non-teammate rival is right behind mate (prevents multi-car stoppage!)
        let trainBehindMate = false;
        for (let i = 0; i < this.racers.length; i++) {
          const o = this.racers[i];
          if (o === mate || o === p || o.teamId === mate.teamId || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
          const behindM = (mate.state.totalProgress - o.state.totalProgress) * lenM;
          if (behindM > 0 && behindM < 16.0) {
            trainBehindMate = true;
            break;
          }
        }
        if (gapM > 4.0 && gapM < 24.0 && playerFaster && !trainBehindMate) {
          mate.teamOrderYieldTimerSec = 3.2;
          mate.teamOrderYieldTargetId = p.driverId;
          mate.teamOrderYieldSide = 0;
          this.teamOrderCooldownSec = 45;
          this.engineer.reportTeamOrder(`Team orders — ${driverFullName(mate.driverCode)} has been told to let you through.`, nowMs, mate.driverCode, 'LET_PASS');
        } else if (gapM < -4.0 && gapM > -24.0 && mateFaster) {
          this.teamOrderCooldownSec = 45;
          this.engineer.reportTeamOrder(`${driverFullName(mate.driverCode)} is on fresher tyres — let your teammate through.`, nowMs, mate.driverCode, 'YIELD');
        }
      }
    }

    if (this.stratCallCooldownSec <= 0) {
      const curStrat = p.state.stratMode ?? 5;
      if (p.state.overheatLevel > 0.68 && curStrat < 8) {
        this.engineer.suggestStrat(8, 'engine temperatures high', nowMs);
        this.stratCallCooldownSec = 28;
      } else if (p.state.tyreWear > 0.60 && curStrat < 6) {
        this.engineer.suggestStrat(6, 'manage tyre degradation', nowMs);
        this.stratCallCooldownSec = 32;
      } else if (p.state.ersCharge < 20 && curStrat !== 7) {
        this.engineer.suggestStrat(7, 'recharge battery', nowMs);
        this.stratCallCooldownSec = 28;
      } else if (p.state.overtakeEligible && p.state.ersCharge > 48 && curStrat > 3) {
        this.engineer.suggestStrat(2, 'attack car ahead', nowMs);
        this.stratCallCooldownSec = 28;
      }
    }
  }

  private updateRecoverySequence(stepDt: number, nowMs = performance.now()): void {
    const lenM = this.track.lengthMeters;
    // Advance timers on all retired AI cars and pick the oldest active car for towing
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      if (r.isPlayer || !r.state.retired || r.state.retiredCleared) continue;
      r.state.retiredTimerSec += stepDt;

      // Phase 1 (0..4.0s): coast & pull safely off the racing line toward the outer verge
      if (r.state.retiredTimerSec < 4.0) {
        const hw = this.track.getHalfWidthAt(r.state.t);
        const sideSign = r.state.lateralOffset >= 0 ? 1 : -1;
        const targetLat = sideSign * (hw + 3.4);
        r.state.lateralOffset += (targetLat - r.state.lateralOffset) * Math.min(1, 0.9 * stepDt);
        r.state.speedMs = Math.max(0, r.state.speedMs - 14 * stepDt);
        r.state.vLong = r.state.speedMs;
        syncWorldFromTrack(r.state, this.physicsCtx);
      }

      if (!this.activeRecoveryRacer && r.state.retiredTimerSec >= 4.0) {
        this.activeRecoveryRacer = r;
        const heavy = this.activeIncidentCause === 'HEAVY_COLLISION' || r.state.breakdownLabel === 'COLLISION DAMAGE';
        this.recoveryLoadEndSec = heavy ? 29.0 : 23.0;
        this.recoveryHaulEndSec = heavy ? 43.0 : 35.0;
        if (this.recoveryOnTrackAnnouncedFor !== r.driverId) {
          this.recoveryOnTrackAnnouncedFor = r.driverId;
          const sec = this.getSectorForT(r.state.t);
          this.engineer.reportRecoveryOnTrack?.(r.driverCode, sec, nowMs);
        }
      }
    }

    const tow = this.activeRecoveryRacer;
    if (!tow || tow.state.retiredCleared) {
      this.activeRecoveryRacer = null;
      this.recoveryTruckPose.visible = false;
      return;
    }

    const timer = tow.state.retiredTimerSec;
    this.track.sampleAt(tow.state.t, this.tmpSample);
    const sideSign = tow.state.lateralOffset >= 0 ? 1 : -1;
    const baseLat = tow.state.lateralOffset;

    if (timer < 13.0) {
      // Phase 2a (4..13s): Truck approaches from 36m behind the stranded car
      const u = clamp((timer - 4.0) / 9.0, 0, 1);
      const ease = u * u * (3 - 2 * u);
      const distBehind = 36 * (1 - ease);
      const truckT = wrapT(tow.state.t - distBehind / lenM);
      this.track.sampleAt(truckT, this.tmpSample);
      this.recoveryTruckPose.visible = true;
      this.recoveryTruckPose.x = this.tmpSample.px + this.tmpSample.rx * baseLat;
      this.recoveryTruckPose.y = this.tmpSample.py + Math.sin(this.tmpSample.bankRad) * baseLat;
      this.recoveryTruckPose.z = this.tmpSample.pz + this.tmpSample.rz * baseLat;
      this.recoveryTruckPose.yaw = this.tmpSample.yaw;
    } else if (timer < this.recoveryLoadEndSec) {
      // Phase 2b: Loading retired car onto the flatbed
      this.recoveryTruckPose.visible = true;
      this.recoveryTruckPose.x = this.tmpSample.px + this.tmpSample.rx * baseLat;
      this.recoveryTruckPose.y = this.tmpSample.py + Math.sin(this.tmpSample.bankRad) * baseLat;
      this.recoveryTruckPose.z = this.tmpSample.pz + this.tmpSample.rz * baseLat;
      this.recoveryTruckPose.yaw = this.tmpSample.yaw;
    } else if (timer < this.recoveryHaulEndSec) {
      // Phase 2c: Drive flatbed forward cleanly along the outer verge
      const span = Math.max(1, this.recoveryHaulEndSec - this.recoveryLoadEndSec);
      const u = clamp((timer - this.recoveryLoadEndSec) / span, 0, 1);
      const haulT = wrapT(tow.state.t + (42 * u) / lenM);
      this.track.sampleAt(haulT, this.tmpSample);
      const hwAt = this.track.getHalfWidthAt(haulT);
      const maxVerge = this.track.getBarrierHalfWidthAt ? this.track.getBarrierHalfWidthAt(haulT, sideSign) - 1.6 : hwAt + 4.2;
      const haulLat = sideSign * Math.min(Math.abs(baseLat), Math.max(hwAt + 2.4, maxVerge));
      tow.state.t = haulT;
      tow.state.lateralOffset = haulLat;
      syncWorldFromTrack(tow.state, this.physicsCtx);
      this.recoveryTruckPose.visible = true;
      this.recoveryTruckPose.x = this.tmpSample.px + this.tmpSample.rx * haulLat;
      this.recoveryTruckPose.y = this.tmpSample.py + Math.sin(this.tmpSample.bankRad) * haulLat;
      this.recoveryTruckPose.z = this.tmpSample.pz + this.tmpSample.rz * haulLat;
      this.recoveryTruckPose.yaw = this.tmpSample.yaw;
    } else {
      // Phase 3: Cleared from circuit! Notify driver & stewards
      const sec = this.getSectorForT(tow.state.t);
      tow.state.retiredCleared = true;
      this.activeRecoveryRacer = null;
      this.recoveryOnTrackAnnouncedFor = null;
      this.recoveryTruckPose.visible = false;
      this.emitStewardNotice(`TRACK CLEAR — ${tow.driverCode} REMOVED`, 'nfa', 3.8);
      this.engineer.reportCarRemoved?.(tow.driverCode, sec, nowMs);
      if (this.flag === 'YELLOW' && this.yellowTimerSec <= 1.0) {
        this.flag = 'GREEN';
      }
    }
  }

  public getRecoveryTruckPose(): { visible: boolean; x: number; y: number; z: number; yaw: number } {
    return this.recoveryTruckPose;
  }

  public isCarBeingTowed(r: GridRacer): boolean {
    return this.activeRecoveryRacer === r && r.state.retiredTimerSec >= 6.0 && !r.state.retiredCleared;
  }

  private getEffectivePitPenaltySec(car: CarState): number {
    return (car.timePenaltySec ?? 0) + (car.stopAndGoPending ? 10 : 0);
  }

  /**
   * 2026 Team Double-Stack Priority: less/no-penalty car pits FIRST, higher-penalty car pits SECOND.
   * Also keeps an unpenalized car out if its teammate is already serving a 5-10s penalty in the box.
   */
  public evaluateTeamPitPriority(
    r: GridRacer,
    mate: GridRacer
  ): 'FIRST' | 'SECOND_DOUBLE_STACK' | 'DEFER_FOR_MATE' | 'NORMAL' {
    const rPen = this.getEffectivePitPenaltySec(r.state);
    const matePen = this.getEffectivePitPenaltySec(mate.state);
    const mateInBoxOrLane =
      mate.state.pitState === 'FAST_LANE' ||
      mate.state.pitState === 'BOX_TURN_IN' ||
      mate.state.pitState === 'SERVICING';
    const matePittingNow =
      mate.state.pitState === 'REQUESTED' ||
      mate.state.pitState === 'ENTERING' ||
      mateInBoxOrLane;
    const mateWantsPit =
      matePittingNow ||
      mate.state.puncture ||
      mate.state.tyreWear > (mate.state.pitStopsDone === 0 ? 0.65 : 0.82) ||
      (this.weather === 'WET' && mate.state.compound !== 'WET') ||
      (this.weather === 'DAMP' && mate.state.compound !== 'INTER' && mate.state.compound !== 'WET');

    if (!mateWantsPit) return 'NORMAL';
    if (rPen > matePen + 0.1) {
      if (mateInBoxOrLane || mate.state.pitState === 'ENTERING') return 'SECOND_DOUBLE_STACK';
      if (mate.state.totalProgress > r.state.totalProgress) return 'SECOND_DOUBLE_STACK';
      return 'DEFER_FOR_MATE';
    }
    if (rPen + 0.1 < matePen) {
      if (mateInBoxOrLane && (mate.state.pitPenaltyRemainingSec > 1.5 || matePen >= 4.5)) {
        return 'DEFER_FOR_MATE';
      }
      return 'FIRST';
    }
    return 'NORMAL';
  }

  private crossedT(prevT: number, currT: number, targetT: number): boolean {
    const step = forwardDeltaT(prevT, currT);
    if (step <= 0 || step > 0.2) return false;
    const toTarget = forwardDeltaT(prevT, targetT);
    return toTarget > 0 && toTarget <= step;
  }

  private getGapToAheadSec(car: GridRacer): number {
    let minGapSec = Infinity;
    const lenM = this.track.lengthMeters;
    const refSpeed = Math.max(18, car.state.speedMs);
    for (let i = 0; i < this.racers.length; i++) {
      const o = this.racers[i];
      if (o === car || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
      const distM = forwardDeltaT(car.state.t, o.state.t) * lenM;
      if (distM > 1.5 && distM < 130) {
        const g = distM / refSpeed;
        if (g < minGapSec) minGapSec = g;
      }
    }
    return minGapSec;
  }

  private recordSector(r: GridRacer, idx: 0 | 1 | 2, timeSec: number): void {
    r.state.sectorTimesSec[idx] = timeSec;
    if (!r.isPlayer) {
      if (this.overallBestSectors[idx] === null || timeSec < this.overallBestSectors[idx]!) {
        this.overallBestSectors[idx] = timeSec;
      }
      return;
    }
    if (r.state.lapInvalidated) {
      this.playerSectorStatuses[idx] = 'SLOWER';
      return;
    }
    const ob = this.overallBestSectors[idx];
    const pb = this.personalBestSectors[idx];
    if (ob === null || timeSec < ob) {
      this.overallBestSectors[idx] = timeSec;
      this.personalBestSectors[idx] = timeSec;
      this.playerSectorStatuses[idx] = 'OVERALL_BEST';
    } else if (pb === null || timeSec < pb) {
      this.personalBestSectors[idx] = timeSec;
      this.playerSectorStatuses[idx] = 'PERSONAL_BEST';
    } else {
      this.playerSectorStatuses[idx] = 'SLOWER';
    }
  }

  /**
   * 2026 FIA Driving Standards Guidelines (Points A, B & straight-line space):
   * Detects non-contact forcing-off-track squeezes when an entitled rival is pushed past the white line.
   * Immediately grants victim track-limits grace and penalizes the offending car (5s first, 10s repeat).
   */
  private evaluateForcingOffTrack(r: GridRacer, nowMs: number): void {
    if (this.sessionMode !== 'RACE' || !this.raceStarted || r.state.lap < 1 || r.state.retired || isInsidePitLane(r.state.pitState)) {
      r.prevOffTrack = false;
      return;
    }
    const halfW = this.track.getHalfWidthAt(r.state.t);
    const onPitRoad = isOnPitRoadSurface(r.state.t, r.state.lateralOffset, this.physicsCtx);
    const fourWheelsOff = !onPitRoad && Math.abs(r.state.lateralOffset) > halfW + 0.95;
    const justLeft = fourWheelsOff && !r.prevOffTrack;
    r.prevOffTrack = fourWheelsOff;
    if (!justLeft || r.state.speedMs <= 18) return;

    const lenM = this.track.lengthMeters;
    const edgeSign: -1 | 1 = r.state.lateralOffset >= 0 ? 1 : -1;
    let culprit: GridRacer | null = null;
    let bestGap = 999;
    for (let i = 0; i < this.racers.length; i++) {
      const o = this.racers[i];
      if (o === r || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState) || o.state.speedMs < 15) continue;
      const dLong = deltaT(r.state.t, o.state.t) * lenM;
      if (Math.abs(dLong) >= 5.8) continue;
      const gapFromR = (r.state.lateralOffset - o.state.lateralOffset) * edgeSign;
      if (gapFromR < 0.5 || gapFromR > 3.6) continue;
      // Culprit failed to leave 1 full car width between their car and the white line
      if (o.state.lateralOffset * edgeSign > halfW - 3.30 && gapFromR < bestGap) {
        bestGap = gapFromR;
        culprit = o;
      }
    }
    if (!culprit) return;

    this.track.sampleAt(r.state.t, this.tmpSample);
    const curv = this.tmpSample.curv;
    const rAheadBy = deltaT(culprit.state.t, r.state.t) * lenM;
    let entitled = false;
    if (Math.abs(curv) <= 0.008) {
      entitled = Math.abs(rAheadBy) < 5.6;
    } else if (edgeSign !== Math.sign(curv)) {
      // Point B: overtaking on outside
      entitled = rAheadBy >= -0.35 && Math.abs(r.state.slipAngle) < 0.14;
    } else {
      // Point A: overtaking on inside
      entitled = rAheadBy >= -2.1 && Math.abs(r.state.slipAngle) < 0.14;
    }
    if (!entitled) return;

    // Victim forced off track -> exempt from track-limits strike and off-track advantage penalty!
    r.state.recentContactGraceSec = Math.max(r.state.recentContactGraceSec ?? 0, 2.8);

    const playerInvolved = r.isPlayer || culprit.isPlayer;
    // Caveat #1 ("A car cannot simply disappear"): exempt culprit if sandwiched on away side
    const awaySign = -edgeSign;
    let sandwiched = false;
    let nearbyCars = 0;
    for (let k = 0; k < this.racers.length; k++) {
      const o = this.racers[k];
      if (o === r || o === culprit || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
      const dLongO = Math.abs(deltaT(culprit.state.t, o.state.t) * lenM);
      if (dLongO < 12.0 && Math.abs(o.state.lateralOffset - culprit.state.lateralOffset) < 5.5) {
        nearbyCars += 1;
      }
      if (dLongO < 6.0) {
        const gapAway = (o.state.lateralOffset - culprit.state.lateralOffset) * awaySign;
        if (gapAway >= 0.4 && gapAway <= 3.4) sandwiched = true;
      }
    }
    const isLap1T1 = Math.min(r.state.lap, culprit.state.lap) === 1 && r.state.t < 0.14 && nearbyCars >= 1;
    if (sandwiched || isLap1T1) {
      if (playerInvolved && (culprit.state.collisionPenaltyCooldownSec ?? 0) <= 0) {
        culprit.state.collisionPenaltyCooldownSec = 3.5;
        this.emitStewardNotice(
          isLap1T1 ? 'NO FURTHER ACTION — LAP 1 INCIDENT' : 'NO FURTHER ACTION — RACING INCIDENT',
          'nfa',
          4.0
        );
      }
      return;
    }

    if ((culprit.state.collisionPenaltyCooldownSec ?? 0) > 0) return;
    const pen = (culprit.state.stewardWarnings ?? 0) === 0 ? 5 : 10;
    culprit.state.timePenaltySec += pen;
    culprit.state.stewardWarnings = (culprit.state.stewardWarnings ?? 0) + 1;
    culprit.state.collisionPenaltyCooldownSec = 6.0;
    if (playerInvolved) {
      if (culprit.isPlayer) {
        this.emitStewardNotice(`${pen}s TIME PENALTY — FORCING A DRIVER OFF THE TRACK`, 'pen', 5.4);
        this.engineer.reportPenalty?.(pen, 'FORCING A DRIVER OFF THE TRACK', nowMs);
      } else {
        this.emitStewardNotice(`${pen}s TIME PENALTY — ${culprit.driverCode} (FORCING A DRIVER OFF THE TRACK)`, 'pen', 4.8);
        this.engineer.reportStewardDecision?.('NFA', `${driverFullName(culprit.driverCode)} penalized for forcing you off track.`, nowMs);
      }
    }
  }

  /**
   * FIA Appendix L Chapter IV Art. 2(b) (Fair & Authentic Enforcement):
   * - Exempts Lap 1 start fan-out (< 260m), corner/braking-zone returns, and dodging traffic ahead.
   * - Move 1 (defend) + Move 2 (return/correction) are legal; 3+ deliberate >=1.85m direction changes
   *   within 4.5s in front of a close attacking car trigger a Black & White flag warning first (0s)
   *   and a 5s Time Penalty on repeat offences (tracked via dedicated weaveWarnings, 18s cooldown).
   */
  private evaluateStraightWeaving(r: GridRacer, dt: number, nowMs: number): void {
    const resetWeave = (): void => {
      r.straightWeaveDir = 0;
      r.straightWeaveMoves = 0;
      r.straightWeaveWindowSec = 0;
      r.straightWeaveAnchorLat = r.state.lateralOffset;
    };
    r.weavePenaltyCooldownSec = Math.max(0, r.weavePenaltyCooldownSec - dt);
    if (this.sessionMode !== 'RACE' || !this.raceStarted || r.state.retired || isInsidePitLane(r.state.pitState)) {
      resetWeave();
      return;
    }
    const lenM = this.track.lengthMeters;
    // Exempt Lap 1 standing-start fan-out
    if (r.state.lap === 1 && r.state.totalProgress * lenM < 260) {
      resetWeave();
      return;
    }
    // Exempt corner approaches & braking zones (returning to racing line for a corner is 100% legal)
    this.track.sampleAt(r.state.t, this.tmpSample);
    const curvNow = this.tmpSample.curv;
    this.track.sampleAt(wrapT(r.state.t + 90 / lenM), this.tmpSample);
    const curvAhead90 = this.tmpSample.curv;
    if (Math.abs(curvNow) > 0.010 || Math.abs(curvAhead90) > 0.014 || r.state.speedMs < 46) {
      resetWeave();
      return;
    }

    let hasAttacker = false;
    let dodgingTrafficAhead = false;
    for (let i = 0; i < this.racers.length; i++) {
      const o = this.racers[i];
      if (o === r || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
      const dLong = deltaT(r.state.t, o.state.t) * lenM;
      if (dLong >= 2.0 && dLong <= 32.0 && Math.abs(o.state.lateralOffset - r.state.lateralOffset) < 4.5) {
        dodgingTrafficAhead = true;
      } else if (dLong >= -20.0 && dLong <= -3.5 && o.state.speedMs >= r.state.speedMs - 1.5) {
        hasAttacker = true;
      }
    }
    if (!hasAttacker || dodgingTrafficAhead) {
      resetWeave();
      return;
    }

    if (r.straightWeaveMoves > 0) {
      r.straightWeaveWindowSec += dt;
      if (r.straightWeaveWindowSec > 4.5) {
        resetWeave();
        return;
      }
    }

    const deltaLat = r.state.lateralOffset - r.straightWeaveAnchorLat;
    if (Math.abs(deltaLat) >= 1.85) {
      const dir: -1 | 1 = deltaLat > 0 ? 1 : -1;
      if (dir !== r.straightWeaveDir) {
        r.straightWeaveMoves += 1;
        r.straightWeaveDir = dir;
        if (r.straightWeaveMoves === 1) r.straightWeaveWindowSec = 0;
      }
      r.straightWeaveAnchorLat = r.state.lateralOffset;
    }

    if (r.straightWeaveMoves >= 3 && r.weavePenaltyCooldownSec <= 0) {
      r.weavePenaltyCooldownSec = 18.0;
      r.straightWeaveMoves = 0;
      r.straightWeaveWindowSec = 0;
      r.straightWeaveDir = 0;
      const nearPlayer = r.isPlayer || Math.abs(deltaT(this.player.state.t, r.state.t) * lenM) < 50;
      if (r.weaveWarnings === 0) {
        r.weaveWarnings = 1;
        if (r.isPlayer) {
          this.blackWhiteTimerSec = 5.0;
          this.flag = 'BLACK_WHITE';
          this.emitStewardNotice('BLACK & WHITE FLAG — WEAVING ON THE STRAIGHT', 'warn', 4.8);
          this.engineer.reportStewardDecision?.('WARNING', 'Black and white flag — warning for weaving on the straight.', nowMs);
        } else if (nearPlayer) {
          this.emitStewardNotice(`BLACK & WHITE FLAG — ${r.driverCode} (WEAVING ON THE STRAIGHT)`, 'warn', 4.0);
        }
      } else {
        r.weaveWarnings += 1;
        r.state.timePenaltySec += 5;
        if (r.isPlayer) {
          this.emitStewardNotice('5s TIME PENALTY — WEAVING ON THE STRAIGHT', 'pen', 5.2);
          this.engineer.reportPenalty?.(5, 'WEAVING ON THE STRAIGHT', nowMs);
        } else if (nearPlayer) {
          this.emitStewardNotice(`5s TIME PENALTY — ${r.driverCode} (WEAVING ON THE STRAIGHT)`, 'pen', 4.6);
        }
      }
    }
  }

  private checkTrackLimits(r: GridRacer): void {
    if (isInsidePitLane(r.state.pitState) || r.state.retired) {
      r.state.offTrack = false;
      return;
    }
    if (isOnPitRoadSurface(r.state.t, r.state.lateralOffset, this.physicsCtx)) {
      r.state.offTrack = false;
      return;
    }
    const halfW = this.track.getHalfWidthAt(r.state.t);
    // FIA sporting regulation: all 4 wheels beyond the white line (halfW + 0.95m car half-width)
    const fourWheelsOff = Math.abs(r.state.lateralOffset) > halfW + 0.95;
    r.state.offTrack = fourWheelsOff;
    if (!fourWheelsOff) return;
    // 2026 FIA Driving Standards: exempt forced-off / evasive excursions right after contact
    if (this.sessionMode === 'RACE' && (r.state.recentContactGraceSec ?? 0) > 0) return;
    if (Math.abs(deltaT(r.state.lastLimitFlagT, r.state.t)) < 0.035) return;
    if (this.sessionMode === 'QUALIFYING' || this.sessionMode === 'PRACTICE') {
      r.state.lastLimitFlagT = r.state.t;
      if (!r.state.lapInvalidated && r.isPlayer) {
        this.emitStewardNotice('LAP TIME DELETED — TRACK LIMITS', 'warn', 3.4);
      }
      r.state.lapInvalidated = true;
    } else if (r.state.speedMs > 15) {
      r.state.lastLimitFlagT = r.state.t;
      r.state.trackLimitWarnings += 1;
      r.state.lapInvalidated = true;
      if (r.state.trackLimitWarnings === 3 && r.isPlayer) {
        this.blackWhiteTimerSec = 5.0;
        this.flag = 'BLACK_WHITE';
        this.emitStewardNotice('BLACK & WHITE FLAG — TRACK LIMITS', 'warn', 4.4);
        this.engineer.reportStewardDecision?.('WARNING', 'Black and white flag for track limits. Stay inside the white lines.');
      } else if (r.state.trackLimitWarnings === 4) {
        r.state.timePenaltySec += 5;
        if (r.isPlayer) {
          this.emitStewardNotice('5s TIME PENALTY — TRACK LIMITS', 'pen', 5.0);
          this.engineer.reportPenalty?.(5, 'TRACK LIMITS');
        }
      } else if (r.state.trackLimitWarnings >= 5) {
        r.state.timePenaltySec += 10;
        r.state.trackLimitWarnings = 0; // Next FIA warning cycle begins after 5th strike (+10s)
        if (r.isPlayer) {
          this.emitStewardNotice('10s TIME PENALTY — TRACK LIMITS', 'pen', 5.2);
          this.engineer.reportPenalty?.(10, 'TRACK LIMITS');
        }
      }
    }
  }

  private computeSlipstream(car: GridRacer): number {
    if (isInsidePitLane(car.state.pitState) || car.state.speedMs < 35) return 0;
    let best = 0;
    for (let i = 0; i < this.racers.length; i++) {
      const other = this.racers[i];
      if (other === car || other.qualiEliminated || other.state.retired || isInsidePitLane(other.state.pitState)) continue;
      const distM = forwardDeltaT(car.state.t, other.state.t) * this.track.lengthMeters;
      if (distM > 4 && distM < 48 && Math.abs(other.state.lateralOffset - car.state.lateralOffset) < 2.8) {
        best = Math.max(best, (1 - distM / 48) * 0.22);
      }
    }
    return best;
  }

  private isLaneClear(self: GridRacer, candLat: number, minBackM: number, maxFrontM: number, latPad = 2.65): boolean {
    const halfW = this.track.getHalfWidthAt(self.state.t);
    if (Math.abs(candLat) > halfW - 1.25) return false;
    for (let i = 0; i < this.racers.length; i++) {
      const o = this.racers[i];
      if (o === self || o.qualiEliminated || isInsidePitLane(o.state.pitState)) continue;
      const dLong = deltaT(self.state.t, o.state.t) * this.track.lengthMeters;
      if (dLong >= minBackM && dLong <= maxFrontM && Math.abs(o.state.lateralOffset - candLat) < latPad) {
        return false;
      }
    }
    return true;
  }

  /** Shared damped bicycle-model + Stanley + yaw-PD steering helper used across racing, pit exit, and tunnel. */
  private computeDampedBicycleSteer(
    r: GridRacer,
    dt: number,
    targetLat: number,
    refCurv: number,
    refSlope: number,
    gripRatio: number,
    maxSteerSlew: number,
    stanleyGain: number,
    isStraight: boolean
  ): number {
    const L = r.state.teamPerf.wheelbaseM ?? 3.38;
    const aeroSq = Math.min(1.52, (r.state.speedMs / 75.0) * (r.state.speedMs / 75.0));
    const aeroA = 3.88 * 9.81 * aeroSq;
    const mBase = 18.4;
    const fCapEst = 0.482 * mBase * Math.pow((0.482 * mBase + 0.43 * aeroA) / (0.482 * mBase), 0.90);
    const rCapEst = 0.518 * mBase * Math.pow((0.518 * mBase + 0.57 * aeroA) / (0.518 * mBase), 0.90);
    const estLat = (fCapEst + rCapEst) * 1.00;
    const ayMax = Math.max(10, estLat * gripRatio);
    const ayReq = r.state.speedMs * r.state.speedMs * refCurv;
    const loadFrac = clamp(Math.abs(ayReq) / ayMax, 0, 0.94);
    const slipDiff =
      Math.sign(ayReq) *
      (0.098 - 0.076) *
      ((0.5 * Math.log((1 + loadFrac) / (1 - loadFrac))) / 1.72) *
      1.25;
    const ackAng = Math.atan((L * estLat) / Math.max(32, r.state.speedMs * r.state.speedMs));
    const hsTaper = 1.0 - 0.54 * clamp((r.state.speedMs - 36) / 48, 0, 1);
    const lowSpeedLockBonus = 0.12 * (1 - clamp((r.state.speedMs - 16) / 16, 0, 1));
    const maxFrontAngle = clamp(ackAng + 0.098 * 1.05 * hsTaper + lowSpeedLockBonus, 0.048, 0.60);
    const neededFrontAngle = Math.atan(refCurv * L) + slipDiff;
    const ffNorm = clamp(neededFrontAngle / Math.max(0.045, maxFrontAngle), -0.96, 0.96);

    const speedRatio = clamp(r.state.speedMs / 98.5, 0, 1);
    const maxTargetHdg = 0.48 - 0.20 * speedRatio;
    const latErr = targetLat - r.state.lateralOffset;
    const stanleyTerm = Math.atan2(stanleyGain * latErr, Math.max(10.0, r.state.speedMs));
    const targetHeading = clamp(refSlope + stanleyTerm, -maxTargetHdg, maxTargetHdg);

    const absSlipAngle = Math.abs(r.state.slipAngle);
    const excessSlip = absSlipAngle > 0.055 ? Math.sign(r.state.slipAngle) * (absSlipAngle - 0.055) : 0;
    const counterSteer = clamp(excessSlip * 2.4, -0.45, 0.45);
    const targetYawRate = r.state.speedMs * refCurv;
    const pdCorrection =
      (targetHeading - r.state.headingOffset) * (3.2 + 1.2 * speedRatio) -
      (r.state.yawRate - targetYawRate) * 0.28 +
      counterSteer;
    const desiredShaped = clamp(ffNorm + pdCorrection, -1, 1);

    // Exact inverse of f1Physics.ts shapedSteer curve at high speed
    const hsB = clamp((r.state.speedMs - 42) / 42, 0, 1);
    const shapeC = 0.42 * hsB * hsB * (3 - 2 * hsB);
    const absDs = Math.abs(desiredShaped);
    const invAbs =
      shapeC > 0.005
        ? (-(1 - shapeC) + Math.sqrt((1 - shapeC) * (1 - shapeC) + 4 * shapeC * absDs)) / (2 * shapeC)
        : absDs;
    const rawSteer = Math.sign(desiredShaped) * invAbs;
    let outSteer = rawSteer;
    if (isStraight || maxSteerSlew < 100) {
      const maxDelta = maxSteerSlew * dt;
      outSteer = clamp(rawSteer, r.prevSteer - maxDelta, r.prevSteer + maxDelta);
    }
    r.prevSteer = outSteer;
    return outSteer;
  }

  /**
   * Disciplined 5-State Smart AI & Autopilot Controller:
   * - Multi-horizon braking look-ahead using true F1 lateral G grip formula
   * - 4-line RL corner strategy (OPTIMAL, INSIDE, OUTSIDE, SWITCHBACK) with C1 blending
   * - Curvature-feedforward steering (clean apex tracking, zero oscillation)
   * - Verified clear-lane overtaking (never slashes across into rival cars!)
   * - Smooth early split around stalled/parked cars (zero start-line wing clips)
   * - Strict F1 YELLOW / VSC / SC single-file no-overtake + BLUE flag yielding
   */
  private computeAiInput(r: GridRacer, dt: number, nowMs: number): void {
    const inp = this.aiInput;
    inp.throttle = 1;
    inp.brake = 0;
    inp.steer = 0;
    inp.deploy = false;
    inp.togglePit = false;
    inp.toggleDrs = false;

    if (this.lightsTimerSec < this.lightsOutAtSec + r.startReactionSec && this.sessionMode === 'RACE' && !r.isPlayer) {
      inp.throttle = 0;
      return;
    }

    // Advance smooth C1 blend between previous and active racing line
    r.lineBlend = Math.min(1, r.lineBlend + 2.2 * dt);

    const lenM = this.track.lengthMeters;
    const halfW = this.track.getHalfWidthAt(r.state.t);
    const weatherPace = this.weather === 'WET' ? 0.95 * r.wetSkill : this.weather === 'DAMP' ? 0.97 * r.wetSkill : 1.0;
    const basePace = r.isPlayer ? 1.00 : clamp(0.992 + (r.paceMult - 1.0) * 0.85, 0.980, 1.008) * weatherPace;
    const diffCorner = this.aiDifficulty === 'INTERMEDIATE' ? 0.915 : this.aiDifficulty === 'REAL' ? 1.005 : 0.985;
    const diffBrake = this.aiDifficulty === 'INTERMEDIATE' ? 0.90 : this.aiDifficulty === 'REAL' ? 1.005 : 0.985;
    const diffGrip = this.aiDifficulty === 'REAL' ? this.realTrackGripComp : 1.0;
    const inYellowSectorAi =
      this.flag === 'YELLOW' &&
      this.incidentSector !== null &&
      this.getSectorForT(r.state.t) === this.incidentSector;
    const noOvertakeFlag = inYellowSectorAi || this.flag === 'SC' || this.flag === 'VSC';

    // Sample centerline + smoothly blended selected racing line at current t (no double-lead!)
    this.track.sampleAt(r.state.t, this.tmpSample);
    const curvNow = this.tmpSample.curv;
    this.track.sampleAt(wrapT(r.state.t + 36 / lenM), this.tmpSample);
    const curvAhead36 = this.tmpSample.curv;
    this.track.sampleAt(wrapT(r.state.t + 85 / lenM), this.tmpSample);
    const curvAhead85 = this.tmpSample.curv;
    const idNowRaw = this.sampleBlendedLine(r.prevLine, r.activeLine, r.lineBlend, r.state.t, this.tmpSel);
    const idNowLat = idNowRaw.lat;
    const idNowCurv = idNowRaw.curv;
    const idNowSlope = idNowRaw.slope;
    const idNowSpeedBase = idNowRaw.speed;
    const ffLookM = clamp(r.state.speedMs * 0.082, 2.0, 6.0);
    const idFfRaw = this.sampleBlendedLine(r.prevLine, r.activeLine, r.lineBlend, wrapT(r.state.t + ffLookM / lenM), this.tmpSelFf);
    // Smooth S-bend / chicane transition blending across curvature reversals
    const idealCurvLook =
      idNowCurv * idFfRaw.curv < 0
        ? idNowCurv * 0.65 + idFfRaw.curv * 0.35
        : Math.abs(idFfRaw.curv) > Math.abs(idNowCurv)
          ? idNowCurv * 0.55 + idFfRaw.curv * 0.45
          : idNowCurv * 0.82 + idFfRaw.curv * 0.18;

    // Precomputed optimal velocity profile scaled strictly to physical tire grip + 9-point dynamic braking guard
    const qualiGripBonus = this.sessionMode === 'QUALIFYING' ? 1.032 : 1.0;
    const comp = r.state.compound;
    const weatherGripActual =
      this.weather === 'WET'
        ? 0.62 * (comp === 'WET' ? 1.24 : comp === 'INTER' ? 1.04 : 0.56)
        : this.weather === 'DAMP'
          ? 0.78 * (comp === 'INTER' ? 1.18 : comp === 'WET' ? 0.96 : 0.78)
          : 1.0;
    const wearGripEst =
      r.state.tyreWear <= 0.68
        ? 1.0 - 0.14 * r.state.tyreWear
        : Math.max(0.62, 1.0 - 0.14 * 0.68 - 0.45 * (r.state.tyreWear - 0.68));
    const teamLat =
      0.52 * (r.state.teamPerf.aeroDownforce ?? r.state.teamPerf.highSpeedCorner) +
      0.48 * (r.state.teamPerf.mechGrip ?? r.state.teamPerf.lowSpeedCorner);
    const dmgGrip = Math.max(
      0.45,
      (1.0 - r.state.frontWingDamage * 0.28) *
        (1.0 - r.state.floorDamage * 0.22) *
        (1.0 - r.state.rearWingDamage * 0.20) *
        (r.state.puncture ? 0.55 : 1.0)
    );
    const gripRatio =
      wearGripEst *
      weatherGripActual *
      (this.weather === 'DRY' ? 1.0 : r.wetSkill) *
      qualiGripBonus *
      diffGrip *
      r.state.compoundGrip *
      teamLat *
      dmgGrip *
      (Math.abs(r.state.lateralOffset) > halfW + 0.65 ? 0.72 : 1.0);
    const speedScale = Math.sqrt(Math.max(0.40, gripRatio)) * clamp(basePace * diffCorner, 0.84, 1.008);
    let targetSpeed = Math.min(108, idNowSpeedBase * speedScale);
    const latOffSelected = Math.abs(r.state.lateralOffset - idNowLat);
    // Only apply a mild safety trim if genuinely off the SELECTED line by > 2.2m in a sharp corner
    if (latOffSelected > 2.2 && (Math.abs(idNowCurv) > 0.018 || Math.abs(curvNow) > 0.020)) {
      targetSpeed *= clamp(1.0 - (latOffSelected - 2.2) * 0.022, 0.93, 0.97);
    }

    // Determine AI state & smooth ramp-rate-limited safe corner bounds (shared with Menger optimizer!)
    const distFromStart = r.state.totalProgress * lenM;
    const sb = this.sampleSafeBounds(r.state.t);
    let safeMinLat = sb.minLat;
    let safeMaxLat = sb.maxLat;

    // FIA Track-Limits driver caution: tighten line & corner pace progressively after 1 / 2 / 3+ warnings
    if (!r.isPlayer && this.sessionMode === 'RACE' && r.state.trackLimitWarnings >= 1) {
      const w = r.state.trackLimitWarnings;
      const shrink = w >= 3 ? 0.92 : w === 2 ? 0.58 : 0.28;
      safeMinLat = Math.min(-0.8, safeMinLat + shrink);
      safeMaxLat = Math.max(0.8, safeMaxLat - shrink);
      if (Math.abs(idNowCurv) > (w >= 3 ? 0.012 : 0.014)) {
        targetSpeed *= w >= 3 ? 0.935 : w === 2 ? 0.965 : 0.985;
      }
    }

    if (distFromStart < 110 && this.sessionMode === 'RACE') {
      r.brain = 'START_AVOID';
    } else if (r.errorTimerSec > 0) {
      r.brain = 'ERROR_RECOVERY';
      r.errorTimerSec -= dt;
    } else if (
      r.state.pitState !== 'ON_TRACK' ||
      (r.state.tyreWear > (r.state.pitStopsDone === 0 ? 0.68 : 0.84) &&
        r.state.lap < this.totalLaps &&
        (r.state.pitStopsDone === 0 ? this.totalLaps - r.state.lap >= 1 : this.totalLaps - r.state.lap >= 2))
    ) {
      r.brain = 'PIT_STRATEGY';
    } else {
      r.brain = 'RACE_AND_DEFEND';
    }

    // Hold clean staggered grid lanes off the line (no center-funnel highway!), then track blended RL racing line!
    let steerTargetLat = clamp(r.preferredLane * 0.92, -(halfW - 1.35), halfW - 1.35);
    if (r.brain === 'RACE_AND_DEFEND' || r.brain === 'PIT_STRATEGY') {
      steerTargetLat = clamp(idNowLat, safeMinLat, safeMaxLat);
    }

    let closestAhead: GridRacer | null = null;
    let closestDist = 999;
    let closestAheadAny: GridRacer | null = null;
    let closestAheadAnyDist = 999;
    let closestBehind: GridRacer | null = null;
    let closestBehindDist = 999;
    let alongsideLeft: GridRacer | null = null;
    let alongsideRight: GridRacer | null = null;
    let alongsideLeftDist = 999;
    let alongsideRightDist = 999;
    let hasPackTraffic = false;
    let leaderProgress = r.state.totalProgress;
    for (let i = 0; i < this.racers.length; i++) {
      const o = this.racers[i];
      if (o.state.totalProgress > leaderProgress) leaderProgress = o.state.totalProgress;
      if (o === r || o.qualiEliminated || o.state.retiredCleared || isInsidePitLane(o.state.pitState)) continue;
      const dLongSigned = deltaT(r.state.t, o.state.t) * lenM;
      const dLatSigned = o.state.lateralOffset - r.state.lateralOffset;
      const latDiff = Math.abs(dLatSigned);
      if (dLongSigned >= -18 && dLongSigned <= 22 && latDiff < 6.0) {
        hasPackTraffic = true;
      }
      const convergingAhead =
        (Math.abs(curvAhead36) > 0.010 || Math.abs(curvAhead85) > 0.012) &&
        dLongSigned > 1.5 &&
        dLongSigned < 44 &&
        Math.abs(o.smoothedTargetLat - steerTargetLat) < 2.35;
      if ((dLongSigned > 1.5 && dLongSigned < 72 && latDiff < 2.65) || convergingAhead) {
        if (dLongSigned < closestDist) {
          closestDist = dLongSigned;
          closestAhead = o;
        }
      }
      if (dLongSigned > 12 && dLongSigned < 46 && latDiff < 5.5) {
        if (dLongSigned < closestAheadAnyDist) {
          closestAheadAnyDist = dLongSigned;
          closestAheadAny = o;
        }
      }
      if (dLongSigned < -2.5 && dLongSigned > -28 && latDiff < 5.5 && o.state.speedMs >= r.state.speedMs + 0.7) {
        const bd = -dLongSigned;
        if (bd < closestBehindDist) {
          closestBehindDist = bd;
          closestBehind = o;
        }
      }
      const stdOverlap = dLongSigned > -6.8 && dLongSigned < 6.6 && !(Math.abs(dLongSigned) >= 4.6 && latDiff < 1.25);
      const earlyCloseOverlap = dLongSigned >= -10.5 && dLongSigned <= -6.8 && o.state.speedMs > r.state.speedMs + 1.2 && latDiff >= 1.55;
      if ((stdOverlap || earlyCloseOverlap) && latDiff < 5.0) {
        if (dLatSigned < 0 && latDiff < alongsideLeftDist) {
          alongsideLeftDist = latDiff;
          alongsideLeft = o;
        } else if (dLatSigned >= 0 && latDiff < alongsideRightDist) {
          alongsideRightDist = latDiff;
          alongsideRight = o;
        }
      }
    }

    // RL Multi-Line Tactical Selector (commits 30..185m before corner entry + optional 1-shot pre-braking re-eval!)
    let nextCornerCache: CornerZone | null = null;
    let nextCornerDistCache = 9999;
    if (this.corners.length > 0) {
      for (let ci = 0; ci < this.corners.length; ci++) {
        const c = this.corners[ci];
        const dm = forwardDeltaT(r.state.t, c.entryT) * lenM;
        if (dm < nextCornerDistCache) {
          nextCornerDistCache = dm;
          nextCornerCache = c;
        }
      }
    }
    const approachingBrakeEarly = targetSpeed < r.state.speedMs - 1.6;
    if (
      !r.isPlayer &&
      this.sessionMode === 'RACE' &&
      !noOvertakeFlag &&
      nextCornerCache !== null &&
      r.state.pitState === 'ON_TRACK' &&
      (r.brain === 'RACE_AND_DEFEND' || (r.brain === 'START_AVOID' && distFromStart >= 90))
    ) {
      const nextCorner = nextCornerCache;
      const nextDistM = nextCornerDistCache;
      const canInitialCommit = nextDistM >= 30 && nextDistM <= 185 && r.committedCornerId !== nextCorner.id;
      const canPreBrakeReEval =
        r.committedCornerId === nextCorner.id &&
        r.reEvalCornerId !== nextCorner.id &&
        r.activeLine === 0 &&
        nextDistM >= 55 &&
        nextDistM <= 130 &&
        !approachingBrakeEarly &&
        closestAheadAny !== null &&
        closestAheadAnyDist < 32;
      if (canInitialCommit || canPreBrakeReEval) {
        if (canPreBrakeReEval) r.reEvalCornerId = nextCorner.id;
        const d = nextCorner.turnDir; // +1 right, -1 left
        const isLap1T1 = nextCorner.isTurn1 && r.state.lap === 1;
        const insideEdge = Math.max(2.2, halfW - 1.10);
        let packAhead = 0;
        let insideBlocked = 0;
        let outsideBlocked = 0;
        let rivalDefendingInside = 0;
        let rivalOutsideAhead = 0;
        let minInsideGapM = 6.0;
        let closingRate = 0;
        let attackerBehind = 0;
        for (let i = 0; i < this.racers.length; i++) {
          const o = this.racers[i];
          if (o === r || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
          const dL = deltaT(r.state.t, o.state.t) * lenM;
          if (dL > 2 && dL < 44) {
            packAhead = Math.min(1, packAhead + 0.35);
            const relLat = o.state.lateralOffset * d; // + = inside, - = outside
            const gapIn = insideEdge - relLat;
            const gapOut = insideEdge + relLat;
            if (dL < 24) {
              minInsideGapM = Math.min(minInsideGapM, gapIn);
              if (gapIn < 2.25) insideBlocked = 1.0;
              else if (gapIn < 3.05) insideBlocked = Math.max(insideBlocked, 0.35);
              if (gapOut < 2.35) outsideBlocked = 1.0;
              else if (gapOut < 3.15) outsideBlocked = Math.max(outsideBlocked, 0.45);
            } else {
              if (gapIn < 2.25) insideBlocked = Math.max(insideBlocked, 0.55);
              if (gapOut < 2.35) outsideBlocked = Math.max(outsideBlocked, 0.55);
            }
            if (dL < 30 && gapIn < 2.45) rivalDefendingInside = 1.0;
            if (dL < 36 && relLat < -0.35) rivalOutsideAhead = Math.max(rivalOutsideAhead, dL < 20 ? 1.0 : 0.7);
            const cl = (r.state.speedMs - o.state.speedMs) / 8.0;
            if (cl > closingRate) closingRate = cl;
          } else if (dL < -2 && dL > -22 && o.state.speedMs > r.state.speedMs + 0.8) {
            attackerBehind = 1.0;
          }
        }
        const insideGapOpen = clamp((minInsideGapM - 2.0) / 3.0, 0, 1);
        const hasBattle =
          isLap1T1 ||
          packAhead > 0 ||
          attackerBehind > 0 ||
          alongsideLeft !== null ||
          alongsideRight !== null;
        let chosen: RacingLineId = 0;
        if (hasBattle) {
          const insideAlreadyTaken =
            (d > 0 && alongsideRight !== null) || (d < 0 && alongsideLeft !== null);
          const outsideAlreadyTaken =
            (d > 0 && alongsideLeft !== null) || (d < 0 && alongsideRight !== null);
          const legalMask: readonly [boolean, boolean, boolean, boolean] = [
            true,
            !insideAlreadyTaken &&
              !(halfW < 5.25 && (insideBlocked > 0.30 || minInsideGapM < 2.75)) &&
              !(halfW < 4.9 && !nextCorner.isTurn1 && insideBlocked > 0.8),
            !outsideAlreadyTaken && halfW >= 4.6,
            !isLap1T1 && !outsideAlreadyTaken && nextCorner.isHeavyBraking && halfW >= 4.8,
          ];
          buildCornerFeatures(
            {
              isTurn1: isLap1T1,
              packAhead,
              insideBlocked,
              outsideBlocked,
              rivalDefendingInside,
              closingRate,
              attackerBehind,
              exitStraightM: nextCorner.exitStraightM,
              peakCurv: nextCorner.peakCurv,
              aggression: r.aggression,
              halfW,
              insideGapOpen,
              rivalOutsideAhead,
              minSpeedMs: nextCorner.minSpeedMs,
            },
            this.tmpRlFeatures
          );
          if (this.rlActionSampler) {
            chosen = this.rlActionSampler(r, nextCorner, this.tmpRlFeatures, legalMask);
          } else {
            // Deterministic T1 grid-side-aware two-lane fan-out (no chaotic 2-lane cross-cutting!)
            const onInsideHalf = r.state.lateralOffset * d >= -0.4;
            if (isLap1T1) {
              if (onInsideHalf && legalMask[1] && insideBlocked < 0.75) {
                chosen = 1;
              } else if (!onInsideHalf && legalMask[2] && outsideBlocked < 0.75 && ((r.lineSelectSeed + r.number * 0.19) % 1) < 0.35) {
                chosen = 2;
              } else {
                const useSeed = (r.lineSelectSeed + (r.number * 0.17 + nextCorner.id * 0.31)) % 1;
                chosen = selectCornerRacingLine(this.tmpRlFeatures, legalMask, useSeed, 0.82);
              }
            } else {
              chosen = selectCornerRacingLine(this.tmpRlFeatures, legalMask, undefined, 0.82);
              // Driver-tendency tie-breaker for aggressive inside dive-bombs when the inside door is open
              if (chosen === 0 && packAhead > 0.0) {
                const diveRoll = ((r.lineSelectSeed * 13 + r.state.lap * 0.37 + nextCorner.id * 0.19) % 1);
                if (
                  legalMask[1] &&
                  insideGapOpen > 0.35 &&
                  rivalOutsideAhead > 0.4 &&
                  (closingRate > 0.02 || nextCorner.isHeavyBraking) &&
                  diveRoll < r.diveTendency * 0.82
                ) {
                  chosen = 1;
                } else if (legalMask[3] && rivalDefendingInside > 0.5 && diveRoll < r.switchbackTendency * 0.65) {
                  chosen = 3;
                }
              }
              // Subtle legal corner-exit defense: if a rival is attacking closely behind, commit to covering inside once
              if (attackerBehind > 0.5 && !r.defendUsedThisStraight && r.defendCooldownSec <= 0 && r.exitDefendTendency > 0.58 && legalMask[1]) {
                const defRoll = (r.lineSelectSeed * 7 + nextCorner.id * 0.23) % 1;
                if (defRoll < r.exitDefendTendency * 0.45) {
                  chosen = 1;
                }
              }
            }
          }
        } else if ((this.weather === 'WET' || this.weather === 'DAMP') && halfW >= 4.7 && r.wetSkill >= 0.88) {
          // Wet-line AI: seek unrubbered raw-asphalt outer line for extra wet braking & cornering bite!
          chosen = 2;
        } else if (
          this.sessionMode === 'RACE' &&
          nextCorner.exitStraightM > 360 &&
          nextCorner.isHeavyBraking &&
          halfW >= 5.4
        ) {
          // Rare clean-air late-apex V-line onto massive straights (otherwise hold exact converged Line 0!)
          const varRoll = ((r.lineSelectSeed * 19 + r.state.lap * 0.41 + nextCorner.id * 0.29) % 1);
          if (varRoll < r.switchbackTendency * 0.22) {
            chosen = 3;
          }
        }
        if (chosen !== r.activeLine) {
          r.prevLine = r.activeLine;
          r.activeLine = chosen;
          r.lineBlend = 0;
        }
        r.committedCornerId = nextCorner.id;
      } else if (r.committedCornerId >= 0 && r.committedCornerId < this.corners.length) {
        const curC = this.corners[r.committedCornerId];
        const pastExitM = forwardDeltaT(curC.exitT, r.state.t) * lenM;
        if (pastExitM > 45 && pastExitM < lenM * 0.5 && nextDistM > 145) {
          if (r.activeLine !== 0) {
            r.prevLine = r.activeLine;
            r.activeLine = 0;
            r.lineBlend = 0;
          }
          r.committedCornerId = -1;
          r.reEvalCornerId = -1;
        }
      }
    }

    // Lap 1 Turn 1 pack braking & apex speed discipline so 22 cars rotate cleanly without shoving each other off-track
    const lap1T1Corner =
      this.sessionMode === 'RACE' && r.state.lap === 1
        ? this.corners.find((cn) => cn.isTurn1) ?? null
        : null;
    const inLap1T1Zone =
      lap1T1Corner !== null &&
      forwardDeltaT(r.state.t, lap1T1Corner.exitT) * lenM < 180 &&
      (hasPackTraffic || alongsideLeft !== null || alongsideRight !== null);
    if (inLap1T1Zone && lap1T1Corner !== null) {
      const distToT1Apex = Math.min(forwardDeltaT(r.state.t, lap1T1Corner.apexT), forwardDeltaT(lap1T1Corner.apexT, r.state.t)) * lenM;
      if (distToT1Apex < 48 && (alongsideLeft !== null || alongsideRight !== null || closestDist < 18)) {
        targetSpeed *= 0.94;
      }
    }

    // 9-point dynamic braking guard with straight-line-only dive-bomb late braking & lane-aware pack margin
    const latSepAheadNow = closestAhead ? Math.abs(closestAhead.state.lateralOffset - r.state.lateralOffset) : 99;
    const aheadSameLane = closestAhead !== null && latSepAheadNow < 1.9;
    const straightDiveApproach = Math.abs(curvNow) < 0.008 && Math.abs(curvAhead36) < 0.015;
    const diveBrakeMult =
      !inLap1T1Zone &&
      r.activeLine === 1 &&
      straightDiveApproach &&
      closestAheadAny !== null &&
      closestAheadAnyDist < 32 &&
      (!closestAhead || latSepAheadNow >= 2.20)
        ? 1.022
        : 1.0;
    const basePackBrakeMult =
      aheadSameLane && closestDist < 16
        ? 0.94
        : alongsideLeft || alongsideRight
          ? 0.985
          : diveBrakeMult;
    const packBrakeMult = inLap1T1Zone ? basePackBrakeMult * 0.89 : basePackBrakeMult;
    const lookDist = [8, 18, 32, 50, 72, 98, 130, 168, 210];
    for (let h = 0; h < lookDist.length; h++) {
      const dm = lookDist[h];
      const vAhead = this.sampleBlendedLine(r.prevLine, r.activeLine, r.lineBlend, wrapT(r.state.t + dm / lenM), this.tmpSelFf).speed * speedScale;
      const vMid = 0.5 * (r.state.speedMs + vAhead);
      const aeroMid = Math.min(1.52, (vMid / 75) * (vMid / 75));
      const aeroDragMid = 0.000738 * vMid * vMid;
      const engBrkMid = 2.6 + 3.8 * Math.min(1, vMid / 85);
      const aBrk = clamp(
        ((17.6 + 3.95 * 3.88 * aeroMid) * Math.min(1.26, gripRatio) + 0.88 * (aeroDragMid + engBrkMid)) * diffBrake * packBrakeMult,
        17.5,
        62.0
      );
      const entryAllowance = Math.sqrt(vAhead * vAhead + 2 * aBrk * Math.max(0, dm - 2.0));
      targetSpeed = Math.min(targetSpeed, entryAllowance);
    }
    if (this.physicsCtx.speedCapMs !== undefined) {
      targetSpeed = Math.min(targetSpeed, this.physicsCtx.speedCapMs);
    }
    if (this.scActive && this.scPhase === 'DEPLOYED' && this.scPitSubPhase === 'ON_TRACK' && !r.isPlayer) {
      const scDist = deltaT(r.state.t, this.scT) * lenM;
      if (scDist > 0 && scDist < 95) {
        const scFactor = scDist < 16 ? 0.65 : scDist < 28 ? 0.90 : 1.02;
        targetSpeed = Math.min(targetSpeed, this.scSpeedMs * scFactor);
      }
    }

    // Blue-flag yielding for lapped backmarkers (110m early off-racing-line yield + street-track ghosting)
    let underBlueFlag = false;
    if (!r.isPlayer && leaderProgress - r.state.totalProgress > 0.65 && this.sessionMode === 'RACE') {
      for (let i = 0; i < this.racers.length; i++) {
        const o = this.racers[i];
        if (o === r || o.qualiEliminated || isInsidePitLane(o.state.pitState)) continue;
        const behindM = forwardDeltaT(o.state.t, r.state.t) * lenM;
        if (behindM > -2 && behindM < 110 && o.state.totalProgress > r.state.totalProgress + 0.5) {
          underBlueFlag = true;
          const lineSide =
            Math.abs(curvNow) > 0.008
              ? Math.sign(curvNow)
              : Math.abs(curvAhead36) > 0.008
                ? -Math.sign(curvAhead36)
                : o.state.lateralOffset >= 0
                  ? 1
                  : -1;
          const yieldLat = -lineSide * Math.max(1.8, halfW - 1.45);
          if (this.isLaneClear(r, yieldLat, -10, 14, 2.2)) steerTargetLat = yieldLat;
          targetSpeed *= 0.74;
          if (halfW < 5.5 && behindM > -2 && behindM < 18) {
            r.state.ghostTimerSec = Math.max(r.state.ghostTimerSec, 0.30);
          }
          break;
        }
      }
    }

    // Strict FIA-legal Qualifying traffic yielding: OUT_LAP / COOL_LAP (or slower car) clears the line early for player/FLYING!
    if (!r.isPlayer && this.sessionMode === 'QUALIFYING' && !r.state.retired && !isInsidePitLane(r.state.pitState)) {
      if (r.qualiRunState !== 'FLYING') {
        targetSpeed *= r.qualiRunState === 'OUT_LAP' ? 0.86 : 0.80;
      }
      for (let i = 0; i < this.racers.length; i++) {
        const o = this.racers[i];
        if (o === r || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
        const isApproachingPlayer = o.isPlayer;
        const isFasterFlying = o.qualiRunState === 'FLYING' && o.state.speedMs > r.state.speedMs + 2.5;
        if (!isApproachingPlayer && !isFasterFlying) continue;
        const dBehindM = forwardDeltaT(o.state.t, r.state.t) * lenM;
        if (dBehindM > -4 && dBehindM < 110) {
          const shouldYield =
            r.qualiRunState !== 'FLYING' ||
            (isApproachingPlayer && o.state.speedMs > r.state.speedMs - 2.5);
          if (shouldYield) {
            const lineSide =
              Math.abs(curvNow) > 0.008
                ? Math.sign(curvNow)
                : Math.abs(curvAhead36) > 0.008
                  ? -Math.sign(curvAhead36)
                  : o.state.lateralOffset >= 0
                    ? 1
                    : -1;
            const yieldLat = -lineSide * Math.max(1.8, halfW - 1.45);
            steerTargetLat = clamp(yieldLat, -(halfW - 1.25), halfW - 1.25);
            targetSpeed = Math.min(targetSpeed, Math.max(22, r.state.speedMs * 0.78));
            if (halfW < 5.5 && dBehindM > -4 && dBehindM < 20) {
              r.state.ghostTimerSec = Math.max(r.state.ghostTimerSec, 0.35);
            }
            break;
          }
        }
      }
    }

    // Reset 1-move-per-straight defense & lane-change budget ONLY after exiting a real corner (never slight kinks!)
    if (Math.abs(curvNow) > 0.018) {
      r.cornerTravelSec += dt;
    } else {
      r.cornerTravelSec = Math.max(0, r.cornerTravelSec - dt * 2.5);
    }
    if ((r.cornerTravelSec >= 0.45 && Math.abs(curvNow) > 0.020) || Math.abs(curvNow) > 0.028) {
      r.defendUsedThisStraight = false;
      r.defendActiveOnStraight = false;
      r.straightLaneMoves = 0;
      r.passCommitSide = 0;
      r.passTargetId = null;
      r.towTargetId = null;
      r.towLockedLat = null;
    }

    this.track.sampleAt(wrapT(r.state.t - 18 / lenM), this.tmpSample);
    const curvBehind18 = this.tmpSample.curv;
    const approachingBrake = targetSpeed < r.state.speedMs - 1.6;
    const approachingCorner = Math.abs(idNowCurv) > 0.010 || Math.abs(curvNow) > 0.012 || Math.abs(curvAhead36) > 0.015;
    const inOrExitingCorner = approachingCorner || Math.abs(curvBehind18) > 0.011 || Math.abs(curvNow) > 0.009 || Math.abs(idNowCurv) > 0.008;

    // Start-line edge defense: cover player ONCE (strictly 1 move) if blitzing around the outside (never chop close/faster!)
    const maxDefendEdge = Math.max(1.2, halfW - 2.65);
    if (
      !r.isPlayer &&
      !noOvertakeFlag &&
      this.sessionMode === 'RACE' &&
      !r.defendUsedThisStraight &&
      r.straightLaneMoves === 0 &&
      distFromStart < 180 &&
      !alongsideLeft &&
      !alongsideRight &&
      !approachingCorner &&
      !approachingBrake &&
      Math.abs(curvNow) < 0.010
    ) {
      const pBehindM = deltaT(this.player.state.t, r.state.t) * lenM;
      const pDeltaV = this.player.state.speedMs - r.state.speedMs;
      if (
        pBehindM >= 10.5 &&
        pBehindM <= 20.0 &&
        pDeltaV >= 1.5 &&
        pDeltaV < 5.2 &&
        !(this.player.state.overtakeActive && pBehindM < 16.0) &&
        Math.abs(this.player.state.lateralOffset) > halfW * 0.45
      ) {
        const coverLat = clamp(
          Math.sign(this.player.state.lateralOffset) * Math.min(maxDefendEdge, Math.abs(this.player.state.lateralOffset)),
          -maxDefendEdge,
          maxDefendEdge
        );
        if (Math.abs(coverLat - r.state.lateralOffset) >= 1.25 && this.isLaneClear(r, coverLat, -6.5, 9.0, 2.45)) {
          r.defendUsedThisStraight = true;
          r.defendActiveOnStraight = true;
          r.straightLaneMoves = 1;
          r.defendLane = coverLat;
          r.defendHoldSec = 2.8;
          r.defendCooldownSec = 10.0;
          steerTargetLat = coverLat;
        }
      }
    }

    if (approachingCorner) {
      if (
        r.defendActiveOnStraight &&
        nextCornerCache !== null &&
        nextCornerDistCache < 110 &&
        Math.sign(r.defendLane) === nextCornerCache.turnDir
      ) {
        // Brake straight along defended inside line instead of jerking back to outside Line 0!
        if (r.activeLine !== 1) {
          r.prevLine = r.activeLine;
          r.activeLine = 1;
          r.lineBlend = Math.min(r.lineBlend, 0.35);
        }
        r.committedCornerId = nextCornerCache.id;
      } else if (
        r.passCommitSide !== 0 &&
        nextCornerCache !== null &&
        nextCornerDistCache < 95 &&
        r.passCommitSide === nextCornerCache.turnDir
      ) {
        if (r.activeLine !== 1) {
          r.prevLine = r.activeLine;
          r.activeLine = 1;
          r.lineBlend = Math.min(r.lineBlend, 0.35);
        }
        r.committedCornerId = nextCornerCache.id;
      }
      r.defendActiveOnStraight = false;
      r.defendHoldSec = 0;
      r.passCommitLane = null;
      r.passCommitTimerSec = 0;
      r.passTargetId = null;
      r.towTargetId = null;
      r.towLockedLat = null;
    }

    // Strict FIA Appendix L Chapter IV Art. 2(b) 1-Move Inside Defense (ZERO mirror-weaving / NO chopping / NO moving under braking!)
    r.defendHoldSec = Math.max(0, r.defendHoldSec - dt);
    r.defendCooldownSec = Math.max(0, r.defendCooldownSec - dt);
    if (!r.isPlayer && !noOvertakeFlag && !underBlueFlag && this.sessionMode !== 'QUALIFYING' && r.brain === 'RACE_AND_DEFEND') {
      if (alongsideLeft || alongsideRight) {
        r.defendActiveOnStraight = false;
        r.defendHoldSec = 0;
      } else if (r.defendActiveOnStraight) {
        // Hold the ONE defensive line steadily down the straight until braking/corner entry (or threat completely gone)
        if (!approachingCorner && (r.defendHoldSec > 0 || closestBehind !== null)) {
          steerTargetLat = r.defendLane;
        } else {
          r.defendActiveOnStraight = false;
        }
      } else if (
        closestBehind &&
        closestBehindDist >= 10.5 &&
        closestBehindDist <= 22.0 &&
        closestBehind.state.speedMs >= r.state.speedMs + 1.5 &&
        closestBehind.state.speedMs < r.state.speedMs + 5.2 &&
        !(closestBehind.isPlayer && closestBehind.state.overtakeActive && closestBehindDist < 16.0) &&
        !r.defendUsedThisStraight &&
        r.straightLaneMoves === 0 &&
        r.defendCooldownSec <= 0 &&
        !approachingBrake &&
        !approachingCorner
      ) {
        // Commit ONCE to the inside of the upcoming corner — NEVER mirror-weave left/right with the attacker!
        const defendDir =
          nextCornerCache !== null && nextCornerDistCache < 260
            ? nextCornerCache.turnDir
            : (closestBehind.state.lateralOffset >= 0 ? 1 : -1);
        const blockLat = clamp(
          defendDir * Math.min(maxDefendEdge, halfW * 0.46),
          -maxDefendEdge,
          maxDefendEdge
        );
        if (Math.abs(blockLat - r.state.lateralOffset) >= 1.25 && this.isLaneClear(r, blockLat, -6.5, 8.5, 2.45)) {
          r.defendUsedThisStraight = true;
          r.defendActiveOnStraight = true;
          r.straightLaneMoves = 1;
          r.defendLane = blockLat;
          r.defendHoldSec = 2.8;
          r.defendCooldownSec = 10.0;
          steerTargetLat = blockLat;
        }
      }
    }

    // Restrained, deadbanded slipstream towing on open straights (never weaves across dense pack traffic!)
    if (
      !r.isPlayer &&
      !noOvertakeFlag &&
      this.sessionMode !== 'QUALIFYING' &&
      r.brain === 'RACE_AND_DEFEND' &&
      !r.defendActiveOnStraight &&
      r.passCommitLane === null &&
      !approachingCorner &&
      !approachingBrake &&
      !hasPackTraffic &&
      Math.abs(curvNow) < 0.008 &&
      Math.abs(curvAhead36) < 0.010 &&
      closestAheadAny &&
      closestAheadAnyDist >= 20 &&
      closestAheadAnyDist <= 44 &&
      Math.abs(closestAheadAny.state.lateralOffset - r.state.lateralOffset) <= 3.0 &&
      (!closestAhead || closestDist > 18)
    ) {
      let towTarget: GridRacer | null = null;
      if (r.towTargetId) {
        const prev = this.racers.find((o) => o.driverId === r.towTargetId && !o.qualiEliminated && !o.state.retired && !isInsidePitLane(o.state.pitState));
        if (prev) {
          const dPrev = deltaT(r.state.t, prev.state.t) * lenM;
          if (dPrev >= 20 && dPrev <= 46) towTarget = prev;
        }
        if (!towTarget) {
          r.towTargetId = null;
          r.towLockedLat = null;
        }
      }
      if (!towTarget && r.straightLaneMoves === 0) {
        towTarget = closestAheadAny;
        r.towTargetId = towTarget.driverId;
        const lockLat = clamp(towTarget.state.lateralOffset, -(halfW - 2.35), halfW - 2.35);
        r.towLockedLat = lockLat;
        if (Math.abs(lockLat - r.state.lateralOffset) > 0.85) {
          r.straightLaneMoves = Math.max(r.straightLaneMoves, 1);
        }
      }
      if (towTarget && r.towLockedLat !== null) {
        const desiredTow =
          Math.abs(towTarget.state.lateralOffset - r.towLockedLat) > 1.9
            ? r.towLockedLat
            : clamp(towTarget.state.lateralOffset, r.towLockedLat - 0.35, r.towLockedLat + 0.35);
        const clampedTow = clamp(desiredTow, -(halfW - 2.35), halfW - 2.35);
        if (this.isLaneClear(r, clampedTow, -6.5, 6.5, 2.35)) {
          steerTargetLat = clampedTow;
        }
      }
    } else if (approachingCorner || r.defendActiveOnStraight || r.passCommitLane !== null) {
      r.towTargetId = null;
      r.towLockedLat = null;
    }

    // Strict YELLOW / VSC / SC single-file no-overtaking against ANY moving car ahead (EXCEPT reclaiming a given-back place!)
    const reclaimingPlaceFromPlayer =
      !r.isPlayer &&
      (r.driverId === this.illegalOvertakeDriverId || r.driverId === this.offTrackAdvantage?.rivalId);
    if (noOvertakeFlag && !r.isPlayer) {
      let flagAhead: GridRacer | null = null;
      let flagAheadDist = 999;
      for (let i = 0; i < this.racers.length; i++) {
        const o = this.racers[i];
        if (o === r || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState) || o.state.speedMs < 10) continue;
        if (reclaimingPlaceFromPlayer && o.isPlayer) continue;
        const dLong = deltaT(r.state.t, o.state.t) * lenM;
        if (dLong > 1.0 && dLong < 44.0 && dLong < flagAheadDist) {
          flagAheadDist = dLong;
          flagAhead = o;
        }
      }
      if (flagAhead) {
        const fMult = flagAheadDist < 12 ? 0.72 : flagAheadDist < 22 ? 0.88 : 0.96;
        targetSpeed = Math.min(targetSpeed, flagAhead.state.speedMs * fMult);
      }
    }

    // Hazard / Traffic Avoidance & Single-Side Committed Overtaking (NEVER flips left<->right mid-straight!)
    let emergencyCloseAhead = false;
    r.passCommitTimerSec = Math.max(0, r.passCommitTimerSec - dt);
    if (r.passCommitLane !== null && !approachingCorner) {
      const passTarget = r.passTargetId ? this.racers.find((o) => o.driverId === r.passTargetId) ?? null : null;
      const dPass = passTarget ? deltaT(r.state.t, passTarget.state.t) * lenM : -99;
      if (!passTarget || passTarget.state.retired || isInsidePitLane(passTarget.state.pitState) || dPass < -6.5 || dPass > 38) {
        r.passCommitLane = null;
        r.passTargetId = null;
        r.passCommitTimerSec = 0;
      } else {
        if (dPass > -6.5 && dPass < 16) {
          r.passCommitTimerSec = Math.max(r.passCommitTimerSec, 1.5);
        }
        // Gently widen on the SAME committed side if target drifts closer, never flipping sides!
        if (r.passCommitSide !== 0 && Math.abs(r.passCommitLane - passTarget.state.lateralOffset) < 2.65) {
          r.passCommitLane = clamp(passTarget.state.lateralOffset + r.passCommitSide * 2.80, safeMinLat, safeMaxLat);
        }
        if (r.passCommitTimerSec > 0) {
          steerTargetLat = r.passCommitLane;
        }
      }
    } else if (r.passCommitTimerSec <= 0) {
      r.passCommitLane = null;
      r.passTargetId = null;
    }

    if (closestAhead) {
      const aheadSpeed = closestAhead.state.speedMs;
      const isStalled = closestAhead.state.retired || aheadSpeed < 10;
      const closing = r.state.speedMs - aheadSpeed;
      const ttc = closing > 0.8 ? closestDist / closing : 99;
      const latSepAhead = Math.abs(r.state.lateralOffset - closestAhead.state.lateralOffset);
      const approachingBrakeAhead = targetSpeed < r.state.speedMs - 2.0;
      const brakeAheadBonus = closestAhead.state.longitudinalG < -1.6 ? 2.2 : 0;
      const playerRespectBonus = closestAhead.isPlayer ? 2.0 : 0;
      const safeFollowDist =
        (approachingBrakeAhead ? 7.8 + r.state.speedMs * 0.19 : 5.8 + r.state.speedMs * 0.13) +
        brakeAheadBonus +
        playerRespectBonus;
      const matchDecel = approachingBrakeAhead ? 16.5 : 23.0;
      const matchV = Math.sqrt(Math.max(0, aheadSpeed * aheadSpeed + 2 * matchDecel * Math.max(0, closestDist - safeFollowDist)));
      const aheadPitInfo = this.track.data.pitLane;
      const aheadPitDir = aheadPitInfo.side === 'right' ? 1 : -1;
      const selfPitting = r.state.pitState === 'REQUESTED' || r.state.pitState === 'ENTERING';
      const aheadIsPitting =
        !selfPitting &&
        (closestAhead.state.pitState === 'ENTERING' ||
          (closestAhead.state.pitState === 'REQUESTED' &&
            forwardDeltaT(closestAhead.state.t, aheadPitInfo.entryT) * lenM < 95));

      if (reclaimingPlaceFromPlayer && closestAhead.isPlayer) {
        // Rival is reclaiming a place the player is yielding — steer cleanly around & do not lift!
        const passDir = closestAhead.state.lateralOffset >= 0 ? -1 : 1;
        const cand = clamp(closestAhead.state.lateralOffset + passDir * 2.95, safeMinLat, safeMaxLat);
        steerTargetLat = cand;
        if (closestDist < 6.5 && latSepAhead < 2.1) {
          targetSpeed = Math.min(targetSpeed, Math.max(aheadSpeed, matchV));
        }
      } else if (aheadIsPitting && closestDist < 55) {
        // Trailing car smoothly clears the pit-side lane as a car ahead peels into the pits!
        const cand = clamp(closestAhead.state.lateralOffset - aheadPitDir * 2.95, safeMinLat, safeMaxLat);
        if (this.isLaneClear(r, cand, -5, 16, 2.2)) steerTargetLat = cand;
        if (latSepAhead < 2.15) {
          targetSpeed = Math.min(targetSpeed, matchV);
          if (closestDist < 12) emergencyCloseAhead = true;
        }
      } else if (r.brain === 'START_AVOID') {
        // Zero grid brake-check domino: ONLY slow if truly right on the gearbox ahead (<10.5m) or genuinely closing!
        if (closestDist < 10.5 || (closing > 1.2 && closestDist < 16.0)) {
          targetSpeed = Math.min(targetSpeed, Math.max(aheadSpeed * 0.90, matchV));
          if (closestDist < 8.5) emergencyCloseAhead = true;
        }
      } else if (isStalled && closestDist < 42) {
        r.brain = 'HAZARD_REACT';
        const leftCand = closestAhead.state.lateralOffset - 3.6;
        const rightCand = closestAhead.state.lateralOffset + 3.6;
        const pickLeft = leftCand > -(halfW - 1.4) && this.isLaneClear(r, leftCand, -5, 22, 2.4);
        const pickRight = rightCand < halfW - 1.4 && this.isLaneClear(r, rightCand, -5, 22, 2.4);
        if (pickLeft && (!pickRight || Math.abs(leftCand - r.state.lateralOffset) <= Math.abs(rightCand - r.state.lateralOffset))) {
          steerTargetLat = leftCand;
        } else if (pickRight) {
          steerTargetLat = rightCand;
        } else {
          targetSpeed = Math.min(targetSpeed, matchV * 0.85);
          emergencyCloseAhead = true;
        }
      } else if (!noOvertakeFlag) {
        const allowNewPass = !approachingCorner && !approachingBrake && Math.abs(curvAhead85) < 0.022;
        let foundPassLane = false;
        const canInitiateMove = r.straightLaneMoves === 0 || (r.passCommitSide === 0 && closestDist < 22 && closing > 1.8);
        if (closestDist < 36 && (targetSpeed > aheadSpeed + 1.2 || ttc < 1.5) && !closestAhead.state.retired) {
          if (!approachingCorner && r.passCommitLane !== null && Math.abs(r.passCommitLane - closestAhead.state.lateralOffset) >= 2.35) {
            steerTargetLat = r.passCommitLane;
            foundPassLane = true;
          } else if (allowNewPass && r.passCommitLane === null && canInitiateMove) {
            const passMinLat = Math.min(safeMinLat + 0.35, 0);
            const passMaxLat = Math.max(safeMaxLat - 0.35, 0);
            const leftSpace = closestAhead.state.lateralOffset - passMinLat;
            const rightSpace = passMaxLat - closestAhead.state.lateralOffset;
            const nextCurvSign = Math.abs(curvAhead85) > 0.008 ? Math.sign(curvAhead85) : Math.abs(curvAhead36) > 0.008 ? Math.sign(curvAhead36) : 0;
            const upcomingTurnDir =
              nextCornerCache !== null && nextCornerDistCache < 240
                ? nextCornerCache.turnDir
                : nextCurvSign;
            const insideSpace = upcomingTurnDir > 0 ? rightSpace : upcomingTurnDir < 0 ? leftSpace : 0;

            let passDir: -1 | 1;
            if (r.passCommitSide !== 0) {
              passDir = r.passCommitSide;
            } else if (upcomingTurnDir !== 0 && insideSpace >= 2.55) {
              passDir = upcomingTurnDir > 0 ? 1 : -1;
            } else {
              passDir = leftSpace >= rightSpace ? -1 : 1;
            }

            const cand = clamp(closestAhead.state.lateralOffset + passDir * 2.80, passMinLat, passMaxLat);
            if (Math.abs(cand - closestAhead.state.lateralOffset) >= 2.45 && this.isLaneClear(r, cand, -6.5, 22, 2.45)) {
              r.passCommitLane = cand;
              r.passCommitSide = passDir;
              r.passTargetId = closestAhead.driverId;
              r.passCommitTimerSec = 4.2;
              r.straightLaneMoves = Math.max(r.straightLaneMoves, 1);
              r.towTargetId = null;
              r.towLockedLat = null;
              steerTargetLat = cand;
              foundPassLane = true;
            } else if (r.passCommitSide === 0) {
              const altDir: -1 | 1 = passDir > 0 ? -1 : 1;
              const altCand = clamp(closestAhead.state.lateralOffset + altDir * 2.80, passMinLat, passMaxLat);
              if (Math.abs(altCand - closestAhead.state.lateralOffset) >= 2.45 && this.isLaneClear(r, altCand, -6.5, 22, 2.45)) {
                r.passCommitLane = altCand;
                r.passCommitSide = altDir;
                r.passTargetId = closestAhead.driverId;
                r.passCommitTimerSec = 4.2;
                r.straightLaneMoves = Math.max(r.straightLaneMoves, 1);
                r.towTargetId = null;
                r.towLockedLat = null;
                steerTargetLat = altCand;
                foundPassLane = true;
              }
            }
          }
        }
        if (foundPassLane) {
          if (latSepAhead < 2.05 && (closestDist < safeFollowDist + 5.0 || ttc < 1.1)) {
            targetSpeed = Math.min(targetSpeed, matchV);
            if (ttc < 0.85 || closestDist < 9.0) emergencyCloseAhead = true;
          }
        } else if (closing > 0.4 && closestDist < 62 && latSepAhead < 2.25) {
          targetSpeed = Math.min(targetSpeed, matchV);
          if (ttc < 1.1 || closestDist < 10.0) emergencyCloseAhead = true;
        } else if (ttc < 1.35 && closestDist < 24 && !closestAhead.state.retired) {
          targetSpeed = Math.min(targetSpeed, Math.min(matchV, aheadSpeed * 0.90));
          emergencyCloseAhead = true;
        }
      } else if (closestDist < safeFollowDist + 10) {
        targetSpeed = Math.min(targetSpeed, Math.min(matchV, aheadSpeed * 0.88));
        emergencyCloseAhead = true;
      }
    }

    // 2026 FIA Leaving-Space Mandate + Locked Parallel In-Corner Corridors (INNER / OUTER) + Lost-Corner Yield!
    const minClearance =
      halfW < 5.25 ? Math.max(2.14, halfW * 0.43) : Math.min(2.48, Math.max(2.26, halfW * 0.44));
    const applyAlongsideSpace = (): void => {
      if (alongsideLeft && alongsideRight) {
        steerTargetLat = clamp(
          0.5 * (alongsideLeft.state.lateralOffset + alongsideRight.state.lateralOffset),
          safeMinLat,
          safeMaxLat
        );
      } else {
        let physicalOverlap = false;
        if (alongsideLeft) {
          if (Math.abs(alongsideLeft.state.lateralOffset - r.state.lateralOffset) < 2.05) physicalOverlap = true;
          let minAllowedLat = alongsideLeft.state.lateralOffset + minClearance;
          if (alongsideLeft.state.lateralOffset < -(halfW - 3.35)) {
            minAllowedLat = Math.max(minAllowedLat, Math.min(safeMaxLat, -(halfW - 3.45)));
          }
          steerTargetLat = Math.max(steerTargetLat, Math.min(safeMaxLat, minAllowedLat));
        }
        if (alongsideRight) {
          if (Math.abs(alongsideRight.state.lateralOffset - r.state.lateralOffset) < 2.05) physicalOverlap = true;
          let maxAllowedLat = alongsideRight.state.lateralOffset - minClearance;
          if (alongsideRight.state.lateralOffset > halfW - 3.35) {
            maxAllowedLat = Math.min(maxAllowedLat, Math.max(safeMinLat, halfW - 3.45));
          }
          steerTargetLat = Math.min(steerTargetLat, Math.max(safeMinLat, maxAllowedLat));
        }
        if (!physicalOverlap && (alongsideLeft || alongsideRight)) {
          steerTargetLat = clamp(steerTargetLat, safeMinLat, safeMaxLat);
        }
      }
    };

    const turnSignNow =
      Math.abs(curvNow) > 0.008
        ? Math.sign(curvNow)
        : Math.abs(curvAhead36) > 0.008
          ? Math.sign(curvAhead36)
          : Math.abs(curvBehind18) > 0.008
            ? Math.sign(curvBehind18)
            : Math.sign(idNowCurv);

    // Lock parallel cornering corridor at turn-in (zero mid-corner tug-of-war or erratic switching!)
    if (inOrExitingCorner && turnSignNow !== 0 && (alongsideLeft || alongsideRight || (r.activeLine === 1 && closestAhead !== null && closestDist < 22))) {
      const rivalOnOutside = (turnSignNow > 0 && alongsideLeft !== null) || (turnSignNow < 0 && alongsideRight !== null);
      const rivalOnInside = (turnSignNow > 0 && alongsideRight !== null) || (turnSignNow < 0 && alongsideLeft !== null);
      if (!r.cornerCorridor || r.cornerCorridor === 'NONE') {
        if (rivalOnOutside && !rivalOnInside) r.cornerCorridor = 'INNER';
        else if (rivalOnInside && !rivalOnOutside) r.cornerCorridor = 'OUTER';
        else if (r.activeLine === 1) r.cornerCorridor = 'INNER';
      }
      if (r.cornerCorridor === 'INNER') {
        const outsideRival = turnSignNow > 0 ? alongsideLeft : alongsideRight;
        const outsideLongDiff = outsideRival ? deltaT(r.state.t, outsideRival.state.t) * lenM : -99;
        // FIA Point B: if outside car is clearly ahead at apex, yield cleanly while holding the inside kerb!
        if (outsideRival && outsideLongDiff > 1.5) {
          targetSpeed *= 0.925;
        } else {
          // Hold inside rotation cleanly when rival is alongside on outside so we never understeer & force them off-track!
          targetSpeed *= rivalOnOutside ? (r.activeLine === 1 ? 0.945 : 0.930) : (r.activeLine === 1 ? 1.0 : 0.965);
        }
        const insideLock =
          turnSignNow > 0
            ? Math.min(safeMaxLat, Math.max(halfW * 0.48, safeMaxLat - 0.55))
            : Math.max(safeMinLat, Math.min(-halfW * 0.48, safeMinLat + 0.55));
        steerTargetLat = turnSignNow > 0 ? Math.max(steerTargetLat, insideLock) : Math.min(steerTargetLat, insideLock);
        if (rivalOnOutside) {
          const outerRoomLimit = Math.max(minClearance + 0.15, 2.35);
          steerTargetLat =
            turnSignNow > 0
              ? Math.max(steerTargetLat, safeMinLat + outerRoomLimit)
              : Math.min(steerTargetLat, safeMaxLat - outerRoomLimit);
        }
      } else if (r.cornerCorridor === 'OUTER') {
        steerTargetLat = clamp(steerTargetLat, safeMinLat + 0.25, safeMaxLat - 0.25);
        const insideRival = turnSignNow > 0 ? alongsideRight : alongsideLeft;
        const insideLongDiff = insideRival ? deltaT(r.state.t, insideRival.state.t) * lenM : -99;
        const playerWonInside =
          insideRival !== null &&
          insideRival.isPlayer &&
          insideLongDiff > -2.6 &&
          insideRival.state.speedMs >= r.state.speedMs - 1.5;
        if (insideRival && (insideLongDiff > -1.8 || playerWonInside)) {
          // Lost-corner yield: hold outer arc, leave >= 2.35m inside room, gentle lift so attacker clears cleanly!
          targetSpeed *= 0.915;
          r.yieldSwitchbackTimerSec = 1.6;
          const innerRoomLimit = Math.max(minClearance + 0.15, 2.35);
          steerTargetLat =
            turnSignNow > 0
              ? Math.min(steerTargetLat, safeMaxLat - innerRoomLimit)
              : Math.max(steerTargetLat, safeMinLat + innerRoomLimit);
          if (insideLongDiff > 1.5 && nextCornerCache !== null && nextCornerCache.isHeavyBraking) {
            r.prevLine = r.activeLine;
            r.activeLine = 3;
            r.lineBlend = Math.min(r.lineBlend, 0.35);
          }
        } else {
          targetSpeed *= 0.975;
        }
      } else if (alongsideLeft && alongsideRight) {
        targetSpeed *= 0.94;
      }
    } else if (!inOrExitingCorner && !alongsideLeft && !alongsideRight) {
      r.cornerCorridor = 'NONE';
    }
    if ((r.yieldSwitchbackTimerSec ?? 0) > 0) {
      r.yieldSwitchbackTimerSec = Math.max(0, (r.yieldSwitchbackTimerSec ?? 0) - dt);
    }

    // Re-apply alongside minimum clearance so locked corridors never squeeze a rival off track!
    applyAlongsideSpace();
    // Natural team-order yielding: straight-only gentle lift, latch one side, cancel immediately after pass, NEVER brake-check!
    let isGentleTeamLift = false;
    let doubleStackGentleLift = false;
    if (!r.isPlayer && (r.teamOrderYieldTimerSec ?? 0) > 0) {
      const targetMate = r.teamOrderYieldTargetId
        ? this.racers.find((o) => o.driverId === r.teamOrderYieldTargetId) ?? null
        : null;
      const mateAheadM = targetMate ? (targetMate.state.totalProgress - r.state.totalProgress) * lenM : 99;
      if (
        !targetMate ||
        targetMate.state.retired ||
        isInsidePitLane(targetMate.state.pitState) ||
        mateAheadM > 3.5 ||
        mateAheadM < -38.0
      ) {
        r.teamOrderYieldTimerSec = 0;
        r.teamOrderYieldTargetId = null;
        r.teamOrderYieldSide = 0;
      } else {
        let rivalCloseBehind = false;
        for (let i = 0; i < this.racers.length; i++) {
          const o = this.racers[i];
          if (o === r || o === targetMate || o.teamId === r.teamId || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
          const behindM = (r.state.totalProgress - o.state.totalProgress) * lenM;
          if (behindM > 0 && behindM < 15.0 && Math.abs(o.state.lateralOffset - r.state.lateralOffset) < 2.6) {
            rivalCloseBehind = true;
            break;
          }
        }
        const safeStraight =
          !approachingCorner && !approachingBrake && Math.abs(curvNow) < 0.012 && Math.abs(curvAhead36) < 0.014;
        if (safeStraight && !rivalCloseBehind) {
          if (!r.teamOrderYieldSide) {
            r.teamOrderYieldSide =
              Math.abs(targetMate.state.lateralOffset) > 0.6
                ? (targetMate.state.lateralOffset > 0 ? -1 : 1)
                : idNowCurv !== 0
                  ? (idNowCurv > 0 ? -1 : 1)
                  : 1;
          }
          const yieldLat = r.teamOrderYieldSide * Math.max(1.8, halfW - 1.55);
          if (this.isLaneClear(r, yieldLat, -8, 12, 2.1)) steerTargetLat = yieldLat;
          targetSpeed = Math.min(targetSpeed, Math.max(targetMate.state.speedMs - 2.5, r.state.speedMs * 0.965));
          isGentleTeamLift = true;
        }
      }
    }
    steerTargetLat = clamp(steerTargetLat, safeMinLat, safeMaxLat);

    // Gentle pack envelope strictly in EASY mode only — BALANCED & SIM run pure pro F1 pace!
    if (
      !r.isPlayer &&
      this.assistMode === 'EASY' &&
      this.sessionMode === 'RACE' &&
      this.raceStarted &&
      !this.player.state.retired &&
      !isInsidePitLane(this.player.state.pitState) &&
      this.player.state.speedMs > 8
    ) {
      const playerRefSpeed = Math.max(32, this.player.state.speedMs);
      const gapAheadSec = ((r.state.totalProgress - this.player.state.totalProgress) * lenM) / playerRefSpeed;
      if (gapAheadSec > 3.5) {
        const capMult = clamp(0.96 - (gapAheadSec - 3.5) * 0.04, 0.88, 0.96);
        targetSpeed = Math.min(targetSpeed, Math.max(42, this.player.state.speedMs * capMult));
      }
    }

    // Rare pro-driver kerb dip mistake (never deep gravel!) at circuit mistake zones
    if (!r.isPlayer && !noOvertakeFlag && r.brain === 'RACE_AND_DEFEND' && r.state.lap >= 2 && this.track.data.aiProfile?.mistakeZonesT) {
      if (Math.random() < r.errorRate * 0.0012 * dt) {
        r.errorTimerSec = 1.6;
        steerTargetLat = halfW + 0.4;
      }
    }
    if (r.brain === 'ERROR_RECOVERY') {
      targetSpeed *= 0.82;
      if (r.errorTimerSec < 0.9) steerTargetLat = 0;
    }

    // Pit strategy & undercut response + penalty-ordered team double-stack + occasional fake pit dummy (AI only)
    const pit = this.track.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    if (!r.isPlayer && r.state.pitState === 'ON_TRACK' && r.state.lap < this.totalLaps && this.sessionMode === 'RACE') {
      const wantWeatherPit =
        (this.weather === 'WET' && r.state.compound !== 'WET') ||
        (this.weather === 'DAMP' && r.state.compound !== 'INTER' && r.state.compound !== 'WET');
      const playerJustBoxed =
        this.player.state.pitState === 'FAST_LANE' ||
        this.player.state.pitState === 'BOX_TURN_IN' ||
        this.player.state.pitState === 'SERVICING';
      const coverUndercut = playerJustBoxed && Math.abs(r.state.totalProgress - this.player.state.totalProgress) * lenM < 180 && r.state.pitStopsDone === 0 && r.undercutAggression > 0.65;

      const wantTyrePit =
        r.state.puncture ||
        (r.state.tyreWear > (r.state.pitStopsDone === 0 ? 0.68 : 0.84) &&
          (r.state.pitStopsDone === 0 || this.totalLaps - r.state.lap >= 2));
      if (wantTyrePit || wantWeatherPit || coverUndercut) {
        let allowPit = true;
        if (!r.state.puncture) {
          const mate = this.racers.find((o) => o !== r && o.teamId === r.teamId && !o.state.retired);
          if (mate) {
            const prio = this.evaluateTeamPitPriority(r, mate);
            const rPen = this.getEffectivePitPenaltySec(r.state);
            const matePen = this.getEffectivePitPenaltySec(mate.state);
            if (prio === 'DEFER_FOR_MATE') {
              allowPit = false;
              if (rPen > matePen + 0.1) {
                const gapBehindM = (r.state.totalProgress - mate.state.totalProgress) * lenM;
                if (gapBehindM > 0 && gapBehindM < 65) {
                  doubleStackGentleLift = true;
                }
              }
            } else if (
              prio === 'FIRST' &&
              !mate.isPlayer &&
              mate.state.pitState === 'REQUESTED' &&
              !mate.state.puncture
            ) {
              const mateAheadM = (mate.state.totalProgress - r.state.totalProgress) * lenM;
              if (mateAheadM > -10 && mateAheadM < 90) {
                mate.state.pitState = 'ON_TRACK';
              }
            }
          }
        }
        if (allowPit) {
          r.state.nextCompound = this.weather === 'WET' ? 'WET' : this.weather === 'DAMP' ? 'INTER' : r.state.compound === 'SOFT' ? 'HARD' : 'MEDIUM';
          inp.togglePit = true;
          this.engineer.reportRivalPit(r.driverCode, 'BOXING', (r.state.totalProgress - this.player.state.totalProgress) * lenM / 65, nowMs);
        }
      } else if (!r.fakePitAnnounced && isInRangeT(r.state.t, wrapT(pit.entryT - 0.08), pit.entryT) && Math.random() < r.fakePitProb * 0.04 * dt) {
        r.fakePitAnnounced = true;
        this.engineer.reportRivalPit(r.driverCode, 'FAKE_PIT', 2.0, nowMs);
      }
    }

    if (r.state.pitState === 'REQUESTED' || r.state.pitState === 'ENTERING') {
      if (!r.isPlayer && r.state.pitState === 'REQUESTED' && !r.state.puncture) {
        const mate = this.racers.find((o) => o !== r && o.teamId === r.teamId && !o.state.retired);
        if (
          mate &&
          mate.state.pitState === 'REQUESTED' &&
          this.getEffectivePitPenaltySec(r.state) > this.getEffectivePitPenaltySec(mate.state) + 0.1
        ) {
          const gapBehindM = (r.state.totalProgress - mate.state.totalProgress) * lenM;
          if (gapBehindM > 0 && gapBehindM < 55) {
            doubleStackGentleLift = true;
          }
        }
      }
      const pitLimitMs = pit.speedLimitKmh / 3.6;
      const distToEntryLineM = forwardDeltaT(r.state.t, pit.entryLineT) * lenM;
      const approachStartT = wrapT(pit.entryT - 195 / lenM);
      if (isInRangeT(r.state.t, pit.entryT, pit.entryLineT)) {
        const entrySpanT = Math.max(1e-4, forwardDeltaT(pit.entryT, pit.entryLineT));
        const u = clamp(forwardDeltaT(pit.entryT, r.state.t) / entrySpanT, 0, 1);
        const su = u * u * (3 - 2 * u);
        if (pit.garagesTrackSide) {
          const entryStartLat = pitDir * (halfW - 1.05);
          const entryEndLat = pitDir * (halfW + 15.0);
          steerTargetLat = entryStartLat + (entryEndLat - entryStartLat) * su;
        } else if (pit.entryStyle === 'chicane') {
          const entryStartLat = pitDir * (halfW - 1.05);
          const entryEndLat = pitDir * (halfW + 3.8);
          steerTargetLat = entryStartLat + (entryEndLat - entryStartLat) * su + pitDir * 1.45 * Math.sin(u * Math.PI * 2);
        } else {
          const entryStartLat = pitDir * (halfW - 1.05);
          const entryEndLat = pitDir * (halfW + 3.8);
          steerTargetLat = entryStartLat + (entryEndLat - entryStartLat) * su;
        }
        const pitLaneBrakeV = Math.sqrt(pitLimitMs * pitLimitMs + 2 * 26.0 * Math.max(0, distToEntryLineM - 4.0));
        const entryCap =
          pit.entryStyle === 'chicane' || pit.garagesTrackSide
            ? Math.min(pitLaneBrakeV, Math.max(pitLimitMs * 1.15, 29))
            : pitLaneBrakeV;
        targetSpeed = Math.min(targetSpeed, Math.max(pitLimitMs * 0.99, entryCap));
      } else if (isInRangeT(r.state.t, approachStartT, pit.entryT)) {
        if (Math.abs(curvNow) < 0.036) {
          steerTargetLat = pitDir * (halfW - 1.05);
        }
        // Keep full racing speed on the main track; only brake if remaining distance to entryLineT physically requires it!
        const mainTrackBrakeV = Math.sqrt(pitLimitMs * pitLimitMs + 2 * 34.0 * Math.max(0, distToEntryLineM - 5.0));
        targetSpeed = Math.min(targetSpeed, mainTrackBrakeV);
      }
    }

    // Natural FIA Pit-Exit Acceleration & Blend-Line Merge (continuous with PIT_EXIT_DRIVE, full grip through curved exits!)
    let inPitExitMerge = false;
    let pitExitMergeBlendU = 1.0;
    let pitExitRefSlope: number | null = null;
    if (r.state.pitState === 'ON_TRACK' && r.state.pitExitMergeTimer > 0) {
      r.state.pitExitMergeTimer = Math.max(0, r.state.pitExitMergeTimer - dt);
      const exitMergeM = pit.exitMergeM ?? 165;
      const mergeStartT =
        pit.exitStyle === 'yas_marina_tunnel'
          ? wrapT(pit.exitLineT + (pit.tunnelLengthM ?? 185) / lenM)
          : pit.exitLineT;
      const exitDistM = forwardDeltaT(mergeStartT, r.state.t) * lenM;
      if (exitDistM >= 0 && exitDistM < exitMergeM) {
        const mergeU = exitDistM / exitMergeM;
        pitExitMergeBlendU = mergeU;
        const rejoinDir =
          pit.exitStyle === 'yas_marina_tunnel'
            ? (pit.exitRejoinSide ?? 'left') === 'right'
              ? 1
              : -1
            : pitDir;
        const startExitOff = pit.garagesTrackSide ? 3.85 : 3.95;
        if (mergeU < 0.54) {
          inPitExitMerge = true;
          const pu = mergeU / 0.54;
          const off = startExitOff + (2.85 - startExitOff) * pu;
          steerTargetLat = rejoinDir * (halfW + off);
          pitExitRefSlope = Math.atan((rejoinDir * (2.85 - startExitOff)) / Math.max(12, exitMergeM * 0.54));
          // Cap speed physically on curved pit exits & approaching corners (e.g., Monaco Sainte Devote, Montreal T1)
          const exitCurv = curvNow / Math.max(0.55, 1.0 - curvNow * r.state.lateralOffset);
          const aheadExitCurv = Math.max(Math.abs(exitCurv), Math.abs(curvAhead36) * 0.9);
          if (aheadExitCurv > 0.015) {
            targetSpeed = Math.min(targetSpeed, Math.sqrt(Math.max(8, 12.5 * gripRatio) / aheadExitCurv));
          }
        } else if (Math.abs(curvNow) > 0.020 || Math.abs(curvAhead36) > 0.022) {
          // Past the blend line and entering a real corner (e.g., Monaco Sainte Devote) — take racing line cleanly!
          r.state.pitExitMergeTimer = 0;
          inPitExitMerge = false;
        } else {
          inPitExitMerge = true;
          const bu = clamp((mergeU - 0.54) / 0.46, 0, 1);
          const sbu = bu * bu * (3 - 2 * bu);
          // Check oncoming main-track traffic before pulling onto racing line after blend line ends
          let oncomingOnMain = false;
          for (let i = 0; i < this.racers.length; i++) {
            const o = this.racers[i];
            if (o === r || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
            const dLong = deltaT(r.state.t, o.state.t) * lenM;
            if (dLong >= -30 && dLong <= 16 && Math.abs(o.state.lateralOffset - steerTargetLat) < 3.0) {
              oncomingOnMain = true;
              break;
            }
          }
          const exitLaneLat = rejoinDir * (halfW + 2.85 * (1 - sbu) - 1.55 * sbu);
          if (oncomingOnMain) {
            steerTargetLat = rejoinDir * (halfW - 1.55);
          } else {
            steerTargetLat = exitLaneLat + (steerTargetLat - exitLaneLat) * sbu;
          }
        }
        applyAlongsideSpace();
      } else {
        r.state.pitExitMergeTimer = 0;
      }
    }

    // Keep smoothedTargetLat synced in all pit-lane states so ON_TRACK handoff NEVER jumps!
    if (
      r.state.pitState === 'FAST_LANE' ||
      r.state.pitState === 'BOX_TURN_IN' ||
      r.state.pitState === 'SERVICING' ||
      r.state.pitState === 'BOX_RELEASE'
    ) {
      r.smoothedTargetLat = r.state.lateralOffset;
      if (r.state.pitState === 'FAST_LANE') {
        if (!this.physicsCtx.pitBoxOccupied && r.state.pitTurnInCountdownSec !== null && r.state.pitTurnInCountdownSec <= 0.14) {
          inp.steer = getPitBoxTurnDir(pit) * 0.85;
        } else {
          inp.steer = 0;
        }
        inp.throttle = this.physicsCtx.pitBoxOccupied ? 0 : 0.4;
        inp.brake = this.physicsCtx.pitBoxOccupied ? 0.5 : 0;
        return;
      }
      return;
    }
    if (r.state.pitState === 'PIT_EXIT_DRIVE') {
      r.smoothedTargetLat = r.state.lateralOffset;
      const fastExtra = getPitFastLaneExtra(pit);
      let targetExtra = fastExtra;
      let refSlope = 0;
      if (pit.garagesTrackSide) {
        const remExitM = forwardDeltaT(r.state.t, pit.exitLineT) * lenM;
        if (remExitM < 38.0) {
          const u = clamp(1.0 - remExitM / 38.0, 0, 1);
          const su = u * u * (3 - 2 * u);
          targetExtra = fastExtra * (1 - su) + 4.0 * su;
          const dLatDs = (pitDir * (4.0 - fastExtra) * 6 * u * (1 - u)) / 38.0;
          refSlope = Math.atan(dLatDs);
        }
      }
      const targetLat = pitDir * (halfW + targetExtra);
      const pitCurv = curvNow / Math.max(0.55, 1.0 - curvNow * r.state.lateralOffset);
      inp.steer = this.computeDampedBicycleSteer(
        r,
        dt,
        targetLat,
        pitCurv,
        refSlope,
        Math.max(0.85, gripRatio),
        8.0,
        3.2,
        Math.abs(pitCurv) < 0.012
      );
      const leadGap = this.physicsCtx.pitFastLaneLeadGapM;
      const pitLimitMs = pit.speedLimitKmh / 3.6;
      const pitCornerCap = Math.abs(pitCurv) > 0.025 ? Math.sqrt(11.5 / Math.abs(pitCurv)) : pitLimitMs;
      const leadCap =
        leadGap !== undefined && leadGap < 18
          ? leadGap < 7.5
            ? 0
            : Math.sqrt(2 * 9.0 * Math.max(0, leadGap - 7.5))
          : pitLimitMs;
      const effCap = Math.min(pitLimitMs, pitCornerCap, leadCap);
      const speedErr = effCap - r.state.speedMs;
      inp.throttle = speedErr > 0.2 ? clamp(0.45 + speedErr * 0.25, 0.45, 1.0) : clamp(0.45 + speedErr * 0.35, 0, 0.45);
      inp.brake = speedErr < -1.0 ? clamp((-speedErr - 1.0) * 0.38, 0, 0.72) : 0;
      return;
    }
    if (r.state.pitState === 'PIT_EXIT_TUNNEL') {
      r.smoothedTargetLat = r.state.lateralOffset;
      const tunnelLenM = pit.tunnelLengthM ?? 185;
      let drivenM = forwardDeltaT(pit.exitLineT, r.state.t) * lenM;
      if (drivenM > lenM * 0.5) drivenM = 0;
      const u = clamp(drivenM / tunnelLenM, 0, 1);
      const su = u * u * (3 - 2 * u);
      const rejoinDir = (pit.exitRejoinSide ?? 'left') === 'right' ? 1 : -1;
      const startLat = pitDir * (halfW + 4.15);
      const endLat = rejoinDir * (halfW + 4.15);
      const centerLat = startLat + (endLat - startLat) * su;
      const dLatDs = ((endLat - startLat) * 6 * u * (1 - u)) / tunnelLenM;
      const refSlope = clamp(Math.atan(dLatDs), -0.42, 0.42);
      const tunCurv = curvNow / Math.max(0.55, 1.0 - curvNow * r.state.lateralOffset);
      inp.steer = this.computeDampedBicycleSteer(
        r,
        dt,
        centerLat,
        tunCurv,
        refSlope,
        Math.max(0.85, gripRatio),
        8.5,
        3.4,
        false
      );
      // Smoothly ramp target exit speed from 40 m/s inside tunnel toward 50 m/s at tunnel mouth
      const tunnelTargetMs = 40.0 + 10.0 * su;
      const speedErr = tunnelTargetMs - r.state.speedMs;
      inp.throttle = clamp(0.55 + speedErr * 0.16, 0, 1.0);
      inp.brake = speedErr < -2.0 ? clamp((-speedErr - 2.0) * 0.25, 0, 0.50) : 0;
      return;
    }

    // Pit-entry guard: keep AI racing cars >= 0.35m inside pit-side white line so they never accidentally enter the pits!
    if (!r.isPlayer && r.state.pitState === 'ON_TRACK' && isInRangeT(r.state.t, wrapT(pit.entryT - 30 / lenM), pit.entryLineT)) {
      const safeInside = Math.max(1.2, halfW - 0.35);
      if (pitDir > 0) steerTargetLat = Math.min(steerTargetLat, safeInside);
      else steerTargetLat = Math.max(steerTargetLat, -safeInside);
    }

    // Smooth proportional curb-edge containment (ZERO mid-exit twitching!)
    const isPitting = r.state.pitState === 'REQUESTED' || r.state.pitState === 'ENTERING';
    const isPitCorridor = isPitting || inPitExitMerge;
    if (!isPitCorridor) {
      const edgeDist = halfW - Math.abs(r.state.lateralOffset);
      const latSign = r.state.lateralOffset >= 0 ? 1 : -1;
      const blockedByLeft = latSign > 0 && alongsideLeft !== null && r.state.lateralOffset - alongsideLeft.state.lateralOffset < 3.2;
      const blockedByRight = latSign < 0 && alongsideRight !== null && alongsideRight.state.lateralOffset - r.state.lateralOffset < 3.2;
      if (edgeDist < 0.88 && !blockedByLeft && !blockedByRight) {
        const outwardDrift =
          r.state.headingOffset * latSign > 0.012 ||
          r.state.lateralVel * latSign > 0.40 ||
          Math.abs(r.state.lateralOffset) > halfW + 0.05;
        if (outwardDrift) {
          const u = clamp((0.88 - edgeDist) / 0.90, 0, 1);
          const su = u * u * (3 - 2 * u);
          const pullIn = latSign > 0 ? Math.min(steerTargetLat, halfW - 1.15) : Math.max(steerTargetLat, -(halfW - 1.15));
          steerTargetLat = clamp(pullIn - latSign * 0.45 * su, safeMinLat, safeMaxLat);
          targetSpeed *= 1.0 - 0.08 * su;
        }
      }
      applyAlongsideSpace();
    }

    // Smooth lateral target slew on dead straights (strictly anti-weaving!), crisp tracking on corners & pit entry!
    const offSafeEdge =
      r.state.surface === 'gravel' ||
      r.state.surface === 'grass' ||
      r.state.surface === 'sand' ||
      r.state.lateralOffset < safeMinLat - 0.3 ||
      r.state.lateralOffset > safeMaxLat + 0.3;
    if (!isPitCorridor && offSafeEdge) {
      targetSpeed *= 0.94;
    }
    const isStraightLine = Math.abs(curvNow) < 0.008 && Math.abs(curvAhead36) < 0.008;
    if (
      isStraightLine &&
      !approachingCorner &&
      !inOrExitingCorner &&
      !isPitCorridor &&
      !underBlueFlag &&
      r.brain === 'RACE_AND_DEFEND' &&
      !r.defendActiveOnStraight &&
      r.passCommitLane === null &&
      r.towTargetId === null &&
      r.activeLine === 0 &&
      !offSafeEdge &&
      (r.straightLaneMoves >= 1 || hasPackTraffic)
    ) {
      // Hold straight lane cleanly in pack traffic / after a pass or tow rather than weaving toward racing line
      steerTargetLat = clamp(r.smoothedTargetLat, safeMinLat, safeMaxLat);
      applyAlongsideSpace();
      if (alongsideLeft || alongsideRight) {
        r.straightLaneMoves = Math.max(r.straightLaneMoves, 1);
      }
    }
    const straightDisciplined =
      this.sessionMode === 'RACE' || hasPackTraffic || r.defendActiveOnStraight || r.passCommitLane !== null;
    const sideBySideCorner =
      !isPitCorridor &&
      !isStraightLine &&
      (alongsideLeft !== null || alongsideRight !== null || (r.cornerCorridor !== undefined && r.cornerCorridor !== 'NONE'));
    const maxLatRate =
      sideBySideCorner
        ? 5.2
        : isPitCorridor || !isStraightLine || r.brain === 'HAZARD_REACT' || !straightDisciplined
          ? 24.0
          : alongsideLeft || alongsideRight
            ? 6.2
            : offSafeEdge
              ? 7.5
              : r.activeLine !== 0
                ? 5.4
                : 2.4;
    let minSmLat = isPitCorridor ? -(halfW + 5.2) : safeMinLat;
    let maxSmLat = isPitCorridor ? halfW + 5.2 : safeMaxLat;
    if (inPitExitMerge && pitExitMergeBlendU > 0.54) {
      const mbu = clamp((pitExitMergeBlendU - 0.54) / 0.46, 0, 1);
      minSmLat = -(halfW + 5.2) * (1 - mbu) + safeMinLat * mbu;
      maxSmLat = (halfW + 5.2) * (1 - mbu) + safeMaxLat * mbu;
    }
    if (!isPitCorridor && (r.state.lateralOffset < safeMinLat || r.state.lateralOffset > safeMaxLat)) {
      steerTargetLat = clamp(steerTargetLat, minSmLat, maxSmLat);
    }
    const latStep = clamp(steerTargetLat - r.smoothedTargetLat, -maxLatRate * dt, maxLatRate * dt);
    r.smoothedTargetLat = clamp(r.smoothedTargetLat + latStep, minSmLat, maxSmLat);

    // Parallel-curve curvature correction when shifted off the selected line (e.g., side-by-side racing!)
    const deltaLatFromSel = clamp(r.smoothedTargetLat - idNowLat, -4.0, 4.0);
    const effCurv = clamp(idealCurvLook / Math.max(0.55, 1.0 - idealCurvLook * deltaLatFromSel), -0.14, 0.14);
    const useSlope =
      pitExitRefSlope !== null
        ? pitExitRefSlope
        : !isPitting &&
            !underBlueFlag &&
            (r.brain === 'RACE_AND_DEFEND' || r.brain === 'PIT_STRATEGY') &&
            !r.defendActiveOnStraight &&
            r.passCommitLane === null &&
            r.towTargetId === null
          ? idNowSlope * clamp(1 - Math.abs(deltaLatFromSel) / 4.2, 0.25, 1.0)
          : 0;
    const stanleyGain = alongsideLeft || alongsideRight ? 5.2 : 4.1;
    const absSlipAngle = Math.abs(r.state.slipAngle);
    const maxSteerSlew =
      r.brain === 'HAZARD_REACT' || absSlipAngle > 0.14
        ? 999
        : sideBySideCorner
          ? 10.5
          : !isStraightLine && !inPitExitMerge
            ? 999
            : inPitExitMerge
              ? 7.5
              : alongsideLeft || alongsideRight
                ? 8.5
                : 4.5;
    inp.steer = this.computeDampedBicycleSteer(
      r,
      dt,
      r.smoothedTargetLat,
      effCurv,
      useSlope,
      gripRatio,
      maxSteerSlew,
      stanleyGain,
      isStraightLine && maxSteerSlew < 20
    );

    // True F1 stomp-then-trail-braking modulation (gentle coast/lift only for team orders!)
    const absSteer = Math.abs(inp.steer);
    if (absSlipAngle > 0.145 && r.state.speedMs > 12) {
      inp.throttle = 0;
      inp.brake = 0;
    } else if (isGentleTeamLift && r.state.speedMs > targetSpeed) {
      inp.throttle = 0.22;
      inp.brake = 0;
    } else if (r.state.speedMs > targetSpeed + 0.4) {
      const excess = r.state.speedMs - targetSpeed;
      if (!noOvertakeFlag && !emergencyCloseAhead && absSteer > 0.25 && excess <= 2.2) {
        inp.throttle = clamp(1.0 - (excess - 0.4) * 0.52, 0.0, 0.95);
        inp.brake = 0;
      } else {
        inp.throttle = 0;
        if (absSteer < 0.20) {
          inp.brake = excess > 0.55 ? clamp(0.68 + excess * 0.42, 0.72, 1.0) : clamp(excess * 0.72, 0.30, 1.0);
        } else {
          const maxTrail =
            emergencyCloseAhead || excess > 3.8
              ? 0.92
              : clamp(0.56 - 0.34 * ((absSteer - 0.20) / 0.70), 0.20, 0.56);
          inp.brake = Math.min(maxTrail, clamp(excess * 0.52, 0.16, 1.0));
        }
      }
    } else {
      const slipMod = absSlipAngle > 0.095 ? clamp((absSlipAngle - 0.095) * 8.5, 0, 0.60) : 0;
      let maxThrot = 1.0;
      if (doubleStackGentleLift && isStraightLine && !hasPackTraffic) {
        maxThrot = 0.95;
      }
      inp.throttle = clamp(maxThrot - slipMod, 0.40, maxThrot);
      inp.brake = 0;
    }

    // Smart & aggressive pro AI ERS strategy: launch deploy from 72 km/h + 2026 Super Clipping when low!
    const isQualiFlying = this.sessionMode === 'QUALIFYING' && r.qualiRunState === 'FLYING';
    const speedKmh = r.state.speedMs * 3.6;
    const aiChasingOt = r.state.overtakeEligible;
    if (!r.isPlayer) {
      const switchbackBoost =
        ((r.yieldSwitchbackTimerSec ?? 0) > 0 || (r.activeLine === 3 && Math.abs(curvNow) < 0.015)) &&
        r.state.ersCharge > 25;
      if (isQualiFlying && r.state.ersCharge > 2) r.state.ersSetting = 'DEPLOY';
      else if (switchbackBoost) r.state.ersSetting = 'DEPLOY';
      else if (r.state.ersCharge < 10) r.state.ersSetting = 'HARVEST';
      else if (!isQualiFlying && !aiChasingOt && r.defendHoldSec <= 0 && speedKmh > 290 && r.state.ersCharge < 72) r.state.ersSetting = 'HARVEST';
      else if (r.state.ersCharge > 32 || r.state.overtakeEligible || r.defendHoldSec > 0) r.state.ersSetting = 'DEPLOY';
      else r.state.ersSetting = 'BALANCED';
    }
    const straightAhead = Math.abs(curvAhead85) < 0.024;
    const aiLaunchDeploy = r.state.lap === 1 && distFromStart < 600 && speedKmh > 72 && r.state.ersCharge > 12;
    const aiQualiDeploy = isQualiFlying && speedKmh > 112 && speedKmh < 342 && r.state.ersCharge > 2 && Math.abs(idNowCurv) < 0.024;
    const aiCanDeployLead = !aiChasingOt && speedKmh > 112 && speedKmh < 330 && r.state.ersCharge > 8 && (straightAhead || r.state.ersCharge > 45);
    const aiCanDeployChase = aiChasingOt && speedKmh > 112 && speedKmh < 348 && r.state.ersCharge > 4;
    const aiCanDeployDefend = r.defendHoldSec > 0 && speedKmh > 112 && speedKmh < 332 && r.state.ersCharge > 6;
    inp.deploy =
      !r.isPlayer &&
      !noOvertakeFlag &&
      !isGentleTeamLift &&
      !doubleStackGentleLift &&
      inp.throttle > 0.78 &&
      (aiQualiDeploy ||
        (inp.throttle > 0.85 && Math.abs(idNowCurv) < 0.028 && (aiLaunchDeploy || aiCanDeployChase || aiCanDeployDefend || aiCanDeployLead)));
    inp.toggleDrs = r.state.drsAvailable && !r.state.drsActive && inp.brake < 0.05 && Math.abs(idNowCurv) < 0.018;
  }

  private emitStewardNotice(text: string, tone: 'nfa' | 'warn' | 'pen', durationSec = 4.6): void {
    this.stewardNotice = { text, tone };
    this.stewardNoticeTimerSec = Math.max(this.stewardNoticeTimerSec, durationSec);
  }

  private resolveCollisions(): void {
    const n = this.racers.length;
    const lenM = this.track.lengthMeters;
    for (let i = 0; i < n; i++) {
      const a = this.racers[i];
      if (a.qualiEliminated || isInsidePitLane(a.state.pitState) || a.state.ghostTimerSec > 0 || a.state.retired) continue;
      for (let j = i + 1; j < n; j++) {
        const b = this.racers[j];
        if (b.qualiEliminated || isInsidePitLane(b.state.pitState) || b.state.ghostTimerSec > 0 || b.state.retired) continue;
        const dLong = deltaT(a.state.t, b.state.t) * lenM;
        const absLong = Math.abs(dLong);
        if (absLong > 4.9) continue;
        const dLat = b.state.lateralOffset - a.state.lateralOffset;
        const absLat = Math.abs(dLat);
        if (absLat > 2.02) continue;

        // Capture pre-separation kinematics BEFORE applying push/impulse so steward rulings are exact!
        const preSpeedA = a.state.speedMs;
        const preSpeedB = b.state.speedMs;
        const preVLatA = a.state.vLat;
        const preVLatB = b.state.vLat;
        const preLatA = a.state.lateralOffset;
        const preLatB = b.state.lateralOffset;
        const preSlipA = a.state.slipAngle;
        const preSlipB = b.state.slipAngle;
        const preOffTrackA = a.state.offTrack;
        const preOffTrackB = b.state.offTrack;
        const preLongGA = a.state.longitudinalG;
        const preLongGB = b.state.longitudinalG;

        // Separate cleanly along the shallower overlap axis
        const penLat = 2.02 - absLat;
        const penLong = 4.9 - absLong;

        if (absLat < 1.15 && absLong > 2.6 && penLong < penLat * 1.35) {
          // Longitudinal rear-end impact -> trailing car breaks FW, leading car damages RW + diffuser!
          const dir = dLong >= 0 ? 1 : -1; // +1 means b is ahead of a
          const pushT = (penLong * 0.52) / lenM;
          a.state.t = wrapT(a.state.t - dir * pushT);
          b.state.t = wrapT(b.state.t + dir * pushT);
          const chaser = dir >= 0 ? a : b;
          const leader = dir >= 0 ? b : a;
          const closing = Math.max(0, dir >= 0 ? preSpeedA - preSpeedB : preSpeedB - preSpeedA);
          if (closing > 1.2) {
            const avg = (chaser.state.speedMs + leader.state.speedMs) * 0.5;
            chaser.state.speedMs = chaser.state.speedMs * 0.65 + avg * 0.35;
            leader.state.speedMs = leader.state.speedMs * 0.85 + avg * 0.15;
            chaser.state.vLong = chaser.state.inReverse ? -chaser.state.speedMs : chaser.state.speedMs;
            leader.state.vLong = leader.state.inReverse ? -leader.state.speedMs : leader.state.speedMs;
          }
          let dmg = 0;
          const canRearDmg =
            (chaser.state.contactDamageCooldownSec ?? 0) <= 0 &&
            (leader.state.contactDamageCooldownSec ?? 0) <= 0;
          if (canRearDmg && closing > 7.5) {
            chaser.state.contactDamageCooldownSec = 0.50;
            leader.state.contactDamageCooldownSec = 0.50;
            dmg = clamp((closing - 7.0) * 0.014, 0, 0.24);
            const sideRight = (dir >= 0 ? dLat : -dLat) >= 0;
            if (sideRight) chaser.state.frontWingDamageR = Math.min(1, chaser.state.frontWingDamageR + dmg);
            else chaser.state.frontWingDamageL = Math.min(1, chaser.state.frontWingDamageL + dmg);
            leader.state.rearWingDamage = Math.min(1, leader.state.rearWingDamage + dmg * 0.72);
            leader.state.floorDamage = Math.min(1, leader.state.floorDamage + dmg * 0.28);
            if (closing > 24) {
              const sec = this.getSectorForT(chaser.state.t);
              if (this.sessionMode === 'RACE' && closing > 32 && !a.isPlayer && !b.isPlayer && this.aiRetirementCount < 2 && !chaser.state.retired) {
                this.aiRetirementCount += 1;
                chaser.state.retired = true;
                chaser.state.retiredTimerSec = 0;
                chaser.state.retiredCleared = false;
                chaser.state.breakdownLabel = 'COLLISION DAMAGE';
                this.deploySafetyCar(sec, undefined, performance.now(), 'HEAVY_COLLISION');
                this.engineer.reportCarStopped?.(chaser.driverCode, chaser.state.breakdownLabel, performance.now(), sec);
              } else if (this.sessionMode === 'RACE' && !this.scActive && this.vscTimerSec <= 0) {
                this.deployVsc(sec, undefined, performance.now(), 'DEBRIS_SWEEP');
              } else {
                this.yellowTimerSec = Math.max(this.yellowTimerSec, 12);
              }
            }
          }
          if (closing > 3.5) {
            a.state.recentContactGraceSec = Math.max(a.state.recentContactGraceSec ?? 0, 2.2);
            b.state.recentContactGraceSec = Math.max(b.state.recentContactGraceSec ?? 0, 2.2);
          }
          this.evaluateCollisionIncident({
            kind: 'REAR',
            a,
            b,
            chaser,
            leader,
            dir,
            dLong,
            dLat,
            closing,
            closingLat: 0,
            dmg,
            puncture: false,
            aIntoB: 0,
            bIntoA: 0,
            preSpeedA,
            preSpeedB,
            preVLatA,
            preVLatB,
            preLatA,
            preLatB,
            preSlipA,
            preSlipB,
            preOffTrackA,
            preOffTrackB,
            preLongGA,
            preLongGB,
          });
        } else {
          // Lateral wheel-to-wheel rub -> guaranteed barrier-aware separation, momentum preserved, throttled damage!
          const dir = dLat >= 0 ? 1 : -1; // +1 means b is to the RIGHT of a
          const aIntoB = preVLatA * dir; // positive when a moves toward b
          const bIntoA = -preVLatB * dir; // positive when b moves toward a
          const closingLat = Math.max(0, aIntoB + bIntoA);

          const halfWCol = this.track.getHalfWidthAt(a.state.t);
          const roomA = halfWCol - a.state.lateralOffset * -dir;
          const roomB = halfWCol - b.state.lateralOffset * dir;
          let wA = 0.52;
          let wB = 0.52;
          if (roomA < 1.65 && roomB > 2.35) {
            wA = 0.16;
            wB = 0.88;
          } else if (roomB < 1.65 && roomA > 2.35) {
            wA = 0.88;
            wB = 0.16;
          } else {
            const posA = Math.max(0, aIntoB);
            const posB = Math.max(0, bIntoA);
            const tot = Math.max(0.5, posA + posB);
            const fracA = clamp(0.32 + 0.40 * (posA / tot), 0.32, 0.72);
            wA = fracA * 1.01;
            wB = (1 - fracA) * 1.01;
          }
          const pushA = penLat * wA * dir;
          const pushB = penLat * wB * dir;
          a.state.lateralOffset -= pushA;
          b.state.lateralOffset += pushB;

          // Wall-pinning deadlock prevention: clamp both cars inside barriers & transfer leftover overlap to unpinned car!
          const pitCol = this.track.data.pitLane;
          const pitDirCol = pitCol.side === 'right' ? 1 : -1;
          const wStartCol = wrapT(pitCol.entryLineT + 0.0022);
          const wEndCol = wrapT(pitCol.exitLineT + 0.0005);
          const clampLatFor = (car: GridRacer): number => {
            const bSide: -1 | 1 = car.state.lateralOffset >= 0 ? 1 : -1;
            const maxB = this.track.getBarrierHalfWidthAt(car.state.t, bSide) - 1.05;
            let lat = clamp(car.state.lateralOffset, -maxB, maxB);
            if (isInRangeT(car.state.t, wStartCol, wEndCol)) {
              const hw = this.track.getHalfWidthAt(car.state.t);
              const maxTrackLat = hw + 1.85 - 0.28 - 0.95;
              if ((car.state.pitState === 'ON_TRACK' || car.state.pitState === 'REQUESTED') && lat * pitDirCol > maxTrackLat) {
                lat = pitDirCol * maxTrackLat;
              }
            }
            return lat;
          };
          const clampedA = clampLatFor(a);
          const clampedB = clampLatFor(b);
          const lostA = Math.abs(clampedA - a.state.lateralOffset);
          const lostB = Math.abs(clampedB - b.state.lateralOffset);
          a.state.lateralOffset = clampedA;
          b.state.lateralOffset = clampedB;
          if (lostA > 0.01) b.state.lateralOffset += lostA * dir;
          if (lostB > 0.01) a.state.lateralOffset -= lostB * dir;
          a.state.lateralOffset = clampLatFor(a);
          b.state.lateralOffset = clampLatFor(b);

          // Final guaranteed separation (>= 2.04m) so cars can never lock into a multi-frame overlap!
          const curSep = Math.abs(b.state.lateralOffset - a.state.lateralOffset);
          if (curSep < 2.04) {
            const need = 2.06 - curSep;
            const tryB = b.state.lateralOffset + need * dir;
            b.state.lateralOffset = tryB;
            const bAfter = clampLatFor(b);
            const rem = Math.abs(bAfter - tryB);
            b.state.lateralOffset = bAfter;
            if (rem > 0.01) {
              a.state.lateralOffset = clampLatFor(a);
            }
          }

          // Proportional, gentle wheel-to-wheel separation + natural contact tire-scrub slide (preserves >= 94% momentum!)
          const sepKick = clamp(0.28 + closingLat * 0.14, 0.28, 1.35);
          if (dir > 0) {
            a.state.vLat = clamp(Math.min(a.state.vLat, -sepKick), -2.4, 2.4);
            b.state.vLat = clamp(Math.max(b.state.vLat, sepKick), -2.4, 2.4);
          } else {
            a.state.vLat = clamp(Math.max(a.state.vLat, sepKick), -2.4, 2.4);
            b.state.vLat = clamp(Math.min(b.state.vLat, -sepKick), -2.4, 2.4);
          }
          a.state.lateralVel = a.state.vLat;
          b.state.lateralVel = b.state.vLat;
          a.state.yawRate *= 0.55;
          b.state.yawRate *= 0.55;
          if (closingLat > 1.2) {
            a.state.contactScrubSec = Math.max(a.state.contactScrubSec ?? 0, 0.28);
            b.state.contactScrubSec = Math.max(b.state.contactScrubSec ?? 0, 0.28);
          }
          if (!a.state.inReverse && a.state.speedMs < preSpeedA * 0.94) {
            a.state.speedMs = preSpeedA * 0.94;
            a.state.vLong = a.state.speedMs;
          }
          if (!b.state.inReverse && b.state.speedMs < preSpeedB * 0.94) {
            b.state.speedMs = preSpeedB * 0.94;
            b.state.vLong = b.state.speedMs;
          }

          let dmg = 0;
          let puncture = false;
          const canDmg =
            (a.state.contactDamageCooldownSec ?? 0) <= 0 &&
            (b.state.contactDamageCooldownSec ?? 0) <= 0;
          if (canDmg && closingLat > 4.6) {
            a.state.contactDamageCooldownSec = 0.55;
            b.state.contactDamageCooldownSec = 0.55;
            dmg = clamp((closingLat - 4.2) * 0.012, 0, 0.12);
            if (dir >= 0) {
              a.state.sidepodDamageR = Math.min(1, a.state.sidepodDamageR + dmg);
              a.state.suspensionDamage[1] = Math.min(1, a.state.suspensionDamage[1] + dmg * 0.55);
              a.state.frontWingDamageR = Math.min(1, a.state.frontWingDamageR + dmg * 0.35);
              b.state.sidepodDamageL = Math.min(1, b.state.sidepodDamageL + dmg);
              b.state.suspensionDamage[0] = Math.min(1, b.state.suspensionDamage[0] + dmg * 0.55);
              b.state.frontWingDamageL = Math.min(1, b.state.frontWingDamageL + dmg * 0.35);
            } else {
              a.state.sidepodDamageL = Math.min(1, a.state.sidepodDamageL + dmg);
              a.state.suspensionDamage[0] = Math.min(1, a.state.suspensionDamage[0] + dmg * 0.55);
              a.state.frontWingDamageL = Math.min(1, a.state.frontWingDamageL + dmg * 0.35);
              b.state.sidepodDamageR = Math.min(1, b.state.sidepodDamageR + dmg);
              b.state.suspensionDamage[1] = Math.min(1, b.state.suspensionDamage[1] + dmg * 0.55);
              b.state.frontWingDamageR = Math.min(1, b.state.frontWingDamageR + dmg * 0.35);
            }
            if (closingLat > 12.5) {
              puncture = true;
              a.state.puncture = true;
            }
          }
          if (closingLat > 2.2) {
            a.state.recentContactGraceSec = Math.max(a.state.recentContactGraceSec ?? 0, 2.2);
            b.state.recentContactGraceSec = Math.max(b.state.recentContactGraceSec ?? 0, 2.2);
          }
          this.evaluateCollisionIncident({
            kind: 'LATERAL',
            a,
            b,
            chaser: a,
            leader: b,
            dir,
            dLong,
            dLat,
            closing: Math.abs(preSpeedA - preSpeedB),
            closingLat,
            dmg,
            puncture,
            aIntoB,
            bIntoA,
            preSpeedA,
            preSpeedB,
            preVLatA,
            preVLatB,
            preLatA,
            preLatB,
            preSlipA,
            preSlipB,
            preOffTrackA,
            preOffTrackB,
            preLongGA,
            preLongGB,
          });
        }
        // Keep cars strictly inside outer barriers and on their own side of the pit dividing wall!
        const pit = this.track.data.pitLane;
        const pitDir = pit.side === 'right' ? 1 : -1;
        const wallTStart = wrapT(pit.entryLineT + 0.0022);
        const wallTEnd = wrapT(pit.exitLineT + 0.0005);
        for (const car of [a, b]) {
          const bSide: -1 | 1 = car.state.lateralOffset >= 0 ? 1 : -1;
          const maxB = this.track.getBarrierHalfWidthAt(car.state.t, bSide) - 1.05;
          if (Math.abs(car.state.lateralOffset) > maxB) {
            car.state.lateralOffset = bSide * maxB;
          }
          if (isInRangeT(car.state.t, wallTStart, wallTEnd)) {
            const hw = this.track.getHalfWidthAt(car.state.t);
            const wallCenter = hw + 1.85;
            const maxTrackLat = wallCenter - 0.28 - 0.95;
            if ((car.state.pitState === 'ON_TRACK' || car.state.pitState === 'REQUESTED') && car.state.lateralOffset * pitDir > maxTrackLat) {
              car.state.lateralOffset = pitDir * maxTrackLat;
            }
          }
        }
        // Keep Euclidean world coordinates 100% consistent after car-to-car separation!
        syncWorldFromTrack(a.state, this.physicsCtx);
        syncWorldFromTrack(b.state, this.physicsCtx);
      }
    }
  }

  /**
   * 2026 FIA Formula 1 Driving Standards & Penalty Guidelines (v01) stewarding evaluator.
   * Replaces blanket auto-penalties with fair fault attribution, racing-incident leniency,
   * Lap 1 T1 pack allowances, 3-wide/wall caveats, inside/outside corner rights,
   * Black & White flag warnings with repeat escalation, and transparent HUD/radio verdicts.
   */
  private evaluateCollisionIncident(ev: {
    kind: 'REAR' | 'LATERAL';
    a: GridRacer;
    b: GridRacer;
    chaser: GridRacer;
    leader: GridRacer;
    dir: number;
    dLong: number;
    dLat: number;
    closing: number;
    closingLat: number;
    dmg: number;
    puncture: boolean;
    aIntoB: number;
    bIntoA: number;
    preSpeedA: number;
    preSpeedB: number;
    preVLatA: number;
    preVLatB: number;
    preLatA: number;
    preLatB: number;
    preSlipA: number;
    preSlipB: number;
    preOffTrackA: boolean;
    preOffTrackB: boolean;
    preLongGA: number;
    preLongGB: number;
  }): void {
    const { a, b } = ev;
    if (this.sessionMode !== 'RACE' || !this.raceStarted || Math.max(a.state.lap, b.state.lap) < 1) return;
    if ((a.state.collisionPenaltyCooldownSec ?? 0) > 0 && (b.state.collisionPenaltyCooldownSec ?? 0) > 0) return;

    const lenM = this.track.lengthMeters;
    const midT = a.state.t;
    const midLat = (ev.preLatA + ev.preLatB) * 0.5;
    const halfW = this.track.getHalfWidthAt(midT);
    this.track.sampleAt(midT, this.tmpSample);
    const curv = this.tmpSample.curv;

    let nearbyCars = 0;
    for (let k = 0; k < this.racers.length; k++) {
      const o = this.racers[k];
      if (o === a || o === b || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
      if (Math.abs(deltaT(midT, o.state.t) * lenM) < 12.0 && Math.abs(o.state.lateralOffset - midLat) < 5.5) {
        nearbyCars += 1;
      }
    }

    const isLap1T1 = Math.min(a.state.lap, b.state.lap) === 1 && midT < 0.14 && nearbyCars >= 1;
    const underCaution = this.flag === 'YELLOW' || this.flag === 'VSC' || this.flag === 'SC';
    const isWet = this.weather === 'WET' || this.weather === 'DAMP';
    const playerInvolved = a.isPlayer || b.isPlayer;

    // 2026 FIA Caveat #1 ("A car cannot simply disappear"): 3-wide sandwich or pinned against wall/edge
    const hasNoRoomToEscape = (car: GridRacer, carPreLat: number, moveSignTowardVictim: number): boolean => {
      const awaySign = -moveSignTowardVictim;
      if (carPreLat * awaySign > halfW - 1.25) return true;
      for (let k = 0; k < this.racers.length; k++) {
        const o = this.racers[k];
        if (o === a || o === b || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
        if (Math.abs(deltaT(car.state.t, o.state.t) * lenM) < 6.0) {
          const gapAway = (o.state.lateralOffset - carPreLat) * awaySign;
          if (gapAway >= 0.4 && gapAway <= 3.4) return true;
        }
      }
      return false;
    };

    const setBothCooldown = (sec: number): void => {
      a.state.collisionPenaltyCooldownSec = Math.max(a.state.collisionPenaltyCooldownSec ?? 0, sec);
      b.state.collisionPenaltyCooldownSec = Math.max(b.state.collisionPenaltyCooldownSec ?? 0, sec);
    };

    const issueNfa = (label: string, radioText?: string, cd = 3.5): void => {
      setBothCooldown(cd);
      if (playerInvolved) {
        this.emitStewardNotice(label, 'nfa', 4.0);
        if (radioText) {
          this.engineer.reportStewardDecision?.('NFA', radioText);
        }
      }
    };

    const issueWarning = (culprit: GridRacer, cd = 4.0): void => {
      culprit.state.stewardWarnings = (culprit.state.stewardWarnings ?? 0) + 1;
      culprit.state.collisionPenaltyCooldownSec = Math.max(culprit.state.collisionPenaltyCooldownSec ?? 0, cd);
      if (playerInvolved) {
        if (culprit.isPlayer) {
          this.blackWhiteTimerSec = 5.0;
          this.flag = 'BLACK_WHITE';
          this.emitStewardNotice('BLACK & WHITE FLAG — DRIVING STANDARDS WARNING', 'warn', 4.8);
          this.engineer.reportStewardDecision?.('WARNING', 'Black and white flag — warning for contact. Keep it clean.');
        } else {
          this.emitStewardNotice(`BLACK & WHITE FLAG — ${culprit.driverCode} WARNING`, 'warn', 4.0);
        }
      }
    };

    const issuePenalty = (culprit: GridRacer, pen: number, reason: string, isStopAndGo = false, cd = 6.0): void => {
      culprit.state.timePenaltySec += pen;
      if (isStopAndGo) culprit.state.stopAndGoPending = true;
      culprit.state.collisionPenaltyCooldownSec = Math.max(culprit.state.collisionPenaltyCooldownSec ?? 0, cd);
      if (playerInvolved) {
        const label = isStopAndGo ? `${pen}s STOP-AND-GO` : `${pen}s TIME PENALTY`;
        if (culprit.isPlayer) {
          this.emitStewardNotice(`${label} — ${reason}`, 'pen', 5.4);
          this.engineer.reportPenalty?.(pen, reason);
        } else {
          this.emitStewardNotice(`${label} — ${culprit.driverCode} (${reason})`, 'pen', 4.8);
        }
      }
    };

    if (ev.kind === 'REAR') {
      const { chaser, leader, closing, dmg } = ev;
      if (closing <= 9.0) {
        if (closing > 5.5 && playerInvolved) {
          issueNfa('NO FURTHER ACTION — RACING INCIDENT', undefined, 2.5);
        }
        return;
      }

      const leaderPreSpeed = leader === a ? ev.preSpeedA : ev.preSpeedB;
      const leaderPreVLat = leader === a ? ev.preVLatA : ev.preVLatB;
      const chaserPreLongG = chaser === a ? ev.preLongGA : ev.preLongGB;

      // Exonerate chaser when hitting a slow / broken-down hazard
      if (leaderPreSpeed < 22) {
        issueNfa('NO FURTHER ACTION — SLOW CAR AHEAD', 'Stewards noted the contact — slow car ahead, no further action.');
        return;
      }
      // Leader swerved abruptly across chaser's nose
      if (Math.abs(leaderPreVLat) > 3.2) {
        if (Math.abs(leaderPreVLat) > 5.5 && (leader.state.collisionPenaltyCooldownSec ?? 0) <= 0) {
          issuePenalty(leader, 10, 'DRIVING ERRATICALLY');
        } else {
          issueNfa('NO FURTHER ACTION — RACING INCIDENT', 'Stewards noted the contact — no further action, racing incident.');
        }
        return;
      }
      // Lap 1 / Turn 1 crowded pack accordion leniency
      if (isLap1T1 && closing < 17.5 && !underCaution) {
        issueNfa('NO FURTHER ACTION — LAP 1 INCIDENT', 'Lap one incident noted — no further action.');
        return;
      }

      if ((chaser.state.collisionPenaltyCooldownSec ?? 0) > 0) return;

      const isReckless = closing > 19.5 || (underCaution && closing > 14.0);
      if (isReckless) {
        issuePenalty(chaser, 10, 'RECKLESS COLLISION', true);
        return;
      }
      // 2026 FIA Caveat #3: mitigating hard braking / wet / minor consequence on 1st borderline offence
      const isBorderlineMitigated =
        closing <= 13.5 &&
        !underCaution &&
        (chaser.state.stewardWarnings ?? 0) === 0 &&
        (chaserPreLongG < -0.55 || isWet || dmg < 0.09);
      if (isBorderlineMitigated) {
        issueWarning(chaser);
        return;
      }
      // 2026 FIA Penalty Guidelines v01: 10s baseline; 5s in mitigating circumstances (first offence, <= 16.5 m/s)
      if (closing <= 16.5 && !underCaution && (chaser.state.stewardWarnings ?? 0) === 0) {
        issuePenalty(chaser, 5, 'CAUSING A COLLISION (MITIGATED)');
      } else {
        issuePenalty(chaser, 10, 'CAUSING A COLLISION');
      }
      return;
    }

    // --- LATERAL WHEEL-TO-WHEEL RULING (2026 FIA Points A, B & C) ---
    const { closingLat, dmg, puncture, aIntoB, bIntoA, dir } = ev;
    const pushedOffTrack = Math.abs(a.state.lateralOffset) > halfW + 0.50 || Math.abs(b.state.lateralOffset) > halfW + 0.50;
    if (closingLat < 3.8 && !(pushedOffTrack && closingLat >= 1.8)) {
      if (closingLat > 2.6 && dmg > 0.02 && playerInvolved) {
        issueNfa('NO FURTHER ACTION — RACING INCIDENT', undefined, 3.0);
      }
      return;
    }

    let culprit: GridRacer | null = null;
    let reason = 'CAUSING A COLLISION';

    // 1. Unsafe rejoin from off-track (Art. B1.8.6 & Point I)
    if (ev.preOffTrackA !== ev.preOffTrackB) {
      const rejoinIntoOther = ev.preOffTrackA ? aIntoB : bIntoA;
      if (rejoinIntoOther > 1.8) {
        culprit = ev.preOffTrackA ? a : b;
        reason = 'UNSAFE REJOIN';
      }
    }

    // 2. Point C: Chicanes / S-Bends detection (±25m opposite-sign curvature)
    this.track.sampleAt(wrapT(midT - 25 / lenM), this.tmpSample);
    const curvPrev = this.tmpSample.curv;
    this.track.sampleAt(wrapT(midT + 25 / lenM), this.tmpSample);
    const curvNext = this.tmpSample.curv;
    const isChicaneSecondElement = Math.abs(curv) > 0.012 && Math.abs(curvPrev) > 0.014 && curv * curvPrev < 0;
    const isChicaneFirstElement = Math.abs(curv) > 0.012 && Math.abs(curvNext) > 0.014 && curv * curvNext < 0;
    this.track.sampleAt(midT, this.tmpSample);

    // 3. Corner Right-to-the-Corner (2026 FIA Point A Inside & Point B Outside Rules)
    if (!culprit && Math.abs(curv) > 0.008) {
      const turnDir = curv > 0 ? 1 : -1; // +1 right turn (+lat is inside), -1 left turn (-lat is inside)
      const aIsInside = ev.preLatA * turnDir >= ev.preLatB * turnDir;
      const insideCar = aIsInside ? a : b;
      const outsideCar = aIsInside ? b : a;
      const insidePreSpeed = aIsInside ? ev.preSpeedA : ev.preSpeedB;
      const outsidePreSpeed = aIsInside ? ev.preSpeedB : ev.preSpeedA;
      const insidePreVLat = aIsInside ? ev.preVLatA : ev.preVLatB;
      const outsidePreVLat = aIsInside ? ev.preVLatB : ev.preVLatA;
      const insidePreSlip = aIsInside ? ev.preSlipA : ev.preSlipB;
      const outsidePreSlip = aIsInside ? ev.preSlipB : ev.preSlipA;

      const insideAheadBy = deltaT(outsideCar.state.t, insideCar.state.t) * lenM;
      const outsideAheadBy = -insideAheadBy;
      const outsideIntoInside = outsidePreVLat * turnDir;
      const insideIntoOutside = insidePreVLat * -turnDir;

      if (outsideAheadBy >= 0.0 && Math.abs(outsidePreSlip) < 0.14) {
        // Point B: Overtaking on the OUTSIDE — front axle AHEAD of front axle at apex & in control -> entitled to room!
        if (insideIntoOutside > 2.2 && insideIntoOutside > outsideIntoInside + 1.0) {
          culprit = insideCar;
          reason = 'FORCING A DRIVER OFF THE TRACK';
        } else if (outsideIntoInside > 3.2 && outsideIntoInside > insideIntoOutside + 1.2) {
          culprit = outsideCar;
        } else {
          issueNfa('NO FURTHER ACTION — RACING INCIDENT', 'Stewards noted the contact — no further action, racing incident.');
          return;
        }
      } else if (insideAheadBy >= -2.1 && Math.abs(insidePreSlip) < 0.14) {
        // Point A: Overtaking on the INSIDE — front axle at least alongside mirror prior to & at apex -> entitled to room!
        if (outsideIntoInside > 2.2 && outsideIntoInside > insideIntoOutside + 1.1) {
          culprit = outsideCar;
          reason = 'FORCING A DRIVER OFF THE TRACK';
        } else if (insideIntoOutside > 2.8 && insideIntoOutside > outsideIntoInside + 1.1 && Math.abs(insidePreSlip) > 0.12) {
          culprit = insideCar;
        } else {
          issueNfa('NO FURTHER ACTION — RACING INCIDENT', 'Stewards noted the contact — no further action, racing incident.');
          return;
        }
      } else if (insideAheadBy < -2.3) {
        // Late divebomb behind mirror — not entitled to room
        if (insideIntoOutside > 1.8 || Math.abs(insidePreSlip) > 0.14 || insidePreSpeed - outsidePreSpeed > 3.5) {
          culprit = insideCar;
        } else if (outsideIntoInside > 5.0) {
          culprit = outsideCar;
        } else {
          issueNfa('NO FURTHER ACTION — RACING INCIDENT', 'Stewards noted the contact — no further action, racing incident.');
          return;
        }
      } else if (isChicaneSecondElement && !isChicaneFirstElement && closingLat < 8.5 && !puncture) {
        // Point C: extra 50/50 leeway on the second element of a chicane / S-bend
        issueNfa('NO FURTHER ACTION — CHICANE INCIDENT', 'Stewards noted chicane contact — no further action, racing incident.');
        return;
      } else {
        // Mirror-to-mirror grey zone (-2.3 .. -2.1)
        if (outsideIntoInside - insideIntoOutside > 2.2) {
          culprit = outsideCar;
          reason = 'FORCING A DRIVER OFF THE TRACK';
        } else if (insideIntoOutside - outsideIntoInside > 2.2) {
          culprit = insideCar;
        } else {
          issueNfa('NO FURTHER ACTION — RACING INCIDENT', 'Stewards noted the contact — no further action, racing incident.');
          return;
        }
      }
    } else if (!culprit) {
      // 4. Straight-line lateral contact (strictly directed velocity TOWARD rival — never Math.abs!)
      if (aIntoB <= 0.4 && bIntoA >= 3.4) {
        culprit = b;
      } else if (bIntoA <= 0.4 && aIntoB >= 3.4) {
        culprit = a;
      } else if (Math.abs(aIntoB - bIntoA) < 1.8) {
        issueNfa('NO FURTHER ACTION — RACING INCIDENT', 'Stewards noted the contact — no further action, racing incident.');
        return;
      } else {
        culprit = aIntoB > bIntoA ? a : b;
      }
    }

    if (!culprit) {
      issueNfa('NO FURTHER ACTION — RACING INCIDENT', 'Stewards noted the contact — no further action, racing incident.');
      return;
    }

    // 2026 FIA Caveat #1 ("A car cannot simply disappear") — exempt sandwiched or wall-pinned driver
    const moveSign = culprit === a ? dir : -dir;
    const culpritPreLat = culprit === a ? ev.preLatA : ev.preLatB;
    if (reason !== 'UNSAFE REJOIN' && hasNoRoomToEscape(culprit, culpritPreLat, moveSign)) {
      issueNfa('NO FURTHER ACTION — RACING INCIDENT', 'Stewards noted the contact — nowhere to go, racing incident.');
      return;
    }
    // Lap 1 / Turn 1 crowded pack squeeze leniency
    if (isLap1T1 && closingLat < 9.5 && !puncture && !underCaution) {
      issueNfa('NO FURTHER ACTION — LAP 1 INCIDENT', 'Lap one incident noted — no further action.');
      return;
    }

    if ((culprit.state.collisionPenaltyCooldownSec ?? 0) > 0) return;

    const isReckless = closingLat >= 10.5 || dmg >= 0.20 || puncture || (underCaution && closingLat >= 6.5);
    if (isReckless) {
      issuePenalty(culprit, 10, 'RECKLESS COLLISION', true);
      return;
    }
    if (
      reason !== 'UNSAFE REJOIN' &&
      closingLat < 7.2 &&
      dmg < 0.12 &&
      !underCaution &&
      (culprit.state.stewardWarnings ?? 0) === 0
    ) {
      issueWarning(culprit);
      return;
    }
    if (reason === 'UNSAFE REJOIN') {
      issuePenalty(culprit, closingLat >= 7.5 ? 10 : 5, 'UNSAFE REJOIN');
      return;
    }
    issuePenalty(culprit, 10, reason);
  }

  public getStandings(): GridRacer[] {
    if (this.sessionMode === 'PRACTICE' || this.sessionMode === 'QUALIFYING') {
      return [...this.racers].sort((a, b) => {
        if (this.sessionMode === 'QUALIFYING') {
          if (a.qualiLockedPos !== null && b.qualiLockedPos !== null) {
            return a.qualiLockedPos - b.qualiLockedPos;
          }
          if (a.qualiEliminated !== b.qualiEliminated) return a.qualiEliminated ? 1 : -1;
          if (a.qualiEliminated && b.qualiEliminated) {
            return (a.qualiLockedPos ?? 99) - (b.qualiLockedPos ?? 99);
          }
        }
        const ta = a.state.bestLapSec;
        const tb = b.state.bestLapSec;
        if (ta !== null && tb !== null) return ta - tb;
        if (ta !== null) return -1;
        if (tb !== null) return 1;
        if (a.state.retired !== b.state.retired) return a.state.retired ? 1 : -1;
        return b.state.totalProgress - a.state.totalProgress;
      });
    }
    const lenM = this.track.lengthMeters;
    const avgRaceSpeedMs = 58;
    return [...this.racers].sort((a, b) => {
      if (a.state.retired !== b.state.retired) return a.state.retired ? 1 : -1;
      const penSecA = a.state.timePenaltySec + (a.state.stopAndGoPending ? 20 : 0);
      const penSecB = b.state.timePenaltySec + (b.state.stopAndGoPending ? 20 : 0);
      const penA = this.raceFinished ? (penSecA * avgRaceSpeedMs) / lenM : 0;
      const penB = this.raceFinished ? (penSecB * avgRaceSpeedMs) / lenM : 0;
      return (b.state.totalProgress - penB) - (a.state.totalProgress - penA);
    });
  }

  public getPlayerPosition(): number {
    const standings = this.getStandings();
    return Math.max(1, standings.indexOf(this.player) + 1);
  }

  public getIntervalAheadSec(): number | null {
    const standings = this.getStandings();
    const idx = standings.indexOf(this.player);
    if (idx <= 0) return null;
    if (this.sessionMode === 'PRACTICE' || this.sessionMode === 'QUALIFYING') {
      const leaderBest = standings[0].state.bestLapSec;
      const pBest = this.player.state.bestLapSec;
      if (leaderBest !== null && pBest !== null) {
        return Math.max(0, pBest - leaderBest);
      }
      return null;
    }
    const ahead = standings[idx - 1];
    const distM = (ahead.state.totalProgress - this.player.state.totalProgress) * this.track.lengthMeters;
    const refSpeed = Math.max(30, this.player.state.speedMs);
    return Math.max(0, distM / refSpeed);
  }

  public getTimingTower(): TimingTowerEntry[] {
    const standings = this.getStandings();
    const pIdx = standings.indexOf(this.player);
    const keepIdx = new Set<number>();
    const protectedIdx = new Set<number>();
    const topCount = this.sessionMode === 'QUALIFYING' && this.qualiCutPosition !== null ? 4 : 5;
    if (pIdx < 5) {
      for (let i = 0; i < Math.min(8, standings.length); i++) keepIdx.add(i);
    } else {
      for (let i = 0; i < Math.min(topCount, standings.length); i++) keepIdx.add(i);
      for (let i = Math.max(0, pIdx - 1); i <= Math.min(standings.length - 1, pIdx + 1); i++) {
        keepIdx.add(i);
        if (i === pIdx) protectedIdx.add(i);
      }
    }
    if (this.sessionMode === 'QUALIFYING' && this.qualiCutPosition !== null) {
      const cutIdx = this.qualiCutPosition - 1;
      if (cutIdx >= 0 && cutIdx < standings.length) {
        keepIdx.add(cutIdx);
        protectedIdx.add(cutIdx);
      }
      if (cutIdx + 1 < standings.length) {
        keepIdx.add(cutIdx + 1);
        protectedIdx.add(cutIdx + 1);
      }
    }
    let sortedIndices = Array.from(keepIdx).sort((a, b) => a - b);
    while (sortedIndices.length > 8) {
      const dropPos = sortedIndices.findIndex((idx) => !protectedIdx.has(idx) && idx > 0);
      if (dropPos < 0) {
        sortedIndices.pop();
      } else {
        sortedIndices.splice(dropPos, 1);
      }
    }
    const leaderBest = standings[0]?.state.bestLapSec ?? null;
    const leaderProg = standings[0]?.state.totalProgress ?? 0;
    const lenM = this.track.lengthMeters;

    return sortedIndices.map((idx) => {
      const r = standings[idx];
      let gapSec: number | null = null;
      if (idx > 0) {
        if (this.sessionMode === 'PRACTICE' || this.sessionMode === 'QUALIFYING') {
          const lap = r.qualiEliminated ? (r.qualiLockedBestLapSec ?? r.state.bestLapSec) : r.state.bestLapSec;
          if (leaderBest !== null && lap !== null) {
            gapSec = Math.max(0, lap - leaderBest);
          }
        } else {
          const distM = Math.max(0, (leaderProg - r.state.totalProgress) * lenM);
          gapSec = distM / Math.max(42, this.avgLapSpeedMs);
        }
      }
      const pos = this.sessionMode === 'QUALIFYING' && r.qualiLockedPos ? r.qualiLockedPos : idx + 1;
      return {
        pos,
        code: r.driverCode,
        teamHex: r.badgeHex,
        isPlayer: r.isPlayer,
        compound: r.state.compound,
        bestLapSec: r.qualiEliminated ? (r.qualiLockedBestLapSec ?? r.state.bestLapSec) : r.state.bestLapSec,
        gapSec,
        inPit: r.state.pitState !== 'ON_TRACK' && r.state.pitState !== 'REQUESTED',
        outLap: r.state.bestLapSec === null && !r.state.retired && !r.qualiEliminated,
        retired: r.state.retired,
        eliminated: r.qualiEliminated,
        inDangerZone:
          this.sessionMode === 'QUALIFYING' &&
          this.qualiCutPosition !== null &&
          !r.qualiEliminated &&
          idx + 1 > this.qualiCutPosition,
      };
    });
  }

  public getQualifyingGrid(): QualifyingGridSlot[] {
    const sorted = [...this.racers].sort((a, b) => {
      if (a.qualiLockedPos !== null && b.qualiLockedPos !== null) {
        return a.qualiLockedPos - b.qualiLockedPos;
      }
      if (a.qualiLockedPos !== null) return -1;
      if (b.qualiLockedPos !== null) return 1;
      const ta = a.bestQualiLapSec ?? a.state.bestLapSec ?? (this.baseEstLapSec + (1 - a.paceMult) * 14);
      const tb = b.bestQualiLapSec ?? b.state.bestLapSec ?? (this.baseEstLapSec + (1 - b.paceMult) * 14);
      return ta - tb;
    });
    return sorted.map((r, i) => ({
      position: r.qualiLockedPos ?? i + 1,
      driverId: r.driverId,
      driverCode: r.driverCode,
      teamShortName: r.teamShortName,
      bestLapSec: r.qualiLockedBestLapSec ?? r.bestQualiLapSec ?? r.state.bestLapSec ?? (this.baseEstLapSec + i * 0.14),
    }));
  }

  public getStartLightsHud(): { phase: 'COUNTDOWN' | 'HOLD_CLUTCH' | 'GO' | 'HIDDEN'; redLit: number; launchText?: string | null } {
    if (this.sessionMode !== 'RACE') return { phase: 'HIDDEN', redLit: 0, launchText: null };
    if (!this.raceStarted) {
      return {
        phase: 'COUNTDOWN',
        redLit: this.lightsLit,
        launchText: this.jumpStartPenalty ? 'FALSE START — +5s PENALTY' : null,
      };
    }
    if (this.launchPhase === 'HOLD_CLUTCH') {
      return {
        phase: 'HOLD_CLUTCH',
        redLit: 0,
        launchText: 'RELEASE [SHIFT] + [W] NOW!',
      };
    }
    if (this.greenLightTimerSec > 0 || this.launchBannerTimerSec > 0) {
      let launchText: string | null = null;
      if (this.jumpStartPenalty || this.launchQuality === 'JUMP') {
        launchText = 'FALSE START — +5s PENALTY';
      } else if (this.playerReactionSec !== null) {
        const s = this.playerReactionSec.toFixed(2);
        if (this.launchQuality === 'OPTIMAL') launchText = `OPTIMAL CLUTCH · ${s}s`;
        else if (this.launchQuality === 'GOOD') launchText = `GOOD LAUNCH · ${s}s`;
        else if (this.launchQuality === 'WHEELSPIN') launchText = `WHEELSPIN · ${s}s`;
        else if (this.launchQuality === 'BOGGED') launchText = 'BOGGED — HOLD [SHIFT] NEXT START';
        else launchText = `REACTION · ${s}s`;
      }
      return { phase: 'GO', redLit: 0, launchText };
    }
    return { phase: 'HIDDEN', redLit: 0, launchText: null };
  }

  public getTrackData(): TrackData2026 {
    return this.track.data;
  }
}
