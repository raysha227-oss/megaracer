import * as THREE from 'three';
import { CarRig2026 } from './carRig2026';

export type CameraMode = 'TCAM' | 'TCAM_OFFSET' | 'COCKPIT' | 'FOLLOW';

const MODE_ORDER: CameraMode[] = ['TCAM', 'TCAM_OFFSET', 'COCKPIT', 'FOLLOW'];

export interface CameraUpdateInput {
  speedMs: number;
  steerInput: number; // -1..1 for subtle cockpit apex look-ahead
  cornerLoad: number; // 0 (straight) .. 1 (hard cornering)
  bumpIntensity: number; // 0 (smooth asphalt) .. 1 (deep gravel/kerb)
  lookBack: boolean;
  dt: number;
  nowMs: number;
}

export class F1CameraController {
  public mode: CameraMode = 'TCAM';
  public tCamOffsetSide: 1 | -1 = 1;

  private readonly followPos = new THREE.Vector3(0, 2.15, 6.2);
  private readonly followLook = new THREE.Vector3(0, 0.65, -10.0);
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly worldQuat = new THREE.Quaternion();
  private followInitialized = false;

  private currentFov = 50;
  private apexYaw = 0;
  private lastMirrorTimeMs = 0;

  constructor(initialMode: CameraMode = 'TCAM') {
    this.mode = initialMode;
  }

  public setMode(mode: CameraMode, rig: CarRig2026): void {
    this.mode = mode;
    if (mode === 'FOLLOW') this.followInitialized = false;
    rig.setCockpitActive(mode === 'COCKPIT');
  }

  public cycleMode(rig: CarRig2026): CameraMode {
    const nextIdx = (MODE_ORDER.indexOf(this.mode) + 1) % MODE_ORDER.length;
    this.setMode(MODE_ORDER[nextIdx], rig);
    return this.mode;
  }

  public update(camera: THREE.PerspectiveCamera, rig: CarRig2026, state: CameraUpdateInput): void {
    const stepDt = Math.min(state.dt, 0.05);
    rig.root.updateMatrixWorld();

    // Gentle kerb / gravel micro-vibration only (zero shake on smooth straights)
    const shakeAmp = state.bumpIntensity > 0.04 ? state.bumpIntensity * 0.015 : 0;
    const shakeX = shakeAmp * Math.sin(state.nowMs * 0.071);
    const shakeY = shakeAmp * Math.cos(state.nowMs * 0.093);

    // 1. Hold-to-Look-Back (checks cars far behind down the straight)
    if (state.lookBack) {
      rig.setCockpitActive(false);
      this.desiredPos.set(0, 1.12, -0.4).applyMatrix4(rig.root.matrixWorld);
      this.desiredLook.set(0, 0.90, 22.0).applyMatrix4(rig.root.matrixWorld);
      camera.position.copy(this.desiredPos);
      camera.lookAt(this.desiredLook);
      this.setFov(camera, 55);
      return;
    }

    // 2. T-Cam & Broadcast Offset T-Cam (clears Halo hoop cleanly, views nose + mirrors + front tyres)
    if (this.mode === 'TCAM' || this.mode === 'TCAM_OFFSET') {
      rig.setCockpitActive(false, true);
      const xOffset = this.mode === 'TCAM_OFFSET' ? 0.16 * this.tCamOffsetSide : 0;
      this.desiredPos.set(xOffset + shakeX * 0.45, 1.24 + shakeY * 0.45, 0.46).applyMatrix4(rig.root.matrixWorld);
      camera.position.copy(this.desiredPos);
      rig.root.getWorldQuaternion(this.worldQuat);
      camera.quaternion.copy(this.worldQuat);
      const targetYaw = -state.steerInput * 0.012;
      this.apexYaw += (targetYaw - this.apexYaw) * (1 - Math.exp(-4.2 * stepDt));
      camera.rotateY(this.apexYaw);
      camera.rotateX(-0.155); // -8.9 deg pitch for long forward sightlines + solid nose
      this.setFov(camera, 53);
      return;
    }

    // 3. Cockpit Cam (panoramic F1 25 eye-level POV: Halo arches gracefully near top edge, full wheel + mirrors visible)
    if (this.mode === 'COCKPIT') {
      rig.setCockpitActive(true);
      this.desiredPos.set(shakeX * 0.6, 0.825 + shakeY * 0.6, -0.09).applyMatrix4(rig.root.matrixWorld);
      camera.position.copy(this.desiredPos);
      rig.root.getWorldQuaternion(this.worldQuat);
      camera.quaternion.copy(this.worldQuat);

      const targetYaw = -state.steerInput * 0.014;
      this.apexYaw += (targetYaw - this.apexYaw) * (1 - Math.exp(-4.2 * stepDt));
      camera.rotateY(this.apexYaw);
      camera.rotateX(-0.118); // -6.8 deg pitch: wide horizon + full wheel (4 dials) & both mirrors cleanly framed
      this.setFov(camera, 58);
      return;
    }

    // 4. Follow Cam (stiff on straights, subtle lag in corners, look-at 10 m ahead)
    rig.setCockpitActive(false);
    this.desiredPos.set(shakeX, 2.15 + shakeY, 6.20).applyMatrix4(rig.root.matrixWorld);
    this.desiredLook.set(0, 0.65, -10.0).applyMatrix4(rig.root.matrixWorld);

    if (!this.followInitialized) {
      this.followPos.copy(this.desiredPos);
      this.followLook.copy(this.desiredLook);
      this.followInitialized = true;
    } else {
      const stiffness = THREE.MathUtils.lerp(18.0, 8.2, Math.min(1, state.cornerLoad));
      this.followPos.lerp(this.desiredPos, 1 - Math.exp(-stiffness * stepDt));
      this.followLook.lerp(this.desiredLook, 1 - Math.exp(-16.0 * stepDt));
    }

    camera.position.copy(this.followPos);
    camera.lookAt(this.followLook);

    const speedRatio = Math.min(1, (state.speedMs * 3.6) / 330);
    const targetFov = THREE.MathUtils.lerp(55, 64, speedRatio);
    this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-6 * stepDt));
    this.setFov(camera, this.currentFov);
  }

  /** Optional 3D rear-view mirror strip — strictly disabled unless Sharp mode opts in. */
  public updateRearMirror(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    rig: CarRig2026,
    nowMs: number,
    enable3DMirror: boolean
  ): void {
    if (!enable3DMirror || !rig.rearMirrorRenderTarget) return;
    if (this.mode !== 'COCKPIT' && this.mode !== 'TCAM' && this.mode !== 'TCAM_OFFSET') return;
    if (nowMs - this.lastMirrorTimeMs < 66) return;
    this.lastMirrorTimeMs = nowMs;

    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(rig.rearMirrorRenderTarget);
    renderer.render(scene, rig.rearMirrorCam);
    renderer.setRenderTarget(prevTarget);
  }

  private setFov(camera: THREE.PerspectiveCamera, fov: number): void {
    if (Math.abs(camera.fov - fov) > 0.05) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }
}
