import * as THREE from 'three';

export interface AiCarPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  wheelSpin: number;
  steerAngle: number;
  ersColorHex: number;
  compoundColorHex: number;
  visible: boolean;
}

export interface AiBatchEntry {
  colorHex: number;
  secondaryHex: number;
  accentHex: number;
}

function mergeSimpleGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  for (const g of nonIndexed) totalVerts += g.attributes.position.count;

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  let offset = 0;

  for (const g of nonIndexed) {
    if (!g.attributes.normal) g.computeVertexNormals();
    pos.set(g.attributes.position.array as Float32Array, offset * 3);
    norm.set(g.attributes.normal.array as Float32Array, offset * 3);
    offset += g.attributes.position.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  return merged;
}

function makeBox(w: number, h: number, d: number, x: number, y: number, z: number, rx = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d, 1, 1, 1);
  if (rx !== 0) g.rotateX(rx);
  g.translate(x, y, z);
  return g;
}

function makeTaperedNose(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.085, 0.23, 1.85, 8, 1);
  g.rotateX(Math.PI / 2);
  g.scale(1.0, 0.50, 1.0);
  g.translate(0, 0.34, -1.62);
  return g;
}

function makeEngineCover(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.30, 0.54);
  shape.lineTo(0.22, 0.90);
  shape.lineTo(0.66, 0.85);
  shape.lineTo(1.62, 0.54);
  shape.lineTo(1.62, 0.36);
  shape.lineTo(-0.30, 0.36);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.30, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, -0.15);
  g.rotateY(-Math.PI / 2);
  return g;
}

function makeSharkFin(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0.24, 0.90);
  shape.lineTo(1.58, 0.68);
  shape.lineTo(1.64, 0.48);
  shape.lineTo(0.24, 0.68);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, -0.015);
  g.rotateY(-Math.PI / 2);
  return g;
}

/**
 * Rich Multi-Color 21-Car AI Batch (ZERO monochrome plastic toys!):
 * - aiBodyInstanced:      Primary team livery bodywork (nose, tub, sidepods, engine cover)
 * - aiSecondaryInstanced: Secondary team livery trim (rear wing planes/endplates, shark fin, sidepod stripe)
 * - aiCarbonInstanced:    Shared matte dark carbon (#1b1f26) front wing, floor, diffuser, Halo, suspension
 * - aiWheelsInstanced:    Matte tyres (#171a20)
 * - aiRingsInstanced:     Colored Pirelli compound sidewall rings (Soft/Med/Hard/Inter/Wet)
 * - aiShadowInstanced:    Soft oval contact shadow decal underneath every car
 * - aiErsInstanced:       Unlit rear ERS/brake status beacon
 * Total: 7 ultra-cheap draw calls for the entire 21-car multi-color F1 grid!
 */
export class AiCarBatch2026 {
  public readonly group = new THREE.Group();
  public readonly count: number;

  private readonly bodyMesh: THREE.InstancedMesh;
  private readonly secondaryMesh: THREE.InstancedMesh;
  private readonly carbonMesh: THREE.InstancedMesh;
  private readonly wheelMesh: THREE.InstancedMesh;
  private readonly ringMesh: THREE.InstancedMesh;
  private readonly shadowMesh: THREE.InstancedMesh;
  private readonly ersMesh: THREE.InstancedMesh;

  private readonly safetyCarGroup: THREE.Group;
  private readonly scBeaconMat: THREE.MeshBasicMaterial;

  private readonly geos: THREE.BufferGeometry[] = [];
  private readonly mats: THREE.Material[] = [];
  private readonly shadowTex: THREE.CanvasTexture;

