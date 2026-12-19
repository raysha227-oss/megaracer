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

  private readonly lutCount = 360;
  private readonly px = new Float32Array(360);
  private readonly py = new Float32Array(360);
  private readonly pz = new Float32Array(360);
  private readonly tx = new Float32Array(360);
  private readonly ty = new Float32Array(360);
  private readonly tz = new Float32Array(360);
  private readonly rx = new Float32Array(360);
  private readonly ry = new Float32Array(360);
  private readonly rz = new Float32Array(360);
  private readonly bankRad = new Float32Array(360);
  private readonly curv = new Float32Array(360);

  private readonly createdGeos: THREE.BufferGeometry[] = [];
  private readonly createdMats: THREE.Material[] = [];
  private readonly createdTex: THREE.Texture[] = [];
  private readonly isNightTrack: boolean;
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

    const pts = data.spine.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    const curve = new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0.4);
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
      this.curv[i] = data.spine[sIdx].curv + (data.spine[nextIdx].curv - data.spine[sIdx].curv) * frac;
    }

    this.buildVisualScene(scene);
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

  public updateStartLights(redLitCount: number): void {
    for (let i = 0; i < this.startLightMats.length; i++) {
      this.startLightMats[i].color.setHex(i < redLitCount ? 0xef4444 : 0x262626);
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
    // 1. Crisp Blue Daylight Sky (#3d85c6 -> #b7d7f4 -> #edf4fb) with Soft White Clouds!
    const topHex = this.isNightTrack ? '#0b101d' : this.data.id === 'abudhabi' ? '#3b4f8c' : '#3d85c6';
    const midHex = this.isNightTrack ? '#162238' : this.data.id === 'abudhabi' ? '#7aa4d6' : '#b7d7f4';
    const horHex = this.isNightTrack ? '#24344d' : this.data.id === 'abudhabi' ? '#f6d2a4' : '#edf4fb';
    const skyTex = this.trackTex(createSkyCloudTexture(topHex, midHex, horHex, !this.isNightTrack));
    const skyGeo = this.trackGeo(new THREE.SphereGeometry(1850, 20, 12));
    const skyMesh = new THREE.Mesh(
      skyGeo,
      this.trackMat(new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false }))
    );
    this.freezeStatic(skyMesh);
    this.group.add(skyMesh);

    const fogColor = new THREE.Color(horHex);
    scene.background = fogColor;
    scene.fog = new THREE.FogExp2(fogColor.getHex(), this.isNightTrack ? 0.00095 : 0.00062);

    // 2. Mowed Grass Ground Plane (#476b3d w/ subtle mowing stripes, safely BELOW minSpineY!)
    const groundTex = this.trackTex(
      this.isNightTrack
        ? createGrassTexture('#1d3328', '#233d30', this.maxAniso)
        : this.data.region === 'MIDDLE_EAST' || this.data.id === 'lasvegas'
          ? createGrassTexture('#cbb793', '#d6c4a0', this.maxAniso)
          : createGrassTexture('#476b3d', '#507745', this.maxAniso)
    );
    groundTex.repeat.set(90, 90);
    let minSpineY = 0;
    for (let i = 0; i < this.data.spine.length; i++) {
      if (this.data.spine[i].y < minSpineY) minSpineY = this.data.spine[i].y;
    }
    const groundGeo = this.trackGeo(new THREE.PlaneGeometry(5200, 5200, 1, 1));
    groundGeo.rotateX(-Math.PI / 2);
    const ground = new THREE.Mesh(
      groundGeo,
      this.trackMat(new THREE.MeshLambertMaterial({ map: groundTex, color: 0xffffff }))
    );
    ground.position.y = minSpineY - 3.5;
    this.freezeStatic(ground);
    this.group.add(ground);

    // 3. Daylight Mid-Dark Grey Asphalt (#4a5059) w/ rubbered line, aggregate grain & crisp white edges
    const asphaltTex = this.trackTex(createAsphaltTexture(this.isNightTrack ? '#3f454e' : '#4a5059', this.maxAniso));
    const halfW = this.widthMeters * 0.5;
    const sampleCount = 240;

    const roadPos: number[] = [];
    const roadUv: number[] = [];
    const roadIdx: number[] = [];
    const vergePos: number[] = [];
    const vergeCol: number[] = [];
    const vergeIdx: number[] = [];
    const linePos: number[] = [];
    const lineIdx: number[] = [];

    const s: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
    const cTmp = new THREE.Color();
    let vBase = 0;
    let lBase = 0;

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
      const lVergeW = lSpec.verge === 'none' ? 2.0 : 7.5;
      const rVergeW = rSpec.verge === 'none' ? 2.0 : 7.5;

      const vergeHex = (v: ParsedSide['verge']) =>
        v === 'gravel'
          ? 0xc8bfa6
          : v === 'sand'
            ? 0xdac89e
            : v === 'painted'
              ? (this.data.id === 'abudhabi' ? 0x2f8fb5 : 0x5c6b7a)
              : v === 'grass'
                ? (this.isNightTrack ? 0x1e382b : (i % 2 === 0 ? 0x476b3d : 0x4f7544))
                : 0x555c66;

      cTmp.setHex(vergeHex(lSpec.verge));
      vergePos.push(
        s.px - rx * (halfW + lVergeW), s.py - ry * (halfW + lVergeW) - 0.03, s.pz - rz * (halfW + lVergeW),
        s.px - rx * (halfW - 0.08), s.py - ry * (halfW - 0.08) - 0.02, s.pz - rz * (halfW - 0.08)
      );
      vergeCol.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);

      cTmp.setHex(vergeHex(rSpec.verge));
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

      const lo = halfW - 0.35;
      const lw = 0.17;
      linePos.push(
        s.px - rx * (lo + lw), s.py + 0.028, s.pz - rz * (lo + lw),
        s.px - rx * lo, s.py + 0.028, s.pz - rz * lo,
        s.px + rx * lo, s.py + 0.028, s.pz + rz * lo,
        s.px + rx * (lo + lw), s.py + 0.028, s.pz + rz * (lo + lw)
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

    // 7. Armco/sponsor barriers, braking boards, multi-part tree clusters, tiered grandstands w/ dark roofs!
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
    const steps = 30;
    const pPos: number[] = [];
    const pUv: number[] = [];
    const pIdx: number[] = [];
    const wPos: number[] = [];
    const wUv: number[] = [];
    const wIdx: number[] = [];

    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const t = wrapT(pit.entryT + frac * spanT);
      this.sampleAt(t, s);
      const blend = frac < 0.14 ? frac / 0.14 : frac > 0.86 ? (1 - frac) / 0.14 : 1.0;
      const laneOffset = pitDir * (halfW + 1.2 + 4.4 * blend);
      const inner = laneOffset - 2.7;
      const outer = laneOffset + 2.7;

      pPos.push(
        s.px + s.rx * inner, s.py + 0.015, s.pz + s.rz * inner,
        s.px + s.rx * outer, s.py + 0.015, s.pz + s.rz * outer
      );
      pUv.push(0, frac * 14, 1, frac * 14);
      if (i < steps) {
        const b = i * 2;
        pIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }

      if (frac >= 0.15 && frac <= 0.85) {
        const wallOff = pitDir * (halfW + 1.85);
        wPos.push(
          s.px + s.rx * wallOff, s.py, s.pz + s.rz * wallOff,
          s.px + s.rx * wallOff, s.py + 1.28, s.pz + s.rz * wallOff
        );
        wUv.push(frac * 18, 0, frac * 18, 1);
      }
    }

    const pitAsphaltTex = this.trackTex(createAsphaltTexture('#3e434b', this.maxAniso));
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

    // Full Multi-Story White/Glass Pit Building with Colored Team Garage Awnings (matching 04_tcam.png!)
    const pitBuildingTex = this.trackTex(createPitBuildingTexture(this.maxAniso));
    const bGeo = this.trackGeo(new THREE.BoxGeometry(10.5, 9.8, 22));
    const bMat = this.trackMat(new THREE.MeshLambertMaterial({ map: pitBuildingTex, color: 0xffffff }));
    const aGeo = this.trackGeo(new THREE.BoxGeometry(2.6, 0.55, 19.5));
    const aMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }));

    const numGarages = 11;
    const bMesh = new THREE.InstancedMesh(bGeo, bMat, numGarages);
    const aMesh = new THREE.InstancedMesh(aGeo, aMat, numGarages);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    for (let g = 0; g < numGarages; g++) {
      const frac = 0.22 + (g / (numGarages - 1)) * 0.56;
      const t = wrapT(pit.entryT + frac * spanT);
      this.sampleAt(t, s);
      const bx = s.px + s.rx * pitDir * (halfW + 13.8);
      const bz = s.pz + s.rz * pitDir * (halfW + 13.8);
      dummy.position.set(bx, s.py + 4.9, bz);
      dummy.rotation.set(0, s.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      bMesh.setMatrixAt(g, dummy.matrix);

      // Colored team garage canopy awning facing the pit lane!
      const ax = s.px + s.rx * pitDir * (halfW + 8.6);
      const az = s.pz + s.rz * pitDir * (halfW + 8.6);
      dummy.position.set(ax, s.py + 3.85, az);
      dummy.rotation.set(0, s.yaw, 0);
      dummy.updateMatrix();
      aMesh.setMatrixAt(g, dummy.matrix);
      aMesh.setColorAt(g, col.setHex(TEAM_AWNING_COLORS[g % TEAM_AWNING_COLORS.length]));
    }
    bMesh.instanceMatrix.needsUpdate = true;
    aMesh.instanceMatrix.needsUpdate = true;
    if (aMesh.instanceColor) aMesh.instanceColor.needsUpdate = true;
    bMesh.frustumCulled = false;
    aMesh.frustumCulled = false;
    this.freezeStatic(bMesh);
    this.freezeStatic(aMesh);
    this.group.add(bMesh, aMesh);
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
      const segs = Math.max(4, Math.round(span * 240));
      const sides = k.side === 'both' ? [-1, 1] : [k.side === 'right' ? 1 : -1];

      for (const dir of sides) {
        for (let i = 0; i < segs; i++) {
          const t0 = wrapT(k.startT + (i / segs) * span);
          const t1 = wrapT(k.startT + ((i + 1) / segs) * span);
          const c = i % 2 === 0 ? c1 : c2;

          this.sampleAt(t0, s);
          const i0x = s.px + s.rx * dir * (halfW - 0.1);
          const i0z = s.pz + s.rz * dir * (halfW - 0.1);
          const o0x = s.px + s.rx * dir * (halfW + 1.15);
          const o0z = s.pz + s.rz * dir * (halfW + 1.15);
          const y0 = s.py + 0.048;

          this.sampleAt(t1, s);
          const i1x = s.px + s.rx * dir * (halfW - 0.1);
          const i1z = s.pz + s.rz * dir * (halfW - 0.1);
          const o1x = s.px + s.rx * dir * (halfW + 1.15);
          const o1z = s.pz + s.rz * dir * (halfW + 1.15);
          const y1 = s.py + 0.048;

          pos.push(i0x, y0, i0z, o0x, y0 + 0.025, o0z, i1x, y1, i1z, o1x, y1 + 0.025, o1z);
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
    const segLen = (this.lengthMeters / samples) * 1.06;
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;

    for (let i = 0; i < samples; i++) {
      const t = i / samples;
      this.sampleAt(t, s);
      const seg = this.getSegmentAt(t);
      const lSpec = parseSideDescriptor(seg.left);
      const rSpec = parseSideDescriptor(seg.right);
      const inPit = isInRangeT(t, pit.entryT, pit.exitLineT);

      for (const side of [
        { dir: -1, spec: lSpec },
        { dir: 1, spec: rSpec },
      ]) {
        const isPitSide = side.dir === pitDir;
        const bOff = inPit && isPitSide ? halfW + 8.9 : side.spec.verge === 'none' ? halfW + 2.0 : halfW + 7.2;
        const bHex =
          side.spec.barrier === 'tyrewall'
            ? 0x334155
            : side.spec.barrier === 'armco'
              ? 0xdbe2ea
              : 0xf1f5f9;

        if (!(inPit && isPitSide)) {
          barrierData.push({
            x: s.px + s.rx * side.dir * bOff,
            y: s.py + 0.58,
            z: s.pz + s.rz * side.dir * bOff,
            yaw: s.yaw,
            len: segLen,
            hex: bHex,
          });
        }

        // Multi-part cluster trees (no lone cones!)
        if (side.spec.treeType !== 'none' && i % 2 === 0 && !(inPit && isPitSide)) {
          for (let c = 0; c < 2; c++) {
            const tOff = bOff + 8 + ((i * 7 + c * 9) % 18);
            const h = side.spec.treeType === 'palm' ? 10.5 : side.spec.treeType === 'pine' ? 12.5 : 9.0;
            const hex =
              side.spec.treeType === 'pine'
                ? (c === 0 ? 0x1e4a31 : 0x285c3d)
                : side.spec.treeType === 'palm'
                  ? 0x2d8a4e
                  : (c === 0 ? 0x386e3c : 0x468049);
            treeData.push({
              x: s.px + s.rx * side.dir * tOff + s.tx * (c * 6 - 3),
              y: s.py,
              z: s.pz + s.rz * side.dir * tOff + s.tz * (c * 6 - 3),
              sx: side.spec.treeType === 'palm' ? 2.0 : 3.4,
              sy: h * (c === 0 ? 1.0 : 0.84),
              hex,
            });
          }
        }

        // Multi-tier dark-roofed grandstands (left main straight & grandstand segments!)
        if ((side.spec.hasGrandstand || (inPit && !isPitSide)) && i % 4 === 0 && !(inPit && isPitSide)) {
          const gOff = bOff + 13.5;
          standData.push({
            x: s.px + s.rx * side.dir * gOff,
            y: s.py,
            z: s.pz + s.rz * side.dir * gOff,
            yaw: s.yaw,
            dir: side.dir,
            sx: 12.5,
            sy: 9.2,
            sz: 34,
          });
        } else if (side.spec.hasBuildings && i % 6 === 0 && !(inPit && isPitSide)) {
          const gOff = bOff + 16;
          bldgData.push({
            x: s.px + s.rx * side.dir * gOff,
            y: s.py + 8.5,
            z: s.pz + s.rz * side.dir * gOff,
            yaw: s.yaw,
            sx: 14,
            sy: 17,
            sz: 22,
            hex: this.isNightTrack ? 0x334155 : 0xe2e8f0,
          });
        }
      }
    }

    // 150 / 100 / 50 braking boards
    if (this.data.brakingZones) {
      for (const bz of this.data.brakingZones) {
        const dir = bz.boardsSide === 'right' ? 1 : -1;
        for (const d of bz.distancesM ?? [150, 100, 50]) {
          const bt = wrapT(bz.apexT - d / this.lengthMeters);
          this.sampleAt(bt, s);
          boardData.push({
            x: s.px + s.rx * dir * (halfW + 2.5),
            y: s.py + 1.4,
            z: s.pz + s.rz * dir * (halfW + 2.5),
            yaw: s.yaw,
            hex: d === 150 ? 0xf8fafc : d === 100 ? 0xfde047 : 0xf97316,
          });
        }
      }
    }

    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    // Armco / sponsor panel textured barriers (1 draw call!)
    if (barrierData.length > 0) {
      const barrierTex = this.trackTex(createArmcoTexture(this.maxAniso));
      const geo = this.trackGeo(new THREE.BoxGeometry(0.45, 1.18, 1));
      const mat = this.trackMat(new THREE.MeshLambertMaterial({ map: barrierTex, color: 0xffffff }));
      const mesh = new THREE.InstancedMesh(geo, mat, barrierData.length);
      for (let i = 0; i < barrierData.length; i++) {
        const b = barrierData[i];
        dummy.position.set(b.x, b.y, b.z);
        dummy.rotation.set(0, b.yaw, 0);
        dummy.scale.set(1, 1, b.len);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, col.setHex(b.hex));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      this.freezeStatic(mesh);
      this.group.add(mesh);
    }

    // Braking distance boards (1 draw call)
    if (boardData.length > 0) {
      const geo = this.trackGeo(new THREE.BoxGeometry(1.25, 0.95, 0.14));
      const mat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }));
      const mesh = new THREE.InstancedMesh(geo, mat, boardData.length);
      for (let i = 0; i < boardData.length; i++) {
        const b = boardData[i];
        dummy.position.set(b.x, b.y, b.z);
        dummy.rotation.set(0, b.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, col.setHex(b.hex));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      this.freezeStatic(mesh);
      this.group.add(mesh);
    }

    // Multi-part cluster trees: 1 draw call trunks + 1 draw call canopies!
    if (treeData.length > 0) {
      const trunkGeo = this.trackGeo(new THREE.CylinderGeometry(0.32, 0.45, 3.6, 6));
      const trunkMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x5c4033 }));
      const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, treeData.length);

      const crownGeo = this.trackGeo(new THREE.DodecahedronGeometry(1.0, 0));
      const crownMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }));
      const crownMesh = new THREE.InstancedMesh(crownGeo, crownMat, treeData.length * 2);

      let ci = 0;
      for (let i = 0; i < treeData.length; i++) {
        const tr = treeData[i];
        dummy.position.set(tr.x, tr.y + 1.8, tr.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        trunkMesh.setMatrixAt(i, dummy.matrix);

        dummy.position.set(tr.x, tr.y + tr.sy * 0.56, tr.z);
        dummy.rotation.set(0, i * 1.1, 0);
        dummy.scale.set(tr.sx, tr.sy * 0.36, tr.sx);
        dummy.updateMatrix();
        crownMesh.setMatrixAt(ci, dummy.matrix);
        crownMesh.setColorAt(ci, col.setHex(tr.hex));
        ci++;

        dummy.position.set(tr.x + (i % 2 === 0 ? 1.1 : -1.1), tr.y + tr.sy * 0.78, tr.z + 0.8);
        dummy.scale.set(tr.sx * 0.72, tr.sy * 0.28, tr.sx * 0.72);
        dummy.updateMatrix();
        crownMesh.setMatrixAt(ci, dummy.matrix);
        crownMesh.setColorAt(ci, col.setHex(tr.hex).offsetHSL(0, 0, 0.05));
        ci++;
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
        dummy.position.set(g.x, g.y + g.sy * 0.5, g.z);
        dummy.rotation.set(0, g.yaw, 0);
        dummy.scale.set(g.sx, g.sy, g.sz);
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

    // Distant urban buildings (windowed texture, not blank flat grey cubes!)
    if (bldgData.length > 0) {
      const bTex = this.trackTex(createPitBuildingTexture(this.maxAniso));
      const geo = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
      const mat = this.trackMat(new THREE.MeshLambertMaterial({ map: bTex, color: 0xffffff }));
      const mesh = new THREE.InstancedMesh(geo, mat, bldgData.length);
      for (let i = 0; i < bldgData.length; i++) {
        const g = bldgData[i];
        dummy.position.set(g.x, g.y, g.z);
        dummy.rotation.set(0, g.yaw, 0);
        dummy.scale.set(g.sx, g.sy, g.sz);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, col.setHex(g.hex));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      this.freezeStatic(mesh);
      this.group.add(mesh);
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

    const sfGeo = this.trackGeo(new THREE.PlaneGeometry(halfW * 2, 1.5));
    sfGeo.rotateX(-Math.PI / 2);
    const sfLine = new THREE.Mesh(sfGeo, whiteMat);
    sfLine.position.y = 0.032;
    gantry.add(sfLine);

    const postGeo = this.trackGeo(new THREE.BoxGeometry(0.65, 6.4, 0.65));
    const postL = new THREE.Mesh(postGeo, beamMat);
    postL.position.set(-spanW * 0.5, 3.2, 0);
    const postR = new THREE.Mesh(postGeo, beamMat);
    postR.position.set(spanW * 0.5, 3.2, 0);
    const crossGeo = this.trackGeo(new THREE.BoxGeometry(spanW + 0.8, 1.05, 0.95));
    const cross = new THREE.Mesh(crossGeo, beamMat);
    cross.position.set(0, 6.15, 0);
    const stripeGeo = this.trackGeo(new THREE.BoxGeometry(spanW + 0.85, 0.22, 1.0));
    const stripe = new THREE.Mesh(stripeGeo, accentMat);
    stripe.position.set(0, 6.55, 0);
    gantry.add(postL, postR, cross, stripe);

    const lightGeo = this.trackGeo(new THREE.BoxGeometry(0.46, 0.68, 0.22));
    this.startLightMats.length = 0;
    for (let i = 0; i < 5; i++) {
      const lm = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x262626 }));
      this.startLightMats.push(lm);
      const lMesh = new THREE.Mesh(lightGeo, lm);
      lMesh.position.set((i - 2) * 1.02, 5.75, 0.56);
      gantry.add(lMesh);
    }
    this.freezeStatic(gantry);
    this.group.add(gantry);

    // Tunnel shell for Monaco / Madring
    if (this.data.hasTunnel && this.data.tunnelRangeT) {
      const [ta, tb] = this.data.tunnelRangeT;
      const span = forwardDeltaT(ta, tb);
      const tGeo = this.trackGeo(new THREE.BoxGeometry(this.widthMeters + 3.8, 6.0, (span * this.lengthMeters) / 6));
      const tMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x475569, side: THREE.DoubleSide }));
      for (let i = 0; i < 6; i++) {
        this.sampleAt(wrapT(ta + ((i + 0.5) / 6) * span), s);
        const roof = new THREE.Mesh(tGeo, tMat);
        roof.position.set(s.px, s.py + 5.8, s.pz);
        roof.rotation.set(0, s.yaw, 0);
        roof.scale.set(1, 0.25, 1.05);
        this.freezeStatic(roof);
        this.group.add(roof);
      }
    }

    // Iconic low-poly landmark (e.g. Suzuka Ferris Wheel, Vegas Sphere, COTA Tower)
    this.sampleAt(0.35, s);
    const lmMat = this.trackMat(
      new THREE.MeshLambertMaterial({
        color:
          this.data.id === 'austin'
            ? 0xdc2626
            : this.data.id === 'lasvegas'
              ? 0x38bdf8
              : this.data.id === 'suzuka'
                ? 0xf8fafc
                : 0xe2e8f0,
      })
    );
    const lmGeo =
      this.data.id === 'suzuka' || this.data.id === 'singapore'
        ? this.trackGeo(new THREE.TorusGeometry(28, 2.2, 6, 20))
        : this.data.id === 'lasvegas'
          ? this.trackGeo(new THREE.SphereGeometry(28, 12, 8))
          : this.trackGeo(new THREE.CylinderGeometry(4, 9, 44, 8));
    const lmMesh = new THREE.Mesh(lmGeo, lmMat);
    lmMesh.position.set(s.px + s.rx * 78, s.py + 28, s.pz + s.rz * 78);
    this.freezeStatic(lmMesh);
    this.group.add(lmMesh);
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
  grad.addColorStop(0.32, mid);
  grad.addColorStop(0.55, horiz);
  grad.addColorStop(1.0, horiz);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  if (addClouds) {
    // Soft painted white daylight clouds matching 04_tcam.png
    const clouds = [
      [80, 96, 46, 12], [185, 84, 58, 14], [300, 102, 48, 11],
      [420, 88, 62, 14], [36, 114, 34, 9], [250, 112, 40, 10],
    ];
    for (const [cx, cy, rx, ry] of clouds) {
      ctx.fillStyle = 'rgba(255,255,255,0.42)';
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.62)';
      ctx.beginPath();
      ctx.ellipse(cx - 8, cy - 4, rx * 0.62, ry * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();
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
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 256, 256);

  // Subtle darker rubbered-in racing line down center
  const groove = ctx.createLinearGradient(0, 0, 256, 0);
  groove.addColorStop(0.0, 'rgba(20, 24, 30, 0.00)');
  groove.addColorStop(0.28, 'rgba(18, 22, 28, 0.16)');
  groove.addColorStop(0.50, 'rgba(16, 19, 24, 0.24)');
  groove.addColorStop(0.72, 'rgba(18, 22, 28, 0.16)');
  groove.addColorStop(1.0, 'rgba(20, 24, 30, 0.00)');
  ctx.fillStyle = groove;
  ctx.fillRect(0, 0, 256, 256);

  // Fine mineral aggregate speckle (zero horizontal modulo banding!)
  let seed = 4242;
  for (let i = 0; i < 4200; i++) {
    seed = (seed * 16807) % 2147483647;
    const x = seed % 256;
    seed = (seed * 16807) % 2147483647;
    const y = seed % 256;
    seed = (seed * 16807) % 2147483647;
    ctx.fillStyle = seed % 2 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.08)';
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

function createArmcoTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, 256, 64);
  // Corrugated steel rail bands
  ctx.fillStyle = '#94a3b8';
  ctx.fillRect(0, 12, 256, 8);
  ctx.fillRect(0, 34, 256, 8);
  ctx.fillStyle = '#475569';
  ctx.fillRect(0, 50, 256, 14);
  // Crisp white/red panel blocks
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 20, 64, 14);
  ctx.fillRect(128, 20, 64, 14);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}
