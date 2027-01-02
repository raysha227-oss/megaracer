import * as THREE from 'three';
import { CarRig2026, type HaloMode, type RigAssertionReport, type TyreCompound } from '../car/carRig2026';
import { AiCarBatch2026, type AiCarPose } from '../car/aiCarBatch2026';
import { F1CameraController } from '../car/f1CameraController';
import { TrackRuntime2026, forwardDeltaT, deltaT, getDefaultTimeOfDay, type FrenetSample, type TimeOfDay, type TrackData2026 } from '../track/trackRuntime2026';
import { F1InputController } from '../input/f1InputController';
import { RaceEngineer } from '../radio/raceEngineer';
import { RaceControl2026, type FormationLapMode, type FullTeamEntry, type QualiStageSummary } from '../ai/raceControl';
import { resetCarToTrack, getPitBoxTurnDir, clamp } from '../physics/f1Physics';
import type { CarState } from '../physics/types';
import type { AiDifficulty, CalmHudSnapshot, FastHudFrame, HudBridge, MinimapDot, PowerMode, RearMirrorBlip } from '../hud/hudTypes';
import type { ProjectedDriverTag } from '../hud/driverTags2D';
import type { QualifyingGridSlot, SessionLaunchConfig } from '../hub/SessionHub';

declare global {
  interface Window {
    __F1_PERF__?: {
      gpuRenderer: string;
      drawCalls: number;
      triangles: number;
      playerCarTris: number;
      renderMs: number;
      rafMs: number;
      avgFrameMs: number;
      fps: number;
      dpr: number;
      powerMode: PowerMode;
      paused: boolean;
      cameraMode: string;
      renderCount: number;
      debugAssertions: RigAssertionReport | null;
      playerState: {
        t: number;
        lateralOffset: number;
        speedKmh: number;
        surface: string;
        pitState: string;
        lap: number;
        lapInvalidated: boolean;
        slipAngle: number;
        headingOffset: number;
        worldYaw: number;
        drsAvailable: boolean;
        drsActive: boolean;
        offTrack: boolean;
        tyreWear: number;
        ersCharge: number;
      };
    };
  }
}

export interface GameEngineCallbacks {
  onPauseChange: (paused: boolean) => void;
  onPointerLockChange?: (locked: boolean) => void;
  onQualiStageComplete?: (summary: QualiStageSummary) => void;
  onSessionFinish: (data: {
    sessionMode: SessionLaunchConfig['sessionMode'];
    standings: Array<{
      pos: number;
      code: string;
      name: string;
      team: string;
      bestLap: number | null;
      penaltySec?: number;
      retired: boolean;
      isPlayer: boolean;
      qualiEliminatedIn?: 'Q1' | 'Q2' | null;
    }>;
    qualifyingGrid?: QualifyingGridSlot[];
    qualiPlayerEliminated?: boolean;
    pointsMultiplier: number;
  }) => void;
}

const COMPOUND_COLOR_HEX: Record<string, number> = {
  SOFT: 0xef4444,
  MEDIUM: 0xfacc15,
  HARD: 0xf8fafc,
  INTER: 0x22c55e,
  WET: 0x3b82f6,
};

export class F1GameEngine {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly track: TrackRuntime2026;
  private readonly playerRig: CarRig2026;
  private readonly aiBatch: AiCarBatch2026;
  private readonly camCtrl: F1CameraController;
  private readonly inputCtrl: F1InputController;
  private readonly engineer: RaceEngineer;
  private readonly raceCtrl: RaceControl2026;
  private readonly bridge: HudBridge;
  private readonly config: SessionLaunchConfig;
  private readonly callbacks: GameEngineCallbacks;
  private readonly debugCamMode: boolean;

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;

  private readonly particleCount = 64;
  private readonly particlePos = new Float32Array(64 * 3);
  private readonly particleVel = new Float32Array(64 * 3);
  private readonly particleLife = new Float32Array(64);
  private readonly particleGeo: THREE.BufferGeometry;
  private readonly particleMat: THREE.PointsMaterial;
  private readonly particles: THREE.Points;
  private particleCursor = 0;

  private rafId: number | null = null;
  private disposed = false;
  private paused = false;
  private preGridBriefingActive = false;
  private aerialOrbitRad = 0;
  private timeOfDay: TimeOfDay = 'NOON';
  private finishedEmitted = false;
  private qualiStageNotified = false;
  private powerMode: PowerMode;
  private targetFps = 60;
  private currentDpr = 1.0;
  private lastLoopMs = 0;
  private lastRenderMs = 0;
  private lastCalmMs = 0;
  private lastMirrorMs = 0;
  private lastSkidMs = 0;
  private prevStartLightsKey = '';
  private prevPitState = '';
  private renderCount = 0;

  private readonly gpuRendererName: string;
  private workSumMs = 0;
  private renderSumMs = 0;
  private workSamples = 0;
  private workWindowStartMs = 0;
  private avgFrameMs = 2.0;
  private avgRenderMs = 1.2;
  private fpsDisplay = 60;
  private debugAssertions: RigAssertionReport | null = null;

