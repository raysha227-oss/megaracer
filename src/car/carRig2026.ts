import * as THREE from 'three';

export type TyreCompound = 'SOFT' | 'MEDIUM' | 'HARD' | 'INTER' | 'WET';
export type ErsVisualState = 'HARVEST' | 'BALANCED' | 'DEPLOY' | 'BRAKE_WET';
export type HaloMode = 'solid' | 'translucent' | 'hidden';

export interface CarLiveryConfig {
  primary: string;
  secondary: string;
  accent: string;
  helmetColor?: string;
}

export interface CarTelemetrySnapshot {
  speedMs: number;
  gear: number; // 0 = N, 1..8
  rpmNorm: number; // 0..1 for 15-LED shift strip
  steerInput: number; // -1 (left) .. +1 (right)
  wheelAngleDeg: number; // clamped -180..+180
  corneringAero: boolean; // false = flat X-mode straight, true = Z-mode corner
  ersCharge: number; // 0..100
  ersState: ErsVisualState;
  deltaSec: number | null;
  compound: TyreCompound;
  warningText?: string | null;
  // Rotary knob indices driven by N, -/=, B, T
  tyreIndex: number;
  ersModeIndex: number;
  brakeBiasIndex: number;
  tcLevelIndex: number;
  // Visual damage cues (0..1)
  frontWingDamageL?: number;
  frontWingDamageR?: number;
  rearWingDamage?: number;
  sidepodDamageL?: number;
  sidepodDamageR?: number;
  braking?: boolean;
  drsActive?: boolean;
}

export interface CarRigOptions {
  livery?: CarLiveryConfig;
  clayMode?: boolean;
  haloMode?: HaloMode;
  debugCam?: boolean;
  enable3DMirror?: boolean;
}

export interface RigAssertionReport {
  wheelClearOfFloorAndSidepods: boolean;
  frontWingClearsFrontTyre: boolean;
  steeringWheelTopScreenY: number;
  steeringWheelInRange: boolean;
  haloPillarScreenWidth: number;
  haloPillarThinEnough: boolean;
  allPassed: boolean;
}

const UP = new THREE.Vector3(0, 1, 0);

const COMPOUND_HEX: Record<TyreCompound, number> = {
  SOFT: 0xef4444,
  MEDIUM: 0xfacc15,
  HARD: 0xf8fafc,
  INTER: 0x22c55e,
  WET: 0x3b82f6,
};

const DEFAULT_LIVERY: CarLiveryConfig = {
  primary: '#dc2626',
  secondary: '#17191f',
  accent: '#facc15',
  helmetColor: '#f59e0b',
};

const DEBUG_TILE_LABELS = [
  'SIDE ORTHO',
  'TOP ORTHO',
  'FRONT ORTHO',
  'T-CAM',
  'COCKPIT CAM',
  'FOLLOW CAM',
] as const;

export interface LoftStation {
  z: number;
  cy: number;
  halfW: number;
  halfH: number;
  cx?: number;
  flatBottom?: number; // 0 = pure ellipse, 1 = flat floor bottom
  squareness?: number; // 2 = ellipse, 3.2+ = rounded box
}

/**
 * Connects two exact 3D endpoints with a cylinder (zero error-prone Euler angles).
 */
export function addStrut(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  mat: THREE.Material,
  parent: THREE.Object3D,
  name = 'strut'
): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(radius, radius, Math.max(len, 0.001), 8);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  if (len > 1e-6) {
    dir.normalize();
    mesh.quaternion.setFromUnitVectors(UP, dir);
  }
  parent.add(mesh);
  return mesh;
}

/**
 * Lightweight 3-light rig so sculpted curves show specular highlights without shadow maps.
 */
export function createF1LightingRig(scene: THREE.Scene): THREE.Group {
  const rig = new THREE.Group();
  rig.name = 'f1LightingRig';
  const hemi = new THREE.HemisphereLight(0xdbeafe, 0x475569, 1.05);
  const sun = new THREE.DirectionalLight(0xfff7ed, 1.35);
  sun.position.set(18, 28, -14);
  const rim = new THREE.DirectionalLight(0xbfdbfe, 0.55);
  rim.position.set(-16, 12, 20);
  rig.add(hemi, sun, rim);
  scene.add(rig);
  return rig;
}

/**
 * Smooth lofted cross-sections along Z (sorted front -Z to rear +Z) with outward normals.
 */
function createLoftedZ(stations: LoftStation[], ringSegs = 16): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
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
      uvs.push(j / ringSegs, i / Math.max(1, stations.length - 1));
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
      // Verified outward winding: d/dj x d/di points away from loft axis
      indices.push(a, d, b, d, c, b);
    }
  }

  // Front cap (facing -Z)
  const frontCenterIdx = positions.length / 3;
  const f = stations[0];
  positions.push(f.cx ?? 0, f.cy, f.z);
  uvs.push(0.5, 0);
  for (let j = 0; j < ringSegs; j++) {
    const jn = (j + 1) % ringSegs;
    indices.push(frontCenterIdx, jn, j);
  }

  // Rear cap (facing +Z)
  const rearCenterIdx = positions.length / 3;
  const r = stations[stations.length - 1];
  const lastRow = (stations.length - 1) * ringSegs;
  positions.push(r.cx ?? 0, r.cy, r.z);
  uvs.push(0.5, 1);
  for (let j = 0; j < ringSegs; j++) {
    const jn = (j + 1) % ringSegs;
    indices.push(rearCenterIdx, lastRow + j, lastRow + jn);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Swept cambered airfoil wing lofted along X with outward normals.
 */
function createSweptAirfoil(
  span: number,
  rootTrailingZ: number,
  rootChord: number,
  tipChord: number,
  sweepBackAtTip: number,
  thickness: number,
  camber: number,
  spoonDropAtCenter = 0,
  segsX = 12
): THREE.BufferGeometry {
  // Normalized airfoil loop in (uZ: 0=leading..1=trailing, uY: thickness/camber), CCW in (Z, Y)
  const loop: Array<[number, number]> = [
    [1.0, 0.0],
    [0.72, 0.55],
    [0.36, 0.95],
    [0.10, 0.72],
    [0.0, 0.0],
    [0.12, -0.35],
    [0.42, -0.25],
    [0.75, -0.10],
  ];
  const ringSegs = loop.length;
  const halfSpan = span * 0.5;
  const positions: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segsX; i++) {
    const t = i / segsX;
    const x = -halfSpan + t * span;
    const absNorm = Math.abs(x) / halfSpan; // 0 at center, 1 at tip
    const chord = THREE.MathUtils.lerp(rootChord, tipChord, absNorm);
    const trailingZ = rootTrailingZ + absNorm * sweepBackAtTip;
    const leadingZ = trailingZ - chord;
    const yDip = -spoonDropAtCenter * (1 - absNorm * absNorm);

    for (let j = 0; j < ringSegs; j++) {
      const [uz, uy] = loop[j];
      const z = leadingZ + uz * chord;
      const camberCurve = Math.sin(uz * Math.PI) * camber;
      const y = yDip + uy * thickness + camberCurve;
      positions.push(x, y, z);
    }
  }

  for (let i = 0; i < segsX; i++) {
    const rowA = i * ringSegs;
    const rowB = (i + 1) * ringSegs;
    for (let j = 0; j < ringSegs; j++) {
      const jn = (j + 1) % ringSegs;
      indices.push(rowA + j, rowB + j, rowB + jn, rowA + j, rowB + jn, rowA + jn);
    }
  }

  // Left (-X) & right (+X) caps
  const leftCapIdx = positions.length / 3;
  positions.push(-halfSpan, 0, rootTrailingZ + sweepBackAtTip - tipChord * 0.5);
  for (let j = 0; j < ringSegs; j++) {
    indices.push(leftCapIdx, (j + 1) % ringSegs, j);
  }

  const rightCapIdx = positions.length / 3;
  const lastRow = segsX * ringSegs;
  positions.push(halfSpan, 0, rootTrailingZ + sweepBackAtTip - tipChord * 0.5);
  for (let j = 0; j < ringSegs; j++) {
    indices.push(rightCapIdx, lastRow + j, lastRow + ((j + 1) % ringSegs));
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Rounded toroidal 18-inch F1 tyre built with LatheGeometry instead of flat cylinder cans.
 */
function createRoundedTyreGeometry(outerR: number, width: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const innerR = outerR * 0.62;
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(innerR, -hw * 0.88),
    new THREE.Vector2(outerR * 0.78, -hw * 0.99),
    new THREE.Vector2(outerR * 0.93, -hw * 0.98),
    new THREE.Vector2(outerR * 0.99, -hw * 0.80),
    new THREE.Vector2(outerR, -hw * 0.45),
    new THREE.Vector2(outerR, hw * 0.45),
    new THREE.Vector2(outerR * 0.99, hw * 0.80),
    new THREE.Vector2(outerR * 0.93, hw * 0.98),
    new THREE.Vector2(outerR * 0.78, hw * 0.99),
    new THREE.Vector2(innerR, hw * 0.88),
    new THREE.Vector2(innerR, -hw * 0.88),
  ];
  const geo = new THREE.LatheGeometry(pts, 24);
  geo.rotateZ(Math.PI / 2); // Align rotational axis with world X
  return geo;
}


function createLiveryTexture(primary: string, secondary: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  // Note: loftZ wraps u=0.0 (+X right), u=0.25 (+Y top spine), u=0.5 (-X left), u=0.75 (-Y bottom)
  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, 256, 256);

  // Smooth satin-clearcoat highlight along upper crest & subtle darkening down lower flanks
  const sheen = ctx.createLinearGradient(0, 0, 256, 0);
  sheen.addColorStop(0.0, 'rgba(15, 23, 42, 0.10)');
  sheen.addColorStop(0.18, 'rgba(255, 255, 255, 0.14)');
  sheen.addColorStop(0.25, 'rgba(255, 255, 255, 0.22)');
  sheen.addColorStop(0.32, 'rgba(255, 255, 255, 0.14)');
  sheen.addColorStop(0.50, 'rgba(15, 23, 42, 0.10)');
  sheen.addColorStop(0.75, 'rgba(0, 0, 0, 0.32)');
  sheen.addColorStop(1.0, 'rgba(15, 23, 42, 0.10)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, 256, 256);

  // Exposed dark carbon lower floor undercut along underside (u=0.62..0.88)
  ctx.fillStyle = '#141820';
  ctx.fillRect(154, 0, 76, 256);

  // Single refined longitudinal team accent band (NO noisy repeating candy-cane stripes!)
  ctx.fillStyle = secondary;
  ctx.fillRect(60, 0, 8, 256);

  // Ultra-subtle carbon body panel shut-lines
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, 92); ctx.lineTo(256, 92); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, 174); ctx.lineTo(256, 174); ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

function createWheelCoverTexture(accentHex: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const cx = 64, cy = 64;
  ctx.fillStyle = '#181c23';
  ctx.fillRect(0, 0, 128, 128);
  // Dark machined dish rim
  const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, 60);
  grad.addColorStop(0.0, '#0f172a');
  grad.addColorStop(0.32, '#334155');
  grad.addColorStop(0.68, '#1e242e');
  grad.addColorStop(0.92, '#475569');
  grad.addColorStop(1.0, '#0f172a');
  ctx.fillStyle = grad;
  ctx.beginPath(); ctx.arc(cx, cy, 62, 0, Math.PI * 2); ctx.fill();
  // Subtle aero-cover cooling vanes / spokes
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
  ctx.lineWidth = 2.5;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 16, cy + Math.sin(a) * 16);
    ctx.lineTo(cx + Math.cos(a) * 52, cy + Math.sin(a) * 52);
    ctx.stroke();
  }
  // Crisp thin outer rim lip accent
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(cx, cy, 55, 0, Math.PI * 2); ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

function createCarbonTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#181b21';
  ctx.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 8) {
    for (let x = 0; x < 64; x += 8) {
      ctx.fillStyle = ((x + y) / 8) % 2 === 0 ? '#232830' : '#15181d';
      ctx.fillRect(x, y, 4, 4);
      ctx.fillRect(x + 4, y + 4, 4, 4);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

function createHelmetTexture(primary: string, secondary: string, accent: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, 256, 128);
  // Crown racing stripe & diagonal speed chevrons
  ctx.fillStyle = secondary;
  ctx.fillRect(0, 0, 256, 28);
  ctx.beginPath();
  ctx.moveTo(40, 28); ctx.lineTo(118, 28); ctx.lineTo(92, 128); ctx.lineTo(18, 128); ctx.closePath();
  ctx.fill();
  ctx.fillStyle = accent;
  ctx.fillRect(0, 26, 256, 6);
  ctx.fillRect(0, 92, 256, 5);
  // Top aero vent dots
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  for (const x of [96, 128, 160]) {
    ctx.beginPath(); ctx.arc(x, 16, 4.5, 0, Math.PI * 2); ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

function createHaloTexture(primary: string, secondary: string, accent: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, 256, 64);
  // Clean sponsor/accent center band & dark lower inner edge
  ctx.fillStyle = secondary;
  ctx.fillRect(88, 0, 80, 64);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 48, 256, 8);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
  ctx.fillRect(0, 56, 256, 8);
  // Crisp minimal white sponsor dash marks along top hoop
  ctx.fillStyle = 'rgba(248, 250, 252, 0.85)';
  for (const x of [24, 52, 108, 134, 186, 214]) {
    ctx.fillRect(x, 22, 16, 5);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 128, 14, 64, 128, 118);
  grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.65)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.30)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.00)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function floorHalfWidthAtZ(z: number): number {
  if (z <= 1.05) return 0.72;
  if (z >= 1.30) return 0.49;
  const u = (z - 1.05) / (1.30 - 1.05);
  return 0.72 + (0.49 - 0.72) * u;
}

export class CarRig2026 {
  public readonly root = new THREE.Group();
  public readonly cockpitSubRig = new THREE.Group();
  public readonly helmetMesh: THREE.Mesh;
  public readonly rearMirrorCam = new THREE.PerspectiveCamera(42, 256 / 96, 0.2, 600);
  public readonly rearMirrorRenderTarget: THREE.WebGLRenderTarget | null;

  public haloMode: HaloMode = 'solid';
  public clayMode = false;
  public debugCam = false;

  // Dynamic pivots
  private readonly frontSteerPivots: [THREE.Group, THREE.Group];
  private readonly frontSpinPivots: [THREE.Group, THREE.Group];
  private readonly rearSpinPivots: [THREE.Group, THREE.Group];
  private readonly activeFrontWingPivot = new THREE.Group();
  private readonly activeRearWingPivot = new THREE.Group();
  private readonly wheelTiltGroup = new THREE.Group();
  private readonly wheelSpinGroup = new THREE.Group();
  private readonly rotaryKnobPivots: THREE.Group[] = [];

  // Meshes & materials
  private readonly haloPillarMesh: THREE.Mesh;
  private readonly frontTyreMeshes: THREE.Mesh[] = [];
  private readonly rearTyreMeshes: THREE.Mesh[] = [];
  private readonly sidepodMeshes: THREE.Mesh[] = [];
  private readonly frontWingMainMesh: THREE.Mesh;
  private readonly contactShadowMesh: THREE.Mesh;
  private readonly compoundMaterials: THREE.MeshBasicMaterial[] = [];
  private readonly ersStripMat: THREE.MeshBasicMaterial;
  private readonly rainLightMat: THREE.MeshBasicMaterial;
  private readonly shiftLedMats: THREE.MeshBasicMaterial[] = [];
  private readonly originalMaterials = new Map<THREE.Mesh, THREE.Material>();
  private readonly haloPillarMat: THREE.MeshLambertMaterial;
  private readonly clayMat = new THREE.MeshLambertMaterial({ color: 0xb8bec6 });
  private readonly clayEdgeMat = new THREE.LineBasicMaterial({ color: 0x262b33 });

  // Steering wheel LCD (15 Hz canvas, 2 Hz delta text)
  private readonly lcdCanvas: HTMLCanvasElement;
  private readonly lcdCtx: CanvasRenderingContext2D;
  private readonly lcdTexture: THREE.CanvasTexture;
  private readonly mirrorRtL: THREE.WebGLRenderTarget;
  private readonly mirrorRtR: THREE.WebGLRenderTarget;
  private readonly mirrorCamL: THREE.PerspectiveCamera;
  private readonly mirrorCamR: THREE.PerspectiveCamera;
  private mirrorGlassL: THREE.Mesh | null = null;
  private mirrorGlassR: THREE.Mesh | null = null;
  private lcdTimer = 0;
  private deltaTimer = 0;
  private cachedDeltaText = '--.--';
  private lastLcdKey = '';
  private clayEdgesBuilt = false;
  private activeCompound: TyreCompound = 'SOFT';
  private readonly knobAngles = [0, 0, 0, 0];

