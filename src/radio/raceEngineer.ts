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

// Strictly prefer Natural / Neural / Online / Enhanced / Premium English voices (skip robotic espeak/festival!)
const PREFERRED_VOICE_PATTERNS = [
  /Microsoft Ryan Online \(Natural\)/i,
  /Microsoft Thomas Online \(Natural\)/i,
  /Microsoft Libby Online \(Natural\)/i,
  /Google UK English Male/i,
  /Jamie \(Premium\)/i,
  /Oliver \(Enhanced\)/i,
  /Daniel \(Enhanced\)/i,
  /Arthur \(Enhanced\)/i,
  /\(Natural\)|Neural|Enhanced|Premium/i,
  /Microsoft Ryan/i,
  /Microsoft Oliver/i,
  /Microsoft Guy/i,
  /Daniel/i,
  /Oliver/i,
  /Arthur/i,
  /George/i,
];

function pickVariant(pool: readonly string[]): string {
  return pool[Math.floor(Math.random() * pool.length)];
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
  private prevSidepodDamaged = false;
  private prevRearWingDamaged = false;
  private prevSuspDamaged = false;
  private prevOverheat = false;
  private finalLapAnnounced = false;
  private pitWindowAnnounced = false;
  private currentBaseStopSec = 2.5;

  private selectedVoice: SpeechSynthesisVoice | null = null;
  private voiceIsHighQuality = false;
  private voiceListenerAttached = false;
  private audioCtx: AudioContext | null = null;
  private staticGainNode: GainNode | null = null;
  private readonly clipCache = new Map<string, AudioBuffer | null>();
  private activeClipSource: AudioBufferSourceNode | null = null;
  private waveShaperCurve: Float32Array<ArrayBuffer> | null = null;

  constructor() {
    this.ensureVoiceSelection();
  }

  private ensureVoiceSelection(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const pick = () => {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return;
      const cleanEnglish = voices.filter(
        (v) => /^en/i.test(v.lang) && !/espeak|festival|mbrola|compact|synth/i.test(v.name)
      );
      if (cleanEnglish.length === 0) {
        this.selectedVoice = null;
        this.voiceIsHighQuality = false;
        return;
      }
      for (const pat of PREFERRED_VOICE_PATTERNS) {
        const found = cleanEnglish.find((v) => pat.test(v.name));
        if (found) {
          this.selectedVoice = found;
          this.voiceIsHighQuality = true;
          return;
        }
      }
      const gb = cleanEnglish.find((v) => /en[-_]GB/i.test(v.lang));
      this.selectedVoice = gb ?? cleanEnglish[0] ?? null;
      this.voiceIsHighQuality = Boolean(this.selectedVoice);
    };
    pick();
    if (!this.voiceListenerAttached) {
      this.voiceListenerAttached = true;
      window.speechSynthesis.addEventListener?.('voiceschanged', pick);
    }
  }

  private getAudioCtx(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    try {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      if (!this.audioCtx) this.audioCtx = new AudioCtor();
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  /** Authentic FIA F1 pit-wall dual-tone PTT chirp + bandpass VHF static bed. */
  private playRadioChirp(isEnd = false): void {
    const ctx = this.getAudioCtx();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      if (!isEnd) {
        // Classic crisp dual-tone intro beep (1180 Hz -> 1480 Hz)
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(1180, now);
        osc.frequency.setValueAtTime(1480, now + 0.032);
        gain.gain.setValueAtTime(0.038, now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.072);

        // Subtle bandpass-filtered VHF static bed during speech
        if (!this.staticGainNode) {
          const bufLen = Math.floor(ctx.sampleRate * 1.5);
          const buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
          const data = buf.getChannelData(0);
          for (let i = 0; i < bufLen; i++) data[i] = Math.random() * 2 - 1;
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.loop = true;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = 1450;
          bp.Q.value = 1.6;
          const g = ctx.createGain();
          g.gain.value = 0;
          src.connect(bp);
          bp.connect(g);
          g.connect(ctx.destination);
          src.start();
          this.staticGainNode = g;
        }
        this.staticGainNode.gain.setTargetAtTime(0.0045, now, 0.015);
      } else {
        // Crisp PTT squelch release click
        if (this.staticGainNode) {
          this.staticGainNode.gain.setTargetAtTime(0, now, 0.015);
        }
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(860, now);
        osc.frequency.exponentialRampToValueAtTime(520, now + 0.038);
        gain.gain.setValueAtTime(0.028, now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.045);
      }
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
    this.prevSidepodDamaged = false;
    this.prevRearWingDamaged = false;
    this.prevSuspDamaged = false;
    this.prevOverheat = false;
    this.finalLapAnnounced = false;

    if (cfg.sessionMode === 'RACE') {
      const targetStr = cfg.targetLapTimeSec ? ` Pace target ${formatShortLap(cfg.targetLapTimeSec)}.` : '';
      this.enqueue('TARGET', 1, `Alright mate, P${cfg.targetPosition} is on today.${targetStr} Clean getaway.`, 'session_start', nowMs, 0, 'start_race');
    } else if (cfg.sessionMode === 'QUALIFYING' && cfg.targetLapTimeSec) {
      this.enqueue('TARGET', 1, `Good gap ahead, mate. Target lap ${formatShortLap(cfg.targetLapTimeSec)}.`, 'session_start', nowMs, 0, 'start_quali');
    } else {
      this.enqueue('TARGET', 1, 'Track is green, nice clear space ahead. Build up the tyres.', 'session_start', nowMs, 0, 'start_prac');
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      if (this.activeClipSource) {
        try {
          this.activeClipSource.stop();
        } catch {
          // Already stopped
        }
        this.activeClipSource = null;
      }
      if (this.staticGainNode && this.audioCtx) {
        this.staticGainNode.gain.setTargetAtTime(0, this.audioCtx.currentTime, 0.015);
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    }
  }

  public getActiveMessage(nowMs = performance.now()): RadioMessage | null {
    if (this.activeMessage && nowMs >= this.activeMessage.expiresAtMs) {
      this.activeMessage = null;
    }
    return this.activeMessage;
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
    pitPenaltyRemainingSec?: number;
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
      this.enqueue('DAMAGE', 3, `Stop the car — ${params.damage.breakdownLabel.toLowerCase()}. Pull off the line.`, 'breakdown', nowMs, 15_000);
    }
    this.prevBreakdown = params.damage.breakdownLabel;

    if (params.damage.puncture && !this.prevPuncture) {
      this.enqueue('DAMAGE', 3, pickVariant(['Puncture. Box this lap.', 'Rear left puncture — bring it in this lap.']), 'puncture', nowMs, 12_000, 'puncture');
    }
    this.prevPuncture = params.damage.puncture;

    const wingBad = params.damage.frontWingDamage >= 0.3;
    if (wingBad && !this.prevWingDamaged) {
      this.enqueue('DAMAGE', 2, 'Front wing damage. Expect some push in the fast corners.', 'wing', nowMs, 20_000, 'wing');
    }
    this.prevWingDamaged = wingBad;

    const spMax = Math.max(params.damage.sidepodDamageL ?? 0, params.damage.sidepodDamageR ?? 0);
    const spBad = spMax >= 0.35;
    if (spBad && !this.prevSidepodDamaged) {
      this.enqueue('DAMAGE', 2, 'Cooling down slightly from sidepod damage. Mind the temps.', 'sidepod', nowMs, 25_000);
    }
    this.prevSidepodDamaged = spBad;

    const rwBad = (params.damage.rearWingDamage ?? 0) >= 0.35;
    if (rwBad && !this.prevRearWingDamaged) {
      this.enqueue('DAMAGE', 2, 'Lost a bit of rear load. Easy on entry.', 'rearwing', nowMs, 25_000);
    }
    this.prevRearWingDamaged = rwBad;

    const suspBad = Boolean(params.damage.suspensionDamage && Math.max(...params.damage.suspensionDamage) >= 0.45);
    if (suspBad && !this.prevSuspDamaged) {
      this.enqueue('DAMAGE', 2, 'Suspension took a knock. Wheel might pull a touch.', 'susp', nowMs, 25_000);
    }
    this.prevSuspDamaged = suspBad;

    if (!this.finalLapAnnounced && params.totalLaps >= 2 && params.lap === params.totalLaps && params.pitState === 'ON_TRACK') {
      this.finalLapAnnounced = true;
      this.enqueue('TARGET', 2, pickVariant(['Last lap. Give it everything.', 'Final lap now. Bring it home.']), 'final_lap', nowMs, 30_000, 'final_lap');
    }

    const hot = params.damage.overheatLevel >= 0.78;
    if (hot && !this.prevOverheat) {
      this.enqueue('DAMAGE', 2, 'PU temps creeping up. Lift and coast a fraction, harvest on the straight.', 'overheat', nowMs, 18_000, 'overheat');
    }
    this.prevOverheat = hot;

    if (params.flag !== this.prevFlag) {
      if (params.flag === 'VSC') {
        this.enqueue('FLAG', 3, 'Virtual safety car, mate. Keep that delta positive.', 'flag_vsc', nowMs, 8_000, 'flag_vsc');
      } else if (params.flag === 'SC') {
        this.enqueue('FLAG', 3, 'Safety car is out. Mind the delta and keep warmth in the tyres.', 'flag_sc', nowMs, 8_000, 'flag_sc');
      } else if (params.flag === 'RED') {
        this.enqueue('FLAG', 3, 'Red flag, red flag. Slow down and bring it back to the pits.', 'flag_red', nowMs, 8_000, 'flag_red');
      } else if (params.flag === 'YELLOW') {
        this.enqueue('FLAG', 2, 'Yellow flag ahead — be ready to lift.', 'flag_yellow', nowMs, 9_000, 'flag_yellow');
      } else if (params.flag === 'BLUE') {
        this.enqueue('FLAG', 2, 'Blue flag behind, mate. Faster car coming through — let him past.', 'flag_blue', nowMs, 10_000, 'flag_blue');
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
      const clipId = params.weather === 'WET' ? 'weather_wet' : params.weather === 'DAMP' ? 'weather_damp' : 'weather_dry';
      this.enqueue('WEATHER', 2, msg, 'weather', nowMs, 10_000, clipId);
      this.prevWeather = params.weather;
    }

    const lapsLeft = params.totalLaps - params.lap;
    if (!this.pitWindowAnnounced && params.tyreWearPct >= 65 && lapsLeft > 1 && params.pitState === 'ON_TRACK') {
      this.pitWindowAnnounced = true;
      const sideLabel = params.pitSide === 'right' ? 'right' : 'left';
      this.enqueue(
        'PIT',
        2,
        `Pit window is open, mate. Call box when you want it — entry is on the ${sideLabel}.`,
        'pit_window',
        nowMs,
        30_000,
        params.pitSide === 'right' ? 'pit_window_right' : 'pit_window_left'
      );
    }

    if (params.pitState === 'REQUESTED' && params.distanceToPitEntryM !== undefined && params.distanceToPitEntryM !== null && params.distanceToPitEntryM > 0 && params.distanceToPitEntryM < 250) {
      const sideLabel = params.pitSide === 'right' ? 'right' : 'left';
      this.enqueue(
        'PIT',
        3,
        `Box this lap, box this lap. Entry on the ${sideLabel} in ${Math.round(params.distanceToPitEntryM)} meters.`,
        'pit_turnin_now',
        nowMs,
        12_000,
        params.pitSide === 'right' ? 'pit_req_right' : 'pit_req_left'
      );
    }
    if (params.missedPitEntry) {
      this.enqueue('PIT', 2, 'Copy, stayed out. No worries, we go again next lap.', 'pit_missed', nowMs, 5_000, 'pit_missed');
    }

    if (params.pitState !== this.prevPitState) {
      if (params.pitState === 'REQUESTED') {
        const sideLabel = params.pitSide === 'right' ? 'right' : 'left';
        this.enqueue(
          'PIT',
          2,
          `Copy, box this lap. Pit entry on the ${sideLabel}, brake hard before the line.`,
          'pit_req',
          nowMs,
          2_000,
          params.pitSide === 'right' ? 'pit_req_right' : 'pit_req_left'
        );
      } else if (params.pitState === 'FAST_LANE') {
        this.enqueue('PIT', 2, 'Limiter good. Watch the countdown for our turn-in.', 'pit_in', nowMs, 2_000, 'pit_in');
      } else if (params.pitState === 'BOX_TURN_IN') {
        const isOpt = params.pitTurnInBonusSec <= -0.2;
        const isOff = params.pitTurnInBonusSec >= 0.4;
        const skillNote = isOpt
          ? `Mega turn-in, mate! Found ${Math.abs(params.pitTurnInBonusSec).toFixed(2)} seconds right there.`
          : isOff
            ? `Just a touch off on the turn-in, lost ${params.pitTurnInBonusSec.toFixed(2)}.`
            : 'Lovely, straight onto the marks.';
        this.enqueue(
          'PIT',
          1,
          skillNote,
          'pit_turnin_eval',
          nowMs,
          2_000,
          isOpt ? 'pit_turnin_opt' : isOff ? 'pit_turnin_off' : 'pit_turnin_ok'
        );
      } else if (params.pitState === 'SERVICING' && (params.pitPenaltyRemainingSec ?? 0) > 0.2) {
        this.enqueue(
          'FLAG',
          3,
          'Serving our penalty now — mechanics hands off until the timer clears.',
          'pen_serve_pit',
          nowMs,
          4_000,
          'pen_serve_pit'
        );
      } else if (params.pitState === 'ON_TRACK' && this.prevPitState === 'BOX_RELEASE') {
        this.pitWindowAnnounced = false;
        this.enqueue('PIT', 1, 'Clear exit, mate — push past the line and build the temp.', 'pit_out', nowMs, 4_000, 'pit_out');
      }
      this.prevPitState = params.pitState;
    }

    if (params.autopilotActive && !this.prevAutopilot) {
      this.enqueue('AUTOPILOT', 1, 'Hands off, autopilot on. This lap will not count.', 'autopilot', nowMs, 6_000, 'autopilot');
    }
    this.prevAutopilot = params.autopilotActive;

    return this.activeMessage;
  }

  public reportCarStopped(driverCode: string, reason: string, nowMs = performance.now(), sector?: 1 | 2 | 3): void {
    const shortReason = reason.toLowerCase().includes('power') ? 'engine issue' : reason.toLowerCase().includes('gear') ? 'gearbox' : 'stopped';
    const secTxt = sector ? ` in Sector ${sector}` : '';
    this.enqueue('FLAG', 2, `Yellow${secTxt} — ${driverCode} ${shortReason}, off the line.`, `ret_${driverCode}`, nowMs, 20_000);
  }

  public reportNoOvertake(text: string, nowMs = performance.now()): void {
    const upper = text.toUpperCase();
    const clipId = upper.includes('GIVE BACK') ? 'no_overtake_giveback' : 'no_overtake_sc';
    this.enqueue('FLAG', 3, text, 'no_overtake', nowMs, 4_000, clipId);
  }

  public reportPenalty(sec: number, reason: string, nowMs = performance.now()): void {
    const msg = sec >= 10
      ? `Stewards gave us ten seconds for ${reason.toLowerCase()}.`
      : `Five-second penalty — ${reason.toLowerCase()}. Keep it clean.`;
    const clipId = sec >= 10 ? 'pen_10' : 'pen_5';
    this.enqueue('FLAG', 3, msg, `pen_${sec}`, nowMs, 6_000, clipId);
  }

  public reportRivalPit(
    rivalCode: string,
    event: 'BOXING' | 'FAKE_PIT' | 'EXITED',
    gapSec: number,
    nowMs = performance.now()
  ): void {
    if (Math.abs(gapSec) > 5.0 && event !== 'FAKE_PIT') return;
    if (event === 'FAKE_PIT') {
      this.enqueue('RIVAL', 2, `${rivalCode} dummy stop — stayed out.`, `fake_${rivalCode}`, nowMs, 12_000);
    } else if (event === 'BOXING') {
      this.enqueue('RIVAL', 2, `${rivalCode} boxed. Push now.`, `box_${rivalCode}`, nowMs, 12_000);
    } else {
      this.enqueue('RIVAL', 1, `${rivalCode} back out on fresh tyres.`, `exit_${rivalCode}`, nowMs, 15_000);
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
      this.enqueue('REWARD', 2, 'Good lap. Target hit — crew found a quarter second.', 'reward_time', nowMs, 2_000, 'reward_time');
    }

    if (!this.targets.positionTargetMet && params.position <= this.targets.targetPosition && params.isRaceFinish) {
      this.targets.positionTargetMet = true;
      this.rewards.pitStopBonusSec = Math.max(-0.6, this.rewards.pitStopBonusSec - 0.20);
      this.rewards.pointsMultiplier = 1.25;
      this.rewards.teamConfidence += 15;
      this.rewards.lastRewardBanner = `TARGET P${this.targets.targetPosition} MET — 1.25x POINTS`;
      this.rewards.lastRewardExpiresMs = nowMs + 6500;
      this.enqueue('REWARD', 2, `Nice one. P${this.targets.targetPosition} — job done.`, 'reward_pos', nowMs, 2_000, 'reward_pos');
    }
  }

  private getWaveShaperCurve(): Float32Array<ArrayBuffer> {
    if (this.waveShaperCurve) return this.waveShaperCurve;
    const samples = 256;
    const buf = new ArrayBuffer(samples * 4);
    const curve = new Float32Array(buf);
    const k = 2.4;
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = Math.tanh(k * x) / Math.tanh(k);
    }
    this.waveShaperCurve = curve;
    return curve;
  }

  private playFallbackSpeech(priority: RadioPriority, text: string): void {
    this.ensureVoiceSelection();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window && this.voiceIsHighQuality && this.selectedVoice) {
      if (priority === 3) window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.voice = this.selectedVoice;
      utter.rate = 1.08 + (Math.random() * 0.04 - 0.02);
      utter.pitch = 0.98 + (Math.random() * 0.04 - 0.02);
      utter.volume = 0.88;
      utter.onstart = () => this.playRadioChirp(false);
      utter.onend = () => this.playRadioChirp(true);
      window.speechSynthesis.speak(utter);
    } else {
      this.playRadioChirp(false);
      if (typeof window !== 'undefined') {
        window.setTimeout(() => this.playRadioChirp(true), 220);
      }
    }
  }

  /** Play pre-rendered neural British F1 engineer MP3 through an authentic VHF radio DSP chain. */
  private playNeuralClip(clipId: string, priority: RadioPriority, fallbackText: string): void {
    const ctx = this.getAudioCtx();
    if (!ctx || typeof fetch === 'undefined') {
      this.playFallbackSpeech(priority, fallbackText);
      return;
    }

    const startPlayback = (buffer: AudioBuffer) => {
      if (this.muted) return;
      if (this.activeClipSource) {
        if (priority < 3) return;
        try {
          this.activeClipSource.stop();
        } catch {
          // Ignore already stopped source
        }
        this.activeClipSource = null;
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 340;
      hp.Q.value = 0.7;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 3100;
      lp.Q.value = 0.75;

      const shaper = ctx.createWaveShaper();
      shaper.curve = this.getWaveShaperCurve();
      shaper.oversample = '2x';

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 8;
      comp.ratio.value = 6;
      comp.attack.value = 0.004;
      comp.release.value = 0.08;

      const gain = ctx.createGain();
      gain.gain.value = 0.95;

      source.connect(hp);
      hp.connect(lp);
      lp.connect(shaper);
      shaper.connect(comp);
      comp.connect(gain);
      gain.connect(ctx.destination);

      this.activeClipSource = source;
      this.playRadioChirp(false);
      source.onended = () => {
        if (this.activeClipSource === source) this.activeClipSource = null;
        this.playRadioChirp(true);
      };
      source.start();
    };

    const cached = this.clipCache.get(clipId);
    if (cached) {
      startPlayback(cached);
      return;
    }
    if (cached === null) {
      this.playFallbackSpeech(priority, fallbackText);
      return;
    }

    const baseUrl = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
    const url = `${baseUrl}radio/${clipId}.mp3`;
    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((arr) => ctx.decodeAudioData(arr))
      .then((buf) => {
        this.clipCache.set(clipId, buf);
        startPlayback(buf);
      })
      .catch(() => {
        this.clipCache.set(clipId, null);
        this.playFallbackSpeech(priority, fallbackText);
      });
  }

  private enqueue(
    category: RadioMessage['category'],
    priority: RadioPriority,
    text: string,
    cooldownKey: string,
    nowMs: number,
    cooldownMs: number,
    clipId?: string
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

    if (!this.muted) {
      if (clipId) {
        this.playNeuralClip(clipId, priority, text);
      } else {
        this.playFallbackSpeech(priority, text);
      }
    }
  }
}

function formatShortLap(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(2).padStart(5, '0');
  return `${m}:${s}`;
}