  // Scratch structs (zero per-frame heap allocations)
  private readonly tmpSample: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
  private readonly playerSample: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
  private readonly projVec = new THREE.Vector3();
  private readonly aiPose: AiCarPose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, wheelSpin: 0, steerAngle: 0, ersColorHex: 0xf59e0b, compoundColorHex: 0xef4444, visible: true };
  private readonly fastFrame: FastHudFrame = { speedKmh: 0, gear: 1, inReverse: false, rpmNorm: 0.2, throttle: 0, brake: 0, ersCharge: 90, ersActiveState: 'BALANCED', overtakeActive: false, drsAvailable: false, drsActive: false, offTrack: false };
  private readonly mirrorBlips: RearMirrorBlip[] = Array.from({ length: 8 }, () => ({ relDistM: 0, relLatM: 0, colorHex: '#64748b', closingMs: 0 }));
  private readonly driverTags: ProjectedDriverTag[] = Array.from({ length: 12 }, () => ({ code: '', teamHex: '#94a3b8', x: 0, y: 0, distM: 0 }));
  private readonly minimapDots: MinimapDot[] = Array.from({ length: 24 }, () => ({ t: 0, x: 0.5, y: 0.5, colorHex: '#ffffff', isPlayer: false, retired: false }));
  private minimapPath: Array<[number, number]> = [];
  private mapMinX = 0;
  private mapMinZ = 0;
  private mapSpan = 1;
  private mapPadX = 0;
  private mapPadZ = 0;
  private lastMinimapMs = 0;

  constructor(opts: {
    container: HTMLElement;
    config: SessionLaunchConfig;
    trackData: TrackData2026;
    teams: FullTeamEntry[];
    qualifyingGrid?: QualifyingGridSlot[];
    bridge: HudBridge;
    debugCam?: boolean;
    callbacks: GameEngineCallbacks;
  }) {
    this.container = opts.container;
    this.config = opts.config;
    this.bridge = opts.bridge;
    this.callbacks = opts.callbacks;
    this.debugCamMode = Boolean(opts.debugCam);
    this.powerMode = opts.config.powerMode;

    // 1. WebGLRenderer with antialias: true, ACESFilmicToneMapping & tuned DPR
    this.renderer = new THREE.WebGLRenderer({
      powerPreference: 'low-power',
      antialias: true,
      alpha: false,
      stencil: false,
      depth: true,
      preserveDrawingBuffer: false,
    });
    this.applyPowerMode(this.powerMode);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.setSize(this.container.clientWidth || window.innerWidth, this.container.clientHeight || window.innerHeight, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';
    this.container.appendChild(this.renderer.domElement);

    // Log UNMASKED_RENDERER_WEBGL to diagnose software WebGL (SwiftShader) vs real GPU
    const gl = this.renderer.getContext();
    const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
    this.gpuRendererName = dbgInfo ? String(gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL)) : 'unknown';
    console.info(`[F1_PERF] WebGL Renderer: ${this.gpuRendererName} | DPR: ${this.currentDpr} | AA: true | ToneMap: ACES`);

    // 2. Crisp GoRaceF1-inspired daylight broadcast 2-light rig (zero shadows, zero Point/Spot lights)
    this.scene = new THREE.Scene();
    this.hemiLight = new THREE.HemisphereLight(0xf0f7ff, 0x64748b, 1.28);
    this.sunLight = new THREE.DirectionalLight(0xfffaf0, 1.75);
    this.sunLight.position.set(160, 290, -140);
    this.scene.add(this.hemiLight, this.sunLight);

    // 3. Camera (>= 900m sightline)
    const aspect = (this.container.clientWidth || window.innerWidth) / Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(50, aspect, 0.08, 4500);

    // 4. Rich Textured Track Scene (anisotropy up to 4)
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.track = new TrackRuntime2026(opts.trackData, this.scene, maxAniso);
    this.scene.add(this.track.group);

    // 5. Engineer + Race Control + 22 Entries
    this.engineer = new RaceEngineer();
    this.engineer.setMuted(opts.config.engineerMuted);
    this.raceCtrl = new RaceControl2026({
      sessionMode: opts.config.sessionMode,
      totalLaps: opts.config.lapsToRun,
      track: this.track,
      teams: opts.teams,
      playerTeamId: opts.config.team.id,
      playerDriverId: opts.config.driver.id,
      qualifyingGrid: opts.qualifyingGrid,
      startingGridMode: opts.config.startingGridMode,
      customGridPosition: opts.config.customGridPosition,
      engineer: this.engineer,
      assistMode: opts.config.assistMode ?? 'BALANCED',
      aiDifficulty: opts.config.aiDifficulty ?? 'REAL',
    });
    this.track.configurePlayerPitBox(this.raceCtrl.player.state.teamPitBoxT);

    const baseLapEstimate = opts.trackData.lengthKm * 17.5;
    const teamStrength = (tm: FullTeamEntry) => {
      const pf = tm.performance;
      return (
        pf.highSpeedCorner +
        pf.midSpeedCorner +
        pf.lowSpeedCorner +
        pf.straightLine +
        (pf.aeroDownforce ?? 1) +
        (pf.mechGrip ?? 1) -
        (pf.aeroDrag ?? 1) +
        (pf.ersEfficiency ?? 1)
      );
    };
    const rankedTeams = [...opts.teams].sort((a, b) => teamStrength(b) - teamStrength(a));
    const teamRankIdx = rankedTeams.findIndex((t) => t.id === opts.config.team.id);
    const teamRank = teamRankIdx >= 0 ? teamRankIdx + 1 : Math.ceil(opts.teams.length * 0.5);
    const carExpectedPos = teamRank * 2 - 1;
    const gridPos = this.raceCtrl.getPlayerPosition();
    let targetPos = Math.max(
      1,
      Math.min(18, Math.round(gridPos * 0.5 + carExpectedPos * 0.5) - (gridPos > carExpectedPos ? 2 : 1))
    );
    if (gridPos === 1 && teamRank <= 3) targetPos = 1;
    else if (gridPos >= 12) targetPos = Math.min(targetPos, gridPos);
    this.engineer.startSession({
      sessionMode: opts.config.sessionMode,
      targetLapTimeSec: opts.config.sessionMode === 'PRACTICE' ? null : baseLapEstimate,
      targetPosition: targetPos,
      teamPitStopSec: this.raceCtrl.player.state.teamBaseStopSec,
    });

    // 6. Sculpted Player 2026 F1 Car CAD (multi-color procedural livery texture!)
    // Precompute normalized 2D circuit layout outline for real bottom-left minimap!
    const rawPts: Array<[number, number]> = [];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < 160; i++) {
      this.track.sampleAt(i / 160, this.tmpSample);
      const px = this.tmpSample.px;
      const pz = this.tmpSample.pz;
      rawPts.push([px, pz]);
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    const dx = Math.max(1, maxX - minX);
    const dz = Math.max(1, maxZ - minZ);
    const span = Math.max(dx, dz);
    this.mapMinX = minX;
    this.mapMinZ = minZ;
    this.mapSpan = span;
    this.mapPadX = (span - dx) * 0.5;
    this.mapPadZ = (span - dz) * 0.5;
    this.minimapPath = rawPts.map(([px, pz]) => [
      (px - minX + this.mapPadX) / span,
      (pz - minZ + this.mapPadZ) / span,
    ]);

    this.playerRig = new CarRig2026({
      livery: opts.config.team.livery,
      haloMode: 'hidden',
      debugCam: this.debugCamMode,
      clayMode: this.debugCamMode,
      enable3DMirror: false,
    });
    this.scene.add(this.playerRig.root);

    // 7. Multi-Color Batched 21-Car AI Grid (primary + secondary livery + dark carbon + compound rings)
    const aiEntries = this.raceCtrl.racers
      .filter((r) => !r.isPlayer)
      .map((r) => ({ colorHex: r.colorHex, secondaryHex: r.secondaryHex, accentHex: r.accentHex }));
    this.aiBatch = new AiCarBatch2026(aiEntries);
    this.scene.add(this.aiBatch.group);

    // 8. Pooled soft radial dust/smoke puffs (<= 64 points)
    this.particleGeo = new THREE.BufferGeometry();
    this.particleGeo.setAttribute('position', new THREE.BufferAttribute(this.particlePos, 3));
    const dustCanvas = document.createElement('canvas');
    dustCanvas.width = 32;
    dustCanvas.height = 32;
    const dustCtx = dustCanvas.getContext('2d');
    if (dustCtx) {
      const g = dustCtx.createRadialGradient(16, 16, 1, 16, 16, 15);
      g.addColorStop(0, 'rgba(232, 224, 206, 0.92)');
      g.addColorStop(0.55, 'rgba(214, 206, 188, 0.45)');
      g.addColorStop(1, 'rgba(214, 206, 188, 0.0)');
      dustCtx.fillStyle = g;
      dustCtx.fillRect(0, 0, 32, 32);
    }
    const dustTex = new THREE.CanvasTexture(dustCanvas);
    this.particleMat = new THREE.PointsMaterial({
      color: 0xd6d3c8,
      map: dustTex,
      size: 1.5,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.78,
      alphaTest: 0.02,
      depthWrite: false,
    });
    this.particles = new THREE.Points(this.particleGeo, this.particleMat);
    this.particles.frustumCulled = false;
    this.scene.add(this.particles);

    // 9. Cameras & Input (Default: GoRaceF1-inspired Follow Cam; keyboard-only precision driving)
    this.camCtrl = new F1CameraController('FOLLOW');
    this.inputCtrl = new F1InputController(
      this.container,
      {
        onCycleCamera: () => {
          this.camCtrl.cycleMode(this.playerRig);
          this.publishCalmSnapshot(performance.now());
        },
        onToggleMute: () => {
          this.toggleMute();
        },
        onStratChange: (mode: number) => {
          this.engineer.reportStratChanged(mode, performance.now());
          this.publishCalmSnapshot(performance.now());
        },
        onResetCar: () => resetCarToTrack(this.raceCtrl.player.state),
        onTogglePause: () => this.setPaused(!this.paused),
        onToggleAutopilot: () => this.publishCalmSnapshot(performance.now()),
        onSteerSensChange: () => this.publishCalmSnapshot(performance.now()),
        onAbortLap: () => {
          if (this.paused || this.preGridBriefingActive) return;
          const res = this.raceCtrl.handleQualiAbortPress();
          if (res !== 'IGNORED') {
            this.publishCalmSnapshot(performance.now());
          }
        },
      },
      {}
    );
    if (opts.config.tcAbsLevel) {
      this.raceCtrl.player.state.tcAbsLevel = opts.config.tcAbsLevel;
    }
    this.inputCtrl.setTcAbsLevel(this.raceCtrl.player.state.tcAbsLevel);

    if (this.debugCamMode) {
      this.placeCarRigFromState();
      this.debugAssertions = this.playerRig.runAssertions();
      this.scene.background = new THREE.Color(0xdce3ec);
      this.scene.fog = null;
      this.track.group.visible = false;
      this.aiBatch.group.visible = false;
      this.particles.visible = false;
    } else if (opts.config.sessionMode === 'RACE' || opts.config.sessionMode === 'QUALIFYING') {
      this.preGridBriefingActive = true;
      this.syncAiBatchMeshes();
    }

    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    this.lastLoopMs = performance.now();
    this.lastRenderMs = this.lastLoopMs;
    this.workWindowStartMs = this.lastLoopMs;
    this.publishCalmSnapshot(this.lastLoopMs);
    this.syncPerfGlobal();
    this.loop(this.lastLoopMs);
  }

  private syncAiBatchMeshes(): void {
    let aiIdx = 0;
    for (let i = 0; i < this.raceCtrl.racers.length; i++) {
      const r = this.raceCtrl.racers[i];
      if (r.isPlayer) continue;
      this.track.sampleAt(r.state.t, this.tmpSample);
      const wx = r.state.worldInitialized ? r.state.worldX : this.tmpSample.px + this.tmpSample.rx * r.state.lateralOffset;
      const wz = r.state.worldInitialized ? r.state.worldZ : this.tmpSample.pz + this.tmpSample.rz * r.state.lateralOffset;
      const wy = this.tmpSample.py + Math.sin(this.tmpSample.bankRad) * r.state.lateralOffset + (r.state.tunnelYOffset ?? 0);
      this.aiPose.x = wx;
      this.aiPose.y = wy;
      this.aiPose.z = wz;
      this.aiPose.yaw = r.state.worldInitialized ? r.state.worldYaw : this.tmpSample.yaw - r.state.headingOffset;
      this.aiPose.pitch = this.tmpSample.pitch + this.computePitPitchOffset(r.state);
      this.aiPose.roll = this.tmpSample.bankRad;
      this.aiPose.wheelSpin = r.wheelSpin;
      this.aiPose.steerAngle = 0;
      this.aiPose.compoundColorHex = COMPOUND_COLOR_HEX[r.state.compound] ?? 0xef4444;
      this.aiPose.ersColorHex = 0xef4444;
      this.aiPose.visible = !r.state.retiredCleared;
      this.aiBatch.updateCar(aiIdx++, this.aiPose);
    }
    this.aiBatch.commit();
  }

  public getInitialSnapshot(): CalmHudSnapshot {
    return this.buildCalmSnapshot(performance.now());
  }

  public requestPitToggle(): void {
    this.inputCtrl.triggerPitToggle();
  }

  public toggleMute(): void {
    this.engineer.setMuted(!this.engineer.muted);
    this.publishCalmSnapshot(performance.now());
  }

  public cycleCamera(): void {
    this.camCtrl.cycleMode(this.playerRig);
    this.publishCalmSnapshot(performance.now());
  }

  public setPowerMode(mode: PowerMode): void {
    this.powerMode = mode;
    this.applyPowerMode(mode);
    this.publishCalmSnapshot(performance.now());
  }

  public setAssistMode(mode: 'EASY' | 'BALANCED' | 'SIM'): void {
    this.raceCtrl.assistMode = mode;
    const tc = mode === 'SIM' ? 'OFF' : mode === 'EASY' ? 'HIGH' : 'LOW';
    this.inputCtrl.setTcAbsLevel(tc);
    this.raceCtrl.player.state.tcAbsLevel = tc;
    this.publishCalmSnapshot(performance.now());
  }

  public setTcAbsLevel(level: 'OFF' | 'LOW' | 'HIGH'): void {
    this.raceCtrl.player.state.tcAbsLevel = level;
    this.inputCtrl.setTcAbsLevel(level);
    this.publishCalmSnapshot(performance.now());
  }

  public cycleNextTyre(): void {
    this.raceCtrl.player.state.nextCompound = this.inputCtrl.cycleNextTyre();
    this.publishCalmSnapshot(performance.now());
  }

  public setAiDifficulty(diff: AiDifficulty): void {
    this.raceCtrl.aiDifficulty = diff;
    this.publishCalmSnapshot(performance.now());
  }

  public isPreGridBriefingActive(): boolean {
    return this.preGridBriefingActive;
  }

  public getTimeOfDay(): TimeOfDay {
    return this.timeOfDay;
  }

  public setTimeOfDay(tod: TimeOfDay): void {
    this.timeOfDay = tod;
    this.track.applyTimeOfDay(tod, this.scene);
    if (tod === 'NIGHT') {
      this.hemiLight.color.setHex(0x88a8d8);
      this.hemiLight.groundColor.setHex(0x263244);
      this.hemiLight.intensity = 0.88;
      this.sunLight.color.setHex(0xdbeafe);
      this.sunLight.intensity = 1.28;
      this.sunLight.position.set(80, 320, -60);
    } else if (tod === 'SUNSET') {
      this.hemiLight.color.setHex(0xffe2c2);
      this.hemiLight.groundColor.setHex(0x5c4b5c);
      this.hemiLight.intensity = 1.05;
      this.sunLight.color.setHex(0xffb56b);
      this.sunLight.intensity = 1.65;
      this.sunLight.position.set(260, 95, -180);
    } else {
      this.hemiLight.color.setHex(0xf0f7ff);
      this.hemiLight.groundColor.setHex(0x64748b);
      this.hemiLight.intensity = 1.28;
      this.sunLight.color.setHex(0xfffaf0);
      this.sunLight.intensity = 1.75;
      this.sunLight.position.set(160, 290, -140);
    }
  }

  public previewStartingCompound(compound: TyreCompound): void {
    this.raceCtrl.setStartingCompound(compound);
    this.placeCarRigFromState();
    this.publishCalmSnapshot(performance.now());
  }

  public confirmPreGridBriefing(opts: {
    startingCompound: TyreCompound;
    runFormationLap?: boolean;
    formationMode?: FormationLapMode;
  }): void {
    this.raceCtrl.setStartingCompound(opts.startingCompound);
    this.preGridBriefingActive = false;
    const fMode: FormationLapMode = opts.formationMode ?? (opts.runFormationLap ? 'FULL' : 'OFF');
    if (this.config.sessionMode === 'RACE' && fMode !== 'OFF') {
      this.raceCtrl.startFormationLap(fMode);
    }
    this.publishCalmSnapshot(performance.now());
  }

  public skipFormationLap(): void {
    this.raceCtrl.skipFormationLap();
    this.publishCalmSnapshot(performance.now());
  }

  public skipQualiStage(): boolean {
    const ok = this.raceCtrl.skipQualiStage(performance.now());
    if (!ok) return false;
    if (this.paused) this.setPaused(false);
    const nowMs = performance.now();
    this.publishCalmSnapshot(nowMs);
    if (this.raceCtrl.qualiStageComplete && !this.qualiStageNotified && this.raceCtrl.qualiStageSummary) {
      this.qualiStageNotified = true;
      this.callbacks.onQualiStageComplete?.(this.raceCtrl.qualiStageSummary);
    } else if (this.raceCtrl.raceFinished && !this.finishedEmitted) {
      this.finishedEmitted = true;
      const standings = this.raceCtrl.getStandings().map((r, i) => ({
        pos: this.config.sessionMode === 'QUALIFYING' && r.qualiLockedPos ? r.qualiLockedPos : i + 1,
        code: r.driverCode,
        name: r.driverName,
        team: r.teamShortName,
        bestLap: r.qualiEliminated ? (r.qualiLockedBestLapSec ?? r.state.bestLapSec) : r.state.bestLapSec,
        penaltySec: r.state.timePenaltySec,
        retired: r.state.retired,
        isPlayer: r.isPlayer,
        qualiEliminatedIn: r.qualiEliminatedIn,
      }));
      this.callbacks.onSessionFinish({
        sessionMode: this.config.sessionMode,
        standings,
        qualifyingGrid: this.config.sessionMode === 'QUALIFYING' ? this.raceCtrl.getQualifyingGrid() : undefined,
        qualiPlayerEliminated: this.raceCtrl.qualiPlayerEliminated,
        pointsMultiplier: this.engineer.rewards.pointsMultiplier,
      });
    }
    return true;
  }

  private applyPowerMode(mode: PowerMode): void {
    if (mode === 'SILENT') {
      this.targetFps = 45;
      this.currentDpr = 0.85;
    } else if (mode === 'SHARP') {
      this.targetFps = 60;
      this.currentDpr = Math.min(1.5, window.devicePixelRatio || 1);
    } else {
      this.targetFps = 60;
      this.currentDpr = Math.min(1.25, window.devicePixelRatio || 1);
    }
    this.renderer.setPixelRatio(this.currentDpr);
  }

  public setPaused(p: boolean): void {
    if (this.paused === p) return;
    this.paused = p;
    this.inputCtrl.setPaused(p);
    this.callbacks.onPauseChange(p);
    if (p) {
      this.inputCtrl.clearHeld();
      this.syncPerfGlobal();
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    } else if (!document.hidden && !this.disposed) {
      this.lastLoopMs = performance.now();
      this.lastRenderMs = this.lastLoopMs;
      this.rafId = requestAnimationFrame(this.loop);
    }
  }

  public resetCar(): void {
    resetCarToTrack(this.raceCtrl.player.state);
    this.inputCtrl.resetSteering();
  }

  public advanceQualiStage(): void {
    if (!this.raceCtrl.advanceToNextQualiStage()) return;
    this.qualiStageNotified = false;
    this.inputCtrl.onNewLap();
    this.inputCtrl.resetSteering();
    this.publishCalmSnapshot(performance.now());
    this.setPaused(false);
  }

  private readonly onResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  };

  private readonly onVisibilityChange = (): void => {
    if (document.hidden) {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    } else if (!this.paused && !this.disposed && this.rafId === null) {
      this.lastLoopMs = performance.now();
      this.lastRenderMs = this.lastLoopMs;
      this.rafId = requestAnimationFrame(this.loop);
    }
  };

  private readonly loop = (nowMs: number): void => {
    if (this.disposed || this.paused || document.hidden) {
      this.rafId = null;
      return;
    }

    this.rafId = requestAnimationFrame(this.loop);

    // Only cap SILENT mode below 60Hz; let Balanced/Sharp run natively at display vsync without fighting browser timers!
    if (this.powerMode === 'SILENT') {
      const minInterval = 1000 / this.targetFps - 1.5;
      if (nowMs - this.lastRenderMs < minInterval) return;
    }

    const dt = Math.min((nowMs - this.lastLoopMs) / 1000, 0.05);
    this.lastLoopMs = nowMs;
    this.lastRenderMs = nowMs;

    const rafStart = performance.now();

    if (this.debugCamMode) {
      this.playerRig.root.position.set(0, 0, 0);
      this.playerRig.root.rotation.set(0, 0, 0);
      this.playerRig.renderDebugGrid(this.renderer, this.scene);
      this.renderCount += 1;
      this.syncPerfGlobal();
      return;
    }

    if (this.preGridBriefingActive) {
      this.aerialOrbitRad += dt * 0.16;
      const gSlot = this.raceCtrl.getPlayerGridSlot();
      this.track.sampleAt(gSlot.t, this.tmpSample);
      const radius = 105;
      const height = 88;
      this.camera.position.set(
        this.tmpSample.px + Math.cos(this.aerialOrbitRad) * radius,
        this.tmpSample.py + height,
        this.tmpSample.pz + Math.sin(this.aerialOrbitRad) * radius
      );
      this.camera.lookAt(this.tmpSample.px, this.tmpSample.py + 2, this.tmpSample.pz);
      this.placeCarRigFromState();
      this.syncAiBatchMeshes();
      if (nowMs - this.lastMinimapMs >= 150) {
        this.lastMinimapMs = nowMs;
        let mCount = 0;
        for (let i = 0; i < this.raceCtrl.racers.length && mCount < 24; i++) {
          const rr = this.raceCtrl.racers[i];
          if (rr.state.retiredCleared) continue;
          const d = this.minimapDots[mCount++];
          d.t = rr.state.t;
          d.x = (rr.state.worldX - this.mapMinX + this.mapPadX) / this.mapSpan;
          d.y = (rr.state.worldZ - this.mapMinZ + this.mapPadZ) / this.mapSpan;
          d.colorHex = `#${rr.secondaryHex.toString(16).padStart(6, '0')}`;
          d.isPlayer = rr.isPlayer;
          d.retired = rr.state.retired;
        }
        this.bridge.publishMinimap(this.minimapDots, mCount);
      }
      this.track.followCamera(this.camera.position.x, this.camera.position.y, this.camera.position.z);
      this.renderer.render(this.scene, this.camera);
      this.renderCount += 1;
      return;
    }

    const pState = this.raceCtrl.player.state;
    const driverInput = this.inputCtrl.sample(dt, nowMs);
    pState.nextCompound = this.inputCtrl.getNextTyre();
    pState.ersSetting = this.inputCtrl.getErsSetting();
    pState.stratMode = this.inputCtrl.getStratMode();
    pState.brakeBiasPct = this.inputCtrl.getBrakeBiasPct();
    pState.tcAbsLevel = this.inputCtrl.getTcAbsLevel();

    const prevLap = pState.lap;
    this.raceCtrl.step(
      driverInput,
      this.inputCtrl.isAutopilotActive(),
      this.inputCtrl.isLapInvalidatedByAutopilot(),
      dt,
      nowMs,
      this.inputCtrl.getSteerSensMult()
    );
    if (pState.lap > prevLap) this.inputCtrl.onNewLap();

    this.placeCarRigFromState();
    this.playerRig.update(
      {
        speedMs: pState.speedMs,
        gear: pState.gear,
        rpmNorm: pState.rpmNorm,
        steerInput: pState.steerApplied,
        wheelAngleDeg: pState.wheelAngleDeg,
        corneringAero: pState.cornerLoad > 0.25,
        ersCharge: pState.ersCharge,
        ersState: pState.overtakeActive
          ? 'DEPLOY'
          : pState.ersMode === 'HARVEST'
            ? 'HARVEST'
            : pState.surface === 'gravel' || this.raceCtrl.weather === 'WET'
              ? 'BRAKE_WET'
              : 'BALANCED',
        deltaSec: this.computeLapDelta(),
        compound: pState.compound,
        warningText: pState.breakdownLabel ?? (pState.puncture ? 'PUNCTURE' : null),
        tyreIndex: this.inputCtrl.getTyreIndex(),
        ersModeIndex: this.inputCtrl.getErsModeIndex(),
        brakeBiasIndex: this.inputCtrl.getBrakeBiasIndex(),
        tcLevelIndex: this.inputCtrl.getTcLevelIndex(),
        frontWingDamageL: pState.frontWingDamageL,
        frontWingDamageR: pState.frontWingDamageR,
        rearWingDamage: pState.rearWingDamage,
        sidepodDamageL: pState.sidepodDamageL,
        sidepodDamageR: pState.sidepodDamageR,
        braking: driverInput.brake > 0.08,
        drsActive: pState.drsActive,
      },
      dt
    );

    // Stamp lightweight rear tyre skidmarks when sliding past peak slip or locking brakes on asphalt/kerbs
    if (
      (pState.surface === 'asphalt' || pState.surface === 'kerb') &&
      pState.speedMs > 8 &&
      nowMs - this.lastSkidMs >= 32 &&
      (pState.rearSlipRatio > 1.02 ||
        pState.frontSlipRatio > 1.08 ||
        (driverInput.brake > 0.85 && pState.tcAbsLevel !== 'HIGH'))
    ) {
      this.lastSkidMs = nowMs;
      const sinY = Math.sin(pState.worldYaw);
      const cosY = Math.cos(pState.worldYaw);
      const rearDist = 1.55;
      const halfTrack = 0.78;
      const rearCenterX = pState.worldX + sinY * rearDist;
      const rearCenterZ = pState.worldZ + cosY * rearDist;
      const rightX = cosY;
      const rightZ = -sinY;
      const wy = this.playerRig.root.position.y;
      const segLen = Math.min(2.2, Math.max(0.65, pState.speedMs * 0.045));
      this.track.addSkidmarkQuad(rearCenterX - rightX * halfTrack, wy, rearCenterZ - rightZ * halfTrack, pState.worldYaw, 0.19, segLen);
      this.track.addSkidmarkQuad(rearCenterX + rightX * halfTrack, wy, rearCenterZ + rightZ * halfTrack, pState.worldYaw, 0.19, segLen);
    }

    this.track.sampleAt(pState.t, this.playerSample);
    let aiIdx = 0;
    let tagCount = 0;
    const cw = this.container.clientWidth || window.innerWidth;
    const ch = this.container.clientHeight || window.innerHeight;

    for (let i = 0; i < this.raceCtrl.racers.length; i++) {
      const r = this.raceCtrl.racers[i];
      if (r.isPlayer) continue;
      this.track.sampleAt(r.state.t, this.tmpSample);
      const wx = r.state.worldInitialized ? r.state.worldX : this.tmpSample.px + this.tmpSample.rx * r.state.lateralOffset;
      const wz = r.state.worldInitialized ? r.state.worldZ : this.tmpSample.pz + this.tmpSample.rz * r.state.lateralOffset;
      const wy = this.tmpSample.py + Math.sin(this.tmpSample.bankRad) * r.state.lateralOffset + (r.state.tunnelYOffset ?? 0);

      this.aiPose.x = wx;
      this.aiPose.y = wy + (this.raceCtrl.isCarBeingTowed(r) ? 0.62 : 0);
      this.aiPose.z = wz;
      this.aiPose.yaw = r.state.worldInitialized ? r.state.worldYaw : this.tmpSample.yaw - r.state.headingOffset;
      this.aiPose.pitch = this.tmpSample.pitch + this.computePitPitchOffset(r.state);
      this.aiPose.roll = this.tmpSample.bankRad;
      this.aiPose.wheelSpin = r.wheelSpin;
      this.aiPose.steerAngle = -r.state.steerApplied * 0.38;
      this.aiPose.compoundColorHex = COMPOUND_COLOR_HEX[r.state.compound] ?? 0xef4444;
      this.aiPose.ersColorHex = r.state.retired || (r.state.pitState !== 'ON_TRACK' && r.state.pitState !== 'REQUESTED')
        ? 0xef4444
        : r.state.overtakeActive
          ? 0x22d3ee
          : r.state.ersMode === 'HARVEST'
            ? 0x22c55e
            : 0xef4444;
      this.aiPose.visible = !r.state.retiredCleared;
      this.aiBatch.updateCar(aiIdx++, this.aiPose);

      // Project crisp floating driver tag only for visible rivals along the road ahead (no tags shining through buildings!)
      if (!r.state.retiredCleared) {
        const dLong = deltaT(pState.t, r.state.t) * this.track.lengthMeters;
        const fwdAlign = this.playerSample.tx * this.tmpSample.tx + this.playerSample.tz * this.tmpSample.tz;
        const inSightline =
          dLong > 2.5 &&
          dLong < 140 &&
          (dLong < 38 || (fwdAlign > 0.62 && Math.abs(r.state.lateralOffset - pState.lateralOffset) < 7.5));
        if (tagCount < 10 && inSightline) {
          this.projVec.set(wx, wy + 1.38, wz);
          this.projVec.project(this.camera);
          if (this.projVec.z >= -1 && this.projVec.z <= 1) {
            const sx = (this.projVec.x * 0.5 + 0.5) * cw;
            const sy = (-this.projVec.y * 0.5 + 0.5) * ch;
            const tg = this.driverTags[tagCount++];
            tg.code = r.driverCode;
            tg.teamHex = `#${r.secondaryHex.toString(16).padStart(6, '0')}`;
            tg.x = sx;
            tg.y = sy;
            tg.distM = dLong;
          }
        }
      }
    }
    this.aiBatch.commit();

    if (this.raceCtrl.scActive) {
      this.track.sampleAt(this.raceCtrl.scT, this.tmpSample);
      const scX = this.tmpSample.px + this.tmpSample.rx * this.raceCtrl.scLatOffset;
      const scZ = this.tmpSample.pz + this.tmpSample.rz * this.raceCtrl.scLatOffset;
      const scY =
        this.tmpSample.py +
        Math.sin(this.tmpSample.bankRad) * this.raceCtrl.scLatOffset +
        this.raceCtrl.scTunnelYOffset;
      this.aiBatch.updateSafetyCar(
        true,
        scX,
        scY,
        scZ,
        this.tmpSample.yaw,
        this.tmpSample.pitch,
        this.tmpSample.bankRad,
        this.raceCtrl.scWheelSpin,
        this.raceCtrl.scPhase !== 'IN_THIS_LAP',
        nowMs
      );
    } else {
      this.aiBatch.updateSafetyCar(false, 0, -50, 0, 0, 0, 0, 0, false, nowMs);
    }

    const rtPose = this.raceCtrl.getRecoveryTruckPose();
    this.aiBatch.updateRecoveryTruck(rtPose.visible, rtPose.x, rtPose.y, rtPose.z, rtPose.yaw, nowMs);

    this.track.updateMarshalPanels(this.raceCtrl.flag, nowMs);
    this.track.updatePitTurnInBox(pState.pitState, pState.pitTurnInCountdownSec, pState.pitTurnInQuality, nowMs);
    const gSlot = this.raceCtrl.getPlayerGridSlot();
    this.track.updateGridBoxMarker(
      this.raceCtrl.formationPhase === 'GRID_BOX_PARKING',
      gSlot.t,
      gSlot.lat,
      this.raceCtrl.gridBoxDistM,
      nowMs
    );
    this.stepParticles(dt);

    const inTunnel = this.track.isInTunnel(pState.t);
    const baseHemi = this.timeOfDay === 'NIGHT' ? 0.88 : this.timeOfDay === 'SUNSET' ? 1.05 : 1.28;
    const targetHemi = inTunnel ? 0.52 : baseHemi;
    this.hemiLight.intensity += (targetHemi - this.hemiLight.intensity) * Math.min(1, 5 * dt);

    this.camCtrl.update(this.camera, this.playerRig, {
      speedMs: pState.speedMs,
      steerInput: pState.steerApplied,
      cornerLoad: pState.cornerLoad,
      bumpIntensity: pState.bumpIntensity,
      lookBack: this.inputCtrl.isLookBackHeld(),
      dt,
      nowMs,
      worldVx: pState.worldVx,
      worldVz: pState.worldVz,
      slipAngle: pState.slipAngle,
      longitudinalG: pState.longitudinalG,
    });

    this.track.followCamera(this.camera.position.x, this.camera.position.y, this.camera.position.z);

    // Render live alternating 3D rearview wing mirrors (0 cost in FOLLOW cam)
    this.playerRig.renderRealMirrors(this.renderer, this.scene, this.camCtrl.mode, this.renderCount);

    // Separate timing: renderer.render() vs full rAF callback!
    const renderStart = performance.now();
    this.renderer.render(this.scene, this.camera);
    const renderMs = performance.now() - renderStart;
    this.renderCount += 1;

    // Update 2D floating driver tags directly (zero React re-renders!)
    this.bridge.publishDriverTags(this.driverTags, tagCount);

    const pit = this.track.data.pitLane;
    const distToPitEntryM =
      pState.pitState === 'REQUESTED' ? forwardDeltaT(pState.t, pit.entryT) * this.track.lengthMeters : null;

    this.engineer.tick({
      nowMs,
      flag: this.raceCtrl.flag,
      weather: this.raceCtrl.weather,
      pitState: pState.pitState,
      pitSide: pit.side,
      pitTurnInBonusSec: pState.pitTurnInBonusSec,
      pitPenaltyRemainingSec: pState.pitPenaltyRemainingSec,
      distanceToPitEntryM: distToPitEntryM,
      missedPitEntry: pState.missedPitEntryTimer > 0,
      tyreWearPct: pState.tyreWear * 100,
      lap: pState.lap,
      totalLaps: this.raceCtrl.totalLaps,
      position: this.raceCtrl.getPlayerPosition(),
      autopilotActive: this.inputCtrl.isAutopilotActive(),
      damage: {
        frontWingDamage: pState.frontWingDamage,
        frontWingDamageL: pState.frontWingDamageL,
        frontWingDamageR: pState.frontWingDamageR,
        rearWingDamage: pState.rearWingDamage,
        sidepodDamageL: pState.sidepodDamageL,
        sidepodDamageR: pState.sidepodDamageR,
        floorDamage: pState.floorDamage,
        suspensionDamage: pState.suspensionDamage,
        tyreFlatSpot: pState.tyreFlatSpot,
        tyreTempC: pState.tyreTempC,
        steeringPull: pState.steeringPull,
        puncture: pState.puncture,
        overheatLevel: pState.overheatLevel,
        breakdownLabel: pState.breakdownLabel,
      },
    });

    this.fastFrame.speedKmh = pState.speedMs * 3.6;
    this.fastFrame.gear = pState.gear;
    this.fastFrame.inReverse = pState.inReverse;
    this.fastFrame.rpmNorm = pState.rpmNorm;
    this.fastFrame.throttle = driverInput.throttle;
    this.fastFrame.brake = driverInput.brake;
    this.fastFrame.ersCharge = pState.ersCharge;
    this.fastFrame.ersActiveState =
      pState.ersMode === 'DEPLOY' ? 'DEPLOYING' : pState.ersMode === 'HARVEST' ? 'CHARGING' : 'BALANCED';
    this.fastFrame.overtakeActive = pState.overtakeActive;
    this.fastFrame.overtakeEligible = pState.overtakeEligible;
    this.fastFrame.superClipping = Boolean(pState.superClipping);
    this.fastFrame.drsAvailable = pState.drsAvailable;
    this.fastFrame.drsActive = pState.drsActive;
    this.fastFrame.offTrack = pState.offTrack;
    this.fastFrame.currentLapSec = pState.lapTimeSec;
    this.fastFrame.lapDeltaSec = this.computeLapDelta();
    this.fastFrame.vscDeltaSec = this.raceCtrl.vscDeltaSec;
    this.fastFrame.upcomingCorner = null;
    this.fastFrame.pitState = pState.pitState;
    this.fastFrame.pitSide = pit.side;
    this.fastFrame.pitBoxSide = getPitBoxTurnDir(pit) > 0 ? 'right' : 'left';
    this.fastFrame.pitSpeedLimitKmh = pit.speedLimitKmh;
    this.fastFrame.pitTurnInCountdownSec = pState.pitTurnInCountdownSec;
    this.fastFrame.pitTurnInQuality = pState.pitTurnInQuality;
    this.fastFrame.pitTurnInBonusSec = pState.pitTurnInBonusSec;
    this.fastFrame.pitTimerSec = pState.pitTimerSec;
    this.fastFrame.pitPenaltyRemainingSec = pState.pitPenaltyRemainingSec;
    this.fastFrame.pitSpeedingPenalty = pState.pitSpeedingPenalty;
    this.fastFrame.pitDoubleStackWaiting = pState.pitDoubleStackWaiting;
    this.fastFrame.pitReleaseHold = pState.pitReleaseHoldSec > 0.05;
    this.fastFrame.launchPhase = this.raceCtrl.launchPhase;
    this.fastFrame.launchRpmNorm = this.raceCtrl.launchRpmNorm;
    this.fastFrame.launchClutchHeld = this.raceCtrl.launchClutchHeld;
    this.fastFrame.playerT = pState.t;
    this.fastFrame.playerYaw = this.playerSample.yaw;
    this.fastFrame.formationPhase = this.raceCtrl.formationPhase;
    this.fastFrame.gridBoxDistM = this.raceCtrl.gridBoxDistM;
    this.fastFrame.gridBoxLatErrM = this.raceCtrl.gridBoxLatErrM;
    this.fastFrame.gridBoxQuality = this.raceCtrl.gridBoxQuality;
    this.bridge.publishFast(this.fastFrame);

    // Publish minimap every render frame for butter-smooth 60 FPS heading-up map gliding
    this.lastMinimapMs = nowMs;
    {
      let mCount = 0;
      for (let i = 0; i < this.raceCtrl.racers.length && mCount < 24; i++) {
        const rr = this.raceCtrl.racers[i];
        if (rr.state.retiredCleared) continue;
        const d = this.minimapDots[mCount++];
        d.t = rr.state.t;
        d.x = (rr.state.worldX - this.mapMinX + this.mapPadX) / this.mapSpan;
        d.y = (rr.state.worldZ - this.mapMinZ + this.mapPadZ) / this.mapSpan;
        d.colorHex = `#${rr.secondaryHex.toString(16).padStart(6, '0')}`;
        d.isPlayer = rr.isPlayer;
        d.retired = rr.state.retired;
      }
      this.bridge.publishMinimap(this.minimapDots, mCount);
    }

    if (nowMs - this.lastMirrorMs >= 80) {
      this.lastMirrorMs = nowMs;
      this.publishRearMirror();
    }

    const lightsHud = this.raceCtrl.getStartLightsHud();
    const lightsKey = `${lightsHud.phase}:${lightsHud.redLit}:${lightsHud.launchText ?? ''}`;
    if (
      lightsKey !== this.prevStartLightsKey ||
      pState.pitState !== this.prevPitState ||
      nowMs - this.lastCalmMs >= 500
    ) {
      this.prevStartLightsKey = lightsKey;
      this.prevPitState = pState.pitState;
      this.lastCalmMs = nowMs;
      this.publishCalmSnapshot(nowMs);
    }

    if (
      this.raceCtrl.qualiStageComplete &&
      !this.qualiStageNotified &&
      this.raceCtrl.qualiStageSummary
    ) {
      this.qualiStageNotified = true;
      this.publishCalmSnapshot(nowMs);
      this.callbacks.onQualiStageComplete?.(this.raceCtrl.qualiStageSummary);
    }

    if (this.raceCtrl.raceFinished && !this.finishedEmitted) {
      this.finishedEmitted = true;
      const standings = this.raceCtrl.getStandings().map((r, i) => ({
        pos: this.config.sessionMode === 'QUALIFYING' && r.qualiLockedPos ? r.qualiLockedPos : i + 1,
        code: r.driverCode,
        name: r.driverName,
        team: r.teamShortName,
        bestLap: r.qualiEliminated ? (r.qualiLockedBestLapSec ?? r.state.bestLapSec) : r.state.bestLapSec,
        penaltySec: r.state.timePenaltySec,
        retired: r.state.retired,
        isPlayer: r.isPlayer,
        qualiEliminatedIn: r.qualiEliminatedIn,
      }));
      this.callbacks.onSessionFinish({
        sessionMode: this.config.sessionMode,
        standings,
        qualifyingGrid: this.config.sessionMode === 'QUALIFYING' ? this.raceCtrl.getQualifyingGrid() : undefined,
        qualiPlayerEliminated: this.raceCtrl.qualiPlayerEliminated,
        pointsMultiplier: this.engineer.rewards.pointsMultiplier,
      });
    }

    const rafMs = performance.now() - rafStart;
    this.workSumMs += rafMs;
    this.renderSumMs += renderMs;
    this.workSamples += 1;
    if (nowMs - this.workWindowStartMs >= 1000) {
      this.avgFrameMs = this.workSumMs / Math.max(1, this.workSamples);
      this.avgRenderMs = this.renderSumMs / Math.max(1, this.workSamples);
      this.fpsDisplay = Math.round(this.workSamples);
      console.info(
        `[F1_PERF] FPS=${this.fpsDisplay} | rAF=${this.avgFrameMs.toFixed(2)}ms | render()=${this.avgRenderMs.toFixed(2)}ms | calls=${this.renderer.info.render.calls} | tris=${this.renderer.info.render.triangles} | GPU="${this.gpuRendererName}"`
      );
      this.workSumMs = 0;
      this.renderSumMs = 0;
      this.workSamples = 0;
      this.workWindowStartMs = nowMs;
    }

    this.syncPerfGlobal();
  };

  private computePitPitchOffset(state: CarState): number {
    let tunnelPitch = 0;
    if (state.pitState === 'PIT_EXIT_TUNNEL') {
      const pit = this.track.data.pitLane;
      const tunnelLenM = pit.tunnelLengthM ?? 185;
      let drivenM = forwardDeltaT(pit.exitLineT, state.t) * this.track.lengthMeters;
      if (drivenM > this.track.lengthMeters * 0.5) drivenM = 0;
      const u = clamp(drivenM / tunnelLenM, 0, 1);
      const sSin = Math.max(0.02, Math.sin(Math.PI * u));
      const dyDs = (-4.2 * 1.35 * Math.pow(sSin, 0.35) * Math.cos(Math.PI * u) * Math.PI) / tunnelLenM;
      tunnelPitch = clamp(Math.atan(dyDs), -0.18, 0.18);
    }
    const weightPitch = clamp(state.longitudinalG * 0.008, -0.026, 0.018);
    return tunnelPitch + weightPitch;
  }

  private placeCarRigFromState(): void {
    const p = this.raceCtrl.player.state;
    this.track.sampleAt(p.t, this.tmpSample);
    const wx = p.worldInitialized ? p.worldX : this.tmpSample.px + this.tmpSample.rx * p.lateralOffset;
    const wz = p.worldInitialized ? p.worldZ : this.tmpSample.pz + this.tmpSample.rz * p.lateralOffset;
    const wy = this.tmpSample.py + Math.sin(this.tmpSample.bankRad) * p.lateralOffset + (p.tunnelYOffset ?? 0);
    const yaw = p.worldInitialized ? p.worldYaw : this.tmpSample.yaw - p.headingOffset;
    this.playerRig.root.position.set(wx, wy, wz);
    this.playerRig.root.rotation.set(this.tmpSample.pitch + this.computePitPitchOffset(p), yaw, this.tmpSample.bankRad, 'YXZ');
  }

  private stepParticles(dt: number): void {
    const p = this.raceCtrl.player.state;
    const emitPlayer = ((p.surface === 'gravel' || p.surface === 'sand') && p.speedMs > 8) || Boolean(p.breakdownLabel);
    if (emitPlayer) {
      const idx = this.particleCursor;
      this.particleCursor = (this.particleCursor + 1) % this.particleCount;
      this.particlePos[idx * 3] = this.playerRig.root.position.x + (Math.random() - 0.5) * 1.4;
      this.particlePos[idx * 3 + 1] = this.playerRig.root.position.y + 0.35;
      this.particlePos[idx * 3 + 2] = this.playerRig.root.position.z + (Math.random() - 0.5) * 1.4;
      this.particleVel[idx * 3] = (Math.random() - 0.5) * 2.0;
      this.particleVel[idx * 3 + 1] = 1.6 + Math.random() * 1.8;
      this.particleVel[idx * 3 + 2] = (Math.random() - 0.5) * 2.0;
      this.particleLife[idx] = 0.7;
    }

    // Emit rising engine smoke plumes from every broken-down AI car waiting for the tow truck
    const racers = this.raceCtrl.racers;
    for (let i = 0; i < racers.length; i++) {
      const r = racers[i];
      if (r.isPlayer || !r.state.retired || r.state.retiredCleared || Math.random() > 0.35) continue;
      const idx = this.particleCursor;
      this.particleCursor = (this.particleCursor + 1) % this.particleCount;
      this.particlePos[idx * 3] = r.state.worldX + (Math.random() - 0.5) * 0.9;
      this.particlePos[idx * 3 + 1] = 0.75;
      this.particlePos[idx * 3 + 2] = r.state.worldZ + (Math.random() - 0.5) * 0.9;
      this.particleVel[idx * 3] = (Math.random() - 0.5) * 1.1;
      this.particleVel[idx * 3 + 1] = 2.4 + Math.random() * 1.6;
      this.particleVel[idx * 3 + 2] = (Math.random() - 0.5) * 1.1;
      this.particleLife[idx] = 1.15;
    }

    for (let i = 0; i < this.particleCount; i++) {
      if (this.particleLife[i] <= 0) {
        this.particlePos[i * 3 + 1] = -999;
        continue;
      }
      this.particleLife[i] -= dt;
      this.particlePos[i * 3] += this.particleVel[i * 3] * dt;
      this.particlePos[i * 3 + 1] += this.particleVel[i * 3 + 1] * dt;
      this.particlePos[i * 3 + 2] += this.particleVel[i * 3 + 2] * dt;
    }
    this.particleGeo.attributes.position.needsUpdate = true;
  }

  private publishRearMirror(): void {
    const p = this.raceCtrl.player.state;
    let count = 0;
    for (let i = 0; i < this.raceCtrl.racers.length && count < 8; i++) {
      const r = this.raceCtrl.racers[i];
      if (
        r.isPlayer ||
        r.state.retired ||
        (r.state.pitState !== 'ON_TRACK' && r.state.pitState !== 'REQUESTED' && r.state.pitState !== 'ENTERING')
      ) {
        continue;
      }
      const dLong = deltaT(p.t, r.state.t) * this.track.lengthMeters;
      if (dLong < -48 || dLong > 14) continue;
      const b = this.mirrorBlips[count++];
      b.relDistM = dLong;
      b.relLatM = r.state.lateralOffset - p.lateralOffset;
      b.colorHex = `#${r.secondaryHex.toString(16).padStart(6, '0')}`;
      b.closingMs = r.state.speedMs - p.speedMs;
    }
    this.bridge.publishRearMirror(this.mirrorBlips, count);
    const isNight = this.track.isNightTrack;
    const skyTop = isNight ? '#0b101d' : this.track.data.id === 'abudhabi' ? '#3b4f8c' : '#3d85c6';
    const skyHoriz = isNight ? '#24344d' : this.track.data.id === 'abudhabi' ? '#f6d2a4' : '#edf4fb';
    this.playerRig.updateWingMirrors(this.mirrorBlips, count, skyTop, skyHoriz, isNight);
  }

  private computeLapDelta(): number | null {
    const p = this.raceCtrl.player.state;
    const ref = p.bestLapSec ?? this.engineer.targets.targetLapTimeSec;
    if (!ref || p.totalProgress < 0 || p.lapTimeSec < 0.8) return null;
    const refAtPos = ref * this.raceCtrl.getRefTimeFracAt(p.t);
    const launchOffset =
      this.raceCtrl.sessionMode === 'RACE' && p.lap === 1 && p.bestLapSec === null
        ? 3.2 * Math.min(1, p.t / 0.08)
        : 0;
    return p.lapTimeSec - (refAtPos + launchOffset);
  }

  private buildCalmSnapshot(nowMs: number): CalmHudSnapshot {
    const p = this.raceCtrl.player.state;
    const pit = this.track.data.pitLane;
    const distToPit = p.pitState === 'REQUESTED' ? forwardDeltaT(p.t, pit.entryT) * this.track.lengthMeters : null;
    const missedPit = p.missedPitEntryTimer > 0;
    let retiredCount = 0;
    let activePitCars = 0;
    for (const r of this.raceCtrl.racers) {
      if (r.state.retired) retiredCount++;
      if (r.state.pitState !== 'ON_TRACK' && r.state.pitState !== 'REQUESTED') activePitCars++;
    }

    const damageStatus = {
      frontWingDamage: p.frontWingDamage,
      frontWingDamageL: p.frontWingDamageL,
      frontWingDamageR: p.frontWingDamageR,
      rearWingDamage: p.rearWingDamage,
      sidepodDamageL: p.sidepodDamageL,
      sidepodDamageR: p.sidepodDamageR,
      floorDamage: p.floorDamage,
      suspensionDamage: p.suspensionDamage,
      tyreFlatSpot: p.tyreFlatSpot,
      tyreTempC: p.tyreTempC,
      tyreWearWheels: (p.tyreWearWheels
        ? [p.tyreWearWheels[0], p.tyreWearWheels[1], p.tyreWearWheels[2], p.tyreWearWheels[3]]
        : [p.tyreWear, p.tyreWear, p.tyreWear, p.tyreWear]) as [number, number, number, number],
      steeringPull: p.steeringPull,
      puncture: p.puncture,
      overheatLevel: p.overheatLevel,
      breakdownLabel: p.breakdownLabel,
    };

    return {
      sessionMode: this.config.sessionMode,
      position: this.raceCtrl.getPlayerPosition(),
      totalCars: this.raceCtrl.racers.length,
      lap: Math.min(this.raceCtrl.totalLaps, p.lap),
      totalLaps: this.raceCtrl.totalLaps,
      intervalAheadSec: this.raceCtrl.getIntervalAheadSec(),
      lapDeltaSec: this.computeLapDelta(),
      playerBestLapSec: p.bestLapSec,
      sectorTimesSec: [...p.sectorTimesSec] as [number | null, number | null, number | null],
      sectorStatuses: [...this.raceCtrl.playerSectorStatuses] as CalmHudSnapshot['sectorStatuses'],
      fastestLapSec: this.raceCtrl.fastestLapSec,
      fastestQualiSec: this.raceCtrl.fastestQualiSec,
      qualiPhase: this.config.sessionMode === 'QUALIFYING' ? this.raceCtrl.qualiPhase : undefined,
      qualiRunState: this.config.sessionMode === 'QUALIFYING' ? this.raceCtrl.player.qualiRunState : undefined,
      qualiAbortPending: this.config.sessionMode === 'QUALIFYING' && this.raceCtrl.qualiAbortConfirmTimerSec > 0,
      qualiCutPosition: this.config.sessionMode === 'QUALIFYING' ? this.raceCtrl.qualiCutPosition : null,
      qualiActiveCount:
        this.config.sessionMode === 'QUALIFYING'
          ? this.raceCtrl.racers.filter((r) => !r.qualiEliminated).length
          : this.raceCtrl.racers.length,
      timingTower: this.raceCtrl.getTimingTower(),
      flag: this.raceCtrl.flag,
      greenClearActive: this.raceCtrl.greenClearTimerSec > 0,
      lappingCarAheadCode: this.raceCtrl.lappingCarAheadCode,
      aiDifficulty: this.raceCtrl.aiDifficulty,
      incidentSector: this.raceCtrl.incidentSector,
      scPhase: this.raceCtrl.scPhase,
      noOvertakeWarning: this.raceCtrl.noOvertakeWarning,
      weather: this.raceCtrl.weather,
      airTempC: this.raceCtrl.airTempC,
      trackTempC: this.raceCtrl.trackTempC,
      rainChancePct: this.raceCtrl.rainChancePct,
      windKmh: this.raceCtrl.windKmh,
      windDeg: this.raceCtrl.windDeg,
      windDir: this.raceCtrl.windDir,
      trackWetness: this.raceCtrl.trackWetness,
      weatherForecast: this.raceCtrl.weatherForecast,
      radarCells: this.raceCtrl.radarCells.map((c) => ({ x: c.x, y: c.y, rx: c.rx, ry: c.ry, intensity: c.intensity })),
      preGridBriefingActive: this.preGridBriefingActive,
      formationPhase: this.raceCtrl.formationPhase,
      gridBoxQuality: this.raceCtrl.gridBoxQuality,
      autopilotActive: this.inputCtrl.isAutopilotActive(),
      lapInvalidated: p.lapInvalidated || this.inputCtrl.isLapInvalidatedByAutopilot(),
      offTrack: p.offTrack,
      overtakeEligible: p.overtakeEligible,
      drsAvailable: p.drsAvailable,
      drsActive: p.drsActive,
      timePenaltySec: p.timePenaltySec,
      trackLimitWarnings: p.trackLimitWarnings,
      stewardNotice: this.raceCtrl.stewardNotice,
      pitState: p.pitState,
      pitSide: pit.side,
      pitSpeedLimitKmh: pit.speedLimitKmh,
      pitTimerSec: p.pitTimerSec,
      pitPenaltyRemainingSec: p.pitPenaltyRemainingSec,
      pitTurnInCountdownSec: p.pitTurnInCountdownSec,
      pitTurnInQuality: p.pitTurnInQuality,
      pitTurnInBonusSec: p.pitTurnInBonusSec,
      pitSpeedingPenalty: p.pitSpeedingPenalty,
      distanceToPitEntryM: distToPit,
      missedPitEntry: missedPit,
      nextTyre: p.nextCompound,
      currentTyre: p.compound,
      tyreWearPct: p.tyreWear * 100,
      ersMode: p.ersSetting,
      stratMode: this.inputCtrl.getStratMode(),
      stratLabel: this.inputCtrl.getStratLabel(),
      minimapPath: this.minimapPath,
      minimapZones: {
        sm: (this.track.data.drsZones ?? []).map((z) => ({
          startT: z.startT,
          lowGripStartT: z.lowGripStartT,
          endT: z.endT,
        })),
        otDetT: this.track.data.overtakeDetectionT,
        otActT: this.track.data.overtakeActivationT,
      },
      brakeBiasPct: p.brakeBiasPct,
      tcAbsLevel: p.tcAbsLevel,
      damage: damageStatus,
      targets: { ...this.engineer.targets },
      rewards: { ...this.engineer.rewards },
      radioMessage: this.engineer.getActiveMessage(nowMs),
      engineerMuted: this.engineer.muted,
      cameraLabel: this.camCtrl.mode === 'TCAM' ? 'T-CAM' : this.camCtrl.mode,
      haloMode: this.playerRig.haloMode,
      vscDeltaSec: this.raceCtrl.vscDeltaSec,
      retiredCount,
      activePitCars,
      fpsDisplay: this.fpsDisplay,
      frameMsDisplay: this.avgFrameMs,
      powerMode: this.powerMode,
      steerSensitivity: this.inputCtrl.getSteerSensitivity(),
      startLightsState: this.raceCtrl.getStartLightsHud(),
    };
  }

  private publishCalmSnapshot(nowMs: number): void {
    this.bridge.publishCalm(this.buildCalmSnapshot(nowMs));
  }

  private syncPerfGlobal(): void {
    const p = this.raceCtrl.player.state;
    window.__F1_PERF__ = {
      gpuRenderer: this.gpuRendererName,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      playerCarTris: this.playerRig.getTriangleCount(),
      renderMs: Number(this.avgRenderMs.toFixed(2)),
      rafMs: Number(this.avgFrameMs.toFixed(2)),
      avgFrameMs: Number(this.avgFrameMs.toFixed(2)),
      fps: this.fpsDisplay,
      dpr: this.currentDpr,
      powerMode: this.powerMode,
      paused: this.paused,
      cameraMode: this.camCtrl.mode,
      renderCount: this.renderCount,
      debugAssertions: this.debugAssertions,
      playerState: {
        t: Number(p.t.toFixed(4)),
        lateralOffset: Number(p.lateralOffset.toFixed(3)),
        speedKmh: Number((p.speedMs * 3.6).toFixed(1)),
        surface: p.surface,
        pitState: p.pitState,
        lap: p.lap,
        lapInvalidated: p.lapInvalidated,
        slipAngle: Number(p.slipAngle.toFixed(4)),
        headingOffset: Number(p.headingOffset.toFixed(4)),
        worldYaw: Number(p.worldYaw.toFixed(5)),
        drsAvailable: p.drsAvailable,
        drsActive: p.drsActive,
        offTrack: p.offTrack,
        tyreWear: Number(p.tyreWear.toFixed(3)),
        ersCharge: Number(p.ersCharge.toFixed(1)),
      },
    };
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.inputCtrl.dispose();
    this.playerRig.dispose();
    this.aiBatch.dispose();
    this.track.dispose();
    this.particleGeo.dispose();
    this.particleMat.map?.dispose();
    this.particleMat.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
