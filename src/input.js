/**
 * FIA 2026-2027 Formula 1 Simulation — Input Controller
 *
 * Zero-dependency ES module safe for browsers and headless Node.js ESM tests.
 *
 * CRITICAL CONTRACT:
 * - Mouse movement NEVER pans, tilts, or rotates camera look direction.
 * - Mouse ONLY steers the cockpit steering wheel (with deadzone, curve, and
 *   smart hybrid WASD handoff) and hovers/clicks physical steering wheel controls.
 */

import { TYRE_ORDER } from './constants.js';

const MOUSE_STEER_HALF_SPAN_FRAC = 0.34;
const MOUSE_DEADZONE = 0.035;
const MOUSE_CURVE_EXP = 1.35;
const MOUSE_REENGAGE_PX = 6;
const MOUSE_FILTER_HZ = 26;
const MOUSE_LEAVE_DECAY_HZ = 9.0;

const BRAKE_BIAS_STEP = 0.005; // 0.5% per tap / wheel notch
const DIFF_LOCK_STEP = 0.05;   // 5% per tap / click on DIFF wheel control
const ENGINE_BRAKE_STEP = 1;   // 1 step (range 1..5)
const WHEEL_STEP_THRESHOLD = 40;
const WHEEL_COOLDOWN_MS = 60;

const THROTTLE_LOW_ATTACK = 4.8;
const THROTTLE_HIGH_ATTACK = 8.0;
const THROTTLE_KNEE = 0.45;
const THROTTLE_RELEASE = 11.5;

const BRAKE_ATTACK = 8.5;
const BRAKE_RELEASE = 12.0;

const STEER_LOW_SPEED_ATTACK = 7.0;
const STEER_HIGH_SPEED_ATTACK = 2.8;
const STEER_COUNTER_MULT = 1.6;
const STEER_LOW_SPEED_RETURN = 11.0;
const STEER_HIGH_SPEED_RETURN = 8.5;
const STEER_SPEED_REF_MS = 85; // ~306 km/h

const MAX_DT = 0.05;
const DEFAULT_DT = 1 / 60;

const TYRE_KEYS = {
  Digit1: TYRE_ORDER[0], // SOFT
  Digit2: TYRE_ORDER[1], // MEDIUM
  Digit3: TYRE_ORDER[2], // HARD
  Digit4: TYRE_ORDER[3], // INTER
  Digit5: TYRE_ORDER[4], // WET
};

