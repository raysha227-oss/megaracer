import type { AiDifficulty, AssistMode, RaceFlag, SectorStatus, SessionMode, TimingTowerEntry, WeatherState } from '../hud/hudTypes';
import type { CarState, DriverInput, PitState, TeamPerfTraits } from '../physics/types';
import { createInitialCarState } from '../physics/types';
import { stepCarPhysics, syncWorldFromTrack, isOnPitRoadSurface, clamp, getPitFastLaneExtra, getPitBoxTurnDir, type TrackPhysicsContext } from '../physics/f1Physics';
import { deltaT, forwardDeltaT, getTeamGarageFrac, isInRangeT, wrapT, type FrenetSample, type TrackData2026, type TrackRuntime2026 } from '../track/trackRuntime2026';
import { driverFullName, type RaceEngineer } from '../radio/raceEngineer';
import type { QualifyingGridSlot } from '../hub/SessionHub';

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
  qualiEliminated: boolean;
  qualiEliminatedIn: 'Q1' | 'Q2' | null;
  qualiLockedPos: number | null;
  qualiLockedBestLapSec: number | null;
  teamOrderYieldTimerSec?: number;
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
  public lightsOutAtSec = 3.25;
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
  private readonly tmpIdeal = { lat: 0, curv: 0, slope: 0, speed: 60 };
  private readonly tmpBounds = { minLat: -4.0, maxLat: 4.0 };
  public qualiPhase: 'Q1' | 'Q2' | 'Q3' = 'Q1';
  public qualiCutPosition: number | null = null;
  public qualiStageComplete = false;
  public qualiPlayerEliminated = false;
  public qualiStageSummary: QualiStageSummary | null = null;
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

    // Seed realistic weather: Practice & Qualifying are always DRY; Races have realistic rain probability
    const id = opts.track.data.id;
    const isChangeable = id === 'spa' || id === 'silverstone' || id === 'interlagos' || id === 'suzuka' || id === 'sepang';
    if (opts.sessionMode !== 'RACE') {
      this.targetWeather = 'DRY';
      this.weatherShiftLap = 999;
    } else if (isChangeable) {
      const r = Math.random();
      this.targetWeather = r < 0.06 ? 'WET' : r < 0.18 ? 'DAMP' : 'DRY';
      this.weatherShiftLap = Math.max(2, Math.floor(opts.totalLaps * 0.45));
    } else {
      this.targetWeather = Math.random() < 0.06 ? 'DAMP' : 'DRY';
      this.weatherShiftLap = Math.max(2, Math.floor(opts.totalLaps * 0.6));
    }

    this.physicsCtx = {
      lengthMeters: opts.track.lengthMeters,
      widthMeters: opts.track.widthMeters,
      getHalfWidthAt: (t) => opts.track.getHalfWidthAt(t),
      getBarrierHalfWidthAt: (t, side) => opts.track.getBarrierHalfWidthAt(t, side),
      sampleAt: (t, out) => opts.track.sampleAt(t, out),
      projectWorldToTrack: (wx, wz, ht, out, outP) => opts.track.projectWorldToTrack(wx, wz, ht, out, outP),
      pitLane: opts.track.data.pitLane,
      weather: 'DRY',
      weatherGripMult: 1.0,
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
            compound: isPlayer || opts.sessionMode === 'QUALIFYING' ? 'SOFT' : (drv.number % 2 === 0 ? 'SOFT' : 'MEDIUM'),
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
        this.qualiPhase = 'Q1';
        this.qualiCutPosition = 16;
      }
      this.setupNonRaceGrid(true);
    }

    // Put Race into clean 5-red-light start sequence with randomized F1 hold; Practice/Quali go green immediately
    if (opts.sessionMode === 'RACE') {
      this.raceStarted = false;
      this.lightsTimerSec = 0;
      this.lightsOutAtSec = 2.65 + Math.random() * 1.45;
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
    let mn = -1.0;
    let mx = 1.0;
    for (const s of [-1, 1] as const) {
      const bSide = this.track.getBarrierHalfWidthAt ? this.track.getBarrierHalfWidthAt(wt, s) : hw + 4.0;
      const wallSafe = Math.max(0.8, bSide - 1.48);
      const surfEdge = this.track.getSurfaceAt(wt, s * (hw + 0.18));
      const surfOuter = this.track.getSurfaceAt(wt, s * (hw + 0.55));
      const surfFar = this.track.getSurfaceAt(wt, s * (hw + 0.92));
      let bound: number;
      if (bSide - hw < 2.4 || hw < 5.2) {
        bound = Math.min(hw - 1.28, wallSafe);
      } else if (
        (surfEdge === 'kerb' || surfEdge === 'painted') &&
        (surfOuter === 'kerb' || surfOuter === 'painted') &&
        (surfFar === 'kerb' || surfFar === 'painted')
      ) {
        bound = Math.min(hw - 0.65, wallSafe);
      } else if (surfEdge === 'kerb' || surfEdge === 'painted') {
        bound = Math.min(hw - 0.95, wallSafe);
      } else {
        bound = Math.min(hw - 1.38, wallSafe);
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
      wLenM[i] = 0.000015 + (smC > 0.030 ? 0.0022 * clamp((smC - 0.030) / 0.018, 0, 1) : 0);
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
    ];
    const step = 6000 * Math.pow(ds0 / 10, 4);

    for (let it = 0; it < 200; it++) {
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
    const calcChordCurv = (i: number, sp: number): number => {
      const a = (i - sp + N) % N;
      const b = (i + sp) % N;
      const v1x = px[i] - px[a];
      const v1z = pz[i] - pz[a];
      const v2x = px[b] - px[i];
      const v2z = pz[b] - pz[i];
      const l1 = Math.max(0.5, Math.hypot(v1x, v1z));
      const l2 = Math.max(0.5, Math.hypot(v2x, v2z));
      const t1x = v1x / l1;
      const t1z = v1z / l1;
      const t2x = v2x / l2;
      const t2z = v2z / l2;
      return ((t2x - t1x) * (-t1z) + (t2z - t1z) * t1x) / (0.5 * (l1 + l2));
    };
    for (let i = 0; i < N; i++) {
      const nxt = (i + 1) % N;
      ds[i] = Math.max(0.5, Math.hypot(px[nxt] - px[i], pz[nxt] - pz[i]));
      const kw = calcChordCurv(i, spanWide);
      const km = calcChordCurv(i, spanMed);
      const kt = calcChordCurv(i, spanTight);
      const absTrkC = Math.abs(trkCurvN[i]);
      const blend = clamp(Math.max((Math.abs(km) - 0.018) / 0.014, (absTrkC - 0.044) / 0.012), 0, 1);
      rawCurv[i] = kw * (1 - blend) + kt * blend;
    }
    for (let i = 0; i < N; i++) {
      const cSm = 0.25 * rawCurv[(i - 1 + N) % N] + 0.5 * rawCurv[i] + 0.25 * rawCurv[(i + 1) % N];
      this.idealCurv[i] = clamp(cSm, -0.14, 0.14);
      const m2 = (i - 2 + N) % N;
      const p2 = (i + 2) % N;
      const dpx = px[p2] - px[m2];
      const dpz = pz[p2] - pz[m2];
      this.idealSlopeRad[i] = clamp(Math.atan2(dpx * rxArr[i] + dpz * rzArr[i], dpx * txArr[i] + dpz * tzArr[i]), -0.28, 0.28);
    }

    const spanChicane = Math.max(2, Math.round(35.0 / dsNom));
    const chicaneGuard = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const c0 = trkCurvN[i];
      if (Math.abs(c0) <= 0.046) continue;
      for (let d = 1; d <= spanChicane; d++) {
        const j = (i + d) % N;
        const c1 = trkCurvN[j];
        if (c0 * c1 < 0 && Math.abs(c1) > 0.046) {
          for (let k = 0; k <= d; k++) chicaneGuard[(i + k) % N] = 1;
          break;
        }
      }
    }

    // 2-Pass Forward-Backward Optimal Velocity Profile matching f1Physics.ts 1.00G baseline (zero double-counting!)
    const v = new Float64Array(N);
    const envG = 1.00;
    const m = 18.4;
    for (let i = 0; i < N; i++) {
      let absC = Math.abs(this.idealCurv[i]);
      const nxtC = this.idealCurv[(i + spanTight) % N];
      if (this.idealCurv[i] * nxtC < 0 && absC > 0.025 && Math.abs(nxtC) > 0.025) {
        absC = Math.max(absC, absC * 1.15);
      }
      if (chicaneGuard[i]) {
        absC = Math.max(absC, Math.abs(rawCurv[i]) * 1.15, 0.030);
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
            ? -Math.sin(bank[i]) * 9.81 * Math.sign(this.idealCurv[i])
            : 0;
        vc = clamp(Math.sqrt(Math.max(4, fCap + rCap + bankHelp) / absC), 10, 99);
      }
      if (vc >= 83.0 && absC <= 0.022) {
        v[i] = 99;
      } else {
        const hwHere = this.track.getHalfWidthAt(i / N);
        const margin =
          hwHere < 5.2 && absC > 0.022
            ? 0.85
            : absC > 0.038
              ? 0.92
              : absC > 0.024
                ? 0.96
                : 0.995;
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
    let optLapSec = 0;
    for (let i = 0; i < N; i++) {
      this.idealSpeedBase[i] = v[i];
      optLapSec += ds[i] / Math.max(5, vEst[i]);
    }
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

  private getQualiStageEvolution(phase: 'Q1' | 'Q2' | 'Q3' = this.qualiPhase): number {
    return phase === 'Q1' ? 1.0 : phase === 'Q2' ? 0.994 : 0.988;
  }

  private computeSimulatedQualiLap(r: GridRacer, phase: 'Q1' | 'Q2' | 'Q3'): number {
    const stageEvo = this.getQualiStageEvolution(phase);
    const paceFactor = r.paceMult * (0.55 * r.state.teamPerf.highSpeedCorner + 0.45 * r.state.teamPerf.straightLine);
    return this.baseEstLapSec * stageEvo * (1.03 - (paceFactor - 0.90) * 0.14) + Math.random() * 0.35;
  }

  private setupNonRaceGrid(seedBankers: boolean): void {
    const lenM = this.track.lengthMeters;
    const isQuali = this.sessionMode === 'QUALIFYING';
    const aiList = this.racers.filter((r) => !r.isPlayer && !r.qualiEliminated);
    const numAi = Math.max(1, aiList.length);
    const isQualiOutStart = isQuali && this.totalLaps >= 3;
    const spanStart = isQuali ? 0.06 : 0.055;
    const spanLen = isQuali ? 0.88 : 0.865;

    for (let aiIdx = 0; aiIdx < aiList.length; aiIdx++) {
      const r = aiList[aiIdx];
      let startT: number;
      if (isQualiOutStart) {
        const half = Math.ceil(numAi / 2);
        startT = aiIdx < half
          ? 0.06 + (aiIdx / Math.max(1, half)) * 0.36
          : 0.62 + ((aiIdx - half) / Math.max(1, numAi - half)) * 0.32;
      } else {
        startT = wrapT(spanStart + (aiIdx / numAi) * spanLen);
      }
      let maxAbsC = 0;
      for (const dm of [0, 25, 50, 75]) {
        this.track.sampleAt(wrapT(startT + dm / lenM), this.tmpSample);
        maxAbsC = Math.max(maxAbsC, Math.abs(this.tmpSample.curv));
      }
      const safeCorner =
        maxAbsC > 0.0022 ? Math.sqrt((17.8 * 0.85) / Math.max(0.001, maxAbsC)) * 0.65 : 54;
      const startSpeedMs = clamp(safeCorner, 18, 54);
      r.state.t = startT;
      r.state.lateralOffset = 0;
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

    // Player starts last 1/2 of the circuit on Qualifying Lap 1 OUT_LAP (recharge to 100% before flying lap!)
    const p = this.player;
    if (isQualiOutStart) {
      p.state.t = 0.52;
      p.state.totalProgress = 0.52;
    } else {
      const pBackM = isQuali ? 155 : 145;
      p.state.t = wrapT(1.0 - pBackM / lenM);
      p.state.totalProgress = -pBackM / lenM;
    }
    p.state.lateralOffset = 0;
    p.smoothedTargetLat = 0;
    p.preferredLane = 0;
    p.state.lap = 1;
    p.state.speedMs = isQuali ? 45 : 38;
    p.state.vLong = p.state.speedMs;
    p.state.lapTimeSec = 0;
    p.state.sectorStartSec = 0;
    p.state.currentSectorIdx = 0;
    p.state.lapInvalidated = false;
    p.state.sectorTimesSec = [null, null, null];
    p.state.tyreWear = 0;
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
    p.qualiRunState = isQualiOutStart ? 'OUT_LAP' : 'FLYING';
    if (isQuali) {
      p.state.compound = 'SOFT';
      p.state.compoundGrip = 1.06;
    }
    syncWorldFromTrack(p.state, this.physicsCtx);
  }

  private completeQualiStage(_nowMs: number): void {
    if (this.sessionMode !== 'QUALIFYING') return;
    const active = this.racers.filter((r) => !r.qualiEliminated);
    for (const r of active) {
      if (!r.isPlayer && r.state.bestLapSec === null) {
        const simTime = this.computeSimulatedQualiLap(r, this.qualiPhase);
        r.state.bestLapSec = simTime;
        if (r.bestQualiLapSec === null || simTime < r.bestQualiLapSec) {
          r.bestQualiLapSec = simTime;
        }
      }
    }
    active.sort((a, b) => {
      const ta = a.state.bestLapSec;
      const tb = b.state.bestLapSec;
      if (ta !== null && tb !== null) return ta - tb;
      if (ta !== null) return -1;
      if (tb !== null) return 1;
      return b.paceMult - a.paceMult;
    });

    const phase = this.qualiPhase;
    const playerPos = active.indexOf(this.player) + 1;
    const cutCount = phase === 'Q1' ? 16 : phase === 'Q2' ? 10 : active.length;
    const eliminatedCodes: string[] = [];

    if (phase === 'Q1' || phase === 'Q2') {
      for (let i = cutCount; i < active.length; i++) {
        const r = active[i];
        r.qualiEliminated = true;
        r.qualiEliminatedIn = phase;
        r.qualiLockedPos = i + 1;
        r.qualiLockedBestLapSec = r.state.bestLapSec;
        r.state.retiredCleared = true;
        eliminatedCodes.push(r.driverCode);
      }
      const playerAdvanced = playerPos <= cutCount;
      const nextPhase = phase === 'Q1' ? 'Q2' : 'Q3';
      this.qualiStageSummary = {
        completedPhase: phase,
        nextPhase: playerAdvanced ? nextPhase : null,
        playerPos,
        playerBestLapSec: this.player.state.bestLapSec,
        playerAdvanced,
        eliminatedCodes,
        standings: this.getStandings().map((r, idx) => ({
          pos: r.qualiLockedPos ?? idx + 1,
          code: r.driverCode,
          name: r.driverName,
          team: r.teamShortName,
          teamHex: r.badgeHex,
          bestLap: r.qualiEliminated ? (r.qualiLockedBestLapSec ?? r.state.bestLapSec) : r.state.bestLapSec,
          eliminated: r.qualiEliminated,
          eliminatedIn: r.qualiEliminatedIn,
          isPlayer: r.isPlayer,
        })),
      };

      if (playerAdvanced) {
        this.qualiStageComplete = true;
      } else {
        // Player knocked out in Q1/Q2 -> simulate remaining AI stages so full 22-car grid is locked!
        let remaining = active.slice(0, cutCount);
        if (phase === 'Q1') {
          const q2Scored = remaining.map((r) => ({ r, t: this.computeSimulatedQualiLap(r, 'Q2') })).sort((a, b) => a.t - b.t);
          for (let i = 10; i < q2Scored.length; i++) {
            const { r, t } = q2Scored[i];
            r.qualiEliminated = true;
            r.qualiEliminatedIn = 'Q2';
            r.qualiLockedPos = i + 1;
            r.qualiLockedBestLapSec = t;
            if (r.bestQualiLapSec === null || t < r.bestQualiLapSec) r.bestQualiLapSec = t;
          }
          remaining = q2Scored.slice(0, 10).map((x) => x.r);
        }
        const q3Scored = remaining.map((r) => ({ r, t: this.computeSimulatedQualiLap(r, 'Q3') })).sort((a, b) => a.t - b.t);
        for (let i = 0; i < q3Scored.length; i++) {
          const { r, t } = q3Scored[i];
          r.qualiLockedPos = i + 1;
          r.qualiLockedBestLapSec = t;
          if (r.bestQualiLapSec === null || t < r.bestQualiLapSec) r.bestQualiLapSec = t;
        }
        this.qualiPlayerEliminated = true;
        this.raceFinished = true;
        this.flag = 'CHEQUERED';
      }
    } else {
      // Q3 pole shootout complete -> lock top 10 grid positions!
      for (let i = 0; i < active.length; i++) {
        const r = active[i];
        r.qualiLockedPos = i + 1;
        r.qualiLockedBestLapSec = r.state.bestLapSec;
      }
      this.qualiStageSummary = {
        completedPhase: 'Q3',
        nextPhase: null,
        playerPos,
        playerBestLapSec: this.player.state.bestLapSec,
        playerAdvanced: false,
        eliminatedCodes: [],
        standings: this.getStandings().map((r, idx) => ({
          pos: r.qualiLockedPos ?? idx + 1,
          code: r.driverCode,
          name: r.driverName,
          team: r.teamShortName,
          teamHex: r.badgeHex,
          bestLap: r.qualiLockedBestLapSec ?? r.state.bestLapSec,
          eliminated: r.qualiEliminated,
          eliminatedIn: r.qualiEliminatedIn,
          isPlayer: r.isPlayer,
        })),
      };
      this.raceFinished = true;
      this.flag = 'CHEQUERED';
    }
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

  public deploySafetyCar(sector: 1 | 2 | 3, durationSec = 28, nowMs = performance.now()): void {
    const pit = this.track.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const lenM = this.track.lengthMeters;
    this.scTimerSec = durationSec;
    this.scActive = true;
    this.scPhase = 'DEPLOYED';
    this.scPitSubPhase = 'PIT_EXIT';
    this.scTunnelYOffset = 0;
    this.incidentSector = sector;
    this.flag = 'SC';
    this.vscTimerSec = 0;
    this.vscDeltaSec = null;
    this.noOvertakeWarning = 'NO OVERTAKING';
    this.illegalOvertakeDriverId = null;
    this.illegalOvertakeGraceSec = 0;
    this.yellowSectorAheadIds.clear();
    this.playerWasInYellowSector = false;
    // Spawn Aston Martin Vantage GT3 Safety Car inside the pit fast lane before the exit line
    this.scT = wrapT(pit.exitLineT - Math.min(75, Math.max(25, lenM * 0.014)) / lenM);
    const scHW = this.track.getHalfWidthAt(this.scT);
    this.scLatOffset = pitDir * (scHW + getPitFastLaneExtra(pit));
    this.scSpeedMs = Math.min(22, pit.speedLimitKmh / 3.6);
    this.captureNeutralizedOrder();
    this.engineer.reportNoOvertake?.(`Safety car deployed — Sector ${sector}. No overtaking, form up behind the Aston Martin.`, nowMs);
  }

  public deployVsc(sector: 1 | 2 | 3, durationSec = 18, nowMs = performance.now()): void {
    if (this.scActive) return;
    this.vscTimerSec = durationSec;
    this.vscDeltaSec = 0.45;
    this.incidentSector = sector;
    this.flag = 'VSC';
    this.noOvertakeWarning = 'NO OVERTAKING';
    this.illegalOvertakeDriverId = null;
    this.illegalOvertakeGraceSec = 0;
    this.captureNeutralizedOrder();
    this.engineer.reportNoOvertake?.(`Virtual safety car — Sector ${sector}. Keep delta positive, no overtaking.`, nowMs);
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

    // 1. 5-red-light -> Random Hold -> Realistic Clutch Launch (Shift + W) -> GREEN GO!
    if (this.sessionMode === 'RACE') {
      this.lightsTimerSec += stepDt;
    }
    if (!this.raceStarted) {
      this.lightsLit = Math.min(5, Math.floor(this.lightsTimerSec / 0.45) + 1);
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

    // 2. Smooth Dynamic Weather Transitions (DRY -> DAMP -> WET)
    if (this.sessionMode === 'RACE' && this.player.state.lap >= this.weatherShiftLap && this.targetWeather !== 'DRY') {
      this.weatherProgress = Math.min(1, this.weatherProgress + 0.018 * stepDt);
      if (this.weatherProgress > 0.72 && this.targetWeather === 'WET') this.weather = 'WET';
      else if (this.weatherProgress > 0.25) this.weather = 'DAMP';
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
        // ON_TRACK cruising: realistic GT3 1.35G look-ahead cornering (54 km/h hairpins .. 157 km/h straights)
        this.scTunnelYOffset = 0;
        let maxAbsC = Math.abs(this.tmpSample.curv);
        for (const dm of [25, 55, 90]) {
          this.track.sampleAt(wrapT(this.scT + dm / lenM), this.tmpSample);
          maxAbsC = Math.max(maxAbsC, Math.abs(this.tmpSample.curv));
        }
        const gt3CornerMs = clamp(Math.sqrt(13.2 / Math.max(0.0025, maxAbsC)), 15.0, 43.5);
        let minBehindM = 9999;
        for (let i = 0; i < this.racers.length; i++) {
          const o = this.racers[i];
          if (o.state.retired || isInsidePitLane(o.state.pitState)) continue;
          const behindM = forwardDeltaT(o.state.t, this.scT) * lenM;
          if (behindM >= 0 && behindM < minBehindM) minBehindM = behindM;
        }
        const bunchCapMs = minBehindM > 55 ? 35.5 : 43.5;
        const targetScSpeed = Math.min(gt3CornerMs, bunchCapMs);
        if (this.scSpeedMs < targetScSpeed) {
          this.scSpeedMs = Math.min(targetScSpeed, this.scSpeedMs + 5.8 * stepDt);
        } else {
          this.scSpeedMs = Math.max(targetScSpeed, this.scSpeedMs - 11.5 * stepDt);
        }

        if (this.scTimerSec <= 6.5) {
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
      // Real FIA SC delta (~35% below 350 km/h race pace = 230 km/h catch-up cap, +73 to +102 km/h over GT3 SC!)
      speedCap = 64;

      if (this.scTimerSec <= -18 || (this.scPitSubPhase === 'PIT_ENTRY' && this.scTimerSec <= -50)) {
        this.scActive = false;
        this.scPhase = 'NONE';
        this.scPitSubPhase = 'NONE';
        this.scLatOffset = 0;
        this.scTunnelYOffset = 0;
        this.incidentSector = null;
        this.noOvertakeWarning = null;
        this.neutralizedOrder.clear();
        this.yellowSectorAheadIds.clear();
        this.playerWasInYellowSector = false;
        this.illegalOvertakeDriverId = null;
        this.illegalOvertakeGraceSec = 0;
        this.flag = 'GREEN';
      }
    } else if (this.vscTimerSec > 0) {
      this.vscTimerSec -= stepDt;
      this.flag = 'VSC';
      const targetVscSpeedMs = 50;
      const prevDelta = this.vscDeltaSec ?? 0.35;
      this.vscDeltaSec = clamp(
        prevDelta + ((targetVscSpeedMs - this.player.state.speedMs) * stepDt) / targetVscSpeedMs,
        -5.0,
        5.0
      );
      if (this.vscTimerSec <= 0) {
        // FIA VSC infringement check: negative delta below -1.0s at VSC end -> +5s penalty
        if (this.vscDeltaSec < -1.0 && !autopilotActive) {
          this.player.state.timePenaltySec += 5;
        }
        this.vscDeltaSec = null;
        this.incidentSector = null;
        this.noOvertakeWarning = null;
        this.neutralizedOrder.clear();
        this.yellowSectorAheadIds.clear();
        this.playerWasInYellowSector = false;
        this.illegalOvertakeDriverId = null;
        this.illegalOvertakeGraceSec = 0;
        this.flag = 'GREEN';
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
        let closestLapperBehindM = 999;
        if (
          this.sessionMode === 'RACE' &&
          !isInsidePitLane(this.player.state.pitState) &&
          !this.player.state.retired
        ) {
          const lenM = this.track.lengthMeters;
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
        }
        if (playerBlue) {
          this.flag = 'BLUE';
          this.noOvertakeWarning = 'BLUE FLAG — LET FASTER CAR PASS';
          const pHW = this.track.getHalfWidthAt(this.player.state.t);
          if (!autopilotActive && closestLapperBehindM < 45 && Math.abs(this.player.state.lateralOffset) < pHW - 2.1) {
            this.playerBlueFlagIgnoreSec += stepDt;
            if (this.playerBlueFlagIgnoreSec >= 6.5) {
              this.blueFlagViolations += 1;
              const bfPen = this.blueFlagViolations >= 2 ? 10 : 5;
              this.player.state.timePenaltySec += bfPen;
              this.emitStewardNotice(`${bfPen}s TIME PENALTY — FAILING TO RESPECT BLUE FLAGS`, 'pen', 5.0);
              this.engineer.reportPenalty?.(bfPen, 'FAILING TO RESPECT BLUE FLAGS', nowMs);
              this.playerBlueFlagIgnoreSec = 0;
            }
          } else {
            this.playerBlueFlagIgnoreSec = Math.max(0, this.playerBlueFlagIgnoreSec - stepDt * 0.6);
          }
        } else {
          this.playerBlueFlagIgnoreSec = 0;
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
        r.state.lapTimeSec = 0;
        r.state.sectorStartSec = 0;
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

      // Auto-recharge battery gently during player Qualifying Lap 1 OUT_LAP
      if (r.isPlayer && this.sessionMode === 'QUALIFYING' && r.qualiRunState === 'OUT_LAP' && r.state.lap === 1) {
        r.state.ersCharge = Math.min(100, r.state.ersCharge + 7.5 * stepDt);
      }

      // Lap Completion (guard staggered Practice/Quali AI out-laps & player 3-lap Quali Lap 1 recharge out-lap)
      if (r.state.lap > prevLap) {
        const lapTime = r.state.lapTimeSec;
        const isAiStaggeredOutLap = !r.isPlayer && this.sessionMode !== 'RACE' && prevLap === 1;
        const isPlayerQualiOutLap =
          r.isPlayer && this.sessionMode === 'QUALIFYING' && r.qualiRunState === 'OUT_LAP' && prevLap === 1;
        const minFullLapSec = Math.max(30, this.track.data.lengthKm * 11.5);
        const countsAsFullLap = !isAiStaggeredOutLap && !isPlayerQualiOutLap && lapTime >= minFullLapSec;

        if (isPlayerQualiOutLap) {
          r.qualiRunState = 'FLYING';
          r.state.ersCharge = 100;
          r.state.lapInvalidated = false;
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
          r.qualiRunState = r.qualiRunState === 'FLYING' ? 'COOL_LAP' : 'FLYING';
          if (r.qualiRunState === 'FLYING') {
            r.state.ersCharge = 100;
            r.state.tyreWear = 0;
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
            this.deploySafetyCar(sec, 26, nowMs);
          } else {
            this.deployVsc(sec, 18, nowMs);
          }
        } else {
          if (!this.scActive && incidentRoll < 0.30) {
            this.deploySafetyCar(sec, 24, nowMs);
          } else if (incidentRoll < 0.85) {
            this.deployVsc(sec, 18, nowMs);
          } else {
            this.incidentSector = sec;
            this.yellowTimerSec = Math.max(this.yellowTimerSec, 13);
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
              this.yellowTimerSec = Math.max(this.yellowTimerSec, 9);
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
            this.yellowTimerSec = Math.max(this.yellowTimerSec, 9);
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
    this.updateRecoverySequence(stepDt);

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

    // 2. Never overtake healthy moving cars that were ahead (exempting slow/damaged/off-track/retired/pit cars!)
    if (!illegalId) {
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
      this.noOvertakeWarning =
        illegalId === '__SC__' ? 'DO NOT PASS SAFETY CAR' : `NO OVERTAKING · GIVE BACK TO ${illegalCode}`;
      if (this.illegalOvertakeDriverId !== illegalId) {
        this.illegalOvertakeDriverId = illegalId;
        this.illegalOvertakeGraceSec = this.flag === 'YELLOW' ? 6.5 : 4.5;
        this.engineer.reportNoOvertake?.(
          illegalId === '__SC__'
            ? 'Do not pass the safety car — drop back immediately.'
            : `No overtaking under the flag — give the place back to ${driverFullName(illegalCode)}.`,
          nowMs,
          illegalId === '__SC__' ? undefined : illegalCode
        );
      }
      this.illegalOvertakeGraceSec -= stepDt;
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
      this.illegalOvertakeDriverId = null;
      this.illegalOvertakeGraceSec = 0;
      this.noOvertakeWarning = 'NO OVERTAKING';
    }
  }

  /**
   * 2026 FIA Art. B1.8.6 / B1.9.6 & Driving Standards Point F:
   * Leaving the track and gaining a lasting advantage -> 6.0s give-back window.
   * Giving the place back = No Further Action; keeping it = 10s Time Penalty.
   */
  private enforceLastingAdvantage(stepDt: number, autopilotActive: boolean, nowMs: number): void {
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
      } else {
        const aheadM = (this.player.state.totalProgress - rival.state.totalProgress) * lenM;
        if (aheadM < -1.5) {
          this.offTrackAdvantage = null;
          this.emitStewardNotice('NO FURTHER ACTION — ADVANTAGE RETURNED', 'nfa', 3.8);
          this.engineer.reportStewardDecision('NFA', `Place returned to ${driverFullName(adv.rivalCode)} — no further action.`, nowMs);
          return;
        }
        adv.timerSec -= stepDt;
        this.noOvertakeWarning = `LEAVE TRACK ADVANTAGE — GIVE PLACE BACK TO ${adv.rivalCode}`;
        if (adv.timerSec <= 0) {
          this.player.state.timePenaltySec += 10;
          this.emitStewardNotice('10s TIME PENALTY — LEAVING THE TRACK AND GAINING A LASTING ADVANTAGE', 'pen', 5.4);
          this.engineer.reportPenalty(10, 'LEAVING THE TRACK AND GAINING AN ADVANTAGE', nowMs);
          this.offTrackAdvantage = null;
        }
      }
      return;
    }

    if (pOff && !this.playerWasOffTrack && !inContactGrace) {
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
      if (!inContactGrace) {
        for (const [rid, rcode] of this.preOffTrackAhead.entries()) {
          const rival = this.racers.find((r) => r.driverId === rid);
          if (!rival || rival.state.retired || isInsidePitLane(rival.state.pitState) || rival.state.speedMs < 20) continue;
          const nowAheadM = (this.player.state.totalProgress - rival.state.totalProgress) * lenM;
          if (nowAheadM > 1.8) {
            this.offTrackAdvantage = { rivalId: rid, rivalCode: rcode, timerSec: 6.0 };
            this.noOvertakeWarning = `LEAVE TRACK ADVANTAGE — GIVE PLACE BACK TO ${rcode}`;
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
    if (this.teamOrderCooldownSec <= 0 && this.flag === 'GREEN' && p.state.lap >= 1) {
      const mate = this.racers.find((o) => !o.isPlayer && o.teamId === p.teamId && !o.state.retired && !isInsidePitLane(o.state.pitState));
      if (mate) {
        const gapM = (mate.state.totalProgress - p.state.totalProgress) * lenM;
        const playerFaster = p.state.speedMs > mate.state.speedMs + 1.8 || p.state.tyreWear + 0.12 < mate.state.tyreWear;
        const mateFaster = mate.state.speedMs > p.state.speedMs + 2.8 && mate.state.tyreWear + 0.14 < p.state.tyreWear;
        if (gapM > 4.0 && gapM < 32.0 && playerFaster) {
          mate.teamOrderYieldTimerSec = 4.5;
          this.teamOrderCooldownSec = 45;
          this.engineer.reportTeamOrder(`Team orders — ${driverFullName(mate.driverCode)} has been told to let you through.`, nowMs, mate.driverCode, 'LET_PASS');
        } else if (gapM < -4.0 && gapM > -26.0 && mateFaster) {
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

  private updateRecoverySequence(stepDt: number): void {
    const lenM = this.track.lengthMeters;
    // Advance timers on all retired AI cars and pick the oldest active car for towing
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      if (r.isPlayer || !r.state.retired || r.state.retiredCleared) continue;
      r.state.retiredTimerSec += stepDt;

      // Phase 1 (0..3.5s): coast & pull safely off the racing line toward the outer verge
      if (r.state.retiredTimerSec < 3.5) {
        const hw = this.track.getHalfWidthAt(r.state.t);
        const sideSign = r.state.lateralOffset >= 0 ? 1 : -1;
        const targetLat = sideSign * (hw + 3.4);
        r.state.lateralOffset += (targetLat - r.state.lateralOffset) * Math.min(1, 0.9 * stepDt);
        r.state.speedMs = Math.max(0, r.state.speedMs - 14 * stepDt);
        r.state.vLong = r.state.speedMs;
        syncWorldFromTrack(r.state, this.physicsCtx);
      }

      if (!this.activeRecoveryRacer && r.state.retiredTimerSec >= 3.5) {
        this.activeRecoveryRacer = r;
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

    if (timer < 6.0) {
      // Phase 2a: Truck approaches from 30m behind the stranded car
      const u = clamp((timer - 3.5) / 2.5, 0, 1);
      const ease = u * u * (3 - 2 * u);
      const distBehind = 30 * (1 - ease);
      const truckT = wrapT(tow.state.t - distBehind / lenM);
      this.track.sampleAt(truckT, this.tmpSample);
      this.recoveryTruckPose.visible = true;
      this.recoveryTruckPose.x = this.tmpSample.px + this.tmpSample.rx * baseLat;
      this.recoveryTruckPose.y = this.tmpSample.py + Math.sin(this.tmpSample.bankRad) * baseLat;
      this.recoveryTruckPose.z = this.tmpSample.pz + this.tmpSample.rz * baseLat;
      this.recoveryTruckPose.yaw = this.tmpSample.yaw;
    } else if (timer < 7.0) {
      // Phase 2b: Loading retired car onto the flatbed
      this.recoveryTruckPose.visible = true;
      this.recoveryTruckPose.x = this.tmpSample.px + this.tmpSample.rx * baseLat;
      this.recoveryTruckPose.y = this.tmpSample.py + Math.sin(this.tmpSample.bankRad) * baseLat;
      this.recoveryTruckPose.z = this.tmpSample.pz + this.tmpSample.rz * baseLat;
      this.recoveryTruckPose.yaw = this.tmpSample.yaw;
    } else if (timer < 12.5) {
      // Phase 2c: Drive flatbed forward cleanly along the outer verge (never clips sideways through barriers!)
      const u = clamp((timer - 7.0) / 5.5, 0, 1);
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
      // Phase 3: Cleared from circuit!
      tow.state.retiredCleared = true;
      this.activeRecoveryRacer = null;
      this.recoveryTruckPose.visible = false;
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
      r.state.lapInvalidated = true;
    } else if (r.state.speedMs > 15) {
      r.state.lastLimitFlagT = r.state.t;
      r.state.trackLimitWarnings += 1;
      r.state.lapInvalidated = true;
      if (r.isPlayer) {
        if (r.state.trackLimitWarnings === 3) {
          this.blackWhiteTimerSec = 5.0;
          this.flag = 'BLACK_WHITE';
          this.emitStewardNotice('BLACK & WHITE FLAG — TRACK LIMITS', 'warn', 4.2);
        }
        if (r.state.trackLimitWarnings >= 4) r.state.timePenaltySec += 5;
      } else if (r.state.trackLimitWarnings >= 4) {
        r.state.timePenaltySec += 5;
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

  /**
   * Disciplined 5-State Smart AI & Autopilot Controller:
   * - Multi-horizon braking look-ahead using true F1 lateral G grip formula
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

    // Sample centerline + precomputed Menger minimum-curvature racing line at current t (no double-lead!)
    this.track.sampleAt(r.state.t, this.tmpSample);
    const curvNow = this.tmpSample.curv;
    this.track.sampleAt(wrapT(r.state.t + 36 / lenM), this.tmpSample);
    const curvAhead36 = this.tmpSample.curv;
    this.track.sampleAt(wrapT(r.state.t + 85 / lenM), this.tmpSample);
    const curvAhead85 = this.tmpSample.curv;
    const idNowRaw = this.sampleIdealLine(r.state.t);
    const idNowLat = idNowRaw.lat;
    const idNowCurv = idNowRaw.curv;
    const idNowSlope = idNowRaw.slope;
    const idNowSpeedBase = idNowRaw.speed;
    const ffLookM = clamp(r.state.speedMs * 0.082, 2.0, 6.0);
    const idFfRaw = this.sampleIdealLine(wrapT(r.state.t + ffLookM / lenM));
    const idealCurvLook =
      idNowCurv * idFfRaw.curv < 0
        ? idNowCurv * 0.88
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
    const latOffIdeal = Math.abs(r.state.lateralOffset - idNowLat);
    if (latOffIdeal > 2.0 && (Math.abs(idNowCurv) > 0.014 || Math.abs(curvNow) > 0.016 || Math.abs(curvAhead36) > 0.020)) {
      targetSpeed *= clamp(1.0 - (latOffIdeal - 1.5) * 0.032, 0.84, 0.95);
    }

    // Determine AI state & smooth ramp-rate-limited safe corner bounds (shared with Menger optimizer!)
    const distFromStart = r.state.totalProgress * lenM;
    const edgePad = halfW < 5.0 ? 1.25 : 1.35;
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

    if (distFromStart < 140 && this.sessionMode === 'RACE') {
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

    // True Menger minimum-curvature racing line target using full safe asphalt & kerbs
    let steerTargetLat = clamp(r.preferredLane * 0.45, -(halfW - edgePad), halfW - edgePad);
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
      if (dLongSigned > 1.5 && dLongSigned < 72 && latDiff < 2.65) {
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
      const stdOverlap = dLongSigned > -6.2 && dLongSigned < 6.0 && !(Math.abs(dLongSigned) >= 4.2 && latDiff < 1.2);
      const earlyCloseOverlap = dLongSigned >= -8.8 && dLongSigned <= -6.2 && o.state.speedMs > r.state.speedMs + 1.4 && latDiff >= 1.65;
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

    // 9-point dynamic braking guard with pack-traffic safety margin (clean Lap 1 T1 braking!)
    const packBrakeMult =
      closestAhead && closestDist < 24
        ? 0.91
        : alongsideLeft || alongsideRight
          ? 0.94
          : 1.0;
    const lookDist = [8, 18, 32, 50, 72, 98, 130, 168, 210];
    for (let h = 0; h < lookDist.length; h++) {
      const dm = lookDist[h];
      const vAhead = this.sampleIdealLine(wrapT(r.state.t + dm / lenM)).speed * speedScale;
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

    // Reset 1-move-per-straight defense & lane-change budget ONLY after exiting a real corner (not slight kinks!)
    if (Math.abs(curvNow) > 0.015 || Math.abs(idNowCurv) > 0.015) {
      r.cornerTravelSec += dt;
    } else {
      r.cornerTravelSec = Math.max(0, r.cornerTravelSec - dt * 2.5);
    }
    if (r.cornerTravelSec >= 0.30 || Math.abs(curvNow) > 0.024) {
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

    // Start-line edge defense: cover player ONCE (strictly 1 move) if blitzing around the outside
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
      if (
        pBehindM >= 7.0 &&
        pBehindM <= 18.0 &&
        this.player.state.speedMs >= r.state.speedMs + 1.5 &&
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
      r.defendActiveOnStraight = false;
      r.defendHoldSec = 0;
      r.passCommitLane = null;
      r.passCommitTimerSec = 0;
      r.passTargetId = null;
      r.towTargetId = null;
      r.towLockedLat = null;
    }

    // Strict FIA Appendix L Chapter IV Art. 2(b) 1-Move Defensive Blocking (ZERO weaving / NO moving under braking!)
    r.defendHoldSec = Math.max(0, r.defendHoldSec - dt);
    r.defendCooldownSec = Math.max(0, r.defendCooldownSec - dt);
    if (!r.isPlayer && !noOvertakeFlag && !underBlueFlag && this.sessionMode !== 'QUALIFYING' && r.brain === 'RACE_AND_DEFEND') {
      if (r.defendActiveOnStraight) {
        // Hold the ONE defensive line steadily down the straight until braking/corner entry (or threat completely gone)
        if (!approachingCorner && (r.defendHoldSec > 0 || closestBehind !== null)) {
          steerTargetLat = r.defendLane;
        } else {
          r.defendActiveOnStraight = false;
        }
      } else if (
        closestBehind &&
        closestBehindDist >= 7.5 &&
        closestBehindDist <= 18.0 &&
        closestBehind.state.speedMs >= r.state.speedMs + 1.8 &&
        !alongsideLeft &&
        !alongsideRight &&
        !r.defendUsedThisStraight &&
        r.straightLaneMoves === 0 &&
        r.defendCooldownSec <= 0 &&
        !approachingBrake &&
        !approachingCorner
      ) {
        // Sample ahead curvature to cover the inside of the approaching corner or mirror the attacker's lane once
        this.track.sampleAt(wrapT(r.state.t + 85 / lenM), this.tmpSample);
        const cornerDir = Math.abs(this.tmpSample.curv) > 0.008 ? Math.sign(this.tmpSample.curv) : 0;
        const insideCover = cornerDir !== 0 ? cornerDir * Math.min(maxDefendEdge, halfW * 0.50) : closestBehind.state.lateralOffset;
        const blockLat = clamp(
          closestBehind.state.lateralOffset * (0.55 + r.defendSkill * 0.35) + insideCover * (0.45 - r.defendSkill * 0.35),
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

    // Strict YELLOW / VSC / SC single-file no-overtaking against ANY moving car ahead (including player!)
    if (noOvertakeFlag && !r.isPlayer) {
      let flagAhead: GridRacer | null = null;
      let flagAheadDist = 999;
      for (let i = 0; i < this.racers.length; i++) {
        const o = this.racers[i];
        if (o === r || o.qualiEliminated || o.state.retired || isInsidePitLane(o.state.pitState) || o.state.speedMs < 10) continue;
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
      const safeFollowDist = approachingBrakeAhead ? 6.8 + r.state.speedMs * 0.17 : 5.4 + r.state.speedMs * 0.12;
      const matchDecel = approachingBrakeAhead ? 20.0 : 27.0;
      const matchV = Math.sqrt(Math.max(0, aheadSpeed * aheadSpeed + 2 * matchDecel * Math.max(0, closestDist - safeFollowDist)));

      if (r.brain === 'START_AVOID') {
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

            let passDir: -1 | 1;
            if (r.passCommitSide !== 0) {
              passDir = r.passCommitSide;
            } else if (leftSpace >= 3.4 && rightSpace >= 3.4 && nextCurvSign !== 0 && r.aggression >= 0.72) {
              passDir = nextCurvSign > 0 ? 1 : -1;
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

    // 2026 FIA Leaving-Space Mandate: >= 1 full car width to the white line & corner-exit anti-understeer!
    const minClearance = Math.min(2.62, Math.max(2.22, halfW * 0.56));
    const applyAlongsideSpace = (): void => {
      if (alongsideLeft && alongsideRight) {
        steerTargetLat = 0.5 * (alongsideLeft.state.lateralOffset + alongsideRight.state.lateralOffset);
      } else {
        if (alongsideLeft) {
          let minAllowedLat = alongsideLeft.state.lateralOffset + minClearance;
          if (alongsideLeft.state.lateralOffset < -(halfW - 3.35)) {
            minAllowedLat = Math.max(minAllowedLat, Math.min(safeMaxLat, -(halfW - 3.65)));
          }
          steerTargetLat = Math.max(steerTargetLat, Math.min(safeMaxLat, minAllowedLat));
        }
        if (alongsideRight) {
          let maxAllowedLat = alongsideRight.state.lateralOffset - minClearance;
          if (alongsideRight.state.lateralOffset > halfW - 3.35) {
            maxAllowedLat = Math.min(maxAllowedLat, Math.max(safeMinLat, halfW - 3.65));
          }
          steerTargetLat = Math.min(steerTargetLat, Math.max(safeMinLat, maxAllowedLat));
        }
      }
    };
    applyAlongsideSpace();
    if ((alongsideLeft || alongsideRight) && inOrExitingCorner) {
      if (alongsideLeft && alongsideRight) {
        targetSpeed *= 0.89;
      } else {
        const turnSign = Math.abs(curvNow) > 0.008 ? Math.sign(curvNow) : Math.abs(curvBehind18) > 0.008 ? Math.sign(curvBehind18) : Math.sign(idNowCurv);
        const rivalOnOutside = (turnSign > 0 && alongsideLeft !== null) || (turnSign < 0 && alongsideRight !== null);
        targetSpeed *= rivalOnOutside ? 0.87 : 0.91;
      }
    }
    if (!r.isPlayer && (r.teamOrderYieldTimerSec ?? 0) > 0) {
      const yieldSide = idNowCurv !== 0 ? -Math.sign(idNowCurv) : 1;
      const yieldLat = yieldSide * Math.max(1.8, halfW - 1.55);
      if (this.isLaneClear(r, yieldLat, -8, 12, 2.1)) steerTargetLat = yieldLat;
      targetSpeed *= 0.86;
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
                  r.teamOrderYieldTimerSec = 2.0;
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
            r.teamOrderYieldTimerSec = 2.5;
          }
        }
      }
      const pitLimitMs = pit.speedLimitKmh / 3.6;
      const distToEntryLineM = forwardDeltaT(r.state.t, pit.entryLineT) * lenM;
      const approachStartT = wrapT(pit.entryT - 145 / lenM);
      const diveStartT = wrapT(pit.entryT - 30 / lenM);
      if (isInRangeT(r.state.t, diveStartT, pit.entryLineT)) {
        const entrySpanT = Math.max(1e-4, forwardDeltaT(diveStartT, pit.entryLineT));
        const u = clamp(forwardDeltaT(diveStartT, r.state.t) / entrySpanT, 0, 1);
        const su = u * u * (3 - 2 * u);
        if (pit.garagesTrackSide) {
          const entryStartLat = pitDir * (halfW - 1.1);
          const entryEndLat = pitDir * (halfW + 15.0);
          steerTargetLat = entryStartLat + (entryEndLat - entryStartLat) * su;
        } else if (pit.entryStyle === 'chicane') {
          const entryStartLat = pitDir * (halfW - 1.1);
          const entryEndLat = pitDir * (halfW + 3.8);
          steerTargetLat = entryStartLat + (entryEndLat - entryStartLat) * su + pitDir * 1.45 * Math.sin(u * Math.PI * 2);
        } else {
          const entryStartLat = pitDir * (halfW - 1.1);
          const entryEndLat = pitDir * (halfW + 3.8);
          steerTargetLat = entryStartLat + (entryEndLat - entryStartLat) * su;
        }
        targetSpeed = Math.min(targetSpeed, pitLimitMs * 0.98);
      } else if (isInRangeT(r.state.t, approachStartT, diveStartT)) {
        if (Math.abs(curvNow) < 0.024) {
          steerTargetLat = pitDir * (halfW - 1.1);
        }
        const lateBrakeV = Math.sqrt(pitLimitMs * pitLimitMs + 2 * 32.0 * Math.max(0, distToEntryLineM - 5.0));
        targetSpeed = Math.min(targetSpeed, lateBrakeV);
      }
    }

    // Natural FIA Pit-Exit Acceleration & Blend-Line Merge (full throttle down exit road -> smooth blend onto track!)
    let inPitExitMerge = false;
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
        const rejoinDir =
          pit.exitStyle === 'yas_marina_tunnel'
            ? (pit.exitRejoinSide ?? 'left') === 'right'
              ? 1
              : -1
            : pitDir;
        if (mergeU < 0.55) {
          inPitExitMerge = true;
          steerTargetLat = rejoinDir * (halfW + 2.8 * (1 - mergeU * 0.45));
        } else {
          inPitExitMerge = mergeU < 0.78;
          const bu = clamp((mergeU - 0.55) / 0.45, 0, 1);
          const sbu = bu * bu * (3 - 2 * bu);
          const exitLaneLat = rejoinDir * (halfW + 2.1);
          steerTargetLat = exitLaneLat + (steerTargetLat - exitLaneLat) * sbu;
        }
        applyAlongsideSpace();
      } else {
        r.state.pitExitMergeTimer = 0;
      }
    }

    // AI & Autopilot timed turn-in inside FAST_LANE when reaching their team pit box!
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
    if (r.state.pitState === 'PIT_EXIT_DRIVE') {
      const fastExtra = getPitFastLaneExtra(pit);
      let targetExtra = fastExtra;
      if (pit.garagesTrackSide) {
        const remExitM = forwardDeltaT(r.state.t, pit.exitLineT) * lenM;
        if (remExitM < 38.0) {
          const u = Math.max(0, Math.min(1, 1.0 - remExitM / 38.0));
          const su = u * u * (3 - 2 * u);
          targetExtra = fastExtra * (1 - su) + 4.0 * su;
        }
      }
      const targetLat = pitDir * (halfW + targetExtra);
      const latErr = targetLat - r.state.lateralOffset;
      const aimHdg = clamp(Math.atan2(latErr, 18.0), -0.35, 0.35);
      let maxAheadCurv = 0;
      let signedAheadCurv = 0;
      for (const distM of [10, 22, 36]) {
        this.track.sampleAt(wrapT(r.state.t + distM / lenM), this.tmpSample);
        const ac = Math.abs(this.tmpSample.curv);
        if (ac > maxAheadCurv) {
          maxAheadCurv = ac;
          signedAheadCurv = this.tmpSample.curv;
        }
      }
      inp.steer = clamp(
        (aimHdg - r.state.headingOffset) * 2.8 + clamp(signedAheadCurv * 26.0, -0.82, 0.82),
        -1,
        1
      );
      const leadGap = this.physicsCtx.pitFastLaneLeadGapM;
      const pitCornerCap = maxAheadCurv > 0.025 ? Math.sqrt(11.5 / maxAheadCurv) : 99;
      const leadCap = leadGap !== undefined && leadGap < 18 ? (leadGap < 7.5 ? 0 : Math.sqrt(2 * 10.0 * Math.max(0, leadGap - 7.5))) : 99;
      const effCap = Math.min(pitCornerCap, leadCap);
      inp.throttle = r.state.speedMs > effCap ? 0 : 1.0;
      inp.brake = r.state.speedMs > effCap + 1.5 ? 0.65 : 0;
      return;
    }
    if (r.state.pitState === 'PIT_EXIT_TUNNEL') {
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
      const aimHdg = clamp(Math.atan(dLatDs) + Math.atan2(centerLat - r.state.lateralOffset, 16.0), -0.58, 0.58);
      this.track.sampleAt(wrapT(r.state.t + 14 / lenM), this.tmpSample);
      inp.steer = clamp(
        (aimHdg - r.state.headingOffset) * 2.6 + clamp(this.tmpSample.curv * 20.0, -0.65, 0.65),
        -1,
        1
      );
      inp.throttle = r.state.speedMs < 40 ? 0.85 : 0.2;
      inp.brake = r.state.speedMs > 44 ? 0.45 : 0;
      return;
    }

    // Pit-entry guard: keep AI racing cars >= 0.35m inside pit-side white line so they never accidentally enter the pits!
    if (!r.isPlayer && r.state.pitState === 'ON_TRACK' && isInRangeT(r.state.t, wrapT(pit.entryT - 30 / lenM), pit.entryLineT)) {
      const safeInside = Math.max(1.2, halfW - 0.35);
      if (pitDir > 0) steerTargetLat = Math.min(steerTargetLat, safeInside);
      else steerTargetLat = Math.max(steerTargetLat, -safeInside);
    }

    // Active corner-exit white-line containment reflex (prevents drifting 4 wheels off-track, never pulls into an alongside rival!)
    const isPitting = r.state.pitState === 'REQUESTED' || r.state.pitState === 'ENTERING';
    const isPitCorridor = isPitting || inPitExitMerge;
    if (!isPitCorridor) {
      const edgeDist = halfW - Math.abs(r.state.lateralOffset);
      const latSign = r.state.lateralOffset >= 0 ? 1 : -1;
      const blockedByLeft = latSign > 0 && alongsideLeft !== null && r.state.lateralOffset - alongsideLeft.state.lateralOffset < 3.2;
      const blockedByRight = latSign < 0 && alongsideRight !== null && alongsideRight.state.lateralOffset - r.state.lateralOffset < 3.2;
      if (edgeDist < 0.95 && !blockedByLeft && !blockedByRight) {
        const outwardDrift =
          r.state.headingOffset * latSign > 0.010 ||
          r.state.lateralVel * latSign > 0.35 ||
          Math.abs(r.state.lateralOffset) > halfW - 0.15;
        if (outwardDrift) {
          const pullIn = latSign > 0 ? Math.min(steerTargetLat, halfW - 1.30) : Math.max(steerTargetLat, -(halfW - 1.30));
          steerTargetLat = clamp(pullIn - latSign * 0.45, safeMinLat, safeMaxLat);
          targetSpeed *= Math.abs(r.state.lateralOffset) > halfW - 0.2 ? 0.86 : 0.93;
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
    const maxLatRate =
      isPitCorridor || !isStraightLine || r.brain === 'HAZARD_REACT' || !straightDisciplined
        ? 24.0
        : alongsideLeft || alongsideRight
          ? 6.2
          : offSafeEdge
            ? 7.5
            : 2.4;
    const minSmLat = isPitCorridor ? -(halfW + 5.2) : safeMinLat;
    const maxSmLat = isPitCorridor ? halfW + 5.2 : safeMaxLat;
    if (!isPitCorridor && (r.state.lateralOffset < safeMinLat || r.state.lateralOffset > safeMaxLat)) {
      steerTargetLat = clamp(steerTargetLat, minSmLat, maxSmLat);
    }
    const latStep = clamp(steerTargetLat - r.smoothedTargetLat, -maxLatRate * dt, maxLatRate * dt);
    r.smoothedTargetLat = clamp(r.smoothedTargetLat + latStep, minSmLat, maxSmLat);

    // Stanley heading law + Dynamic Bicycle Feedforward (ALPHA_PEAK_F - ALPHA_PEAK_R) + exact shapedSteer inversion!
    const L = r.state.teamPerf.wheelbaseM ?? 3.38;
    const aeroSq = Math.min(1.52, (r.state.speedMs / 75.0) * (r.state.speedMs / 75.0));
    const aeroA = 3.88 * 9.81 * aeroSq;
    const mBase = 18.4;
    const fCapEst = 0.482 * mBase * Math.pow((0.482 * mBase + 0.43 * aeroA) / (0.482 * mBase), 0.90);
    const rCapEst = 0.518 * mBase * Math.pow((0.518 * mBase + 0.57 * aeroA) / (0.518 * mBase), 0.90);
    const estLat = (fCapEst + rCapEst) * 1.00;
    const ayMax = Math.max(10, estLat * gripRatio);
    const ayReq = r.state.speedMs * r.state.speedMs * idealCurvLook;
    const loadFrac = clamp(Math.abs(ayReq) / ayMax, 0, 0.94);
    const slipDiff = Math.sign(ayReq) * (0.098 - 0.076) * ((0.5 * Math.log((1 + loadFrac) / (1 - loadFrac))) / 1.72) * 1.25;
    const ackAng = Math.atan((L * estLat) / Math.max(32, r.state.speedMs * r.state.speedMs));
    const hsTaper = 1.0 - 0.54 * clamp((r.state.speedMs - 36) / 48, 0, 1);
    const lowSpeedLockBonus = 0.12 * (1 - clamp((r.state.speedMs - 16) / 16, 0, 1));
    const maxFrontAngle = clamp(ackAng + 0.098 * 1.05 * hsTaper + lowSpeedLockBonus, 0.048, 0.60);
    const neededFrontAngle = Math.atan(idealCurvLook * L) + slipDiff;
    const ffNorm = clamp(neededFrontAngle / Math.max(0.045, maxFrontAngle), -0.96, 0.96);

    const speedRatio = clamp(r.state.speedMs / 98.5, 0, 1);
    const maxTargetHdg = 0.42 - 0.16 * speedRatio;
    const lineDist = Math.abs(steerTargetLat - idNowLat);
    const slopeBlend = clamp(1 - (lineDist - 0.85) / 1.8, 0, 1);
    const lineSlope =
      !isPitting &&
      !underBlueFlag &&
      (r.brain === 'RACE_AND_DEFEND' || r.brain === 'PIT_STRATEGY') &&
      !r.defendActiveOnStraight &&
      r.passCommitLane === null &&
      r.towTargetId === null &&
      !alongsideLeft &&
      !alongsideRight &&
      slopeBlend > 0
        ? idNowSlope * slopeBlend
        : 0;
    const latErr = r.smoothedTargetLat - r.state.lateralOffset;
    const stanleyGain = alongsideLeft || alongsideRight ? 5.5 : 4.1;
    const stanleyTerm = Math.atan2(stanleyGain * latErr, Math.max(10.0, r.state.speedMs));
    const targetHeading = clamp(lineSlope + stanleyTerm, -maxTargetHdg, maxTargetHdg);

    // Deadzoned counter-steer reflex (never fights normal 1-3 deg cornering slip!)
    const absSlipAngle = Math.abs(r.state.slipAngle);
    const excessSlip = absSlipAngle > 0.055 ? Math.sign(r.state.slipAngle) * (absSlipAngle - 0.055) : 0;
    const counterSteer = clamp(excessSlip * 2.4, -0.45, 0.45);
    const targetYawRate = r.state.speedMs * idealCurvLook;
    const pdCorrection = (targetHeading - r.state.headingOffset) * (3.2 + 1.2 * speedRatio) - (r.state.yawRate - targetYawRate) * 0.26 + counterSteer;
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
    if (r.brain === 'HAZARD_REACT' || absSlipAngle > 0.14 || !isStraightLine) {
      inp.steer = rawSteer;
    } else {
      const maxSteerDelta = (alongsideLeft || alongsideRight ? 8.5 : 4.5) * dt;
      inp.steer = clamp(rawSteer, r.prevSteer - maxSteerDelta, r.prevSteer + maxSteerDelta);
    }
    r.prevSteer = inp.steer;

    // True F1 stomp-then-trail-braking modulation (firm straight-line stomp -> smooth trail bleed into apex!)
    const absSteer = Math.abs(inp.steer);
    if (absSlipAngle > 0.145 && r.state.speedMs > 12) {
      inp.throttle = 0;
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
      inp.throttle = clamp(1.0 - slipMod, 0.40, 1.0);
      inp.brake = 0;
    }

    // Smart & aggressive pro AI ERS strategy: deploy strictly above wheel-torque-limited gears (112+ km/h)!
    const isQualiFlying = this.sessionMode === 'QUALIFYING' && r.qualiRunState === 'FLYING';
    if (!r.isPlayer) {
      if (isQualiFlying && r.state.ersCharge > 2) r.state.ersSetting = 'DEPLOY';
      else if (r.state.ersCharge < 10) r.state.ersSetting = 'HARVEST';
      else if (r.state.ersCharge > 32 || r.state.overtakeEligible || r.defendHoldSec > 0) r.state.ersSetting = 'DEPLOY';
      else r.state.ersSetting = 'BALANCED';
    }
    const speedKmh = r.state.speedMs * 3.6;
    const aiChasingOt = r.state.overtakeEligible;
    const straightAhead = Math.abs(curvAhead85) < 0.024;
    const aiLaunchDeploy = r.state.lap === 1 && distFromStart < 600 && speedKmh > 95 && r.state.ersCharge > 12;
    const aiQualiDeploy = isQualiFlying && speedKmh > 112 && speedKmh < 342 && r.state.ersCharge > 2 && Math.abs(idNowCurv) < 0.024;
    const aiCanDeployLead = !aiChasingOt && speedKmh > 112 && speedKmh < 330 && r.state.ersCharge > 8 && (straightAhead || r.state.ersCharge > 45);
    const aiCanDeployChase = aiChasingOt && speedKmh > 112 && speedKmh < 348 && r.state.ersCharge > 4;
    const aiCanDeployDefend = r.defendHoldSec > 0 && speedKmh > 112 && speedKmh < 332 && r.state.ersCharge > 6;
    inp.deploy =
      !r.isPlayer &&
      !noOvertakeFlag &&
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

        if (absLat < 1.38 && penLong < penLat * 1.8) {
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
          if (closing > 5.5) {
            dmg = clamp((closing - 5.0) * 0.018, 0, 0.32);
            const sideRight = (dir >= 0 ? dLat : -dLat) >= 0;
            if (sideRight) chaser.state.frontWingDamageR = Math.min(1, chaser.state.frontWingDamageR + dmg);
            else chaser.state.frontWingDamageL = Math.min(1, chaser.state.frontWingDamageL + dmg);
            leader.state.rearWingDamage = Math.min(1, leader.state.rearWingDamage + dmg * 0.72);
            leader.state.floorDamage = Math.min(1, leader.state.floorDamage + dmg * 0.28);
            if (closing > 18) this.yellowTimerSec = Math.max(this.yellowTimerSec, 6);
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
          // Lateral wheel-to-wheel rub -> sidepod + suspension + puncture damage on impacted flank!
          const dir = dLat >= 0 ? 1 : -1; // +1 means b is to the RIGHT of a
          const aIntoB = preVLatA * dir; // positive when a moves toward b
          const bIntoA = -preVLatB * dir; // positive when b moves toward a
          const closingLat = Math.max(0, aIntoB + bIntoA);

          // Edge-aware lateral wheel-to-wheel separation (never shove a pinned car over the white line!)
          const halfWCol = this.track.getHalfWidthAt(a.state.t);
          const roomA = halfWCol - a.state.lateralOffset * -dir;
          const roomB = halfWCol - b.state.lateralOffset * dir;
          let wA = 0.52;
          let wB = 0.52;
          if (roomA < 1.65 && roomB > 2.35) {
            wA = 0.18;
            wB = 0.86;
          } else if (roomB < 1.65 && roomA > 2.35) {
            wA = 0.86;
            wB = 0.18;
          } else {
            const posA = Math.max(0, aIntoB);
            const posB = Math.max(0, bIntoA);
            const tot = Math.max(0.5, posA + posB);
            const fracA = clamp(0.32 + 0.40 * (posA / tot), 0.32, 0.72);
            wA = fracA * 1.04;
            wB = (1 - fracA) * 1.04;
          }
          const pushA = penLat * wA * dir;
          const pushB = penLat * wB * dir;
          a.state.lateralOffset -= pushA;
          b.state.lateralOffset += pushB;
          const impA = clamp(pushA * (roomA < 1.65 ? 0.55 : 1.1), -1.6, 1.6);
          const impB = clamp(pushB * (roomB < 1.65 ? 0.55 : 1.1), -1.6, 1.6);
          a.state.vLat = clamp(a.state.vLat - impA, -4.5, 4.5);
          b.state.vLat = clamp(b.state.vLat + impB, -4.5, 4.5);
          a.state.lateralVel = a.state.vLat;
          b.state.lateralVel = b.state.vLat;

          let dmg = 0;
          let puncture = false;
          if (closingLat > 3.2) {
            dmg = clamp((closingLat - 2.8) * 0.018, 0, 0.28);
            if (dir >= 0) {
              a.state.sidepodDamageR = Math.min(1, a.state.sidepodDamageR + dmg);
              a.state.suspensionDamage[1] = Math.min(1, a.state.suspensionDamage[1] + dmg * 0.65);
              a.state.frontWingDamageR = Math.min(1, a.state.frontWingDamageR + dmg * 0.4);
              b.state.sidepodDamageL = Math.min(1, b.state.sidepodDamageL + dmg);
              b.state.suspensionDamage[0] = Math.min(1, b.state.suspensionDamage[0] + dmg * 0.65);
              b.state.frontWingDamageL = Math.min(1, b.state.frontWingDamageL + dmg * 0.4);
            } else {
              a.state.sidepodDamageL = Math.min(1, a.state.sidepodDamageL + dmg);
              a.state.suspensionDamage[0] = Math.min(1, a.state.suspensionDamage[0] + dmg * 0.65);
              a.state.frontWingDamageL = Math.min(1, a.state.frontWingDamageL + dmg * 0.4);
              b.state.sidepodDamageR = Math.min(1, b.state.sidepodDamageR + dmg);
              b.state.suspensionDamage[1] = Math.min(1, b.state.suspensionDamage[1] + dmg * 0.65);
              b.state.frontWingDamageR = Math.min(1, b.state.frontWingDamageR + dmg * 0.4);
            }
            if (closingLat > 11.5) {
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
      const penA = this.raceFinished ? (a.state.timePenaltySec * avgRaceSpeedMs) / lenM : 0;
      const penB = this.raceFinished ? (b.state.timePenaltySec * avgRaceSpeedMs) / lenM : 0;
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
