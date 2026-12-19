/**
 * F1 2026-27 FIA Hybrid Grand Prix Simulator — Main Entry & Fixed-Timestep Loop
 * Zero external dependencies. All-auto seamless 8-speed gearbox.
 * Camera rigidly locked to cockpit eye (mouse controls steering wheel & buttons only).
 */

import {
  REG_SPECS,
  CAR_CONSTANTS,
  ASSIST_MODES,
  ASSIST_MODE_ORDER,
  AERO_MODES,
  DEPLOY_MODES,
  ERS_MODE_ORDER,
  TEAMS_2026,
  TYRE_COMPOUNDS,
  TYRE_ORDER,
  DIFFICULTY_PRESETS,
  WEATHER_PRESETS,
  SESSION_MODES,
  QUALITY_PRESETS,
  TRACK_LIST,
} from './constants.js';
import { buildTrack, sampleTrack } from './tracks.js';
import { cycleErsMode, cycleDeployMode, adjustEngineBrake } from './powerunit.js';
import { fitTyreCompound } from './tyres.js';
import { createCarState, stepCarPhysics, resolveCarCollisions } from './physics.js';
import { createAIProfile, computeAIControls } from './ai.js';
import {
  createRaceState,
  startRaceLights,
  stepRaceDirector,
  pushRadio,
  requestPitStop,
  triggerQuickPitService,
} from './rules.js';
import { createInputController } from './input.js';
import { createRenderer3D } from './renderer3d.js';
import { createCockpit } from './cockpit.js';
import { createAudioEngine } from './audio.js';
import { createHUD } from './hud.js';

const FIXED_DT = 1 / 120;
const MAX_FRAME_DT = 0.05;
const MAX_SUBSTEPS = 6;

