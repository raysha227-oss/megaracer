import * as THREE from 'three';
import type { SurfaceType } from '../physics/types';

export interface TrackSpinePoint {
  x: number;
  y: number;
  z: number;
  bankDeg: number;
  curv: number;
}

export interface TrackSegmentSpec {
  name: string;
  rangeT: [number, number];
  left: string;
  right: string;
  special?: string;
}

export interface TrackKerbSpec {
  startT: number;
  endT: number;
  side: 'left' | 'right' | 'both';
}

export interface TrackBrakingZone {
  corner: string;
  apexT: number;
  boardsSide: 'left' | 'right';
  distancesM: number[];
}

export interface TrackData2026 {
  round: number;
  id: string;
  name: string;
  shortName: string;
  country: string;
  region: string;
  lengthKm: number;
  laps: number;
  direction: 'CW' | 'CCW' | 'FIGURE_8';
  widthM: number;
  lighting: string;
  lightingLabel: string;
  sky: [string, string, string];
  kerbs: [string, string] | string[];
  sectors: [number, number];
  pitLane: {
    side: 'left' | 'right';
    entryT: number;
    entryLineT: number;
    boxStopT: number;
    exitLineT: number;
    speedLimitKmh: number;
    optimalTurnInSpeedKmh?: number;
  };
  segments: TrackSegmentSpec[];
  landmarks: string[];
  cornerKerbs?: TrackKerbSpec[];
  brakingZones?: TrackBrakingZone[];
  trackLimits?: {
    whiteLineMarginMeters: number;
    warningsAllowed: number;
    penaltySeconds: number;
    strictCornersT: Array<[number, number]>;
  };
  aiProfile?: {
    overtakeZonesT: Array<[number, number]>;
    mistakeZonesT: Array<{ t: number; severity?: number; reason?: string }>;
    basePitLossSec: number;
  };
  hasTunnel?: boolean;
  tunnelRangeT?: [number, number] | null;
  spine: TrackSpinePoint[];
}

export interface FrenetSample {
  px: number;
  py: number;
  pz: number;
  tx: number;
  ty: number;
  tz: number;
  rx: number;
  ry: number;
  rz: number;
  yaw: number;
  pitch: number;
  bankRad: number;
  curv: number;
}

export function wrapT(t: number): number {
  const m = t % 1;
  return m < 0 ? m + 1 : m;
}

export function isInRangeT(t: number, start: number, end: number): boolean {
  const wt = wrapT(t);
  const ws = wrapT(start);
  const we = wrapT(end);
  if (ws <= we) return wt >= ws && wt <= we;
  return wt >= ws || wt <= we;
}

export function deltaT(fromT: number, toT: number): number {
  let d = wrapT(toT) - wrapT(fromT);
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return d;
}

export function forwardDeltaT(fromT: number, toT: number): number {
  let d = wrapT(toT) - wrapT(fromT);
  if (d < 0) d += 1;
  return d;
}

interface ParsedSide {
  verge: 'grass' | 'gravel' | 'painted' | 'sand' | 'none';
  barrier: 'concrete' | 'armco' | 'tyrewall';
  treeType: 'pine' | 'palm' | 'eucalyptus' | 'deciduous' | 'none';
  hasGrandstand: boolean;
  hasBuildings: boolean;
}

function parseSideDescriptor(desc: string): ParsedSide {
  const s = (desc || '').toLowerCase();
  return {
    verge: s.includes('gravel')
      ? 'gravel'
      : s.includes('sand') || s.includes('dune')
        ? 'sand'
        : s.includes('painted') || s.includes('cyan') || s.includes('tarmac')
          ? 'painted'
          : s.includes('grass') || s.includes('lawn') || s.includes('park')
            ? 'grass'
            : 'none',
    barrier: s.includes('tyre')
      ? 'tyrewall'
      : s.includes('armco') || s.includes('guard')
        ? 'armco'
        : 'concrete',
    treeType: s.includes('palm')
      ? 'palm'
      : s.includes('pine') || s.includes('forest') || s.includes('arbor') || s.includes('wood')
        ? 'pine'
        : s.includes('eucalyptus') || s.includes('gum')
          ? 'eucalyptus'
          : s.includes('tree') || s.includes('maple') || s.includes('canopy') || s.includes('boulevard')
            ? 'deciduous'
            : 'none',
    hasGrandstand: s.includes('grandstand') || s.includes('stand') || s.includes('stadium'),
    hasBuildings:
      s.includes('building') ||
      s.includes('casino') ||
      s.includes('hotel') ||
      s.includes('pavilion') ||
      s.includes('apartment') ||
      s.includes('hall') ||
      s.includes('tower'),
  };
}

const TEAM_AWNING_COLORS = [
  0x00d2be, // Mercedes
  0xdc0000, // Ferrari
  0x1e3a8a, // Red Bull
  0xff8000, // McLaren
  0x2563eb, // Racing Bulls
  0xec4899, // Alpine
  0xdc2626, // Haas
  0x9ca3af, // Audi
  0x1d4ed8, // Williams
  0x006f62, // Aston Martin
  0xeab308, // Cadillac
];

/**
 * Rich, low-draw-call 2026 F1 Circuit Builder matching the earlier visual baseline:
 * - Crisp blue daylight sky gradient (#3d85c6 -> #b7d7f4 -> #edf4fb) with soft white clouds
 * - Mid-dark grey daylight asphalt (#4a5059) w/ rubbered racing line & aggregate grain (256x256)
 * - Painted white starting grid boxes (20 staggered slots behind t=0) + white pit-lane divider line
 * - Mowed grass stripes (#476b3d, 256x256) + gravel/sand/painted verges
 * - Red-and-white motorsport pit wall + full multi-story white/glass pit building with colored team awnings
 * - Multi-tier dark-roofed grandstands with striped seating texture
 * - Corrugated silver Armco / sponsor panel barriers
 * - Multi-part low-poly tree clusters (trunks + layered crowns)
 * - Overhead start/finish gantry with 5 hanging red lights, 150/100/50 braking boards, apex kerbs
 */
export class TrackRuntime2026 {
  public readonly data: TrackData2026;
  public readonly lengthMeters: number;
  public readonly widthMeters: number;
  public readonly group = new THREE.Group();
  public readonly startLightMats: THREE.MeshBasicMaterial[] = [];

  private readonly lutCount = 960;
  private readonly px = new Float32Array(960);
  private readonly py = new Float32Array(960);
  private readonly pz = new Float32Array(960);
  private readonly tx = new Float32Array(960);
  private readonly ty = new Float32Array(960);
  private readonly tz = new Float32Array(960);
  private readonly rx = new Float32Array(960);
  private readonly ry = new Float32Array(960);
  private readonly rz = new Float32Array(960);
  private readonly bankRad = new Float32Array(960);
  private readonly curv = new Float32Array(960);

  private readonly createdGeos: THREE.BufferGeometry[] = [];
  private readonly createdMats: THREE.Material[] = [];
  private readonly createdTex: THREE.Texture[] = [];
  public readonly isNightTrack: boolean;
  public readonly isStreetCircuit: boolean;
  private readonly maxAniso: number;

  constructor(data: TrackData2026, scene: THREE.Scene, maxAniso = 4) {
    this.data = data;
    this.widthMeters = data.widthM || 12;
    this.maxAniso = Math.min(4, Math.max(1, maxAniso));
    this.isNightTrack =
      data.lighting.includes('night') ||
      data.id === 'singapore' ||
      data.id === 'lasvegas' ||
      data.id === 'lusail';
    this.isStreetCircuit =
      data.id === 'monaco' ||
      data.id === 'baku' ||
      data.id === 'singapore' ||
      data.id === 'lasvegas' ||
      data.id === 'miami' ||
      data.id === 'montreal';

    const pts = data.spine.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    // Centripetal Catmull-Rom prevents cusp/overshoot/pinching on tight F1 hairpins!
    const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);
    const curveLen = curve.getLength();
    this.lengthMeters = Math.max(data.lengthKm * 1000, curveLen * 0.9);

    const up = new THREE.Vector3(0, 1, 0);
    const tmpP = new THREE.Vector3();
    const tmpT = new THREE.Vector3();
    const tmpR = new THREE.Vector3();
    const spineN = data.spine.length;

    for (let i = 0; i < this.lutCount; i++) {
      const t = i / this.lutCount;
      curve.getPointAt(t, tmpP);
      curve.getTangentAt(t, tmpT).normalize();
      tmpR.crossVectors(tmpT, up).normalize();

      this.px[i] = tmpP.x;
      this.py[i] = tmpP.y;
      this.pz[i] = tmpP.z;
      this.tx[i] = tmpT.x;
      this.ty[i] = tmpT.y;
      this.tz[i] = tmpT.z;
      this.rx[i] = tmpR.x;
      this.ry[i] = tmpR.y;
      this.rz[i] = tmpR.z;

      const sIdx = Math.floor(t * spineN) % spineN;
      const nextIdx = (sIdx + 1) % spineN;
      const frac = t * spineN - Math.floor(t * spineN);
      const bankDeg = data.spine[sIdx].bankDeg + (data.spine[nextIdx].bankDeg - data.spine[sIdx].bankDeg) * frac;
      this.bankRad[i] = THREE.MathUtils.degToRad(bankDeg);
    }

