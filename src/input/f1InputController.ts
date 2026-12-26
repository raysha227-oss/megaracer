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
  onCycleHalo?: () => void;
  onResetCar?: () => void;
  onTogglePause?: () => void;
  onToggleAutopilot?: (enabled: boolean) => void;
  onPointerLockChange?: (locked: boolean) => void;
  onSteerSensChange?: (sens: number) => void;
}

export interface InputOptions {
  /** Immutable for the session: enables horizontal mouse steering when true. */
  mouseSteeringEnabled?: boolean;
}

const TYRES: TyreCompound[] = ['SOFT', 'MEDIUM', 'HARD', 'INTER', 'WET'];
const ERS_MODES: ErsSetting[] = ['HARVEST', 'BALANCED', 'DEPLOY'];
const BRAKE_BIAS_OPTIONS = [52, 54, 56, 58, 60];
const TC_ABS_OPTIONS: TcAbsLevel[] = ['OFF', 'LOW', 'HIGH'];
// Crisp two-stage keyboard steering rates per live sensitivity level [1..5] (GoRaceF1 immediacy)
const STEER_INITIAL_RATE = [14.0, 18.0, 22.5, 27.5, 34.0];
const STEER_SUSTAINED_RATE = [9.5, 12.5, 16.0, 20.0, 25.0];
const STEER_COUNTER_RATE = [24.0, 28.0, 34.0, 40.0, 46.0];

export class F1InputController {
  private readonly targetEl: HTMLElement;
  private readonly callbacks: InputCallbacks;
  private readonly mouseSteeringEnabled: boolean;

  private readonly keys = new Set<string>();
  private mouseLeftDown = false;
  private mouseRightDown = false;
  private mouseSteerTarget = 0;
  private pointerLocked = false;
  private mousePaused = false;

  private throttle = 0;
  private brake = 0;
  private steer = 0;
  private pendingPitToggle = false;
  private pendingDrsToggle = false;