  private readonly dummy = new THREE.Object3D();
  private readonly wheelDummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  private readonly wheelOffsets: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [-0.81, 0.36, -1.70, 0.28, 1],
    [0.81, 0.36, -1.70, 0.28, 1],
    [-0.76, 0.36, 1.70, 0.38, 0],
    [0.76, 0.36, 1.70, 0.38, 0],
  ];

  constructor(entries: AiBatchEntry[]) {
    this.count = Math.max(1, entries.length);
    this.group.name = 'aiCarBatch2026';

    // 1. Primary painted livery bodywork ONLY
    const bodyGeo = mergeSimpleGeometries([
      makeTaperedNose(),
      makeBox(0.54, 0.32, 1.65, 0, 0.40, 0.02),
      makeBox(0.36, 0.26, 1.48, -0.44, 0.36, 0.28, -0.03),
      makeBox(0.36, 0.26, 1.48, 0.44, 0.36, 0.28, -0.03),
      makeEngineCover(),
      // Sidepod aero wing mirrors (body-colored)
      makeBox(0.14, 0.05, 0.08, -0.52, 0.62, -0.54),
      makeBox(0.14, 0.05, 0.08, 0.52, 0.62, -0.54),
    ]);

    // 2. Secondary painted livery accent (Alpine pink rear wing + stripe, Aston lime, Ferrari white/yellow, etc.)
    const secondaryGeo = mergeSimpleGeometries([
      // Rear wing upper plane & teardrop endplates
      makeBox(1.02, 0.06, 0.26, 0, 0.88, 2.02, 0.14),
      makeBox(0.035, 0.34, 0.32, -0.51, 0.80, 2.00),
      makeBox(0.035, 0.34, 0.32, 0.51, 0.80, 2.00),
      // Shark fin spine + sidepod racing stripes
      makeSharkFin(),
      makeBox(0.03, 0.07, 1.38, -0.63, 0.40, 0.24),
      makeBox(0.03, 0.07, 1.38, 0.63, 0.40, 0.24),
      // Front wing flap accent strip
      makeBox(1.74, 0.03, 0.12, 0, 0.16, -2.30, 0.12),
      // T-Cam bar
      makeBox(0.30, 0.03, 0.08, 0, 0.99, 0.22),
    ]);

    // 3. Shared matte dark carbon (#1b1f26): wings, floor, diffuser, Halo, suspension, intake voids
    const carbonGeo = mergeSimpleGeometries([
      // Floor plank & Venturi diffuser
      makeBox(1.16, 0.045, 2.55, 0, 0.11, 0.02),
      makeBox(0.92, 0.12, 0.72, 0, 0.16, 1.62, -0.14),
      makeBox(0.02, 0.15, 0.40, -0.40, 0.16, 1.76),
      makeBox(0.02, 0.15, 0.40, -0.14, 0.16, 1.76),
      makeBox(0.02, 0.15, 0.40, 0.14, 0.16, 1.76),
      makeBox(0.02, 0.15, 0.40, 0.40, 0.16, 1.76),
      // Front wing mainplane + endplates
      makeBox(1.84, 0.04, 0.30, 0, 0.12, -2.28, 0.06),
      makeBox(0.03, 0.22, 0.36, -0.92, 0.20, -2.26),
      makeBox(0.03, 0.22, 0.36, 0.92, 0.20, -2.26),
      // Rear wing central swan-neck pylon
      makeBox(0.055, 0.42, 0.16, 0, 0.66, 1.92),
      // Slim dark carbon Halo hoop & pillar
      makeBox(0.46, 0.032, 0.05, 0, 0.87, -0.46),
      makeBox(0.026, 0.28, 0.032, 0, 0.72, -0.54, 0.28),
      makeBox(0.028, 0.032, 0.62, -0.25, 0.81, -0.16),
      makeBox(0.028, 0.032, 0.62, 0.25, 0.81, -0.16),
      // Dark sidepod intakes + slim suspension arms
      makeBox(0.30, 0.13, 0.06, -0.44, 0.42, -0.47),
      makeBox(0.30, 0.13, 0.06, 0.44, 0.42, -0.47),
      makeBox(1.50, 0.024, 0.04, 0, 0.32, -1.68),
      makeBox(1.42, 0.024, 0.04, 0, 0.32, 1.68),
    ]);

    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 1.0, 14, 1);
    wheelGeo.rotateZ(Math.PI / 2);

    // Outer compound sidewall ring (visible on both sides of tyres!)
    const ringGeo = new THREE.RingGeometry(0.24, 0.28, 14);
    ringGeo.rotateY(Math.PI / 2);

    const shadowGeo = new THREE.PlaneGeometry(2.35, 5.15);
    shadowGeo.rotateX(-Math.PI / 2);

    const ersGeo = new THREE.BoxGeometry(0.10, 0.12, 0.05);

    this.shadowTex = createAiShadowTexture();

    const bodyMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const secondaryMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const carbonMat = new THREE.MeshLambertMaterial({ color: 0x1b1f26 });
    const wheelMat = new THREE.MeshLambertMaterial({ color: 0x171a20 });
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.85,
    });
    const ersMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

    this.geos.push(bodyGeo, secondaryGeo, carbonGeo, wheelGeo, ringGeo, shadowGeo, ersGeo);
    this.mats.push(bodyMat, secondaryMat, carbonMat, wheelMat, ringMat, shadowMat, ersMat);

    this.bodyMesh = new THREE.InstancedMesh(bodyGeo, bodyMat, this.count);
    this.secondaryMesh = new THREE.InstancedMesh(secondaryGeo, secondaryMat, this.count);
    this.carbonMesh = new THREE.InstancedMesh(carbonGeo, carbonMat, this.count);
    this.wheelMesh = new THREE.InstancedMesh(wheelGeo, wheelMat, this.count * 4);
    this.ringMesh = new THREE.InstancedMesh(ringGeo, ringMat, this.count * 4);
    this.shadowMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, this.count);
    this.ersMesh = new THREE.InstancedMesh(ersGeo, ersMat, this.count);

    for (const m of [this.bodyMesh, this.secondaryMesh, this.carbonMesh, this.wheelMesh, this.ringMesh, this.shadowMesh, this.ersMesh]) {
      m.frustumCulled = false;
    }

    for (let i = 0; i < this.count; i++) {
      const entry = entries[i] ?? { colorHex: 0x94a3b8, secondaryHex: 0x1e293b, accentHex: 0xffffff };
      this.tmpColor.setHex(entry.colorHex);
      this.bodyMesh.setColorAt(i, this.tmpColor);
      this.tmpColor.setHex(entry.secondaryHex);
      this.secondaryMesh.setColorAt(i, this.tmpColor);
      this.tmpColor.setHex(0xef4444);
      this.ersMesh.setColorAt(i, this.tmpColor);
      for (let w = 0; w < 4; w++) {
        this.tmpColor.setHex(0xfacc15);
        this.ringMesh.setColorAt(i * 4 + w, this.tmpColor);
      }
    }
    if (this.bodyMesh.instanceColor) this.bodyMesh.instanceColor.needsUpdate = true;
    if (this.secondaryMesh.instanceColor) this.secondaryMesh.instanceColor.needsUpdate = true;
    if (this.ersMesh.instanceColor) this.ersMesh.instanceColor.needsUpdate = true;
    if (this.ringMesh.instanceColor) this.ringMesh.instanceColor.needsUpdate = true;

    this.group.add(
      this.bodyMesh,
      this.secondaryMesh,
      this.carbonMesh,
      this.wheelMesh,
      this.ringMesh,
      this.shadowMesh,
      this.ersMesh
    );

    // Physical Safety Car
    this.safetyCarGroup = new THREE.Group();
    this.safetyCarGroup.visible = false;
    const scBodyMat = new THREE.MeshLambertMaterial({ color: 0x047857 });
    const scGlassMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
    this.scBeaconMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    const scBase = new THREE.BoxGeometry(1.92, 0.56, 4.45);
    scBase.translate(0, 0.52, 0);
    const scCabin = new THREE.BoxGeometry(1.52, 0.44, 1.95);
    scCabin.translate(0, 0.96, 0.12);
    const scBeacon = new THREE.BoxGeometry(0.95, 0.12, 0.24);
    scBeacon.translate(0, 1.24, 0.05);
    this.geos.push(scBase, scCabin, scBeacon);
    this.mats.push(scBodyMat, scGlassMat, this.scBeaconMat);
    this.safetyCarGroup.add(
      new THREE.Mesh(scBase, scBodyMat),
      new THREE.Mesh(scCabin, scGlassMat),
      new THREE.Mesh(scBeacon, this.scBeaconMat)
    );
    this.group.add(this.safetyCarGroup);
  }

  public updateCar(index: number, pose: AiCarPose): void {
    if (index < 0 || index >= this.count) return;
    if (!pose.visible) {
      this.dummy.scale.set(0, 0, 0);
      this.dummy.position.set(0, -50, 0);
      this.dummy.updateMatrix();
      this.bodyMesh.setMatrixAt(index, this.dummy.matrix);
      this.secondaryMesh.setMatrixAt(index, this.dummy.matrix);
      this.carbonMesh.setMatrixAt(index, this.dummy.matrix);
      this.shadowMesh.setMatrixAt(index, this.dummy.matrix);
      this.ersMesh.setMatrixAt(index, this.dummy.matrix);
      for (let w = 0; w < 4; w++) {
        this.wheelMesh.setMatrixAt(index * 4 + w, this.dummy.matrix);
        this.ringMesh.setMatrixAt(index * 4 + w, this.dummy.matrix);
      }
      return;
    }

    this.dummy.position.set(pose.x, pose.y, pose.z);
    this.dummy.rotation.set(pose.pitch, pose.yaw, pose.roll, 'YXZ');
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();
    this.bodyMesh.setMatrixAt(index, this.dummy.matrix);
    this.secondaryMesh.setMatrixAt(index, this.dummy.matrix);
    this.carbonMesh.setMatrixAt(index, this.dummy.matrix);

    this.wheelDummy.position.set(pose.x, pose.y + 0.025, pose.z);
    this.wheelDummy.rotation.set(0, pose.yaw, 0);
    this.wheelDummy.scale.set(1, 1, 1);
    this.wheelDummy.updateMatrix();
    this.shadowMesh.setMatrixAt(index, this.wheelDummy.matrix);

    const cosY = Math.cos(pose.yaw);
    const sinY = Math.sin(pose.yaw);
    this.wheelDummy.position.set(pose.x + sinY * 2.04, pose.y + 0.34, pose.z + cosY * 2.04);
    this.wheelDummy.rotation.set(0, pose.yaw, 0);
    this.wheelDummy.scale.set(1, 1, 1);
    this.wheelDummy.updateMatrix();
    this.ersMesh.setMatrixAt(index, this.wheelDummy.matrix);
    this.tmpColor.setHex(pose.ersColorHex);
    this.ersMesh.setColorAt(index, this.tmpColor);

    this.tmpColor.setHex(pose.compoundColorHex);
    for (let w = 0; w < 4; w++) {
      const wo = this.wheelOffsets[w];
      const lx = wo[0];
      const ly = wo[1];
      const lz = wo[2];
      const wx = pose.x + lx * cosY + lz * sinY;
      const wz = pose.z - lx * sinY + lz * cosY;
      const wy = pose.y + ly;
      const wYaw = pose.yaw + (wo[4] === 1 ? pose.steerAngle : 0);

      this.wheelDummy.position.set(wx, wy, wz);
      this.wheelDummy.rotation.set(pose.wheelSpin, wYaw, 0, 'YXZ');
      this.wheelDummy.scale.set(wo[3], 1, 1);
      this.wheelDummy.updateMatrix();
      this.wheelMesh.setMatrixAt(index * 4 + w, this.wheelDummy.matrix);

      // Outer sidewall compound ring flush just outside tyre face
      const sideSign = lx < 0 ? -1 : 1;
      const rOff = (wo[3] * 0.5 + 0.008) * sideSign;
      const rx = pose.x + (lx + rOff) * cosY + lz * sinY;
      const rz = pose.z - (lx + rOff) * sinY + lz * cosY;
      this.wheelDummy.position.set(rx, wy, rz);
      this.wheelDummy.rotation.set(0, wYaw, 0, 'YXZ');
      this.wheelDummy.scale.set(1, 1, 1);
      this.wheelDummy.updateMatrix();
      this.ringMesh.setMatrixAt(index * 4 + w, this.wheelDummy.matrix);
      this.ringMesh.setColorAt(index * 4 + w, this.tmpColor);
    }
  }

  public commit(): void {
    this.bodyMesh.instanceMatrix.needsUpdate = true;
    this.secondaryMesh.instanceMatrix.needsUpdate = true;
    this.carbonMesh.instanceMatrix.needsUpdate = true;
    this.wheelMesh.instanceMatrix.needsUpdate = true;
    this.ringMesh.instanceMatrix.needsUpdate = true;
    this.shadowMesh.instanceMatrix.needsUpdate = true;
    this.ersMesh.instanceMatrix.needsUpdate = true;
    if (this.ersMesh.instanceColor) this.ersMesh.instanceColor.needsUpdate = true;
    if (this.ringMesh.instanceColor) this.ringMesh.instanceColor.needsUpdate = true;
  }

  public updateSafetyCar(visible: boolean, x: number, y: number, z: number, yaw: number, nowMs: number): void {
    this.safetyCarGroup.visible = visible;
    if (!visible) return;
    this.safetyCarGroup.position.set(x, y, z);
    this.safetyCarGroup.rotation.set(0, yaw, 0);
    this.scBeaconMat.color.setHex((Math.floor(nowMs / 250) % 2) === 0 ? 0xf59e0b : 0x78350f);
  }

  public dispose(): void {
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    this.shadowTex.dispose();
  }
}

function createAiShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 64, 10, 32, 64, 58);
  grad.addColorStop(0.0, 'rgba(0,0,0,0.68)');
  grad.addColorStop(0.6, 'rgba(0,0,0,0.28)');
  grad.addColorStop(1.0, 'rgba(0,0,0,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}
