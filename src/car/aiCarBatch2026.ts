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

interface AiLoftStation {
  z: number;
  cy: number;
  halfW: number;
  halfH: number;
  cx?: number;
  flatBottom?: number;
  squareness?: number;
}

function loftZ(stations: AiLoftStation[], ringSegs = 10): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    const cx = st.cx ?? 0;
    const flatB = st.flatBottom ?? 0;
    const p = 2 / (st.squareness ?? 2.2);
    for (let j = 0; j < ringSegs; j++) {
      const th = (j / ringSegs) * Math.PI * 2;
      const c = Math.cos(th);
      const s = Math.sin(th);
      const sx = Math.sign(c) * Math.pow(Math.abs(c), p);
      let sy = Math.sign(s) * Math.pow(Math.abs(s), p);
      if (sy < 0 && flatB > 0) {
        sy = THREE.MathUtils.lerp(sy, -1.0, flatB * (1 - Math.abs(sx) * 0.25));
      }
      positions.push(cx + sx * st.halfW, st.cy + sy * st.halfH, st.z);
    }
  }
  for (let i = 0; i < stations.length - 1; i++) {
    const rowA = i * ringSegs;
    const rowB = (i + 1) * ringSegs;
    for (let j = 0; j < ringSegs; j++) {
      const jn = (j + 1) % ringSegs;
      const a = rowA + j;
      const b = rowB + j;
      const c = rowB + jn;
      const d = rowA + jn;
      indices.push(a, d, b, d, c, b);
    }
  }
  const fIdx = positions.length / 3;
  const f = stations[0];
  positions.push(f.cx ?? 0, f.cy, f.z);
  for (let j = 0; j < ringSegs; j++) indices.push(fIdx, (j + 1) % ringSegs, j);

  const rIdx = positions.length / 3;
  const r = stations[stations.length - 1];
  const lastRow = (stations.length - 1) * ringSegs;
  positions.push(r.cx ?? 0, r.cy, r.z);
  for (let j = 0; j < ringSegs; j++) indices.push(rIdx, lastRow + j, lastRow + ((j + 1) % ringSegs));

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function makeSweptWing(
  span: number,
  rootTrailingZ: number,
  rootChord: number,
  tipChord: number,
  sweepBack: number,
  thickness: number,
  camber: number,
  spoonDrop: number,
  yOffset: number,
  pitchX = 0,
  segsX = 6
): THREE.BufferGeometry {
  const loop: Array<[number, number]> = [
    [1.0, 0.0],
    [0.65, 0.65],
    [0.25, 0.90],
    [0.0, 0.0],
    [0.35, -0.32],
    [0.75, -0.14],
  ];
  const rs = loop.length;
  const half = span * 0.5;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segsX; i++) {
    const t = i / segsX;
    const x = -half + t * span;
    const absN = Math.abs(x) / half;
    const chord = THREE.MathUtils.lerp(rootChord, tipChord, absN);
    const trailingZ = rootTrailingZ + absN * sweepBack;
    const leadingZ = trailingZ - chord;
    const yDip = -spoonDrop * (1 - absN * absN);
    for (let j = 0; j < rs; j++) {
      const [uz, uy] = loop[j];
      const z = leadingZ + uz * chord;
      const y = yDip + uy * thickness + Math.sin(uz * Math.PI) * camber;
      positions.push(x, y, z);
    }
  }
  for (let i = 0; i < segsX; i++) {
    const rowA = i * rs;
    const rowB = (i + 1) * rs;
    for (let j = 0; j < rs; j++) {
      const jn = (j + 1) % rs;
      indices.push(rowA + j, rowB + j, rowB + jn, rowA + j, rowB + jn, rowA + jn);
    }
  }
  const lIdx = positions.length / 3;
  positions.push(-half, 0, rootTrailingZ + sweepBack - tipChord * 0.5);
  for (let j = 0; j < rs; j++) indices.push(lIdx, (j + 1) % rs, j);
  const rIdx = positions.length / 3;
  const lastRow = segsX * rs;
  positions.push(half, 0, rootTrailingZ + sweepBack - tipChord * 0.5);
  for (let j = 0; j < rs; j++) indices.push(rIdx, lastRow + j, lastRow + ((j + 1) % rs));

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  if (pitchX !== 0) {
    geo.translate(0, 0, -rootTrailingZ + rootChord * 0.5);
    geo.rotateX(pitchX);
    geo.translate(0, 0, rootTrailingZ - rootChord * 0.5);
  }
  geo.translate(0, yOffset, 0);
  geo.computeVertexNormals();
  return geo;
}

