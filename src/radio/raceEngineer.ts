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

const PREFERRED_VOICE_PATTERNS = [
  /Google UK English Male/i,
  /Microsoft Ryan/i,
  /Microsoft Oliver/i,
  /Microsoft Guy/i,
  /Daniel/i,
  /Arthur/i,
  /Oliver/i,
  /George/i,
  /en[-_]GB/i,
  /en[-_]AU/i,
  /en[-_]US/i,
];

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

  private selectedVoice: SpeechSynthesisVoice | null = null;
  private voiceListenerAttached = false;
  private audioCtx: AudioContext | null = null;

  constructor() {
    this.ensureVoiceSelection();
  }

  private ensureVoiceSelection(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const pick = () => {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return;
      const nonEspeak = voices.filter((v) => !/espeak/i.test(v.name));
      const pool = nonEspeak.length > 0 ? nonEspeak : voices;
      for (const pat of PREFERRED_VOICE_PATTERNS) {
        const found = pool.find((v) => pat.test(v.name) || pat.test(v.lang));
        if (found) {
          this.selectedVoice = found;
          return;
        }
      }
      this.selectedVoice = pool.find((v) => /^en/i.test(v.lang)) ?? pool[0] ?? null;
    };
    pick();
    if (!this.voiceListenerAttached) {
      this.voiceListenerAttached = true;
      window.speechSynthesis.addEventListener?.('voiceschanged', pick);
    }
  }

  /** Subtle 45ms F1 team radio PTT chirp (zero external audio files). */
  private playRadioChirp(isEnd = false): void {
    if (typeof window === 'undefined') return;
    try {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!this.audioCtx) this.audioCtx = new AudioCtor();
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      const ctx = this.audioCtx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(isEnd ? 840 : 1220, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(isEnd ? 640 : 960, ctx.currentTime + 0.042);
      gain.gain.setValueAtTime(0.032, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.045);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.048);
    } catch {
      // Ignore autoplay / sandbox audio restrictions
    }
  }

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
      const targetStr = cfg.targetLapTimeSec ? ` Pace target ${formatShortLap(cfg.targetLapTimeSec)}.` : '';
      this.enqueue('TARGET', 1, `Alright mate, P${cfg.targetPosition} is on today.${targetStr} Clean getaway.`, 'session_start', nowMs, 0);
    } else if (cfg.sessionMode === 'QUALIFYING' && cfg.targetLapTimeSec) {
      this.enqueue('TARGET', 1, `Good gap ahead, mate. Target lap ${formatShortLap(cfg.targetLapTimeSec)}.`, 'session_start', nowMs, 0);
    } else {
      this.enqueue('TARGET', 1, 'Track is green, nice clear space ahead. Build up the tyres.', 'session_start', nowMs, 0);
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
      this.enqueue('DAMAGE', 3, `Stop the car, mate — ${params.damage.breakdownLabel.toLowerCase()}. Pull clear of the track.`, 'breakdown', nowMs, 15_000);
    }
    this.prevBreakdown = params.damage.breakdownLabel;

    if (params.damage.puncture && !this.prevPuncture) {
      this.enqueue('DAMAGE', 3, 'Puncture, puncture! Bring it in this lap, box this lap.', 'puncture', nowMs, 12_000);
    }
    this.prevPuncture = params.damage.puncture;

    const wingBad = params.damage.frontWingDamage >= 0.3;
    if (wingBad && !this.prevWingDamaged) {
      this.enqueue('DAMAGE', 2, 'Bit of front-wing damage there. You might feel some push in the fast stuff.', 'wing', nowMs, 20_000);
    }
    this.prevWingDamaged = wingBad;

    const spMax = Math.max(params.damage.sidepodDamageL ?? 0, params.damage.sidepodDamageR ?? 0);
    if (spMax >= 0.35) {
      this.enqueue('DAMAGE', 2, 'Cooling is down a touch from sidepod damage. Keep an eye on temps.', 'sidepod', nowMs, 25_000);
    }
    if ((params.damage.rearWingDamage ?? 0) >= 0.35) {
      this.enqueue('DAMAGE', 2, 'Lost a bit of rear load, mate. Take care on the high-speed entries.', 'rearwing', nowMs, 25_000);
    }
    if (params.damage.suspensionDamage && Math.max(...params.damage.suspensionDamage) >= 0.45) {
      this.enqueue('DAMAGE', 2, 'Corner took a knock — expect a bit of pull on the wheel.', 'susp', nowMs, 25_000);
    }

    const hot = params.damage.overheatLevel >= 0.78;
    if (hot && !this.prevOverheat) {
      this.enqueue('DAMAGE', 2, 'PU temps creeping up. Lift and coast a fraction, harvest on the straight.', 'overheat', nowMs, 18_000);
    }
    this.prevOverheat = hot;

    if (params.flag !== this.prevFlag) {
      if (params.flag === 'VSC') {
        this.enqueue('FLAG', 3, 'Virtual safety car, mate. Keep that delta positive.', 'flag_vsc', nowMs, 8_000);
      } else if (params.flag === 'SC') {
        this.enqueue('FLAG', 3, 'Safety car is out. Mind the delta and keep warmth in the tyres.', 'flag_sc', nowMs, 8_000);
      } else if (params.flag === 'RED') {
        this.enqueue('FLAG', 3, 'Red flag, red flag. Slow down and bring it back to the pits.', 'flag_red', nowMs, 8_000);
      } else if (params.flag === 'YELLOW') {
        this.enqueue('FLAG', 2, 'Yellow flag ahead — be ready to lift.', 'flag_yellow', nowMs, 9_000);
      }
      this.prevFlag = params.flag;
    }

    if (params.weather !== this.prevWeather) {
      const msg =
        params.weather === 'WET'
          ? 'Properly wet out there now. We need full wets, box when ready.'
          : params.weather === 'DAMP'
            ? 'Few drops starting to fall — watch the white lines, inters soon.'
            : 'Track is coming back to us, drying nicely. Slicks soon.';
      this.enqueue('WEATHER', 2, msg, 'weather', nowMs, 10_000);
      this.prevWeather = params.weather;
    }

    const lapsLeft = params.totalLaps - params.lap;
    if (!this.pitWindowAnnounced && params.tyreWearPct >= 65 && lapsLeft > 1 && params.pitState === 'ON_TRACK') {
      this.pitWindowAnnounced = true;
      const sideLabel = params.pitSide === 'right' ? 'right' : 'left';
      this.enqueue('PIT', 2, `Pit window is open, mate. Call box when you want it — entry is on the ${sideLabel}.`, 'pit_window', nowMs, 30_000);
    }

    if (params.pitState === 'REQUESTED' && params.distanceToPitEntryM !== undefined && params.distanceToPitEntryM !== null && params.distanceToPitEntryM > 0 && params.distanceToPitEntryM < 250) {
      const sideLabel = params.pitSide === 'right' ? 'right' : 'left';
      this.enqueue('PIT', 3, `Box this lap, box this lap. Entry on the ${sideLabel} in ${Math.round(params.distanceToPitEntryM)} meters.`, 'pit_turnin_now', nowMs, 12_000);
    }
    if (params.missedPitEntry) {
      this.enqueue('PIT', 2, 'Copy, stayed out. No worries, we go again next lap.', 'pit_missed', nowMs, 5_000);
    }

    if (params.pitState !== this.prevPitState) {
      if (params.pitState === 'REQUESTED') {
        const sideLabel = params.pitSide === 'right' ? 'right' : 'left';
        this.enqueue('PIT', 2, `Copy, box this lap. Pit entry on the ${sideLabel}, brake hard before the line.`, 'pit_req', nowMs, 2_000);
      } else if (params.pitState === 'FAST_LANE') {
        this.enqueue('PIT', 2, 'Limiter good. Watch the countdown for our turn-in.', 'pit_in', nowMs, 2_000);
      } else if (params.pitState === 'BOX_TURN_IN') {
        const skillNote =
          params.pitTurnInBonusSec <= -0.2
            ? `Mega turn-in, mate! Found ${Math.abs(params.pitTurnInBonusSec).toFixed(2)} seconds right there.`
            : params.pitTurnInBonusSec >= 0.4
              ? `Just a touch off on the turn-in, lost ${params.pitTurnInBonusSec.toFixed(2)}.`
              : 'Lovely, straight onto the marks.';
        this.enqueue('PIT', 1, skillNote, 'pit_turnin_eval', nowMs, 2_000);
      } else if (params.pitState === 'ON_TRACK' && this.prevPitState === 'BOX_RELEASE') {
        this.pitWindowAnnounced = false;
        this.enqueue('PIT', 1, 'Clear exit, mate — push past the line and build the temp.', 'pit_out', nowMs, 4_000);
      }
      this.prevPitState = params.pitState;
    }

    if (params.autopilotActive && !this.prevAutopilot) {
      this.enqueue('AUTOPILOT', 1, 'Hands off, autopilot on. This lap will not count.', 'autopilot', nowMs, 6_000);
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
      this.enqueue('RIVAL', 2, `Dummy stop from ${rivalCode}, their crew came out and he stayed out.`, `fake_${rivalCode}`, nowMs, 12_000);
    } else if (event === 'BOXING') {
      this.enqueue('RIVAL', 2, `${rivalCode} has pitted. Hammer time, mate — push this lap.`, `box_${rivalCode}`, nowMs, 12_000);
    } else {
      this.enqueue('RIVAL', 1, `${rivalCode} is back out on fresh rubber.`, `exit_${rivalCode}`, nowMs, 15_000);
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
      this.enqueue('REWARD', 2, 'Get in there! Target lap hit — crew found a quarter second.', 'reward_time', nowMs, 2_000);
    }

    if (!this.targets.positionTargetMet && params.position <= this.targets.targetPosition && params.isRaceFinish) {
      this.targets.positionTargetMet = true;
      this.rewards.pitStopBonusSec = Math.max(-0.6, this.rewards.pitStopBonusSec - 0.20);
      this.rewards.pointsMultiplier = 1.25;
      this.rewards.teamConfidence += 15;
      this.rewards.lastRewardBanner = `TARGET P${this.targets.targetPosition} MET — 1.25x POINTS`;
      this.rewards.lastRewardExpiresMs = nowMs + 6500;
      this.enqueue('REWARD', 2, `Brilliant drive, mate! P${this.targets.targetPosition} — job done.`, 'reward_pos', nowMs, 2_000);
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
      this.ensureVoiceSelection();
      if (priority === 3) window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      if (this.selectedVoice) utter.voice = this.selectedVoice;
      utter.rate = 0.97 + (Math.random() * 0.06 - 0.03);
      utter.pitch = 0.96 + (Math.random() * 0.04 - 0.02);
      utter.volume = 0.88;
      utter.onstart = () => this.playRadioChirp(false);
      utter.onend = () => this.playRadioChirp(true);
      window.speechSynthesis.speak(utter);
    }
  }
}

function formatShortLap(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(2).padStart(5, '0');
  return `${m}:${s}`;
}