  // Diagnostic cameras (?debugCam=1)
  private readonly debugSideCam = new THREE.OrthographicCamera(-3.0, 3.0, 1.5, -1.5, 0.1, 30);
  private readonly debugTopCam = new THREE.OrthographicCamera(-3.0, 3.0, 1.8, -1.8, 0.1, 30);
  private readonly debugFrontCam = new THREE.OrthographicCamera(-1.5, 1.5, 1.2, -0.4, 0.1, 30);
  private readonly debugTCam = new THREE.PerspectiveCamera(53, 16 / 9, 0.05, 500);
  private readonly debugCockpitCam = new THREE.PerspectiveCamera(55, 16 / 9, 0.05, 500);
  private readonly debugFollowCam = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 500);
  private readonly projVecA = new THREE.Vector3();
  private readonly projVecB = new THREE.Vector3();

  private readonly createdGeos: THREE.BufferGeometry[] = [];
  private readonly createdMats: THREE.Material[] = [];
  private readonly createdTextures: THREE.CanvasTexture[] = [];
  private readonly contactShadowTex: THREE.CanvasTexture;
  private readonly carbonTex: THREE.CanvasTexture;
  private readonly liveryTex: THREE.CanvasTexture;
  private tCamPodGroup = new THREE.Group();

  constructor(options: CarRigOptions = {}) {
    const livery = options.livery ?? DEFAULT_LIVERY;
    this.haloMode = options.haloMode ?? 'hidden';
    this.debugCam =
      options.debugCam ??
      (typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('debugCam') === '1');
    this.clayMode = options.clayMode ?? this.debugCam;

    this.root.name = 'carGroup2026';
    this.carbonTex = createCarbonTexture();
    this.liveryTex = createLiveryTexture(livery.primary, livery.secondary);

    // Crisp clearcoat gloss on the single player car only (world + 21 AI cars stay lightweight Lambert!)
    const bodyMat = this.trackMat(
      new THREE.MeshPhongMaterial({ map: this.liveryTex, color: 0xffffff, specular: 0x5c6978, shininess: 52 })
    );
    // Clean solid clearcoat paint for sidepods so stripes NEVER repeat sideways across pods!
    const sidepodBodyMat = this.trackMat(
      new THREE.MeshPhongMaterial({ color: livery.primary, specular: 0x64748b, shininess: 54 })
    );
    const accentMat = this.trackMat(
      new THREE.MeshPhongMaterial({ color: livery.accent, specular: 0x475569, shininess: 42 })
    );
    const secondaryMat = this.trackMat(
      new THREE.MeshPhongMaterial({ color: livery.secondary, specular: 0x526070, shininess: 48 })
    );
    const carbonMat = this.trackMat(
      new THREE.MeshLambertMaterial({ map: this.carbonTex, color: 0x9aa3b2 })
    );
    const rubberMat = this.trackMat(
      new THREE.MeshPhongMaterial({ color: 0x1e222a, specular: 0x3b4250, shininess: 22 })
    );
    const wheelCoverTex = createWheelCoverTexture(livery.accent);
    this.createdTextures.push(wheelCoverTex);
    const rimMat = this.trackMat(
      new THREE.MeshPhongMaterial({ map: wheelCoverTex, color: 0xffffff, specular: 0x94a3b8, shininess: 68 })
    );
    const nutMat = this.trackMat(
      new THREE.MeshPhongMaterial({ color: 0xe5e7eb, specular: 0xffffff, shininess: 85 })
    );
    const intakeVoidMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x090b0f }));
    const exhaustMat = this.trackMat(
      new THREE.MeshLambertMaterial({ color: 0x52525b })
    );
    const helmetTex = createHelmetTexture(livery.helmetColor ?? livery.primary, livery.secondary, livery.accent);
    this.createdTextures.push(helmetTex);
    const helmetMat = this.trackMat(
      new THREE.MeshPhongMaterial({ map: helmetTex, color: 0xffffff, specular: 0xcbd5e1, shininess: 78 })
    );
    const haloTex = createHaloTexture(livery.primary, livery.secondary, livery.accent);
    this.createdTextures.push(haloTex);
    const haloLiveryMat = this.trackMat(
      new THREE.MeshPhongMaterial({ map: haloTex, color: 0xffffff, specular: 0x94a3b8, shininess: 64 })
    );
    const visorMat = this.trackMat(
      new THREE.MeshPhongMaterial({ color: 0x0f172a, specular: 0x38bdf8, shininess: 96 })
    );
    // Match Halo center pillar directly to matte carbon hoop (eliminates floating cyan seam!)
    this.haloPillarMat = this.trackMat(
      new THREE.MeshLambertMaterial({ color: 0x1c2129 })
    );

    this.ersStripMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
    this.rainLightMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x7f1d1d }));

    // --- 1. ROUNDED 18-INCH 2026 WHEELS (narrower 0.27m F / 0.33m R + crisp Pirelli stripe) ---
    const frontTyreGeo = this.trackGeo(createRoundedTyreGeometry(0.355, 0.28));
    const rearTyreGeo = this.trackGeo(createRoundedTyreGeometry(0.355, 0.375));
    const compoundRingGeo = this.trackGeo(new THREE.RingGeometry(0.252, 0.272, 24));
    const rimCoverGeo = this.trackGeo(new THREE.CylinderGeometry(0.224, 0.224, 0.02, 16));
    rimCoverGeo.rotateZ(Math.PI / 2);
    const nutGeo = this.trackGeo(new THREE.CylinderGeometry(0.036, 0.044, 0.05, 8));
    nutGeo.rotateZ(Math.PI / 2);
    const spokeGeo = this.trackGeo(new THREE.BoxGeometry(0.012, 0.40, 0.022));
    const brakeDuctGeo = this.trackGeo(new THREE.CylinderGeometry(0.18, 0.18, 0.055, 10));
    brakeDuctGeo.rotateZ(Math.PI / 2);

    const buildWheel = (
      x: number,
      z: number,
      isFront: boolean
    ): { steerPivot: THREE.Group; spinPivot: THREE.Group; tyreMesh: THREE.Mesh } => {
      const steerPivot = new THREE.Group();
      steerPivot.position.set(x, 0.355, z);
      const sideSign = Math.sign(x);
      const halfW = isFront ? 0.14 : 0.1875;

      // Non-spinning inner carbon brake duct & upright ("cake tin")
      const duct = new THREE.Mesh(brakeDuctGeo, carbonMat);
      duct.position.x = -sideSign * (halfW - 0.015);
      duct.name = `${isFront ? 'front' : 'rear'}BrakeDuct_${sideSign < 0 ? 'L' : 'R'}`;
      steerPivot.add(duct);

      // 2026 front over-wheel aero wake deflector eyebrow (visible in T-Cam & Cockpit!)
      if (isFront) {
        const browCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(-sideSign * (halfW + 0.025), 0.24, -0.34),
          new THREE.Vector3(-sideSign * (halfW + 0.018), 0.39, -0.14),
          new THREE.Vector3(-sideSign * (halfW + 0.018), 0.405, +0.06),
          new THREE.Vector3(-sideSign * (halfW + 0.025), 0.30, +0.26),
        ]);
        const brow = new THREE.Mesh(
          this.trackGeo(new THREE.TubeGeometry(browCurve, 12, 0.016, 6, false)),
          carbonMat
        );
        brow.scale.set(0.55, 1.0, 1.0);
        brow.name = `frontWakeBrow_${sideSign < 0 ? 'L' : 'R'}`;
        steerPivot.add(brow);
      }

      const spinPivot = new THREE.Group();
      steerPivot.add(spinPivot);

      const tyreMesh = new THREE.Mesh(isFront ? frontTyreGeo : rearTyreGeo, rubberMat);
      tyreMesh.name = `${isFront ? 'front' : 'rear'}Tyre_${sideSign < 0 ? 'L' : 'R'}`;
      spinPivot.add(tyreMesh);

      // Outer sidewall compound stripe at exact edge
      const ringMat = this.trackMat(
        new THREE.MeshBasicMaterial({ color: COMPOUND_HEX[this.activeCompound], side: THREE.DoubleSide })
      );
      this.compoundMaterials.push(ringMat);
      const ring = new THREE.Mesh(compoundRingGeo, ringMat);
      ring.position.x = sideSign * (halfW - 0.001);
      ring.rotation.y = sideSign > 0 ? Math.PI / 2 : -Math.PI / 2;
      spinPivot.add(ring);

      // Aero wheel cover disc + center-lock nut + rotating reference spokes
      const cover = new THREE.Mesh(rimCoverGeo, rimMat);
      cover.position.x = sideSign * (halfW - 0.018);
      spinPivot.add(cover);

      const nut = new THREE.Mesh(nutGeo, nutMat);
      nut.position.x = sideSign * (halfW - 0.006);
      spinPivot.add(nut);

      const spokeA = new THREE.Mesh(spokeGeo, accentMat);
      spokeA.position.x = sideSign * (halfW - 0.005);
      spinPivot.add(spokeA);

      this.root.add(steerPivot);
      return { steerPivot, spinPivot, tyreMesh };
    };

    // Exact 2026 FIA exterior width 1900 mm (±0.95 m) & wheelbase 3400 mm (±1.70 m)
    const fl = buildWheel(-0.81, -1.70, true);
    const fr = buildWheel(+0.81, -1.70, true);
    const rl = buildWheel(-0.7625, +1.70, false);
    const rr = buildWheel(+0.7625, +1.70, false);

    this.frontSteerPivots = [fl.steerPivot, fr.steerPivot];
    this.frontSpinPivots = [fl.spinPivot, fr.spinPivot];
    this.rearSpinPivots = [rl.spinPivot, rr.spinPivot];
    this.frontTyreMeshes.push(fl.tyreMesh, fr.tyreMesh);
    this.rearTyreMeshes.push(rl.tyreMesh, rr.tyreMesh);

    // Suspension wishbones + pushrods cleanly terminating into brake duct uprights
    for (const s of [-1, 1]) {
      this.trackStrut(new THREE.Vector3(s * 0.16, 0.44, -1.80), new THREE.Vector3(s * 0.68, 0.45, -1.70), 0.008, carbonMat, 'fUpperWishFwd');
      this.trackStrut(new THREE.Vector3(s * 0.20, 0.43, -1.42), new THREE.Vector3(s * 0.68, 0.45, -1.70), 0.008, carbonMat, 'fUpperWishRear');
      this.trackStrut(new THREE.Vector3(s * 0.15, 0.24, -1.82), new THREE.Vector3(s * 0.68, 0.27, -1.70), 0.008, carbonMat, 'fLowerWishFwd');
      this.trackStrut(new THREE.Vector3(s * 0.19, 0.24, -1.44), new THREE.Vector3(s * 0.68, 0.27, -1.70), 0.008, carbonMat, 'fLowerWishRear');
      this.trackStrut(new THREE.Vector3(s * 0.18, 0.47, -1.56), new THREE.Vector3(s * 0.68, 0.27, -1.70), 0.007, carbonMat, 'fPushrod');
      this.trackStrut(new THREE.Vector3(s * 0.17, 0.34, -1.62), new THREE.Vector3(s * 0.68, 0.34, -1.62), 0.007, carbonMat, 'fTieRod');

      this.trackStrut(new THREE.Vector3(s * 0.17, 0.42, +1.46), new THREE.Vector3(s * 0.57, 0.45, +1.70), 0.008, carbonMat, 'rUpperFwd');
      this.trackStrut(new THREE.Vector3(s * 0.14, 0.40, +1.84), new THREE.Vector3(s * 0.57, 0.45, +1.70), 0.008, carbonMat, 'rUpperRear');
      this.trackStrut(new THREE.Vector3(s * 0.16, 0.22, +1.46), new THREE.Vector3(s * 0.57, 0.26, +1.70), 0.008, carbonMat, 'rLowerFwd');
      this.trackStrut(new THREE.Vector3(s * 0.15, 0.24, +1.84), new THREE.Vector3(s * 0.57, 0.26, +1.70), 0.008, carbonMat, 'rLowerRear');
      this.trackStrut(new THREE.Vector3(s * 0.14, 0.34, +1.68), new THREE.Vector3(s * 0.57, 0.35, +1.70), 0.008, carbonMat, 'rDriveshaft');
    }

    // --- 2. SCULPTED LOFTED NOSE, TUB, AIRBOX & ENGINE COVER ---
    // (a) Sleek low razor-tapered 2026 F1 needle nose (-2.44 -> -0.76)
    const noseGeo = this.trackGeo(
      createLoftedZ(
        [
          { z: -2.44, cy: 0.19, halfW: 0.048, halfH: 0.026, flatBottom: 0.65, squareness: 2.6 },
          { z: -2.26, cy: 0.22, halfW: 0.090, halfH: 0.052, flatBottom: 0.72, squareness: 2.8 },
          { z: -1.96, cy: 0.29, halfW: 0.125, halfH: 0.098, flatBottom: 0.78, squareness: 3.1 },
          { z: -1.66, cy: 0.34, halfW: 0.165, halfH: 0.155, flatBottom: 0.85, squareness: 3.4 },
          { z: -1.24, cy: 0.36, halfW: 0.205, halfH: 0.195, flatBottom: 0.90, squareness: 3.6 },
          { z: -0.76, cy: 0.36, halfW: 0.240, halfH: 0.220, flatBottom: 0.92, squareness: 3.8 },
        ],
        18
      )
    );
    const noseMesh = new THREE.Mesh(noseGeo, bodyMat);
    noseMesh.name = 'sculptedNose';
    this.root.add(noseMesh);

    // (b) Solid enclosed cockpit monocoque lower tub + inner dark-carbon liner (ZERO hollow gaps!)
    const tubBellyGeo = this.trackGeo(
      createLoftedZ(
        [
          { z: -0.82, cy: 0.27, halfW: 0.265, halfH: 0.18, flatBottom: 0.92, squareness: 3.0 },
          { z: -0.35, cy: 0.27, halfW: 0.275, halfH: 0.18, flatBottom: 0.92, squareness: 3.0 },
          { z: +0.20, cy: 0.30, halfW: 0.270, halfH: 0.20, flatBottom: 0.92, squareness: 3.0 },
        ],
        14
      )
    );
    this.root.add(Object.assign(new THREE.Mesh(tubBellyGeo, bodyMat), { name: 'tubBelly' }));

    // Dark carbon cockpit interior floor, deep lower shroud (seals under steering wheel!), bulkhead & headrest collar
    const innerFloor = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.46, 0.14, 1.05)), carbonMat);
    innerFloor.position.set(0, 0.42, -0.34);
    innerFloor.name = 'cockpitInnerFloor';
    const frontBulkhead = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.48, 0.22, 0.26)), carbonMat);
    frontBulkhead.position.set(0, 0.43, -0.68);
    frontBulkhead.name = 'cockpitFrontBulkhead';
    // Deep matte-black shroud directly below steering wheel so NO bright floor/livery peeks through!
    const underWheelShroud = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.44, 0.16, 0.36)),
      intakeVoidMat
    );
    underWheelShroud.position.set(0, 0.43, -0.44);
    underWheelShroud.name = 'cockpitUnderWheelShroud';
    // Curved nose-to-cockpit fairing cowl bridging nose seamlessly up to (NOT overlapping!) steering wheel
    const cowlGeo = this.trackGeo(
      createLoftedZ(
        [
          { z: -0.86, cy: 0.47, halfW: 0.22, halfH: 0.085, flatBottom: 0.85, squareness: 2.5 },
          { z: -0.68, cy: 0.49, halfW: 0.235, halfH: 0.068, flatBottom: 0.9, squareness: 2.4 },
          { z: -0.56, cy: 0.48, halfW: 0.225, halfH: 0.052, flatBottom: 0.95, squareness: 2.2 },
        ],
        14
      )
    );
    const cowlMesh = new THREE.Mesh(cowlGeo, sidepodBodyMat);
    cowlMesh.name = 'cockpitFrontCowl';
    // Tiny subtle smoked aero windscreen lip cleanly atop the front cowl
    const screenLip = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.24, 0.022, 0.010)),
      this.trackMat(new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.48 }))
    );
    screenLip.position.set(0, 0.555, -0.62);
    screenLip.rotation.x = -0.62;
    screenLip.name = 'cockpitWindscreen';
    // Steering column shaft joining bulkhead into steering wheel back
    this.trackStrut(new THREE.Vector3(0, 0.52, -0.68), new THREE.Vector3(0, 0.648, -0.49), 0.022, carbonMat, 'steeringColumn');
    // Padded ergonomic headrest surround wrapping behind the driver's head
    const headrestBack = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.36, 0.24, 0.14)), carbonMat);
    headrestBack.position.set(0, 0.64, +0.12);
    headrestBack.name = 'cockpitHeadrestBack';
    this.root.add(innerFloor, frontBulkhead, underWheelShroud, cowlMesh, screenLip, headrestBack);

    // Sculpted rounded side coaming bolsters (clean primary clearcoat + dark carbon inner bolster!)
    for (const s of [-1, 1]) {
      const flank = new THREE.Mesh(
        this.trackGeo(
          createLoftedZ(
            [
              { z: -0.82, cx: s * 0.248, cy: 0.42, halfW: 0.042, halfH: 0.170, flatBottom: 0.9, squareness: 2.3 },
              { z: -0.32, cx: s * 0.258, cy: 0.42, halfW: 0.046, halfH: 0.175, flatBottom: 0.9, squareness: 2.3 },
              { z: +0.18, cx: s * 0.238, cy: 0.48, halfW: 0.056, halfH: 0.225, flatBottom: 0.9, squareness: 2.3 },
            ],
            12
          )
        ),
        sidepodBodyMat
      );
      flank.name = `cockpitShoulder_${s < 0 ? 'L' : 'R'}`;
      const innerPad = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.036, 0.24, 0.92)), carbonMat);
      innerPad.position.set(s * 0.208, 0.50, -0.28);
      innerPad.name = `cockpitPad_${s < 0 ? 'L' : 'R'}`;
      this.root.add(flank, innerPad);
    }

    // (c) Sleek contoured 2026 triangular roll-hoop airbox & tight coke-bottle engine cover
    const coverGeo = this.trackGeo(
      createLoftedZ(
        [
          { z: +0.14, cy: 0.56, halfW: 0.215, halfH: 0.265, flatBottom: 0.90, squareness: 2.9 },
          { z: +0.34, cy: 0.55, halfW: 0.225, halfH: 0.265, flatBottom: 0.92, squareness: 2.7 },
          { z: +0.76, cy: 0.44, halfW: 0.168, halfH: 0.195, flatBottom: 0.88, squareness: 2.5 },
          { z: +1.22, cy: 0.35, halfW: 0.118, halfH: 0.145, flatBottom: 0.78, squareness: 2.3 },
          { z: +1.64, cy: 0.32, halfW: 0.082, halfH: 0.110, flatBottom: 0.62, squareness: 2.1 },
          { z: +1.96, cy: 0.32, halfW: 0.064, halfH: 0.088, flatBottom: 0.48, squareness: 2.0 },
          { z: +2.08, cy: 0.32, halfW: 0.052, halfH: 0.070, flatBottom: 0.38, squareness: 2.0 },
        ],
        18
      )
    );
    const engineCover = new THREE.Mesh(coverGeo, sidepodBodyMat);
    engineCover.name = 'engineCover';
    this.root.add(engineCover);

    // Sleek raised center cooling spine accent ridge
    const spineCap = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.045, 0.036, 1.35)), secondaryMat);
    spineCap.position.set(0, 0.59, 0.90);
    spineCap.rotation.x = -0.22;
    this.root.add(spineCap);

    // Lower rear gearbox / crash-structure fairing anchoring rear wing solidly down into diffuser
    const gearboxFairing = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.24, 0.36, 0.58)), carbonMat);
    gearboxFairing.position.set(0, 0.44, 1.88);
    gearboxFairing.name = 'rearGearboxFairing';
    this.root.add(gearboxFairing);

    // Dark recessed triangular airbox intake scoop directly above helmet
    const airboxScoop = new THREE.Mesh(
      this.trackGeo(new THREE.CircleGeometry(0.095, 3)),
      intakeVoidMat
    );
    airboxScoop.position.set(0, 0.85, +0.135);
    airboxScoop.rotation.set(0, Math.PI, Math.PI / 2);
    airboxScoop.name = 'airboxIntake';
    this.root.add(airboxScoop);

    // TV-Pod camera housing ("T-Cam") sitting on top of the roll hoop
    const tCamStalk = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.032, 0.085, 0.10)), secondaryMat);
    tCamStalk.position.set(0, 0.94, +0.28);
    const tCamBar = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.30, 0.024, 0.085)), accentMat);
    tCamBar.position.set(0, 0.985, +0.28);
    tCamBar.name = 'tCamPod';
    this.tCamPodGroup.add(tCamStalk, tCamBar);
    this.root.add(this.tCamPodGroup);

    // Thin vertical Shark Fin spine running down the engine cover
    const finShape = new THREE.Shape();
    finShape.moveTo(-0.34, 0.87);
    finShape.lineTo(-1.05, 0.72);
    finShape.lineTo(-1.68, 0.54);
    finShape.lineTo(-1.74, 0.42);
    finShape.lineTo(-0.34, 0.68);
    finShape.closePath();
    const finGeo = this.trackGeo(new THREE.ExtrudeGeometry(finShape, { depth: 0.012, bevelEnabled: false }));
    finGeo.translate(0, 0, -0.006);
    finGeo.rotateY(Math.PI / 2);
    const sharkFin = new THREE.Mesh(finGeo, secondaryMat);
    sharkFin.name = 'sharkFin';
    this.root.add(sharkFin);

    // Tiny nose pitot antenna (sharp motion cue in T-Cam / Cockpit)
    this.trackStrut(new THREE.Vector3(0, 0.50, -1.62), new THREE.Vector3(0, 0.60, -1.62), 0.004, carbonMat, 'pitotAntenna');

    // --- 3. WIDER 2026 FLOOR, UNIFIED FLAT-DECK DOWNWASH SIDEPODS & WAKE BOARDS ---
    const floorShape = new THREE.Shape();
    floorShape.moveTo(-0.74, 0.70);
    floorShape.lineTo(+0.74, 0.70);
    floorShape.lineTo(+0.74, -1.05);
    floorShape.lineTo(+0.535, -1.30);
    floorShape.lineTo(+0.535, -1.68);
    floorShape.lineTo(-0.535, -1.68);
    floorShape.lineTo(-0.535, -1.30);
    floorShape.lineTo(-0.74, -1.05);
    floorShape.closePath();
    const floorGeo = this.trackGeo(new THREE.ExtrudeGeometry(floorShape, { depth: 0.036, bevelEnabled: false }));
    floorGeo.rotateX(-Math.PI / 2);
    floorGeo.translate(0, 0.06, 0);
    this.root.add(Object.assign(new THREE.Mesh(floorGeo, carbonMat), { name: 'floorPlank' }));

    // Sleek 2026 undercut downwash sidepods with aggressive coke-bottle taper exposing carbon floor edge
    for (const s of [-1, 1]) {
      const podGeo = this.trackGeo(
        createLoftedZ(
          [
            { z: -0.78, cx: s * 0.34, cy: 0.42, halfW: 0.285, halfH: 0.125, flatBottom: 0.85, squareness: 4.2 },
            { z: -0.40, cx: s * 0.34, cy: 0.39, halfW: 0.30, halfH: 0.135, flatBottom: 0.88, squareness: 4.2 },
            { z: +0.12, cx: s * 0.27, cy: 0.34, halfW: 0.255, halfH: 0.128, flatBottom: 0.88, squareness: 3.8 },
            { z: +0.68, cx: s * 0.18, cy: 0.29, halfW: 0.195, halfH: 0.105, flatBottom: 0.82, squareness: 3.2 },
            { z: +1.18, cx: s * 0.11, cy: 0.26, halfW: 0.115, halfH: 0.082, flatBottom: 0.65, squareness: 2.5 },
            { z: +1.42, cx: s * 0.065, cy: 0.26, halfW: 0.068, halfH: 0.065, flatBottom: 0.55, squareness: 2.2 },
          ],
          18
        )
      );
      const pod = new THREE.Mesh(podGeo, sidepodBodyMat);
      pod.name = `sidepod_${s < 0 ? 'L' : 'R'}`;
      this.root.add(pod);
      this.sidepodMeshes.push(pod);

      // Subtle single clean team accent blade hugging the outer shoulder
      const podTrim = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.018, 0.024, 1.30)), secondaryMat);
      podTrim.position.set(s * 0.61, 0.43, -0.04);
      podTrim.rotation.set(0.07, s * -0.10, 0);
      this.root.add(podTrim);

      // Sculpted floor-edge Venturi winglet blade + rear tyre spat strake
      const edgeBlade = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.055, 0.022, 1.38)), carbonMat);
      edgeBlade.position.set(s * 0.725, 0.105, -0.05);
      edgeBlade.rotation.z = s * 0.18;
      this.root.add(edgeBlade);
      const spatFin = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.016, 0.14, 0.26)), carbonMat);
      spatFin.position.set(s * 0.535, 0.14, +1.22);
      spatFin.rotation.y = s * -0.14;
      this.root.add(spatFin);

      // Sidepod cooling gill louvre trim strip
      const gillStrip = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.10, 0.010, 0.46)), intakeVoidMat);
      gillStrip.position.set(s * 0.33, 0.525, +0.06);
      gillStrip.rotation.set(0.09, s * -0.09, s * -0.10);
      this.root.add(gillStrip);

      // Angled dark front cooling intake + 2026 overbite shark-mouth upper visor lip
      const intake = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.32, 0.108, 0.04)),
        intakeVoidMat
      );
      intake.position.set(s * 0.40, 0.455, -0.785);
      intake.rotation.y = s * -0.10;
      this.root.add(intake);

      const overbiteLip = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.35, 0.018, 0.14)),
        sidepodBodyMat
      );
      overbiteLip.position.set(s * 0.40, 0.514, -0.835);
      overbiteLip.rotation.set(0.08, s * -0.10, s * -0.05);
      overbiteLip.name = `sidepodOverbite_${s < 0 ? 'L' : 'R'}`;
      this.root.add(overbiteLip);

      // Sleek sculpted Venturi floor-entry fences (2026 ground-effect intake vanes)
      for (const fx of [0.46, 0.62]) {
        const fence = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(0.012, 0.16, 0.24)),
          carbonMat
        );
        fence.position.set(s * fx, 0.155, -0.92);
        fence.rotation.y = s * (fx > 0.5 ? 0.18 : 0.09);
        this.root.add(fence);
      }

      // Wake control boards (2026 in-wash bargeboards)
      const wake = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.016, 0.36, 0.30)),
        carbonMat
      );
      wake.position.set(s * 0.60, 0.27, -0.98);
      wake.rotation.y = s * 0.14;
      this.root.add(wake);
    }

    // --- 4. SWEPT 2026 1.72m MULTI-ELEMENT ACTIVE FRONT WING (clears tyres -2.055 by 9 cm) ---
    const fwMainGeo = this.trackGeo(
      createSweptAirfoil(1.76, -2.23, 0.23, 0.20, 0.08, 0.017, 0.024, 0.018, 12)
    );
    this.frontWingMainMesh = new THREE.Mesh(fwMainGeo, carbonMat);
    this.frontWingMainMesh.position.set(0, 0.095, 0);
    this.frontWingMainMesh.name = 'frontWingMain';
    this.root.add(this.frontWingMainMesh);

    this.activeFrontWingPivot.position.set(0, 0.138, -2.22);
    this.activeFrontWingPivot.name = 'activeFrontWing';
    const fwFlapGeo = this.trackGeo(
      createSweptAirfoil(1.70, 0.0, 0.105, 0.088, 0.06, 0.012, 0.015, 0.0, 10)
    );
    const fwFlap = new THREE.Mesh(fwFlapGeo, accentMat);
    fwFlap.name = 'frontWingFlap';
    this.activeFrontWingPivot.add(fwFlap);
    const fwFlap2Geo = this.trackGeo(
      createSweptAirfoil(1.66, 0.055, 0.072, 0.062, 0.05, 0.010, 0.012, 0.0, 10)
    );
    const fwFlap2 = new THREE.Mesh(fwFlap2Geo, secondaryMat);
    fwFlap2.position.y = 0.028;
    fwFlap2.name = 'frontWingFlap2';
    this.activeFrontWingPivot.add(fwFlap2);
    this.root.add(this.activeFrontWingPivot);

    // Sculpted 2026 front endplates with inward-turned footplates (no outwash flicks!)
    const fwEpShape = new THREE.Shape();
    fwEpShape.moveTo(2.36, 0.09);
    fwEpShape.lineTo(2.14, 0.09);
    fwEpShape.lineTo(2.14, 0.28);
    fwEpShape.quadraticCurveTo(2.26, 0.32, 2.36, 0.19);
    fwEpShape.closePath();
    const fwEpGeo = this.trackGeo(new THREE.ExtrudeGeometry(fwEpShape, { depth: 0.015, bevelEnabled: false }));
    fwEpGeo.translate(0, 0, -0.0075);
    fwEpGeo.rotateY(Math.PI / 2);

    for (const s of [-1, 1]) {
      const ep = new THREE.Mesh(fwEpGeo, secondaryMat);
      ep.position.x = s * 0.88;
      ep.name = `frontEndplate_${s < 0 ? 'L' : 'R'}`;
      this.root.add(ep);
      const footplate = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.055, 0.009, 0.19)), carbonMat);
      footplate.position.set(s * 0.845, 0.095, -2.24);
      footplate.name = `frontFootplate_${s < 0 ? 'L' : 'R'}`;
      this.root.add(footplate);
      const diveplane = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.052, 0.009, 0.16)), accentMat);
      diveplane.position.set(s * 0.858, 0.195, -2.20);
      diveplane.rotation.set(0.24, s * -0.18, s * 0.12);
      diveplane.name = `frontDiveplane_${s < 0 ? 'L' : 'R'}`;
      this.root.add(diveplane);
      this.trackStrut(new THREE.Vector3(s * 0.075, 0.10, -2.32), new THREE.Vector3(s * 0.075, 0.22, -2.30), 0.008, carbonMat, 'frontWingPylon');
    }

    // --- 5. SLEEK 2026 0.96m 3-ELEMENT ACTIVE REAR WING (NO beam wing per 2026 FIA Tech Regs!) ---
    const rwMainGeo = this.trackGeo(
      createSweptAirfoil(0.96, 2.13, 0.25, 0.23, 0.0, 0.020, 0.036, 0.024, 10)
    );
    const rwMain = new THREE.Mesh(rwMainGeo, carbonMat);
    rwMain.position.set(0, 0.72, 0);
    rwMain.name = 'rearWingMain';
    this.root.add(rwMain);

    this.activeRearWingPivot.position.set(0, 0.84, 2.09);
    this.activeRearWingPivot.name = 'activeRearWing';
    const rwFlapGeo = this.trackGeo(
      createSweptAirfoil(0.94, 0.095, 0.115, 0.115, 0.0, 0.013, 0.018, 0.010, 8)
    );
    this.activeRearWingPivot.add(Object.assign(new THREE.Mesh(rwFlapGeo, carbonMat), { name: 'rearWingFlap' }));
    const rwFlap2Geo = this.trackGeo(
      createSweptAirfoil(0.94, 0.155, 0.088, 0.088, 0.0, 0.011, 0.014, 0.008, 8)
    );
    const rwFlap2 = new THREE.Mesh(rwFlap2Geo, secondaryMat);
    rwFlap2.position.y = 0.052;
    rwFlap2.name = 'rearWingFlapUpper';
    this.activeRearWingPivot.add(rwFlap2);
    this.root.add(this.activeRearWingPivot);

    // Center active-aero actuator pod
    const actuatorPod = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.038, 0.14, 0.12)), carbonMat);
    actuatorPod.position.set(0, 0.80, 2.13);
    this.root.add(actuatorPod);

    // Sleek matte-carbon swept teardrop rear endplates + thin painted top accent trim (zero boxy neon slabs!)
    const rwEpShape = new THREE.Shape();
    rwEpShape.moveTo(-1.90, 0.54);
    rwEpShape.quadraticCurveTo(-1.92, 0.90, -2.06, 0.93);
    rwEpShape.lineTo(-2.22, 0.93);
    rwEpShape.quadraticCurveTo(-2.26, 0.72, -2.20, 0.44);
    rwEpShape.lineTo(-2.00, 0.44);
    rwEpShape.closePath();
    const rwEpGeo = this.trackGeo(new THREE.ExtrudeGeometry(rwEpShape, { depth: 0.014, bevelEnabled: false }));
    rwEpGeo.translate(0, 0, -0.007);
    rwEpGeo.rotateY(Math.PI / 2);

    const ersStripGeo = this.trackGeo(new THREE.BoxGeometry(0.018, 0.28, 0.018));
    for (const s of [-1, 1]) {
      const ep = new THREE.Mesh(rwEpGeo, carbonMat);
      ep.position.x = s * 0.48;
      this.root.add(ep);

      const epTrim = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.018, 0.022, 0.22)), secondaryMat);
      epTrim.position.set(s * 0.48, 0.92, 2.12);
      this.root.add(epTrim);

      const ersStrip = new THREE.Mesh(ersStripGeo, this.ersStripMat);
      ersStrip.position.set(s * 0.48, 0.71, +2.22);
      this.root.add(ersStrip);

      // Curved swan-neck top-mounted rear wing pylon
      const swanCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.07, 0.48, +1.80),
        new THREE.Vector3(s * 0.07, 0.74, +1.86),
        new THREE.Vector3(s * 0.07, 0.80, +1.96),
        new THREE.Vector3(s * 0.07, 0.74, +2.02),
      ]);
      this.root.add(
        Object.assign(
          new THREE.Mesh(this.trackGeo(new THREE.TubeGeometry(swanCurve, 12, 0.014, 6, false)), carbonMat),
          { name: `swanNeckPylon_${s < 0 ? 'L' : 'R'}` }
        )
      );
    }

    // Central exhaust pipe + twin wastegates + rain light + 4-strake Venturi diffuser
    const exhaust = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.055, 0.058, 0.22, 12)),
      exhaustMat
    );
    exhaust.rotation.x = Math.PI / 2 - 0.08;
    exhaust.position.set(0, 0.41, +1.98);
    this.root.add(exhaust);

    for (const s of [-1, 1]) {
      const wg = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.022, 0.024, 0.19, 8)),
        exhaustMat
      );
      wg.rotation.x = Math.PI / 2 - 0.08;
      wg.position.set(s * 0.082, 0.385, +1.99);
      this.root.add(wg);
    }

    const rainLight = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.072, 0.145, 0.032)),
      this.rainLightMat
    );
    rainLight.position.set(0, 0.36, +2.19);
    rainLight.name = 'rainLight';
    this.root.add(rainLight);

    // Diffuser upper tunnel ramp + 4 vertical carbon strakes
    const diffRoof = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.92, 0.02, 0.46)),
      carbonMat
    );
    diffRoof.position.set(0, 0.17, +1.76);
    diffRoof.rotation.x = -0.34;
    this.root.add(diffRoof);

    const strakeGeo = this.trackGeo(new THREE.BoxGeometry(0.016, 0.16, 0.42));
    for (const x of [-0.42, -0.15, +0.15, +0.42]) {
      const st = new THREE.Mesh(strakeGeo, carbonMat);
      st.position.set(x, 0.145, +1.78);
      this.root.add(st);
    }

    // --- 6. SLEEK HIGHER-ARCH 2026 F1 HALO (frames upper edge cleanly in Cockpit Cam!) ---
    const haloHoopCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.26, 0.70, +0.16),
      new THREE.Vector3(-0.34, 0.88, -0.10),
      new THREE.Vector3(-0.27, 0.905, -0.44),
      new THREE.Vector3(0.0, 0.905, -0.56),
      new THREE.Vector3(+0.27, 0.905, -0.44),
      new THREE.Vector3(+0.34, 0.88, -0.10),
      new THREE.Vector3(+0.26, 0.70, +0.16),
    ]);
    const haloArch = new THREE.Mesh(
      this.trackGeo(new THREE.TubeGeometry(haloHoopCurve, 40, 0.0155, 8, false)),
      haloLiveryMat
    );
    haloArch.name = 'haloRoundedHoop';
    this.root.add(haloArch);

    // Slim flush colored front cap strip seated cleanly on top of Halo brow (zero z-fighting!)
    const trimCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.15, 0.9195, -0.514),
      new THREE.Vector3(0.0, 0.9195, -0.562),
      new THREE.Vector3(+0.15, 0.9195, -0.514),
    ]);
    this.root.add(
      Object.assign(
        new THREE.Mesh(this.trackGeo(new THREE.TubeGeometry(trimCurve, 14, 0.0038, 6, false)), secondaryMat),
        { name: 'haloTrim' }
      )
    );

    const pillarCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.0, 0.905, -0.56),
      new THREE.Vector3(0.0, 0.73, -0.68),
      new THREE.Vector3(0.0, 0.56, -0.78),
    ]);
    this.haloPillarMesh = new THREE.Mesh(
      this.trackGeo(new THREE.TubeGeometry(pillarCurve, 10, 0.0095, 8, false)),
      this.haloPillarMat
    );
    this.haloPillarMesh.scale.x = 0.52;
    this.haloPillarMesh.name = 'haloCenterPillar';
    this.root.add(this.haloPillarMesh);

    // Live 3D WebGLRenderTarget wing mirrors (alternating 192x64 pass per frame in Cockpit/T-Cam!)
    this.mirrorRtL = new THREE.WebGLRenderTarget(192, 64, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.mirrorRtL.texture.colorSpace = THREE.SRGBColorSpace;
    this.mirrorRtR = new THREE.WebGLRenderTarget(192, 64, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.mirrorRtR.texture.colorSpace = THREE.SRGBColorSpace;

    this.mirrorCamL = new THREE.PerspectiveCamera(26, 192 / 64, 0.35, 340);
    this.mirrorCamL.position.set(-0.42, 0.67, -0.52);
    this.mirrorCamL.rotation.set(-0.02, Math.PI + 0.14, 0);
    this.mirrorCamR = new THREE.PerspectiveCamera(26, 192 / 64, 0.35, 340);
    this.mirrorCamR.position.set(0.42, 0.67, -0.52);
    this.mirrorCamR.rotation.set(-0.02, Math.PI - 0.14, 0);
    this.root.add(this.mirrorCamL, this.mirrorCamR);

    const bladeShape = new THREE.Shape();
    const mw = 0.065;
    const mh = 0.025;
    bladeShape.moveTo(-mw + 0.012, mh);
    bladeShape.lineTo(mw - 0.012, mh);
    bladeShape.quadraticCurveTo(mw, mh, mw, 0);
    bladeShape.quadraticCurveTo(mw, -mh, mw - 0.012, -mh);
    bladeShape.lineTo(-mw + 0.012, -mh);
    bladeShape.quadraticCurveTo(-mw, -mh, -mw, 0);
    bladeShape.quadraticCurveTo(-mw, mh, -mw + 0.012, mh);
    bladeShape.closePath();

    const mirrorShellGeo = this.trackGeo(
      new THREE.ExtrudeGeometry(bladeShape, { depth: 0.036, bevelEnabled: true, bevelThickness: 0.005, bevelSize: 0.004, bevelSegments: 2 })
    );
    mirrorShellGeo.translate(0, 0, -0.022);
    const mirrorGlassShape = new THREE.Shape();
    const gw = 0.058;
    const gh = 0.0185;
    mirrorGlassShape.moveTo(-gw + 0.009, gh);
    mirrorGlassShape.lineTo(gw - 0.009, gh);
    mirrorGlassShape.quadraticCurveTo(gw, gh, gw, 0);
    mirrorGlassShape.quadraticCurveTo(gw, -gh, gw - 0.009, -gh);
    mirrorGlassShape.lineTo(-gw + 0.009, -gh);
    mirrorGlassShape.quadraticCurveTo(-gw, -gh, -gw, 0);
    mirrorGlassShape.quadraticCurveTo(-gw, gh, -gw + 0.009, gh);
    mirrorGlassShape.closePath();
    const mirrorGlassGeo = this.trackGeo(new THREE.ShapeGeometry(mirrorGlassShape));
    // Optically flip horizontal UVs [1..0] for true mirror reflection (left stays left, right stays right!)
    const mgPos = mirrorGlassGeo.attributes.position;
    const mgUv = new Float32Array(mgPos.count * 2);
    for (let i = 0; i < mgPos.count; i++) {
      mgUv[i * 2] = 1 - (mgPos.getX(i) + gw) / (gw * 2);
      mgUv[i * 2 + 1] = (mgPos.getY(i) + gh) / (gh * 2);
    }
    mirrorGlassGeo.setAttribute('uv', new THREE.BufferAttribute(mgUv, 2));

    for (const s of [-1, 1]) {
      const mGroup = new THREE.Group();
      mGroup.position.set(s * 0.37, 0.635, -0.59);
      mGroup.rotation.y = s * -0.28;
      mGroup.name = `wingMirror_${s < 0 ? 'L' : 'R'}`;

      const shell = new THREE.Mesh(mirrorShellGeo, secondaryMat);
      const glassMat = this.trackMat(
        new THREE.MeshBasicMaterial({ map: s < 0 ? this.mirrorRtL.texture : this.mirrorRtR.texture })
      );
      const glass = new THREE.Mesh(mirrorGlassGeo, glassMat);
      glass.position.z = 0.0195;
      if (s < 0) this.mirrorGlassL = glass;
      else this.mirrorGlassR = glass;
      mGroup.add(shell, glass);
      this.root.add(mGroup);

      // Sleek sculpted horizontal aero winglet mount + tiny vertical stay
      this.trackStrut(new THREE.Vector3(s * 0.24, 0.57, -0.59), new THREE.Vector3(s * 0.33, 0.625, -0.59), 0.0055, carbonMat, 'mirrorStalkInner');
      this.trackStrut(new THREE.Vector3(s * 0.39, 0.54, -0.60), new THREE.Vector3(s * 0.39, 0.618, -0.59), 0.0045, carbonMat, 'mirrorStalkOuter');
    }

    this.helmetMesh = new THREE.Mesh(
      this.trackGeo(new THREE.SphereGeometry(0.114, 18, 12)),
      helmetMat
    );
    this.helmetMesh.scale.set(0.95, 1.00, 1.14);
    this.helmetMesh.position.set(0, 0.715, -0.05);
    this.helmetMesh.name = 'driverHelmet';
    // Curved tinted visor arc wrapping naturally around helmet brow
    const visorGeo = this.trackGeo(
      new THREE.CylinderGeometry(0.116, 0.112, 0.048, 16, 1, true, Math.PI * 0.62, Math.PI * 0.76)
    );
    const visor = new THREE.Mesh(visorGeo, visorMat);
    visor.position.set(0, 0.008, 0.002);
    // Subtle rear helmet aero spoiler lip
    const hSpoiler = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.12, 0.016, 0.045)), accentMat);
    hSpoiler.position.set(0, 0.068, 0.088);
    hSpoiler.rotation.x = 0.28;
    // Sculpted HANS carbon shoulder collar underneath helmet
    const hans = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(0.112, 0.022, 6, 16, Math.PI * 1.15)), carbonMat);
    hans.rotation.set(Math.PI / 2 - 0.18, 0, Math.PI * 0.92);
    hans.position.set(0, -0.095, 0.012);
    this.helmetMesh.add(visor, hSpoiler, hans);
    this.root.add(this.helmetMesh);

    // --- 8. GROUND CONTACT SHADOW (soft decal, zero real-time shadow maps) ---
    this.contactShadowTex = createContactShadowTexture();
    const shadowMat = this.trackMat(
      new THREE.MeshBasicMaterial({ map: this.contactShadowTex, transparent: true, depthWrite: false })
    );
    this.contactShadowMesh = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(2.35, 5.25)), shadowMat);
    this.contactShadowMesh.rotation.x = -Math.PI / 2;
    this.contactShadowMesh.position.y = 0.015;
    this.contactShadowMesh.name = 'contactShadow';
    this.root.add(this.contactShadowMesh);

    // --- 9. COCKPIT SUB-RIG (BUTTERFLY F1 STEERING WHEEL) ---
    this.lcdCanvas = document.createElement('canvas');
    this.lcdCanvas.width = 256;
    this.lcdCanvas.height = 128;
    this.lcdCtx = this.lcdCanvas.getContext('2d')!;
    this.lcdTexture = new THREE.CanvasTexture(this.lcdCanvas);
    this.lcdTexture.colorSpace = THREE.SRGBColorSpace;
    this.lcdTexture.generateMipmaps = false;
    this.lcdTexture.minFilter = THREE.LinearFilter;
    this.lcdTexture.magFilter = THREE.LinearFilter;
    this.buildCockpitSubRig(carbonMat);
    this.root.add(this.cockpitSubRig);

    // --- 10. OPTIONAL 3D REAR-VIEW MIRROR RENDER TARGET (strictly Sharp mode opt-in) ---
    if (options.enable3DMirror) {
      this.rearMirrorRenderTarget = new THREE.WebGLRenderTarget(256, 96, { depthBuffer: true, stencilBuffer: false });
      this.rearMirrorRenderTarget.texture.colorSpace = THREE.SRGBColorSpace;
      this.rearMirrorRenderTarget.texture.wrapS = THREE.RepeatWrapping;
      this.rearMirrorRenderTarget.texture.repeat.x = -1;
      this.rearMirrorRenderTarget.texture.offset.x = 1;
    } else {
      this.rearMirrorRenderTarget = null;
    }
    this.rearMirrorCam.position.set(0, 1.15, +0.35);
    this.rearMirrorCam.lookAt(0, 1.05, +12.0);
    this.root.add(this.rearMirrorCam);

    this.setupDebugCameras();

    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj !== this.contactShadowMesh) {
        this.originalMaterials.set(obj, obj.material as THREE.Material);
      }
    });
    if (this.clayMode) this.buildClayEdgesOverlay();

    this.setHaloMode(this.haloMode);
    this.setClayMode(this.clayMode);
    this.setCockpitActive(false);
    this.drawSteeringLcd({
      speedMs: 0,
      gear: 1,
      rpmNorm: 0.2,
      steerInput: 0,
      wheelAngleDeg: 0,
      corneringAero: false,
      ersCharge: 85,
      ersState: 'BALANCED',
      deltaSec: null,
      compound: 'SOFT',
      tyreIndex: 0,
      ersModeIndex: 1,
      brakeBiasIndex: 2,
      tcLevelIndex: 1,
    });
  }

  private buildCockpitSubRig(carbonMat: THREE.Material): void {
    // Positioned at (0, 0.652, -0.46), tilted back (-0.28 rad) so ALL 15 LEDs, LCD & 4 rotary dials fit cleanly!
    this.wheelTiltGroup.position.set(0.0, 0.652, -0.46);
    this.wheelTiltGroup.rotation.order = 'XYZ';
    this.wheelTiltGroup.rotation.x = -0.28;
    this.wheelTiltGroup.name = 'steeringWheelMount';

    this.wheelSpinGroup.name = 'steeringWheelSpin';
    this.wheelTiltGroup.add(this.wheelSpinGroup);

    // Sculpted 2026 open-top butterfly F1 faceplate (narrow waist + ergonomic grip horns!)
    const wheelShape = new THREE.Shape();
    wheelShape.moveTo(-0.078, 0.066);
    wheelShape.lineTo(+0.078, 0.066);
    wheelShape.quadraticCurveTo(+0.092, 0.056, +0.098, 0.044);
    wheelShape.lineTo(+0.132, 0.036);
    wheelShape.quadraticCurveTo(+0.142, 0.022, +0.136, -0.008);
    wheelShape.lineTo(+0.128, -0.044);
    wheelShape.quadraticCurveTo(+0.118, -0.066, +0.092, -0.064);
    wheelShape.quadraticCurveTo(+0.072, -0.056, +0.062, -0.048);
    wheelShape.lineTo(-0.062, -0.048);
    wheelShape.quadraticCurveTo(-0.072, -0.056, -0.092, -0.064);
    wheelShape.quadraticCurveTo(-0.118, -0.066, -0.128, -0.044);
    wheelShape.lineTo(-0.136, -0.008);
    wheelShape.quadraticCurveTo(-0.142, 0.022, -0.132, 0.036);
    wheelShape.lineTo(-0.098, 0.044);
    wheelShape.quadraticCurveTo(-0.092, 0.056, -0.078, 0.066);
    wheelShape.closePath();

    const plateGeo = this.trackGeo(
      new THREE.ExtrudeGeometry(wheelShape, {
        depth: 0.016,
        bevelEnabled: true,
        bevelThickness: 0.004,
        bevelSize: 0.003,
        bevelSegments: 2,
      })
    );
    plateGeo.translate(0, 0, -0.008);
    const faceMesh = new THREE.Mesh(plateGeo, carbonMat);
    faceMesh.name = 'steeringWheelFace';
    this.wheelSpinGroup.add(faceMesh);

    // High-contrast 512x256 authentic F1 rotary faceplate (razor-sharp readable legends @ 1280x720!)
    const labelCanvas = document.createElement('canvas');
    labelCanvas.width = 512;
    labelCanvas.height = 256;
    const lctx = labelCanvas.getContext('2d')!;
    lctx.fillStyle = '#141820';
    lctx.fillRect(0, 0, 512, 256);
    lctx.fillStyle = 'rgba(255,255,255,0.03)';
    for (let y = 0; y < 256; y += 8) {
      for (let x = (y % 16 === 0 ? 0 : 4); x < 512; x += 8) {
        lctx.fillRect(x, y, 4, 4);
      }
    }
    const legends = [
      { x: 84, lbl: 'TYRE', col: '#facc15', modes: ['S', 'M', 'H', 'I', 'W'], step: 0.65 },
      { x: 198, lbl: 'ERS', col: '#38bdf8', modes: ['CH', 'BA', 'DP'], step: 0.85 },
      { x: 314, lbl: 'BIAS', col: '#ef4444', modes: ['52', '54', '56', '58', '60'], step: 0.52 },
      { x: 428, lbl: 'TC', col: '#22c55e', modes: ['OFF', 'LO', 'HI'], step: 0.72 },
    ];
    lctx.textAlign = 'center';
    lctx.textBaseline = 'middle';
    for (const lg of legends) {
      // Soft recessed dark dial halo ring
      lctx.strokeStyle = 'rgba(255,255,255,0.16)';
      lctx.lineWidth = 3;
      lctx.beginPath();
      lctx.arc(lg.x, 102, 46, 0, Math.PI * 2);
      lctx.stroke();

      // Colored detent ticks around active arc
      for (let k = 0; k < 12; k++) {
        const ang = (k / 12) * Math.PI * 2 - Math.PI / 2;
        const r0 = 38, r1 = 48;
        lctx.strokeStyle = k % 3 === 0 ? lg.col : 'rgba(226,232,240,0.55)';
        lctx.lineWidth = k % 3 === 0 ? 4 : 2;
        lctx.beginPath();
        lctx.moveTo(lg.x + Math.cos(ang) * r0, 102 + Math.sin(ang) * r0);
        lctx.lineTo(lg.x + Math.cos(ang) * r1, 102 + Math.sin(ang) * r1);
        lctx.stroke();
      }
      // Bold high-contrast label badge directly underneath each rotary knob
      lctx.fillStyle = lg.col;
      lctx.fillRect(lg.x - 36, 174, 72, 26);
      lctx.fillStyle = '#0f172a';
      lctx.font = '900 18px Inter, system-ui, sans-serif';
      lctx.fillText(lg.lbl, lg.x, 188);
      // Small crisp mode dots across top arc
      for (let mi = 0; mi < lg.modes.length; mi++) {
        const ma = -Math.PI * 0.5 + (mi - (lg.modes.length - 1) * 0.5) * lg.step;
        lctx.fillStyle = '#f8fafc';
        lctx.beginPath();
        lctx.arc(lg.x + Math.cos(ma) * 56, 102 + Math.sin(ma) * 56, 3.5, 0, Math.PI * 2);
        lctx.fill();
      }
    }
    const labelTex = new THREE.CanvasTexture(labelCanvas);
    labelTex.colorSpace = THREE.SRGBColorSpace;
    labelTex.generateMipmaps = false;
    labelTex.minFilter = THREE.LinearFilter;
    this.createdTextures.push(labelTex);

    const legendPlane = new THREE.Mesh(
      this.trackGeo(new THREE.PlaneGeometry(0.160, 0.056)),
      this.trackMat(new THREE.MeshBasicMaterial({ map: labelTex }))
    );
    legendPlane.position.set(0, -0.029, 0.0124);
    this.wheelSpinGroup.add(legendPlane);

    // Subtle machined titanium alloy & dark anodized materials
    const metalMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x94a3b8 }));
    const darkAnodMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e242e }));
    const paddleGeo = this.trackGeo(new THREE.BoxGeometry(0.056, 0.022, 0.004));
    for (const s of [-1, 1]) {
      const pad = new THREE.Mesh(paddleGeo, metalMat);
      pad.position.set(s * 0.090, 0.008, -0.018);
      pad.rotation.y = s * -0.18;
      this.wheelSpinGroup.add(pad);

      const clutch = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.044, 0.014, 0.004)), darkAnodMat);
      clutch.position.set(s * 0.082, -0.018, -0.019);
      clutch.rotation.y = s * -0.16;
      this.wheelSpinGroup.add(clutch);
    }

    // Ergonomic sculpted Alcantara grips + thumb-rotary scroll dials + top-center stripe
    const gripMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x222730 }));
    const gripGeo = this.trackGeo(new THREE.CapsuleGeometry(0.0145, 0.068, 6, 14));
    const thumbWheelGeo = this.trackGeo(new THREE.CylinderGeometry(0.008, 0.008, 0.006, 12));
    thumbWheelGeo.rotateZ(Math.PI / 2);
    for (const s of [-1, 1]) {
      const grip = new THREE.Mesh(gripGeo, gripMat);
      grip.position.set(s * 0.123, -0.008, 0.005);
      grip.rotation.z = s * -0.12;
      this.wheelSpinGroup.add(grip);

      const tw = new THREE.Mesh(thumbWheelGeo, this.trackMat(new THREE.MeshLambertMaterial({ color: s < 0 ? 0xfacc15 : 0x38bdf8 })));
      tw.position.set(s * 0.104, 0.030, 0.010);
      this.wheelSpinGroup.add(tw);

      for (const [bx, by, bcol] of [
        [0.088, 0.024, s < 0 ? 0xef4444 : 0x38bdf8],
        [0.088, 0.002, s < 0 ? 0xfacc15 : 0x22c55e],
        [0.080, -0.022, s < 0 ? 0xa855f7 : 0xf97316],
      ] as const) {
        const collar = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(0.0072, 0.0076, 0.004, 12)), darkAnodMat);
        collar.rotation.x = Math.PI / 2;
        collar.position.set(s * bx, by, 0.010);
        this.wheelSpinGroup.add(collar);
        const btn = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.0052, 0.0052, 0.008, 12)),
          this.trackMat(new THREE.MeshBasicMaterial({ color: bcol }))
        );
        btn.rotation.x = Math.PI / 2;
        btn.position.set(s * bx, by, 0.013);
        this.wheelSpinGroup.add(btn);
      }
    }

    // Subtle top-center alignment stripe
    const centerMark = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.006, 0.010, 0.004)),
      this.trackMat(new THREE.MeshBasicMaterial({ color: 0xfacc15 }))
    );
    centerMark.position.set(0, 0.062, 0.011);
    this.wheelSpinGroup.add(centerMark);

    // Thin machined bezel around high-contrast LCD screen
    const lcdBezel = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(0.114, 0.058, 0.004)),
      this.trackMat(new THREE.MeshLambertMaterial({ color: 0x0f172a }))
    );
    lcdBezel.position.set(0, 0.016, 0.0132);
    this.wheelSpinGroup.add(lcdBezel);

    const lcdMat = this.trackMat(new THREE.MeshBasicMaterial({ map: this.lcdTexture }));
    const lcdMesh = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(0.106, 0.052)), lcdMat);
    lcdMesh.position.set(0, 0.016, 0.0158);
    lcdMesh.name = 'steeringLcd';
    this.wheelSpinGroup.add(lcdMesh);

    // 3+3 vertical marshal / flag status LEDs flanking the LCD
    const marshalColors = [0xfacc15, 0x38bdf8, 0xef4444];
    const marshalLedGeo = this.trackGeo(new THREE.BoxGeometry(0.0055, 0.0095, 0.004));
    for (const s of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const mLed = new THREE.Mesh(
          marshalLedGeo,
          this.trackMat(new THREE.MeshBasicMaterial({ color: marshalColors[i] }))
        );
        mLed.position.set(s * 0.0625, 0.032 - i * 0.016, 0.0152);
        mLed.name = `marshalLed_${s < 0 ? 'L' : 'R'}_${i}`;
        this.wheelSpinGroup.add(mLed);
      }
    }

    // 15-LED shift strip (5 green, 5 red, 5 cyan) inside brow
    const ledGeo = this.trackGeo(new THREE.BoxGeometry(0.0085, 0.006, 0.004));
    for (let i = 0; i < 15; i++) {
      const mat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x1f252e }));
      this.shiftLedMats.push(mat);
      const led = new THREE.Mesh(ledGeo, mat);
      led.position.set(-0.070 + i * 0.010, 0.053, 0.0145);
      led.name = `shiftLed_${i}`;
      this.wheelSpinGroup.add(led);
    }

    // 4 machined color-coded F1 rotary switches aligned identically over the 512x256 legend rings!
    const knobColors = [0xfacc15, 0x38bdf8, 0xef4444, 0x22c55e];
    const knobXs = [-0.0538, -0.0181, +0.0181, +0.0538];
    const knobY = -0.023;
    const skirtGeo = this.trackGeo(new THREE.CylinderGeometry(0.0112, 0.0120, 0.004, 18));
    skirtGeo.rotateX(Math.PI / 2);
    const bezelGeo = this.trackGeo(new THREE.TorusGeometry(0.0108, 0.0014, 8, 20));
    const barrelGeo = this.trackGeo(new THREE.CylinderGeometry(0.0088, 0.0094, 0.011, 14));
    barrelGeo.rotateX(Math.PI / 2);
    const capGeo = this.trackGeo(new THREE.CylinderGeometry(0.0054, 0.0054, 0.004, 12));
    capGeo.rotateX(Math.PI / 2);
    const bladeGeo = this.trackGeo(new THREE.BoxGeometry(0.0032, 0.0150, 0.0055));

    for (let i = 0; i < 4; i++) {
      const skirt = new THREE.Mesh(skirtGeo, darkAnodMat);
      skirt.position.set(knobXs[i], knobY, 0.0132);
      this.wheelSpinGroup.add(skirt);

      const bezel = new THREE.Mesh(bezelGeo, this.trackMat(new THREE.MeshBasicMaterial({ color: knobColors[i] })));
      bezel.position.set(knobXs[i], knobY, 0.0152);
      this.wheelSpinGroup.add(bezel);

      const pivot = new THREE.Group();
      pivot.position.set(knobXs[i], knobY, 0.0185);
      pivot.add(new THREE.Mesh(barrelGeo, this.trackMat(new THREE.MeshLambertMaterial({ color: 0x161b24 }))));
      const blade = new THREE.Mesh(bladeGeo, this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc })));
      blade.position.set(0, 0.0022, 0.0052);
      pivot.add(blade);
      const cap = new THREE.Mesh(capGeo, metalMat);
      cap.position.set(0, 0, 0.0058);
      pivot.add(cap);
      this.rotaryKnobPivots.push(pivot);
      this.wheelSpinGroup.add(pivot);
    }

    this.cockpitSubRig.add(this.wheelTiltGroup);
  }

  private buildClayEdgesOverlay(): void {
    if (this.clayEdgesBuilt) return;
    this.clayEdgesBuilt = true;
    this.root.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh &&
        obj !== this.contactShadowMesh &&
        obj.name !== 'steeringLcd' &&
        !obj.name.startsWith('shiftLed_')
      ) {
        const edges = new THREE.EdgesGeometry(obj.geometry, 28);
        this.createdGeos.push(edges);
        const line = new THREE.LineSegments(edges, this.clayEdgeMat);
        obj.add(line);
        line.visible = false;
        line.userData.isClayEdge = true;
      }
    });
  }

  private setupDebugCameras(): void {
    this.debugSideCam.position.set(8, 0.65, 0);
    this.debugSideCam.lookAt(0, 0.55, 0);

    this.debugTopCam.position.set(0, 10, 0);
    this.debugTopCam.up.set(0, 0, -1);
    this.debugTopCam.lookAt(0, 0, 0);

    this.debugFrontCam.position.set(0, 0.5, -8);
    this.debugFrontCam.lookAt(0, 0.45, 0);

    this.debugTCam.position.set(0, 1.30, 0.56);
    this.debugTCam.rotation.set(-0.178, 0, 0, 'YXZ');
    this.debugTCam.fov = 54;
    this.debugTCam.updateProjectionMatrix();

    this.debugCockpitCam.position.set(0, 0.805, -0.06);
    this.debugCockpitCam.rotation.set(-0.102, 0, 0, 'YXZ');
    this.debugCockpitCam.fov = 60;
    this.debugCockpitCam.updateProjectionMatrix();

    this.debugFollowCam.position.set(0, 2.06, 6.2);
    this.debugFollowCam.lookAt(0, 0.72, -11.5);

    this.root.add(
      this.debugSideCam,
      this.debugTopCam,
      this.debugFrontCam,
      this.debugTCam,
      this.debugCockpitCam,
      this.debugFollowCam
    );
  }

  public setHaloMode(mode: HaloMode): void {
    this.haloMode = mode;
    if (mode === 'hidden') {
      this.haloPillarMesh.visible = false;
    } else if (mode === 'translucent') {
      this.haloPillarMesh.visible = true;
      this.haloPillarMat.transparent = true;
      this.haloPillarMat.opacity = 0.22;
      this.haloPillarMat.depthWrite = false;
      this.haloPillarMat.needsUpdate = true;
    } else {
      this.haloPillarMesh.visible = true;
      this.haloPillarMat.transparent = false;
      this.haloPillarMat.opacity = 1.0;
      this.haloPillarMat.depthWrite = true;
      this.haloPillarMat.needsUpdate = true;
    }
  }

  public setClayMode(enabled: boolean): void {
    this.clayMode = enabled;
    if (enabled && !this.clayEdgesBuilt) this.buildClayEdgesOverlay();
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj !== this.contactShadowMesh) {
        if (obj.name === 'steeringLcd' || obj.name.startsWith('shiftLed_')) return;
        obj.material = enabled ? this.clayMat : (this.originalMaterials.get(obj) ?? obj.material);
      }
      if (obj.userData?.isClayEdge) obj.visible = enabled;
    });
    if (!enabled) this.setHaloMode(this.haloMode);
  }

  public setCockpitActive(isCockpit: boolean, isTCam = false): void {
    this.helmetMesh.visible = !isCockpit;
    this.tCamPodGroup.visible = !isCockpit && !isTCam;
    this.cockpitSubRig.visible = isCockpit || isTCam;
  }

  /** Renders alternating left/right real 3D rearview wing mirror reflections (0 cost in FOLLOW cam). */
  public renderRealMirrors(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    activeCameraMode: string,
    frameIdx: number
  ): void {
    if (activeCameraMode === 'FOLLOW') return;
    const renderLeft = frameIdx % 2 === 0;
    const rt = renderLeft ? this.mirrorRtL : this.mirrorRtR;
    const cam = renderLeft ? this.mirrorCamL : this.mirrorCamR;
    const prevL = this.mirrorGlassL?.visible ?? true;
    const prevR = this.mirrorGlassR?.visible ?? true;
    if (this.mirrorGlassL) this.mirrorGlassL.visible = false;
    if (this.mirrorGlassR) this.mirrorGlassR.visible = false;
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    renderer.render(scene, cam);
    renderer.setRenderTarget(prevTarget);
    if (this.mirrorGlassL) this.mirrorGlassL.visible = prevL;
    if (this.mirrorGlassR) this.mirrorGlassR.visible = prevR;
  }

  /** Kept as a safe no-op; mirrors are now rendered live in 3D via renderRealMirrors(). */
  public updateWingMirrors(
    _blips: Array<{ relDistM: number; relLatM: number; colorHex: string }>,
    _count: number,
    _skyTop: string,
    _skyHoriz: string,
    _isNight: boolean
  ): void {
    // Live 3D WebGLRenderTarget mirrors active
  }

  public update(telemetry: CarTelemetrySnapshot, dt: number): void {
    const stepDt = Math.min(dt, 0.05);

    // Authentic F1 Anti-Ackermann (Reverse Ackermann) visual front-wheel steering geometry!
    // Slow hairpins blend near-parallel; mid/high-speed turns steer the heavily loaded OUTSIDE tyre ~14% sharper.
    const speedNorm = Math.max(0, Math.min(1, (telemetry.speedMs * 3.6) / 280));
    const maxAngleRad = Math.max(0.065, 0.39 - 0.32 * Math.pow(speedNorm, 0.6));
    const baseYaw = -telemetry.steerInput * maxAngleRad; // + = left turn, - = right turn
    // Outside wheel ratio grows with speed/aero load transfer (negative Ackermann)
    const antiAckRatio = 0.02 + 0.14 * speedNorm;
    let yawL = baseYaw;
    let yawR = baseYaw;
    if (baseYaw > 0.001) {
      // Turning LEFT -> RIGHT tyre (idx 1) is the loaded outside tyre!
      yawR = baseYaw * (1 + antiAckRatio);
      yawL = baseYaw * (1 - antiAckRatio * 0.65);
    } else if (baseYaw < -0.001) {
      // Turning RIGHT -> LEFT tyre (idx 0) is the loaded outside tyre!
      yawL = baseYaw * (1 + antiAckRatio);
      yawR = baseYaw * (1 - antiAckRatio * 0.65);
    }
    this.frontSteerPivots[0].rotation.y = yawL;
    this.frontSteerPivots[1].rotation.y = yawR;

    const deltaSpin = -(telemetry.speedMs / 0.36) * stepDt;
    this.frontSpinPivots[0].rotation.x += deltaSpin;
    this.frontSpinPivots[1].rotation.x += deltaSpin;
    this.rearSpinPivots[0].rotation.x += deltaSpin;
    this.rearSpinPivots[1].rotation.x += deltaSpin;

    // Active aero: flat X-mode on straights, angled Z-mode in corners + visual component damage droop/tilt!
    const fwDmgL = telemetry.frontWingDamageL ?? 0;
    const fwDmgR = telemetry.frontWingDamageR ?? 0;
    const rwDmg = telemetry.rearWingDamage ?? 0;
    const targetFwRot = telemetry.drsActive ? 0.36 : telemetry.corneringAero ? -0.35 : 0.0;
    const targetRwRot = telemetry.drsActive ? 0.58 : telemetry.corneringAero ? -0.44 : 0.0;
    const aeroLerp = Math.min(1, 12 * stepDt);
    this.activeFrontWingPivot.rotation.x += (targetFwRot - this.activeFrontWingPivot.rotation.x) * aeroLerp;
    this.activeFrontWingPivot.rotation.z = (fwDmgR - fwDmgL) * 0.14;
    this.activeRearWingPivot.rotation.x += (targetRwRot - this.activeRearWingPivot.rotation.x) * aeroLerp;
    this.activeRearWingPivot.rotation.z = rwDmg * 0.08 * Math.sin((telemetry.speedMs + 1) * 0.4);

    if (telemetry.compound !== this.activeCompound) {
      this.activeCompound = telemetry.compound;
      const hex = COMPOUND_HEX[telemetry.compound];
      for (const m of this.compoundMaterials) m.color.setHex(hex);
    }

    const ersHex =
      telemetry.braking || telemetry.ersState === 'BRAKE_WET'
        ? 0xff2626
        : telemetry.ersState === 'DEPLOY'
          ? 0x22d3ee
          : telemetry.ersState === 'HARVEST'
            ? 0x22c55e
            : 0xf59e0b;
    this.ersStripMat.color.setHex(
      !telemetry.braking && telemetry.ersState === 'BALANCED' ? 0x92400e : ersHex
    );
    this.rainLightMat.color.setHex(
      telemetry.braking || telemetry.ersState === 'BRAKE_WET' ? 0xff1e1e : 0x5c1111
    );

    // Steering wheel strictly clamped ±90 deg max either side (180 deg lock-to-lock)!
    const clampedDeg = Math.max(-90, Math.min(90, telemetry.wheelAngleDeg));
    this.wheelSpinGroup.rotation.z = -THREE.MathUtils.degToRad(clampedDeg);

    if (this.cockpitSubRig.visible) {
      const litCount = Math.round(Math.max(0, Math.min(1, telemetry.rpmNorm)) * 15);
      for (let i = 0; i < 15; i++) {
        this.shiftLedMats[i].color.setHex(
          i < litCount ? (i < 5 ? 0x22c55e : i < 10 ? 0xef4444 : 0x38bdf8) : 0x222831
        );
      }

      const targets = [
        (telemetry.tyreIndex - 2) * 0.65,
        (telemetry.ersModeIndex - 1) * 0.85,
        (telemetry.brakeBiasIndex - 2) * 0.52,
        (telemetry.tcLevelIndex - 1) * 0.72,
      ];
      for (let i = 0; i < 4; i++) {
        this.knobAngles[i] += (targets[i] - this.knobAngles[i]) * Math.min(1, 14 * stepDt);
        this.rotaryKnobPivots[i].rotation.z = -this.knobAngles[i];
      }

      this.deltaTimer += stepDt;
      if (this.deltaTimer >= 0.5) {
        this.deltaTimer = 0;
        this.cachedDeltaText =
          telemetry.deltaSec === null
            ? '--.--'
            : `${telemetry.deltaSec > 0 ? '+' : ''}${telemetry.deltaSec.toFixed(2)}`;
      }

      this.lcdTimer += stepDt;
      if (this.lcdTimer >= 1 / 8) {
        const spd = Math.round(telemetry.speedMs * 3.6);
        const bat = Math.round(telemetry.ersCharge);
        const key = telemetry.gear + '|' + spd + '|' + bat + '|' + telemetry.ersState + '|' + this.cachedDeltaText + '|' + telemetry.compound + '|' + (telemetry.warningText ?? '');
        if (key !== this.lastLcdKey) {
          this.lastLcdKey = key;
          this.lcdTimer = 0;
          this.drawSteeringLcd(telemetry);
        } else {
          this.lcdTimer = 0;
        }
      }
    }
  }

  private drawSteeringLcd(t: CarTelemetrySnapshot): void {
    const ctx = this.lcdCtx;
    ctx.fillStyle = '#0f141c';
    ctx.fillRect(0, 0, 256, 128);

    const barColor =
      t.ersState === 'DEPLOY' ? '#22d3ee' : t.ersState === 'HARVEST' ? '#22c55e' : '#f59e0b';
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(10, 10, 236, 16);
    ctx.fillStyle = barColor;
    ctx.fillRect(10, 10, 236 * Math.max(0, Math.min(1, t.ersCharge / 100)), 16);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 58px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(t.gear === 0 ? 'N' : String(t.gear), 128, 66);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 26px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`${Math.round(t.speedMs * 3.6)}`, 12, 68);
    ctx.font = '12px monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('KM/H', 12, 92);

    ctx.fillStyle = t.deltaSec === null ? '#94a3b8' : t.deltaSec <= 0 ? '#22c55e' : '#facc15';
    ctx.font = 'bold 22px monospace';
    ctx.textAlign = 'right';
    ctx.fillText(this.cachedDeltaText, 244, 68);

    ctx.fillStyle = t.warningText ? '#ef4444' : '#94a3b8';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(
      t.warningText ? `WARN: ${t.warningText}` : `${t.compound}  |  BAT ${Math.round(t.ersCharge)}%`,
      128,
      112
    );
    this.lcdTexture.needsUpdate = true;
  }

  public runAssertions(): RigAssertionReport {
    this.root.updateMatrixWorld(true);

    const wheelBoxes = [...this.frontTyreMeshes, ...this.rearTyreMeshes].map((m) =>
      new THREE.Box3().setFromObject(m)
    );
    let wheelClear = true;
    const vTmp = new THREE.Vector3();
    for (const sm of this.sidepodMeshes) {
      const posAttr = sm.geometry.getAttribute('position');
      if (!posAttr) continue;
      for (let i = 0; i < posAttr.count; i++) {
        vTmp.fromBufferAttribute(posAttr, i).applyMatrix4(sm.matrixWorld);
        for (const wb of wheelBoxes) {
          if (wb.containsPoint(vTmp)) {
            wheelClear = false;
            break;
          }
        }
        if (!wheelClear) break;
      }
      if (!wheelClear) break;
    }
    if (floorHalfWidthAtZ(1.30) >= 0.57) wheelClear = false;

    const fwBox = new THREE.Box3().setFromObject(this.frontWingMainMesh);
    const flBox = wheelBoxes[0];
    const frontWingClears = fwBox.max.z < flBox.min.z;

    const savedVis = this.cockpitSubRig.visible;
    this.cockpitSubRig.visible = true;
    this.debugCockpitCam.updateMatrixWorld(true);
    this.wheelTiltGroup.updateWorldMatrix(true, false);

    // Measure neutral top brow independent of current wheel spin angle
    this.projVecA.set(0, 0.068, 0.011).applyMatrix4(this.wheelTiltGroup.matrixWorld);
    this.projVecA.project(this.debugCockpitCam);
    const wheelTopScreenY = (this.projVecA.y + 1) * 0.5;
    const wheelInRange = wheelTopScreenY >= 0.28 && wheelTopScreenY <= 0.38;

    this.projVecA.set(-0.0135, 0.76, -0.68).applyMatrix4(this.root.matrixWorld);
    this.projVecB.set(+0.0135, 0.76, -0.68).applyMatrix4(this.root.matrixWorld);
    this.projVecA.project(this.debugCockpitCam);
    this.projVecB.project(this.debugCockpitCam);
    const haloPillarScreenWidth = Math.abs(this.projVecB.x - this.projVecA.x) * 0.5;
    const haloThinEnough = haloPillarScreenWidth < 0.035;

    this.cockpitSubRig.visible = savedVis;

    const allPassed = wheelClear && frontWingClears && wheelInRange && haloThinEnough;
    console.assert(wheelClear, '[CarRig2026] Wheel intersects floor or sidepod!');
    console.assert(frontWingClears, `[CarRig2026] Front wing (${fwBox.max.z.toFixed(3)}) touches front tyre (${flBox.min.z.toFixed(3)})!`);
    console.assert(wheelInRange, `[CarRig2026] Steering wheel top Y (${wheelTopScreenY.toFixed(3)}) outside [0.28, 0.38]!`);
    console.assert(haloThinEnough, `[CarRig2026] Halo pillar width (${haloPillarScreenWidth.toFixed(4)}) exceeds 0.035!`);

    return {
      wheelClearOfFloorAndSidepods: wheelClear,
      frontWingClearsFrontTyre: frontWingClears,
      steeringWheelTopScreenY: wheelTopScreenY,
      steeringWheelInRange: wheelInRange,
      haloPillarScreenWidth,
      haloPillarThinEnough: haloThinEnough,
      allPassed,
    };
  }

  public renderDebugGrid(renderer: THREE.WebGLRenderer, scene: THREE.Scene): readonly string[] {
    const size = new THREE.Vector2();
    renderer.getSize(size);
    const tileW = Math.floor(size.x / 3);
    const tileH = Math.floor(size.y / 2);

    const cams: THREE.Camera[] = [
      this.debugSideCam,
      this.debugTopCam,
      this.debugFrontCam,
      this.debugTCam,
      this.debugCockpitCam,
      this.debugFollowCam,
    ];

    const prevScissor = renderer.getScissorTest();
    const prevHelmet = this.helmetMesh.visible;
    const prevCockpit = this.cockpitSubRig.visible;

    renderer.setScissorTest(true);
    for (let i = 0; i < 6; i++) {
      const col = i % 3;
      const row = 1 - Math.floor(i / 3);
      this.setCockpitActive(i === 4, i === 3);

      if (cams[i] instanceof THREE.PerspectiveCamera) {
        const pc = cams[i] as THREE.PerspectiveCamera;
        pc.aspect = tileW / Math.max(1, tileH);
        pc.updateProjectionMatrix();
      } else {
        const oc = cams[i] as THREE.OrthographicCamera;
        const aspect = tileW / Math.max(1, tileH);
        const halfH = i === 1 ? 2.85 : i === 2 ? 0.90 : 2.30;
        oc.left = -halfH * aspect;
        oc.right = halfH * aspect;
        oc.top = halfH;
        oc.bottom = -halfH;
        oc.updateProjectionMatrix();
      }

      renderer.setViewport(col * tileW, row * tileH, tileW, tileH);
      renderer.setScissor(col * tileW, row * tileH, tileW, tileH);
      renderer.render(scene, cams[i]);
    }

    renderer.setScissorTest(prevScissor);
    renderer.setViewport(0, 0, size.x, size.y);
    this.helmetMesh.visible = prevHelmet;
    this.cockpitSubRig.visible = prevCockpit;
    return DEBUG_TILE_LABELS;
  }

  private trackStrut(a: THREE.Vector3, b: THREE.Vector3, r: number, m: THREE.Material, name: string): THREE.Mesh {
    const mesh = addStrut(a, b, r, m, this.root, name);
    this.createdGeos.push(mesh.geometry);
    return mesh;
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.createdGeos.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.createdMats.push(m);
    return m;
  }

  public dispose(): void {
    for (const g of this.createdGeos) g.dispose();
    for (const m of this.createdMats) m.dispose();
    for (const t of this.createdTextures) t.dispose();
    this.clayMat.dispose();
    this.clayEdgeMat.dispose();
    this.lcdTexture.dispose();
    this.mirrorRtL.dispose();
    this.mirrorRtR.dispose();
    this.carbonTex.dispose();
    this.liveryTex.dispose();
    this.contactShadowTex.dispose();
    this.rearMirrorRenderTarget?.dispose();
  }

  public getTriangleCount(): number {
    let tris = 0;
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh && o.geometry) {
        tris += o.geometry.index ? o.geometry.index.count / 3 : (o.geometry.attributes.position?.count ?? 0) / 3;
      }
    });
    return Math.round(tris);
  }
}