const UP_VEC = new THREE.Vector3(0, 1, 0);
function makeStrut(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number
): THREE.BufferGeometry {
  const a = new THREE.Vector3(ax, ay, az);
  const b = new THREE.Vector3(bx, by, bz);
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = Math.max(dir.length(), 0.001);
  const geo = new THREE.CylinderGeometry(radius, radius, len, 5);
  if (dir.lengthSq() > 1e-8) {
    dir.normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(UP_VEC, dir);
    geo.applyQuaternion(q);
  }
  geo.translate((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
  return geo;
}

function makeRoundedUnitTyreGeo(outerRadius = 0.36, radialSegs = 16): THREE.BufferGeometry {
  // Normalized unit width (y in [-0.5, +0.5] before rotating Z to X axis)
  const shoulderR = outerRadius - 0.032;
  const innerR = 0.21;
  const pts = [
    new THREE.Vector2(innerR, -0.49),
    new THREE.Vector2(shoulderR - 0.02, -0.50),
    new THREE.Vector2(shoulderR, -0.44),
    new THREE.Vector2(outerRadius, -0.34),
    new THREE.Vector2(outerRadius, 0.34),
    new THREE.Vector2(shoulderR, 0.44),
    new THREE.Vector2(shoulderR - 0.02, 0.50),
    new THREE.Vector2(innerR, 0.49),
    new THREE.Vector2(innerR, -0.49),
  ];
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  geo.rotateZ(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function makeBox(w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d, 1, 1, 1);
  if (rx !== 0) g.rotateX(rx);
  if (ry !== 0) g.rotateY(ry);
  if (rz !== 0) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

function makeTeardropRearEndplate(xSign: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-1.90, 0.54);
  s.quadraticCurveTo(-1.92, 0.90, -2.06, 0.93);
  s.lineTo(-2.22, 0.93);
  s.quadraticCurveTo(-2.26, 0.72, -2.20, 0.44);
  s.lineTo(-2.00, 0.44);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.014, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, -0.007);
  g.rotateY(Math.PI / 2);
  g.translate(xSign * 0.48, 0, 0);
  return g;
}

function makeFrontEndplate(xSign: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(2.38, 0.09);
  s.lineTo(2.14, 0.09);
  s.lineTo(2.14, 0.28);
  s.quadraticCurveTo(2.26, 0.33, 2.38, 0.20);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.018, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, -0.009);
  g.rotateY(Math.PI / 2);
  g.translate(xSign * 0.90, 0, 0);
  return g;
}

function makeSharkFin(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.32, 0.89);
  shape.lineTo(-1.05, 0.73);
  shape.lineTo(-1.68, 0.52);
  shape.lineTo(-1.72, 0.40);
  shape.lineTo(-0.32, 0.69);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.016, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, -0.008);
  g.rotateY(Math.PI / 2);
  return g;
}

function makeFloorPlank(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.71, 0.70);
  s.lineTo(+0.71, 0.70);
  s.lineTo(+0.71, -1.05);
  s.lineTo(+0.49, -1.30);
  s.lineTo(+0.49, -1.65);
  s.lineTo(-0.49, -1.65);
  s.lineTo(-0.49, -1.30);
  s.lineTo(-0.71, -1.05);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.036, bevelEnabled: false, steps: 1 });
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0.06, 0);
  return g;
}

function makeTeardropMirrorPod(xSign: number): THREE.BufferGeometry {
  const g = new THREE.CapsuleGeometry(0.032, 0.065, 3, 6);
  g.rotateZ(Math.PI / 2);
  g.scale(1.0, 0.82, 0.72);
  g.translate(xSign * 0.44, 0.575, -0.53);
  return g;
}