    // Compute smooth signed geometric curvature directly from spline tangents (+ = right turn, - = left turn)
    const rawCurv = new Float32Array(this.lutCount);
    const segStepM = Math.max(0.5, this.lengthMeters / this.lutCount);
    for (let i = 0; i < this.lutCount; i++) {
      const iPrev = (i - 2 + this.lutCount) % this.lutCount;
      const iNext = (i + 2) % this.lutCount;
      const dvx = this.tx[iNext] - this.tx[iPrev];
      const dvz = this.tz[iNext] - this.tz[iPrev];
      // Dot with right vector rx,rz gives signed turn rate (+ right, - left)
      rawCurv[i] = (dvx * this.rx[i] + dvz * this.rz[i]) / (4 * segStepM);
    }
    // Gentle 5-tap smoothing eliminates tiny numeric ripple for silky steering/AI
    for (let i = 0; i < this.lutCount; i++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) {
        sum += rawCurv[(i + k + this.lutCount) % this.lutCount];
      }
      this.curv[i] = sum / 5;
    }

    this.buildVisualScene(scene);
  }

  /** Strict spatial clearance test preventing ANY prop, stand, building corner, or tree from sitting inside or blocking another leg of track. */
  public isClearOfTrack(x: number, y: number, z: number, propRadius: number, ownT: number): boolean {
    const minClear = this.widthMeters * 0.5 + propRadius + 5.5;
    const minClearSq = minClear * minClear;
    for (let i = 0; i < this.lutCount; i += 2) {
      const t = i / this.lutCount;
      const arcGap = Math.abs(deltaT(ownT, t));
      if (arcGap < 0.006) continue;
      if (Math.abs(y - this.py[i]) > 10.5) continue; // Allow Suzuka overpass clearance
      const dx = x - this.px[i];
      const dz = z - this.pz[i];
      if (dx * dx + dz * dz < minClearSq) return false;
    }
    return true;
  }

  public sampleAt(t: number, out: FrenetSample): void {
    const wt = wrapT(t);
    const f = wt * this.lutCount;
    const i0 = Math.floor(f) % this.lutCount;
    const i1 = (i0 + 1) % this.lutCount;
    const a = f - Math.floor(f);

    out.px = this.px[i0] + (this.px[i1] - this.px[i0]) * a;
    out.py = this.py[i0] + (this.py[i1] - this.py[i0]) * a;
    out.pz = this.pz[i0] + (this.pz[i1] - this.pz[i0]) * a;

    const tx = this.tx[i0] + (this.tx[i1] - this.tx[i0]) * a;
    const ty = this.ty[i0] + (this.ty[i1] - this.ty[i0]) * a;
    const tz = this.tz[i0] + (this.tz[i1] - this.tz[i0]) * a;
    const tLen = Math.hypot(tx, ty, tz) || 1;
    out.tx = tx / tLen;
    out.ty = ty / tLen;
    out.tz = tz / tLen;

    const rx = this.rx[i0] + (this.rx[i1] - this.rx[i0]) * a;
    const ry = this.ry[i0] + (this.ry[i1] - this.ry[i0]) * a;
    const rz = this.rz[i0] + (this.rz[i1] - this.rz[i0]) * a;
    const rLen = Math.hypot(rx, ry, rz) || 1;
    out.rx = rx / rLen;
    out.ry = ry / rLen;
    out.rz = rz / rLen;

    out.yaw = Math.atan2(-out.tx, -out.tz);
    out.pitch = Math.asin(Math.max(-0.5, Math.min(0.5, out.ty)));
    out.bankRad = this.bankRad[i0] + (this.bankRad[i1] - this.bankRad[i0]) * a;
    out.curv = this.curv[i0] + (this.curv[i1] - this.curv[i0]) * a;
  }

  public getSegmentAt(t: number): TrackSegmentSpec {
    const wt = wrapT(t);
    for (let i = 0; i < this.data.segments.length; i++) {
      const seg = this.data.segments[i];
      if (isInRangeT(wt, seg.rangeT[0], seg.rangeT[1])) return seg;
    }
    return this.data.segments[0];
  }

  public getSurfaceAt(t: number, lateralOffset: number): SurfaceType {
    const wt = wrapT(t);
    const halfW = this.widthMeters * 0.5;
    const absD = Math.abs(lateralOffset);

    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    if (isInRangeT(wt, pit.entryT, pit.exitLineT)) {
      const pitCenter = pitDir * (halfW + 5.2);
      if (Math.abs(lateralOffset - pitCenter) <= 3.2) return 'asphalt';
    }

    if (absD <= halfW) return 'asphalt';

    if (absD <= halfW + 1.15 && this.data.cornerKerbs) {
      const side: 'left' | 'right' = lateralOffset >= 0 ? 'right' : 'left';
      for (let i = 0; i < this.data.cornerKerbs.length; i++) {
        const k = this.data.cornerKerbs[i];
        if ((k.side === side || k.side === 'both') && isInRangeT(wt, k.startT, k.endT)) {
          return 'kerb';
        }
      }
    }

    const seg = this.getSegmentAt(wt);
    const parsed = parseSideDescriptor(lateralOffset >= 0 ? seg.right : seg.left);
    if (parsed.verge === 'gravel') return 'gravel';
    if (parsed.verge === 'sand') return 'sand';
    if (parsed.verge === 'painted') return 'painted';
    if (parsed.verge === 'grass') return 'grass';
    return 'asphalt';
  }

  public isStrictCorner(t: number): boolean {
    const corners = this.data.trackLimits?.strictCornersT;
    if (!corners) return false;
    const wt = wrapT(t);
    for (let i = 0; i < corners.length; i++) {
      if (isInRangeT(wt, corners[i][0], corners[i][1])) return true;
    }
    return false;
  }

  public isInOvertakeZone(t: number): boolean {
    const zones = this.data.aiProfile?.overtakeZonesT;
    if (!zones) return false;
    const wt = wrapT(t);
    for (let i = 0; i < zones.length; i++) {
      if (isInRangeT(wt, zones[i][0], zones[i][1])) return true;
    }
    return false;
  }

  public isInTunnel(t: number): boolean {
    if (!this.data.hasTunnel || !this.data.tunnelRangeT) return false;
    return isInRangeT(t, this.data.tunnelRangeT[0], this.data.tunnelRangeT[1]);
  }

  public updateStartLights(redLitCount: number, isGreen = false): void {
    for (let i = 0; i < this.startLightMats.length; i++) {
      if (isGreen) {
        this.startLightMats[i].color.setHex(0x22c55e);
      } else {
        this.startLightMats[i].color.setHex(i < redLitCount ? 0xef4444 : 0x262626);
      }
    }
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.createdGeos.push(g);
    return g;
  }
  private trackMat<T extends THREE.Material>(m: T): T {
    this.createdMats.push(m);
    return m;
  }
  private trackTex<T extends THREE.Texture>(t: T): T {
    this.createdTex.push(t);
    return t;
  }
  private freezeStatic(obj: THREE.Object3D): void {
    obj.updateMatrix();
    obj.updateMatrixWorld(true);
    obj.matrixAutoUpdate = false;
    obj.matrixWorldAutoUpdate = false;
  }

  private buildVisualScene(scene: THREE.Scene): void {
    // 1. Circuit-authentic sky gradient from tracks2026_detailed.json (clouds on daylight circuits, stars at night!)
    const topHex = this.data.sky?.[0] || (this.isNightTrack ? '#0b101d' : '#3d85c6');
    const midHex = this.data.sky?.[1] || (this.isNightTrack ? '#162238' : '#b7d7f4');
    const horHex = this.data.sky?.[2] || (this.isNightTrack ? '#24344d' : '#edf4fb');
    const skyTex = this.trackTex(createSkyCloudTexture(topHex, midHex, horHex, !this.isNightTrack));
    const skyGeo = this.trackGeo(new THREE.SphereGeometry(2500, 20, 12));
    const skyMesh = new THREE.Mesh(
      skyGeo,
      this.trackMat(new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false }))
    );
    this.freezeStatic(skyMesh);
    this.group.add(skyMesh);

    const fogColor = new THREE.Color(horHex);
    scene.background = fogColor;
    scene.fog = new THREE.FogExp2(fogColor.getHex(), this.isNightTrack ? 0.00084 : 0.00048);

    // 2. Circuit-authentic terrain ground plane (Mediterranean stone, urban slate, desert sand, or mowed grass!)
    const isMonaco = this.data.id === 'monaco';
    const isDesert = this.data.region === 'MIDDLE_EAST' || this.data.id === 'lasvegas';
    const groundTex = this.trackTex(
      this.isNightTrack
        ? createGrassTexture(this.isStreetCircuit ? '#252a34' : '#1d3328', this.isStreetCircuit ? '#2c323e' : '#233d30', this.maxAniso)
        : isMonaco
          ? createGrassTexture('#9c9588', '#8f887b', this.maxAniso)
          : isDesert
            ? createGrassTexture('#cbb793', '#d6c4a0', this.maxAniso)
            : this.isStreetCircuit
              ? createGrassTexture('#7b828e', '#6f7682', this.maxAniso)
              : createGrassTexture('#4b7341', '#56804a', this.maxAniso)
    );
    groundTex.repeat.set(110, 110);
    let minSpineY = 0;
    for (let i = 0; i < this.data.spine.length; i++) {
      if (this.data.spine[i].y < minSpineY) minSpineY = this.data.spine[i].y;
    }
    const groundGeo = this.trackGeo(new THREE.PlaneGeometry(6200, 6200, 1, 1));
    groundGeo.rotateX(-Math.PI / 2);
    const ground = new THREE.Mesh(
      groundGeo,
      this.trackMat(new THREE.MeshLambertMaterial({ map: groundTex, color: 0xffffff }))
    );
    ground.position.y = minSpineY - 3.5;
    this.freezeStatic(ground);
    this.group.add(ground);

    // 3. Daylight Mid-Dark Grey Asphalt (#525863) w/ rubbered line, aggregate grain & banked white edges
    const asphaltTex = this.trackTex(createAsphaltTexture(this.isNightTrack ? '#3f454e' : '#525863', this.maxAniso));
    const halfW = this.widthMeters * 0.5;
    const sampleCount = 480;
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const skirtFloorY = minSpineY - 8.0;

    const roadPos: number[] = [];
    const roadUv: number[] = [];
    const roadIdx: number[] = [];
    const vergePos: number[] = [];
    const vergeCol: number[] = [];
    const vergeIdx: number[] = [];
    const linePos: number[] = [];
    const lineIdx: number[] = [];
    const skirtPos: number[] = [];
    const skirtCol: number[] = [];
    const skirtIdx: number[] = [];

    const s: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
    const cTmp = new THREE.Color();
    let vBase = 0;
    let lBase = 0;
    let skBase = 0;

    for (let i = 0; i <= sampleCount; i++) {
      const t = i / sampleCount;
      this.sampleAt(t, s);
      const bankSin = Math.sin(s.bankRad);
      const rx = s.rx;
      const ry = bankSin;
      const rz = s.rz;

      roadPos.push(
        s.px - rx * halfW, s.py - ry * halfW, s.pz - rz * halfW,
        s.px + rx * halfW, s.py + ry * halfW, s.pz + rz * halfW
      );
      roadUv.push(0, t * (this.lengthMeters / 22), 1, t * (this.lengthMeters / 22));
      if (i < sampleCount) {
        const b = i * 2;
        roadIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }

      const seg = this.getSegmentAt(t);
      const lSpec = parseSideDescriptor(seg.left);
      const rSpec = parseSideDescriptor(seg.right);
      const inPitZone = isInRangeT(t, pit.entryT, pit.exitLineT);
      const tightW = isMonaco ? 1.05 : this.isStreetCircuit ? 1.45 : 2.2;
      const lVergeW = lSpec.verge === 'none' ? tightW : 7.5;
      const rVergeW = rSpec.verge === 'none' ? tightW : 7.5;

      const vergeHex = (v: ParsedSide['verge'], isPitApron: boolean) =>
        isPitApron
          ? 0x5c626d // Concrete/tarmac pit straight apron
          : isMonaco
            ? 0x676b73 // Urban Monte Carlo stone/asphalt edge
            : v === 'gravel'
              ? 0xc8bfa6
              : v === 'sand'
                ? 0xdac89e
                : v === 'painted'
                  ? (this.data.id === 'abudhabi' ? 0x2f8fb5 : 0x5c6b7a)
                  : v === 'grass'
                    ? (this.isNightTrack ? 0x1e382b : 0x4b7040)
                    : 0x606670;

      cTmp.setHex(vergeHex(lSpec.verge, inPitZone && pitDir < 0));
      vergePos.push(
        s.px - rx * (halfW + lVergeW), s.py - ry * (halfW + lVergeW) - 0.03, s.pz - rz * (halfW + lVergeW),
        s.px - rx * (halfW - 0.08), s.py - ry * (halfW - 0.08) - 0.02, s.pz - rz * (halfW - 0.08)
      );
      vergeCol.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);

      cTmp.setHex(vergeHex(rSpec.verge, inPitZone && pitDir > 0));
      vergePos.push(
        s.px + rx * (halfW - 0.08), s.py + ry * (halfW - 0.08) - 0.02, s.pz + rz * (halfW - 0.08),
        s.px + rx * (halfW + rVergeW), s.py + ry * (halfW + rVergeW) - 0.03, s.pz + rz * (halfW + rVergeW)
      );
      vergeCol.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);

      if (i < sampleCount) {
        vergeIdx.push(vBase, vBase + 1, vBase + 4, vBase + 1, vBase + 5, vBase + 4);
        vergeIdx.push(vBase + 2, vBase + 3, vBase + 6, vBase + 3, vBase + 7, vBase + 6);
      }
      vBase += 4;

      // Grounded retaining walls / embankment skirts matching circuit geography!
      const skirtColor = this.isNightTrack
        ? (this.isStreetCircuit ? 0x262c36 : 0x1a2824)
        : isMonaco
          ? 0x878074 // Mediterranean limestone retaining wall supporting Beau Rivage & Casino!
          : isDesert
            ? 0xb59e7a
            : this.isStreetCircuit
              ? 0x6f7580
              : 0x3f5e36;
      const skirtSpread = isMonaco ? 4.5 : 18.0; // Steep retaining drop at Monaco instead of sprawling farm hills
      cTmp.setHex(skirtColor);
      skirtPos.push(
        s.px - rx * (halfW + lVergeW), s.py - ry * (halfW + lVergeW) - 0.05, s.pz - rz * (halfW + lVergeW),
        s.px - rx * (halfW + lVergeW + skirtSpread), skirtFloorY, s.pz - rz * (halfW + lVergeW + skirtSpread),
        s.px + rx * (halfW + rVergeW), s.py + ry * (halfW + rVergeW) - 0.05, s.pz + rz * (halfW + rVergeW),
        s.px + rx * (halfW + rVergeW + skirtSpread), skirtFloorY, s.pz + rz * (halfW + rVergeW + skirtSpread)
      );
      for (let k = 0; k < 4; k++) skirtCol.push(cTmp.r, cTmp.g, cTmp.b);
      if (i < sampleCount) {
        skirtIdx.push(skBase, skBase + 1, skBase + 4, skBase + 1, skBase + 5, skBase + 4);
        skirtIdx.push(skBase + 2, skBase + 3, skBase + 6, skBase + 3, skBase + 7, skBase + 6);
      }
      skBase += 4;

      // Crisp wider 0.22m banking-matched white track-edge lines for far sightlines
      const lo = halfW - 0.36;
      const lw = 0.22;
      linePos.push(
        s.px - rx * (lo + lw), s.py - ry * (lo + lw) + 0.032, s.pz - rz * (lo + lw),
        s.px - rx * lo, s.py - ry * lo + 0.032, s.pz - rz * lo,
        s.px + rx * lo, s.py + ry * lo + 0.032, s.pz + rz * lo,
        s.px + rx * (lo + lw), s.py + ry * (lo + lw) + 0.032, s.pz + rz * (lo + lw)
      );
      if (i < sampleCount) {
        lineIdx.push(lBase, lBase + 1, lBase + 4, lBase + 1, lBase + 5, lBase + 4);
        lineIdx.push(lBase + 2, lBase + 3, lBase + 6, lBase + 3, lBase + 7, lBase + 6);
      }
      lBase += 4;
    }

    const roadGeo = this.trackGeo(new THREE.BufferGeometry());
    roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadPos, 3));
    roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUv, 2));
    roadGeo.setIndex(roadIdx);
    roadGeo.computeVertexNormals();
    const roadMesh = new THREE.Mesh(
      roadGeo,
      this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff, map: asphaltTex }))
    );
    this.freezeStatic(roadMesh);
    this.group.add(roadMesh);

    const vergeGeo = this.trackGeo(new THREE.BufferGeometry());
    vergeGeo.setAttribute('position', new THREE.Float32BufferAttribute(vergePos, 3));
    vergeGeo.setAttribute('color', new THREE.Float32BufferAttribute(vergeCol, 3));
    vergeGeo.setIndex(vergeIdx);
    vergeGeo.computeVertexNormals();
    const vergeMesh = new THREE.Mesh(
      vergeGeo,
      this.trackMat(new THREE.MeshLambertMaterial({ vertexColors: true }))
    );
    this.freezeStatic(vergeMesh);
    this.group.add(vergeMesh);

    const skirtGeo = this.trackGeo(new THREE.BufferGeometry());
    skirtGeo.setAttribute('position', new THREE.Float32BufferAttribute(skirtPos, 3));
    skirtGeo.setAttribute('color', new THREE.Float32BufferAttribute(skirtCol, 3));
    skirtGeo.setIndex(skirtIdx);
    skirtGeo.computeVertexNormals();
    const skirtMesh = new THREE.Mesh(
      skirtGeo,
      this.trackMat(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }))
    );
    this.freezeStatic(skirtMesh);
    this.group.add(skirtMesh);

    const lineGeo = this.trackGeo(new THREE.BufferGeometry());
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
    lineGeo.setIndex(lineIdx);
    const lineMesh = new THREE.Mesh(
      lineGeo,
      this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc }))
    );
    this.freezeStatic(lineMesh);
    this.group.add(lineMesh);

    // 4. Painted White Starting Grid Boxes (20 staggered slots behind t=0!)
    this.buildStartingGridBoxes(s);

    // 5. Pit Lane Asphalt Ribbon + Red-and-White Motorsport Pit Wall + White/Glass Pit Building w/ Colored Awnings!
    this.buildPitComplex(halfW, s);

    // 6. Raised corner-only kerbs
    this.buildCornerKerbs(halfW, s);

    // 7. Circuit-authentic Armco/street walls, braking boards, multi-variety trees, tiered grandstands & urban buildings!
    this.buildInstancedWorld(halfW, s);

    // 8. Overhead Start/Finish Gantry w/ 5 Hanging Red Lights + Tunnel + Landmark
    this.buildStartGantryAndLandmarks(halfW, s);
  }

  private buildStartingGridBoxes(s: FrenetSample): void {
    const pos: number[] = [];
    const idx: number[] = [];
    const dummy = new THREE.Object3D();
    const barGeo = this.trackGeo(new THREE.BoxGeometry(2.35, 0.02, 0.22));
    const sideGeo = this.trackGeo(new THREE.BoxGeometry(0.18, 0.02, 3.0));
    const mat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc }));

    const frontMesh = new THREE.InstancedMesh(barGeo, mat, 20);
    const sideMesh = new THREE.InstancedMesh(sideGeo, mat, 40);
    let si = 0;

    for (let i = 0; i < 20; i++) {
      const backM = (i + 1) * 8.2 + 4;
      const t = wrapT(1.0 - backM / this.lengthMeters);
      const lat = i % 2 === 0 ? -2.8 : 2.8;
      this.sampleAt(t, s);
      const cx = s.px + s.rx * lat;
      const cz = s.pz + s.rz * lat;
      const cy = s.py + 0.032;

      dummy.position.set(cx + s.tx * 2.1, cy, cz + s.tz * 2.1);
      dummy.rotation.set(0, s.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      frontMesh.setMatrixAt(i, dummy.matrix);

      for (const sd of [-1, 1]) {
        dummy.position.set(cx + s.rx * sd * 1.1 + s.tx * 0.65, cy, cz + s.rz * sd * 1.1 + s.tz * 0.65);
        dummy.rotation.set(0, s.yaw, 0);
        dummy.updateMatrix();
        sideMesh.setMatrixAt(si++, dummy.matrix);
      }
    }
    frontMesh.instanceMatrix.needsUpdate = true;
    sideMesh.instanceMatrix.needsUpdate = true;
    frontMesh.frustumCulled = false;
    sideMesh.frustumCulled = false;
    this.freezeStatic(frontMesh);
    this.freezeStatic(sideMesh);
    this.group.add(frontMesh, sideMesh);
    void pos;
    void idx;
  }

  private buildPitComplex(halfW: number, s: FrenetSample): void {
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const spanT = forwardDeltaT(pit.entryT, pit.exitLineT);
    const steps = 48;
    const pPos: number[] = [];
    const pUv: number[] = [];
    const pIdx: number[] = [];
    const wPos: number[] = [];
    const wUv: number[] = [];
    const wIdx: number[] = [];
    const blendPos: number[] = [];
    const blendIdx: number[] = [];
    let blBase = 0;

    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const t = wrapT(pit.entryT + frac * spanT);
      this.sampleAt(t, s);
      const bankSin = Math.sin(s.bankRad);
      const blend = frac < 0.14 ? frac / 0.14 : frac > 0.86 ? (1 - frac) / 0.14 : 1.0;
      const laneOffset = pitDir * (halfW + 1.2 + 4.4 * blend);
      const inner = laneOffset - 2.9;
      const outer = laneOffset + 2.9;

      pPos.push(
        s.px + s.rx * inner, s.py + bankSin * inner + 0.016, s.pz + s.rz * inner,
        s.px + s.rx * outer, s.py + bankSin * outer + 0.016, s.pz + s.rz * outer
      );
      pUv.push(0, frac * 18, 1, frac * 18);
      if (i < steps) {
        const b = i * 2;
        pIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }

      // Crisp white pit-lane blend line along inner pit edge
      const ln = inner + 0.25;
      blendPos.push(
        s.px + s.rx * (ln - 0.12), s.py + bankSin * ln + 0.036, s.pz + s.rz * (ln - 0.12),
        s.px + s.rx * (ln + 0.12), s.py + bankSin * ln + 0.036, s.pz + s.rz * (ln + 0.12)
      );
      if (i < steps) {
        blendIdx.push(blBase, blBase + 1, blBase + 2, blBase + 1, blBase + 3, blBase + 2);
      }
      blBase += 2;

      if (frac >= 0.15 && frac <= 0.85) {
        const wallOff = pitDir * (halfW + 1.85);
        wPos.push(
          s.px + s.rx * wallOff, s.py + bankSin * wallOff, s.pz + s.rz * wallOff,
          s.px + s.rx * wallOff, s.py + bankSin * wallOff + 1.28, s.pz + s.rz * wallOff
        );
        wUv.push(frac * 20, 0, frac * 20, 1);
      }
    }

    const pitAsphaltTex = this.trackTex(createAsphaltTexture('#3a4048', this.maxAniso));
    const pitGeo = this.trackGeo(new THREE.BufferGeometry());
    pitGeo.setAttribute('position', new THREE.Float32BufferAttribute(pPos, 3));
    pitGeo.setAttribute('uv', new THREE.Float32BufferAttribute(pUv, 2));
    pitGeo.setIndex(pIdx);
    pitGeo.computeVertexNormals();
    const pitMesh = new THREE.Mesh(
      pitGeo,
      this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff, map: pitAsphaltTex }))
    );
    this.freezeStatic(pitMesh);
    this.group.add(pitMesh);

    const blendGeo = this.trackGeo(new THREE.BufferGeometry());
    blendGeo.setAttribute('position', new THREE.Float32BufferAttribute(blendPos, 3));
    blendGeo.setIndex(blendIdx);
    const blendLine = new THREE.Mesh(
      blendGeo,
      this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc, side: THREE.DoubleSide }))
    );
    this.freezeStatic(blendLine);
    this.group.add(blendLine);

    const wallPairs = wPos.length / 6;
    for (let i = 0; i < wallPairs - 1; i++) {
      const b = i * 2;
      wIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
    if (wIdx.length > 0) {
      const pitWallTex = this.trackTex(createPitWallTexture(this.maxAniso));
      const wallGeo = this.trackGeo(new THREE.BufferGeometry());
      wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
      wallGeo.setAttribute('uv', new THREE.Float32BufferAttribute(wUv, 2));
      wallGeo.setIndex(wIdx);
      wallGeo.computeVertexNormals();
      const wallMesh = new THREE.Mesh(
        wallGeo,
        this.trackMat(new THREE.MeshLambertMaterial({ map: pitWallTex, side: THREE.DoubleSide }))
      );
      this.freezeStatic(wallMesh);
      this.group.add(wallMesh);
    }

    // Pit Entry Speed-Limit Sign Gantry (e.g. 80 / 60) & Pit Exit Release Light
    const speedLimitTex = this.trackTex(createSignTexture(`${pit.speedLimitKmh}`, '#ffffff', '#dc2626', '#0f172a', this.maxAniso));
    const entrySignGeo = this.trackGeo(new THREE.PlaneGeometry(2.1, 2.1));
    this.sampleAt(pit.entryLineT, s);
    const entryGate = new THREE.Group();
    entryGate.position.set(s.px + s.rx * pitDir * (halfW + 5.2), s.py, s.pz + s.rz * pitDir * (halfW + 5.2));
    entryGate.rotation.set(0, s.yaw, 0);
    const gatePostGeo = this.trackGeo(new THREE.BoxGeometry(0.28, 4.4, 0.28));
    const gateMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b }));
    const gL = new THREE.Mesh(gatePostGeo, gateMat); gL.position.set(-2.9, 2.2, 0);
    const gR = new THREE.Mesh(gatePostGeo, gateMat); gR.position.set(2.9, 2.2, 0);
    const gBar = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(6.1, 0.42, 0.35)), gateMat); gBar.position.set(0, 4.3, 0);
    const signMesh = new THREE.Mesh(entrySignGeo, this.trackMat(new THREE.MeshBasicMaterial({ map: speedLimitTex, side: THREE.DoubleSide })));
    signMesh.position.set(0, 4.4, 0.22);
    entryGate.add(gL, gR, gBar, signMesh);
    this.freezeStatic(entryGate);
    this.group.add(entryGate);

    // Pit Exit green release signal lamp
    this.sampleAt(pit.exitLineT, s);
    const exitPole = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.24, 3.6, 0.24)), gateMat);
    exitPole.position.set(s.px + s.rx * pitDir * (halfW + 2.2), s.py + 1.8, s.pz + s.rz * pitDir * (halfW + 2.2));
    const exitLamp = new THREE.Mesh(this.trackGeo(new THREE.CircleGeometry(0.32, 10)), this.trackMat(new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide })));
    exitLamp.position.set(s.px + s.rx * pitDir * (halfW + 2.2), s.py + 3.4, s.pz + s.rz * pitDir * (halfW + 2.2));
    exitLamp.rotation.y = s.yaw;
    this.freezeStatic(exitPole); this.freezeStatic(exitLamp);
    this.group.add(exitPole, exitLamp);

    // Full Multi-Story White/Glass Pit Building + Team Awnings + Painted Boxes + Overhead Booms + Pit Crew!
    const pitBuildingTex = this.trackTex(createPitBuildingTexture(this.maxAniso));
    const bGeo = this.trackGeo(new THREE.BoxGeometry(10.5, 9.8, 22));
    const bMat = this.trackMat(new THREE.MeshLambertMaterial({ map: pitBuildingTex, color: 0xffffff }));
    const aGeo = this.trackGeo(new THREE.BoxGeometry(2.8, 0.55, 19.5));
    const aMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    const boxGeo = this.trackGeo(new THREE.PlaneGeometry(3.2, 6.2));
    boxGeo.rotateX(-Math.PI / 2);
    const boxMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.52 }));
    const boomGeo = this.trackGeo(new THREE.BoxGeometry(3.8, 0.16, 0.28));
    const crewGeo = this.trackGeo(new THREE.CylinderGeometry(0.24, 0.30, 1.48, 6));
    const crewMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }));

    const numGarages = 11;
    const validGarages: Array<{ g: number; bx: number; bz: number; ax: number; az: number; px: number; pz: number; py: number; yaw: number; hex: number; rx: number; rz: number }> = [];
    for (let g = 0; g < numGarages; g++) {
      const frac = 0.22 + (g / (numGarages - 1)) * 0.56;
      const t = wrapT(pit.entryT + frac * spanT);
      this.sampleAt(t, s);
      const bx = s.px + s.rx * pitDir * (halfW + 14.0);
      const bz = s.pz + s.rz * pitDir * (halfW + 14.0);
      if (!this.isClearOfTrack(bx, s.py, bz, 8.5, t)) continue;
      validGarages.push({
        g, bx, bz,
        ax: s.px + s.rx * pitDir * (halfW + 8.6),
        az: s.pz + s.rz * pitDir * (halfW + 8.6),
        px: s.px + s.rx * pitDir * (halfW + 5.2),
        pz: s.pz + s.rz * pitDir * (halfW + 5.2),
        py: s.py, yaw: s.yaw,
        hex: TEAM_AWNING_COLORS[g % TEAM_AWNING_COLORS.length],
        rx: s.rx, rz: s.rz,
      });
    }

    if (validGarages.length > 0) {
      const bMesh = new THREE.InstancedMesh(bGeo, bMat, validGarages.length);
      const aMesh = new THREE.InstancedMesh(aGeo, aMat, validGarages.length);
      const boxMesh = new THREE.InstancedMesh(boxGeo, boxMat, validGarages.length);
      const boomMesh = new THREE.InstancedMesh(boomGeo, gateMat, validGarages.length);
      const crewMesh = new THREE.InstancedMesh(crewGeo, crewMat, validGarages.length * 4);
      const dummy = new THREE.Object3D();
      const col = new THREE.Color();
      let ci = 0;

      for (let i = 0; i < validGarages.length; i++) {
        const vg = validGarages[i];
        dummy.position.set(vg.bx, vg.py + 4.9, vg.bz);
        dummy.rotation.set(0, vg.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        bMesh.setMatrixAt(i, dummy.matrix);

        dummy.position.set(vg.ax, vg.py + 3.85, vg.az);
        dummy.rotation.set(0, vg.yaw, 0);
        dummy.updateMatrix();
        aMesh.setMatrixAt(i, dummy.matrix);
        aMesh.setColorAt(i, col.setHex(vg.hex));

        // Painted pit box rectangle
        dummy.position.set(vg.px, vg.py + 0.032, vg.pz);
        dummy.rotation.set(0, vg.yaw, 0);
        dummy.updateMatrix();
        boxMesh.setMatrixAt(i, dummy.matrix);

        // Overhead pit-stop gantry boom swinging out from garage
        dummy.position.set(vg.px + vg.rx * pitDir * 1.4, vg.py + 3.35, vg.pz + vg.rz * pitDir * 1.4);
        dummy.rotation.set(0, vg.yaw, 0);
        dummy.updateMatrix();
        boomMesh.setMatrixAt(i, dummy.matrix);

        // 4 stylized pit crew figures standing ready in garage apron
        for (let m = 0; m < 4; m++) {
          const latShift = (m - 1.5) * 1.4;
          dummy.position.set(
            vg.ax - vg.rx * pitDir * 0.8 + Math.sin(vg.yaw) * latShift,
            vg.py + 0.74,
            vg.az - vg.rz * pitDir * 0.8 + Math.cos(vg.yaw) * latShift
          );
          dummy.rotation.set(0, vg.yaw, 0);
          dummy.updateMatrix();
          crewMesh.setMatrixAt(ci, dummy.matrix);
          crewMesh.setColorAt(ci, col.setHex(vg.hex));
          ci++;
        }
      }
      bMesh.instanceMatrix.needsUpdate = true;
      aMesh.instanceMatrix.needsUpdate = true;
      boxMesh.instanceMatrix.needsUpdate = true;
      boomMesh.instanceMatrix.needsUpdate = true;
      crewMesh.instanceMatrix.needsUpdate = true;
      if (aMesh.instanceColor) aMesh.instanceColor.needsUpdate = true;
      if (crewMesh.instanceColor) crewMesh.instanceColor.needsUpdate = true;
      for (const m of [bMesh, aMesh, boxMesh, boomMesh, crewMesh]) {
        m.frustumCulled = false;
        this.freezeStatic(m);
      }
      this.group.add(bMesh, aMesh, boxMesh, boomMesh, crewMesh);
    }

    // Painted bold pit-entry guide chevrons leading into pit opening
    const entryChevGeo = this.trackGeo(new THREE.BoxGeometry(0.45, 0.03, 3.2));
    const entryChevMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xfacc15 }));
    for (let k = 0; k < 3; k++) {
      this.sampleAt(wrapT(pit.entryT - 0.014 + k * 0.008), s);
      const ch = new THREE.Mesh(entryChevGeo, entryChevMat);
      ch.position.set(s.px + s.rx * pitDir * (halfW - 1.4), s.py + 0.04, s.pz + s.rz * pitDir * (halfW - 1.4));
      ch.rotation.set(0, s.yaw - pitDir * 0.35, 0);
      this.freezeStatic(ch);
      this.group.add(ch);
    }
  }

  private buildCornerKerbs(halfW: number, s: FrenetSample): void {
    const kerbs = this.data.cornerKerbs;
    if (!kerbs || kerbs.length === 0) return;

    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const c1 = new THREE.Color(this.data.kerbs[0] || '#dc2626');
    const c2 = new THREE.Color(this.data.kerbs[1] || '#ffffff');
    let base = 0;

    for (const k of kerbs) {
      const span = forwardDeltaT(k.startT, k.endT);
      const segs = Math.max(6, Math.round(span * 360));
      const sides = k.side === 'both' ? [-1, 1] : [k.side === 'right' ? 1 : -1];

      for (const dir of sides) {
        for (let i = 0; i < segs; i++) {
          const t0 = wrapT(k.startT + (i / segs) * span);
          const t1 = wrapT(k.startT + ((i + 1) / segs) * span);
          const c = i % 2 === 0 ? c1 : c2;

          this.sampleAt(t0, s);
          const b0 = Math.sin(s.bankRad);
          const i0x = s.px + s.rx * dir * (halfW - 0.1);
          const i0z = s.pz + s.rz * dir * (halfW - 0.1);
          const o0x = s.px + s.rx * dir * (halfW + 1.25);
          const o0z = s.pz + s.rz * dir * (halfW + 1.25);
          const y0i = s.py + b0 * dir * (halfW - 0.1) + 0.052;
          const y0o = s.py + b0 * dir * (halfW + 1.25) + 0.082;

          this.sampleAt(t1, s);
          const b1 = Math.sin(s.bankRad);
          const i1x = s.px + s.rx * dir * (halfW - 0.1);
          const i1z = s.pz + s.rz * dir * (halfW - 0.1);
          const o1x = s.px + s.rx * dir * (halfW + 1.25);
          const o1z = s.pz + s.rz * dir * (halfW + 1.25);
          const y1i = s.py + b1 * dir * (halfW - 0.1) + 0.052;
          const y1o = s.py + b1 * dir * (halfW + 1.25) + 0.082;

          pos.push(i0x, y0i, i0z, o0x, y0o, o0z, i1x, y1i, i1z, o1x, y1o, o1z);
          for (let k4 = 0; k4 < 4; k4++) col.push(c.r, c.g, c.b);
          idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
          base += 4;
        }
      }
    }

    if (idx.length === 0) return;
    const geo = this.trackGeo(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(
      geo,
      this.trackMat(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }))
    );
    this.freezeStatic(mesh);
    this.group.add(mesh);
  }

  private buildInstancedWorld(halfW: number, s: FrenetSample): void {
    const barrierData: Array<{ x: number; y: number; z: number; yaw: number; len: number; hex: number }> = [];
    const boardData: Array<{ x: number; y: number; z: number; yaw: number; hex: number }> = [];
    const treeData: Array<{ x: number; y: number; z: number; sx: number; sy: number; hex: number }> = [];
    const standData: Array<{ x: number; y: number; z: number; yaw: number; dir: number; sx: number; sy: number; sz: number }> = [];
    const bldgData: Array<{ x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; hex: number }> = [];

    const samples = 140;
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;

    const isMonaco = this.data.id === 'monaco';
    const tightOff = isMonaco ? 1.05 : this.isStreetCircuit ? 1.45 : 2.2;

    // Helper: smooth continuous barrier offset that curves gracefully around pit lane
    const computeBarrierOffset = (t: number, dir: number): number => {
      const seg = this.getSegmentAt(t);
      const spec = parseSideDescriptor(dir < 0 ? seg.left : seg.right);
      let baseOff = spec.verge === 'none' ? halfW + tightOff : halfW + 7.2;
      if (dir === pitDir && isInRangeT(t, pit.entryT, pit.exitLineT)) {
        baseOff = halfW + 9.2;
      }
      return baseOff;
    };

    // Build smooth 480-segment continuous CURVED banked barrier ribbons + catchfence (ZERO hairpin gaps!)
    const ribbonSteps = 480;
    const rawOffsetsL = new Float32Array(ribbonSteps + 1);
    const rawOffsetsR = new Float32Array(ribbonSteps + 1);
    for (let i = 0; i <= ribbonSteps; i++) {
      const t = i / ribbonSteps;
      rawOffsetsL[i] = computeBarrierOffset(t, -1);
      rawOffsetsR[i] = computeBarrierOffset(t, 1);
    }

    const barrierTex = this.trackTex(
      isMonaco
        ? createMonacoArmcoTexture(this.maxAniso)
        : this.isStreetCircuit
          ? createStreetBarrierTexture(this.maxAniso)
          : createArmcoTexture(this.maxAniso)
    );
    const barrierMat = this.trackMat(new THREE.MeshLambertMaterial({ map: barrierTex, side: THREE.DoubleSide }));
    const fenceTex = this.trackTex(createCatchfenceTexture(this.maxAniso));
    const fenceMat = this.trackMat(
      new THREE.MeshBasicMaterial({ map: fenceTex, transparent: true, opacity: isMonaco ? 0.36 : 0.56, side: THREE.DoubleSide, depthWrite: false })
    );

    const flushRibbon = (
      bPos: number[], bUv: number[], bIdx: number[], bPairs: number,
      fPos: number[], fUv: number[], fIdx: number[], fPairs: number
    ): void => {
      if (bPairs > 1) {
        for (let j = 0; j < bPairs - 1; j++) {
          const b = j * 2;
          bIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
        const bGeo = this.trackGeo(new THREE.BufferGeometry());
        bGeo.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
        bGeo.setAttribute('uv', new THREE.Float32BufferAttribute(bUv, 2));
        bGeo.setIndex(bIdx);
        bGeo.computeVertexNormals();
        const bMesh = new THREE.Mesh(bGeo, barrierMat);
        this.freezeStatic(bMesh);
        this.group.add(bMesh);
      }
      if (fPairs > 1) {
        for (let j = 0; j < fPairs - 1; j++) {
          const b = j * 2;
          fIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
        const fGeo = this.trackGeo(new THREE.BufferGeometry());
        fGeo.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
        fGeo.setAttribute('uv', new THREE.Float32BufferAttribute(fUv, 2));
        fGeo.setIndex(fIdx);
        const fMesh = new THREE.Mesh(fGeo, fenceMat);
        this.freezeStatic(fMesh);
        this.group.add(fMesh);
      }
    };

    for (const side of [
      { dir: -1, raw: rawOffsetsL },
      { dir: 1, raw: rawOffsetsR },
    ]) {
      const bPos: number[] = [];
      const bUv: number[] = [];
      const bIdx: number[] = [];
      const fPos: number[] = [];
      const fUv: number[] = [];
      const fIdx: number[] = [];
      let bPairs = 0;
      let fPairs = 0;

      for (let i = 0; i <= ribbonSteps; i++) {
        const t = i / ribbonSteps;
        const inPitOpening = side.dir === pitDir && isInRangeT(t, pit.entryT, pit.exitLineT);
        // Smoothly average offsets over neighbors so transitions curve naturally instead of jumping
        let off = 0;
        for (let k = -6; k <= 6; k++) {
          const idx = ((i + k) % ribbonSteps + ribbonSteps) % ribbonSteps;
          off += side.raw[idx];
        }
        off /= 13;

        this.sampleAt(t, s);
        // Only pull barrier gently tighter at extreme hairpins instead of deleting cliff walls!
        const bankSin = Math.sin(s.bankRad);
        let useOff = off;
        let bx = s.px + s.rx * side.dir * useOff;
        let bz = s.pz + s.rz * side.dir * useOff;
        let by = s.py + bankSin * side.dir * useOff;
        if (!inPitOpening && !this.isClearOfTrack(bx, by, bz, 0.25, t)) {
          useOff = halfW + 0.90;
          bx = s.px + s.rx * side.dir * useOff;
          bz = s.pz + s.rz * side.dir * useOff;
          by = s.py + bankSin * side.dir * useOff;
        }
        const u = t * (this.lengthMeters / (isMonaco ? 9 : 12));
        const inHarborOpen = isMonaco && side.dir < 0 && t > 0.66 && t < 0.90;
        const wallH = isMonaco ? (inHarborOpen ? 1.02 : 1.18) : this.isStreetCircuit ? 1.32 : 1.22;

        if (!inPitOpening) {
          bPos.push(bx, by - 0.18, bz, bx, by + wallH, bz);
          bUv.push(u, 0, u, 1);
          bPairs++;
          if (!inHarborOpen) {
            fPos.push(bx, by + wallH, bz, bx, by + wallH + 1.75, bz);
            fUv.push(u * 1.4, 0, u * 1.4, 1);
            fPairs++;
          } else if (fPairs > 0) {
            flushRibbon([], [], [], 0, fPos, fUv, fIdx, fPairs);
            fPos.length = 0; fUv.length = 0; fIdx.length = 0; fPairs = 0;
          }
        } else if (bPairs > 0 || fPairs > 0) {
          flushRibbon(bPos, bUv, bIdx, bPairs, fPos, fUv, fIdx, fPairs);
          bPos.length = 0; bUv.length = 0; bIdx.length = 0; bPairs = 0;
          fPos.length = 0; fUv.length = 0; fIdx.length = 0; fPairs = 0;
        }
      }
      flushRibbon(bPos, bUv, bIdx, bPairs, fPos, fUv, fIdx, fPairs);
    }

    void barrierData;

    // Corner continuation chevron boards (`>>>` / `<<<` high-contrast yellow/black on outside of corners!)
    const chevDataR: Array<{ x: number; y: number; z: number; yaw: number }> = [];
    const chevDataL: Array<{ x: number; y: number; z: number; yaw: number }> = [];

    for (let i = 0; i < samples; i++) {
      const t = i / samples;
      this.sampleAt(t, s);
      const seg = this.getSegmentAt(t);
      const lSpec = parseSideDescriptor(seg.left);
      const rSpec = parseSideDescriptor(seg.right);
      const inPit = isInRangeT(t, pit.entryT, pit.exitLineT);

      // Outside-corner chevron sightline boards (reads curves 250m+ ahead!)
      if (Math.abs(s.curv) > 0.0052 && i % 2 === 0) {
        const outDir = s.curv > 0 ? -1 : 1; // Right turn -> outside barrier is LEFT (-1)
        const cOff = computeBarrierOffset(t, outDir) - 0.15;
        const cx = s.px + s.rx * outDir * cOff;
        const cz = s.pz + s.rz * outDir * cOff;
        const cy = s.py + Math.sin(s.bankRad) * outDir * cOff + 1.55;
        if (!(inPit && outDir === pitDir) && this.isClearOfTrack(cx, cy, cz, 0.4, t)) {
          if (s.curv > 0) chevDataR.push({ x: cx, y: cy, z: cz, yaw: s.yaw + Math.PI * 0.08 });
          else chevDataL.push({ x: cx, y: cy, z: cz, yaw: s.yaw - Math.PI * 0.08 });
        }
      }

      for (const side of [
        { dir: -1, spec: lSpec },
        { dir: 1, spec: rSpec },
      ]) {
        const isPitSide = side.dir === pitDir;
        const bOff = computeBarrierOffset(t, side.dir);

        // Multi-part cluster trees (STRICTLY clearance-checked & grounded on slope/bank plane!)
        if (side.spec.treeType !== 'none' && !side.spec.hasGrandstand && i % 2 === 0 && !(inPit && isPitSide)) {
          for (let c = 0; c < 2; c++) {
            const tOff = bOff + 9 + ((i * 7 + c * 9) % 18);
            const tx = s.px + s.rx * side.dir * tOff + s.tx * (c * 6 - 3);
            const tz = s.pz + s.rz * side.dir * tOff + s.tz * (c * 6 - 3);
            const slopeY = s.py + Math.sin(s.bankRad) * side.dir * tOff - 0.55;
            if (!this.isClearOfTrack(tx, slopeY, tz, 4.8, t)) continue;
            const h = side.spec.treeType === 'palm' ? 10.5 : side.spec.treeType === 'pine' ? 13.0 : 9.5;
            const hex =
              side.spec.treeType === 'pine'
                ? (c === 0 ? 0x1e4a31 : 0x285c3d)
                : side.spec.treeType === 'palm'
                  ? 0x2d8a4e
                  : (c === 0 ? 0x386e3c : 0x468049);
            treeData.push({
              x: tx,
              y: slopeY,
              z: tz,
              sx: side.spec.treeType === 'palm' ? 2.1 : 3.6,
              sy: h * (c === 0 ? 1.0 : 0.84),
              hex,
            });
          }
        }

        // Multi-tier dark-roofed grandstands (full bounding-diagonal clearance check!)
        if ((side.spec.hasGrandstand || (inPit && !isPitSide)) && i % 4 === 0 && !(inPit && isPitSide)) {
          const gOff = bOff + 18.5;
          const gx = s.px + s.rx * side.dir * gOff;
          const gz = s.pz + s.rz * side.dir * gOff;
          if (this.isClearOfTrack(gx, s.py, gz, 21.5, t)) {
            standData.push({
              x: gx,
              y: s.py,
              z: gz,
              yaw: s.yaw,
              dir: side.dir,
              sx: 12.0,
              sy: 8.8,
              sz: 32,
            });
          }
        } else if (side.spec.hasBuildings && i % 5 === 0 && !(inPit && isPitSide)) {
          const bH = isMonaco ? 13 + ((i * 7) % 16) : this.isStreetCircuit ? 18 + ((i * 13) % 28) : 12 + ((i * 9) % 14);
          const bW = isMonaco ? 10 + ((i * 3) % 6) : 11 + ((i * 5) % 9);
          const bD = 15 + ((i * 7) % 9);
          const halfDiag = Math.hypot(bW * 0.5, bD * 0.5) + 2.5;
          const gOff = bOff + (isMonaco ? 14.0 : 22.5) + bW * 0.35;
          const gx = s.px + s.rx * side.dir * gOff;
          const gz = s.pz + s.rz * side.dir * gOff;
          const monacoPalette = [0xf3e8d2, 0xd9a786, 0xe8d0a3, 0xd6cfc2, 0xf6efe3];
          const euroPalette = [0xe2ddd2, 0xcfd4dc, 0xdcd2c4, 0xbec7d2];
          const cityPalette = this.isNightTrack ? [0x334155, 0x263954, 0x3b4d68, 0x1e293b] : [0xd2dce8, 0xb9c7d9, 0xe5e9f0, 0xa8b8cc];
          const bHex = isMonaco
            ? monacoPalette[i % monacoPalette.length]
            : this.isStreetCircuit
              ? cityPalette[i % cityPalette.length]
              : euroPalette[i % euroPalette.length];
          if (this.isClearOfTrack(gx, s.py, gz, halfDiag, t)) {
            bldgData.push({
              x: gx,
              y: s.py + bH * 0.5 - 2.2,
              z: gz,
              yaw: s.yaw + (isMonaco ? 0 : ((i % 3) - 1) * 0.04),
              sx: bW,
              sy: bH + 4.4,
              sz: bD,
              hex: bHex,
            });
          }
        }
      }
    }

    // 150 / 100 / 50 braking boards (numbered CanvasTextures + real planted posts!)
    const boardBuckets: Record<number, Array<{ x: number; y: number; z: number; yaw: number }>> = { 150: [], 100: [], 50: [] };
    if (this.data.brakingZones) {
      for (const bz of this.data.brakingZones) {
        const dir = bz.boardsSide === 'right' ? 1 : -1;
        for (const d of bz.distancesM ?? [150, 100, 50]) {
          const bt = wrapT(bz.apexT - d / this.lengthMeters);
          this.sampleAt(bt, s);
          const edgeOff = halfW + (isMonaco ? 1.35 : 2.6);
          const bx = s.px + s.rx * dir * edgeOff;
          const bzPos = s.pz + s.rz * dir * edgeOff;
          const by = s.py + Math.sin(s.bankRad) * dir * edgeOff + 1.35;
          const key = d >= 125 ? 150 : d >= 75 ? 100 : 50;
          // Slight toe-in facing oncoming drivers cleanly
          const faceYaw = s.yaw + dir * -0.14;
          boardBuckets[key].push({ x: bx, y: by, z: bzPos, yaw: faceYaw });
          boardData.push({ x: bx, y: by, z: bzPos, yaw: faceYaw, hex: 0xffffff });
        }
      }
    }

    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    void boardData;

    // Braking distance boards with crisp 150 / 100 / 50 numbers + planted steel mounting posts!
    const boardGeo = this.trackGeo(new THREE.BoxGeometry(1.55, 1.05, 0.14));
    const postGeo = this.trackGeo(new THREE.BoxGeometry(0.10, 2.8, 0.10));
    const postMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 }));
    const allBoards: Array<{ x: number; y: number; z: number; yaw: number }> = [];
    for (const dist of [150, 100, 50] as const) {
      const list = boardBuckets[dist];
      if (list.length === 0) continue;
      const bg = dist === 150 ? '#f8fafc' : dist === 100 ? '#fde047' : '#f97316';
      const fg = '#0f172a';
      const bTex = this.trackTex(createSignTexture(`${dist}`, bg, '#0f172a', fg, this.maxAniso));
      const bMat = this.trackMat(new THREE.MeshBasicMaterial({ map: bTex }));
      const mesh = new THREE.InstancedMesh(boardGeo, bMat, list.length);
      for (let i = 0; i < list.length; i++) {
        dummy.position.set(list[i].x, list[i].y, list[i].z);
        dummy.rotation.set(0, list[i].yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        allBoards.push(list[i]);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      this.freezeStatic(mesh);
      this.group.add(mesh);
    }
    if (allBoards.length > 0) {
      const postMesh = new THREE.InstancedMesh(postGeo, postMat, allBoards.length * 2);
      let pi = 0;
      for (let i = 0; i < allBoards.length; i++) {
        const b = allBoards[i];
        const cy = Math.cos(b.yaw), sy = Math.sin(b.yaw);
        for (const ox of [-0.52, 0.52]) {
          dummy.position.set(b.x + ox * cy, b.y - 1.55, b.z - ox * sy);
          dummy.rotation.set(0, b.yaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          postMesh.setMatrixAt(pi++, dummy.matrix);
        }
      }
      postMesh.instanceMatrix.needsUpdate = true;
      postMesh.frustumCulled = false;
      this.freezeStatic(postMesh);
      this.group.add(postMesh);
    }

    // Outside corner continuation chevrons (`>>>` / `<<<` high-contrast sightlines!)
    const chevGeo = this.trackGeo(new THREE.PlaneGeometry(2.4, 0.95));
    for (const cfg of [
      { list: chevDataR, dir: 'right' as const },
      { list: chevDataL, dir: 'left' as const },
    ]) {
      if (cfg.list.length === 0) continue;
      const chevTex = this.trackTex(createChevronTexture(cfg.dir, this.maxAniso));
      const chevMat = this.trackMat(new THREE.MeshBasicMaterial({ map: chevTex, side: THREE.DoubleSide }));
      const mesh = new THREE.InstancedMesh(chevGeo, chevMat, cfg.list.length);
      for (let i = 0; i < cfg.list.length; i++) {
        dummy.position.set(cfg.list[i].x, cfg.list[i].y, cfg.list[i].z);
        dummy.rotation.set(0, cfg.list[i].yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      this.freezeStatic(mesh);
      this.group.add(mesh);
    }

    // Deep-rooted organic trees (roots extend 4.4m underground so trees NEVER float on slopes!)
    if (treeData.length > 0) {
      const trunkGeo = this.trackGeo(new THREE.CylinderGeometry(0.22, 0.46, 8.6, 7));
      const trunkMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x563d2d }));
      const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, treeData.length);

      const useConifers = this.data.id === 'spa' || this.data.id === 'spielberg' || this.data.id === 'suzuka';
      const crownGeo = this.trackGeo(
        useConifers ? new THREE.ConeGeometry(1.0, 2.2, 8) : new THREE.DodecahedronGeometry(1.0, 1)
      );
      const crownMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }));
      const crownMesh = new THREE.InstancedMesh(crownGeo, crownMat, treeData.length * 3);

      let ci = 0;
      for (let i = 0; i < treeData.length; i++) {
        const tr = treeData[i];
        const jScale = 0.85 + ((i * 37) % 10) * 0.036;
        // Trunk centered at y - 0.1 so bottom reaches y - 4.4m cleanly into ANY slope/embankment!
        dummy.position.set(tr.x, tr.y - 0.1 * jScale, tr.z);
        dummy.rotation.set(0, (i * 1.37) % (Math.PI * 2), 0);
        dummy.scale.set(jScale, jScale, jScale);
        dummy.updateMatrix();
        trunkMesh.setMatrixAt(i, dummy.matrix);

        if (useConifers) {
          for (const [hFrac, wMult, hMult, lShift] of [[0.38, 0.96, 0.34, -0.02], [0.62, 0.72, 0.29, 0.015], [0.84, 0.48, 0.24, 0.045]] as const) {
            dummy.position.set(tr.x, tr.y + tr.sy * hFrac * jScale, tr.z);
            dummy.rotation.set(0, i * 0.9 + hFrac * 4, 0);
            dummy.scale.set(tr.sx * wMult * jScale, tr.sy * hMult * jScale, tr.sx * wMult * jScale);
            dummy.updateMatrix();
            crownMesh.setMatrixAt(ci, dummy.matrix);
            crownMesh.setColorAt(ci, col.setHex(tr.hex).offsetHSL(0, 0, lShift));
            ci++;
          }
        } else {
          for (const [ox, oz, hFrac, wMult, hMult, lShift] of [[0, 0, 0.48, 0.95, 0.32, -0.02], [1.15, 0.65, 0.66, 0.76, 0.27, 0.025], [-0.95, -0.55, 0.76, 0.62, 0.24, 0.05]] as const) {
            const sgn = i % 2 === 0 ? 1 : -1;
            dummy.position.set(tr.x + ox * sgn, tr.y + tr.sy * hFrac * jScale, tr.z + oz * sgn);
            dummy.rotation.set(0, i * 1.1 + hFrac * 3, 0);
            dummy.scale.set(tr.sx * wMult * jScale, tr.sy * hMult * jScale, tr.sx * wMult * jScale);
            dummy.updateMatrix();
            crownMesh.setMatrixAt(ci, dummy.matrix);
            crownMesh.setColorAt(ci, col.setHex(tr.hex).offsetHSL(0.01, 0, lShift));
            ci++;
          }
        }
      }
      trunkMesh.instanceMatrix.needsUpdate = true;
      crownMesh.instanceMatrix.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      trunkMesh.frustumCulled = false;
      crownMesh.frustumCulled = false;
      this.freezeStatic(trunkMesh);
      this.freezeStatic(crownMesh);
      this.group.add(trunkMesh, crownMesh);
    }

    // Tiered Dark-Roofed Grandstands with Striped Seating Texture (2 draw calls: bowl + roof!)
    if (standData.length > 0) {
      const seatTex = this.trackTex(createGrandstandSeatingTexture(this.maxAniso));
      const seatGeo = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
      const seatMat = this.trackMat(new THREE.MeshLambertMaterial({ map: seatTex, color: 0xffffff }));
      const seatMesh = new THREE.InstancedMesh(seatGeo, seatMat, standData.length);

      const roofGeo = this.trackGeo(new THREE.BoxGeometry(1.18, 0.55, 1.02));
      const roofMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xe2e8f0 }));
      const roofMesh = new THREE.InstancedMesh(roofGeo, roofMat, standData.length);

      for (let i = 0; i < standData.length; i++) {
        const g = standData[i];
        dummy.position.set(g.x, g.y + g.sy * 0.5 - 2.6, g.z);
        dummy.rotation.set(0, g.yaw, 0);
        dummy.scale.set(g.sx, g.sy + 5.2, g.sz);
        dummy.updateMatrix();
        seatMesh.setMatrixAt(i, dummy.matrix);

        dummy.position.set(g.x - g.dir * 1.4, g.y + g.sy + 1.2, g.z);
        dummy.rotation.set(0, g.yaw, g.dir * -0.14);
        dummy.scale.set(g.sx, 1, g.sz);
        dummy.updateMatrix();
        roofMesh.setMatrixAt(i, dummy.matrix);
      }
      seatMesh.instanceMatrix.needsUpdate = true;
      roofMesh.instanceMatrix.needsUpdate = true;
      seatMesh.frustumCulled = false;
      roofMesh.frustumCulled = false;
      this.freezeStatic(seatMesh);
      this.freezeStatic(roofMesh);
      this.group.add(seatMesh, roofMesh);
    }

    // Distinct Regional City & Trackside Architecture + Roof Caps / Penthouses (zero garage shutters on skyscrapers!)
    if (bldgData.length > 0) {
      const archStyle = isMonaco
        ? 'monaco'
        : this.isStreetCircuit
          ? 'glass_tower'
          : 'classic_europe';
      const bTex = this.trackTex(createCityArchitectureTexture(archStyle, this.maxAniso, this.isNightTrack));
      const geo = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
      const mat = this.trackMat(new THREE.MeshLambertMaterial({ map: bTex, color: 0xffffff }));
      const mesh = new THREE.InstancedMesh(geo, mat, bldgData.length);

      const roofColor = isMonaco ? 0xb45338 : this.isNightTrack ? 0x1e293b : 0x64748b;
      const capGeo = this.trackGeo(isMonaco ? new THREE.BoxGeometry(1.06, 0.9, 1.06) : new THREE.BoxGeometry(0.72, 2.2, 0.72));
      const capMat = this.trackMat(new THREE.MeshLambertMaterial({ color: roofColor }));
      const capMesh = new THREE.InstancedMesh(capGeo, capMat, bldgData.length);

      for (let i = 0; i < bldgData.length; i++) {
        const g = bldgData[i];
        dummy.position.set(g.x, g.y, g.z);
        dummy.rotation.set(0, g.yaw, 0);
        dummy.scale.set(g.sx, g.sy, g.sz);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, col.setHex(g.hex));

        // Terracotta cornice / stepped mechanical penthouse crown gives unique real skyline silhouettes!
        const crownH = isMonaco ? 1.15 : 1.5 + ((i * 5) % 4) * 0.8;
        dummy.position.set(g.x, g.y + g.sy * 0.5 + crownH * 0.45, g.z);
        dummy.rotation.set(0, g.yaw, 0);
        dummy.scale.set(g.sx * (isMonaco ? 1.02 : 0.76), crownH, g.sz * (isMonaco ? 1.02 : 0.72));
        dummy.updateMatrix();
        capMesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      capMesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      capMesh.frustumCulled = false;
      this.freezeStatic(mesh);
      this.freezeStatic(capMesh);
      this.group.add(mesh, capMesh);
    }
  }

  private buildStartGantryAndLandmarks(halfW: number, s: FrenetSample): void {
    this.sampleAt(0.0, s);
    const gantry = new THREE.Group();
    gantry.position.set(s.px, s.py, s.pz);
    gantry.rotation.set(0, s.yaw, 0);

    const beamMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b }));
    const accentMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xe10600 }));
    const whiteMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc }));
    const spanW = halfW * 2 + 4.4;

    const sfTex = this.trackTex(createCheckeredLineTexture(this.maxAniso));
    const sfMat = this.trackMat(new THREE.MeshBasicMaterial({ map: sfTex }));
    const sfGeo = this.trackGeo(new THREE.PlaneGeometry(halfW * 2, 1.8));
    sfGeo.rotateX(-Math.PI / 2);
    const sfLine = new THREE.Mesh(sfGeo, sfMat);
    sfLine.position.y = 0.036;
    gantry.add(sfLine);
    void whiteMat;

    const postGeo = this.trackGeo(new THREE.BoxGeometry(0.65, 6.4, 0.65));
    const postL = new THREE.Mesh(postGeo, beamMat);
    postL.position.set(-spanW * 0.5, 3.2, 0);
    const postR = new THREE.Mesh(postGeo, beamMat);
    postR.position.set(spanW * 0.5, 3.2, 0);
    const crossGeo = this.trackGeo(new THREE.BoxGeometry(spanW + 0.8, 1.15, 0.95));
    const cross = new THREE.Mesh(crossGeo, beamMat);
    cross.position.set(0, 6.15, 0);
    const stripeGeo = this.trackGeo(new THREE.BoxGeometry(spanW + 0.85, 0.24, 1.0));
    const stripe = new THREE.Mesh(stripeGeo, accentMat);
    stripe.position.set(0, 6.6, 0);
    gantry.add(postL, postR, cross, stripe);

    const lightHousingGeo = this.trackGeo(new THREE.BoxGeometry(0.68, 1.02, 0.30));
    const lightGeo = this.trackGeo(new THREE.CircleGeometry(0.28, 12));
    this.startLightMats.length = 0;
    for (let i = 0; i < 5; i++) {
      const housing = new THREE.Mesh(lightHousingGeo, beamMat);
      housing.position.set((i - 2) * 1.18, 5.45, 0.45);
      const lm = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x262626, side: THREE.DoubleSide }));
      this.startLightMats.push(lm);
      const lMesh = new THREE.Mesh(lightGeo, lm);
      lMesh.position.set((i - 2) * 1.18, 5.45, 0.62);
      gantry.add(housing, lMesh);
    }
    this.freezeStatic(gantry);
    this.group.add(gantry);

    // Double-Layer Atmospheric Rolling Hills / Mountain Horizon Rings (safely outside circuit bounds!)
    let maxTrackR = 450;
    for (let i = 0; i < this.data.spine.length; i++) {
      const sp = this.data.spine[i];
      const r = Math.hypot(sp.x, sp.z);
      if (r > maxTrackR) maxTrackR = r;
    }
    const addHillRing = (radius: number, basePeak: number, ampA: number, ampB: number, colorHex: number, phase: number, opacity = 1): void => {
      const hillSegs = 72;
      const hillPos: number[] = [];
      const hillIdx: number[] = [];
      for (let i = 0; i <= hillSegs; i++) {
        const ang = (i / hillSegs) * Math.PI * 2;
        const hx = Math.cos(ang) * radius;
        const hz = Math.sin(ang) * radius;
        const peak = Math.max(
          10,
          basePeak + Math.sin(ang * 5 + phase) * ampA + Math.cos(ang * 11 - phase * 0.7) * ampB + Math.sin(ang * 3 + phase * 1.4) * (ampA * 0.6)
        );
        hillPos.push(hx, -28, hz, hx, peak, hz);
        if (i < hillSegs) {
          const b = i * 2;
          hillIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
      }
      const hillGeo = this.trackGeo(new THREE.BufferGeometry());
      hillGeo.setAttribute('position', new THREE.Float32BufferAttribute(hillPos, 3));
      hillGeo.setIndex(hillIdx);
      hillGeo.computeVertexNormals();
      const hillsMesh = new THREE.Mesh(
        hillGeo,
        this.trackMat(
          new THREE.MeshBasicMaterial({
            color: colorHex,
            side: THREE.DoubleSide,
            transparent: opacity < 1,
            opacity,
          })
        )
      );
      this.freezeStatic(hillsMesh);
      this.group.add(hillsMesh);
    };
    const nearCol = this.isNightTrack
      ? 0x162235
      : this.data.id === 'monaco'
        ? 0x9c9586
        : this.data.region === 'MIDDLE_EAST'
          ? 0xb99d73
          : this.data.id === 'zandvoort'
            ? 0xc4b592
            : 0x5c7d62;
    const farCol = this.isNightTrack
      ? 0x20314a
      : this.data.id === 'monaco'
        ? 0xb7b0a2
        : this.data.region === 'MIDDLE_EAST'
          ? 0xd2be9b
          : this.data.id === 'zandvoort'
            ? 0xd9cdb0
            : 0x87a8a0;
    const nearR = maxTrackR + 320;
    const farR = maxTrackR + 620;
    addHillRing(nearR, this.data.id === 'monaco' || this.data.id === 'spielberg' || this.data.id === 'spa' ? 56 : 34, 24, 14, nearCol, 0.4, 1);
    addHillRing(farR, this.data.id === 'monaco' || this.data.id === 'spielberg' || this.data.id === 'spa' ? 92 : 62, 34, 18, farCol, 1.9, 0.90);

    // Real slope-aligned enclosed tunnel with concrete side walls, ceiling & warm amber strip lights (Monaco / Madring)
    if (this.data.hasTunnel && this.data.tunnelRangeT) {
      const [ta, tb] = this.data.tunnelRangeT;
      const span = forwardDeltaT(ta, tb);
      const segs = 18;
      const segLen = (span * this.lengthMeters) / segs + 1.8;
      const wallH = 5.4;
      const tunnelW = this.widthMeters + 3.2;
      const tWallMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x47505e, side: THREE.DoubleSide }));
      const tCeilMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x28303b, side: THREE.DoubleSide }));
      const tLightMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xfef08a }));
      const roofGeo = this.trackGeo(new THREE.BoxGeometry(tunnelW + 1.2, 0.75, segLen));
      const sideGeo = this.trackGeo(new THREE.BoxGeometry(0.65, wallH, segLen));
      const lightGeo = this.trackGeo(new THREE.BoxGeometry(0.32, 0.14, segLen * 0.58));

      for (let i = 0; i < segs; i++) {
        this.sampleAt(wrapT(ta + ((i + 0.5) / segs) * span), s);
        const tg = new THREE.Group();
        tg.position.set(s.px, s.py, s.pz);
        tg.rotation.set(s.pitch, s.yaw, 0, 'YXZ');

        const roof = new THREE.Mesh(roofGeo, tCeilMat);
        roof.position.set(0, wallH + 0.1, 0);
        const wallL = new THREE.Mesh(sideGeo, tWallMat);
        wallL.position.set(-tunnelW * 0.5, wallH * 0.5, 0);
        const lamp = new THREE.Mesh(lightGeo, tLightMat);
        lamp.position.set(-1.4, wallH - 0.35, 0);
        const lampR = new THREE.Mesh(lightGeo, tLightMat);
        lampR.position.set(1.4, wallH - 0.35, 0);
        tg.add(roof, wallL, lamp, lampR);

        // Monaco tunnel opens on sea side with tall concrete support pillars every segment!
        if (this.data.id === 'monaco') {
          const pillar = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.85, wallH, 1.4)), tWallMat);
          pillar.position.set(tunnelW * 0.5, wallH * 0.5, 0);
          tg.add(pillar);
        } else {
          const wallR = new THREE.Mesh(sideGeo, tWallMat);
          wallR.position.set(tunnelW * 0.5, wallH * 0.5, 0);
          tg.add(wallR);
        }
        this.freezeStatic(tg);
        this.group.add(tg);
      }
    }

    // Stadium floodlight masts on night circuits (Singapore, Las Vegas, Lusail, Abu Dhabi)
    if (this.isNightTrack || this.data.id === 'abudhabi') {
      const mastCount = 26;
      const poleGeo = this.trackGeo(new THREE.CylinderGeometry(0.32, 0.58, 22, 6));
      const poleMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x64748b }));
      const headGeo = this.trackGeo(new THREE.BoxGeometry(5.5, 2.2, 0.8));
      const headMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xfffbeb }));
      const poles = new THREE.InstancedMesh(poleGeo, poleMat, mastCount);
      const heads = new THREE.InstancedMesh(headGeo, headMat, mastCount);
      const dummy = new THREE.Object3D();
      let placed = 0;
      for (let i = 0; i < mastCount; i++) {
        const mt = i / mastCount;
        this.sampleAt(mt, s);
        const side = i % 2 === 0 ? -1 : 1;
        const off = halfW + (this.isStreetCircuit ? 5.5 : 13.5);
        const mx = s.px + s.rx * side * off;
        const mz = s.pz + s.rz * side * off;
        if (!this.isClearOfTrack(mx, s.py, mz, 3.0, mt)) continue;
        dummy.position.set(mx, s.py + 11, mz);
        dummy.rotation.set(0, s.yaw, 0);
        dummy.updateMatrix();
        poles.setMatrixAt(placed, dummy.matrix);
        dummy.position.set(mx - s.rx * side * 1.1, s.py + 22.2, mz - s.rz * side * 1.1);
        dummy.rotation.set(0, s.yaw + Math.PI * 0.5, side * 0.25);
        dummy.updateMatrix();
        heads.setMatrixAt(placed, dummy.matrix);
        placed++;
      }
      poles.count = placed;
      heads.count = placed;
      poles.instanceMatrix.needsUpdate = true;
      heads.instanceMatrix.needsUpdate = true;
      this.freezeStatic(poles);
      this.freezeStatic(heads);
      this.group.add(poles, heads);
    }

    // Iconic multi-part architectural landmark per circuit (clearance-checked!)
    const findClearSpot = (prefT: number, sideDir: number, dist: number): { x: number; y: number; z: number; yaw: number } | null => {
      for (let off = 0; off < 10; off++) {
        const tryT = wrapT(prefT + off * 0.04);
        this.sampleAt(tryT, s);
        const lx = s.px + s.rx * sideDir * dist;
        const lz = s.pz + s.rz * sideDir * dist;
        if (this.isClearOfTrack(lx, s.py, lz, 24, tryT)) {
          return { x: lx, y: s.py, z: lz, yaw: s.yaw };
        }
      }
      return null;
    };

    const id = this.data.id;
    const spot = findClearSpot(0.35, 1, 92) ?? findClearSpot(0.65, -1, 105);
    if (id === 'suzuka' || id === 'singapore') {
      if (spot) {
        const wheelGroup = new THREE.Group();
        wheelGroup.position.set(spot.x, spot.y, spot.z);
        wheelGroup.rotation.y = spot.yaw + Math.PI * 0.25;
        const steelMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc }));
        const darkMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 }));
        const rim = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(28, 1.4, 8, 24)), steelMat);
        rim.position.y = 34;
        const innerRim = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(22, 0.7, 6, 20)), steelMat);
        innerRim.position.y = 34;
        const hub = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(3.2, 3.2, 4, 10)), this.trackMat(new THREE.MeshBasicMaterial({ color: id === 'singapore' ? 0x38bdf8 : 0xe11d48 })));
        hub.rotation.x = Math.PI / 2; hub.position.y = 34;
        const spokeGeo = this.trackGeo(new THREE.BoxGeometry(0.45, 56, 0.45));
        for (let k = 0; k < 6; k++) {
          const sp = new THREE.Mesh(spokeGeo, steelMat);
          sp.position.y = 34; sp.rotation.z = (k / 6) * Math.PI;
          wheelGroup.add(sp);
        }
        const legGeo = this.trackGeo(new THREE.BoxGeometry(1.8, 38, 1.8));
        for (const sd of [-1, 1]) {
          const leg = new THREE.Mesh(legGeo, darkMat);
          leg.position.set(sd * 9, 17, 0); leg.rotation.z = sd * 0.24;
          wheelGroup.add(leg);
        }
        wheelGroup.add(rim, innerRim, hub);
        this.freezeStatic(wheelGroup);
        this.group.add(wheelGroup);
      }
      if (id === 'singapore') {
        const mbsSpot = findClearSpot(0.58, -1, 118);
        if (mbsSpot) {
          const mbs = new THREE.Group();
          mbs.position.set(mbsSpot.x, mbsSpot.y, mbsSpot.z);
          mbs.rotation.y = mbsSpot.yaw;
          const tMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 }));
          const skyMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x7dd3fc }));
          for (const ox of [-22, 0, 22]) {
            const tower = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(9, 64, 16)), tMat);
            tower.position.set(ox, 32, 0);
            mbs.add(tower);
          }
          const deck = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(74, 4.5, 19)), skyMat);
          deck.position.set(0, 65.5, 0);
          mbs.add(deck);
          this.freezeStatic(mbs);
          this.group.add(mbs);
        }
      }
    } else if (id === 'monaco') {
      // Port Hercule turquoise Mediterranean harbor + multi-deck white superyachts on LEFT harbor side!
      this.sampleAt(0.79, s);
      const hX = s.px - s.rx * 92;
      const hZ = s.pz - s.rz * 92;
      const water = new THREE.Mesh(
        this.trackGeo(new THREE.PlaneGeometry(460, 320)),
        this.trackMat(new THREE.MeshBasicMaterial({ color: 0x0284c7 }))
      );
      water.rotation.x = -Math.PI / 2;
      water.position.set(hX, -1.6, hZ);
      this.freezeStatic(water);
      this.group.add(water);
      const hullMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc }));
      const deckMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b }));
      for (let k = 0; k < 6; k++) {
        const yg = new THREE.Group();
        yg.position.set(hX + (k - 2.5) * 32, -0.4, hZ + (k % 2 === 0 ? -24 : 18));
        yg.rotation.y = s.yaw + 0.18 + (k % 3) * 0.08;
        yg.add(new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(6.8, 2.5, 28)), hullMat));
        const cab1 = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(5.2, 2.2, 16)), hullMat);
        cab1.position.set(0, 2.2, -1);
        const glass = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(5.4, 0.9, 14)), deckMat);
        glass.position.set(0, 2.4, -1);
        const topDeck = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(3.8, 1.5, 8.5)), hullMat);
        topDeck.position.set(0, 3.8, -2);
        yg.add(cab1, glass, topDeck);
        this.freezeStatic(yg);
        this.group.add(yg);
      }
      // Iconic Monte-Carlo Belle Epoque Casino dome near t=0.30!
      const casSpot = findClearSpot(0.30, 1, 34);
      if (casSpot) {
        const cas = new THREE.Group();
        cas.position.set(casSpot.x, casSpot.y, casSpot.z);
        cas.rotation.y = casSpot.yaw;
        const creamMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf4ead2 }));
        const copperMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x5c8d7a }));
        cas.add(new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(28, 16, 44)), creamMat));
        const domeL = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(5.5, 10, 8)), copperMat);
        domeL.position.set(0, 10, -12);
        const domeR = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(5.5, 10, 8)), copperMat);
        domeR.position.set(0, 10, +12);
        cas.add(domeL, domeR);
        this.freezeStatic(cas);
        this.group.add(cas);
      }
    } else if (id === 'baku') {
      // Baku curved glass Flame Towers + sandy medieval Castle walls!
      const fSpot = findClearSpot(0.46, 1, 108);
      if (fSpot) {
        const flames = new THREE.Group();
        flames.position.set(fSpot.x, fSpot.y, fSpot.z);
        flames.rotation.y = fSpot.yaw;
        const cols = [0x0ea5e9, 0x38bdf8, 0xf97316];
        for (let k = 0; k < 3; k++) {
          const fh = 68 + (k === 1 ? 22 : 0);
          const cone = new THREE.Mesh(
            this.trackGeo(new THREE.ConeGeometry(12, fh, 6)),
            this.trackMat(new THREE.MeshLambertMaterial({ color: cols[k] }))
          );
          cone.position.set((k - 1) * 26, fh * 0.5, k % 2 * 10);
          flames.add(cone);
        }
        this.freezeStatic(flames);
        this.group.add(flames);
      }
      const cSpot = findClearSpot(0.48, -1, 18);
      if (cSpot) {
        const castle = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(8.5, 9.5, 24, 10)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0xd6c096 }))
        );
        castle.position.set(cSpot.x, cSpot.y + 12, cSpot.z);
        this.freezeStatic(castle);
        this.group.add(castle);
      }
    } else if (id === 'spielberg') {
      // Golden Styrian Bull monument!
      const bSpot = findClearSpot(0.45, 1, 48);
      if (bSpot) {
        const bull = new THREE.Group();
        bull.position.set(bSpot.x, bSpot.y, bSpot.z);
        const gold = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xd4a017 }));
        const base = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(18, 4.5, 10)), this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 })));
        base.position.y = 2.25;
        const body = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(11, 5.5, 4.5)), gold);
        body.position.set(0, 7.2, 0);
        const head = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(2.6, 5, 5)), gold);
        head.rotation.z = -Math.PI * 0.5;
        head.position.set(7.5, 8.2, 0);
        bull.add(base, body, head);
        this.freezeStatic(bull);
        this.group.add(bull);
      }
    } else if (id === 'miami') {
      // Hard Rock Stadium white canopy + faux turquoise marina
      const stSpot = findClearSpot(0.50, 1, 115);
      if (stSpot) {
        const std = new THREE.Group();
        std.position.set(stSpot.x, stSpot.y, stSpot.z);
        const bowl = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(64, 58, 22, 16)), this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc })));
        bowl.position.y = 11;
        const spireMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x94a3b8 }));
        for (const sx of [-42, 42]) for (const sz of [-32, 32]) {
          const sp = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(1.1, 1.5, 48, 5)), spireMat);
          sp.position.set(sx, 24, sz);
          std.add(sp);
        }
        std.add(bowl);
        this.freezeStatic(std);
        this.group.add(std);
      }
    } else if (id === 'sepang') {
      // Sweeping hibiscus-petal wave roof grandstand
      const sSpot = findClearSpot(0.02, -1, 46);
      if (sSpot) {
        const roof = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(18, 22, 140, 8, 1, false, 0, Math.PI)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc, side: THREE.DoubleSide }))
        );
        roof.rotation.set(Math.PI / 2, sSpot.yaw, 0);
        roof.position.set(sSpot.x, sSpot.y + 18, sSpot.z);
        this.freezeStatic(roof);
        this.group.add(roof);
      }
    } else if (id === 'lasvegas' && spot) {
      const sphere = new THREE.Mesh(
        this.trackGeo(new THREE.SphereGeometry(36, 16, 12)),
        this.trackMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }))
      );
      sphere.position.set(spot.x, spot.y + 32, spot.z);
      this.freezeStatic(sphere);
      this.group.add(sphere);
    } else if (id === 'austin' && spot) {
      const tower = new THREE.Group();
      tower.position.set(spot.x, spot.y, spot.z);
      const redMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xdc2626 }));
      const whiteMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc }));
      const shaft = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(3.5, 8.5, 58, 10)), whiteMat);
      shaft.position.y = 29;
      const deck = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(9.5, 7.0, 5, 12)), redMat);
      deck.position.y = 54;
      tower.add(shaft, deck);
      this.freezeStatic(tower);
      this.group.add(tower);
    } else if (id === 'abudhabi') {
      // Iconic W Hotel bridge spanning cleanly over the circuit at t=0.80
      this.sampleAt(0.80, s);
      const bridge = new THREE.Group();
      bridge.position.set(s.px, s.py, s.pz);
      bridge.rotation.y = s.yaw;
      const shellMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
      const pierMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf1f5f9 }));
      const arch = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(halfW * 2 + 24, 9, 26)), shellMat);
      arch.position.y = 13;
      for (const sd of [-1, 1]) {
        const pier = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(10, 18, 22)), pierMat);
        pier.position.set(sd * (halfW + 14), 9, 0);
        bridge.add(pier);
      }
      bridge.add(arch);
      this.freezeStatic(bridge);
      this.group.add(bridge);
    } else if (id === 'melbourne' || id === 'montreal') {
      // Albert Park Lake / Île Notre-Dame rowing basin!
      const wSpot = findClearSpot(0.55, 1, 110);
      if (wSpot) {
        const lake = new THREE.Mesh(
          this.trackGeo(new THREE.CircleGeometry(140, 18)),
          this.trackMat(new THREE.MeshBasicMaterial({ color: id === 'melbourne' ? 0x2a88a8 : 0x31749c }))
        );
        lake.rotation.x = -Math.PI / 2;
        lake.position.set(wSpot.x, -1.6, wSpot.z);
        this.freezeStatic(lake);
        this.group.add(lake);
      }
    } else if (spot) {
      // Crisp motorsport hospitality spire / circuit monument
      const mon = new THREE.Group();
      mon.position.set(spot.x, spot.y, spot.z);
      const spire = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(2.5, 6.5, 36, 8)), this.trackMat(new THREE.MeshLambertMaterial({ color: 0xe2e8f0 })));
      spire.position.y = 18;
      const cap = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(16, 3.2, 8)), this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b })));
      cap.position.y = 35;
      mon.add(spire, cap);
      this.freezeStatic(mon);
      this.group.add(mon);
    }

    // Distant clean steel sponsor arch bridge mid-lap (skip on Monaco inside climb where street sky stays pure)
    if (id !== 'monaco') {
      this.sampleAt(0.26, s);
      const spArch = new THREE.Group();
      spArch.position.set(s.px, s.py, s.pz);
      spArch.rotation.y = s.yaw;
      const archSpan = halfW * 2 + 8;
      const aMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x0f172a }));
      const bannerMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x0284c7 }));
      for (const sd of [-1, 1]) {
        const colMesh = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.8, 7.6, 1.0)), aMat);
        colMesh.position.set(sd * archSpan * 0.5, 3.8, 0);
        spArch.add(colMesh);
      }
      const deckMesh = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(archSpan + 1.4, 1.9, 1.6)), bannerMat);
      deckMesh.position.set(0, 7.2, 0);
      spArch.add(deckMesh);
      this.freezeStatic(spArch);
      this.group.add(spArch);
    }
  }

  public dispose(): void {
    for (const g of this.createdGeos) g.dispose();
    for (const m of this.createdMats) m.dispose();
    for (const t of this.createdTex) t.dispose();
  }
}

