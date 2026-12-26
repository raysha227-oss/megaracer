import type {
  CarDamageStatus,
  EngineerRewards,
  EngineerTargets,
  RaceFlag,
  RadioMessage,
  RadioPriority,
  SessionMode,
  WeatherState,
} from '../hud/hudTypes';
import type { PitState } from '../physics/types';

export interface EngineerInitConfig {
  sessionMode: SessionMode;
  targetLapTimeSec: number | null;
  targetPosition: number;
  teamPitStopSec: number;
}

export class RaceEngineer {
  public targets: EngineerTargets = {
    targetLapTimeSec: null,
    targetPosition: 10,
    lapTargetMet: false,
    positionTargetMet: false,
  };

  public rewards: EngineerRewards = {
    pitStopBonusSec: 0,
    teamConfidence: 50,
    pointsMultiplier: 1.0,
    lastRewardBanner: null,
    lastRewardExpiresMs: 0,
  };

  public muted = true;

  private activeMessage: RadioMessage | null = null;
  private nextId = 1;
  private lastGlobalPushMs = -10_000;
  private readonly categoryCooldowns = new Map<string, number>();

  private prevFlag: RaceFlag = 'NONE';
  private prevWeather: WeatherState = 'DRY';
  private prevPitState: PitState = 'ON_TRACK';
  private prevAutopilot = false;
  private prevBreakdown: string | null = null;
  private prevPuncture = false;
  private prevWingDamaged = false;
  private prevOverheat = false;
  private pitWindowAnnounced = false;
  private currentBaseStopSec = 2.5;