const DEFAULT_CONFIG = {
  trackId: 'melbourne',
  regSpecId: 'SPEC_2027',
  teamId: 'mercedes',
  driverIndex: 0,
  startTyre: 'SOFT',
  weatherId: 'REALISTIC',
  sessionMode: 'RACE',
  qualityId: 'BALANCED',
  lapLimit: 5,
  difficultyId: 'INTERMEDIATE',
  assistMode: 'INTERMEDIATE',
  aeroMode: 'MANUAL',
  startPos: 10,
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function getSafeRegSpec(id) {
  return REG_SPECS[id] || REG_SPECS.SPEC_2027;
}

function getSafeDifficulty(id) {
  if (DIFFICULTY_PRESETS[id]) return DIFFICULTY_PRESETS[id];
  if (id === 'ROOKIE') return DIFFICULTY_PRESETS.INTERMEDIATE;
  if (id === 'ALIEN') return DIFFICULTY_PRESETS.F1_RACERS;
  return DIFFICULTY_PRESETS.INTERMEDIATE;
}

function getSafeWeather(id) {
  return WEATHER_PRESETS[id] || WEATHER_PRESETS.REALISTIC;
}

function getSafeQuality(id) {
  return QUALITY_PRESETS[id] || QUALITY_PRESETS.BALANCED;
}

function getSafeSession(id) {
  return SESSION_MODES[id] ? id : 'RACE';
}

function buildGridCars(cfg, regSpec, track) {
  const diff = getSafeDifficulty(cfg.difficultyId);
  const startTyre = TYRE_COMPOUNDS[cfg.startTyre] ? cfg.startTyre : 'SOFT';
  const weather = getSafeWeather(cfg.weatherId);
  const chosenTeam = TEAMS_2026.find((t) => t.id === cfg.teamId) || TEAMS_2026[0];
  const chosenDriverIdx = clamp(Math.floor(cfg.driverIndex || 0), 0, chosenTeam.drivers.length - 1);

  const entries = [];
  let rawIdx = 0;

  // Player always occupies index 0
  entries.push({
    team: chosenTeam,
    driver: chosenTeam.drivers[chosenDriverIdx],
    isPlayer: true,
    rawIdx: rawIdx++,
  });

  // Remaining 21 drivers across all 11 official 2026 constructors
  for (let t = 0; t < TEAMS_2026.length; t++) {
    const team = TEAMS_2026[t];
    for (let d = 0; d < team.drivers.length; d++) {
      if (team.id === chosenTeam.id && d === chosenDriverIdx) continue;
      entries.push({
        team,
        driver: team.drivers[d],
        isPlayer: false,
        rawIdx: rawIdx++,
      });
    }
  }

  const startWet = weather.startWetness || 0;
  const cars = new Array(entries.length);

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    let tyreCompound = startTyre;
    if (!entry.isPlayer) {
      if (startWet >= 0.60) {
        tyreCompound = 'WET';
      } else if (startWet >= 0.18) {
        tyreCompound = 'INTER';
      } else {
        // Realistic varied dry grid strategies across the 21 bots
        const mod = i % 3;
        tyreCompound = mod === 0 ? 'SOFT' : mod === 1 ? 'MEDIUM' : 'HARD';
      }
    }

    const car = createCarState({
      id: `${entry.team.short}-${entry.driver.code}`,
      index: i,
      isPlayer: entry.isPlayer,
      team: entry.team,
      driver: entry.driver,
      regSpec,
      tyreCompound,
      fuelKg: Math.min(CAR_CONSTANTS.maxFuelKg, 12 + cfg.lapLimit * 2.2),
      assistMode: entry.isPlayer
        ? (ASSIST_MODES[cfg.assistMode] ? cfg.assistMode : 'INTERMEDIATE')
        : (entry.driver.skill >= 1.003 && diff.id !== 'INTERMEDIATE' ? 'PRO' : 'INTERMEDIATE'),
      aeroMode: entry.isPlayer ? (AERO_MODES[cfg.aeroMode] ? cfg.aeroMode : 'MANUAL') : 'AUTO',
      deployMode: 'HIGH',
      engineBrake: (cfg.trackId === 'monza' || cfg.trackId === 'monaco') ? 4 : CAR_CONSTANTS.defaultEngineBrake,
      ersMode: 'BAL',
    });

    car.ai = createAIProfile(entry.team, entry.driver, diff, i);
    car.pitStopsDone = 0;
    car.mandatoryPitDone = false;
    car.usedCompounds = [tyreCompound];
    car.nextPitCompound = tyreCompound === 'SOFT' ? 'MEDIUM' : 'SOFT';
    car.isSpinning = false;
    cars[i] = car;
  }

  return cars;
}