  private tyreIndex = 0;
  private ersModeIndex = 1; // BALANCED
  private brakeBiasIndex = 2; // 56%
  private tcLevelIndex = 1; // LOW (synced with assistMode on engine start)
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
  };

  constructor(targetEl: HTMLElement, callbacks: InputCallbacks = {}, options: InputOptions = {}) {
    this.targetEl = targetEl;
    this.callbacks = callbacks;
    this.mouseSteeringEnabled = Boolean(options.mouseSteeringEnabled);
    this.attach();
  }

  private attach(): void {
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    this.targetEl.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    if (this.mouseSteeringEnabled) {
      window.addEventListener('mousemove', this.onMouseMove);
      document.addEventListener('pointerlockchange', this.onPointerLockChange);
    }
    this.targetEl.addEventListener('contextmenu', this.onContextMenu);
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.targetEl.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    if (this.mouseSteeringEnabled) {
      window.removeEventListener('mousemove', this.onMouseMove);
      document.removeEventListener('pointerlockchange', this.onPointerLockChange);
      this.exitPointerLock();
    }
    this.targetEl.removeEventListener('contextmenu', this.onContextMenu);
  }

  public isMouseSteeringEnabled(): boolean {
    return this.mouseSteeringEnabled;
  }

  public isPointerLocked(): boolean {
    return this.pointerLocked;
  }

  public setPaused(p: boolean): void {
    this.mousePaused = p;
    if (p) this.exitPointerLock();
  }

  public setTcAbsLevel(level: TcAbsLevel): void {
    const idx = TC_ABS_OPTIONS.indexOf(level);
    if (idx >= 0) this.tcLevelIndex = idx;
  }

  public requestPointerLock(): void {
    if (!this.mouseSteeringEnabled || this.mousePaused) return;
    if (document.pointerLockElement === this.targetEl) return;
    try {
      const p = this.targetEl.requestPointerLock?.() as unknown as Promise<void> | undefined;
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      // Ignore user-gesture or sandbox rejections
    }
  }

  public exitPointerLock(): void {
    if (document.pointerLockElement === this.targetEl) {
      try {
        document.exitPointerLock?.();
      } catch {
        // Ignore
      }
    }
  }

  private readonly onPointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.targetEl;
    if (!this.pointerLocked) {
      this.mouseSteerTarget = 0;
      this.mouseLeftDown = false;
      this.mouseRightDown = false;
    }
    this.callbacks.onPointerLockChange?.(this.pointerLocked);
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private readonly onBlur = (): void => {
    this.keys.clear();
    this.mouseLeftDown = false;
    this.mouseRightDown = false;
    this.mouseSteerTarget = 0;
  };

  private readonly onMouseDown = (e: MouseEvent): void => {
    const tgt = e.target as HTMLElement | null;
    if (tgt && tgt.closest('button, input, select, .f1-pause-overlay, .f1-results-overlay')) return;
    if (this.mouseSteeringEnabled && !this.mousePaused && document.pointerLockElement !== this.targetEl) {
      this.requestPointerLock();
    }
    if (e.button === 0) this.mouseLeftDown = true;
    if (e.button === 2) {
      e.preventDefault();
      this.mouseRightDown = true;
    }
  };

  private readonly onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) this.mouseLeftDown = false;
    if (e.button === 2) this.mouseRightDown = false;
  };

  private readonly onMouseMove = (e: MouseEvent): void => {
    if (!this.mouseSteeringEnabled || this.mousePaused) return;
    if (document.pointerLockElement === this.targetEl) {
      this.mouseSteerTarget = clamp(this.mouseSteerTarget + e.movementX * 0.0028, -1, 1);
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;
    if (
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      code === 'Space'
    ) {
      e.preventDefault();
    }

    const isFresh = !e.repeat;
    const wasDown = this.keys.has(code);
    this.keys.add(code);
    if (!isFresh || wasDown) return;

    switch (code) {
      case 'KeyN':
        this.tyreIndex = (this.tyreIndex + 1) % TYRES.length;
        break;
      case 'Minus':
        this.ersModeIndex = Math.max(0, this.ersModeIndex - 1);
        break;
      case 'Equal':
        this.ersModeIndex = Math.min(ERS_MODES.length - 1, this.ersModeIndex + 1);
        break;
      case 'KeyB':
        this.brakeBiasIndex = (this.brakeBiasIndex + 1) % BRAKE_BIAS_OPTIONS.length;
        break;
      case 'KeyT':
        this.tcLevelIndex = (this.tcLevelIndex + 1) % TC_ABS_OPTIONS.length;
        break;
      case 'KeyP':
        this.pendingPitToggle = true;
        break;
      case 'KeyF':
        this.pendingDrsToggle = true;
        break;
      case 'Digit1':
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
      case 'KeyH':
        this.callbacks.onCycleHalo?.();
        break;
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
    this.mouseSteerTarget = 0;
  }

  public clearHeld(): void {
    this.keys.clear();
    this.mouseLeftDown = false;
    this.mouseRightDown = false;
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
    // Hold Shift for precision 64% partial throttle modulation (corner-exit feathering on keyboard!)
    const precisionMod = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 0.64 : 1.0;

    const targetThrottle = Math.max(kbThrottle * precisionMod, this.mouseLeftDown ? 1 : 0);
    const targetBrake = Math.max(kbBrake, this.mouseRightDown ? 1 : 0);

    // Zero pedal overlap on W <-> S transitions (matches real F1 25 footwork!)
    if (targetThrottle > 0.1 && targetBrake === 0) this.brake = 0;
    if (targetBrake > 0.1 && targetThrottle === 0) this.throttle = 0;

    // Crisp keyboard pedals: fast stomp to 100% brake, natural F1 25 trail-brake bleed when steering off-throttle
    const throttleRate = targetThrottle > this.throttle ? 9.6 : 24.0;
    let brakeRate: number;
    if (targetBrake > this.brake) {
      brakeRate = 17.5; // Fast straight-line stomp to 100% brake pressure
    } else if (targetBrake === 0 && targetThrottle === 0 && kbSteer !== 0 && this.brake > 0) {
      // Drop-brake & bleed: drop rapidly from 100% -> 34%, then smoothly bleed 34% -> 0% for front-axle turn-in bite!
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
      // Direct responsive WASD steering (immediate initial bite, smooth progressive build, instant counter-steer)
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
    } else if (this.mouseSteeringEnabled && this.pointerLocked) {
      if (Math.abs(this.mouseSteerTarget) < 0.045) {
        this.mouseSteerTarget *= Math.exp(-3.0 * stepDt);
        if (Math.abs(this.mouseSteerTarget) < 0.006) this.mouseSteerTarget = 0;
      }
      this.steer += (this.mouseSteerTarget - this.steer) * Math.min(1, 16.0 * stepDt);
    } else {
      // Crisp self-aligning return to center when keys are released (worldYaw holds dead straight!)
      this.steer += (0 - this.steer) * Math.min(1, 22.0 * stepDt);
    }
    if (Math.abs(this.steer) < 0.004) this.steer = 0;

    const togglePit = this.pendingPitToggle;
    this.pendingPitToggle = false;
    const toggleDrs = this.pendingDrsToggle;
    this.pendingDrsToggle = false;

    this.outInput.throttle = this.throttle;
    this.outInput.brake = this.brake;
    this.outInput.steer = clamp(this.steer, -1, 1);
    this.outInput.deploy = this.keys.has('Space') || this.keys.has('KeyE');
    this.outInput.togglePit = togglePit;
    this.outInput.toggleDrs = toggleDrs;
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
  public getBrakeBiasPct(): number {
    return BRAKE_BIAS_OPTIONS[this.brakeBiasIndex];
  }
  public getBrakeBiasIndex(): number {
    return this.brakeBiasIndex;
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
      brakeBiasPct: BRAKE_BIAS_OPTIONS[this.brakeBiasIndex],
      brakeBiasIndex: this.brakeBiasIndex,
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