  public startSession(cfg: EngineerInitConfig, nowMs = performance.now()): void {
    this.targets = {
      targetLapTimeSec: cfg.targetLapTimeSec,
      targetPosition: cfg.targetPosition,
      lapTargetMet: false,
      positionTargetMet: false,
    };
    this.rewards = {
      pitStopBonusSec: 0,
      teamConfidence: 50,
      pointsMultiplier: 1.0,
      lastRewardBanner: null,
      lastRewardExpiresMs: 0,
    };
    this.currentBaseStopSec = cfg.teamPitStopSec;
    this.activeMessage = null;
    this.categoryCooldowns.clear();
    this.pitWindowAnnounced = false;
    this.prevFlag = 'NONE';
    this.prevWeather = 'DRY';
    this.prevPitState = 'ON_TRACK';
    this.prevAutopilot = false;
    this.prevBreakdown = null;
    this.prevPuncture = false;
    this.prevWingDamaged = false;
    this.prevOverheat = false;

    if (cfg.sessionMode === 'RACE') {
      const targetStr = cfg.targetLapTimeSec ? `, target lap ${formatShortLap(cfg.targetLapTimeSec)}` : '';
      this.enqueue('TARGET', 1, `Target position P${cfg.targetPosition}${targetStr}. Clean launch.`, 'session_start', nowMs, 0);
    } else if (cfg.sessionMode === 'QUALIFYING' && cfg.targetLapTimeSec) {
      this.enqueue('TARGET', 1, `Target qualifying lap ${formatShortLap(cfg.targetLapTimeSec)}.`, 'session_start', nowMs, 0);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  public getEffectivePitStopSec(): number {
    return Math.max(1.75, this.currentBaseStopSec + this.rewards.pitStopBonusSec);
  }

  public tick(params: {
    nowMs: number;
    flag: RaceFlag;
    weather: WeatherState;
    pitState: PitState;
    pitSide: 'left' | 'right';
    pitTurnInBonusSec: number;
    distanceToPitEntryM?: number | null;
    missedPitEntry?: boolean;
    tyreWearPct: number;
    lap: number;
    totalLaps: number;
    position: number;
    autopilotActive: boolean;
    damage: CarDamageStatus;
  }): RadioMessage | null {
    const { nowMs } = params;

    if (this.activeMessage && nowMs >= this.activeMessage.expiresAtMs) {
      this.activeMessage = null;
    }
    if (this.rewards.lastRewardBanner && nowMs >= this.rewards.lastRewardExpiresMs) {
      this.rewards.lastRewardBanner = null;
    }

    if (params.damage.breakdownLabel && params.damage.breakdownLabel !== this.prevBreakdown) {
      this.enqueue('DAMAGE', 3, `${params.damage.breakdownLabel}. Pull off safely when clear.`, 'breakdown', nowMs, 15_000);
    }
    this.prevBreakdown = params.damage.breakdownLabel;

    if (params.damage.puncture && !this.prevPuncture) {
      this.enqueue('DAMAGE', 3, 'Tyre puncture! Box this lap for new rubber.', 'puncture', nowMs, 12_000);
    }
    this.prevPuncture = params.damage.puncture;

    const wingBad = params.damage.frontWingDamage >= 0.3;
    if (wingBad && !this.prevWingDamaged) {
      this.enqueue('DAMAGE', 2, 'Front wing damage detected. Slight understeer in fast turns.', 'wing', nowMs, 20_000);
    }
    this.prevWingDamaged = wingBad;

    const spMax = Math.max(params.damage.sidepodDamageL ?? 0, params.damage.sidepodDamageR ?? 0);
    if (spMax >= 0.35) {
      this.enqueue('DAMAGE', 2, 'Sidepod damage — radiator cooling reduced. Watch temperatures.', 'sidepod', nowMs, 25_000);
    }
    if ((params.damage.rearWingDamage ?? 0) >= 0.35) {
      this.enqueue('DAMAGE', 2, 'Rear wing damage — less rear downforce in high-speed turns.', 'rearwing', nowMs, 25_000);
    }
    if (params.damage.suspensionDamage && Math.max(...params.damage.suspensionDamage) >= 0.45) {
      this.enqueue('DAMAGE', 2, 'Suspension damage detected. Expect steering pull and vibration.', 'susp', nowMs, 25_000);
    }

    const hot = params.damage.overheatLevel >= 0.78;
    if (hot && !this.prevOverheat) {
      this.enqueue('DAMAGE', 2, 'Engine temperatures high. Switch Battery to Charge on straights.', 'overheat', nowMs, 18_000);
    }
    this.prevOverheat = hot;

    if (params.flag !== this.prevFlag) {
      if (params.flag === 'VSC') {
        this.enqueue('FLAG', 3, 'Virtual Safety Car. Hold positive delta.', 'flag_vsc', nowMs, 8_000);
      } else if (params.flag === 'SC') {
        this.enqueue('FLAG', 3, 'Safety Car deployed. Bunch up and keep tyre heat.', 'flag_sc', nowMs, 8_000);
      } else if (params.flag === 'RED') {
        this.enqueue('FLAG', 3, 'Red flag. Slow down and return to pit lane.', 'flag_red', nowMs, 8_000);
      } else if (params.flag === 'YELLOW') {
        this.enqueue('FLAG', 2, 'Yellow flag ahead. Be ready to lift.', 'flag_yellow', nowMs, 9_000);
      }
      this.prevFlag = params.flag;
    }

    if (params.weather !== this.prevWeather) {
      const msg =
        params.weather === 'WET'
          ? 'Track is fully wet. Cycle to Wet tyres with N and box.'
          : params.weather === 'DAMP'
            ? 'Light rain arriving. Watch braking zones — Intermediates soon.'
            : 'Track is drying out. Slick tyres will be faster soon.';
      this.enqueue('WEATHER', 2, msg, 'weather', nowMs, 10_000);
      this.prevWeather = params.weather;
    }

    const lapsLeft = params.totalLaps - params.lap;
    if (!this.pitWindowAnnounced && params.tyreWearPct >= 65 && lapsLeft > 1 && params.pitState === 'ON_TRACK') {
      this.pitWindowAnnounced = true;
      const sideLabel = params.pitSide === 'right' ? 'right' : 'left';
      this.enqueue('PIT', 2, `Box window open. Press P to request pit, turn ${sideLabel} at entry.`, 'pit_window', nowMs, 30_000);
    }

    // Active turn-in countdown callout when approaching pit lane entry!
    if (params.pitState === 'REQUESTED' && params.distanceToPitEntryM !== undefined && params.distanceToPitEntryM !== null && params.distanceToPitEntryM > 0 && params.distanceToPitEntryM < 250) {
      const sideLabel = params.pitSide === 'right' ? 'RIGHT' : 'LEFT';
      this.enqueue('PIT', 3, `Pit entry in ${Math.round(params.distanceToPitEntryM)}m! Keep ${sideLabel} and steer in NOW.`, 'pit_turnin_now', nowMs, 12_000);
    }
    if (params.missedPitEntry) {
      this.enqueue('PIT', 2, 'Missed pit entry — stay out on track, we will box next lap.', 'pit_missed', nowMs, 5_000);
    }

    if (params.pitState !== this.prevPitState) {
      if (params.pitState === 'REQUESTED') {
        const sideLabel = params.pitSide === 'right' ? 'right' : 'left';
        this.enqueue('PIT', 2, `Box confirmed. Enter pit road on the ${sideLabel} and brake before the speed limit line.`, 'pit_req', nowMs, 2_000);
      } else if (params.pitState === 'FAST_LANE') {
        this.enqueue('PIT', 2, 'Pit limiter active. Watch the turn-in countdown for our box.', 'pit_in', nowMs, 2_000);
      } else if (params.pitState === 'BOX_TURN_IN') {
        const skillNote =
          params.pitTurnInBonusSec <= -0.2
            ? `Optimal turn-in! Shaved ${Math.abs(params.pitTurnInBonusSec).toFixed(2)}s off the stop.`
            : params.pitTurnInBonusSec >= 0.4
              ? `Turn-in timing off — lost ${params.pitTurnInBonusSec.toFixed(2)}s.`
              : 'Into the box, hold brakes.';
        this.enqueue('PIT', 1, skillNote, 'pit_turnin_eval', nowMs, 2_000);
      } else if (params.pitState === 'ON_TRACK' && this.prevPitState === 'BOX_RELEASE') {
        this.pitWindowAnnounced = false;
        this.enqueue('PIT', 1, 'Limiter off at the exit line. Full throttle on the out-lap!', 'pit_out', nowMs, 4_000);
      }
      this.prevPitState = params.pitState;
    }

    if (params.autopilotActive && !this.prevAutopilot) {
      this.enqueue('AUTOPILOT', 1, 'Autopilot active. This lap will not count toward personal best.', 'autopilot', nowMs, 6_000);
    }
    this.prevAutopilot = params.autopilotActive;

    return this.activeMessage;
  }

  public reportRivalPit(
    rivalCode: string,
    event: 'BOXING' | 'FAKE_PIT' | 'EXITED',
    gapSec: number,
    nowMs = performance.now()
  ): void {
    if (Math.abs(gapSec) > 5.0 && event !== 'FAKE_PIT') return;
    if (event === 'FAKE_PIT') {
      this.enqueue('RIVAL', 2, `Dummy stop! ${rivalCode} crew came out, car stayed on track.`, `fake_${rivalCode}`, nowMs, 12_000);
    } else if (event === 'BOXING') {
      this.enqueue('RIVAL', 2, `${rivalCode} just boxed. Push this lap to cover.`, `box_${rivalCode}`, nowMs, 12_000);
    } else {
      this.enqueue('RIVAL', 1, `${rivalCode} rejoined on fresh tyres.`, `exit_${rivalCode}`, nowMs, 15_000);
    }
  }

  public onLapCompleted(params: {
    lapTimeSec: number;
    lapInvalidated: boolean;
    position: number;
    isRaceFinish: boolean;
    nowMs?: number;
  }): void {
    const nowMs = params.nowMs ?? performance.now();

    if (
      !params.lapInvalidated &&
      !this.targets.lapTargetMet &&
      this.targets.targetLapTimeSec !== null &&
      params.lapTimeSec <= this.targets.targetLapTimeSec
    ) {
      this.targets.lapTargetMet = true;
      this.rewards.pitStopBonusSec = Math.max(-0.6, this.rewards.pitStopBonusSec - 0.25);
      this.rewards.teamConfidence += 10;
      this.rewards.lastRewardBanner = 'TARGET TIME MET — PIT CREW -0.25s';
      this.rewards.lastRewardExpiresMs = nowMs + 5500;
      this.enqueue('REWARD', 2, 'Target lap hit! Pit crew shaved 0.25 seconds off your next stop.', 'reward_time', nowMs, 2_000);
    }

    if (!this.targets.positionTargetMet && params.position <= this.targets.targetPosition && params.isRaceFinish) {
      this.targets.positionTargetMet = true;
      this.rewards.pitStopBonusSec = Math.max(-0.6, this.rewards.pitStopBonusSec - 0.20);
      this.rewards.pointsMultiplier = 1.25;
      this.rewards.teamConfidence += 15;
      this.rewards.lastRewardBanner = `TARGET P${this.targets.targetPosition} MET — 1.25x POINTS`;
      this.rewards.lastRewardExpiresMs = nowMs + 6500;
      this.enqueue('REWARD', 2, `Target position P${this.targets.targetPosition} achieved! 1.25x points earned.`, 'reward_pos', nowMs, 2_000);
    }
  }

  private enqueue(
    category: RadioMessage['category'],
    priority: RadioPriority,
    text: string,
    cooldownKey: string,
    nowMs: number,
    cooldownMs: number
  ): void {
    const lastCat = this.categoryCooldowns.get(cooldownKey) ?? -100_000;
    if (nowMs - lastCat < cooldownMs) return;

    if (priority < 3) {
      if (this.activeMessage && this.activeMessage.priority === 3) return;
      if (nowMs - this.lastGlobalPushMs < 2600) return;
    }

    this.categoryCooldowns.set(cooldownKey, nowMs);
    this.lastGlobalPushMs = nowMs;

    this.activeMessage = {
      id: this.nextId++,
      category,
      priority,
      text,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + (priority === 3 ? 5400 : 4200),
    };

    if (!this.muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      if (priority === 3) window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.06;
      utter.pitch = 0.96;
      window.speechSynthesis.speak(utter);
    }
  }
}

function formatShortLap(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(2).padStart(5, '0');
  return `${m}:${s}`;
}
