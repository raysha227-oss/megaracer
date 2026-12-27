import type { AssistMode, RaceFlag, SectorStatus, SessionMode, TimingTowerEntry, WeatherState } from '../hud/hudTypes';
import type { CarState, DriverInput, PitState, TeamPerfTraits } from '../physics/types';
import { createInitialCarState } from '../physics/types';
import { stepCarPhysics, syncWorldFromTrack, isOnPitRoadSurface, clamp, type TrackPhysicsContext } from '../physics/f1Physics';
import { deltaT, forwardDeltaT, isInRangeT, wrapT, type FrenetSample, type TrackData2026, type TrackRuntime2026 } from '../track/trackRuntime2026';
import type { RaceEngineer } from '../radio/raceEngineer';
import type { QualifyingGridSlot } from '../hub/SessionHub';

function isInsidePitLane(pitState: PitState): boolean {
  return (
    pitState === 'FAST_LANE' ||
    pitState === 'BOX_TURN_IN' ||
    pitState === 'SERVICING' ||
    pitState === 'BOX_RELEASE' ||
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
  public scSpeedMs = 46;
  public scWheelSpin = 0;
  public scPhase: 'NONE' | 'DEPLOYED' | 'IN_THIS_LAP' = 'NONE';
  public incidentSector: 1 | 2 | 3 | null = null;
  public noOvertakeWarning: string | null = null;
  private neutralizedOrder = new Map<string, number>();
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
  }) {
    this.sessionMode = opts.sessionMode;
    this.totalLaps = opts.totalLaps;
    this.track = opts.track;
    this.engineer = opts.engineer;
    this.assistMode = opts.assistMode ?? 'BALANCED';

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
    const pitSpanT = forwardDeltaT(pit.entryT, pit.exitLineT);
    const numTeams = Math.max(1, opts.teams.length);

    for (let teamIdx = 0; teamIdx < opts.teams.length; teamIdx++) {
      const team = opts.teams[teamIdx];
      const boxFrac = numTeams > 1 ? 0.28 + (teamIdx / (numTeams - 1)) * 0.48 : 0.52;
      const teamBoxT = wrapT(pit.entryT + boxFrac * pitSpanT);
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
            compound: isPlayer ? 'SOFT' : (drv.number % 2 === 0 ? 'SOFT' : 'MEDIUM'),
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
          startReactionSec: 0.10 + Math.random() * 0.085,
          fakePitAnnounced: false,
          bestQualiLapSec: null,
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
    // Maps Monza (low avgCurv ~0.0038 -> ~14.5 s/km = 84s) to Monaco (high avgCurv ~0.015 -> ~21.5 s/km = 72s)
    const secPerKm = clamp(12.2 + avgCurv * 620, 14.3, 21.8);
    const baseEstLapSec = opts.track.data.lengthKm * secPerKm;
    this.avgLapSpeedMs = lenM / Math.max(40, baseEstLapSec);
    if (opts.sessionMode === 'RACE') {
      // Authentic 2x2 standing starting grid safely behind the start gantry
      const spacingM = 8.2;
      for (let i = 0; i < flat.length; i++) {
        const r = flat[i];
        const backM = (i + 1) * spacingM + 4;
        r.state.t = wrapT(1.0 - backM / lenM);
        r.state.lateralOffset = i % 2 === 0 ? -2.8 : 2.8;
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
      // PRACTICE & QUALIFYING: Stagger all 22 cars evenly around the circuit so everyone runs clear laps!
      const aiList = flat.filter((r) => !r.isPlayer);
      const numAi = Math.max(1, aiList.length);
      for (let aiIdx = 0; aiIdx < aiList.length; aiIdx++) {
        const r = aiList[aiIdx];
        const startT = wrapT(0.055 + (aiIdx / numAi) * 0.865);
        let maxAbsC = 0;
        for (const dm of [0, 25, 50, 75]) {
          opts.track.sampleAt(wrapT(startT + dm / lenM), this.tmpSample);
          maxAbsC = Math.max(maxAbsC, Math.abs(this.tmpSample.curv));
        }
        const safeCorner =
          maxAbsC > 0.0022 ? Math.sqrt((17.8 * 0.85) / Math.max(0.001, maxAbsC)) * 0.65 : 54;
        const startSpeedMs = clamp(safeCorner, 18, 54);
        r.state.t = startT;
        r.state.lateralOffset = 0;
        r.preferredLane = (aiIdx % 3 - 1) * 1.1;
        r.state.lap = 1;
        r.state.totalProgress = startT;
        r.state.speedMs = startSpeedMs;
        r.state.vLong = startSpeedMs;
        r.state.lapTimeSec = 0;
        r.state.tcAbsLevel = 'LOW';

        // Seed ~12 AI drivers with realistic provisional banker times for authentic live tower
        if (aiIdx % 7 !== 0 && aiIdx % 5 !== 0) {
          const paceFactor = r.paceMult * (0.55 * r.state.teamPerf.highSpeedCorner + 0.45 * r.state.teamPerf.straightLine);
          const banker = baseEstLapSec * (1.03 - (paceFactor - 0.90) * 0.14) + Math.random() * 0.35;
          r.state.bestLapSec = banker;
          if (opts.sessionMode === 'QUALIFYING') r.bestQualiLapSec = banker;
          if (this.fastestLapSec === null || banker < this.fastestLapSec) this.fastestLapSec = banker;
          if (opts.sessionMode === 'QUALIFYING' && (this.fastestQualiSec === null || banker < this.fastestQualiSec)) {
            this.fastestQualiSec = banker;
          }
        }
        syncWorldFromTrack(r.state, this.physicsCtx);
        this.racers.push(r);
      }

      // Player rolls onto an open 145m run-up before Start/Finish to begin their flying lap cleanly!
      const pBackM = 145;
      this.player.state.t = wrapT(1.0 - pBackM / lenM);
      this.player.state.lateralOffset = 0;
      this.player.preferredLane = 0;
      this.player.state.lap = 1;
      this.player.state.totalProgress = -pBackM / lenM;
      this.player.state.speedMs = 38;
      this.player.state.vLong = 38;
      this.player.state.tcAbsLevel = this.assistMode === 'SIM' ? 'OFF' : this.assistMode === 'EASY' ? 'HIGH' : 'LOW';
      syncWorldFromTrack(this.player.state, this.physicsCtx);
      this.racers.push(this.player);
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

  public deploySafetyCar(sector: 1 | 2 | 3, durationSec = 26, nowMs = performance.now()): void {
    this.scTimerSec = durationSec;
    this.scActive = true;
    this.scPhase = 'DEPLOYED';
    this.incidentSector = sector;
    this.flag = 'SC';
    this.vscTimerSec = 0;
    this.vscDeltaSec = null;
    this.scLatOffset = 0;
    this.noOvertakeWarning = 'NO OVERTAKING';
    this.illegalOvertakeDriverId = null;
    this.illegalOvertakeGraceSec = 0;
    const sorted = [...this.racers]
      .filter((r) => !r.state.retired && !isInsidePitLane(r.state.pitState))
      .sort((a, b) => b.state.totalProgress - a.state.totalProgress);
    const playerRank = sorted.indexOf(this.player);
    const anchor = playerRank >= 0 && playerRank < 6 ? this.player : sorted[0] ?? this.player;
    this.scT = wrapT(anchor.state.t + (anchor.isPlayer ? 65 : 72) / this.track.lengthMeters);
    this.scSpeedMs = 44;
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
        this.flag = 'GREEN';
        for (const r of this.racers) {
          if (r.isPlayer) continue;
          r.state.launchTorqueMult = clamp(1.15 + (r.paceMult - 0.97) * 0.8 + (Math.random() - 0.5) * 0.06, 1.11, 1.24);
          r.state.launchEffectTimerSec = 1.65;
          r.state.launchWheelspin = 0.08;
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
    if (this.scTimerSec > 0) {
      this.scTimerSec -= stepDt;
      this.scActive = true;
      this.flag = 'SC';
      this.vscDeltaSec = null;
      this.track.sampleAt(this.scT, this.tmpSample);
      this.scSpeedMs = clamp(54 - Math.abs(this.tmpSample.curv) * 620, 24, 52);
      this.scT = wrapT(this.scT + (this.scSpeedMs / this.track.lengthMeters) * stepDt);
      this.scWheelSpin -= (this.scSpeedMs / 0.34) * stepDt;
      if (this.scTimerSec <= 5.5) {
        this.scPhase = 'IN_THIS_LAP';
        const pitDir = this.track.data.pitLane.side === 'right' ? 1 : -1;
        const scHalfW = this.track.getHalfWidthAt(this.scT);
        const targetLat = pitDir * scHalfW * 0.48;
        this.scLatOffset += (targetLat - this.scLatOffset) * Math.min(1, 0.8 * stepDt);
      } else {
        this.scPhase = 'DEPLOYED';
        this.scLatOffset += (0 - this.scLatOffset) * Math.min(1, 1.5 * stepDt);
      }
      speedCap = 54;
      if (this.scTimerSec <= 0) {
        this.scActive = false;
        this.scPhase = 'NONE';
        this.scLatOffset = 0;
        this.incidentSector = null;
        this.noOvertakeWarning = null;
        this.neutralizedOrder.clear();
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
        // FIA VSC infringement check: negative delta below -0.5s at VSC end -> +5s penalty
        if (this.vscDeltaSec < -0.5 && !autopilotActive) {
          this.player.state.timePenaltySec += 5;
        }
        this.vscDeltaSec = null;
        this.incidentSector = null;
        this.noOvertakeWarning = null;
        this.neutralizedOrder.clear();
        this.illegalOvertakeDriverId = null;
        this.illegalOvertakeGraceSec = 0;
        this.flag = 'GREEN';
      }
    } else if (this.yellowTimerSec > 0) {
      this.yellowTimerSec -= stepDt;
      this.vscDeltaSec = null;
      this.noOvertakeWarning = 'NO OVERTAKING';
      this.flag = 'YELLOW';
      if (this.yellowTimerSec <= 0) {
        this.incidentSector = null;
        this.noOvertakeWarning = null;
        this.flag = 'GREEN';
      }
    } else if (this.raceFinished) {
      this.vscDeltaSec = null;
      this.noOvertakeWarning = null;
      this.flag = 'CHEQUERED';
    } else {
      this.vscDeltaSec = null;
      this.noOvertakeWarning = null;
      if (this.flag !== 'BLACK_WHITE') {
        let playerBlue = false;
        if (
          this.sessionMode === 'RACE' &&
          !isInsidePitLane(this.player.state.pitState) &&
          !this.player.state.retired
        ) {
          const lenM = this.track.lengthMeters;
          for (let i = 0; i < this.racers.length; i++) {
            const o = this.racers[i];
            if (o.isPlayer || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
            if (o.state.totalProgress - this.player.state.totalProgress > 0.65) {
              const behindM = forwardDeltaT(o.state.t, this.player.state.t) * lenM;
              if (behindM > 0 && behindM < 60) {
                playerBlue = true;
                break;
              }
            }
          }
        }
        if (playerBlue) {
          this.flag = 'BLUE';
          this.noOvertakeWarning = 'BLUE FLAG — LET FASTER CAR PASS';
        } else {
          this.flag = 'GREEN';
        }
      }
    }
    this.physicsCtx.speedCapMs = speedCap;

    // 4. Advance Every Car (Player + 21 AI)
    const drsZones = this.track.data.drsZones ?? [];
    const otDetT = this.track.data.overtakeDetectionT ?? drsZones[0]?.detectionT;
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      const prevT = r.state.t;
      const prevLap = r.state.lap;
      const prevTotalProgress = r.state.totalProgress;

      // Smooth slipstream behind car directly ahead within 34 m & lateral 2.6 m
      this.physicsCtx.slipstreamBonus = this.computeSlipstream(r);
      this.physicsCtx.rewardPitBonusSec = r.isPlayer ? this.engineer.rewards.pitStopBonusSec : 0;
      this.track.sampleAt(r.state.t, this.tmpSample);
      this.physicsCtx.roadCurvature = this.tmpSample.curv;
      // Decrement FIA stewards collision penalty cooldown
      r.state.collisionPenaltyCooldownSec = Math.max(0, (r.state.collisionPenaltyCooldownSec ?? 0) - stepDt);

      // 2026 FIA Active Aero Straight Mode (SM): STRICTLY inside published FIA zones only!
      const drsZone = this.track.getDrsZoneAt(r.state.t);
      const smZone = Boolean(drsZone);
      const canUseSm = this.weather !== 'WET' && this.flag === 'GREEN' && (r.state.pitState === 'ON_TRACK' || r.state.pitState === 'REQUESTED');
      if (smZone && canUseSm) {
        r.state.drsAvailable = true;
      } else {
        r.state.drsAvailable = false;
        r.state.drsActive = false;
        if (!smZone && r.isPlayer) this.playerManualDrsClosedZone = -1;
      }
      if (this.flag === 'SC' || this.flag === 'VSC' || this.weather === 'WET') {
        r.state.overtakeEligible = false;
        r.state.overtakeActive = false;
      }
      this.physicsCtx.drsZoneActive = r.state.drsAvailable;
      this.physicsCtx.overtakeEligible = r.state.overtakeEligible;

      if (r.isPlayer && !autopilotActive) {
        this.physicsCtx.assistMode = this.assistMode;
        this.physicsCtx.steerSensMult = steerSensMult;
        this.physicsCtx.isPlayer = true;
        // Track manual close via F so auto-SM in BALANCED/EASY never fights the driver
        const zoneKey = drsZone ? drsZone.index : 99;
        if (playerInput.toggleDrs && r.state.drsActive && smZone) {
          this.playerManualDrsClosedZone = zoneKey;
        } else if (
          this.assistMode !== 'SIM' &&
          r.state.drsAvailable &&
          !r.state.drsActive &&
          smZone &&
          this.playerManualDrsClosedZone !== zoneKey &&
          playerInput.throttle > 0.72 &&
          playerInput.brake < 0.05 &&
          Math.abs(playerInput.steer) < 0.32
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
        this.computeAiInput(r, stepDt, nowMs);
        if (r.isPlayer && autopilotActive && playerInput.togglePit) {
          this.aiInput.togglePit = true;
        }
        stepCarPhysics(r.state, this.aiInput, this.physicsCtx, stepDt);
        if (r.isPlayer && autopilotActive) r.state.lapInvalidated = true;
      }

      // 2026 FIA Overtake Mode single Detection Line Check (<= 1.0s chasing car gets +0.5 MJ/lap & 350 kW up to 337 km/h)
      if (otDetT !== undefined && this.crossedT(prevT, r.state.t, otDetT)) {
        if (this.weather !== 'WET' && this.flag === 'GREEN' && this.sessionMode === 'RACE' && r.state.lap >= 1 && r.state.totalRaceTimeSec > 10) {
          r.state.overtakeEligible = this.getGapToAheadSec(r) <= 1.0;
        } else {
          r.state.overtakeEligible = false;
        }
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

      // Lap Completion (guard staggered Practice/Quali AI out-laps against bogus partial-lap times)
      if (r.state.lap > prevLap) {
        const lapTime = r.state.lapTimeSec;
        const isAiStaggeredOutLap = !r.isPlayer && this.sessionMode !== 'RACE' && prevLap === 1;
        const minFullLapSec = Math.max(30, this.track.data.lengthKm * 11.5);
        const countsAsFullLap = !isAiStaggeredOutLap && lapTime >= minFullLapSec;

        if (countsAsFullLap) {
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
            const finished = this.sessionMode !== 'PRACTICE' && r.state.lap > this.totalLaps;
            if (finished) this.raceFinished = true;
            this.engineer.onLapCompleted({
              lapTimeSec: lapTime,
              lapInvalidated: !valid,
              position: this.getPlayerPosition(),
              isRaceFinish: finished,
              nowMs,
            });
          }
        } else if (r.isPlayer && lapTime > 20) {
          const finished = this.sessionMode !== 'PRACTICE' && r.state.lap > this.totalLaps;
          if (finished) this.raceFinished = true;
          this.engineer.onLapCompleted({
            lapTimeSec: lapTime,
            lapInvalidated: true,
            position: this.getPlayerPosition(),
            isRaceFinish: finished,
            nowMs,
          });
        }

        r.state.lapTimeSec = 0;
        r.state.lapHarvestedMj = 0;
        r.state.sectorStartSec = 0;
        r.state.currentSectorIdx = 0;
        r.state.lapInvalidated = false;
        r.defendUsed = false;
        r.fakePitAnnounced = false;
      }

      // FIA Track Limits Detection (all 4 wheels outside white line)
      this.checkTrackLimits(r);

      // Organic Mechanical Reliability Check (AI weighted by real 2026 reliability; capped at 3 per race)
      if (
        !r.isPlayer &&
        !r.state.retired &&
        this.sessionMode === 'RACE' &&
        r.state.lap >= 2 &&
        this.aiRetirementCount < 3 &&
        Math.random() < (r.reliabilityPu + r.reliabilityChassis) * 0.0038 * stepDt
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

    // 4c. Strict FIA VSC / Safety Car NO-OVERTAKING Enforcement
    this.enforceNoOvertaking(stepDt, autopilotActive, nowMs);

    // 5. Car-to-Car Solid Collisions (skip ghosted/pit/cleared retired cars)
    this.resolveCollisions();
  }

  private enforceNoOvertaking(stepDt: number, autopilotActive: boolean, nowMs: number): void {
    if (this.flag !== 'SC' && this.flag !== 'VSC') {
      this.illegalOvertakeDriverId = null;
      this.illegalOvertakeGraceSec = 0;
      return;
    }
    if (autopilotActive || this.player.state.retired || isInsidePitLane(this.player.state.pitState)) {
      this.noOvertakeWarning = 'NO OVERTAKING';
      return;
    }
    const lenM = this.track.lengthMeters;
    let illegalId: string | null = null;
    let illegalCode = '';

    // 1. Never overtake the Aston Martin Vantage GT3 Safety Car while deployed
    if (this.scActive && this.scPhase === 'DEPLOYED') {
      const aheadOfSc = deltaT(this.scT, this.player.state.t) * lenM;
      if (aheadOfSc > 3.0 && aheadOfSc < 120) {
        illegalId = '__SC__';
        illegalCode = 'SAFETY CAR';
      }
    }

    // 2. Never overtake cars that were ahead when VSC/SC neutralized the race
    if (!illegalId) {
      const playerRank = this.neutralizedOrder.get(this.player.driverId);
      if (playerRank !== undefined) {
        for (let i = 0; i < this.racers.length; i++) {
          const o = this.racers[i];
          if (o.isPlayer || o.state.retired || isInsidePitLane(o.state.pitState)) continue;
          const oRank = this.neutralizedOrder.get(o.driverId);
          if (oRank === undefined || oRank >= playerRank) continue;
          if ((this.player.state.totalProgress - o.state.totalProgress) * lenM > 4.5 && o.state.speedMs > 14) {
            illegalId = o.driverId;
            illegalCode = o.driverCode;
            break;
          }
        }
      }
    }

    if (illegalId) {
      this.noOvertakeWarning =
        illegalId === '__SC__' ? 'DO NOT PASS SAFETY CAR' : `NO OVERTAKING · GIVE BACK TO ${illegalCode}`;
      if (this.illegalOvertakeDriverId !== illegalId) {
        this.illegalOvertakeDriverId = illegalId;
        this.illegalOvertakeGraceSec = 4.5;
        this.engineer.reportNoOvertake?.(
          illegalId === '__SC__'
            ? 'Do not pass the safety car — drop back immediately.'
            : `No overtaking under the flag — give the place back to ${illegalCode}.`,
          nowMs
        );
      }
      this.illegalOvertakeGraceSec -= stepDt;
      if (this.illegalOvertakeGraceSec <= 0) {
        this.player.state.timePenaltySec += 5;
        this.engineer.reportPenalty(
          5,
          illegalId === '__SC__' ? 'PASSING THE SAFETY CAR' : 'OVERTAKING UNDER SAFETY CAR',
          nowMs
        );
        this.captureNeutralizedOrder();
        this.illegalOvertakeDriverId = null;
        this.illegalOvertakeGraceSec = 0;
      }
    } else {
      this.illegalOvertakeDriverId = null;
      this.illegalOvertakeGraceSec = 0;
      this.noOvertakeWarning = 'NO OVERTAKING';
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
    if (Math.abs(deltaT(r.state.lastLimitFlagT, r.state.t)) < 0.035) return;
    if (this.sessionMode === 'QUALIFYING' || this.sessionMode === 'PRACTICE') {
      r.state.lastLimitFlagT = r.state.t;
      r.state.lapInvalidated = true;
    } else if (r.state.speedMs > 15) {
      r.state.lastLimitFlagT = r.state.t;
      r.state.trackLimitWarnings += 1;
      r.state.lapInvalidated = true;
      if (r.isPlayer) {
        if (r.state.trackLimitWarnings === 3) this.flag = 'BLACK_WHITE';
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
      if (other === car || other.state.retired || isInsidePitLane(other.state.pitState)) continue;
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
      if (o === self || isInsidePitLane(o.state.pitState)) continue;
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
    const weatherPace = this.weather === 'WET' ? 0.74 * r.wetSkill : this.weather === 'DAMP' ? 0.87 * r.wetSkill : 1.0;
    const basePace = r.isPlayer ? 1.015 : clamp(0.965 + (r.paceMult - 0.95) * 0.72, 0.96, 1.035) * weatherPace;
    const noOvertakeFlag = this.flag === 'YELLOW' || this.flag === 'SC' || this.flag === 'VSC';

    // Sample current curvature + look-ahead + behind for authentic out-in-out racing line!
    this.track.sampleAt(r.state.t, this.tmpSample);
    const curvNow = this.tmpSample.curv;
    this.track.sampleAt(wrapT(r.state.t + 12 / lenM), this.tmpSample);
    const curv12 = this.tmpSample.curv;
    this.track.sampleAt(wrapT(r.state.t + 36 / lenM), this.tmpSample);
    const curvAhead36 = this.tmpSample.curv;
    this.track.sampleAt(wrapT(r.state.t - 24 / lenM), this.tmpSample);
    const curvBack24 = this.tmpSample.curv;
    const curvLook = curvNow * 0.62 + curv12 * 0.38;

    // Multi-horizon braking look-ahead matched 1:1 to real 2026 F1 lateral G & braking envelope
    let targetSpeed = Math.min(108, this.physicsCtx.speedCapMs ?? 108);
    const gripScale =
      (r.state.tyreWear > 0.68 ? 0.86 : 1.0) *
      weatherPace *
      (Math.abs(r.state.lateralOffset) > halfW + 0.6 ? 0.72 : 1.0);
    const tyreGripScale = gripScale * r.state.compoundGrip;
    const mechG = 18.4 * (r.state.teamPerf.mechGrip ?? r.state.teamPerf.lowSpeedCorner) * tyreGripScale * 0.96;
    const aeroDf = r.state.teamPerf.aeroDownforce ?? r.state.teamPerf.highSpeedCorner;
    const driverCornerScale = clamp(basePace, 0.955, 1.035);
    const horizDist = [0, 4, 8, 13, 19, 26, 34, 44, 56, 70, 86, 104, 124, 146, 170, 196, 224, 254, 286];
    for (let h = 0; h < horizDist.length; h++) {
      const dm = horizDist[h];
      this.track.sampleAt(wrapT(r.state.t + dm / lenM), this.tmpSample);
      const c0 = Math.abs(this.tmpSample.curv);
      let absC = c0;
      if (c0 > 0.003) {
        this.track.sampleAt(wrapT(r.state.t + (dm - 8) / lenM), this.tmpSample);
        const cm = Math.abs(this.tmpSample.curv);
        this.track.sampleAt(wrapT(r.state.t + (dm + 8) / lenM), this.tmpSample);
        const cp = Math.abs(this.tmpSample.curv);
        // Never dilute peak curvature on sharp hairpins/chicanes!
        absC = c0 > 0.025 ? Math.max(c0, 0.88 * Math.max(cm, cp)) : c0 * 0.7 + (cm + cp) * 0.15;
      }
      if (absC < 0.0020) continue;
      // 2-pass iterative corner speed solve accounting for loadSens & speed-squared aero downforce
      let vIter = Math.sqrt(mechG / Math.max(0.001, absC - 0.0046 * tyreGripScale));
      for (let pass = 0; pass < 2; pass++) {
        const vc = clamp(vIter, 10, 104);
        const aeroLat = 3.32 * 9.81 * aeroDf * Math.min(1.52, (vc / 75) * (vc / 75)) * tyreGripScale * 0.89;
        vIter = Math.sqrt((mechG + aeroLat) / absC);
      }
      const marginMult = (absC > 0.065 ? 0.93 : absC > 0.032 ? 0.965 : 0.995) * driverCornerScale;
      const safeCornerMs = clamp(vIter * marginMult, 11.5, 106);
      const vMid = 0.5 * (r.state.speedMs + safeCornerMs);
      const aeroMid = 3.32 * Math.min(1.52, (vMid / 75) * (vMid / 75));
      const decel = clamp((18.0 + 4.1 * aeroMid) * Math.min(1.18, gripScale) * (absC > 0.055 ? 0.90 : 0.95), 21.0, 48.0);
      const bufferM = absC > 0.055 ? 5.5 : 3.5;
      const entryAllowance = Math.sqrt(safeCornerMs * safeCornerMs + 2 * decel * Math.max(0, dm - bufferM));
      targetSpeed = Math.min(targetSpeed, entryAllowance);
    }
    if (this.physicsCtx.speedCapMs !== undefined) {
      targetSpeed = Math.min(targetSpeed, this.physicsCtx.speedCapMs);
    }
    if (this.scActive && this.scPhase === 'DEPLOYED' && !r.isPlayer) {
      const scDist = deltaT(r.state.t, this.scT) * lenM;
      if (scDist > 0 && scDist < 95) {
        const scFactor = scDist < 16 ? 0.65 : scDist < 28 ? 0.90 : 1.02;
        targetSpeed = Math.min(targetSpeed, this.scSpeedMs * scFactor);
      }
    }

    // Determine AI state
    const distFromStart = r.state.totalProgress * lenM;
    const edgePad = halfW < 5.0 ? 1.25 : 1.55;
    if (distFromStart < 130 && this.sessionMode === 'RACE') {
      r.brain = 'START_AVOID';
    } else if (r.errorTimerSec > 0) {
      r.brain = 'ERROR_RECOVERY';
      r.errorTimerSec -= dt;
    } else if (r.state.pitState !== 'ON_TRACK' || (r.state.tyreWear > 0.68 && r.state.lap < this.totalLaps && this.totalLaps - r.state.lap >= 1)) {
      r.brain = 'PIT_STRATEGY';
    } else {
      r.brain = 'RACE_AND_DEFEND';
    }

    // Authentic out-in-out racing line target strictly within track white lines
    let steerTargetLat = clamp(r.preferredLane * 0.45, -(halfW - edgePad), halfW - edgePad);
    if (r.brain === 'RACE_AND_DEFEND') {
      const absNow = Math.abs(curvNow);
      const absAhead = Math.abs(curvAhead36);
      const absBack = Math.abs(curvBack24);
      if (absNow > 0.010) {
        steerTargetLat = Math.sign(curvNow) * Math.min(halfW - edgePad, halfW * 0.68);
      } else if (absAhead > 0.015) {
        steerTargetLat = -Math.sign(curvAhead36) * Math.min(halfW - edgePad - 0.1, halfW * 0.54);
      } else if (absBack > 0.014) {
        steerTargetLat = -Math.sign(curvBack24) * Math.min(halfW - edgePad - 0.1, halfW * 0.50);
      }
      steerTargetLat = clamp(steerTargetLat, -(halfW - edgePad), halfW - edgePad);
    }

    let closestAhead: GridRacer | null = null;
    let closestDist = 999;
    let closestAheadAny: GridRacer | null = null;
    let closestAheadAnyDist = 999;
    let closestBehind: GridRacer | null = null;
    let closestBehindDist = 999;
    let alongsideLeft: GridRacer | null = null;
    let alongsideRight: GridRacer | null = null;
    let leaderProgress = r.state.totalProgress;
    for (let i = 0; i < this.racers.length; i++) {
      const o = this.racers[i];
      if (o.state.totalProgress > leaderProgress) leaderProgress = o.state.totalProgress;
      if (o === r || o.state.retiredCleared || isInsidePitLane(o.state.pitState)) continue;
      const dLongSigned = deltaT(r.state.t, o.state.t) * lenM;
      const dLatSigned = o.state.lateralOffset - r.state.lateralOffset;
      const latDiff = Math.abs(dLatSigned);
      if (dLongSigned > 1.5 && dLongSigned < 42 && latDiff < 2.55) {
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
      if (Math.abs(dLongSigned) < 5.6 && latDiff < 4.5) {
        if (dLatSigned < 0) alongsideLeft = o;
        else alongsideRight = o;
      }
    }

    // Blue-flag yielding for lapped backmarkers
    if (!r.isPlayer && leaderProgress - r.state.totalProgress > 0.65 && this.sessionMode === 'RACE') {
      for (let i = 0; i < this.racers.length; i++) {
        const o = this.racers[i];
        if (o === r || isInsidePitLane(o.state.pitState)) continue;
        const behindM = forwardDeltaT(o.state.t, r.state.t) * lenM;
        if (behindM > 2 && behindM < 45 && o.state.totalProgress > r.state.totalProgress + 0.5) {
          const yieldLat = o.state.lateralOffset >= 0 ? -(halfW - 1.8) : halfW - 1.8;
          if (this.isLaneClear(r, yieldLat, -10, 14, 2.2)) steerTargetLat = yieldLat;
          targetSpeed *= 0.78;
          break;
        }
      }
    }

    // Start-line edge defense: cover player trying to blitz around the outside in the first 180m
    if (
      !r.isPlayer &&
      !noOvertakeFlag &&
      this.sessionMode === 'RACE' &&
      distFromStart < 180 &&
      !alongsideLeft &&
      !alongsideRight &&
      Math.abs(curvNow) < 0.010
    ) {
      const pBehindM = deltaT(this.player.state.t, r.state.t) * lenM;
      if (pBehindM > 3.5 && pBehindM < 22 && Math.abs(this.player.state.lateralOffset) > halfW * 0.45) {
        const coverLat = clamp(Math.sign(this.player.state.lateralOffset) * Math.min(halfW - 2.1, Math.abs(this.player.state.lateralOffset)), -(halfW - 2.1), halfW - 2.1);
        if (this.isLaneClear(r, coverLat, -6.5, 9.0, 2.35)) {
          steerTargetLat = coverLat;
        }
      }
    }

    // Smart FIA-legal 1-move defensive blocking (AI only, never alongside a rival!)
    r.defendHoldSec = Math.max(0, r.defendHoldSec - dt);
    r.defendCooldownSec = Math.max(0, r.defendCooldownSec - dt);
    if (!r.isPlayer && !noOvertakeFlag && r.brain === 'RACE_AND_DEFEND') {
      if (r.defendHoldSec > 0) {
        steerTargetLat = r.defendLane;
      } else if (
        closestBehind &&
        !alongsideLeft &&
        !alongsideRight &&
        r.defendCooldownSec <= 0 &&
        Math.abs(curvNow) < 0.014
      ) {
        // Sample ahead curvature to cover the inside of the approaching corner or mirror the attacker's lane
        this.track.sampleAt(wrapT(r.state.t + 85 / lenM), this.tmpSample);
        const cornerDir = Math.abs(this.tmpSample.curv) > 0.008 ? Math.sign(this.tmpSample.curv) : 0;
        const insideCover = cornerDir !== 0 ? cornerDir * Math.min(halfW - 2.2, halfW * 0.52) : closestBehind.state.lateralOffset;
        const blockLat = clamp(
          closestBehind.state.lateralOffset * (0.55 + r.defendSkill * 0.35) + insideCover * (0.45 - r.defendSkill * 0.35),
          -(halfW - 2.3),
          halfW - 2.3
        );
        if (this.isLaneClear(r, blockLat, -5.8, 8.0, 2.35)) {
          r.defendLane = blockLat;
          r.defendHoldSec = 1.3 + r.defendSkill * 0.8;
          r.defendCooldownSec = 3.6;
          steerTargetLat = blockLat;
        }
      }
    }

    // Slipstream towing on straights (tuck directly behind rival 14-46m ahead to harvest 0.22 tow!)
    if (
      !r.isPlayer &&
      !noOvertakeFlag &&
      r.brain === 'RACE_AND_DEFEND' &&
      r.defendHoldSec <= 0 &&
      closestAheadAny &&
      Math.abs(curvNow) < 0.008 &&
      (!closestAhead || closestDist > 16)
    ) {
      const towLat = clamp(closestAheadAny.state.lateralOffset, -(halfW - 2.0), halfW - 2.0);
      if (this.isLaneClear(r, towLat, -6, 12, 2.3)) {
        steerTargetLat = towLat;
      }
    }

    // Strict YELLOW / VSC / SC single-file no-overtaking against ANY moving car ahead (including player!)
    if (noOvertakeFlag && !r.isPlayer) {
      let flagAhead: GridRacer | null = null;
      let flagAheadDist = 999;
      for (let i = 0; i < this.racers.length; i++) {
        const o = this.racers[i];
        if (o === r || o.state.retired || isInsidePitLane(o.state.pitState) || o.state.speedMs < 10) continue;
        const dLong = deltaT(r.state.t, o.state.t) * lenM;
        if (dLong > 1.0 && dLong < 44.0 && dLong < flagAheadDist) {
          flagAheadDist = dLong;
          flagAhead = o;
        }
      }
      if (flagAhead) {
        const fMult = flagAheadDist < 10 ? 0.84 : flagAheadDist < 18 ? 0.94 : 0.985;
        targetSpeed = Math.min(targetSpeed, flagAhead.state.speedMs * fMult);
      }
    }

    // Hazard / Traffic Avoidance & Aggressive Inside-Dive Overtaking Discipline
    if (closestAhead) {
      const aheadSpeed = closestAhead.state.speedMs;
      const isStalled = closestAhead.state.retired || aheadSpeed < 10;
      const gapM = r.brain === 'START_AVOID' ? 6.5 : 8.0 + Math.min(9, r.state.speedMs * 0.12);
      const closing = r.state.speedMs - aheadSpeed;
      const ttc = closing > 0.8 ? closestDist / closing : 99;

      if (isStalled && closestDist < 38) {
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
          targetSpeed = Math.min(targetSpeed, aheadSpeed * 0.5);
        }
      } else if (!noOvertakeFlag && ttc < 1.35 && closestDist < 26 && !closestAhead.state.retired) {
        // Predictive collision avoidance: dive cleanly into clearest adjacent lane or brake early!
        const leftEv = closestAhead.state.lateralOffset - 3.1;
        const rightEv = closestAhead.state.lateralOffset + 3.1;
        if (leftEv > -(halfW - 1.6) && this.isLaneClear(r, leftEv, -7.0, 20, 2.5)) {
          steerTargetLat = leftEv;
        } else if (rightEv < halfW - 1.6 && this.isLaneClear(r, rightEv, -7.0, 20, 2.5)) {
          steerTargetLat = rightEv;
        } else {
          targetSpeed = Math.min(targetSpeed, aheadSpeed * 0.88);
        }
      } else if (!noOvertakeFlag && r.brain !== 'START_AVOID' && closestDist < 34 && targetSpeed > aheadSpeed + 0.6 && !closestAhead.state.retired) {
        // Prefer attacking the inside of the upcoming corner, scaled by driver aggression
        const nextCurvSign = Math.abs(curvAhead36) > 0.008 ? Math.sign(curvAhead36) : 0;
        const preferredPassDir =
          nextCurvSign !== 0 && r.aggression >= 0.78
            ? nextCurvSign
            : closestAhead.state.lateralOffset >= 0
              ? -1
              : 1;
        const primaryCand = clamp(closestAhead.state.lateralOffset + preferredPassDir * 3.1, -(halfW - 1.8), halfW - 1.8);
        const altCand = clamp(closestAhead.state.lateralOffset - preferredPassDir * 3.1, -(halfW - 1.8), halfW - 1.8);
        if (this.isLaneClear(r, primaryCand, -6.5, 24, 2.5)) {
          steerTargetLat = primaryCand;
          if (Math.abs(r.state.lateralOffset - closestAhead.state.lateralOffset) < 2.15 && closestDist < gapM) {
            targetSpeed = Math.min(targetSpeed, aheadSpeed + 0.6);
          }
        } else if (this.isLaneClear(r, altCand, -6.5, 24, 2.5)) {
          steerTargetLat = altCand;
        } else {
          targetSpeed = Math.min(targetSpeed, aheadSpeed * (closestDist < gapM ? 0.85 : 0.98));
        }
      } else if (closestDist < gapM + 10) {
        const brakeRatio = clamp((closestDist - 5.5) / Math.max(4, gapM), 0, 1);
        targetSpeed = Math.min(targetSpeed, aheadSpeed * (0.72 + 0.28 * brakeRatio));
      }
    }

    // Side-by-side corner respect: always leave 2.65m racing room & trim entry speed in corners!
    if (alongsideLeft) {
      steerTargetLat = Math.max(steerTargetLat, alongsideLeft.state.lateralOffset + 2.65);
      if (Math.abs(curvNow) > 0.012) targetSpeed *= 0.96;
    }
    if (alongsideRight) {
      steerTargetLat = Math.min(steerTargetLat, alongsideRight.state.lateralOffset - 2.65);
      if (Math.abs(curvNow) > 0.012) targetSpeed *= 0.96;
    }
    steerTargetLat = clamp(steerTargetLat, -(halfW - edgePad), halfW - edgePad);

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

    // Pit strategy & undercut response + occasional fake pit dummy (AI only)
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

      if (r.state.tyreWear > 0.68 || wantWeatherPit || coverUndercut) {
        r.state.nextCompound = this.weather === 'WET' ? 'WET' : this.weather === 'DAMP' ? 'INTER' : r.state.compound === 'SOFT' ? 'HARD' : 'MEDIUM';
        inp.togglePit = true;
        this.engineer.reportRivalPit(r.driverCode, 'BOXING', (r.state.totalProgress - this.player.state.totalProgress) * lenM / 65, nowMs);
      } else if (!r.fakePitAnnounced && isInRangeT(r.state.t, wrapT(pit.entryT - 0.08), pit.entryT) && Math.random() < r.fakePitProb * 0.04 * dt) {
        r.fakePitAnnounced = true;
        this.engineer.reportRivalPit(r.driverCode, 'FAKE_PIT', 2.0, nowMs);
      }
    }

    if (r.state.pitState === 'REQUESTED' || r.state.pitState === 'ENTERING') {
      const approachStartT = wrapT(pit.entryT - 220 / lenM);
      const diveStartT = wrapT(pit.entryT - 8 / lenM);
      if (isInRangeT(r.state.t, diveStartT, pit.entryLineT)) {
        steerTargetLat = pitDir * (halfW + 3.8);
        targetSpeed = Math.min(targetSpeed, (pit.speedLimitKmh / 3.6) * 0.96);
      } else if (isInRangeT(r.state.t, approachStartT, diveStartT)) {
        steerTargetLat = pitDir * (halfW - 1.2);
        targetSpeed = Math.min(targetSpeed, (pit.speedLimitKmh / 3.6) * 1.15);
      }
    }

    // AI & Autopilot timed turn-in inside FAST_LANE when reaching their team pit box!
    if (r.state.pitState === 'FAST_LANE') {
      if (r.state.pitTurnInCountdownSec !== null && r.state.pitTurnInCountdownSec <= 0.14) {
        inp.steer = pitDir * 0.85;
      } else {
        inp.steer = 0;
      }
      inp.throttle = 0.4;
      inp.brake = 0;
      return;
    }
    if (r.state.pitState === 'PIT_EXIT_TUNNEL') {
      inp.steer = 0;
      inp.throttle = 1.0;
      inp.brake = 0;
      return;
    }

    // Curvature-feedforward steering + yaw-rate ERROR damping matched 1:1 to physics rack!
    const L = r.state.teamPerf.wheelbaseM ?? 3.38;
    const aeroSq = Math.min(1.52, (r.state.speedMs / 75.0) * (r.state.speedMs / 75.0));
    const estLat = (18.4 + 3.32 * 9.81 * aeroSq) * 1.04;
    const ackAng = Math.atan((L * estLat) / Math.max(32, r.state.speedMs * r.state.speedMs));
    const hsTaper = 1.0 - 0.54 * clamp((r.state.speedMs - 36) / 48, 0, 1);
    const lowSpeedLockBonus = 0.12 * (1 - clamp((r.state.speedMs - 16) / 16, 0, 1));
    const maxFrontAngle = clamp(ackAng + 0.098 * 1.05 * hsTaper + lowSpeedLockBonus, 0.048, 0.60);
    const neededFrontAngle = Math.atan(curvLook * L);
    const ffNorm = clamp(neededFrontAngle / Math.max(0.045, maxFrontAngle), -0.92, 0.92);
    const speedRatio = clamp(r.state.speedMs / 98.5, 0, 1);
    const maxTargetHdg = 0.34 - 0.16 * speedRatio;
    const latGain = r.defendHoldSec > 0 ? 0.105 - 0.035 * speedRatio : 0.085 - 0.032 * speedRatio;
    const targetHeading = clamp((steerTargetLat - r.state.lateralOffset) * latGain, -maxTargetHdg, maxTargetHdg);
    // Natural driver counter-steer reflex + yaw-rate error damping (never fights intended corner rotation!)
    const counterSteer = clamp(r.state.slipAngle * 2.2, -0.50, 0.50);
    const targetYawRate = r.state.speedMs * curvLook;
    const pdCorrection = (targetHeading - r.state.headingOffset) * (3.2 + 1.2 * speedRatio) - (r.state.yawRate - targetYawRate) * 0.22 + counterSteer;
    inp.steer = clamp(ffNorm + pdCorrection, -1, 1);

    // Real driver catch-slide reflex: lift off both pedals if the rear begins to step out
    if (Math.abs(r.state.slipAngle) > 0.11 && r.state.speedMs > 12) {
      inp.throttle = 0;
      inp.brake = 0;
    } else if (r.state.speedMs > targetSpeed + 0.5) {
      inp.throttle = 0;
      const excess = r.state.speedMs - targetSpeed;
      const steerBrakeFade = excess > 4.0 ? 1.0 : 1.0 - 0.28 * clamp(Math.abs(inp.steer) - 0.40, 0, 0.60);
      inp.brake = clamp(excess * 0.62, 0.22, 1) * steerBrakeFade;
    } else if (r.state.speedMs > targetSpeed - 0.4) {
      inp.throttle = clamp(0.85 + (targetSpeed - r.state.speedMs) * 0.38, 0.62, 1.0);
      inp.brake = 0;
    } else {
      const slipMod = Math.max(0, Math.abs(r.state.slipAngle) - 0.09) * 1.6;
      const lockMod = r.state.speedMs > 16 ? Math.max(0, Math.abs(inp.steer) - 0.78) * 0.85 : 0;
      inp.throttle = clamp(1.0 - slipMod - lockMod, 0.70, 1.0);
      inp.brake = 0;
    }

    // Smart & visible AI ERS strategy + cyan rear deployment LED
    if (!r.isPlayer) {
      if (r.state.ersCharge < 22) r.state.ersSetting = 'HARVEST';
      else if (r.state.ersCharge > 45 || r.state.overtakeEligible || r.defendHoldSec > 0) r.state.ersSetting = 'DEPLOY';
      else r.state.ersSetting = 'BALANCED';
    }
    const speedKmh = r.state.speedMs * 3.6;
    const aiChasingOt = r.state.overtakeEligible;
    const aiLaunchDeploy = r.state.lap === 1 && distFromStart < 700 && speedKmh > 65 && r.state.ersCharge > 22;
    const aiCanDeployLead = !aiChasingOt && speedKmh > 75 && speedKmh < 295 && r.state.ersCharge > 16;
    const aiCanDeployChase = aiChasingOt && speedKmh > 70 && speedKmh < 342 && r.state.ersCharge > 10;
    const aiCanDeployDefend = r.defendHoldSec > 0 && speedKmh > 70 && speedKmh < (aiChasingOt ? 342 : 300) && r.state.ersCharge > 14;
    inp.deploy =
      !r.isPlayer &&
      !noOvertakeFlag &&
      inp.throttle > 0.72 &&
      Math.abs(curvNow) < 0.013 &&
      (aiLaunchDeploy || aiCanDeployChase || aiCanDeployDefend || aiCanDeployLead);
    inp.toggleDrs = r.state.drsAvailable && !r.state.drsActive && inp.brake < 0.05 && Math.abs(curvNow) < 0.007;
  }

  private resolveCollisions(): void {
    const n = this.racers.length;
    const lenM = this.track.lengthMeters;
    for (let i = 0; i < n; i++) {
      const a = this.racers[i];
      if (isInsidePitLane(a.state.pitState) || a.state.ghostTimerSec > 0 || a.state.retired) continue;
      for (let j = i + 1; j < n; j++) {
        const b = this.racers[j];
        if (isInsidePitLane(b.state.pitState) || b.state.ghostTimerSec > 0 || b.state.retired) continue;
        const dLong = deltaT(a.state.t, b.state.t) * lenM;
        const absLong = Math.abs(dLong);
        if (absLong > 4.9) continue;
        const dLat = b.state.lateralOffset - a.state.lateralOffset;
        const absLat = Math.abs(dLat);
        if (absLat > 2.02) continue;

        // Separate cleanly along the shallower overlap axis
        const penLat = 2.02 - absLat;
        const penLong = 4.9 - absLong;
        const relSpeedLong = a.state.speedMs - b.state.speedMs;

        if (penLong < penLat * 1.8) {
          // Longitudinal rear-end impact -> trailing car breaks FW, leading car damages RW + diffuser!
          const dir = dLong >= 0 ? 1 : -1; // +1 means b is ahead of a
          const pushT = (penLong * 0.52) / lenM;
          a.state.t = wrapT(a.state.t - dir * pushT);
          b.state.t = wrapT(b.state.t + dir * pushT);
          const closing = Math.abs(relSpeedLong);
          if (closing > 0.5) {
            const avg = (a.state.speedMs + b.state.speedMs) * 0.5;
            a.state.speedMs = a.state.speedMs * 0.65 + avg * 0.35;
            b.state.speedMs = b.state.speedMs * 0.65 + avg * 0.35;
            a.state.vLong = a.state.inReverse ? -a.state.speedMs : a.state.speedMs;
            b.state.vLong = b.state.inReverse ? -b.state.speedMs : b.state.speedMs;
          }
          if (closing > 5.5) {
            const dmg = clamp((closing - 5.0) * 0.018, 0, 0.32);
            const chaser = dir >= 0 ? a : b;
            const leader = dir >= 0 ? b : a;
            const sideRight = (dir >= 0 ? dLat : -dLat) >= 0;
            if (sideRight) chaser.state.frontWingDamageR = Math.min(1, chaser.state.frontWingDamageR + dmg);
            else chaser.state.frontWingDamageL = Math.min(1, chaser.state.frontWingDamageL + dmg);
            leader.state.rearWingDamage = Math.min(1, leader.state.rearWingDamage + dmg * 0.72);
            leader.state.floorDamage = Math.min(1, leader.state.floorDamage + dmg * 0.28);
            if (closing > 18) this.yellowTimerSec = Math.max(this.yellowTimerSec, 6);

            // FIA Stewards Penalty: rear-end contact (>9 m/s closing = +5s, >18 m/s = +10s)
            if (
              this.sessionMode === 'RACE' &&
              this.raceStarted &&
              chaser.state.lap >= 1 &&
              closing > 9.0 &&
              (chaser.state.collisionPenaltyCooldownSec ?? 0) <= 0
            ) {
              const pen = closing > 18.0 ? 10 : 5;
              chaser.state.timePenaltySec += pen;
              chaser.state.collisionPenaltyCooldownSec = 6.0;
              if (chaser.isPlayer) {
                this.engineer.reportPenalty?.(pen, 'CAUSING A COLLISION');
              }
            }
          }
        } else {
          // Lateral wheel-to-wheel rub -> sidepod + suspension + puncture damage on impacted flank!
          const dir = dLat >= 0 ? 1 : -1; // +1 means b is to the RIGHT of a
          const pushLat = penLat * 0.52 * dir;
          a.state.lateralOffset -= pushLat;
          b.state.lateralOffset += pushLat;
          a.state.vLat -= pushLat * 1.8;
          b.state.vLat += pushLat * 1.8;
          a.state.lateralVel = a.state.vLat;
          b.state.lateralVel = b.state.vLat;
          const relLat = Math.abs(a.state.vLat - b.state.vLat);
          if (relLat > 3.2) {
            const dmg = clamp((relLat - 2.8) * 0.018, 0, 0.28);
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
            if (relLat > 11.5) {
              a.state.puncture = true;
            }
            // FIA Stewards Penalty: hard lateral ram (>6.5 m/s)
            if (this.sessionMode === 'RACE' && this.raceStarted && a.state.lap >= 1 && relLat > 6.5) {
              const aggressor = Math.abs(a.state.vLat) >= Math.abs(b.state.vLat) ? a : b;
              if ((aggressor.state.collisionPenaltyCooldownSec ?? 0) <= 0) {
                aggressor.state.timePenaltySec += 5;
                aggressor.state.collisionPenaltyCooldownSec = 6.0;
                if (aggressor.isPlayer) {
                  this.engineer.reportPenalty?.(5, 'CAUSING A COLLISION');
                }
              }
            }
          }
        }
        // Keep cars strictly on their own side of the pit dividing wall after separation!
        const pit = this.track.data.pitLane;
        const pitDir = pit.side === 'right' ? 1 : -1;
        const wallTStart = wrapT(pit.entryLineT + 0.0022);
        const wallTEnd = wrapT(pit.exitLineT + 0.0005);
        for (const car of [a, b]) {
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

  public getStandings(): GridRacer[] {
    if (this.sessionMode === 'PRACTICE' || this.sessionMode === 'QUALIFYING') {
      return [...this.racers].sort((a, b) => {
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
    if (pIdx < 5) {
      for (let i = 0; i < Math.min(8, standings.length); i++) keepIdx.add(i);
    } else {
      for (let i = 0; i < Math.min(5, standings.length); i++) keepIdx.add(i);
      for (let i = Math.max(0, pIdx - 1); i <= Math.min(standings.length - 1, pIdx + 1); i++) {
        keepIdx.add(i);
      }
    }
    const sortedIndices = Array.from(keepIdx).sort((a, b) => a - b).slice(0, 8);
    const leaderBest = standings[0]?.state.bestLapSec ?? null;
    const leaderProg = standings[0]?.state.totalProgress ?? 0;
    const lenM = this.track.lengthMeters;

    return sortedIndices.map((idx) => {
      const r = standings[idx];
      let gapSec: number | null = null;
      if (idx > 0) {
        if (this.sessionMode === 'PRACTICE' || this.sessionMode === 'QUALIFYING') {
          if (leaderBest !== null && r.state.bestLapSec !== null) {
            gapSec = Math.max(0, r.state.bestLapSec - leaderBest);
          }
        } else {
          const distM = Math.max(0, (leaderProg - r.state.totalProgress) * lenM);
          gapSec = distM / Math.max(42, this.avgLapSpeedMs);
        }
      }
      return {
        pos: idx + 1,
        code: r.driverCode,
        teamHex: r.badgeHex,
        isPlayer: r.isPlayer,
        bestLapSec: r.state.bestLapSec,
        gapSec,
        inPit: r.state.pitState !== 'ON_TRACK' && r.state.pitState !== 'REQUESTED',
        outLap: r.state.bestLapSec === null && !r.state.retired,
        retired: r.state.retired,
      };
    });
  }

  public getQualifyingGrid(): QualifyingGridSlot[] {
    const sorted = [...this.racers].sort((a, b) => {
      const ta = a.bestQualiLapSec ?? a.state.bestLapSec ?? (90 + (1 - a.paceMult) * 14);
      const tb = b.bestQualiLapSec ?? b.state.bestLapSec ?? (90 + (1 - b.paceMult) * 14);
      return ta - tb;
    });
    return sorted.map((r, i) => ({
      position: i + 1,
      driverId: r.driverId,
      driverCode: r.driverCode,
      teamShortName: r.teamShortName,
      bestLapSec: r.bestQualiLapSec ?? r.state.bestLapSec ?? (90 + i * 0.14),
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
