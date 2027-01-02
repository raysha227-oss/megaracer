import type { DriverInput, ErsSetting, TcAbsLevel } from '../physics/types';
import type { TyreCompound } from '../car/carRig2026';

export interface InputHudSnapshot {
  throttle: number;
  brake: number;
  steer: number;
  wheelAngleDeg: number; // strictly -90..+90
  nextTyre: TyreCompound;
  tyreIndex: number;
  ersSetting: ErsSetting;
  ersModeIndex: number;
  stratMode: number;
  stratLabel: string;
  brakeBiasPct: number;
  brakeBiasIndex: number;
  tcAbsLevel: TcAbsLevel;
  tcLevelIndex: number;
  autopilotActive: boolean;
  lapInvalidatedByAutopilot: boolean;
  lookBackHeld: boolean;
  steerSensitivity: number;
}

export interface InputCallbacks {
  onCycleCamera?: () => void;
  onResetCar?: () => void;
  onTogglePause?: () => void;
  onToggleMute?: () => void;
  onToggleAutopilot?: (enabled: boolean) => void;
  onSteerSensChange?: (sens: number) => void;
  onStratChange?: (mode: number) => void;
  onCycleHalo?: () => void;
  onAbortLap?: () => void;
  onPointerLockChange?: (locked: boolean) => void;
}

export interface InputOptions {
  /** Kept optional for backwards-compatibility; mouse steering is disabled. */
  mouseSteeringEnabled?: boolean;
}

const TYRES: TyreCompound[] = ['SOFT', 'MEDIUM', 'HARD', 'INTER', 'WET'];
const ERS_MODES: ErsSetting[] = ['HARVEST', 'BALANCED', 'DEPLOY'];
const TC_ABS_OPTIONS: TcAbsLevel[] = ['OFF', 'LOW', 'HIGH'];
export const STRAT_LABELS: Record<number, string> = {
  1: 'QUALI MAX',
  2: 'ATTACK',
  3: 'PUSH',
  4: 'PACE',
  5: 'STD',
  6: 'TYRE SAVE',
  7: 'RECHARGE',
  8: 'COOL',
  9: 'LIFT SAVE',
  10: 'SC SAFE',
};

// Crisp two-stage keyboard steering rates per live sensitivity level [1..5] (GoRaceF1 immediacy)
const STEER_INITIAL_RATE = [9.5, 12.5, 15.5, 20.0, 26.0];
const STEER_SUSTAINED_RATE = [6.5, 8.5, 11.0, 14.5, 19.0];
const STEER_COUNTER_RATE = [18.0, 22.0, 26.0, 32.0, 38.0];

export class F1InputController {
  private readonly callbacks: InputCallbacks;
  private readonly keys = new Set<string>();

  private throttle = 0;
  private brake = 0;
  private steer = 0;
  private pendingPitToggle = false;
  private pendingDrsClose = false;

  private tyreIndex = 0;
  private ersModeIndex = 1; // BALANCED
  private stratMode = 5; // STANDARD
  private tcLevelIndex = 1; // LOW (synced with assistMode / Hub / Pause menu)
  private steerSensitivity = 3; // 1 (gentle) .. 5 (sharp), live [ / ] tuning
  private autopilotActive = false;
  private lapInvalidatedByAutopilot = false;
  private lastCamCycleMs = 0;

  // Scratch output (zero per-frame allocations)
  private readonly outInput: DriverInput = {
    throttle: 0,
    brake: 0,
    steer: 0,
    deploy: false,
    togglePit: false,
    toggleDrs: false,
    closeDrs: false,
    clutch: false,
  };

  constructor(_targetEl: HTMLElement, callbacks: InputCallbacks = {}, _options: InputOptions = {}) {
    this.callbacks = callbacks;
    this.attach();
  }

  private attach(): void {
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }

  public isMouseSteeringEnabled(): boolean {
    return false;
  }

  public isPointerLocked(): boolean {
    return false;
  }

  public setPaused(_p: boolean): void {}

  public setTcAbsLevel(level: TcAbsLevel): void {
    const idx = TC_ABS_OPTIONS.indexOf(level);
    if (idx >= 0) this.tcLevelIndex = idx;
  }

  public requestPointerLock(): void {}
  public exitPointerLock(): void {}

  public cycleNextTyre(): TyreCompound {
    this.tyreIndex = (this.tyreIndex + 1) % TYRES.length;
    return TYRES[this.tyreIndex];
  }