function initGame() {
  const canvas = document.getElementById('game-canvas');
  const hudRoot = document.getElementById('hud-layer');
  if (!canvas || !hudRoot) return;

  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;

  const renderer3d = createRenderer3D();
  const cockpit = createCockpit();
  const audio = createAudioEngine();

  let config = { ...DEFAULT_CONFIG };
  let regSpec = getSafeRegSpec(config.regSpecId);
  let track = buildTrack(config.trackId);
  let cars = [];
  let raceState = null;
  let paused = false;
  let hintsVisible = true;
  const CAMERA_ORDER = ['CHASE', 'TCAM', 'COCKPIT'];
  let cameraMode = 'CHASE';
  let lastFrameMs = 0;
  let accumulator = 0;
  let rafId = 0;
  let viewWidth = 1280;
  let viewHeight = 720;
  let pendingAeroToggle = false;
  let lastAeroToggleValue = null;
  let menuCruiseSpeed = false;
  let eventsBuffer = {
    shift: false,
    upshifted: false,
    downshifted: false,
    shiftPop: false,
    click: false,
    wheelGun: false,
    hitWall: false,
    aeroOpen: false,
    aeroClose: false,
    overtakeArmed: false,
  };
  let prevPitState = 'NONE';
  let prevAeroState = false;
  let prevOvertakeElig = false;
  let prevLightsCount = -1;
  let prevPhase = 'MENU';

  function resizeCanvas() {
    const q = getSafeQuality(config.qualityId);
    const dpr = Math.min(window.devicePixelRatio || 1, q.dprCap || 1.5);
    const rect = canvas.getBoundingClientRect();
    viewWidth = Math.max(320, Math.round(rect.width || window.innerWidth));
    viewHeight = Math.max(240, Math.round(rect.height || window.innerHeight));
    const targetW = Math.round(viewWidth * dpr);
    const targetH = Math.round(viewHeight * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  let savedQualiGrid = null;

  function resetWorld(mode = 'MENU', overrideGrid = null) {
    regSpec = getSafeRegSpec(config.regSpecId);
    track = buildTrack(config.trackId);
    cars = buildGridCars(config, regSpec, track);

    const weatherPreset = getSafeWeather(config.weatherId);
    const diffPreset = getSafeDifficulty(config.difficultyId);
    const sessMode = getSafeSession(config.sessionMode);
    const qualityPreset = getSafeQuality(config.qualityId);

    raceState = createRaceState(
      {
        lapLimit: config.lapLimit,
        weather: weatherPreset,
        weatherId: config.weatherId,
        startPos: config.startPos,
        sessionMode: sessMode,
        difficultyPreset: diffPreset,
        qualityPreset,
      },
      track,
      regSpec,
    );
    raceState.difficultyPreset = diffPreset;
    raceState.qualityPreset = qualityPreset;
    raceState.sessionMode = sessMode;
    if (overrideGrid) raceState.qualiGrid = overrideGrid;

    paused = false;
    input.setPaused(false);
    input.setPitLimiter(false);
    pendingAeroToggle = false;
    prevPitState = 'NONE';
    prevAeroState = false;
    prevOvertakeElig = false;
    prevLightsCount = -1;

    if (mode === 'MENU') {
      raceState.phase = 'MENU';
      const L = track.length || 5000;
      for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        c.s = ((i * 22) % L);
        c.prevS = c.s;
        c.d = i === 0 ? 0 : ((i % 2 === 0 ? -1 : 1) * 2.5);
        c.vx = 68;
        c.speed = 68;
        c.gear = 6;
        c.rpm = 10800;
        const sSample = sampleTrack(track, c.s);
        c.elevation = sSample.y || 0;
      }
      menuCruiseSpeed = true;
      hud.showScreen('menu');
    } else {
      menuCruiseSpeed = false;
      const startSlot = (overrideGrid && overrideGrid.playerPos) ? overrideGrid.playerPos : config.startPos;
      startRaceLights(raceState, cars, track, startSlot);
      const specLbl = config.regSpecId === 'SPEC_2027' ? '2027 EVO' : config.regSpecId === 'MIAMI_2026' ? '2026 MIAMI+' : '2026';
      pushRadio(
        raceState,
        `${specLbl} • ${cars[0].team.chassis} • ${sessMode === 'QUALI' ? 'OUT-LAP → HOTLAP' : sessMode === 'PRACTICE' ? 'FREE PRACTICE' : 'LIGHTS READY'}`,
        'info',
        3.6,
      );
      if (config.trackId === 'monaco') {
        pushRadio(raceState, 'MONACO: WATCH BARRIERS • OVERTAKE ONLY', 'warning', 4.5);
      }
      hud.showScreen('race');
    }

    prevPhase = raceState.phase;
    resizeCanvas();
  }

  function playerCar() {
    return cars[0];
  }

  function toggleAeroForPlayer() {
    const car = playerCar();
    if (!car || paused || raceState?.phase === 'MENU') return;
    if (car.aeroOpen > 0.25 || car.aeroRequested) {
      car.aeroRequested = false;
      audio.playClick();
      eventsBuffer.aeroClose = true;
    } else {
      const s = sampleTrack(track, car.s);
      if (s && s.activeAeroZone && !car.inPitLane && (raceState.wetness || 0) < 0.68) {
        car.aeroRequested = true;
        audio.playClick();
        eventsBuffer.aeroOpen = true;
      } else {
        pushRadio(raceState, 'STRAIGHT MODE LOCKED OUTSIDE ZONE', 'warning', 2.0);
        audio.playClick();
      }
    }
  }

  function cycleAssistMode() {
    const car = playerCar();
    const cur = car?.assistMode || config.assistMode || 'INTERMEDIATE';
    const idx = ASSIST_MODE_ORDER.indexOf(cur);
    const next = ASSIST_MODE_ORDER[(idx + 1) % ASSIST_MODE_ORDER.length];
    config.assistMode = next;
    if (car) car.assistMode = next;
    audio.playClick();
    if (raceState && raceState.phase !== 'MENU') {
      const spec = ASSIST_MODES[next];
      pushRadio(raceState, `ABS / TC: ${spec.label.toUpperCase()}`, next === 'PRO' ? 'warning' : 'info', 2.5);
    }
    hud.setConfig(config);
  }

  function toggleAeroMode() {
    const car = playerCar();
    const cur = car?.aeroMode || config.aeroMode || 'MANUAL';
    const next = cur === 'MANUAL' ? 'AUTO' : 'MANUAL';
    config.aeroMode = next;
    if (car) car.aeroMode = next;
    audio.playClick();
    if (raceState && raceState.phase !== 'MENU') {
      pushRadio(raceState, `ACTIVE AERO: ${next}`, 'info', 2.5);
    }
    hud.setConfig(config);
  }

  function handleSelectTyre(compoundId) {
    const car = playerCar();
    if (!car || !TYRE_COMPOUNDS[compoundId]) return;
    car.nextPitCompound = compoundId;
    audio.playClick();
    if (raceState && raceState.phase === 'RACING') {
      pushRadio(raceState, `NEXT TYRE: ${TYRE_COMPOUNDS[compoundId].pirelliName.toUpperCase()}`, 'info', 2.2);
    }
  }

  function handlePitRequest(compoundOverride, forceQuick = false) {
    const car = playerCar();
    if (!car || !raceState || raceState.phase !== 'RACING' || car.dnf) return;
    const targetComp = (compoundOverride && TYRE_COMPOUNDS[compoundOverride])
      ? compoundOverride
      : (car.nextPitCompound || (car.tyreCompound === 'SOFT' ? 'MEDIUM' : 'SOFT'));
    car.nextPitCompound = targetComp;
    if (car.pitState === 'STOPPING') return;

    const sInfo = sampleTrack(track, car.s);
    if (forceQuick || car.inPitLane || sInfo?.isPitBox || sInfo?.isPitEntry) {
      triggerQuickPitService(car, raceState, targetComp);
    } else {
      requestPitStop(car, raceState, targetComp);
    }
  }

  const callbacks = {
    onStartRace(nextCfg) {
      audio.unlock();
      if (nextCfg) config = { ...config, ...nextCfg, lapLimit: nextCfg.lapLimit ?? nextCfg.laps ?? config.lapLimit, startTyre: nextCfg.startTyre ?? nextCfg.tyreCompound ?? config.startTyre, startPos: nextCfg.startPos ?? nextCfg.startGrid ?? config.startPos };
      savedQualiGrid = null;
      resetWorld('LIGHTS');
    },
    onStartRaceFromQuali() {
      audio.unlock();
      savedQualiGrid = raceState?.qualiGrid || null;
      config.sessionMode = 'RACE';
      if (playerCar()?.position) config.startPos = playerCar().position;
      hud.setConfig(config);
      resetWorld('LIGHTS', savedQualiGrid);
    },
    onSelectConfig(nextCfg) {
      if (!nextCfg) return;
      const merged = {
        ...config,
        ...nextCfg,
        lapLimit: nextCfg.lapLimit ?? nextCfg.laps ?? config.lapLimit,
        startTyre: nextCfg.startTyre ?? nextCfg.tyreCompound ?? config.startTyre,
        startPos: nextCfg.startPos ?? nextCfg.startGrid ?? config.startPos,
      };
      const trackChanged = merged.trackId !== config.trackId;
      const teamChanged = merged.teamId !== config.teamId || merged.driverIndex !== config.driverIndex;
      const regChanged = merged.regSpecId !== config.regSpecId;
      const weatherChanged = merged.weatherId !== config.weatherId;
      const qualityChanged = merged.qualityId !== config.qualityId;
      config = merged;
      if (qualityChanged) {
        if (raceState) raceState.qualityPreset = getSafeQuality(config.qualityId);
        resizeCanvas();
      }
      if (raceState && raceState.phase === 'MENU' && (trackChanged || teamChanged || regChanged || weatherChanged)) {
        resetWorld('MENU');
      }
    },
    onPitRequest(compoundId) {
      audio.unlock();
      handlePitRequest(compoundId, true);
    },
    onRequestPit(compoundId) {
      audio.unlock();
      handlePitRequest(compoundId, false);
    },
    onQuickPit(compoundId) {
      audio.unlock();
      handlePitRequest(compoundId, true);
    },
    onResume() {
      audio.unlock();
      paused = false;
      input.setPaused(false);
      hud.showScreen('race');
    },
    onRestart() {
      audio.unlock();
      resetWorld('LIGHTS');
    },
    onReturnMenu() {
      resetWorld('MENU');
    },
    onToggleMute() {
      audio.unlock();
      audio.setMuted(!audio.isMuted());
    },
    onToggleMouseSteer(explicitVal) {
      const next = typeof explicitVal === 'boolean' ? explicitVal : !input.getState().mouseSteerEnabled;
      input.setMouseSteerEnabled(next);
      audio.playClick();
      if (raceState && raceState.phase === 'RACING') {
        pushRadio(raceState, next ? 'MOUSE WHEEL STEER: ON' : 'MOUSE WHEEL STEER: OFF (WASD)', 'info', 2.2);
      }
    },
    onCycleAssist: cycleAssistMode,
    onToggleAeroMode: toggleAeroMode,
    onToggleGearbox() {
      if (raceState && raceState.phase === 'RACING') {
        pushRadio(raceState, 'ALL-AUTO 8-SPEED SEAMLESS GEARBOX', 'info', 2.0);
      }
    },
    onPause() {
      if (!raceState || raceState.phase === 'MENU' || raceState.phase === 'FINISHED') return;
      paused = !paused;
      input.setPaused(paused);
      hud.showScreen(paused ? 'pause' : 'race');
    },
    onToggleHints() {
      hintsVisible = !hintsVisible;
      if (typeof hud.setHintsVisible === 'function') hud.setHintsVisible(hintsVisible);
      audio.playClick();
    },
    onToggleAero: toggleAeroForPlayer,
    onErsCycle(dir) {
      const car = playerCar();
      if (!car || paused || raceState?.phase === 'MENU') return;
      const mode = cycleErsMode(car, dir || 1);
      audio.playClick();
      if (raceState && raceState.phase === 'RACING') {
        pushRadio(raceState, `ERS MAP: ${mode}`, 'info', 1.8);
      }
    },
    onDeployCycle(dir) {
      const car = playerCar();
      if (!car || paused || raceState?.phase === 'MENU') return;
      const mode = cycleDeployMode(car, dir || 1);
      audio.playClick();
      if (raceState && raceState.phase === 'RACING') {
        pushRadio(raceState, `DEPLOY MODE: ${mode}`, 'info', 1.8);
      }
    },
    onBrakeBias(delta) {
      const car = playerCar();
      if (!car || paused) return;
      car.brakeBias = clamp(
        Math.round(((car.brakeBias ?? CAR_CONSTANTS.defaultBrakeBias) + delta) * 200) / 200,
        CAR_CONSTANTS.minBrakeBias,
        CAR_CONSTANTS.maxBrakeBias,
      );
      audio.playClick();
    },
    onDiffChange(delta) {
      const car = playerCar();
      if (!car || paused) return;
      const next = (car.diffLock ?? CAR_CONSTANTS.defaultDiffLock) + delta;
      car.diffLock = next > CAR_CONSTANTS.maxDiffLock
        ? CAR_CONSTANTS.minDiffLock
        : clamp(Math.round(next * 20) / 20, CAR_CONSTANTS.minDiffLock, CAR_CONSTANTS.maxDiffLock);
      audio.playClick();
    },
    onEngineBrake(delta) {
      const car = playerCar();
      if (!car || paused) return;
      const eb = adjustEngineBrake(car, delta || 0);
      audio.playClick();
      if (raceState && raceState.phase === 'RACING') {
        pushRadio(raceState, `ENGINE BRAKE: EB${eb}`, 'info', 1.8);
      }
    },
    onPitLimiter(enabled) {
      const car = playerCar();
      if (!car) return;
      car.pitLimiter = !!enabled;
      audio.playClick();
    },
    onSelectTyre: handleSelectTyre,
    onMute() {
      audio.unlock();
      audio.setMuted(!audio.isMuted());
    },
    onWheelClick() {
      audio.unlock();
      eventsBuffer.click = true;
    },
    onCycleCamera() {
      const idx = CAMERA_ORDER.indexOf(cameraMode);
      cameraMode = CAMERA_ORDER[(idx + 1) % CAMERA_ORDER.length];
      if (raceState) raceState.cameraMode = cameraMode;
      audio.playClick();
      if (raceState && raceState.phase === 'RACING') {
        pushRadio(raceState, `CAMERA: ${cameraMode}`, 'info', 1.6);
      }
    },
  };

  window.addEventListener('keydown', (ev) => {
    if (ev.repeat || ev.target?.tagName === 'INPUT') return;
    if (ev.code === 'Enter') {
      if (raceState?.phase === 'MENU') {
        callbacks.onStartRace(config);
        return;
      }
      if (raceState?.phase === 'FINISHED') {
        callbacks.onStartRace(config);
        return;
      }
      if (raceState?.phase === 'RACING' && !paused && hud.isPitOpen?.()) {
        ev.preventDefault();
        ev.stopImmediatePropagation?.();
        hud.confirmPit?.();
        return;
      }
    }
    if (ev.code === 'Escape' && hud.isPitOpen?.() && !paused) {
      ev.preventDefault();
      ev.stopImmediatePropagation?.();
      hud.closePit?.();
      return;
    }
    if (paused) return;
    if (ev.code === 'KeyY') {
      callbacks.onCycleCamera();
    }
  }, true);

  const hud = createHUD(hudRoot, callbacks);
  hud.setConfig(config);

  const input = createInputController(
    canvas,
    (px, py, w, h, curCar) => (cameraMode === 'COCKPIT' ? cockpit.hitTest(px, py, w, h, curCar || playerCar()) : null),
    callbacks,
  );

  const unlockOnce = () => {
    audio.unlock();
    window.removeEventListener('pointerdown', unlockOnce);
    window.removeEventListener('keydown', unlockOnce);
  };
  window.addEventListener('pointerdown', unlockOnce, { passive: true });
  window.addEventListener('keydown', unlockOnce, { passive: true });

  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  resetWorld('MENU');

  function stepFixed(dt) {
    if (!raceState || paused) return;

    const pCar = playerCar();
    const gameStateSnap = {
      phase: raceState.phase,
      paused,
      dt,
    };

    const playerControls = input.poll(pCar, gameStateSnap);

    if (playerControls.toggleAero && lastAeroToggleValue !== true) {
      toggleAeroForPlayer();
    }
    lastAeroToggleValue = playerControls.toggleAero;

    const inLights = raceState.phase === 'LIGHTS';
    const inMenu = raceState.phase === 'MENU';
    const inFinished = raceState.phase === 'FINISHED';

    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      let controls;

      if (car.isPlayer && !inMenu && !inFinished) {
        if (car.pitState === 'STOPPING' || car.dnf) {
          controls = {
            throttle: 0,
            brake: 1,
            steer: 0,
            boost: false,
            requestAero: false,
            pitLimiter: true,
            inLights,
          };
        } else {
          controls = {
            throttle: playerControls.throttle,
            brake: inLights ? (playerControls.throttle > 0.35 ? 0 : 1) : playerControls.brake,
            steer: playerControls.steer,
            boost: playerControls.boost,
            requestAero: car.aeroRequested,
            pitLimiter: playerControls.pitLimiter || car.pitLimiter,
            inLights,
          };
        }
      } else {
        const aiCtrl = computeAIControls(car, cars, track, regSpec, raceState, dt);
        car.ersMode = aiCtrl.ersMode || car.ersMode;
        car.deployMode = aiCtrl.deployMode || car.deployMode || 'HIGH';
        car.engineBrake = aiCtrl.engineBrake ?? car.engineBrake ?? 3;
        car.aeroMode = 'AUTO';
        if (aiCtrl.wantPit && !inMenu && !inFinished && raceState.phase === 'RACING' && car.pitState === 'NONE' && !car.dnf) {
          requestPitStop(car, raceState, aiCtrl.pitCompound);
          const sInfo = sampleTrack(track, car.s);
          const pastLaunch = (car.totalDistance || 0) > track.length * 0.30;
          if (pastLaunch && sInfo && (sInfo.isPitEntry || sInfo.isPitBox || car.inPitLane)) {
            triggerQuickPitService(car, raceState, aiCtrl.pitCompound);
          }
        }
        controls = {
          throttle: inMenu ? Math.min(0.86, aiCtrl.throttle) : aiCtrl.throttle,
          brake: aiCtrl.brake,
          steer: aiCtrl.steer,
          boost: inMenu ? false : aiCtrl.boost,
          requestAero: inMenu ? false : aiCtrl.requestAero,
          pitLimiter: aiCtrl.pitLimiter,
          inLights,
        };
      }

      const prevGear = car.gear;
      stepCarPhysics(car, dt, track, regSpec, cars, raceState.wetness || 0, controls);

      if (car.isPlayer && !inMenu) {
        if (car.gear !== prevGear && car.gear >= 1 && prevGear >= 1) {
          eventsBuffer.shift = true;
          eventsBuffer.upshifted = car.gear > prevGear;
          eventsBuffer.downshifted = car.gear < prevGear;
          eventsBuffer.shiftPop = car.gear > prevGear;
        }
        if (car.hitWall && (car.impactShake || 0) > 0.22) eventsBuffer.hitWall = true;
      }
    }

    if (!inMenu && !inLights) {
      resolveCarCollisions(cars, track, dt, regSpec);
    }

    if (!inMenu) {
      stepRaceDirector(raceState, cars, track, regSpec, dt);

      if (raceState.phase === 'LIGHTS' && raceState.lightsCount !== prevLightsCount) {
        prevLightsCount = raceState.lightsCount;
        if (raceState.lightsCount >= 1 && raceState.lightsCount <= 5) {
          audio.playBeep(440, 0.14, 0.16);
        }
      }
      if (prevPhase === 'LIGHTS' && raceState.phase === 'RACING') {
        audio.playBeep(880, 0.28, 0.22);
      }
      if (pCar.overtakeEligible && !prevOvertakeElig && raceState.phase === 'RACING') {
        eventsBuffer.overtakeArmed = true;
      }
      prevOvertakeElig = !!pCar.overtakeEligible;

      if (prevPitState === 'STOPPING' && pCar.pitState !== 'STOPPING') {
        input.setPitLimiter(false);
        pCar.pitLimiter = false;
      }
      prevPitState = pCar.pitState;

      const aeroNow = pCar.aeroOpen > 0.25;
      if (aeroNow && !prevAeroState) eventsBuffer.aeroOpen = true;
      if (!aeroNow && prevAeroState) eventsBuffer.aeroClose = true;
      prevAeroState = aeroNow;

      if (prevPhase !== 'FINISHED' && raceState.phase === 'FINISHED') {
        hud.showScreen('results');
      }
      prevPhase = raceState.phase;
    }
  }

  function frame(nowMs) {
    rafId = requestAnimationFrame(frame);
    if (document.hidden) {
      lastFrameMs = nowMs;
      return;
    }
    if (!lastFrameMs) lastFrameMs = nowMs;
    const rawDt = (nowMs - lastFrameMs) * 0.001;
    lastFrameMs = nowMs;
    const dt = clamp(rawDt, 0, MAX_FRAME_DT);

    accumulator += dt;
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      stepFixed(FIXED_DT);
      accumulator -= FIXED_DT;
      steps++;
    }
    if (steps === MAX_SUBSTEPS) accumulator = 0;

    const pCar = playerCar();
    const inputState = input.getState();
    if (raceState) raceState.cameraMode = cameraMode;

    renderer3d.render(ctx, viewWidth, viewHeight, pCar, cars, track, raceState, regSpec, dt);
    if (cameraMode === 'COCKPIT') {
      cockpit.render(ctx, viewWidth, viewHeight, pCar, raceState, regSpec, inputState, renderer3d, track, cars, dt);
    } else if (cameraMode === 'TCAM' && typeof cockpit.renderTCam === 'function') {
      cockpit.renderTCam(ctx, viewWidth, viewHeight, pCar, raceState, regSpec, inputState, renderer3d, track, cars, dt);
    }

    if (!paused && raceState.phase !== 'MENU') {
      audio.update(pCar, raceState, dt, eventsBuffer);
    } else {
      audio.update(null, raceState, dt, null);
    }
    eventsBuffer.shift = false;
    eventsBuffer.upshifted = false;
    eventsBuffer.downshifted = false;
    eventsBuffer.shiftPop = false;
    eventsBuffer.click = false;
    eventsBuffer.wheelGun = false;
    eventsBuffer.hitWall = false;
    eventsBuffer.aeroOpen = false;
    eventsBuffer.aeroClose = false;
    eventsBuffer.overtakeArmed = false;

    hud.update({
      config,
      track,
      regSpec,
      cars,
      playerCar: pCar,
      raceState,
      inputState,
      cameraMode,
      muted: audio.isMuted(),
      paused,
      hintsVisible,
      dt,
    });
  }

  window.__F1_STATE__ = {
    getSnapshot() {
      const p = playerCar();
      return {
        phase: raceState?.phase,
        sessionMode: raceState?.sessionMode,
        cameraMode,
        reactionMs: p?.reactionMs ?? null,
        qualityId: config.qualityId,
        paused,
        trackId: track?.id,
        regSpecId: regSpec?.id,
        lightsCount: raceState?.lightsCount ?? 0,
        carCount: cars.length,
        player: p ? {
          team: p.team?.id,
          chassis: p.team?.chassis,
          driver: p.driver?.code,
          number: p.driver?.number,
          position: p.position,
          lap: p.lap,
          qualiPhase: p.qualiPhase,
          s: Number((p.s || 0).toFixed(1)),
          d: Number((p.d || 0).toFixed(2)),
          speedKmh: Number(((p.speed || 0) * 3.6).toFixed(1)),
          gear: p.gear,
          rpm: Math.round(p.rpm || 0),
          batteryMJ: Number((p.batteryMJ || 0).toFixed(3)),
          lapHarvestMJ: Number((p.lapHarvestMJ || 0).toFixed(3)),
          mgukKW: Number((p.mgukKW || 0).toFixed(1)),
          aeroOpen: Number((p.aeroOpen || 0).toFixed(2)),
          aeroMode: p.aeroMode,
          ersMode: p.ersMode,
          deployMode: p.deployMode,
          assistMode: p.assistMode,
          engineBrake: p.engineBrake,
          brakeBias: p.brakeBias,
          diffLock: p.diffLock,
          tyreCompound: p.tyreCompound,
          mandatoryPitDone: !!p.mandatoryPitDone,
          pitStopsDone: p.pitStopsDone || 0,
          pitState: p.pitState,
          surface: p.surface,
          offTrackWheels: p.offTrackWheels,
          warnings: p.warnings,
          penaltySec: p.penaltySec,
          wingDamage: Number((p.wingDamage || 0).toFixed(2)),
          floorDamage: Number((p.floorDamage || 0).toFixed(2)),
          engineStress: Number((p.engineStress || 0).toFixed(2)),
          dnf: !!p.dnf,
          dnfReason: p.dnfReason || '',
        } : null,
        input: { ...input.getState() },
      };
    },
    startRace(cfg) {
      callbacks.onStartRace(cfg || config);
    },
    triggerPit(comp) {
      handlePitRequest(comp, true);
    },
  };

  rafId = requestAnimationFrame(frame);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initGame, { once: true });
  } else {
    initGame();
  }
}