/* ==================== PROCEDURAL 256×256 TEXTURES (CREATED ONCE AT LOAD) ==================== */

function createSkyCloudTexture(top: string, mid: string, horiz: string, addClouds: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, top);
  grad.addColorStop(0.28, mid);
  grad.addColorStop(0.50, horiz);
  grad.addColorStop(1.0, horiz);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  if (addClouds) {
    // Atmospheric warm sun glow matching directional light vector
    const sunGrad = ctx.createRadialGradient(340, 68, 2, 340, 68, 95);
    sunGrad.addColorStop(0.0, 'rgba(255, 252, 232, 0.92)');
    sunGrad.addColorStop(0.18, 'rgba(255, 245, 210, 0.36)');
    sunGrad.addColorStop(1.0, 'rgba(255, 245, 210, 0.00)');
    ctx.fillStyle = sunGrad;
    ctx.fillRect(0, 0, 512, 180);

    // Subtle multi-lobe volumetric cumulus clouds (cool underside + sunlit white crest)
    const clouds: Array<[number, number, number, number]> = [
      [74, 96, 48, 12], [182, 82, 62, 15], [296, 102, 52, 12],
      [428, 88, 66, 14], [32, 114, 38, 10], [244, 112, 44, 11],
      [126, 72, 34, 9], [380, 110, 42, 9],
    ];
    for (const [cx, cy, rx, ry] of clouds) {
      ctx.fillStyle = 'rgba(203, 218, 238, 0.32)';
      ctx.beginPath(); ctx.ellipse(cx + 4, cy + 4, rx * 0.96, ry * 0.72, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
      ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.76)';
      ctx.beginPath(); ctx.ellipse(cx - 10, cy - 4, rx * 0.55, ry * 0.68, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(cx + 14, cy - 3, rx * 0.38, ry * 0.55, 0, 0, Math.PI * 2); ctx.fill();
    }
  } else {
    // Subtle crisp starlight dots on night circuits
    let seed = 777;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
    for (let i = 0; i < 60; i++) {
      seed = (seed * 16807) % 2147483647; const x = seed % 512;
      seed = (seed * 16807) % 2147483647; const y = seed % 98;
      ctx.fillRect(x, y, 1.5, 1.5);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

function createAsphaltTexture(baseHex: string, aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 512, 256);

  // Subtle longitudinal sheen patches across track width
  const baseGrad = ctx.createLinearGradient(0, 0, 512, 0);
  baseGrad.addColorStop(0.0, 'rgba(0,0,0,0.08)');
  baseGrad.addColorStop(0.14, 'rgba(255,255,255,0.04)');
  baseGrad.addColorStop(0.50, 'rgba(255,255,255,0.02)');
  baseGrad.addColorStop(0.86, 'rgba(255,255,255,0.04)');
  baseGrad.addColorStop(1.0, 'rgba(0,0,0,0.08)');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, 512, 256);

  // Dual realistic F1 rubbered tyre-track wheel grooves + subtle marbles outside
  for (const gx of [176, 336]) {
    const gr = ctx.createLinearGradient(gx - 58, 0, gx + 58, 0);
    gr.addColorStop(0.0, 'rgba(15,18,24,0.00)');
    gr.addColorStop(0.5, 'rgba(15,18,24,0.28)');
    gr.addColorStop(1.0, 'rgba(15,18,24,0.00)');
    ctx.fillStyle = gr;
    ctx.fillRect(gx - 58, 0, 116, 256);
  }
  const centerLane = ctx.createLinearGradient(220, 0, 292, 0);
  centerLane.addColorStop(0.0, 'rgba(255,255,255,0.00)');
  centerLane.addColorStop(0.5, 'rgba(22,26,32,0.12)');
  centerLane.addColorStop(1.0, 'rgba(255,255,255,0.00)');
  ctx.fillStyle = centerLane;
  ctx.fillRect(220, 0, 72, 256);

  // Fine mineral aggregate speckle + tyre marbles near edges (zero horizontal strobing!)
  let seed = 4242;
  for (let i = 0; i < 8200; i++) {
    seed = (seed * 16807) % 2147483647;
    const x = seed % 512;
    seed = (seed * 16807) % 2147483647;
    const y = seed % 256;
    seed = (seed * 16807) % 2147483647;
    const edge = x < 64 || x > 448;
    ctx.fillStyle = edge && seed % 5 === 0
      ? 'rgba(10,12,16,0.24)'
      : seed % 2 === 0
        ? 'rgba(255,255,255,0.055)'
        : 'rgba(0,0,0,0.09)';
    ctx.fillRect(x, y, 2, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createGrassTexture(c1: string, c2: string, aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  for (let x = 0; x < 256; x += 32) {
    ctx.fillStyle = (x / 32) % 2 === 0 ? c1 : c2;
    ctx.fillRect(x, 0, 32, 256);
  }
  let seed = 9001;
  for (let i = 0; i < 1600; i++) {
    seed = (seed * 16807) % 2147483647;
    const x = seed % 256;
    seed = (seed * 16807) % 2147483647;
    const y = seed % 256;
    ctx.fillStyle = seed % 3 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect(x, y, 2, 3);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createPitWallTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 256, 64);
  // Crisp red-and-white motorsport trim matching 04_tcam.png
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 0, 128, 22);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 38, 256, 16);
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, 54, 256, 10);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createCityArchitectureTexture(
  style: 'monaco' | 'glass_tower' | 'classic_europe',
  aniso: number,
  isNight: boolean
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;

  if (style === 'monaco') {
    // Warm Mediterranean Belle Epoque limestone/stucco facade with wrought-iron balconies & shutters
    ctx.fillStyle = '#f4ede0';
    ctx.fillRect(0, 0, 256, 256);
    for (let row = 0; row < 5; row++) {
      const y = 14 + row * 48;
      // Stone floor cornice band
      ctx.fillStyle = '#dfd4c0';
      ctx.fillRect(0, y + 34, 256, 5);
      for (let col = 0; col < 5; col++) {
        const x = 14 + col * 48;
        // Arched French window recess
        ctx.fillStyle = '#2d3748';
        ctx.fillRect(x, y + 6, 20, 24);
        ctx.fillStyle = '#7dd3fc';
        ctx.globalAlpha = 0.25;
        ctx.fillRect(x + 2, y + 8, 7, 20);
        ctx.globalAlpha = 1;
        // Warm shutter accents
        ctx.fillStyle = '#a89f91';
        ctx.fillRect(x - 5, y + 6, 4, 24);
        ctx.fillRect(x + 21, y + 6, 4, 24);
        // Thin wrought-iron balcony railing
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(x - 3, y + 25, 26, 6);
        ctx.fillStyle = '#e2e8f0';
        for (let b = x - 1; b < x + 22; b += 5) ctx.fillRect(b, y + 26, 1.5, 4);
      }
    }
    // Ground-floor Riviera stone arcade (NO dark pit garage door!)
    ctx.fillStyle = '#d6cab6';
    ctx.fillRect(0, 224, 256, 32);
    ctx.fillStyle = '#334155';
    for (let x = 18; x < 256; x += 64) {
      ctx.fillRect(x, 232, 32, 24);
    }
  } else if (style === 'glass_tower') {
    // Sleek modern glass skyscraper curtain-wall with varied lit offices
    ctx.fillStyle = isNight ? '#1c2a3f' : '#d5e0ec';
    ctx.fillRect(0, 0, 256, 256);
    for (let row = 0; row < 8; row++) {
      const y = 6 + row * 31;
      for (let col = 0; col < 8; col++) {
        const x = 5 + col * 31;
        const hash = (row * 17 + col * 31) % 11;
        if (isNight) {
          ctx.fillStyle = hash < 3 ? '#fef08a' : hash < 5 ? '#7dd3fc' : hash < 7 ? '#334155' : '#0f172a';
        } else {
          ctx.fillStyle = hash < 3 ? '#475569' : hash < 6 ? '#334155' : '#64748b';
        }
        ctx.fillRect(x, y, 25, 22);
        if (!isNight) {
          ctx.fillStyle = 'rgba(186, 230, 253, 0.32)';
          ctx.fillRect(x, y, 25, 7);
        }
      }
    }
  } else {
    // Classic European concrete/stone paddock & hotel facade with horizontal ribbon windows
    ctx.fillStyle = '#e5e2dc';
    ctx.fillRect(0, 0, 256, 256);
    for (let row = 0; row < 4; row++) {
      const y = 20 + row * 58;
      ctx.fillStyle = '#334155';
      ctx.fillRect(10, y, 236, 26);
      ctx.fillStyle = 'rgba(186, 230, 253, 0.25)';
      ctx.fillRect(10, y, 236, 9);
      ctx.fillStyle = '#e5e2dc';
      for (let x = 42; x < 246; x += 38) ctx.fillRect(x, y, 5, 26);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createPitBuildingTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  // Crisp white/concrete architectural facade
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 0, 256, 256);
  // Upper dark glass hospitality suite windows
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 28, 256, 52);
  ctx.fillRect(0, 104, 256, 48);
  // Vertical white mullions
  ctx.fillStyle = '#f8fafc';
  for (let x = 0; x < 256; x += 32) {
    ctx.fillRect(x, 28, 4, 52);
    ctx.fillRect(x, 104, 4, 48);
  }
  // Sky reflection ribbon on hospitality glass
  ctx.fillStyle = 'rgba(125, 211, 252, 0.35)';
  ctx.fillRect(0, 42, 256, 14);
  ctx.fillRect(0, 118, 256, 12);
  // Lower garage dark shutter bay
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(18, 178, 220, 78);
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 4;
  ctx.strokeRect(18, 178, 220, 78);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createGrandstandSeatingTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#475569';
  ctx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 16) {
    ctx.fillStyle = y % 32 === 0 ? '#64748b' : '#334155';
    ctx.fillRect(0, y, 256, 10);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, y + 10, 256, 6);
  }
  // Concrete stair aisles
  ctx.fillStyle = '#cbd5e1';
  for (let x = 32; x < 256; x += 64) {
    ctx.fillRect(x, 0, 8, 256);
  }
  // Subtle sponsor banner strip at lower wall
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 228, 256, 28);
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(12, 234, 72, 16);
  ctx.fillStyle = '#0284c7';
  ctx.fillRect(136, 234, 88, 16);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createCatchfenceTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 64);
  // Dark steel fence posts
  ctx.fillStyle = 'rgba(30, 41, 59, 0.85)';
  ctx.fillRect(0, 0, 6, 64);
  ctx.fillRect(126, 0, 6, 64);
  // Horizontal top/mid tension cables
  ctx.fillStyle = 'rgba(51, 65, 85, 0.65)';
  ctx.fillRect(0, 2, 256, 3);
  ctx.fillRect(0, 32, 256, 2);
  // Fine subtle diamond mesh lines
  ctx.strokeStyle = 'rgba(71, 85, 105, 0.25)';
  ctx.lineWidth = 1;
  for (let x = 0; x < 256; x += 16) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + 32, 64); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + 32, 0); ctx.lineTo(x, 64); ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = aniso;
  return tex;
}

function createCheckeredLineTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const sz = 16;
  for (let y = 0; y < 64; y += sz) {
    for (let x = 0; x < 256; x += sz) {
      ctx.fillStyle = ((x / sz) + (y / sz)) % 2 === 0 ? '#f8fafc' : '#111827';
      ctx.fillRect(x, y, sz, sz);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createSignTexture(
  label: string,
  bgHex: string,
  borderHex: string,
  fgHex: string,
  aniso: number
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 96;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, 128, 96);
  ctx.strokeStyle = borderHex;
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, 118, 86);
  ctx.fillStyle = fgHex;
  ctx.font = '900 46px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 64, 51);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createChevronTexture(dir: 'left' | 'right', aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 96;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 256, 96);
  ctx.fillStyle = '#facc15';
  const count = 3;
  for (let i = 0; i < count; i++) {
    const ox = i * 80 + 14;
    ctx.beginPath();
    if (dir === 'right') {
      ctx.moveTo(ox, 10);
      ctx.lineTo(ox + 34, 10);
      ctx.lineTo(ox + 68, 48);
      ctx.lineTo(ox + 34, 86);
      ctx.lineTo(ox, 86);
      ctx.lineTo(ox + 34, 48);
    } else {
      ctx.moveTo(ox + 68, 10);
      ctx.lineTo(ox + 34, 10);
      ctx.lineTo(ox, 48);
      ctx.lineTo(ox + 34, 86);
      ctx.lineTo(ox + 68, 86);
      ctx.lineTo(ox + 34, 48);
    }
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createArmcoTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const bg = ctx.createLinearGradient(0, 0, 0, 64);
  bg.addColorStop(0.0, '#f1f5f9');
  bg.addColorStop(0.35, '#dce3ec');
  bg.addColorStop(0.8, '#cbd5e1');
  bg.addColorStop(1.0, '#64748b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 64);

  // Top/bottom corrugated steel rail shadows & highlights
  for (const ry of [12, 34]) {
    ctx.fillStyle = '#64748b'; ctx.fillRect(0, ry, 512, 3);
    ctx.fillStyle = '#94a3b8'; ctx.fillRect(0, ry + 3, 512, 4);
    ctx.fillStyle = '#f8fafc'; ctx.fillRect(0, ry + 7, 512, 2);
  }
  // Crisp alternating red/white motorsport barrier panels
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 21, 128, 13);
  ctx.fillRect(256, 21, 128, 13);
  // Subtle dark lower kick-skirt & vertical steel stanchion seams
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 52, 512, 12);
  ctx.fillStyle = 'rgba(30, 41, 59, 0.35)';
  for (let x = 0; x < 512; x += 64) {
    ctx.fillRect(x, 0, 3, 64);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createMonacoArmcoTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  // Classic Monte Carlo Automobile Club de Monaco painted red/white & blue triple-beam Armco!
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 512, 64);
  for (let x = 0; x < 512; x += 128) {
    ctx.fillStyle = x % 256 === 0 ? '#dc2626' : '#f8fafc';
    ctx.fillRect(x, 6, 128, 16);
    ctx.fillStyle = x % 256 === 0 ? '#f8fafc' : '#dc2626';
    ctx.fillRect(x, 26, 128, 16);
  }
  // Upper dark steel rail lip + lower shadow skirt + vertical stanchion bolts
  ctx.fillStyle = '#475569';
  ctx.fillRect(0, 0, 512, 6);
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 48, 512, 16);
  ctx.fillStyle = '#1e293b';
  for (let x = 0; x < 512; x += 64) ctx.fillRect(x, 0, 3, 64);
  // Subtle blue ACM accent strip near top
  ctx.fillStyle = '#0369a1';
  ctx.fillRect(0, 22, 512, 4);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createStreetBarrierTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0.0, '#cbd5e1');
  grad.addColorStop(0.6, '#94a3b8');
  grad.addColorStop(1.0, '#475569');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 64);
  // Crisp street-circuit sponsor/safety wall panels (dark slate, white, cyan/red)
  for (let x = 0; x < 512; x += 128) {
    ctx.fillStyle = x % 256 === 0 ? '#0f172a' : '#f8fafc';
    ctx.fillRect(x + 4, 14, 120, 28);
    ctx.fillStyle = x % 256 === 0 ? '#0284c7' : '#dc2626';
    ctx.fillRect(x + 8, 18, 22, 20);
  }
  ctx.fillStyle = '#334155';
  for (let x = 0; x < 512; x += 64) ctx.fillRect(x, 0, 3, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}