const PREVENT_DEFAULT_CODES = new Set([
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

const WHEEL_BUTTON_IDS = new Set([
  'BST',
  'AERO',
  'ERS',
  'BB-',
  'BB+',
  'BOX',
  'MS',
  'DIFF',
]);

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return 0;
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function moveToward(cur, target, maxDelta) {
  if (cur < target) return Math.min(cur + maxDelta, target);
  if (cur > target) return Math.max(cur - maxDelta, target);
  return target;
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(target.isContentEditable);
}

function normalizeHitId(hit) {
  if (!hit) return null;
  if (typeof hit === 'string') return hit;
  if (typeof hit === 'object' && typeof hit.id === 'string') return hit.id;
  return null;
}

function isDrivingPhase(phase) {
  return phase === null || phase === undefined || phase === 'LIGHTS' || phase === 'RACING';
}

function mapMouseToSteer(x, rectWidth) {
  const safeWidth = Math.max(1, Number.isFinite(rectWidth) ? rectWidth : 1);
  const raw = clamp((x - safeWidth * 0.5) / (safeWidth * MOUSE_STEER_HALF_SPAN_FRAC), -1, 1);
  const absRaw = Math.abs(raw);
  if (absRaw <= MOUSE_DEADZONE) return 0;
  const u = clamp((absRaw - MOUSE_DEADZONE) / (1 - MOUSE_DEADZONE), 0, 1);
  const mag = Math.pow(u, MOUSE_CURVE_EXP);
  return raw < 0 ? -mag : mag;
}

/**
 * Create a unified keyboard + mouse-steering + steering-wheel-button input controller.
 *
 * All-automatic gearbox: no manual gear shifting keys (`poll().shiftUp/shiftDown`
 * remain `false` for backward compatibility).
 *
 * Supported callbacks (all optional):
 * - onToggleAeroMode()         : KeyF (toggle DRS / Active Aero mode: MANUAL / AUTO)
 * - onErsCycle(dir)            : KeyQ (-1) / KeyE (+1) / ERS wheel click (+1) / horiz scroll
 * - onDeployCycle(dir)         : KeyU (-1) / KeyI (+1) (deploy mode: LOW/MED/HIGH/HOTLAP)
 * - onBrakeBias(delta)         : KeyZ / BB- / wheel down (-0.005), KeyX / BB+ / wheel up (+0.005)
 * - onDiffChange(delta)        : KeyC (-0.05) / KeyV (+0.05) / DIFF wheel click (+0.05)
 * - onEngineBrake(delta)       : KeyJ (-1) / KeyK (+1) (engine braking 1..5)
 * - onCycleAssist()            : KeyN (cycle ABS/TC assist: NOOB -> INTERMEDIATE -> PRO)
 * - onPitRequest()             : KeyP or BOX wheel click
 * - onPitLimiter(enabled)      : KeyL / KeyB toggle (poll().pitLimiter also reflects manual state)
 * - onSelectTyre(compoundId)   : Digit1..Digit5 ('SOFT'|'MEDIUM'|'HARD'|'INTER'|'WET')
 * - onToggleMouseSteer(enabled): KeyT or MS wheel click
 * - onToggleAero()             : AERO wheel click (if omitted, toggles via poll().toggleAero)
 * - onToggleHints()            : KeyH (hide/show key hints)
 * - onRestart()                : KeyR
 * - onMute()                   : KeyM
 * - onPause()                  : Escape
 * - onWheelClick(controlId)    : fired on any recognized steering-wheel button press
 *
 * Keyboard DRS/Active Aero toggle (`Space`) is emitted via edge-triggered
 * `poll().toggleAero` and flipped `poll().requestAero` to prevent double-toggling.
 */
export function createInputController(canvas, cockpitHitTestFn, callbacks = {}) {
  const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  const hasDocument = typeof document !== 'undefined' && typeof document.addEventListener === 'function';
  const hasCanvas = Boolean(canvas && typeof canvas.addEventListener === 'function');
  const cb = callbacks && typeof callbacks === 'object' ? callbacks : {};

  let destroyed = false;

  // Held physical keys (by event.code)
  const keys = new Set();
  let lastSteerKey = null; // 'left' | 'right' | null (SOCD priority)

  // Continuous smoothed control values
  let throttle = 0;
  let brake = 0;
  let steer = 0;
  let mouseSteerFiltered = 0;

  // Mouse steering & cockpit button state (zero camera look state)
  let mouseSteerEnabled = true;
  let mouseSteerActive = false;
  let mouseSteerTarget = 0;
  let hasPointerPos = false;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let kbSteerAnchorValid = false;
  let kbSteerAnchorX = 0;
  let kbSteerAnchorY = 0;
  let pointerInsideCanvas = false;

  let hoveredControl = null;
  let activeControl = null;
  let activePointerId = null;
  let boostButtonHeld = false;
  let lastCursor = '';

  // Edge-triggered & stateful driving commands
  let pendingToggleAero = false;
  let fallbackAeroState = false;
  let pitLimiterManual = false;

  // Wheel scroll accumulator
  let wheelAccumY = 0;
  let wheelAccumX = 0;
  let lastWheelTimeMs = 0;

  // Cached context from latest poll() for pointer hit-testing & phase transitions
  let currentCar = null;
  let lastPhase = null;
  let lastPaused = false;
  let lastPollTimeMs = null;

  // Pre-allocated return objects to avoid per-frame GC churn
  const pollResult = {
    throttle: 0,
    brake: 0,
    steer: 0,
    boost: false,
    requestAero: false,
    toggleAero: false,
    shiftUp: false,
    shiftDown: false,
    pitLimiter: false,
  };

  const stateResult = {
    mouseSteerActive: false,
    mouseSteerEnabled: true,
    mouseXNorm: 0,
    hoveredControl: null,
    activeControl: null,
  };

  function safeCall(fn, arg) {
    if (typeof fn === 'function') {
      fn(arg);
    }
  }

  function updateCursor() {
    if (!hasCanvas || !canvas.style) return;
    const desired = hoveredControl ? 'pointer' : 'default';
    if (desired !== lastCursor) {
      lastCursor = desired;
      canvas.style.cursor = desired;
    }
  }

  function getCanvasRect() {
    if (!hasCanvas || typeof canvas.getBoundingClientRect !== 'function') return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)) return null;
    if (rect.width <= 0 || rect.height <= 0) return null;
    return rect;
  }

  function hitTest(x, y, rect) {
    if (typeof cockpitHitTestFn !== 'function' || !rect) return null;
    return normalizeHitId(cockpitHitTestFn(x, y, rect.width, rect.height, currentCar));
  }

  function getKeyboardSteerDir() {
    const left = keys.has('KeyA') || keys.has('ArrowLeft');
    const right = keys.has('KeyD') || keys.has('ArrowRight');
    if (left && right) {
      if (lastSteerKey === 'left') return -1;
      if (lastSteerKey === 'right') return 1;
      return 0;
    }
    if (left) return -1;
    if (right) return 1;
    return 0;
  }

  function clearAllInputs(resetRamps) {
    keys.clear();
    lastSteerKey = null;
    boostButtonHeld = false;
    activeControl = null;
    activePointerId = null;
    hoveredControl = null;
    mouseSteerActive = false;
    mouseSteerTarget = 0;
    kbSteerAnchorValid = false;
    pendingToggleAero = false;
    wheelAccumX = 0;
    wheelAccumY = 0;
    if (resetRamps) {
      throttle = 0;
      brake = 0;
      steer = 0;
      mouseSteerFiltered = 0;
    }
    updateCursor();
  }

  function setMouseSteerEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === mouseSteerEnabled) return mouseSteerEnabled;
    mouseSteerEnabled = next;
    if (!mouseSteerEnabled) {
      mouseSteerActive = false;
      mouseSteerTarget = 0;
      kbSteerAnchorValid = false;
    } else {
      // Wait for intentional pointer movement (> 6px) before re-engaging so
      // clicking MS or pressing KeyT never yanks the wheel abruptly.
      mouseSteerActive = false;
      if (hasPointerPos) {
        kbSteerAnchorX = lastPointerX;
        kbSteerAnchorY = lastPointerY;
        kbSteerAnchorValid = true;
      } else {
        kbSteerAnchorValid = false;
      }
    }
    return mouseSteerEnabled;
  }

  function setPitLimiter(val) {
    pitLimiterManual = Boolean(val);
    pollResult.pitLimiter = pitLimiterManual;
    return pitLimiterManual;
  }

  function setPaused(val) {
    const next = Boolean(val);
    const wasPaused = lastPaused;
    lastPaused = next;
    if (next && !wasPaused) {
      clearAllInputs(true);
    }
    return lastPaused;
  }

  function fireCockpitControl(controlId) {
    if (!WHEEL_BUTTON_IDS.has(controlId)) return;
    safeCall(cb.onWheelClick, controlId);

    switch (controlId) {
      case 'BST':
        boostButtonHeld = true;
        break;
      case 'AERO':
        if (typeof cb.onToggleAero === 'function') {
          cb.onToggleAero();
        } else {
          pendingToggleAero = true;
        }
        break;
      case 'ERS':
        safeCall(cb.onErsCycle, 1);
        break;
      case 'BB-':
        safeCall(cb.onBrakeBias, -BRAKE_BIAS_STEP);
        break;
      case 'BB+':
        safeCall(cb.onBrakeBias, BRAKE_BIAS_STEP);
        break;
      case 'BOX':
        safeCall(cb.onPitRequest);
        break;
      case 'MS': {
        const enabled = setMouseSteerEnabled(!mouseSteerEnabled);
        safeCall(cb.onToggleMouseSteer, enabled);
        break;
      }
      case 'DIFF':
        safeCall(cb.onDiffChange, DIFF_LOCK_STEP);
        break;
      default:
        break;
    }
  }

  function onKeyDown(e) {
    if (destroyed || !e) return;
    if (isEditableTarget(e.target)) return;

    const code = e.code;
    if (!code) return;

    const drivingAllowed = isDrivingPhase(lastPhase) && !lastPaused;

    if (drivingAllowed) {
      if (PREVENT_DEFAULT_CODES.has(code)) {
        e.preventDefault();
      }

      keys.add(code);

      // Steering SOCD tracking + immediate keyboard priority over mouse steering
      if (code === 'KeyA' || code === 'ArrowLeft') {
        if (!e.repeat) lastSteerKey = 'left';
        mouseSteerActive = false;
        if (hasPointerPos) {
          kbSteerAnchorX = lastPointerX;
          kbSteerAnchorY = lastPointerY;
          kbSteerAnchorValid = true;
        }
      } else if (code === 'KeyD' || code === 'ArrowRight') {
        if (!e.repeat) lastSteerKey = 'right';
        mouseSteerActive = false;
        if (hasPointerPos) {
          kbSteerAnchorX = lastPointerX;
          kbSteerAnchorY = lastPointerY;
          kbSteerAnchorValid = true;
        }
      }
    }

    if (e.repeat) return;

    // Global utility keys
    if (code === 'Escape') {
      e.preventDefault();
      safeCall(cb.onPause);
      return;
    }
    if (code === 'KeyM') {
      safeCall(cb.onMute);
      return;
    }
    if (code === 'KeyH') {
      safeCall(cb.onToggleHints);
      return;
    }

    const canRestart =
      lastPhase !== 'MENU' &&
      (lastPhase === 'LIGHTS' || lastPhase === 'RACING' || lastPhase === 'FINISHED' || lastPaused || lastPhase === null);
    if (code === 'KeyR') {
      if (!canRestart) return;
      safeCall(cb.onRestart);
      return;
    }

    const canAdjustSettings =
      lastPhase !== 'MENU' &&
      lastPhase !== 'FINISHED' &&
      (isDrivingPhase(lastPhase) || lastPaused);
    if (code === 'KeyT') {
      if (!canAdjustSettings) return;
      const enabled = setMouseSteerEnabled(!mouseSteerEnabled);
      safeCall(cb.onToggleMouseSteer, enabled);
      return;
    }
    if (code === 'KeyN') {
      if (!canAdjustSettings) return;
      safeCall(cb.onCycleAssist);
      return;
    }

    if (!drivingAllowed) return;

    if (code === 'Space') {
      e.preventDefault();
      pendingToggleAero = true;
      return;
    }
    if (code === 'KeyF') {
      safeCall(cb.onToggleAeroMode);
      return;
    }
    if (code === 'KeyQ') {
      safeCall(cb.onErsCycle, -1);
      return;
    }
    if (code === 'KeyE') {
      safeCall(cb.onErsCycle, 1);
      return;
    }
    if (code === 'KeyU') {
      safeCall(cb.onDeployCycle, -1);
      return;
    }
    if (code === 'KeyI') {
      safeCall(cb.onDeployCycle, 1);
      return;
    }
    if (code === 'KeyZ') {
      safeCall(cb.onBrakeBias, -BRAKE_BIAS_STEP);
      return;
    }
    if (code === 'KeyX') {
      safeCall(cb.onBrakeBias, BRAKE_BIAS_STEP);
      return;
    }
    if (code === 'KeyC') {
      safeCall(cb.onDiffChange, -DIFF_LOCK_STEP);
      return;
    }
    if (code === 'KeyV') {
      safeCall(cb.onDiffChange, DIFF_LOCK_STEP);
      return;
    }
    if (code === 'KeyJ') {
      safeCall(cb.onEngineBrake, -ENGINE_BRAKE_STEP);
      return;
    }
    if (code === 'KeyK') {
      safeCall(cb.onEngineBrake, ENGINE_BRAKE_STEP);
      return;
    }
    if (code === 'KeyP') {
      safeCall(cb.onPitRequest);
      return;
    }
    if (code === 'KeyL' || code === 'KeyB') {
      pitLimiterManual = !pitLimiterManual;
      safeCall(cb.onPitLimiter, pitLimiterManual);
      return;
    }

    const tyreCompound = TYRE_KEYS[code];
    if (tyreCompound) {
      safeCall(cb.onSelectTyre, tyreCompound);
    }
  }

  function onKeyUp(e) {
    if (destroyed || !e) return;
    const code = e.code;
    if (!code) return;

    keys.delete(code);

    if (code === 'KeyA' || code === 'ArrowLeft' || code === 'KeyD' || code === 'ArrowRight') {
      const left = keys.has('KeyA') || keys.has('ArrowLeft');
      const right = keys.has('KeyD') || keys.has('ArrowRight');
      if (left && !right) lastSteerKey = 'left';
      else if (right && !left) lastSteerKey = 'right';
      else if (!left && !right) {
        lastSteerKey = null;
        if (hasPointerPos) {
          kbSteerAnchorX = lastPointerX;
          kbSteerAnchorY = lastPointerY;
          kbSteerAnchorValid = true;
        }
      }
    }
  }

  function onPointerMove(e) {
    if (destroyed || !e) return;
    const rect = getCanvasRect();
    if (!rect) return;

    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    const wasFirstPointer = !hasPointerPos;
    hasPointerPos = true;
    pointerInsideCanvas = true;
    lastPointerX = x;
    lastPointerY = y;

    // Cockpit steering wheel button hover feedback (works even if mouse steer is off)
    const drivingAllowed = isDrivingPhase(lastPhase) && !lastPaused;
    hoveredControl = drivingAllowed ? hitTest(x, y, rect) : null;
    updateCursor();

    // Freeze steering updates while actively pressing/holding a cockpit wheel button
    if (activeControl !== null || !drivingAllowed) return;

    if (!mouseSteerEnabled) {
      mouseSteerActive = false;
      mouseSteerTarget = 0;
      return;
    }

    const keyDir = getKeyboardSteerDir();
    if (keyDir !== 0) {
      // Keyboard holds immediate priority while A/D is pressed
      mouseSteerActive = false;
      kbSteerAnchorX = x;
      kbSteerAnchorY = y;
      kbSteerAnchorValid = true;
      return;
    }

    if (!mouseSteerActive) {
      if (wasFirstPointer || !kbSteerAnchorValid) {
        if (wasFirstPointer) {
          mouseSteerActive = true;
        } else {
          kbSteerAnchorX = x;
          kbSteerAnchorY = y;
          kbSteerAnchorValid = true;
          return;
        }
      } else {
        const movedPx = Math.hypot(x - kbSteerAnchorX, y - kbSteerAnchorY);
        if (movedPx <= MOUSE_REENGAGE_PX) return;
        mouseSteerActive = true;
        kbSteerAnchorValid = false;
      }
    }

    mouseSteerTarget = mapMouseToSteer(x, rect.width);
  }

  function onPointerDown(e) {
    if (destroyed || !e) return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    if (!isDrivingPhase(lastPhase) || lastPaused) return;

    const rect = getCanvasRect();
    if (!rect) return;

    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    hasPointerPos = true;
    pointerInsideCanvas = true;
    lastPointerX = x;
    lastPointerY = y;

    const hitId = hitTest(x, y, rect);
    hoveredControl = hitId;
    updateCursor();

    if (hitId && WHEEL_BUTTON_IDS.has(hitId)) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      activeControl = hitId;
      activePointerId = typeof e.pointerId === 'number' ? e.pointerId : null;
      fireCockpitControl(hitId);
    }
  }

  function onPointerUp(e) {
    if (destroyed) return;
    if (activePointerId !== null && e && typeof e.pointerId === 'number' && e.pointerId !== activePointerId) {
      return;
    }
    if (activeControl === 'BST') {
      boostButtonHeld = false;
    }
    activeControl = null;
    activePointerId = null;

    if (hasPointerPos && mouseSteerEnabled && mouseSteerActive && pointerInsideCanvas) {
      kbSteerAnchorX = lastPointerX;
      kbSteerAnchorY = lastPointerY;
    }
  }

  function onPointerLeave() {
    if (destroyed) return;
    pointerInsideCanvas = false;
    hoveredControl = null;
    updateCursor();
    // Gently self-center when pointer leaves canvas so the car never stays locked at wall angle
    mouseSteerTarget = 0;
  }

  function onWheel(e) {
    if (destroyed || !e) return;
    if (!isDrivingPhase(lastPhase) || lastPaused) return;

    const dy = Number.isFinite(e.deltaY) ? e.deltaY : 0;
    const dx = Number.isFinite(e.deltaX) ? e.deltaX : 0;
    if (dy === 0 && dx === 0) return;

    if (typeof e.preventDefault === 'function') e.preventDefault();

    const t = nowMs();
    if (t - lastWheelTimeMs < WHEEL_COOLDOWN_MS) return;

    if (Math.abs(dx) > Math.abs(dy)) {
      wheelAccumX += dx;
      if (Math.abs(wheelAccumX) >= WHEEL_STEP_THRESHOLD) {
        const dir = wheelAccumX > 0 ? 1 : -1;
        wheelAccumX = 0;
        lastWheelTimeMs = t;
        safeCall(cb.onErsCycle, dir);
      }
      return;
    }

    wheelAccumY += dy;
    if (Math.abs(wheelAccumY) >= WHEEL_STEP_THRESHOLD) {
      // Scroll up (negative deltaY) shifts brake bias forward (+0.5%)
      const dir = wheelAccumY < 0 ? 1 : -1;
      wheelAccumY = 0;
      lastWheelTimeMs = t;
      if (typeof cb.onBrakeBias === 'function') {
        cb.onBrakeBias(dir * BRAKE_BIAS_STEP);
      } else {
        safeCall(cb.onErsCycle, dir);
      }
    }
  }

  function onWindowBlur() {
    if (destroyed) return;
    clearAllInputs(true);
  }

  function onVisibilityChange() {
    if (destroyed || !hasDocument) return;
    if (document.hidden) {
      clearAllInputs(true);
    }
  }

  // Register listeners (guarded for Node.js headless ESM)
  if (hasWindow) {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  }
  if (hasDocument) {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (hasCanvas) {
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
  }

  function poll(car, gameState) {
    currentCar = car || null;

    const phase = gameState && typeof gameState.phase === 'string' ? gameState.phase : null;
    const paused = gameState && typeof gameState.paused === 'boolean'
      ? gameState.paused
      : lastPaused;

    // Phase transitions: ensure clean straight launch out of MENU / FINISHED
    if (phase !== lastPhase) {
      if (phase === 'LIGHTS' || (lastPhase === 'MENU' && phase === 'RACING')) {
        mouseSteerActive = false;
        mouseSteerTarget = 0;
        mouseSteerFiltered = 0;
        steer = 0;
        pendingToggleAero = false;
        pitLimiterManual = false;
        fallbackAeroState = false;
        if (hasPointerPos) {
          kbSteerAnchorX = lastPointerX;
          kbSteerAnchorY = lastPointerY;
          kbSteerAnchorValid = true;
        }
      }
      lastPhase = phase;
    }

    if (paused && !lastPaused) {
      clearAllInputs(true);
    }
    lastPaused = paused;

    // Compute dt (prefer deterministic gameState.dt when provided)
    const t = nowMs();
    let dt;
    if (gameState && typeof gameState.dt === 'number' && Number.isFinite(gameState.dt)) {
      dt = clamp(gameState.dt, 0, MAX_DT);
    } else if (lastPollTimeMs === null) {
      dt = DEFAULT_DT;
    } else {
      dt = clamp((t - lastPollTimeMs) * 0.001, 0, MAX_DT);
    }
    lastPollTimeMs = t;

    if (destroyed || paused || !isDrivingPhase(phase)) {
      throttle = moveToward(throttle, 0, THROTTLE_RELEASE * dt);
      brake = moveToward(brake, 0, BRAKE_RELEASE * dt);
      steer = moveToward(steer, 0, STEER_LOW_SPEED_RETURN * dt);
      if (Math.abs(steer) < 0.002) steer = 0;
      mouseSteerFiltered = steer;
      pendingToggleAero = false;

      pollResult.throttle = 0;
      pollResult.brake = 0;
      pollResult.steer = 0;
      pollResult.boost = false;
      pollResult.requestAero = Boolean(car ? car.aeroRequested : fallbackAeroState);
      pollResult.toggleAero = false;
      pollResult.shiftUp = false;
      pollResult.shiftDown = false;
      pollResult.pitLimiter = pitLimiterManual;
      return pollResult;
    }

    // Throttle ramp (gentle initial pickup for traction, snappy top-end & release)
    const wantThrottle = keys.has('KeyW') || keys.has('ArrowUp');
    if (wantThrottle) {
      const rate = throttle < THROTTLE_KNEE ? THROTTLE_LOW_ATTACK : THROTTLE_HIGH_ATTACK;
      throttle = moveToward(throttle, 1, rate * dt);
    } else {
      throttle = moveToward(throttle, 0, THROTTLE_RELEASE * dt);
    }

    // Brake ramp
    const wantBrake = keys.has('KeyS') || keys.has('ArrowDown');
    if (wantBrake) {
      brake = moveToward(brake, 1, BRAKE_ATTACK * dt);
    } else {
      brake = moveToward(brake, 0, BRAKE_RELEASE * dt);
    }

    // Speed-sensitive steering (WASD priority vs smooth mouse wheel handoff)
    const speedMs = car && Number.isFinite(car.speed) ? Math.max(0, car.speed) : 0;
    const speedFactor = clamp(speedMs / STEER_SPEED_REF_MS, 0, 1);
    const keyDir = getKeyboardSteerDir();

    if (keyDir !== 0) {
      mouseSteerActive = false;
      const maxKbSteer = 1.0 - 0.30 * Math.pow(speedFactor, 1.4);
      const targetSteer = keyDir * maxKbSteer;
      let rate = lerp(STEER_LOW_SPEED_ATTACK, STEER_HIGH_SPEED_ATTACK, speedFactor);
      // Faster opposite-lock countersteering when catching a slide
      if (steer * keyDir < -0.01) {
        rate *= STEER_COUNTER_MULT;
      }
      steer = moveToward(steer, targetSteer, rate * dt);
      mouseSteerFiltered = steer;
    } else if (mouseSteerEnabled && mouseSteerActive) {
      const target = pointerInsideCanvas ? clamp(mouseSteerTarget, -1, 1) : 0;
      const filterHz = pointerInsideCanvas ? MOUSE_FILTER_HZ : MOUSE_LEAVE_DECAY_HZ;
      const alpha = dt > 0 ? 1 - Math.exp(-dt * filterHz) : 0;
      mouseSteerFiltered = mouseSteerFiltered + (target - mouseSteerFiltered) * alpha;
      if (Math.abs(mouseSteerFiltered) < 0.002 && Math.abs(target) < 0.001) {
        mouseSteerFiltered = 0;
      }
      steer = clamp(mouseSteerFiltered, -1, 1);
    } else {
      const returnRate = lerp(STEER_LOW_SPEED_RETURN, STEER_HIGH_SPEED_RETURN, speedFactor);
      steer = moveToward(steer, 0, returnRate * dt);
      if (Math.abs(steer) < 0.002) steer = 0;
      mouseSteerFiltered = steer;
    }

    // Active Aero / DRS toggle edge (Space, or AERO click fallback)
    const toggleAero = pendingToggleAero;
    pendingToggleAero = false;
    const currentAero = car ? Boolean(car.aeroRequested) : fallbackAeroState;
    const requestAero = toggleAero ? !currentAero : currentAero;
    if (!car && toggleAero) {
      fallbackAeroState = requestAero;
    }

    const boost = keys.has('ShiftLeft') || keys.has('ShiftRight') || boostButtonHeld;

    pollResult.throttle = clamp(throttle, 0, 1);
    pollResult.brake = clamp(brake, 0, 1);
    pollResult.steer = clamp(steer, -1, 1);
    pollResult.boost = boost;
    pollResult.requestAero = requestAero;
    pollResult.toggleAero = toggleAero;
    pollResult.shiftUp = false;
    pollResult.shiftDown = false;
    pollResult.pitLimiter = pitLimiterManual;

    return pollResult;
  }

  function getState() {
    stateResult.mouseSteerActive = mouseSteerEnabled && mouseSteerActive;
    stateResult.mouseSteerEnabled = mouseSteerEnabled;
    stateResult.mouseXNorm = mouseSteerEnabled && mouseSteerActive ? clamp(mouseSteerTarget, -1, 1) : 0;
    stateResult.hoveredControl = hoveredControl;
    stateResult.activeControl = activeControl;
    return stateResult;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;

    clearAllInputs(true);

    if (hasWindow) {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    }
    if (hasDocument) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (hasCanvas) {
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('wheel', onWheel);
      if (canvas.style) {
        canvas.style.cursor = '';
      }
    }
    currentCar = null;
  }

  return {
    poll,
    setMouseSteerEnabled,
    setPitLimiter,
    setPaused,
    getState,
    destroy,
  };
}