  public setStratMode(mode: number): void {
    const next = clamp(Math.round(mode), 1, 10);
    if (next !== this.stratMode) {
      this.stratMode = next;
      this.callbacks.onStratChange?.(next);
    }
  }

  private readonly onBlur = (): void => {
    this.keys.clear();
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;
    if (
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      code === 'Space' ||
      code === 'Tab'
    ) {
      e.preventDefault();
    }

    const isFresh = !e.repeat;
    const wasDown = this.keys.has(code);
    this.keys.add(code);
    if (!isFresh || wasDown) return;

    switch (code) {
      case 'KeyN':
        this.cycleNextTyre();
        break;
      case 'KeyE':
        this.ersModeIndex = (this.ersModeIndex + 1) % ERS_MODES.length;
        break;
      case 'Minus':
        this.ersModeIndex = Math.max(0, this.ersModeIndex - 1);
        break;
      case 'Equal':
        this.ersModeIndex = Math.min(ERS_MODES.length - 1, this.ersModeIndex + 1);
        break;
      case 'Digit1': this.setStratMode(1); break;
      case 'Digit2': this.setStratMode(2); break;
      case 'Digit3': this.setStratMode(3); break;
      case 'Digit4': this.setStratMode(4); break;
      case 'Digit5': this.setStratMode(5); break;
      case 'Digit6': this.setStratMode(6); break;
      case 'Digit7': this.setStratMode(7); break;
      case 'Digit8': this.setStratMode(8); break;
      case 'Digit9': this.setStratMode(9); break;
      case 'Digit0': this.setStratMode(10); break;
      case 'KeyM':
        this.callbacks.onToggleMute?.();
        break;
      case 'KeyP':
        this.pendingPitToggle = true;
        break;
      case 'KeyF':
        this.pendingDrsClose = true;
        break;
      case 'KeyU':
        this.autopilotActive = !this.autopilotActive;
        if (this.autopilotActive) this.lapInvalidatedByAutopilot = true;
        this.callbacks.onToggleAutopilot?.(this.autopilotActive);
        break;
      case 'KeyR':
        this.resetSteering();
        this.callbacks.onResetCar?.();
        break;
      case 'Escape':
        this.callbacks.onTogglePause?.();
        break;
      case 'KeyC': {
        e.preventDefault();
        const now = performance.now();
        if (now - this.lastCamCycleMs > 260) {
          this.lastCamCycleMs = now;
          this.callbacks.onCycleCamera?.();
        }
        break;
      }
      case 'BracketLeft':
        if (this.steerSensitivity > 1) {
          this.steerSensitivity -= 1;
          this.callbacks.onSteerSensChange?.(this.steerSensitivity);
        }
        break;
      case 'BracketRight':
        if (this.steerSensitivity < 5) {
          this.steerSensitivity += 1;
          this.callbacks.onSteerSensChange?.(this.steerSensitivity);
        }
        break;
      case 'Tab':
        this.callbacks.onAbortLap?.();
        break;
      default:
        break;
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  public triggerPitToggle(): void {
    this.pendingPitToggle = true;
  }

  public resetSteering(): void {
    this.steer = 0;
  }

  public clearHeld(): void {
    this.keys.clear();
  }

  public onNewLap(): void {
    this.lapInvalidatedByAutopilot = this.autopilotActive;
  }

  public sample(dt: number, _nowMs = performance.now()): DriverInput {
    const stepDt = Math.min(dt, 0.05);

    const kbThrottle = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    const kbBrake = this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0;
    const kbLeft = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0;
    const kbRight = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0;
    const kbSteer = kbRight - kbLeft;
    // Hold Shift for precision 64% partial throttle modulation (corner-exit feathering) or launch clutch pre-start
    const shiftHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const precisionMod = shiftHeld ? 0.64 : 1.0;

    const targetThrottle = kbThrottle * precisionMod;
    const targetBrake = kbBrake;

    // Zero pedal overlap on W <-> S transitions (matches real F1 25 footwork!)
    if (targetThrottle > 0.1 && targetBrake === 0) this.brake = 0;
    if (targetBrake > 0.1 && targetThrottle === 0) this.throttle = 0;

    // Crisp keyboard pedals: fast stomp to 100% brake, natural F1 25 trail-brake bleed when steering off-throttle
    const throttleRate = targetThrottle > this.throttle ? 9.6 : 24.0;
    let brakeRate: number;
    if (targetBrake > this.brake) {
      brakeRate = 17.5;
    } else if (targetBrake === 0 && targetThrottle === 0 && kbSteer !== 0 && this.brake > 0) {
      brakeRate = this.brake > 0.34 ? 22.0 : 8.8;
    } else {
      brakeRate = 24.0;
    }
    this.throttle += (targetThrottle - this.throttle) * Math.min(1, throttleRate * stepDt);
    this.brake += (targetBrake - this.brake) * Math.min(1, brakeRate * stepDt);
    if (this.throttle < 0.005) this.throttle = 0;
    if (this.brake < 0.005) this.brake = 0;

    const sensIdx = clamp(this.steerSensitivity - 1, 0, 4);
    const initialRate = STEER_INITIAL_RATE[sensIdx] ?? 13.8;
    const sustainedRate = STEER_SUSTAINED_RATE[sensIdx] ?? 8.6;
    const counterRate = STEER_COUNTER_RATE[sensIdx] ?? 23.5;

    if (kbSteer !== 0) {
      const isCounter = this.steer !== 0 && Math.sign(kbSteer) !== Math.sign(this.steer);
      let rate: number;
      if (isCounter) {
        rate = counterRate;
      } else if (Math.abs(this.steer) < 0.36) {
        rate = initialRate;
      } else {
        const blend = clamp((Math.abs(this.steer) - 0.36) / 0.24, 0, 1);
        rate = initialRate + (sustainedRate - initialRate) * blend;
      }
      this.steer += (kbSteer - this.steer) * Math.min(1, rate * stepDt);
    } else {
      this.steer += (0 - this.steer) * Math.min(1, 22.0 * stepDt);
    }
    if (Math.abs(this.steer) < 0.004) this.steer = 0;

    const togglePit = this.pendingPitToggle;
    this.pendingPitToggle = false;
    const closeDrs = this.pendingDrsClose;
    this.pendingDrsClose = false;

    this.outInput.throttle = this.throttle;
    this.outInput.brake = this.brake;
    this.outInput.steer = clamp(this.steer, -1, 1);
    this.outInput.deploy = this.keys.has('Space');
    this.outInput.togglePit = togglePit;
    this.outInput.toggleDrs = false;
    this.outInput.closeDrs = closeDrs;
    this.outInput.clutch = shiftHeld;
    return this.outInput;
  }

  public getNextTyre(): TyreCompound {
    return TYRES[this.tyreIndex];
  }
  public getTyreIndex(): number {
    return this.tyreIndex;
  }
  public getErsSetting(): ErsSetting {
    return ERS_MODES[this.ersModeIndex];
  }
  public getErsModeIndex(): number {
    return this.ersModeIndex;
  }
  public getStratMode(): number {
    return this.stratMode;
  }
  public getStratLabel(): string {
    return STRAT_LABELS[this.stratMode] ?? 'STD';
  }
  public getBrakeBiasPct(): number {
    return 56;
  }
  public getBrakeBiasIndex(): number {
    return 2;
  }
  public getTcAbsLevel(): TcAbsLevel {
    return TC_ABS_OPTIONS[this.tcLevelIndex];
  }
  public getTcLevelIndex(): number {
    return this.tcLevelIndex;
  }
  public getSteerSensitivity(): number {
    return this.steerSensitivity;
  }
  public getSteerSensMult(): number {
    return [0.78, 0.90, 1.04, 1.20, 1.38][this.steerSensitivity - 1] ?? 1.0;
  }
  public isAutopilotActive(): boolean {
    return this.autopilotActive;
  }
  public isLapInvalidatedByAutopilot(): boolean {
    return this.lapInvalidatedByAutopilot;
  }
  public isLookBackHeld(): boolean {
    return this.keys.has('KeyL');
  }

  public getHudState(): InputHudSnapshot {
    return {
      throttle: this.throttle,
      brake: this.brake,
      steer: this.steer,
      wheelAngleDeg: clamp(this.steer * 90, -90, 90),
      nextTyre: TYRES[this.tyreIndex],
      tyreIndex: this.tyreIndex,
      ersSetting: ERS_MODES[this.ersModeIndex],
      ersModeIndex: this.ersModeIndex,
      stratMode: this.stratMode,
      stratLabel: this.getStratLabel(),
      brakeBiasPct: 56,
      brakeBiasIndex: 2,
      tcAbsLevel: TC_ABS_OPTIONS[this.tcLevelIndex],
      tcLevelIndex: this.tcLevelIndex,
      autopilotActive: this.autopilotActive,
      lapInvalidatedByAutopilot: this.lapInvalidatedByAutopilot,
      lookBackHeld: this.keys.has('KeyL'),
      steerSensitivity: this.steerSensitivity,
    };
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
