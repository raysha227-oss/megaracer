import type { RaceFlag, SectorStatus, SessionMode, WeatherState } from '../hud/hudTypes';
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
  public lightsLit = 0;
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
  }) {
    this.sessionMode = opts.sessionMode;
    this.totalLaps = opts.totalLaps;
    this.track = opts.track;
    this.engineer = opts.engineer;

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

    // Put Race into clean 5-red-light start sequence; Practice/Quali go green immediately
    if (opts.sessionMode === 'RACE') {
      this.raceStarted = false;
      this.lightsTimerSec = 0;
      this.lightsLit = 0;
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

  public step(playerInput: DriverInput, autopilotActive: boolean, autopilotInvalidated: boolean, dt: number, nowMs: number): void {
    const stepDt = Math.min(dt, 0.05);

    // 1. 5-red-light Race Start Procedure
    if (!this.raceStarted) {
      this.lightsTimerSec += stepDt;
      if (this.lightsTimerSec < 2.5) {
        this.lightsLit = Math.min(5, Math.floor(this.lightsTimerSec / 0.45) + 1);
      } else if (this.lightsTimerSec >= 3.15) {
        this.lightsLit = 0;
        this.raceStarted = true;
        this.flag = 'GREEN';
      }
      this.track.updateStartLights(this.lightsLit);
      // Allow player revs on grid without launching early
      return;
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

      if (r.isPlayer && !autopilotActive) {
        if (this.lightsTimerSec < 3.6 && this.sessionMode === 'RACE' && playerInput.throttle < 0.01) {
          // Hold stationary cleanly at lights out if throttle untouched
        }
        stepCarPhysics(r.state, playerInput, this.physicsCtx, stepDt);
        if (autopilotInvalidated) r.state.lapInvalidated = true;
      } else {
        this.computeAiInput(r, stepDt, nowMs);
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
    const halfW = this.track.widthMeters * 0.5;
    const margin = this.track.data.trackLimits?.whiteLineMarginMeters ?? 0.2;
    const fourWheelsOff = Math.abs(r.state.lateralOffset) > halfW + 1.1 + margin;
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

  /** 5-State Smart AI Controller (`START_AVOID`, `RACE_AND_DEFEND`, `HAZARD_REACT`, `PIT_STRATEGY`, `ERROR_RECOVERY`). */
  private computeAiInput(r: GridRacer, dt: number, nowMs: number): void {
    const inp = this.aiInput;
    inp.throttle = 1;
    inp.brake = 0;
    inp.steer = 0;
    inp.deploy = false;
    inp.togglePit = false;

    if (this.lightsTimerSec < 3.15 + r.startReactionSec && this.sessionMode === 'RACE') {
      inp.throttle = 0;
      return;
    }

    // Determine target speed from upcoming spline curvature
    this.track.sampleAt(wrapT(r.state.t + 0.018), this.tmpSample);
    const curvAhead = Math.abs(this.tmpSample.curv);
    const targetCornerSpeed = clamp(92 / (1 + curvAhead * 68), 22, 92);
    const weatherPace = this.weather === 'WET' ? 0.80 * r.wetSkill : this.weather === 'DAMP' ? 0.90 * r.wetSkill : 1.0;
    const basePace = (0.88 + (r.paceMult - 0.95) * 0.85) * weatherPace;
    let targetSpeed = Math.min(targetCornerSpeed * basePace, this.physicsCtx.speedCapMs ?? 96);

    // State 1: START_AVOID (first 400 m of Lap 1 widen bubbles)
    const distFromStart = r.state.totalProgress * this.track.lengthMeters;
    if (distFromStart < 400 && this.sessionMode === 'RACE') {
      r.brain = 'START_AVOID';
    } else if (r.errorTimerSec > 0) {
      r.brain = 'ERROR_RECOVERY';
      r.errorTimerSec -= dt;
    } else if (r.state.pitState !== 'ON_TRACK' || (r.state.tyreWear > 0.68 && r.state.lap < this.totalLaps)) {
      r.brain = 'PIT_STRATEGY';
    } else {
      r.brain = 'RACE_AND_DEFEND';
    }

    // Hazard detection (slow/retired/gravel cars directly ahead)
    let steerTargetLat = r.preferredLane;
    const halfW = this.track.widthMeters * 0.5;
    for (let i = 0; i < this.racers.length; i++) {
      const o = this.racers[i];
      if (o === r || o.state.pitState !== 'ON_TRACK') continue;
      const distM = forwardDeltaT(r.state.t, o.state.t) * this.track.lengthMeters;
      const latDiff = o.state.lateralOffset - r.state.lateralOffset;
      const bubble = r.brain === 'START_AVOID' ? 3.2 : 2.5;
      if (distM > 2 && distM < 28 && Math.abs(latDiff) < bubble) {
        if (o.state.retired || o.state.speedMs < r.state.speedMs * 0.72) {
          r.brain = 'HAZARD_REACT';
          steerTargetLat = o.state.lateralOffset >= 0 ? -halfW * 0.52 : halfW * 0.52;
        } else if (distM < 14 && r.brain === 'START_AVOID') {
          targetSpeed = Math.min(targetSpeed, o.state.speedMs * 0.96);
          steerTargetLat = o.state.lateralOffset >= 0 ? -2.8 : 2.8;
        } else if (this.track.isInOvertakeZone(r.state.t) && !r.defendUsed && !r.isPlayer) {
          // One clean defensive/attacking move
          steerTargetLat = o.state.lateralOffset >= 0 ? -2.6 : 2.6;
          r.defendUsed = true;
        }
      }
    }

    // Error roll at circuit mistake zones (organic lockup/wide/gravel)
    if (!r.isPlayer && r.brain === 'RACE_AND_DEFEND' && r.state.lap >= 2 && this.track.data.aiProfile?.mistakeZonesT) {
      if (Math.random() < r.errorRate * 0.008 * dt) {
        r.errorTimerSec = 2.6;
        steerTargetLat = halfW + 2.2;
      }
    }
    if (r.brain === 'ERROR_RECOVERY') {
      targetSpeed *= 0.72;
      if (r.errorTimerSec < 1.2) steerTargetLat = 0; // safely rejoin off line
    }

    // Pit strategy & undercut response + occasional fake pit dummy!
    const pit = this.track.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    if (!r.isPlayer && r.state.pitState === 'ON_TRACK' && r.state.lap < this.totalLaps && this.sessionMode === 'RACE') {
      const wantWeatherPit =
        (this.weather === 'WET' && r.state.compound !== 'WET') ||
        (this.weather === 'DAMP' && r.state.compound !== 'INTER' && r.state.compound !== 'WET');
      const playerJustBoxed = this.player.state.pitState === 'AUTO_DRIVE_IN' || this.player.state.pitState === 'SERVICING';
      const coverUndercut = playerJustBoxed && Math.abs(r.state.totalProgress - this.player.state.totalProgress) * this.track.lengthMeters < 180 && r.state.pitStopsDone === 0 && r.undercutAggression > 0.65;

      if (r.state.tyreWear > 0.68 || wantWeatherPit || coverUndercut) {
        r.state.nextCompound = this.weather === 'WET' ? 'WET' : this.weather === 'DAMP' ? 'INTER' : r.state.compound === 'SOFT' ? 'HARD' : 'MEDIUM';
        inp.togglePit = true;
        this.engineer.reportRivalPit(r.driverCode, 'BOXING', (r.state.totalProgress - this.player.state.totalProgress) * this.track.lengthMeters / 65, nowMs);
      } else if (!r.fakePitAnnounced && isInRangeT(r.state.t, wrapT(pit.entryT - 0.08), pit.entryT) && Math.random() < r.fakePitProb * 0.04 * dt) {
        r.fakePitAnnounced = true;
        this.engineer.reportRivalPit(r.driverCode, 'FAKE_PIT', 2.0, nowMs);
      }
    }

    if (r.state.pitState === 'REQUESTED' && isInRangeT(r.state.t, pit.entryT, pit.entryLineT)) {
      steerTargetLat = pitDir * (halfW + 1.5);
      targetSpeed = pit.optimalTurnInSpeedKmh ? pit.optimalTurnInSpeedKmh / 3.6 : 30;
    }

    // Smooth steering toward target lateral offset
    const latErr = clamp((steerTargetLat - r.state.lateralOffset) * 0.18, -0.75, 0.75);
    inp.steer = clamp(latErr - r.state.headingOffset * 1.15, -1, 1);

    // Throttle / brake tracking
    if (r.state.speedMs > targetSpeed + 1.5) {
      inp.throttle = 0;
      inp.brake = clamp((r.state.speedMs - targetSpeed) * 0.09, 0.1, 1);
    } else {
      inp.throttle = clamp((targetSpeed - r.state.speedMs) * 0.14 + 0.5, 0.2, 1);
      inp.brake = 0;
    }
    inp.deploy = !r.isPlayer && curvAhead < 0.002 && r.state.ersCharge > 45 && this.track.isInOvertakeZone(r.state.t);
  }

  private resolveCollisions(): void {
    const n = this.racers.length;
    for (let i = 0; i < n; i++) {
      const a = this.racers[i];
      if (a.state.pitState !== 'ON_TRACK' || a.state.ghostTimerSec > 0 || a.state.retired) continue;
      for (let j = i + 1; j < n; j++) {
        const b = this.racers[j];
        if (b.state.pitState !== 'ON_TRACK' || b.state.ghostTimerSec > 0 || b.state.retired) continue;
        const dLong = deltaT(a.state.t, b.state.t) * this.track.lengthMeters;
        if (Math.abs(dLong) > 4.4) continue;
        const dLat = b.state.lateralOffset - a.state.lateralOffset;
        if (Math.abs(dLat) > 2.05) continue;

        // Solid lateral impulse + minor speed scrub + proportional wing damage
        const pushLat = (2.05 - Math.abs(dLat)) * 0.52 * (dLat >= 0 ? 1 : -1);
        a.state.lateralOffset -= pushLat;
        b.state.lateralOffset += pushLat;
        a.state.lateralVel -= pushLat * 2.5;
        b.state.lateralVel += pushLat * 2.5;

        const relSpeed = Math.abs(a.state.speedMs - b.state.speedMs);
        a.state.speedMs *= 0.94;
        b.state.speedMs *= 0.94;
        if (relSpeed > 5) {
          const dmg = clamp((relSpeed - 4) * 0.015, 0, 0.25);
          a.state.frontWingDamage = Math.min(1, a.state.frontWingDamage + dmg);
          b.state.frontWingDamage = Math.min(1, b.state.frontWingDamage + dmg);
          if (relSpeed > 18) this.yellowTimerSec = Math.max(this.yellowTimerSec, 6);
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

  public getTrackData(): TrackData2026 {
    return this.track.data;
  }
}