/**
 * Rich Multi-Color 21-Car Sculpted 2026 F1 Batch (ZERO boxy bricks, ZERO monochrome toys!):
 * - aiBodyInstanced:      Primary livery lofted needle nose, tub, downwash sidepods, engine cover, teardrop mirrors
 * - aiSecondaryInstanced: Secondary livery swept rear wing + teardrop endplates, shark fin, sidepod stripes, FW flap
 * - aiCarbonInstanced:    Matte carbon floor/diffuser, swept FW, curved U-Halo, swan-neck pylons, intakes, wishbones
 * - aiWheelsInstanced:    Rounded toroidal 18-inch LatheGeometry tyres (#171a20)
 * - aiRingsInstanced:     Colored Pirelli compound sidewall rings (Soft/Med/Hard/Inter/Wet)
 * - aiShadowInstanced:    Soft oval contact shadow decal underneath every car
 * - aiErsInstanced:       Unlit rear ERS/brake status beacon
 * Total: 7 ultra-cheap draw calls for the entire 21-car sculpted multi-color F1 grid!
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
  private readonly scBeaconLeftMat: THREE.MeshBasicMaterial;
  private readonly scBeaconRightMat: THREE.MeshBasicMaterial;
  private readonly scWheels: THREE.Mesh[] = [];
  private readonly recoveryTruckGroup: THREE.Group;
  private readonly recoveryBeaconMat: THREE.MeshBasicMaterial;

  private readonly geos: THREE.BufferGeometry[] = [];
  private readonly mats: THREE.Material[] = [];
  private readonly shadowTex: THREE.CanvasTexture;

  private readonly dummy = new THREE.Object3D();
  private readonly wheelDummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();
  private readonly chassisMat = new THREE.Matrix4();
  private readonly wheelLocalMat = new THREE.Matrix4();
  private readonly finalMat = new THREE.Matrix4();

  private readonly wheelOffsets: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [-0.81, 0.355, -1.70, 0.28, 1],
    [0.81, 0.355, -1.70, 0.28, 1],
    [-0.7625, 0.355, 1.70, 0.375, 0],
    [0.7625, 0.355, 1.70, 0.375, 0],
  ];

  constructor(entries: AiBatchEntry[]) {
    this.count = Math.max(1, entries.length);
    this.group.name = 'aiCarBatch2026';

    // 1. Primary sculpted livery bodywork ONLY
    const bodyGeos: THREE.BufferGeometry[] = [
      // Razor-tapered needle nose (-2.42 -> -0.76)
      loftZ(
        [
          { z: -2.42, cy: 0.19, halfW: 0.048, halfH: 0.026, flatBottom: 0.65, squareness: 2.6 },
          { z: -2.18, cy: 0.23, halfW: 0.095, halfH: 0.058, flatBottom: 0.72, squareness: 2.8 },
          { z: -1.72, cy: 0.33, halfW: 0.155, halfH: 0.145, flatBottom: 0.85, squareness: 3.4 },
          { z: -1.22, cy: 0.36, halfW: 0.205, halfH: 0.195, flatBottom: 0.90, squareness: 3.6 },
          { z: -0.76, cy: 0.36, halfW: 0.240, halfH: 0.220, flatBottom: 0.92, squareness: 3.8 },
        ],
        10
      ),
      // Monocoque lower tub belly
      loftZ(
        [
          { z: -0.82, cy: 0.27, halfW: 0.265, halfH: 0.18, flatBottom: 0.92, squareness: 3.0 },
          { z: -0.32, cy: 0.27, halfW: 0.275, halfH: 0.18, flatBottom: 0.92, squareness: 3.0 },
          { z: +0.20, cy: 0.30, halfW: 0.270, halfH: 0.20, flatBottom: 0.92, squareness: 3.0 },
        ],
        10
      ),
      // Slim 2026 contoured roll-hoop airbox & coke-bottle engine cover
      loftZ(
        [
          { z: +0.14, cy: 0.56, halfW: 0.215, halfH: 0.265, flatBottom: 0.90, squareness: 2.9 },
          { z: +0.34, cy: 0.55, halfW: 0.225, halfH: 0.265, flatBottom: 0.92, squareness: 2.7 },
          { z: +0.76, cy: 0.44, halfW: 0.168, halfH: 0.195, flatBottom: 0.88, squareness: 2.5 },
          { z: +1.28, cy: 0.35, halfW: 0.115, halfH: 0.142, flatBottom: 0.78, squareness: 2.3 },
          { z: +1.76, cy: 0.32, halfW: 0.080, halfH: 0.105, flatBottom: 0.62, squareness: 2.1 },
          { z: +2.06, cy: 0.32, halfW: 0.056, halfH: 0.075, flatBottom: 0.45, squareness: 2.0 },
        ],
        10
      ),
    ];

    for (const s of [-1, 1]) {
      // Cockpit coaming shoulder flanks
      bodyGeos.push(
        loftZ(
          [
            { z: -0.80, cx: s * 0.245, cy: 0.42, halfW: 0.044, halfH: 0.172, flatBottom: 0.9, squareness: 2.4 },
            { z: -0.32, cx: s * 0.255, cy: 0.42, halfW: 0.048, halfH: 0.176, flatBottom: 0.9, squareness: 2.4 },
            { z: +0.18, cx: s * 0.232, cy: 0.48, halfW: 0.056, halfH: 0.225, flatBottom: 0.9, squareness: 2.4 },
          ],
          8
        )
      );
      // Sleek 2026 undercut coke-bottle sidepods
      bodyGeos.push(
        loftZ(
          [
            { z: -0.78, cx: s * 0.34, cy: 0.42, halfW: 0.285, halfH: 0.125, flatBottom: 0.85, squareness: 4.2 },
            { z: -0.40, cx: s * 0.34, cy: 0.39, halfW: 0.30, halfH: 0.135, flatBottom: 0.88, squareness: 4.2 },
            { z: +0.12, cx: s * 0.27, cy: 0.34, halfW: 0.255, halfH: 0.128, flatBottom: 0.88, squareness: 3.8 },
            { z: +0.68, cx: s * 0.18, cy: 0.29, halfW: 0.195, halfH: 0.105, flatBottom: 0.82, squareness: 3.2 },
            { z: +1.18, cx: s * 0.11, cy: 0.26, halfW: 0.115, halfH: 0.082, flatBottom: 0.65, squareness: 2.5 },
            { z: +1.42, cx: s * 0.065, cy: 0.26, halfW: 0.068, halfH: 0.065, flatBottom: 0.55, squareness: 2.2 },
          ],
          10
        )
      );
      {
        const visor = new THREE.BoxGeometry(0.34, 0.018, 0.13);
        visor.rotateX(0.08);
        visor.rotateY(s * -0.10);
        visor.rotateZ(s * -0.05);
        visor.translate(s * 0.40, 0.514, -0.835);
        bodyGeos.push(visor);
      }
      // Rounded teardrop aero wing mirror pods
      bodyGeos.push(makeTeardropMirrorPod(s));
    }
    const bodyGeo = mergeSimpleGeometries(bodyGeos);

    // 2. Secondary painted livery accent (swept 0.96m rear wing + shark fin, stripes, FW flap)
    const secondaryGeo = mergeSimpleGeometries([
      makeSweptWing(0.96, 2.13, 0.25, 0.23, 0.0, 0.020, 0.036, 0.024, 0.72, 0, 6),
      makeSweptWing(0.94, 2.21, 0.15, 0.15, 0.0, 0.015, 0.022, 0.012, 0.85, 0.12, 6),
      makeTeardropRearEndplate(-1),
      makeTeardropRearEndplate(1),
      makeSharkFin(),
      // Swept front wing upper flap accent
      makeSweptWing(1.66, -2.18, 0.125, 0.105, 0.07, 0.013, 0.017, 0.0, 0.14, 0.10, 6),
      // Sleek tapered sidepod livery stripe following the downwash shoulder
      makeStrut(-0.63, 0.44, -0.58, -0.51, 0.34, 0.26, 0.018),
      makeStrut(+0.63, 0.44, -0.58, +0.51, 0.34, 0.26, 0.018),
      // T-Cam bar + front nose endplate edge trim
      makeBox(0.30, 0.024, 0.085, 0, 1.00, 0.28),
      makeFrontEndplate(-1),
      makeFrontEndplate(1),
    ]);

    // 3. Shared matte dark carbon (#1e232b): floor, diffuser, beam wing, swept FW, curved U-Halo, wishbones
    const haloCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.26, 0.70, +0.16),
      new THREE.Vector3(-0.34, 0.88, -0.10),
      new THREE.Vector3(-0.27, 0.90, -0.44),
      new THREE.Vector3(0.0, 0.90, -0.56),
      new THREE.Vector3(+0.27, 0.90, -0.44),
      new THREE.Vector3(+0.34, 0.88, -0.10),
      new THREE.Vector3(+0.26, 0.70, +0.16),
    ]);
    const haloHoopGeo = new THREE.TubeGeometry(haloCurve, 18, 0.014, 6, false);
    const haloPillarGeo = makeStrut(0, 0.52, -0.66, 0, 0.90, -0.56, 0.014);
    haloPillarGeo.scale(0.56, 1, 1);

    const carbonGeos: THREE.BufferGeometry[] = [
      makeFloorPlank(),
      // Lower rear gearbox / crash structure fairing anchoring rear wing solidly onto diffuser
      makeBox(0.22, 0.36, 0.58, 0, 0.44, 1.88),
      // Angled diffuser tunnel ramp + 4 vertical carbon strakes
      makeBox(0.96, 0.022, 0.46, 0, 0.17, 1.76, -0.34),
      makeBox(0.018, 0.16, 0.42, -0.44, 0.145, 1.78),
      makeBox(0.018, 0.16, 0.42, -0.16, 0.145, 1.78),
      makeBox(0.018, 0.16, 0.42, +0.16, 0.145, 1.78),
      makeBox(0.018, 0.16, 0.42, +0.44, 0.145, 1.78),
      // Swept 2026 1.76m front wing mainplane
      makeSweptWing(1.76, -2.23, 0.23, 0.20, 0.08, 0.017, 0.024, 0.018, 0.095, 0, 8),
      // Smooth curved U-shaped tubular Halo + slim pillar
      haloHoopGeo,
      haloPillarGeo,
      // Cockpit headrest/interior liner shadow + airbox intake + central exhaust
      makeBox(0.38, 0.16, 0.72, 0, 0.46, -0.22),
      makeBox(0.14, 0.12, 0.06, 0, 0.84, +0.13),
      makeStrut(0, 0.41, 1.88, 0, 0.42, 2.08, 0.048),
      // T-Cam stalk
      makeBox(0.032, 0.085, 0.10, 0, 0.96, 0.28),
    ];

    for (const s of [-1, 1]) {
      // Curved swan-neck rear wing pylons
      const swanCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.075, 0.50, +1.82),
        new THREE.Vector3(s * 0.075, 0.74, +1.88),
        new THREE.Vector3(s * 0.075, 0.80, +1.98),
        new THREE.Vector3(s * 0.075, 0.74, +2.04),
      ]);
      carbonGeos.push(new THREE.TubeGeometry(swanCurve, 8, 0.013, 5, false));
      // Angled cooling intakes + wake control bargeboards + mirror stalks
      carbonGeos.push(makeBox(0.32, 0.12, 0.04, s * 0.42, 0.47, -0.785, 0, s * -0.10));
      carbonGeos.push(makeBox(0.018, 0.36, 0.30, s * 0.62, 0.28, -0.98, 0, s * 0.14));
      carbonGeos.push(makeStrut(s * 0.27, 0.55, -0.52, s * 0.43, 0.57, -0.53, 0.008));
      // Nose front wing pylons
      carbonGeos.push(makeStrut(s * 0.075, 0.10, -2.32, s * 0.075, 0.22, -2.30, 0.008));
      // Angled exposed wishbones + pushrods + rear driveshafts
      carbonGeos.push(makeStrut(s * 0.16, 0.44, -1.80, s * 0.68, 0.45, -1.70, 0.010));
      carbonGeos.push(makeStrut(s * 0.20, 0.43, -1.42, s * 0.68, 0.45, -1.70, 0.010));
      carbonGeos.push(makeStrut(s * 0.15, 0.24, -1.82, s * 0.68, 0.27, -1.70, 0.010));
      carbonGeos.push(makeStrut(s * 0.18, 0.47, -1.56, s * 0.68, 0.27, -1.70, 0.009));
      carbonGeos.push(makeStrut(s * 0.17, 0.42, +1.46, s * 0.57, 0.45, +1.70, 0.010));
      carbonGeos.push(makeStrut(s * 0.16, 0.22, +1.46, s * 0.57, 0.26, +1.70, 0.010));
      carbonGeos.push(makeStrut(s * 0.14, 0.34, +1.68, s * 0.57, 0.35, +1.70, 0.010));
    }
    const carbonGeo = mergeSimpleGeometries(carbonGeos);

    // Smooth rounded toroidal 18-inch 2026 F1 tyres (unit width scaled per axle)
    const wheelGeo = makeRoundedUnitTyreGeo(0.355, 22);

    // Crisp thin Pirelli compound sidewall ring
    const ringGeo = new THREE.RingGeometry(0.250, 0.270, 24);
    ringGeo.rotateY(Math.PI / 2);

    const shadowGeo = new THREE.PlaneGeometry(2.35, 5.15);
    shadowGeo.rotateX(-Math.PI / 2);

    const ersGeo = new THREE.BoxGeometry(0.10, 0.12, 0.05);

    this.shadowTex = createAiShadowTexture();

    const bodyMat = new THREE.MeshPhongMaterial({ color: 0xffffff, specular: 0x4b5563, shininess: 46 });
    const secondaryMat = new THREE.MeshPhongMaterial({ color: 0xffffff, specular: 0x475569, shininess: 42 });
    const carbonMat = new THREE.MeshLambertMaterial({ color: 0x1b1f26 });
    const wheelMat = new THREE.MeshPhongMaterial({ color: 0x1f242c, specular: 0x334155, shininess: 18 });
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

    // Physical Aston Martin Vantage GT3 FIA Safety Car (Racing Green + Lime Essence + swan-neck GT3 wing!)
    this.safetyCarGroup = new THREE.Group();
    this.safetyCarGroup.visible = false;
    const scGreenMat = new THREE.MeshLambertMaterial({ color: 0x00594f });
    const scLimeMat = new THREE.MeshBasicMaterial({ color: 0xcedc00 });
    const scCarbonMat = new THREE.MeshLambertMaterial({ color: 0x14181f });
    const scGlassMat = new THREE.MeshLambertMaterial({ color: 0x0f172a });
    const scHeadlightMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc });
    const scTaillightMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
    const scTyreMat = new THREE.MeshLambertMaterial({ color: 0x18181b });
    const scRimMat = new THREE.MeshLambertMaterial({ color: 0x475569 });
    const scRoofTex = createSafetyCarRoofTexture();
    const scRoofMat = new THREE.MeshBasicMaterial({ map: scRoofTex });
    this.scBeaconLeftMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    this.scBeaconRightMat = new THREE.MeshBasicMaterial({ color: 0xa3e635 });

    const scAdd = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      this.geos.push(geo);
      this.safetyCarGroup.add(new THREE.Mesh(geo, mat));
    };
    const mkScBox = (w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (rx) g.rotateX(rx);
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      return g;
    };

    // Main widebody GT3 fuselage + sculpted Vantage hood + flared fenders
    scAdd(mkScBox(2.02, 0.46, 4.46, 0, 0.48, 0.0), scGreenMat);
    scAdd(mkScBox(1.82, 0.22, 1.56, 0, 0.72, -1.32, 0.14), scGreenMat);
    scAdd(mkScBox(1.94, 0.18, 1.02, 0, 0.76, 1.55, -0.05), scGreenMat);
    for (const s of [-1, 1]) {
      // Flared front & rear wheel-arch haunches
      scAdd(mkScBox(0.22, 0.34, 1.12, s * 0.96, 0.50, -1.32), scGreenMat);
      scAdd(mkScBox(0.26, 0.38, 1.24, s * 0.98, 0.52, 1.32), scGreenMat);
      // Lime Essence side skirt GT3 stripe
      scAdd(mkScBox(0.05, 0.06, 2.25, s * 1.02, 0.26, 0.0), scLimeMat);
      // Carbon side vent strake
      scAdd(mkScBox(0.06, 0.22, 0.55, s * 1.01, 0.52, -0.58), scCarbonMat);
      // Front aero canards
      scAdd(mkScBox(0.18, 0.03, 0.32, s * 0.98, 0.28, -2.02, 0.22, s * -0.18), scCarbonMat);
      // GT3 LED headlights
      scAdd(mkScBox(0.36, 0.09, 0.08, s * 0.66, 0.60, -2.23, 0.0, s * -0.12), scHeadlightMat);
      // Side mirrors
      scAdd(mkScBox(0.22, 0.09, 0.16, s * 0.92, 0.88, -0.54), scGreenMat);
      // Rear GT3 swan-neck wing pylons & endplates
      scAdd(mkScBox(0.05, 0.44, 0.28, s * 0.48, 0.98, 2.02, 0.18), scCarbonMat);
      scAdd(mkScBox(0.04, 0.30, 0.46, s * 0.98, 1.16, 2.18), scCarbonMat);
      scAdd(mkScBox(0.045, 0.06, 0.44, s * 0.99, 1.26, 2.18), scLimeMat);
    }

    // Fastback greenhouse cabin + roof stripe decal
    scAdd(mkScBox(1.48, 0.40, 1.98, 0, 0.95, 0.20), scGlassMat);
    scAdd(mkScBox(1.42, 0.06, 1.38, 0, 1.16, 0.24), scGreenMat);
    const scRoofDecal = new THREE.PlaneGeometry(1.22, 1.24);
    scRoofDecal.rotateX(-Math.PI / 2);
    scRoofDecal.translate(0, 1.198, 0.24);
    scAdd(scRoofDecal, scRoofMat);

    // Signature wide Aston Martin slatted grille + front splitter + lime lip
    scAdd(mkScBox(1.42, 0.24, 0.08, 0, 0.36, -2.24), scCarbonMat);
    scAdd(mkScBox(1.32, 0.03, 0.09, 0, 0.40, -2.245), scLimeMat);
    scAdd(mkScBox(2.08, 0.05, 0.56, 0, 0.16, -2.14), scCarbonMat);
    scAdd(mkScBox(2.06, 0.035, 0.08, 0, 0.175, -2.41), scLimeMat);

    // Rear full-width Vantage LED taillight bar + carbon diffuser + lime strakes
    scAdd(mkScBox(1.76, 0.075, 0.08, 0, 0.68, 2.24), scTaillightMat);
    scAdd(mkScBox(1.88, 0.18, 0.34, 0, 0.22, 2.16), scCarbonMat);
    for (const fx of [-0.55, -0.18, 0.18, 0.55]) {
      scAdd(mkScBox(0.035, 0.14, 0.30, fx, 0.20, 2.22), scLimeMat);
    }

    // Tall swan-neck GT3 rear wing mainplane + lime trim
    scAdd(mkScBox(1.96, 0.055, 0.36, 0, 1.18, 2.18, -0.14), scCarbonMat);
    scAdd(mkScBox(1.94, 0.025, 0.06, 0, 1.22, 2.34, -0.14), scLimeMat);

    // Dual-LED FIA roof safety lightbar
    scAdd(mkScBox(1.12, 0.08, 0.24, 0, 1.22, 0.12), scCarbonMat);
    scAdd(mkScBox(0.46, 0.095, 0.22, -0.28, 1.255, 0.12), this.scBeaconLeftMat);
    scAdd(mkScBox(0.46, 0.095, 0.22, 0.28, 1.255, 0.12), this.scBeaconRightMat);

    // Grounded soft contact shadow
    const scShadowGeo = new THREE.PlaneGeometry(2.7, 5.2);
    scShadowGeo.rotateX(-Math.PI / 2);
    scShadowGeo.translate(0, 0.03, 0);
    scAdd(scShadowGeo, shadowMat);

    // 4 rotating GT3 tyres & rims with lime brake-caliper accents
    const scWheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.30, 12);
    scWheelGeo.rotateZ(Math.PI / 2);
    const scRimGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.32, 8);
    scRimGeo.rotateZ(Math.PI / 2);
    this.geos.push(scWheelGeo, scRimGeo);
    for (const [wx, wz] of [[-0.96, -1.32], [0.96, -1.32], [-0.98, 1.32], [0.98, 1.32]] as const) {
      const wMesh = new THREE.Mesh(scWheelGeo, scTyreMat);
      wMesh.position.set(wx, 0.34, wz);
      wMesh.add(new THREE.Mesh(scRimGeo, scRimMat));
      this.scWheels.push(wMesh);
      this.safetyCarGroup.add(wMesh);
    }

    this.mats.push(
      scGreenMat, scLimeMat, scCarbonMat, scGlassMat,
      scHeadlightMat, scTaillightMat, scTyreMat, scRimMat,
      scRoofMat, this.scBeaconLeftMat, this.scBeaconRightMat
    );
    this.group.add(this.safetyCarGroup);

    // Physical FIA Trackside Recovery Flatbed Tow Truck (hauls retired/broken-down cars away!)
    this.recoveryTruckGroup = new THREE.Group();
    this.recoveryTruckGroup.visible = false;
    const rtCabMat = new THREE.MeshLambertMaterial({ color: 0xf59e0b });
    const rtBedMat = new THREE.MeshLambertMaterial({ color: 0x334155 });
    const rtGlassMat = new THREE.MeshLambertMaterial({ color: 0x0f172a });
    const rtWheelMat = new THREE.MeshLambertMaterial({ color: 0x18181b });
    this.recoveryBeaconMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });

    const rtCab = new THREE.BoxGeometry(2.25, 1.55, 1.95);
    rtCab.translate(0, 1.32, -2.55);
    const rtWindshield = new THREE.BoxGeometry(2.02, 0.72, 0.08);
    rtWindshield.translate(0, 1.56, -3.53);
    const rtChassis = new THREE.BoxGeometry(2.30, 0.38, 7.6);
    rtChassis.translate(0, 0.56, 0.15);
    const rtRamp = new THREE.BoxGeometry(2.22, 0.16, 1.55);
    rtRamp.rotateX(0.32);
    rtRamp.translate(0, 0.48, 4.35);
    const rtMast = new THREE.BoxGeometry(0.18, 1.25, 0.18);
    rtMast.translate(0, 1.38, -1.42);
    const rtBeacon = new THREE.BoxGeometry(1.45, 0.16, 0.28);
    rtBeacon.translate(0, 2.20, -2.55);
    const rtWheelGeo = new THREE.CylinderGeometry(0.46, 0.46, 0.36, 10);
    rtWheelGeo.rotateZ(Math.PI / 2);

    this.geos.push(rtCab, rtWindshield, rtChassis, rtRamp, rtMast, rtBeacon, rtWheelGeo);
    this.mats.push(rtCabMat, rtGlassMat, rtBedMat, rtWheelMat, this.recoveryBeaconMat);
    this.recoveryTruckGroup.add(
      new THREE.Mesh(rtCab, rtCabMat),
      new THREE.Mesh(rtWindshield, rtGlassMat),
      new THREE.Mesh(rtChassis, rtBedMat),
      new THREE.Mesh(rtRamp, rtBedMat),
      new THREE.Mesh(rtMast, rtCabMat),
      new THREE.Mesh(rtBeacon, this.recoveryBeaconMat)
    );
    for (const [wx, wz] of [[-1.08, -2.4], [1.08, -2.4], [-1.08, 2.1], [1.08, 2.1]] as const) {
      const wMesh = new THREE.Mesh(rtWheelGeo, rtWheelMat);
      wMesh.position.set(wx, 0.46, wz);
      this.recoveryTruckGroup.add(wMesh);
    }
    this.group.add(this.recoveryTruckGroup);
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
    this.chassisMat.copy(this.dummy.matrix);
    this.bodyMesh.setMatrixAt(index, this.chassisMat);
    this.secondaryMesh.setMatrixAt(index, this.chassisMat);
    this.carbonMesh.setMatrixAt(index, this.chassisMat);

    // Grounded contact shadow in full chassis plane (follows hills & banking!)
    this.wheelDummy.position.set(0, 0.025, 0);
    this.wheelDummy.rotation.set(0, 0, 0);
    this.wheelDummy.scale.set(1, 1, 1);
    this.wheelDummy.updateMatrix();
    this.finalMat.multiplyMatrices(this.chassisMat, this.wheelDummy.matrix);
    this.shadowMesh.setMatrixAt(index, this.finalMat);

    // Rear ERS status beacon locked to rear crash structure
    this.wheelDummy.position.set(0, 0.34, 2.04);
    this.wheelDummy.rotation.set(0, 0, 0);
    this.wheelDummy.scale.set(1, 1, 1);
    this.wheelDummy.updateMatrix();
    this.finalMat.multiplyMatrices(this.chassisMat, this.wheelDummy.matrix);
    this.ersMesh.setMatrixAt(index, this.finalMat);
    this.tmpColor.setHex(pose.ersColorHex);
    this.ersMesh.setColorAt(index, this.tmpColor);

    // All 4 wheels + Pirelli sidewall rings rigidly anchored to tilted/banked suspension axles!
    this.tmpColor.setHex(pose.compoundColorHex);
    for (let w = 0; w < 4; w++) {
      const wo = this.wheelOffsets[w];
      const lx = wo[0];
      const ly = wo[1];
      const lz = wo[2];
      const localSteer = wo[4] === 1 ? pose.steerAngle : 0;

      this.wheelDummy.position.set(lx, ly, lz);
      this.wheelDummy.rotation.set(pose.wheelSpin, localSteer, 0, 'YXZ');
      this.wheelDummy.scale.set(wo[3], 1, 1);
      this.wheelDummy.updateMatrix();
      this.finalMat.multiplyMatrices(this.chassisMat, this.wheelDummy.matrix);
      this.wheelMesh.setMatrixAt(index * 4 + w, this.finalMat);

      const sideSign = lx < 0 ? -1 : 1;
      const rOff = (wo[3] * 0.5 + 0.008) * sideSign;
      this.wheelDummy.position.set(lx + rOff, ly, lz);
      this.wheelDummy.rotation.set(0, localSteer, 0, 'YXZ');
      this.wheelDummy.scale.set(1, 1, 1);
      this.wheelDummy.updateMatrix();
      this.finalMat.multiplyMatrices(this.chassisMat, this.wheelDummy.matrix);
      this.ringMesh.setMatrixAt(index * 4 + w, this.finalMat);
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

  public updateSafetyCar(
    visible: boolean,
    x: number,
    y: number,
    z: number,
    yaw: number,
    pitch: number,
    roll: number,
    wheelSpin: number,
    lightsOn: boolean,
    nowMs: number
  ): void {
    this.safetyCarGroup.visible = visible;
    if (!visible) return;
    this.safetyCarGroup.position.set(x, y, z);
    this.safetyCarGroup.rotation.set(pitch, yaw, roll, 'YXZ');
    for (let i = 0; i < this.scWheels.length; i++) {
      this.scWheels[i].rotation.x = wheelSpin;
    }
    if (lightsOn) {
      const alt = Math.floor(nowMs / 210) % 2 === 0;
      this.scBeaconLeftMat.color.setHex(alt ? 0xf59e0b : 0xa3e635);
      this.scBeaconRightMat.color.setHex(alt ? 0xa3e635 : 0xf59e0b);
    } else {
      // Lights out -> SC IN THIS LAP
      this.scBeaconLeftMat.color.setHex(0x1e293b);
      this.scBeaconRightMat.color.setHex(0x1e293b);
    }
  }

  public updateRecoveryTruck(visible: boolean, x: number, y: number, z: number, yaw: number, nowMs: number): void {
    this.recoveryTruckGroup.visible = visible;
    if (!visible) return;
    this.recoveryTruckGroup.position.set(x, y, z);
    this.recoveryTruckGroup.rotation.set(0, yaw, 0);
    this.recoveryBeaconMat.color.setHex((Math.floor(nowMs / 180) % 2) === 0 ? 0xfbbf24 : 0xd97706);
  }

  public dispose(): void {
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    this.shadowTex.dispose();
  }
}

function createSafetyCarRoofTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#00594f';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#cedc00';
  ctx.fillRect(0, 0, 22, 256);
  ctx.fillRect(234, 0, 22, 256);
  ctx.fillRect(120, 0, 16, 256);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 28px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('SAFETY', 128, 178);
  ctx.fillText('CAR', 128, 210);
  const tex = new THREE.CanvasTexture(c);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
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
