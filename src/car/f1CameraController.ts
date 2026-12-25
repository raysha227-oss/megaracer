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

  private readonly followPos = new THREE.Vector3(0, 2.08, 6.2);
  private readonly followLook = new THREE.Vector3(0, 0.72, -11.0);
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredLook = new THREE.Vector3();
  private readonly worldQuat = new THREE.Quaternion();
  private readonly carWorldPos = new THREE.Vector3();
  private readonly carForward = new THREE.Vector3();
  private followYaw = 0;
  private followInitialized = false;

  private currentFov = 54;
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
    const shakeAmp = state.bumpIntensity > 0.05 ? state.bumpIntensity * 0.013 : 0;
    const shakeX = shakeAmp * Math.sin(state.nowMs * 0.071);
    const shakeY = shakeAmp * Math.cos(state.nowMs * 0.093);

    // 1. Hold-to-Look-Back (checks cars far behind down the straight)
    if (state.lookBack) {
      rig.setCockpitActive(false);
      this.desiredPos.set(0, 1.15, -0.4).applyMatrix4(rig.root.matrixWorld);
      this.desiredLook.set(0, 0.90, 24.0).applyMatrix4(rig.root.matrixWorld);
      camera.position.copy(this.desiredPos);
      camera.lookAt(this.desiredLook);
      this.setFov(camera, 56);
      return;
    }

    // 2. T-Cam & Broadcast Offset T-Cam (authentic F1 25/26 onboard perspective clearing Halo cleanly)
    if (this.mode === 'TCAM' || this.mode === 'TCAM_OFFSET') {
      rig.setCockpitActive(false, true);
      const xOffset = this.mode === 'TCAM_OFFSET' ? 0.16 * this.tCamOffsetSide : 0;
      this.desiredPos.set(xOffset + shakeX * 0.4, 1.30 + shakeY * 0.4, 0.56).applyMatrix4(rig.root.matrixWorld);
      camera.position.copy(this.desiredPos);
      rig.root.getWorldQuaternion(this.worldQuat);
      camera.quaternion.copy(this.worldQuat);
      const targetYaw = -state.steerInput * 0.010;
      this.apexYaw += (targetYaw - this.apexYaw) * (1 - Math.exp(-5.0 * stepDt));
      camera.rotateY(this.apexYaw);
      camera.rotateX(-0.178); // -10.2 deg pitch: clears Halo hoop, shows sleek nose, mirrors & front tyres
      this.setFov(camera, 54);
      return;
    }

    // 3. Cockpit Cam (panoramic F1 25 eye-level POV: slender Halo brow near top edge, full sharp wheel + mirrors)
    if (this.mode === 'COCKPIT') {
      rig.setCockpitActive(true);
      this.desiredPos.set(shakeX * 0.5, 0.805 + shakeY * 0.5, -0.06).applyMatrix4(rig.root.matrixWorld);
      camera.position.copy(this.desiredPos);
      rig.root.getWorldQuaternion(this.worldQuat);
      camera.quaternion.copy(this.worldQuat);

      const targetYaw = -state.steerInput * 0.012;
      this.apexYaw += (targetYaw - this.apexYaw) * (1 - Math.exp(-5.0 * stepDt));
      camera.rotateY(this.apexYaw);
      camera.rotateX(-0.102); // -5.8 deg pitch: wide horizon + crisp readable wheel & 4 detent knobs
      this.setFov(camera, 60);
      return;
    }

    // 4. Follow Cam — GoRaceF1-inspired speed-linked pullback + gentle yaw lag (zero roll, ZERO steer surge!)
    // Distance & FOV depend STRICTLY on speedMs (never cornerLoad/steer), so left/right steering NEVER surges forward!
    // Gentle 6.8 rad/s yaw lag lets you clearly read the car's nose angle & rear-quarter rotation into the exact apex line.
    rig.setCockpitActive(false);
    rig.root.getWorldPosition(this.carWorldPos);
    rig.root.getWorldQuaternion(this.worldQuat);
    this.carForward.set(0, 0, -1).applyQuaternion(this.worldQuat);
    const carYaw = Math.atan2(-this.carForward.x, -this.carForward.z);

    if (!this.followInitialized) {
      this.followYaw = carYaw;
      this.followInitialized = true;
    } else {
      let yawErr = carYaw - this.followYaw;
      while (yawErr > Math.PI) yawErr -= Math.PI * 2;
      while (yawErr < -Math.PI) yawErr += Math.PI * 2;
      this.followYaw += yawErr * (1 - Math.exp(-6.8 * stepDt));
    }

    const speedRatio = Math.min(1, (state.speedMs * 3.6) / 330);
    const followDist = THREE.MathUtils.lerp(5.45, 7.35, speedRatio);
    const followHeight = THREE.MathUtils.lerp(1.94, 2.22, speedRatio);
    const sinY = Math.sin(this.followYaw);
    const cosY = Math.cos(this.followYaw);
    // Exact speed-governed radial offset behind car center (+sinY/+cosY is opposite forward -sinY/-cosY)
    this.followPos.set(
      this.carWorldPos.x + sinY * followDist + shakeX,
      this.carWorldPos.y + followHeight + shakeY,
      this.carWorldPos.z + cosY * followDist
    );
    const lookAhead = THREE.MathUtils.lerp(11.0, 14.5, speedRatio);
    this.followLook.set(
      this.carWorldPos.x - sinY * lookAhead,
      this.carWorldPos.y + 0.68 + this.carForward.y * 8.0,
      this.carWorldPos.z - cosY * lookAhead
    );

    camera.position.copy(this.followPos);
    camera.lookAt(this.followLook);

    const targetFov = THREE.MathUtils.lerp(52, 58, speedRatio);
    this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-5.0 * stepDt));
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
