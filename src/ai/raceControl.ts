import type { AssistMode, RaceFlag, SectorStatus, SessionMode, WeatherState } from '../hud/hudTypes';
import type { CarState, DriverInput, TeamPerfTraits } from '../physics/types';
import { createInitialCarState } from '../physics/types';
import { stepCarPhysics, clamp, type TrackPhysicsContext } from '../physics/f1Physics';
import { deltaT, forwardDeltaT, isInRangeT, wrapT, type FrenetSample, type TrackData2026, type TrackRuntime2026 } from '../track/trackRuntime2026';
import type { RaceEngineer } from '../radio/raceEngineer';
import type { QualifyingGridSlot } from '../hub/SessionHub';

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
  paceMult: number;
  wetSkill: number;
  errorRate: number;
  reliabilityPu: number;
  reliabilityChassis: number;
  undercutAggression: number;
  fakePitProb: number;
  state: CarState;
  brain: AiBrainState;
  preferredLane: number;
  defendUsed: boolean;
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
  public raceStarted = false;
  public raceFinished = false;
  public scActive = false;
  public scT = 0.05;
  public scTimerSec = 0;
  public vscTimerSec = 0;
  public yellowTimerSec = 0;

  public fastestLapSec: number | null = null;
  public fastestQualiSec: number | null = null;
  public overallBestSectors: [number | null, number | null, number | null] = [null, null, null];
  public personalBestSectors: [number | null, number | null, number | null] = [null, null, null];
  public playerSectorStatuses: [SectorStatus, SectorStatus, SectorStatus] = ['NONE', 'NONE', 'NONE'];

  public readonly sessionMode: SessionMode;
  public readonly totalLaps: number;
  public assistMode: AssistMode = 'EASY';
  private readonly track: TrackRuntime2026;
  private readonly engineer: RaceEngineer;
  private readonly weatherShiftLap: number;
  private readonly targetWeather: WeatherState;

  // Scratch structs (zero per-frame allocations)
  private readonly tmpSample: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
  private readonly aiInput: DriverInput = { throttle: 0, brake: 0, steer: 0, deploy: false, togglePit: false };
  private readonly physicsCtx: TrackPhysicsContext;

  constructor(opts: {
    sessionMode: SessionMode;
    totalLaps: number;
    track: TrackRuntime2026;
    teams: FullTeamEntry[];
    playerTeamId: string;
    playerDriverId: string;
    qualifyingGrid?: QualifyingGridSlot[];
    engineer: RaceEngineer;
    assistMode?: AssistMode;
  }) {
    this.sessionMode = opts.sessionMode;
    this.totalLaps = opts.totalLaps;
    this.track = opts.track;
    this.engineer = opts.engineer;
    this.assistMode = opts.assistMode ?? 'EASY';

    // Seed organic weather based on circuit geography
    const id = opts.track.data.id;
    if (id === 'spa' || id === 'silverstone' || id === 'interlagos' || id === 'suzuka' || id === 'sepang') {
      this.targetWeather = Math.random() < 0.65 ? 'DAMP' : 'WET';
      this.weatherShiftLap = Math.max(2, Math.floor(opts.totalLaps * 0.45));
    } else {
      this.targetWeather = Math.random() < 0.16 ? 'DAMP' : 'DRY';
      this.weatherShiftLap = Math.max(2, Math.floor(opts.totalLaps * 0.6));
    }

    this.physicsCtx = {
      lengthMeters: opts.track.lengthMeters,
      widthMeters: opts.track.widthMeters,
      getHalfWidthAt: (t) => opts.track.getHalfWidthAt(t),
      pitLane: opts.track.data.pitLane,
      weather: 'DRY',
      weatherGripMult: 1.0,
      slipstreamBonus: 0,
      speedCapMs: undefined,
      getSurfaceAt: (t, lat) => opts.track.getSurfaceAt(t, lat),
      rewardPitBonusSec: 0,
    };

    // Build all 22 entries (or solo+light traffic feel; full 22 grid for Race!)
    const flat: GridRacer[] = [];
    let playerRef: GridRacer | null = null;

    for (const team of opts.teams) {
      const colorHex = parseInt(team.livery.primary.replace('#', ''), 16);
      const secondaryHex = parseInt(team.livery.secondary.replace('#', ''), 16);
      const accentHex = parseInt(team.livery.accent.replace('#', ''), 16);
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
          paceMult: drv.paceMult,
          wetSkill: drv.wetSkill,
          errorRate: drv.errorRate,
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
          errorTimerSec: 0,
          wheelSpin: 0,
          startReactionSec: 0.16 + Math.random() * 0.34,
          fakePitAnnounced: false,
          bestQualiLapSec: null,
        };
        flat.push(r);
        if (isPlayer) playerRef = r;
      }
    }

    if (!playerRef) {
      playerRef = flat[0];
      playerRef.isPlayer = true;
    }
    this.player = playerRef;

    // Order grid: carry over Qualifying results when launching Race!
    if (opts.sessionMode === 'RACE' && opts.qualifyingGrid && opts.qualifyingGrid.length > 0) {
      const orderMap = new Map(opts.qualifyingGrid.map((s) => [s.driverId, s.position]));
      flat.sort((a, b) => (orderMap.get(a.driverId) ?? 99) - (orderMap.get(b.driverId) ?? 99));
    } else {
      // Natural team-pace stagger with player starting P10 in quick Race
      flat.sort((a, b) => b.paceMult * b.state.teamPerf.highSpeedCorner - a.paceMult * a.state.teamPerf.highSpeedCorner);
      const pIdx = flat.indexOf(this.player);
      if (opts.sessionMode === 'RACE' && pIdx >= 0) {
        flat.splice(pIdx, 1);
        flat.splice(Math.min(9, flat.length), 0, this.player);
      }
    }

    // Place grid slots safely behind start gantry without overlapping pit entry!
    const spacingM = 8.2;
    for (let i = 0; i < flat.length; i++) {
      const r = flat[i];
      const backM = (i + 1) * spacingM + 4;
      const startT = wrapT(1.0 - backM / opts.track.lengthMeters);
      r.state.t = opts.sessionMode === 'RACE' ? startT : wrapT(1.0 - ((i === 0 ? 12 : backM + 40) / opts.track.lengthMeters));
      r.state.lateralOffset = i % 2 === 0 ? -2.8 : 2.8;
      r.preferredLane = r.state.lateralOffset;
      r.state.lap = 1;
      // Ensure starting behind line counts totalProgress negative until crossing t=0
      r.state.totalProgress = -backM / opts.track.lengthMeters;
      if (opts.sessionMode !== 'RACE' && r.isPlayer) {
        r.state.speedMs = 28; // rolling start into hotlap/practice
        r.state.lateralOffset = 0;
      }
      this.racers.push(r);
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
      this.flag = 'NONE';
    } else {
      this.raceStarted = true;
      this.lightsLit = 0;
      this.flag = 'GREEN';
    }
  }

  public getTrackLength(): number {
    return this.track.lengthMeters;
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

    // 1. 5-red-light -> Random Hold -> GREEN GO! Race Start Procedure + Jump-Start Penalty
    if (this.sessionMode === 'RACE') {
      this.lightsTimerSec += stepDt;
    }
    if (!this.raceStarted) {
      this.lightsLit = Math.min(5, Math.floor(this.lightsTimerSec / 0.45) + 1);
      // Detect early jump-start if player accelerates during the final hold window before lights out
      if (!autopilotActive && !this.jumpStartPenalty && this.lightsLit >= 4 && playerInput.throttle > 0.45) {
        this.jumpStartPenalty = true;
        this.player.state.timePenaltySec += 5;
        this.launchBannerTimerSec = 4.2;
      }
      if (this.lightsTimerSec >= this.lightsOutAtSec) {
        this.lightsLit = 0;
        this.raceStarted = true;
        this.greenLightTimerSec = 2.8;
        this.flag = 'GREEN';
      }
      this.track.updateStartLights(this.lightsLit, this.raceStarted);
      return;
    }
    if (this.sessionMode === 'RACE' && !autopilotActive && this.playerReactionSec === null && playerInput.throttle > 0.20) {
      this.playerReactionSec = Math.max(0.05, this.lightsTimerSec - this.lightsOutAtSec);
      this.launchBannerTimerSec = 4.0;
    }
    if (this.launchBannerTimerSec > 0) this.launchBannerTimerSec = Math.max(0, this.launchBannerTimerSec - stepDt);
    if (this.greenLightTimerSec > 0) {
      this.greenLightTimerSec = Math.max(0, this.greenLightTimerSec - stepDt);
      this.track.updateStartLights(0, this.greenLightTimerSec > 0);
    }

    // 2. Smooth Dynamic Weather Transitions (DRY -> DAMP -> WET)
    if (this.sessionMode === 'RACE' && this.player.state.lap >= this.weatherShiftLap && this.targetWeather !== 'DRY') {
      this.weatherProgress = Math.min(1, this.weatherProgress + 0.018 * stepDt);
      if (this.weatherProgress > 0.72 && this.targetWeather === 'WET') this.weather = 'WET';
      else if (this.weatherProgress > 0.25) this.weather = 'DAMP';
    }
    this.physicsCtx.weather = this.weather;
    this.physicsCtx.weatherGripMult = this.weather === 'WET' ? 0.64 : this.weather === 'DAMP' ? 0.80 : 1.0;

    // 3. Flags, VSC & Physical Safety Car Timers
    let speedCap: number | undefined = undefined;
    if (this.scTimerSec > 0) {
      this.scTimerSec -= stepDt;
      this.scActive = true;
      this.flag = 'SC';
      this.scT = wrapT(this.scT + (38 / this.track.lengthMeters) * stepDt);
      speedCap = 46;
      if (this.scTimerSec <= 0) {
        this.scActive = false;
        this.flag = 'GREEN';
      }
    } else if (this.vscTimerSec > 0) {
      this.vscTimerSec -= stepDt;
      this.flag = 'VSC';
      speedCap = 52;
      if (this.vscTimerSec <= 0) this.flag = 'GREEN';
    } else if (this.yellowTimerSec > 0) {
      this.yellowTimerSec -= stepDt;
      this.flag = 'YELLOW';
      if (this.yellowTimerSec <= 0) this.flag = 'GREEN';
    } else if (this.raceFinished) {
      this.flag = 'CHEQUERED';
    } else if (this.flag !== 'BLACK_WHITE' && this.flag !== 'BLUE') {
      this.flag = 'GREEN';
    }
    this.physicsCtx.speedCapMs = speedCap;

    // 4. Advance Every Car (Player + 21 AI)
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      const prevT = r.state.t;
      const prevLap = r.state.lap;

      // Smooth slipstream behind car directly ahead within 32 m & lateral 2.6 m
      this.physicsCtx.slipstreamBonus = this.computeSlipstream(r);
      this.physicsCtx.rewardPitBonusSec = r.isPlayer ? this.engineer.rewards.pitStopBonusSec : 0;
      this.track.sampleAt(r.state.t, this.tmpSample);
      this.physicsCtx.roadCurvature = this.tmpSample.curv;
      const tid = this.track.data.id;
      const hwHere = this.track.getHalfWidthAt(r.state.t);
      this.physicsCtx.maxBarrierOffset =
        tid === 'monaco'
          ? hwHere + 1.05
          : tid === 'baku' || tid === 'singapore' || tid === 'lasvegas' || tid === 'miami'
            ? hwHere + 1.45
            : undefined;

      if (r.isPlayer && !autopilotActive) {
        this.physicsCtx.assistMode = this.assistMode;
        this.physicsCtx.steerSensMult = steerSensMult;
        stepCarPhysics(r.state, playerInput, this.physicsCtx, stepDt);
        if (autopilotInvalidated) r.state.lapInvalidated = true;
      } else {
        this.physicsCtx.assistMode = 'SIM';
        this.physicsCtx.steerSensMult = 1.0;
        this.computeAiInput(r, stepDt, nowMs);
        if (r.isPlayer && autopilotActive && playerInput.togglePit) {
          this.aiInput.togglePit = true;
        }
        stepCarPhysics(r.state, this.aiInput, this.physicsCtx, stepDt);
        if (r.isPlayer && autopilotActive) r.state.lapInvalidated = true;
      }

      // Update wheel spin visual
      r.wheelSpin -= (r.state.speedMs / 0.36) * stepDt;

      // Timing & Sectors
      r.state.lapTimeSec += stepDt;
      if (r.state.totalProgress < 0 && prevT > 0.5 && r.state.t < 0.5) {
        // Crossed start line for the first time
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

      // Lap Completion
      if (r.state.lap > prevLap && r.state.lapTimeSec > 20) {
        this.recordSector(r, 2, r.state.lapTimeSec - r.state.sectorStartSec);
        const lapTime = r.state.lapTimeSec;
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

        r.state.lapTimeSec = 0;
        r.state.sectorStartSec = 0;
        r.state.currentSectorIdx = 0;
        r.state.lapInvalidated = false;
        r.defendUsed = false;
        r.fakePitAnnounced = false;
      }

      // Track Limits Detection (4-wheels-off outside white line + margin)
      this.checkTrackLimits(r);

      // Organic AI Mechanical Reliability Check
      if (!r.isPlayer && !r.state.retired && r.state.lap >= 2 && Math.random() < (r.reliabilityPu + r.reliabilityChassis) * 0.0005 * stepDt) {
        r.state.retired = true;
        r.state.breakdownLabel = Math.random() < 0.65 ? 'POWER UNIT FAILURE' : 'HYDRAULIC FAILURE';
        this.yellowTimerSec = Math.max(this.yellowTimerSec, 9);
        if (Math.random() < 0.35 && this.scTimerSec <= 0) this.vscTimerSec = 14;
      }
    }

    // 5. Car-to-Car Solid Collisions (skip ghosted/pit cars)
    this.resolveCollisions();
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
    if (r.state.pitState !== 'ON_TRACK' || r.state.retired) return;
    const halfW = this.track.getHalfWidthAt(r.state.t);
    const margin = this.track.data.trackLimits?.whiteLineMarginMeters ?? 0.2;
    // Exact 4-wheels-outside white line check (car half-width = 0.95m)
    const fourWheelsOff = Math.abs(r.state.lateralOffset) > halfW + 0.85 + margin;
    if (!fourWheelsOff) return;
    if (Math.abs(deltaT(r.state.lastLimitFlagT, r.state.t)) < 0.04) return;
    if (this.sessionMode === 'QUALIFYING') {
      r.state.lastLimitFlagT = r.state.t;
      r.state.lapInvalidated = true;
    } else if (this.track.isStrictCorner(r.state.t)) {
      r.state.lastLimitFlagT = r.state.t;
      r.state.trackLimitWarnings += 1;
      r.state.lapInvalidated = true;
      if (r.isPlayer) {
        if (r.state.trackLimitWarnings === 3) this.flag = 'BLACK_WHITE';
        if (r.state.trackLimitWarnings > 3) r.state.timePenaltySec += 5;
      }
    }
  }

  private computeSlipstream(car: GridRacer): number {
    if (car.state.pitState !== 'ON_TRACK' || car.state.speedMs < 35) return 0;
    let best = 0;
    for (let i = 0; i < this.racers.length; i++) {
      const other = this.racers[i];
      if (other === car || other.state.retired || other.state.pitState !== 'ON_TRACK') continue;
      const distM = forwardDeltaT(car.state.t, other.state.t) * this.track.lengthMeters;
      if (distM > 4 && distM < 34 && Math.abs(other.state.lateralOffset - car.state.lateralOffset) < 2.6) {
        best = Math.max(best, (1 - distM / 34) * 0.11);
      }
    }
    return best;
  }

  private isLaneClear(self: GridRacer, candLat: number, minBackM: number, maxFrontM: number, latPad = 2.65): boolean {
    const halfW = this.track.getHalfWidthAt(self.state.t);
    if (Math.abs(candLat) > halfW - 1.25) return false;
    for (let i = 0; i < this.racers.length; i++) {
      const o = this.racers[i];
      if (o === self || o.state.pitState !== 'ON_TRACK') continue;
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

    if (this.lightsTimerSec < this.lightsOutAtSec + r.startReactionSec && this.sessionMode === 'RACE' && !r.isPlayer) {
      inp.throttle = 0;
      return;
    }

    const lenM = this.track.lengthMeters;
    const halfW = this.track.getHalfWidthAt(r.state.t);
    const weatherPace = this.weather === 'WET' ? 0.72 * r.wetSkill : this.weather === 'DAMP' ? 0.86 * r.wetSkill : 1.0;
    const basePace = r.isPlayer ? 0.96 : (0.90 + (r.paceMult - 0.95) * 0.75) * weatherPace;
    const noOvertakeFlag = this.flag === 'YELLOW' || this.flag === 'SC' || this.flag === 'VSC';

    // Sample current curvature + 14m look-ahead for smooth feedforward turn-in
    this.track.sampleAt(r.state.t, this.tmpSample);
    const curvNow = this.tmpSample.curv;
    this.track.sampleAt(wrapT(r.state.t + 14 / lenM), this.tmpSample);
    const curvLook = curvNow * 0.62 + this.tmpSample.curv * 0.38;

    // Multi-horizon braking look-ahead (scans ~8 m .. ~300 m ahead!)
    let targetSpeed = Math.min(93 * basePace, this.physicsCtx.speedCapMs ?? 96);
    const gripScale = (r.state.tyreWear > 0.6 ? 0.84 : 1.0) * weatherPace * (Math.abs(r.state.lateralOffset) > halfW + 0.6 ? 0.66 : 1.0);
    const aeroCoeff = (34.0 * gripScale) / (96.5 * 96.5);
    const horizDist = [8, 18, 34, 58, 92, 134, 184, 240, 300];
    for (let h = 0; h < horizDist.length; h++) {
      const dm = horizDist[h];
      this.track.sampleAt(wrapT(r.state.t + dm / lenM), this.tmpSample);
      const absC = Math.abs(this.tmpSample.curv);
      if (absC < 0.0018) continue;
      // Exact analytical solution to v^2*|c| = (13.5 + 34.0*(v/96.5)^2)*gripScale
      const denom = absC - aeroCoeff;
      if (denom <= 0.0005) continue;
      const marginMult = absC > 0.06 ? 0.80 : absC > 0.03 ? 0.84 : 0.86;
      const safeCornerMs = clamp(Math.sqrt((13.5 * gripScale) / denom) * marginMult, 10, 93);
      // Realistic F1 threshold braking deceleration envelope (20.5 m/s^2 allowing clean turn-in trail braking!)
      const entryAllowance = Math.sqrt(safeCornerMs * safeCornerMs + 2 * 20.5 * Math.max(0, dm - 16));
      targetSpeed = Math.min(targetSpeed, entryAllowance);
    }
    if (this.physicsCtx.speedCapMs !== undefined) {
      targetSpeed = Math.min(targetSpeed, this.physicsCtx.speedCapMs);
    }

    // Determine AI state
    const distFromStart = r.state.totalProgress * lenM;
    if (distFromStart < 450 && this.sessionMode === 'RACE') {
      r.brain = 'START_AVOID';
    } else if (r.errorTimerSec > 0) {
      r.brain = 'ERROR_RECOVERY';
      r.errorTimerSec -= dt;
    } else if (r.state.pitState !== 'ON_TRACK' || (r.state.tyreWear > 0.68 && r.state.lap < this.totalLaps)) {
      r.brain = 'PIT_STRATEGY';
    } else {
      r.brain = 'RACE_AND_DEFEND';
    }

    // Smooth continuous lateral goal (no step jump crossing curv threshold!)
    let steerTargetLat = clamp(r.preferredLane, -(halfW - 1.8), halfW - 1.8);
    if (r.brain === 'RACE_AND_DEFEND') {
      const apexBlend = clamp(curvLook / 0.016, -1, 1);
      steerTargetLat += apexBlend * Math.min(halfW - 2.3, 1.85);
      steerTargetLat = clamp(steerTargetLat, -(halfW - 2.2), halfW - 2.2);
    }

    let closestAhead: GridRacer | null = null;
    let closestDist = 999;
    let leaderProgress = r.state.totalProgress;
    for (let i = 0; i < this.racers.length; i++) {
      const o = this.racers[i];
      if (o.state.totalProgress > leaderProgress) leaderProgress = o.state.totalProgress;
      if (o === r || o.state.pitState !== 'ON_TRACK') continue;
      const distM = forwardDeltaT(r.state.t, o.state.t) * lenM;
      const latDiff = Math.abs(o.state.lateralOffset - r.state.lateralOffset);
      if (distM > 1.5 && distM < 42 && latDiff < 2.55) {
        if (distM < closestDist) {
          closestDist = distM;
          closestAhead = o;
        }
      }
    }

    // Blue-flag yielding for lapped backmarkers
    if (!r.isPlayer && leaderProgress - r.state.totalProgress > 0.85 && this.sessionMode === 'RACE') {
      for (let i = 0; i < this.racers.length; i++) {
        const o = this.racers[i];
        if (o === r || o.state.pitState !== 'ON_TRACK') continue;
        const behindM = forwardDeltaT(o.state.t, r.state.t) * lenM;
        if (behindM > 2 && behindM < 24 && o.state.totalProgress > r.state.totalProgress + 0.5) {
          const yieldLat = r.state.lateralOffset >= 0 ? halfW - 2.1 : -(halfW - 2.1);
          if (this.isLaneClear(r, yieldLat, -10, 14, 2.2)) steerTargetLat = yieldLat;
          targetSpeed *= 0.86;
          break;
        }
      }
    }

    // Hazard / Traffic Avoidance & Clean Overtaking Discipline
    if (closestAhead) {
      const aheadSpeed = closestAhead.state.speedMs;
      const isStalled = closestAhead.state.retired || aheadSpeed < 10;
      const gapM = r.brain === 'START_AVOID' ? 11.0 : 8.5 + Math.min(10, r.state.speedMs * 0.14);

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
      } else if (!noOvertakeFlag && r.brain !== 'START_AVOID' && closestDist < 26 && targetSpeed > aheadSpeed + 1.5 && !closestAhead.state.retired) {
        const passDir = closestAhead.state.lateralOffset >= 0 ? -1 : 1;
        const candLat = clamp(closestAhead.state.lateralOffset + passDir * 3.1, -(halfW - 1.8), halfW - 1.8);
        if (this.isLaneClear(r, candLat, -8, 26, 2.6)) {
          steerTargetLat = candLat;
          if (Math.abs(r.state.lateralOffset - closestAhead.state.lateralOffset) < 2.15 && closestDist < gapM) {
            targetSpeed = Math.min(targetSpeed, aheadSpeed + 0.5);
          }
        } else {
          targetSpeed = Math.min(targetSpeed, aheadSpeed * (closestDist < gapM ? 0.85 : 0.98));
        }
      } else if (closestDist < gapM + 10) {
        const brakeRatio = clamp((closestDist - 5.5) / Math.max(4, gapM), 0, 1);
        targetSpeed = Math.min(targetSpeed, aheadSpeed * (0.72 + 0.28 * brakeRatio));
      }
    }

    // Error roll at circuit mistake zones (AI only, never Autopilot!)
    if (!r.isPlayer && !noOvertakeFlag && r.brain === 'RACE_AND_DEFEND' && r.state.lap >= 2 && this.track.data.aiProfile?.mistakeZonesT) {
      if (Math.random() < r.errorRate * 0.005 * dt) {
        r.errorTimerSec = 2.4;
        steerTargetLat = halfW + 1.8;
      }
    }
    if (r.brain === 'ERROR_RECOVERY') {
      targetSpeed *= 0.72;
      if (r.errorTimerSec < 1.2) steerTargetLat = 0;
    }

    // Pit strategy & undercut response + occasional fake pit dummy (AI only)
    const pit = this.track.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    if (!r.isPlayer && r.state.pitState === 'ON_TRACK' && r.state.lap < this.totalLaps && this.sessionMode === 'RACE') {
      const wantWeatherPit =
        (this.weather === 'WET' && r.state.compound !== 'WET') ||
        (this.weather === 'DAMP' && r.state.compound !== 'INTER' && r.state.compound !== 'WET');
      const playerJustBoxed = this.player.state.pitState === 'AUTO_DRIVE_IN' || this.player.state.pitState === 'SERVICING';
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

    if (r.state.pitState === 'REQUESTED' && isInRangeT(r.state.t, pit.entryT, pit.entryLineT)) {
      steerTargetLat = pitDir * (halfW + 1.5);
      targetSpeed = pit.optimalTurnInSpeedKmh ? pit.optimalTurnInSpeedKmh / 3.6 : 30;
    }

    // Curvature-feedforward steering + critically damped heading/yaw tracking (zero high-speed oscillation!)
    const speedRatio = clamp(r.state.speedMs / 96.5, 0, 1);
    const maxFrontAngle = Math.max(0.06, 0.42 - 0.36 * Math.pow(speedRatio, 0.58));
    const neededFrontAngle = Math.atan(curvLook * 3.4);
    const ffNorm = clamp(neededFrontAngle / Math.max(0.04, maxFrontAngle), -0.96, 0.96);
    const maxTargetHdg = 0.22 - 0.11 * speedRatio;
    const targetHeading = clamp((steerTargetLat - r.state.lateralOffset) * (0.046 - 0.022 * speedRatio), -maxTargetHdg, maxTargetHdg);
    const pdCorrection = (targetHeading - r.state.headingOffset) * (2.5 + 1.1 * speedRatio) - r.state.yawRate * 0.26;
    const desiredLinear = clamp(ffNorm + pdCorrection, -1, 1);
    // Match progressive steering curve exponent in f1Physics (1.14 SIM / 1.08 BALANCED)
    inp.steer = Math.sign(desiredLinear) * Math.pow(Math.abs(desiredLinear), 1 / 1.10);

    // Smooth throttle / brake tracking
    if (r.state.speedMs > targetSpeed + 1.2) {
      inp.throttle = 0;
      inp.brake = clamp((r.state.speedMs - targetSpeed) * 0.11, 0.12, 1);
    } else if (r.state.speedMs > targetSpeed - 0.6) {
      inp.throttle = 0.25;
      inp.brake = 0;
    } else {
      inp.throttle = clamp((targetSpeed - r.state.speedMs) * 0.14 + 0.48, 0.25, 1);
      inp.brake = 0;
    }
    inp.deploy = !r.isPlayer && !noOvertakeFlag && Math.abs(curvNow) < 0.002 && r.state.ersCharge > 45 && this.track.isInOvertakeZone(r.state.t);
  }

  private resolveCollisions(): void {
    const n = this.racers.length;
    const lenM = this.track.lengthMeters;
    for (let i = 0; i < n; i++) {
      const a = this.racers[i];
      if (a.state.pitState !== 'ON_TRACK' || a.state.ghostTimerSec > 0 || a.state.retired) continue;
      for (let j = i + 1; j < n; j++) {
        const b = this.racers[j];
        if (b.state.pitState !== 'ON_TRACK' || b.state.ghostTimerSec > 0 || b.state.retired) continue;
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
          }
        } else {
          // Lateral wheel-to-wheel rub -> sidepod + suspension + puncture damage on impacted flank!
          const dir = dLat >= 0 ? 1 : -1; // +1 means b is to the RIGHT of a
          const pushLat = penLat * 0.52 * dir;
          a.state.lateralOffset -= pushLat;
          b.state.lateralOffset += pushLat;
          a.state.lateralVel -= pushLat * 1.8;
          b.state.lateralVel += pushLat * 1.8;
          const relLat = Math.abs(a.state.lateralVel - b.state.lateralVel);
          if (relLat > 3.2) {
            const dmg = clamp((relLat - 2.8) * 0.018, 0, 0.28);
            if (dir >= 0) {
              // a hit on RIGHT, b hit on LEFT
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
          }
        }
      }
    }
  }

  public getStandings(): GridRacer[] {
    return [...this.racers].sort((a, b) => {
      if (a.state.retired !== b.state.retired) return a.state.retired ? 1 : -1;
      return b.state.totalProgress - a.state.totalProgress;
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
    const ahead = standings[idx - 1];
    const distM = (ahead.state.totalProgress - this.player.state.totalProgress) * this.track.lengthMeters;
    const refSpeed = Math.max(30, this.player.state.speedMs);
    return Math.max(0, distM / refSpeed);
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

  public getStartLightsHud(): { phase: 'COUNTDOWN' | 'GO' | 'HIDDEN'; redLit: number; launchText?: string | null } {
    if (this.sessionMode !== 'RACE') return { phase: 'HIDDEN', redLit: 0, launchText: null };
    if (!this.raceStarted) {
      return {
        phase: 'COUNTDOWN',
        redLit: this.lightsLit,
        launchText: this.jumpStartPenalty ? 'FALSE START — +5s PENALTY' : null,
      };
    }
    if (this.greenLightTimerSec > 0 || this.launchBannerTimerSec > 0) {
      let launchText: string | null = null;
      if (this.jumpStartPenalty) launchText = 'FALSE START — +5s PENALTY';
      else if (this.playerReactionSec !== null) {
        const s = this.playerReactionSec.toFixed(3);
        launchText = this.playerReactionSec < 0.28 ? `GREAT LAUNCH · ${s}s` : `REACTION · ${s}s`;
      }
      return { phase: 'GO', redLit: 0, launchText };
    }
    return { phase: 'HIDDEN', redLit: 0, launchText: null };
  }

  public getTrackData(): TrackData2026 {
    return this.track.data;
  }
}
