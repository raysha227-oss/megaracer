import * as THREE from 'three';
import type { PitState, PitTurnInQuality, SurfaceType } from '../physics/types';
import {
  getPitFastLaneExtra,
  getPitBoxLaneExtra,
  getPitBoxTurnDir,
  INVERTED_PIT_OUTER_EXTRA,
} from '../physics/f1Physics';

export type TimeOfDay = 'NOON' | 'SUNSET' | 'NIGHT';

export function getDefaultTimeOfDay(trackId: string, lighting?: string): TimeOfDay {
  if (trackId === 'abudhabi') return 'SUNSET';
  if (
    trackId === 'singapore' ||
    trackId === 'bahrain' ||
    trackId === 'jeddah' ||
    trackId === 'lusail' ||
    trackId === 'lasvegas' ||
    lighting === 'night'
  ) {
    return 'NIGHT';
  }
  return 'NOON';
}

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
    exitMergeM?: number;
    exitStyle?: 'standard' | 'monaco_ste_devote' | 'yas_marina_tunnel' | 'long_sweep' | 'tight_street';
    blendLineColor?: 'white' | 'yellow_white';
    tunnelLengthM?: number;
    exitRejoinSide?: 'left' | 'right';
    garagesTrackSide?: boolean;
    entryStyle?: 'standard' | 'chicane' | 'wide_sweep';
  };
  segments: TrackSegmentSpec[];
  landmarks: string[];
  cornerKerbs?: TrackKerbSpec[];
  brakingZones?: TrackBrakingZone[];
  drsZones?: Array<{ detectionT: number; startT: number; lowGripStartT?: number | null; endT: number }>;
  overtakeDetectionT?: number;
  overtakeActivationT?: number;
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

/**
 * Returns the normalized garage position (0..1) along the pit lane building span for teamIdx.
 * - Australia (melbourne), Canada (montreal), Japan (suzuka), Las Vegas (lasvegas): REVERSED (champions nearest pit exit)
 * - Silverstone (2026 FIA British GP drawing V1 - 02/07/2026): STANDARD entry -> exit ordering (McLaren -> Cadillac)
 * - Madrid (madrid / Madring 562m split pit complex): 5+6 teams split by ~150m IFEMA hall gap
 */
export function getTeamGarageFrac(trackId: string, teamIdx: number, numTeams: number): number {
  if (numTeams <= 1) return 0.48;
  const idx = Math.max(0, Math.min(numTeams - 1, teamIdx));
  if (trackId === 'melbourne' || trackId === 'montreal' || trackId === 'suzuka' || trackId === 'lasvegas') {
    return 0.88 - (idx / (numTeams - 1)) * 0.80;
  }
  if (trackId === 'madrid') {
    if (idx < 5) {
      return 0.05 + (idx / 4) * 0.28;
    }
    return 0.61 + ((idx - 5) / Math.max(1, numTeams - 6)) * 0.31;
  }
  return 0.08 + (idx / (numTeams - 1)) * 0.80;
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

  private readonly lutCount = 2048;
  private readonly px = new Float32Array(2048);
  private readonly py = new Float32Array(2048);
  private readonly pz = new Float32Array(2048);
  private readonly tx = new Float32Array(2048);
  private readonly ty = new Float32Array(2048);
  private readonly tz = new Float32Array(2048);
  private readonly rx = new Float32Array(2048);
  private readonly ry = new Float32Array(2048);
  private readonly rz = new Float32Array(2048);
  private readonly bankRad = new Float32Array(2048);
  private readonly curv = new Float32Array(2048);
  private readonly halfWidthLut = new Float32Array(2048);

  private readonly createdGeos: THREE.BufferGeometry[] = [];
  private readonly createdMats: THREE.Material[] = [];
  private readonly createdTex: THREE.Texture[] = [];
  private readonly projOut = { t: 0, lateralOffset: 0 };
  private marshalPanelMat: THREE.MeshBasicMaterial | null = null;
  private vegasSphereMesh: THREE.Mesh | null = null;
  private pitTurnInGroup: THREE.Group | null = null;
  private pitTurnInWallMat: THREE.MeshBasicMaterial | null = null;
  private pitTurnInChevMat: THREE.MeshBasicMaterial | null = null;
  private gridBoxGroup: THREE.Group | null = null;
  private gridBoxMat: THREE.MeshBasicMaterial | null = null;
  private skyMesh: THREE.Mesh | null = null;
  private skyMat: THREE.MeshBasicMaterial | null = null;
  private skyTex: THREE.CanvasTexture | null = null;
  public brakingBoardPositions: Array<{ x: number; z: number; dist: number; t: number; side: number }> = [];

  // Pre-allocated dynamic tyre skidmark ring buffer (180 quads, 1 draw call)
  private readonly skidMaxQuads = 180;
  private readonly skidPos = new Float32Array(180 * 4 * 3);
  private skidGeo: THREE.BufferGeometry | null = null;
  private skidCursor = 0;

  public readonly isNightTrack: boolean;
  public readonly isStreetCircuit: boolean;
  private readonly maxAniso: number;

  constructor(data: TrackData2026, scene: THREE.Scene | null, maxAniso = 4) {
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
      data.id === 'montreal' ||
      data.id === 'madrid';

    const pts = data.spine.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    // Centripetal Catmull-Rom prevents cusp/overshoot/pinching on tight F1 hairpins!
    const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);

    // Build cumulative arc-length table for spine points so bankDeg maps accurately even with adaptive spacing
    const spineN = data.spine.length;
    const spineCum = new Float64Array(spineN + 1);
    for (let i = 0; i < spineN; i++) {
      const a = data.spine[i];
      const b = data.spine[(i + 1) % spineN];
      spineCum[i + 1] = spineCum[i] + Math.hypot(b.x - a.x, b.z - a.z);
    }
    const spineTot = Math.max(1, spineCum[spineN]);

    const up = new THREE.Vector3(0, 1, 0);
    const tmpP = new THREE.Vector3();
    const tmpT = new THREE.Vector3();
    const tmpR = new THREE.Vector3();
    let sCursor = 0;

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

      const targetS = t * spineTot;
      while (sCursor < spineN - 1 && spineCum[sCursor + 1] < targetS) sCursor++;
      const nextIdx = (sCursor + 1) % spineN;
      const segS = Math.max(1e-5, spineCum[sCursor + 1] - spineCum[sCursor]);
      const frac = Math.max(0, Math.min(1, (targetS - spineCum[sCursor]) / segS));
      const bankDeg = data.spine[sCursor].bankDeg + (data.spine[nextIdx].bankDeg - data.spine[sCursor].bankDeg) * frac;
      this.bankRad[i] = THREE.MathUtils.degToRad(bankDeg);
    }

    // Measure exact horizontal curve length directly from the 2048 LUT
    let horizLen = 0;
    for (let i = 0; i < this.lutCount; i++) {
      const ni = (i + 1) % this.lutCount;
      horizLen += Math.hypot(this.px[ni] - this.px[i], this.pz[ni] - this.pz[i]);
    }
    this.lengthMeters = Math.max(500, horizLen);

    // Compute exact local signed geometric curvature (+ = right turn, - = left turn)
    // Using adjacent LUT tangents + tight 3-tap [0.25, 0.5, 0.25] (~5m footprint) so S-bends/chicanes NEVER cancel!
    const rawCurv = new Float32Array(this.lutCount);
    for (let i = 0; i < this.lutCount; i++) {
      const iPrev = (i - 1 + this.lutCount) % this.lutCount;
      const iNext = (i + 1) % this.lutCount;
      const localSpanM =
        Math.hypot(this.px[i] - this.px[iPrev], this.pz[i] - this.pz[iPrev]) +
        Math.hypot(this.px[iNext] - this.px[i], this.pz[iNext] - this.pz[i]);
      const dvx = this.tx[iNext] - this.tx[iPrev];
      const dvz = this.tz[iNext] - this.tz[iPrev];
      rawCurv[i] = (dvx * this.rx[i] + dvz * this.rz[i]) / Math.max(0.5, localSpanM);
    }
    for (let i = 0; i < this.lutCount; i++) {
      const iP = (i - 1 + this.lutCount) % this.lutCount;
      const iN = (i + 1) % this.lutCount;
      this.curv[i] = rawCurv[iP] * 0.25 + rawCurv[i] * 0.5 + rawCurv[iN] * 0.25;
    }

    // 1:1 Dynamic F1 Track Width profile (relative to 1.90m 2026 F1 car width!)
    const baseW = this.widthMeters;
    const rawHalfW = new Float32Array(this.lutCount);
    const smoothBand = (t: number, a: number, b: number, feather = 0.025): number => {
      const wt = wrapT(t);
      if (isInRangeT(wt, a, b)) {
        const da = forwardDeltaT(a, wt);
        const db = forwardDeltaT(wt, b);
        const edge = Math.min(da, db);
        return Math.min(1, edge / Math.max(0.005, feather));
      }
      return 0;
    };
    for (let i = 0; i < this.lutCount; i++) {
      const t = i / this.lutCount;
      let w = baseW;
      const absC = Math.abs(this.curv[i]);
      if (data.id === 'monaco') {
        w = 10.2;
        w -= smoothBand(t, 0.10, 0.45, 0.03) * 1.0; // Beau Rivage / Casino / Mirabeau / Fairmont (~9.2m realistic!)
        w -= smoothBand(t, 0.46, 0.59, 0.02) * 0.9; // Portier & Tunnel (~9.3m)
        w += smoothBand(t, 0.90, 0.06, 0.03) * 0.6; // Pit straight / Rascasse (~10.8m)
      } else if (data.id === 'baku') {
        w = 12.6;
        w += smoothBand(t, 0.88, 0.06, 0.03) * 1.2; // Main boulevard (~13.8m)
        w -= smoothBand(t, 0.41, 0.52, 0.025) * 5.0; // Turn 8-10 Castle pinch (~7.6m — 4x car width!)
        w -= smoothBand(t, 0.52, 0.66, 0.03) * 1.8; // Uphill old town
      } else if (data.id === 'singapore') {
        w = 11.4;
        w += smoothBand(t, 0.92, 0.06, 0.03) * 1.4; // Pit straight (~12.8m)
        w -= smoothBand(t, 0.14, 0.32, 0.03) * 1.6; // Tight Marina corners (~9.8m)
        w -= smoothBand(t, 0.62, 0.78, 0.03) * 1.8; // Anderson Bridge pinch (~9.6m)
      } else if (data.id === 'suzuka') {
        w = 11.8;
        w -= smoothBand(t, 0.34, 0.56, 0.03) * 1.3; // Degner & Hairpin (~10.5m)
        w += smoothBand(t, 0.88, 0.06, 0.03) * 1.4; // Casio / pit straight (~13.2m)
      } else if (data.id === 'spa') {
        w = 12.6;
        w += smoothBand(t, 0.92, 0.18, 0.03) * 1.6; // La Source / Kemmel wide (~14.2m)
        w -= smoothBand(t, 0.25, 0.42, 0.03) * 1.1; // Les Combes / Rivage
      } else if (data.id === 'austin' || data.id === 'shanghai' || data.id === 'sepang' || data.id === 'silverstone') {
        w = baseW;
        // Real wide overtaking hairpins/T1s narrowing slightly through sweeping Ss
        w += Math.min(1.6, Math.max(0, (absC - 0.015) * 38));
        w -= smoothBand(t, 0.22, 0.44, 0.03) * 1.2;
      } else {
        // Authentic subtle corner widening at heavy braking hairpins
        w += Math.min(1.4, Math.max(0, (absC - 0.018) * 34));
      }
      // Clamp parallel close legs (e.g. Baku boulevard legs 12.3m apart) so track edges never intersect!
      if (data.id === 'baku') {
        w = Math.min(w, 10.6);
      }
      rawHalfW[i] = Math.max(3.8, Math.min(8.6, w * 0.5));
    }
    // Smooth half-width transitions so edges widen & narrow seamlessly with zero kinks
    for (let i = 0; i < this.lutCount; i++) {
      let sum = 0;
      for (let k = -10; k <= 10; k++) {
        sum += rawHalfW[(i + k + this.lutCount) % this.lutCount];
      }
      this.halfWidthLut[i] = sum / 21;
    }

    if (scene) {
      this.buildVisualScene(scene);
    }
  }

  /** Returns exact 1:1 track width in meters at spline coordinate t (varies naturally per section). */
  public getHalfWidthAt(t: number): number {
    const wt = wrapT(t);
    const f = wt * this.lutCount;
    const i0 = Math.floor(f) % this.lutCount;
    const i1 = (i0 + 1) % this.lutCount;
    const a = f - Math.floor(f);
    return this.halfWidthLut[i0] + (this.halfWidthLut[i1] - this.halfWidthLut[i0]) * a;
  }

  public getWidthAt(t: number): number {
    return this.getHalfWidthAt(t) * 2;
  }

  /**
   * Curvature-adaptive spline sampling: keeps straights sparse (~14-18m/seg) and packs dense
   * vertices (~1.8-2.8m/seg) through corners & hairpins so curves look silky with low triangles!
   */
  private computeAdaptiveSamples(): number[] {
    const out: number[] = [0];
    let t = 0;
    const lenM = this.lengthMeters;
    const pit = this.data.pitLane;
    const sTmp: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
    while (t < 0.9999) {
      this.sampleAt(t, sTmp);
      const absC0 = Math.abs(sTmp.curv);
      this.sampleAt(wrapT(t + 10 / lenM), sTmp);
      const absC1 = Math.abs(sTmp.curv);
      const absC = Math.max(absC0, absC1);
      // Higher curvature -> dense arc steps for silky smooth curved barriers & road edges!
      let stepM = 13.0 / (1.0 + absC * 175.0);
      if (absC > 0.015) stepM = Math.min(stepM, 2.6);
      if (absC > 0.035) stepM = Math.min(stepM, 1.5);
      // Extra resolution around pit entry/exit transition curves & Suzuka crossing
      if (isInRangeT(t, wrapT(pit.entryT - 0.022), wrapT(pit.entryLineT + 0.02)) ||
          isInRangeT(t, wrapT(pit.exitLineT - 0.02), wrapT(pit.exitLineT + 0.02))) {
        stepM = Math.min(stepM, 3.2);
      }
      stepM = Math.max(1.25, Math.min(15.0, stepM));
      t += stepM / lenM;
      if (t >= 1.0) break;
      out.push(t);
    }
    out.push(1.0);
    return out;
  }

  /** Strict spatial clearance test preventing ANY prop, stand, building corner, or landmark from intruding into track or pit-lane space. */
  public isClearOfTrack(
    x: number,
    y: number,
    z: number,
    propRadius: number,
    ownT: number,
    ignoreHeight = false,
    ignoreOwnPitCorridor = false
  ): boolean {
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const pitEntryStart = wrapT(pit.entryT - 0.024);
    const pitExitMerge = wrapT(pit.exitLineT + this.getExitMergeM() / this.lengthMeters);
    const pitCorridorExtra = pit.garagesTrackSide ? INVERTED_PIT_OUTER_EXTRA : 12.2;
    for (let i = 0; i < this.lutCount; i += 3) {
      const t = i / this.lutCount;
      const arcGap = Math.abs(deltaT(ownT, t));
      if (arcGap < 0.005) continue;
      if (ignoreOwnPitCorridor && arcGap < 0.032 && isInRangeT(t, pitEntryStart, pitExitMerge)) continue;
      if (!ignoreHeight && Math.abs(y - this.py[i]) > 10.5) continue;
      const dx = x - this.px[i];
      const dz = z - this.pz[i];
      let extra = 0;
      if (!ignoreOwnPitCorridor && isInRangeT(t, pitEntryStart, pitExitMerge)) {
        const lat = dx * this.rx[i] + dz * this.rz[i];
        if (lat * pitDir > 0) extra = pitCorridorExtra;
      }
      const pad = ignoreOwnPitCorridor ? 2.5 : 5.8;
      const minClear = this.halfWidthLut[i] + extra + propRadius + pad;
      if (dx * dx + dz * dz < minClear * minClear) return false;
    }
    return true;
  }

  /** Distance from point (x,z) to nearest non-adjacent track spine edge (handles Suzuka underpass & Baku legs). */
  private minDistToOtherTrackLeg(x: number, z: number, ownT: number, maxHeightDiff = 100): number {
    let best = 9999;
    for (let i = 0; i < this.lutCount; i += 4) {
      const t = i / this.lutCount;
      if (Math.abs(deltaT(ownT, t)) < 0.03) continue;
      const d = Math.hypot(x - this.px[i], z - this.pz[i]) - this.halfWidthLut[i];
      if (d < best) best = d;
    }
    void maxHeightDiff;
    return best;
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

  /**
   * Zero-allocation O(1) world (x, z) -> track (t, lateralOffset) projection using a local ±48 LUT window
   * around hintT (global coarse fallback only if displaced > 90m). Populates `out` with the exact FrenetSample.
   */
  public projectWorldToTrack(
    worldX: number,
    worldZ: number,
    hintT: number,
    out: FrenetSample,
    outProj: { t: number; lateralOffset: number } = this.projOut
  ): { t: number; lateralOffset: number } {
    const N = this.lutCount;
    const hintIdx = Math.floor(wrapT(hintT) * N) % N;

    let bestIdx = hintIdx;
    let bestU = 0;
    let bestDistSq = Infinity;

    const evalSeg = (i0: number) => {
      const i1 = (i0 + 1) % N;
      const ax = this.px[i0];
      const az = this.pz[i0];
      const dx = this.px[i1] - ax;
      const dz = this.pz[i1] - az;
      const lenSq = dx * dx + dz * dz;
      let u = 0;
      if (lenSq > 1e-6) {
        u = ((worldX - ax) * dx + (worldZ - az) * dz) / lenSq;
        if (u < 0) u = 0;
        else if (u > 1) u = 1;
      }
      const cx = ax + dx * u;
      const cz = az + dz * u;
      const ex = worldX - cx;
      const ez = worldZ - cz;
      const dSq = ex * ex + ez * ez;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i0;
        bestU = u;
      }
    };

    const window = 48;
    for (let k = -window; k <= window; k++) {
      evalSeg((hintIdx + k + N) % N);
    }

    // Coarse global fallback if somehow far from hint (e.g. abrupt reset/teleport)
    if (bestDistSq > 90 * 90) {
      let coarseIdx = bestIdx;
      let coarseSq = bestDistSq;
      for (let i = 0; i < N; i += 8) {
        const ex = worldX - this.px[i];
        const ez = worldZ - this.pz[i];
        const dSq = ex * ex + ez * ez;
        if (dSq < coarseSq) {
          coarseSq = dSq;
          coarseIdx = i;
        }
      }
      for (let k = -10; k <= 10; k++) {
        evalSeg((coarseIdx + k + N) % N);
      }
    }

    const projT = wrapT((bestIdx + bestU) / N);
    this.sampleAt(projT, out);
    const lat = (worldX - out.px) * out.rx + (worldZ - out.pz) * out.rz;
    outProj.t = projT;
    outProj.lateralOffset = lat;
    return outProj;
  }

  private getExitMergeM(): number {
    return this.data.pitLane.exitMergeM ?? 165;
  }

  /** Matches the rendered barrier distance from centerline 1:1 on either left (-1) or right (+1) side. */
  public getBarrierHalfWidthAt(t: number, side: -1 | 1): number {
    const wt = wrapT(t);
    const halfW = this.getHalfWidthAt(wt);
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const entryStartT = wrapT(pit.entryT - 0.024);
    const exitMergeM = this.getExitMergeM();
    const exitMergeT = wrapT(pit.exitLineT + exitMergeM / this.lengthMeters);
    const seg = this.getSegmentAt(wt);
    const spec = parseSideDescriptor(side < 0 ? seg.left : seg.right);
    const tightOff = this.data.id === 'monaco' ? 1.05 : this.isStreetCircuit ? 1.45 : 2.2;
    const normalOff = spec.verge === 'none' ? halfW + tightOff : halfW + 7.2;

    if (pit.exitStyle === 'yas_marina_tunnel' && isInRangeT(wt, pit.exitLineT, exitMergeT)) {
      const tunnelEndT = wrapT(pit.exitLineT + (pit.tunnelLengthM ?? 185) / this.lengthMeters);
      const rejoinDir = (pit.exitRejoinSide ?? 'left') === 'right' ? 1 : -1;
      if (side === rejoinDir && isInRangeT(wt, tunnelEndT, exitMergeT)) {
        const u = Math.max(0, Math.min(1, forwardDeltaT(tunnelEndT, wt) / Math.max(1e-4, forwardDeltaT(tunnelEndT, exitMergeT))));
        const taper = u < 0.55 ? 0 : (u - 0.55) / 0.45;
        return Math.max(normalOff, halfW + 6.8 * (1 - taper) + tightOff * taper);
      }
      return normalOff;
    }

    if (side === pitDir && isInRangeT(wt, entryStartT, exitMergeT)) {
      const pitComplexOuter = pit.garagesTrackSide ? INVERTED_PIT_OUTER_EXTRA + 0.2 : 12.2;
      if (isInRangeT(wt, pit.entryLineT, pit.exitLineT)) {
        if (pit.garagesTrackSide) {
          const remExitM = forwardDeltaT(wt, pit.exitLineT) * this.lengthMeters;
          if (remExitM >= 0 && remExitM < 38.0) {
            const u = Math.max(0, Math.min(1, 1.0 - remExitM / 38.0));
            const sT = u * u * (3 - 2 * u);
            return halfW + pitComplexOuter * (1 - sT) + 7.6 * sT;
          }
        }
        return halfW + pitComplexOuter; // Full Two-Lane FIA Pit Complex (or inverted Monaco harbour Fast Lane!)
      }
      if (isInRangeT(wt, entryStartT, pit.entryLineT)) {
        const entryWide = Math.max(normalOff, halfW + 7.4);
        if (isInRangeT(wt, entryStartT, pit.entryT)) {
          const u0 = Math.max(0, Math.min(1, forwardDeltaT(entryStartT, wt) / Math.max(1e-4, forwardDeltaT(entryStartT, pit.entryT))));
          const s0 = u0 * u0 * (3 - 2 * u0);
          return normalOff + (entryWide - normalOff) * s0;
        }
        const u1 = Math.max(0, Math.min(1, forwardDeltaT(pit.entryT, wt) / Math.max(1e-4, forwardDeltaT(pit.entryT, pit.entryLineT))));
        const s1 = pit.garagesTrackSide ? Math.pow(u1, 0.75) : u1 * u1 * (3 - 2 * u1);
        const entryFlare =
          pit.entryStyle === 'chicane'
            ? 2.2 * Math.sin(u1 * Math.PI)
            : pit.entryStyle === 'wide_sweep'
              ? 2.6 * Math.sin(u1 * Math.PI)
              : 0;
        return entryWide + (halfW + pitComplexOuter - entryWide) * s1 + entryFlare;
      }
      // Smoothly tapered outer pit-exit barrier so exiting cars NEVER slam into an inward step!
      const u = Math.max(0, Math.min(1, forwardDeltaT(pit.exitLineT, wt) / Math.max(1e-4, forwardDeltaT(pit.exitLineT, exitMergeT))));
      const exitStartOuter = pit.garagesTrackSide ? 6.4 : 12.2;
      const exitOuter = u < 0.25 ? exitStartOuter - (u / 0.25) * (exitStartOuter - 6.4) : u < 0.65 ? 6.4 : 6.4 * (1 - (u - 0.65) / 0.35) + Math.max(tightOff, 2.2) * ((u - 0.65) / 0.35);
      return Math.max(normalOff, halfW + exitOuter);
    }
    return normalOff;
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
    const halfW = this.getHalfWidthAt(wt);
    const absD = Math.abs(lateralOffset);

    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const entryStartT = wrapT(pit.entryT - 0.014);
    const exitMergeM = this.getExitMergeM();
    const exitMergeT = wrapT(pit.exitLineT + exitMergeM / this.lengthMeters);
    const exitGravelEndT = wrapT(pit.exitLineT + (exitMergeM + 80) / this.lengthMeters);
    if (isInRangeT(wt, entryStartT, exitMergeT)) {
      const signedLat = lateralOffset * pitDir;
      if (pit.exitStyle === 'yas_marina_tunnel' && isInRangeT(wt, pit.exitLineT, exitMergeT)) {
        const tunnelEndT = wrapT(pit.exitLineT + (pit.tunnelLengthM ?? 185) / this.lengthMeters);
        const rejoinDir = (pit.exitRejoinSide ?? 'left') === 'right' ? 1 : -1;
        if (isInRangeT(wt, tunnelEndT, exitMergeT)) {
          const u = Math.max(0, Math.min(1, forwardDeltaT(tunnelEndT, wt) / Math.max(1e-4, forwardDeltaT(tunnelEndT, exitMergeT))));
          const exitAsphaltOuter = u < 0.55 ? 5.6 : 5.6 * (1 - (u - 0.55) / 0.45) + 0.55;
          if (lateralOffset * rejoinDir >= halfW - 0.25 && lateralOffset * rejoinDir <= halfW + exitAsphaltOuter) return 'asphalt';
        }
      } else if (isInRangeT(wt, pit.exitLineT, exitMergeT)) {
        const u = Math.max(0, Math.min(1, forwardDeltaT(pit.exitLineT, wt) / Math.max(1e-4, forwardDeltaT(pit.exitLineT, exitMergeT))));
        const exitAsphaltOuter = u < 0.55 ? 5.8 : 5.8 * (1 - (u - 0.55) / 0.45) + 0.55;
        if (signedLat >= halfW - 0.25 && signedLat <= halfW + exitAsphaltOuter) return 'asphalt';
        if (signedLat > halfW + exitAsphaltOuter) return 'gravel';
      } else if (signedLat >= halfW - 0.25 && signedLat <= halfW + (pit.garagesTrackSide ? INVERTED_PIT_OUTER_EXTRA : 11.8)) {
        return 'asphalt';
      }
    }
    if (pit.exitStyle !== 'yas_marina_tunnel' && isInRangeT(wt, pit.exitLineT, exitGravelEndT) && lateralOffset * pitDir > halfW + 0.55) {
      return 'gravel';
    }

    if (absD <= halfW) return 'asphalt';

    if (absD <= halfW + 1.25 && this.data.cornerKerbs) {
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
    // Off-track street apron outside white lines is dusty painted concrete (never full race asphalt!)
    return 'painted';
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

  public getDrsZoneAt(
    t: number,
    lowGrip = false,
  ): { index: number; detectionT: number; startT: number; endT: number } | null {
    const zones = this.data.drsZones;
    if (!zones || zones.length === 0) return null;
    const wt = wrapT(t);
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (lowGrip && z.lowGripStartT === null) continue;
      const effStart = lowGrip ? (z.lowGripStartT ?? z.startT) : z.startT;
      if (isInRangeT(wt, effStart, z.endT)) {
        return { index: i, detectionT: z.detectionT, startT: effStart, endT: z.endT };
      }
    }
    return null;
  }

  public isInDrsZone(t: number, lowGrip = false): boolean {
    return this.getDrsZoneAt(t, lowGrip) !== null;
  }

  public isInTunnel(t: number): boolean {
    if (!this.data.hasTunnel || !this.data.tunnelRangeT) return false;
    return isInRangeT(t, this.data.tunnelRangeT[0], this.data.tunnelRangeT[1]);
  }

  private readonly cornerCueScratch: { active: boolean; direction: 'LEFT' | 'RIGHT'; distanceM: number; stage: 'APPROACH' | 'BRAKE' | 'TURN_IN' } = {
    active: false,
    direction: 'RIGHT',
    distanceM: 0,
    stage: 'APPROACH',
  };

  /** Zero-allocation upcoming corner turn-in cue derived purely from real FIA braking zones. */
  public getUpcomingCornerCue(
    t: number,
    speedMs: number
  ): { active: boolean; direction: 'LEFT' | 'RIGHT'; distanceM: number; stage: 'APPROACH' | 'BRAKE' | 'TURN_IN' } | null {
    const zones = this.data.brakingZones;
    if (!zones || zones.length === 0 || speedMs < 14) return null;
    const wt = wrapT(t);
    let bestDist = Infinity;
    let bestDir: 'LEFT' | 'RIGHT' = 'RIGHT';
    for (let i = 0; i < zones.length; i++) {
      const bz = zones[i];
      const distM = forwardDeltaT(wt, bz.apexT) * this.lengthMeters;
      if (distM > 6 && distM < 195 && distM < bestDist) {
        bestDist = distM;
        bestDir = bz.boardsSide === 'left' ? 'RIGHT' : 'LEFT';
      }
    }
    if (!Number.isFinite(bestDist)) return null;
    this.cornerCueScratch.active = true;
    this.cornerCueScratch.direction = bestDir;
    this.cornerCueScratch.distanceM = Math.round(bestDist);
    this.cornerCueScratch.stage = bestDist <= 38 ? 'TURN_IN' : bestDist <= 105 ? 'BRAKE' : 'APPROACH';
    return this.cornerCueScratch;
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

  /** O(1) FIA digital marshal light panel color update (zero draw-call overhead). */
  public updateMarshalPanels(flag: string, nowMs: number): void {
    if (this.vegasSphereMesh) {
      this.vegasSphereMesh.rotation.y = (nowMs * 0.000075) % (Math.PI * 2);
    }
    if (!this.marshalPanelMat) return;
    const flash = Math.floor(nowMs / 320) % 2 === 0;
    if (flag === 'YELLOW' || flag === 'VSC' || flag === 'SC') {
      this.marshalPanelMat.color.setHex(flash ? 0xfacc15 : 0x713f12);
    } else if (flag === 'BLUE') {
      this.marshalPanelMat.color.setHex(flash ? 0x3b82f6 : 0x1e3a8a);
    } else if (flag === 'RED') {
      this.marshalPanelMat.color.setHex(flash ? 0xef4444 : 0x7f1d1d);
    } else {
      this.marshalPanelMat.color.setHex(0x1e293b);
    }
  }

  /** Anchors the 3D holographic ("illusory") turn-in box inside the Fast Lane 18m before the player's team garage. */
  public configurePlayerPitBox(teamBoxT: number): void {
    if (!this.pitTurnInGroup) return;
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const boxT = teamBoxT >= 0 ? teamBoxT : pit.boxStopT;
    const turnInT = wrapT(boxT - 18.0 / this.lengthMeters);
    const s: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
    this.sampleAt(turnInT, s);
    const hw = this.getHalfWidthAt(turnInT);
    const lat = pitDir * (hw + getPitFastLaneExtra(pit));
    this.pitTurnInGroup.position.set(
      s.px + s.rx * lat,
      s.py + Math.sin(s.bankRad) * lat + 0.04,
      s.pz + s.rz * lat
    );
    this.pitTurnInGroup.rotation.set(s.pitch, s.yaw, 0, 'YXZ');
    this.pitTurnInGroup.updateMatrixWorld(true);
  }

  /** Updates the 3D holographic F1 25 Pit Turn-In Gate visibility, color (Cyan -> Purple -> Green/Amber/Red) & pulse. */
  public updatePitTurnInBox(
    pitState: PitState,
    countdownSec: number | null,
    quality: PitTurnInQuality,
    nowMs: number
  ): void {
    if (!this.pitTurnInGroup || !this.pitTurnInWallMat || !this.pitTurnInChevMat) return;
    const show =
      pitState === 'REQUESTED' ||
      pitState === 'ENTERING' ||
      pitState === 'FAST_LANE' ||
      pitState === 'BOX_TURN_IN';
    this.pitTurnInGroup.visible = show;
    if (!show) return;

    const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.014);
    let hex = 0x22d3ee; // Cyan countdown approach
    let wallOp = 0.24 + pulse * 0.08;
    let chevOp = 0.78 + pulse * 0.16;

    if (pitState === 'BOX_TURN_IN') {
      if (quality === 'OPTIMAL') {
        hex = 0x22c55e; // Vivid Emerald Green!
        wallOp = 0.34;
        chevOp = 0.95;
      } else if (quality === 'MISSED') {
        hex = 0xef4444; // Red overshoot
        wallOp = 0.30;
        chevOp = 0.85;
      } else {
        hex = 0xf59e0b; // Amber Early/Late
        wallOp = 0.30;
        chevOp = 0.88;
      }
    } else if (pitState === 'FAST_LANE' && countdownSec !== null && countdownSec <= 0.35 && countdownSec >= -0.24) {
      // Iconic F1 25 Purple optimal turn-in window!
      hex = 0xd946ef;
      wallOp = 0.38 + pulse * 0.12;
      chevOp = 0.96;
    }

    this.pitTurnInWallMat.color.setHex(hex);
    this.pitTurnInWallMat.opacity = wallOp;
    this.pitTurnInChevMat.color.setHex(hex);
    this.pitTurnInChevMat.opacity = chevOp;
  }

  /** Official FIA Safety Car Line 1 (SC1) near pit entry. */
  public getSc1T(): number {
    return wrapT(this.data.pitLane.entryLineT);
  }

  /** Official FIA Safety Car Line 2 (SC2) near pit exit (after tunnel emergence at Yas Marina). */
  public getSc2T(): number {
    const pit = this.data.pitLane;
    if (pit.exitStyle === 'yas_marina_tunnel') {
      return wrapT(pit.exitLineT + (pit.tunnelLengthM ?? 185) / this.lengthMeters);
    }
    return wrapT(pit.exitLineT);
  }

  /** Updates the 3D holographic starting grid box marker during Formation Lap parking. */
  public updateGridBoxMarker(
    visible: boolean,
    gridT: number,
    gridLat: number,
    distM: number | null,
    nowMs: number
  ): void {
    if (!this.gridBoxGroup) {
      this.gridBoxGroup = new THREE.Group();
      this.gridBoxGroup.name = 'gridBoxParkingGate';
      this.gridBoxMat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: 0xd946ef,
          transparent: true,
          opacity: 0.42,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      const wallGeo = this.trackGeo(new THREE.BoxGeometry(0.08, 1.15, 5.4));
      const lw = new THREE.Mesh(wallGeo, this.gridBoxMat);
      lw.position.set(-1.35, 0.58, 0);
      const rw = new THREE.Mesh(wallGeo, this.gridBoxMat);
      rw.position.set(1.35, 0.58, 0);
      const frontGeo = this.trackGeo(new THREE.BoxGeometry(2.78, 0.08, 0.22));
      const fw = new THREE.Mesh(frontGeo, this.gridBoxMat);
      fw.position.set(0, 0.06, -2.7);
      const floorGeo = this.trackGeo(new THREE.PlaneGeometry(2.6, 5.2));
      floorGeo.rotateX(-Math.PI / 2);
      const floorMat = this.trackMat(
        new THREE.MeshBasicMaterial({
          color: 0xd946ef,
          transparent: true,
          opacity: 0.16,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      const floor = new THREE.Mesh(floorGeo, floorMat);
      floor.position.set(0, 0.04, 0);
      const leadGeo = this.trackGeo(new THREE.PlaneGeometry(0.42, 14.0));
      leadGeo.rotateX(-Math.PI / 2);
      const leadStrip = new THREE.Mesh(leadGeo, this.gridBoxMat);
      leadStrip.position.set(0, 0.045, 9.7);
      const stopTickGeo = this.trackGeo(new THREE.PlaneGeometry(2.6, 0.28));
      stopTickGeo.rotateX(-Math.PI / 2);
      const stopTick = new THREE.Mesh(stopTickGeo, this.gridBoxMat);
      stopTick.position.set(0, 0.05, 0.0);
      this.gridBoxGroup.add(lw, rw, fw, floor, leadStrip, stopTick);
      this.gridBoxGroup.visible = false;
      this.group.add(this.gridBoxGroup);
    }
    this.gridBoxGroup.visible = visible;
    if (!visible || !this.gridBoxMat) return;
    const s: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
    this.sampleAt(wrapT(gridT), s);
    this.gridBoxGroup.position.set(
      s.px + s.rx * gridLat,
      s.py + Math.sin(s.bankRad) * gridLat,
      s.pz + s.rz * gridLat
    );
    this.gridBoxGroup.rotation.set(s.pitch, s.yaw, 0, 'YXZ');
    const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.012);
    const absD = distM !== null ? Math.abs(distM) : 99;
    const colorHex = absD <= 1.6 ? 0x22c55e : absD <= 6.0 ? 0xfacc15 : 0xd946ef;
    this.gridBoxMat.color.setHex(colorHex);
    this.gridBoxMat.opacity = 0.34 + pulse * 0.18;
  }

  /** Stamps a lightweight tyre skidmark quad onto the pre-allocated ring buffer (zero allocations). */
  public addSkidmarkQuad(
    wx: number,
    wy: number,
    wz: number,
    yaw: number,
    halfWidth = 0.20,
    length = 0.85
  ): void {
    if (!this.skidGeo) return;
    const fx = -Math.sin(yaw) * length * 0.5;
    const fz = -Math.cos(yaw) * length * 0.5;
    const rx = Math.cos(yaw) * halfWidth;
    const rz = -Math.sin(yaw) * halfWidth;
    const y = wy + 0.036;
    const base = this.skidCursor * 12;
    this.skidCursor = (this.skidCursor + 1) % this.skidMaxQuads;

    this.skidPos[base + 0] = wx - fx - rx;
    this.skidPos[base + 1] = y;
    this.skidPos[base + 2] = wz - fz - rz;

    this.skidPos[base + 3] = wx - fx + rx;
    this.skidPos[base + 4] = y;
    this.skidPos[base + 5] = wz - fz + rz;

    this.skidPos[base + 6] = wx + fx - rx;
    this.skidPos[base + 7] = y;
    this.skidPos[base + 8] = wz + fz - rz;

    this.skidPos[base + 9] = wx + fx + rx;
    this.skidPos[base + 10] = y;
    this.skidPos[base + 11] = wz + fz + rz;

    (this.skidGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public clearSkidmarks(): void {
    if (!this.skidGeo) return;
    for (let i = 0; i < this.skidMaxQuads * 4; i++) {
      this.skidPos[i * 3 + 1] = -999;
    }
    this.skidCursor = 0;
    (this.skidGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public followCamera(x: number, y: number, z: number): void {
    if (this.skyMesh) {
      this.skyMesh.position.set(x, y, z);
    }
  }

  public applyTimeOfDay(tod: TimeOfDay, scene: THREE.Scene): void {
    const isNight = tod === 'NIGHT';
    const isSunset = tod === 'SUNSET';
    const topHex = isNight ? '#0b101d' : isSunset ? '#2f3e78' : '#4b8fd6';
    const midHex = isNight ? '#162238' : isSunset ? '#9c6e8e' : '#9ac4ea';
    const horHex = isNight ? '#24344d' : isSunset ? '#f5b884' : '#dce8f3';
    const fogDensity = isNight ? 0.00085 : isSunset ? 0.00062 : 0.00055;
    const addClouds = !isNight;
    scene.background = new THREE.Color(horHex);
    scene.fog = new THREE.FogExp2(horHex, fogDensity);
    if (this.skyMesh && typeof document !== 'undefined') {
      const mat = this.skyMesh.material as THREE.MeshBasicMaterial;
      mat.map = this.trackTex(createSkyCloudTexture(topHex, midHex, horHex, tod));
      mat.needsUpdate = true;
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
    // 1. Crisp GoRaceF1-inspired daylight sky with light clear horizon fog so corners pop sharply
    const isSunset = this.data.id === 'abudhabi';
    const skyMode: TimeOfDay = this.isNightTrack ? 'NIGHT' : isSunset ? 'SUNSET' : 'NOON';
    const topHex = this.isNightTrack ? '#0b101d' : isSunset ? (this.data.sky?.[0] || '#2f3e78') : '#4b8fd6';
    const midHex = this.isNightTrack ? '#162238' : isSunset ? (this.data.sky?.[1] || '#9c6e8e') : '#9ac4ea';
    const horHex = this.isNightTrack ? '#24344d' : isSunset ? (this.data.sky?.[2] || '#f5b884') : '#dce8f3';
    const skyTex = this.trackTex(createSkyCloudTexture(topHex, midHex, horHex, skyMode));
    const skyGeo = this.trackGeo(new THREE.SphereGeometry(2600, 32, 20));
    const skyMesh = new THREE.Mesh(
      skyGeo,
      this.trackMat(new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false }))
    );
    skyMesh.frustumCulled = false;
    skyMesh.renderOrder = -1000;
    this.skyMesh = skyMesh;
    this.group.add(skyMesh);

    const fogColor = new THREE.Color(horHex);
    scene.background = fogColor;
    scene.fog = new THREE.FogExp2(fogColor.getHex(), this.isNightTrack ? 0.00085 : 0.00055);

    // 2. Clean matte circuit-authentic ground plane
    const isMonaco = this.data.id === 'monaco';
    const isBaku = this.data.id === 'baku';
    const isDesert = (this.data.region === 'MIDDLE_EAST' && !isBaku) || this.data.id === 'lasvegas';
    const groundTex = this.trackTex(
      this.isNightTrack
        ? createGrassTexture(this.isStreetCircuit ? '#222832' : '#1f362a', this.isStreetCircuit ? '#262d38' : '#223a2d', this.maxAniso)
        : isMonaco
          ? createGrassTexture('#b0a99b', '#aba496', this.maxAniso)
          : isBaku
            ? createGrassTexture('#7d858f', '#777f89', this.maxAniso)
            : isDesert
              ? createGrassTexture('#d4c39e', '#cfc09b', this.maxAniso)
              : this.isStreetCircuit
                ? createGrassTexture('#8a929e', '#858d99', this.maxAniso)
                : createGrassTexture('#5e9348', '#598d44', this.maxAniso)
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
    ground.position.y = this.data.id === 'abudhabi' ? minSpineY - 7.5 : minSpineY - 3.5;
    this.freezeStatic(ground);
    this.group.add(ground);

    // 3. Crisp Deep Charcoal Asphalt (#3c424c) w/ rubbered groove & pure white edges
    const asphaltTex = this.trackTex(createAsphaltTexture(this.isNightTrack ? '#2e343e' : '#3c424c', this.maxAniso));
    const baseHalfW = this.widthMeters * 0.5;
    const adaptiveT = this.computeAdaptiveSamples();
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const exitGravelEndT = wrapT(pit.exitLineT + 205 / this.lengthMeters);
    const skirtFloorY = minSpineY - 8.0;

    const roadPos: number[] = [];
    const roadUv: number[] = [];
    const roadCol: number[] = [];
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
    const sAhead: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
    const sBack: FrenetSample = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0, yaw: 0, pitch: 0, bankRad: 0, curv: 0 };
    const cTmp = new THREE.Color();
    const LANE_U = [-1.0, -0.52, 0.0, 0.52, 1.0];
    let vBase = 0;
    let lBase = 0;
    let skBase = 0;
    let prevSkirtOkL = false;
    let prevSkirtOkR = false;
    let skLBase = -1;
    let skRBase = -1;
    let skLVertCount = 0;
    let skRVertCount = 0;
    const skirtPosL: number[] = [];
    const skirtColL: number[] = [];
    const skirtIdxL: number[] = [];
    const skirtPosR: number[] = [];
    const skirtColR: number[] = [];
    const skirtIdxR: number[] = [];

    for (let i = 0; i < adaptiveT.length; i++) {
      const t = adaptiveT[i];
      this.sampleAt(t, s);
      this.sampleAt(wrapT(t + 36 / this.lengthMeters), sAhead);
      this.sampleAt(wrapT(t - 28 / this.lengthMeters), sBack);
      const halfW = this.getHalfWidthAt(t);
      const bankSin = Math.sin(s.bankRad);
      const rx = s.rx;
      const ry = bankSin;
      const rz = s.rz;

      // Natural organic rubbering & marbles (NO neon painted racing line!)
      const cNow = s.curv;
      const cNext = sAhead.curv;
      const cPrev = sBack.curv;
      const absNow = Math.abs(cNow);
      const absNext = Math.abs(cNext);
      const absPrev = Math.abs(cPrev);
      let idealU = 0;
      let grooveStrength = 0.04;
      let brakingDark = 0;
      if (absNow > 0.008) {
        idealU = Math.sign(cNow) * Math.min(0.68, absNow * 38);
        grooveStrength = Math.min(0.15, 0.06 + absNow * 2.4);
      } else if (absNext > 0.014) {
        idealU = -Math.sign(cNext) * Math.min(0.58, absNext * 28);
        grooveStrength = 0.11;
        brakingDark = Math.min(0.10, absNext * 2.2);
      } else if (absPrev > 0.012) {
        idealU = -Math.sign(cPrev) * Math.min(0.62, absPrev * 30);
        grooveStrength = 0.10;
      }

      const vCoord = t * (this.lengthMeters / 22);
      for (let k = 0; k < 5; k++) {
        const u = LANE_U[k];
        const lat = u * halfW;
        roadPos.push(s.px + rx * lat, s.py + ry * lat, s.pz + rz * lat);
        roadUv.push((u + 1) * 0.5, vCoord);
        const distFromGroove = Math.abs(u - idealU);
        const rubber = Math.exp(-((distFromGroove / 0.42) ** 2));
        const offLineMarbles = absNow > 0.010 && u * Math.sign(cNow) < -0.45 ? 0.06 : 0;
        const shade = Math.max(0.76, Math.min(1.07, 1.0 - rubber * (grooveStrength + brakingDark) + offLineMarbles));
        roadCol.push(shade, shade, shade);
      }
      if (i < adaptiveT.length - 1) {
        const b = i * 5;
        for (let k = 0; k < 4; k++) {
          roadIdx.push(b + k, b + k + 1, b + k + 5, b + k + 1, b + k + 6, b + k + 5);
        }
      }

      const seg = this.getSegmentAt(t);
      const lSpec = parseSideDescriptor(seg.left);
      const rSpec = parseSideDescriptor(seg.right);
      const exitMergeT = wrapT(pit.exitLineT + this.getExitMergeM() / this.lengthMeters);
      const isYasTun = pit.exitStyle === 'yas_marina_tunnel';
      const yasTunEndT = isYasTun ? wrapT(pit.exitLineT + (pit.tunnelLengthM ?? 185) / this.lengthMeters) : pit.exitLineT;
      const inPitZone = isInRangeT(t, wrapT(pit.entryT - 0.022), exitMergeT);
      const inPitExitGravel = !isYasTun && isInRangeT(t, pit.exitLineT, exitGravelEndT);
      const inYasPortalR = isYasTun && isInRangeT(t, wrapT(pit.exitLineT - 0.004), wrapT(pit.exitLineT + 0.016));
      const inYasPortalL = isYasTun && isInRangeT(t, wrapT(yasTunEndT - 0.012), wrapT(yasTunEndT + 0.006));
      const tightW = isMonaco ? 1.05 : this.isStreetCircuit ? 1.45 : 2.2;
      let lVergeW = lSpec.verge === 'none' ? tightW : 7.5;
      let rVergeW = rSpec.verge === 'none' ? tightW : 7.5;
      if (inPitZone && pitDir < 0) lVergeW = Math.max(lVergeW, 12.6);
      if (inPitZone && pitDir > 0) rVergeW = Math.max(rVergeW, 12.6);
      if (inYasPortalR) rVergeW = 0.2;
      if (inYasPortalL) lVergeW = 0.2;

      // Clamp verges dynamically on close parallel legs (Baku / Suzuka overpass!) so zero edge crosses another road!
      if (!(inPitZone && pitDir < 0)) {
        const clearL = this.minDistToOtherTrackLeg(s.px - rx * (halfW + lVergeW), s.pz - rz * (halfW + lVergeW), t);
        if (clearL < 1.5) {
          const edgeClearL = this.minDistToOtherTrackLeg(s.px - rx * (halfW + 0.15), s.pz - rz * (halfW + 0.15), t);
          lVergeW = Math.max(0.05, Math.min(lVergeW, edgeClearL - 0.35));
        }
      }
      if (!(inPitZone && pitDir > 0)) {
        const clearR = this.minDistToOtherTrackLeg(s.px + rx * (halfW + rVergeW), s.pz + rz * (halfW + rVergeW), t);
        if (clearR < 1.5) {
          const edgeClearR = this.minDistToOtherTrackLeg(s.px + rx * (halfW + 0.15), s.pz + rz * (halfW + 0.15), t);
          rVergeW = Math.max(0.05, Math.min(rVergeW, edgeClearR - 0.35));
        }
      }

      const vergeHex = (v: ParsedSide['verge'], isPitApron: boolean, isExitGravel: boolean) =>
        isPitApron
          ? 0x464c56
          : isExitGravel
            ? 0xc9bd9f
            : isMonaco
              ? 0x676b73
              : v === 'gravel'
                ? 0xc9bd9f
                : v === 'sand'
                  ? 0xd2bf94
                  : v === 'painted'
                    ? (this.data.id === 'abudhabi' ? 0x2c89af : 0x546474)
                    : v === 'grass'
                      ? (this.isNightTrack ? 0x1e382b : 0x4b7d39)
                      : 0x5c626d;

      cTmp.setHex(vergeHex(lSpec.verge, inPitZone && pitDir < 0, inPitExitGravel && pitDir < 0));
      vergePos.push(
        s.px - rx * (halfW + lVergeW), s.py - ry * (halfW + lVergeW) - 0.03, s.pz - rz * (halfW + lVergeW),
        s.px - rx * (halfW - 0.08), s.py - ry * (halfW - 0.08) - 0.02, s.pz - rz * (halfW - 0.08)
      );
      vergeCol.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);

      cTmp.setHex(vergeHex(rSpec.verge, inPitZone && pitDir > 0, inPitExitGravel && pitDir > 0));
      vergePos.push(
        s.px + rx * (halfW - 0.08), s.py + ry * (halfW - 0.08) - 0.02, s.pz + rz * (halfW - 0.08),
        s.px + rx * (halfW + rVergeW), s.py + ry * (halfW + rVergeW) - 0.03, s.pz + rz * (halfW + rVergeW)
      );
      vergeCol.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);

      if (i < adaptiveT.length - 1) {
        vergeIdx.push(vBase, vBase + 1, vBase + 4, vBase + 1, vBase + 5, vBase + 4);
        vergeIdx.push(vBase + 2, vBase + 3, vBase + 6, vBase + 3, vBase + 7, vBase + 6);
      }
      vBase += 4;

      // Grounded retaining walls / embankment skirts — fall back to tight vertical concrete wall on close parallel legs!
      const skirtColor = this.isNightTrack
        ? (this.isStreetCircuit ? 0x262c36 : 0x1a2824)
        : isMonaco
          ? 0x878074
          : isBaku
            ? 0x9b9385
            : isDesert
              ? 0xb29a76
              : this.isStreetCircuit
                ? 0x6c727c
                : 0x3b5933;
      const wallSkirtColor = this.isNightTrack
        ? 0x1e242e
        : isMonaco
          ? 0x7c766b
          : isBaku
            ? 0x827b6f
            : isDesert
              ? 0x9b8564
              : 0x575d66;
      const skirtSpread = isMonaco ? 4.5 : isBaku ? 4.2 : this.isStreetCircuit ? 6.5 : 16.0;
      const isSuzukaBridge = this.data.id === 'suzuka' && isInRangeT(t, 0.780, 0.835);
      const lEdgeX = s.px - rx * (halfW + lVergeW);
      const lEdgeZ = s.pz - rz * (halfW + lVergeW);
      const rEdgeX = s.px + rx * (halfW + rVergeW);
      const rEdgeZ = s.pz + rz * (halfW + rVergeW);
      const lWideOutX = s.px - rx * (halfW + lVergeW + skirtSpread);
      const lWideOutZ = s.pz - rz * (halfW + lVergeW + skirtSpread);
      const rWideOutX = s.px + rx * (halfW + rVergeW + skirtSpread);
      const rWideOutZ = s.pz + rz * (halfW + rVergeW + skirtSpread);
      const lWideOk =
        this.minDistToOtherTrackLeg(lWideOutX, lWideOutZ, t) > 4.0 &&
        this.minDistToOtherTrackLeg(s.px - rx * halfW, s.pz - rz * halfW, t) > 6.0;
      const rWideOk =
        this.minDistToOtherTrackLeg(rWideOutX, rWideOutZ, t) > 4.0 &&
        this.minDistToOtherTrackLeg(s.px + rx * halfW, s.pz + rz * halfW, t) > 6.0;
      const lCanBuild = !isSuzukaBridge && !(inPitZone && pitDir < 0) && !inYasPortalL;
      const rCanBuild = !isSuzukaBridge && !(inPitZone && pitDir > 0) && !inYasPortalR;
      const lSkirtOk = lCanBuild && (lWideOk || this.minDistToOtherTrackLeg(lEdgeX, lEdgeZ, t) > -0.3);
      const rSkirtOk = rCanBuild && (rWideOk || this.minDistToOtherTrackLeg(rEdgeX, rEdgeZ, t) > -0.3);

      if (lSkirtOk) {
        const useSpread = lWideOk ? skirtSpread : 0.25;
        cTmp.setHex(lWideOk ? skirtColor : wallSkirtColor);
        const lOutX = s.px - rx * (halfW + lVergeW + useSpread);
        const lOutZ = s.pz - rz * (halfW + lVergeW + useSpread);
        skirtPosL.push(
          lEdgeX, s.py - ry * (halfW + lVergeW) - 0.05, lEdgeZ,
          lOutX, skirtFloorY, lOutZ
        );
        skirtColL.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);
        if (prevSkirtOkL && skLBase >= 0) {
          skirtIdxL.push(skLBase, skLBase + 1, skLVertCount, skLBase + 1, skLVertCount + 1, skLVertCount);
        }
        skLBase = skLVertCount;
        skLVertCount += 2;
      }
      prevSkirtOkL = lSkirtOk;

      if (rSkirtOk) {
        const useSpread = rWideOk ? skirtSpread : 0.25;
        cTmp.setHex(rWideOk ? skirtColor : wallSkirtColor);
        const rOutX = s.px + rx * (halfW + rVergeW + useSpread);
        const rOutZ = s.pz + rz * (halfW + rVergeW + useSpread);
        skirtPosR.push(
          rEdgeX, s.py + ry * (halfW + rVergeW) - 0.05, rEdgeZ,
          rOutX, skirtFloorY, rOutZ
        );
        skirtColR.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);
        if (prevSkirtOkR && skRBase >= 0) {
          skirtIdxR.push(skRBase, skRBase + 1, skRVertCount, skRBase + 1, skRVertCount + 1, skRVertCount);
        }
        skRBase = skRVertCount;
        skRVertCount += 2;
      }
      prevSkirtOkR = rSkirtOk;

      // Crisp curved 0.22m banking-matched white track-edge lines following dynamic 1:1 width!
      const lo = halfW - 0.34;
      const lw = 0.22;
      linePos.push(
        s.px - rx * (lo + lw), s.py - ry * (lo + lw) + 0.032, s.pz - rz * (lo + lw),
        s.px - rx * lo, s.py - ry * lo + 0.032, s.pz - rz * lo,
        s.px + rx * lo, s.py + ry * lo + 0.032, s.pz + rz * lo,
        s.px + rx * (lo + lw), s.py + ry * (lo + lw) + 0.032, s.pz + rz * (lo + lw)
      );
      if (i < adaptiveT.length - 1) {
        lineIdx.push(lBase, lBase + 1, lBase + 4, lBase + 1, lBase + 5, lBase + 4);
        lineIdx.push(lBase + 2, lBase + 3, lBase + 6, lBase + 3, lBase + 7, lBase + 6);
      }
      lBase += 4;
    }
    void skirtPos; void skirtCol; void skirtIdx; void skBase;

    const roadGeo = this.trackGeo(new THREE.BufferGeometry());
    roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadPos, 3));
    roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUv, 2));
    roadGeo.setAttribute('color', new THREE.Float32BufferAttribute(roadCol, 3));
    roadGeo.setIndex(roadIdx);
    roadGeo.computeVertexNormals();
    const roadMesh = new THREE.Mesh(
      roadGeo,
      this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff, map: asphaltTex, vertexColors: true, side: THREE.DoubleSide }))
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
      this.trackMat(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }))
    );
    this.freezeStatic(vergeMesh);
    this.group.add(vergeMesh);

    for (const [sp, sc, si] of [[skirtPosL, skirtColL, skirtIdxL], [skirtPosR, skirtColR, skirtIdxR]] as const) {
      if (si.length === 0) continue;
      const sg = this.trackGeo(new THREE.BufferGeometry());
      sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
      sg.setAttribute('color', new THREE.Float32BufferAttribute(sc, 3));
      sg.setIndex(si);
      sg.computeVertexNormals();
      const sm = new THREE.Mesh(sg, this.trackMat(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })));
      this.freezeStatic(sm);
      this.group.add(sm);
    }

    const lineGeo = this.trackGeo(new THREE.BufferGeometry());
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePos, 3));
    lineGeo.setIndex(lineIdx);
    const lineMesh = new THREE.Mesh(
      lineGeo,
      this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc }))
    );
    this.freezeStatic(lineMesh);
    this.group.add(lineMesh);

    // Real concrete Suzuka figure-8 overpass bridge deck + side parapets + piers flanking underpass!
    if (this.data.id === 'suzuka') {
      const bridgeMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x94a3b8 }));
      const bSteps = 14;
      const ta = 0.782, tb = 0.832;
      const spanLen = (tb - ta) * this.lengthMeters;
      const segLen = spanLen / bSteps + 0.8;
      for (let i = 0; i < bSteps; i++) {
        const bt = ta + ((i + 0.5) / bSteps) * (tb - ta);
        this.sampleAt(bt, s);
        const bw = this.getWidthAt(bt) + 4.4;
        const deck = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(bw, 1.15, segLen)), bridgeMat);
        deck.position.set(s.px, s.py - 0.65, s.pz);
        deck.rotation.set(s.pitch, s.yaw, 0, 'YXZ');
        this.freezeStatic(deck);
        this.group.add(deck);
        // Place abutment piers only cleanly outside underpass track (t=0.400)!
        if (i === 1 || i === bSteps - 2) {
          for (const sd of [-1, 1]) {
            const px = s.px + s.rx * sd * (bw * 0.42);
            const pz = s.pz + s.rz * sd * (bw * 0.42);
            if (this.minDistToOtherTrackLeg(px, pz, bt) > 5.0) {
              const pierH = Math.max(4, s.py - minSpineY + 4);
              const pier = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(2.2, pierH, 2.8)), bridgeMat);
              pier.position.set(px, s.py - 1.15 - pierH * 0.5, pz);
              pier.rotation.y = s.yaw;
              this.freezeStatic(pier);
              this.group.add(pier);
            }
          }
        }
      }
    }

    // 4. Painted White Starting Grid Boxes (20 staggered slots behind t=0!)
    this.buildStartingGridBoxes(s);

    // 5. Pit Lane Asphalt Ribbon + Red-and-White Motorsport Pit Wall + White/Glass Pit Building w/ Colored Awnings!
    this.buildPitComplex(baseHalfW, s);

    // 6. Raised curved tapered corner-only kerbs
    this.buildCornerKerbs(baseHalfW, s);

    // 7. Circuit-authentic adaptive curved Armco/street walls, braking boards, organic trees, grandstands & city!
    this.buildInstancedWorld(baseHalfW, s, adaptiveT);

    // 8. Overhead Start/Finish Gantry w/ 5 Hanging Red Lights + Tunnel + Clearance-Verified Landmarks!
    this.buildStartGantryAndLandmarks(baseHalfW, s);

    // 9. FIA DRS Detection/Activation Lines & Signs, Digital Marshal Light Panels & Tyre Skidmark Pool
    this.buildDrsMarshalAndSkidmarks(s);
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

  private buildPitComplex(_halfW: number, s: FrenetSample): void {
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const entryStartT = wrapT(pit.entryT - 0.014);
    const exitMergeM = this.getExitMergeM();
    const isYasTunnel = pit.exitStyle === 'yas_marina_tunnel';
    const exitMergeT = wrapT(pit.exitLineT + exitMergeM / this.lengthMeters);
    const complexEndT = isYasTunnel ? pit.exitLineT : exitMergeT;
    const totalSpanT = forwardDeltaT(entryStartT, complexEndT);
    const entryLineFrac = Math.max(0.05, Math.min(0.45, forwardDeltaT(entryStartT, pit.entryLineT) / Math.max(0.01, totalSpanT)));
    const exitLineFrac = isYasTunnel ? 1.0 : Math.max(entryLineFrac + 0.1, Math.min(0.92, forwardDeltaT(entryStartT, pit.exitLineT) / Math.max(0.01, totalSpanT)));
    const wallEndFrac = exitLineFrac - (0.0008 / Math.max(0.01, totalSpanT));
    const isMonacoYellow = pit.blendLineColor === 'yellow_white';
    const isTrackSideGarages = Boolean(pit.garagesTrackSide);
    const totalSpanM = Math.max(1, totalSpanT * this.lengthMeters);
    const exitTaperStartFrac = Math.max(entryLineFrac + 0.08, exitLineFrac - 38.0 / totalSpanM);
    const steps = 144;
    const smoothstep = (x: number) => {
      const c = Math.max(0, Math.min(1, x));
      return c * c * (3 - 2 * c);
    };

    const pPos: number[] = [];
    const pUv: number[] = [];
    const pIdx: number[] = [];
    const wPos: number[] = [];
    const wUv: number[] = [];
    const wIdx: number[] = [];
    const owPos: number[] = [];
    const owUv: number[] = [];
    const owIdx: number[] = [];
    const blendPos: number[] = [];
    const blendIdx: number[] = [];
    const stripePos: number[] = [];
    const stripeIdx: number[] = [];
    let blBase = 0;
    let stBase = 0;

    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const t = wrapT(entryStartT + frac * totalSpanT);
      this.sampleAt(t, s);
      const halfW = this.getHalfWidthAt(t);
      const bankSin = Math.sin(s.bankRad);

      // Compute authentic inner & outer asphalt edges across Entry Spur -> Two-Lane Complex -> Dedicated Exit Merge Road
      let innerExtra: number;
      let outerExtra: number;
      if (isTrackSideGarages) {
        if (frac < entryLineFrac) {
          const u = frac / entryLineFrac;
          const su = Math.pow(u, 0.75);
          // Curves outward smoothly around the entry end of the track-side garages!
          innerExtra = u < 0.45 ? -0.35 : -0.35 + 9.15 * smoothstep((u - 0.45) / 0.55);
          outerExtra = 0.65 + (INVERTED_PIT_OUTER_EXTRA - 0.65) * su;
        } else if (frac <= exitLineFrac) {
          if (frac < exitTaperStartFrac) {
            innerExtra = 8.80;
            outerExtra = INVERTED_PIT_OUTER_EXTRA;
          } else {
            const tu = smoothstep((frac - exitTaperStartFrac) / Math.max(1e-4, exitLineFrac - exitTaperStartFrac));
            innerExtra = 8.80 * (1 - tu) + 1.85 * tu;
            outerExtra = INVERTED_PIT_OUTER_EXTRA * (1 - tu) + 7.60 * tu;
          }
        } else {
          const exitU = (frac - exitLineFrac) / Math.max(0.01, 1 - exitLineFrac);
          const u = smoothstep(exitU);
          const taperU = exitU < 0.55 ? 0 : smoothstep((exitU - 0.55) / 0.45);
          innerExtra = 1.85 * (1 - u) - 0.25 * u;
          outerExtra = 7.60 * (1 - taperU) + 0.55 * taperU;
        }
      } else if (frac < entryLineFrac) {
        const eu = frac / entryLineFrac;
        const u = smoothstep(eu);
        const entryFlare =
          pit.entryStyle === 'chicane'
            ? 2.2 * Math.sin(eu * Math.PI)
            : pit.entryStyle === 'wide_sweep'
              ? 2.6 * Math.sin(eu * Math.PI)
              : 0;
        innerExtra = -0.35;                  // Fully sealed onto main track asphalt before the dividing wall starts
        outerExtra = 0.65 + 11.40 * u + entryFlare; // Widens smoothly into full two-lane pit complex (+12.05m)
      } else if (frac <= exitLineFrac) {
        innerExtra = 1.85;                   // Dividing pit wall edge
        outerExtra = 12.05;                  // Full Fast Lane + Painted Transition + Working Apron width!
      } else {
        const exitU = (frac - exitLineFrac) / Math.max(0.01, 1 - exitLineFrac);
        const u = smoothstep(exitU);
        // Dedicated acceleration lane: holds 5.6m lane for first 55%, then sweeps cleanly onto main circuit edge!
        const taperU = exitU < 0.55 ? 0 : smoothstep((exitU - 0.55) / 0.45);
        const apronFade = smoothstep(Math.min(1, exitU / 0.22));
        innerExtra = 1.85 * (1 - u) - 0.25 * u;
        outerExtra = (12.05 - 6.45 * apronFade) * (1 - taperU) + 0.55 * taperU;
      }

      const edgeA = pitDir * (halfW + innerExtra);
      const edgeB = pitDir * (halfW + outerExtra);
      const inner = Math.min(edgeA, edgeB);
      const outer = Math.max(edgeA, edgeB);

      pPos.push(
        s.px + s.rx * inner, s.py + bankSin * inner + 0.016, s.pz + s.rz * inner,
        s.px + s.rx * outer, s.py + bankSin * outer + 0.016, s.pz + s.rz * outer
      );
      pUv.push(0, frac * 24, 1, frac * 24);
      if (i < steps) {
        const b = i * 2;
        pIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }

      // Crisp white (or Monaco yellow+white!) FIA pit entry / exit blend line along inner pit edge
      const ln = pitDir * (halfW + Math.max(0.15, (isTrackSideGarages && frac < exitLineFrac ? 1.85 : innerExtra) + 0.22));
      blendPos.push(
        s.px + s.rx * (ln - 0.16), s.py + bankSin * ln + 0.036, s.pz + s.rz * (ln - 0.16),
        s.px + s.rx * (ln + 0.16), s.py + bankSin * ln + 0.036, s.pz + s.rz * (ln + 0.16)
      );
      if (i < steps) {
        blendIdx.push(blBase, blBase + 1, blBase + 2, blBase + 1, blBase + 3, blBase + 2);
      }
      blBase += 2;

      // Iconic FIA transition strip separating Fast Lane from Working Pit Apron (white at Monaco, magenta entry strip at Monza!)
      if (
        (isTrackSideGarages
          ? frac >= entryLineFrac && frac <= exitTaperStartFrac
          : (frac >= entryLineFrac && frac <= exitLineFrac) ||
            (this.data.id === 'monza' && frac < entryLineFrac && frac > entryLineFrac * 0.25))
      ) {
        const sA = pitDir * (halfW + (isTrackSideGarages ? 13.0 : 6.05));
        const sB = pitDir * (halfW + (isTrackSideGarages ? 13.85 : 7.15));
        const sIn = Math.min(sA, sB);
        const sOut = Math.max(sA, sB);
        stripePos.push(
          s.px + s.rx * sIn, s.py + bankSin * sIn + 0.028, s.pz + s.rz * sIn,
          s.px + s.rx * sOut, s.py + bankSin * sOut + 0.028, s.pz + s.rz * sOut
        );
        if (stBase >= 2) {
          const b = stBase - 2;
          stripeIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
        stBase += 2;
      }

      // Solid 0.56m thick x 1.22m tall 3D concrete FIA dividing pit wall (matches physics wallTEnd 1:1!)
      if (frac >= entryLineFrac + 0.006 && frac <= wallEndFrac) {
        const wallInOff = pitDir * (halfW + 1.57);
        const wallOutOff = pitDir * (halfW + 2.13);
        const yIn = s.py + bankSin * wallInOff;
        const yOut = s.py + bankSin * wallOutOff;
        wPos.push(
          s.px + s.rx * wallInOff, yIn, s.pz + s.rz * wallInOff,
          s.px + s.rx * wallInOff, yIn + 1.22, s.pz + s.rz * wallInOff,
          s.px + s.rx * wallOutOff, yOut + 1.22, s.pz + s.rz * wallOutOff,
          s.px + s.rx * wallOutOff, yOut, s.pz + s.rz * wallOutOff
        );
        wUv.push(frac * 28, 0, frac * 28, 1, frac * 28, 0, frac * 28, 1);
      }

      // Outer harbour retaining wall on Monaco inverted pit lane (frames the outer Fast Lane seamlessly through exitLineT!)
      if (isTrackSideGarages && frac >= entryLineFrac && frac <= exitLineFrac) {
        const oInOff = pitDir * (halfW + outerExtra + 0.05);
        const oOutOff = pitDir * (halfW + outerExtra + 0.55);
        const oyIn = s.py + bankSin * oInOff;
        const oyOut = s.py + bankSin * oOutOff;
        owPos.push(
          s.px + s.rx * oInOff, oyIn, s.pz + s.rz * oInOff,
          s.px + s.rx * oInOff, oyIn + 1.15, s.pz + s.rz * oInOff,
          s.px + s.rx * oOutOff, oyOut + 1.15, s.pz + s.rz * oOutOff,
          s.px + s.rx * oOutOff, oyOut, s.pz + s.rz * oOutOff
        );
        owUv.push(frac * 28, 0, frac * 28, 1, frac * 28, 0, frac * 28, 1);
      }
    }

    const pitAsphaltColor = this.data.id === 'monaco' ? '#7b4742' : '#393f48';
    const pitAsphaltTex = this.trackTex(createAsphaltTexture(pitAsphaltColor, this.maxAniso));
    const pitGeo = this.trackGeo(new THREE.BufferGeometry());
    pitGeo.setAttribute('position', new THREE.Float32BufferAttribute(pPos, 3));
    pitGeo.setAttribute('uv', new THREE.Float32BufferAttribute(pUv, 2));
    pitGeo.setIndex(pIdx);
    pitGeo.computeVertexNormals();
    const pitMesh = new THREE.Mesh(
      pitGeo,
      this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff, map: pitAsphaltTex, side: THREE.DoubleSide }))
    );
    this.freezeStatic(pitMesh);
    this.group.add(pitMesh);

    const blendGeo = this.trackGeo(new THREE.BufferGeometry());
    blendGeo.setAttribute('position', new THREE.Float32BufferAttribute(blendPos, 3));
    blendGeo.setIndex(blendIdx);
    const blendLine = new THREE.Mesh(
      blendGeo,
      this.trackMat(new THREE.MeshBasicMaterial({ color: isMonacoYellow ? 0xfacc15 : 0xf8fafc, side: THREE.DoubleSide }))
    );
    this.freezeStatic(blendLine);
    this.group.add(blendLine);

    if (stripeIdx.length > 0) {
      const stripeGeo = this.trackGeo(new THREE.BufferGeometry());
      stripeGeo.setAttribute('position', new THREE.Float32BufferAttribute(stripePos, 3));
      stripeGeo.setIndex(stripeIdx);
      const stripeColor =
        this.data.id === 'monaco'
          ? 0xf8fafc
          : this.data.id === 'monza'
            ? 0xd946ef
            : this.data.id === 'miami'
              ? 0x06b6d4
              : this.data.id === 'interlagos'
                ? 0x16a34a
                : this.data.id === 'abudhabi'
                  ? 0x0ea5e9
                  : this.data.id === 'singapore'
                    ? 0x2563eb
                    : this.data.id === 'melbourne'
                      ? 0x15803d
                      : 0x10b981;
      const stripeMesh = new THREE.Mesh(
        stripeGeo,
        this.trackMat(new THREE.MeshBasicMaterial({ color: stripeColor, side: THREE.DoubleSide }))
      );
      this.freezeStatic(stripeMesh);
      this.group.add(stripeMesh);
    }

    const wallSlices = wPos.length / 12;
    for (let i = 0; i < wallSlices - 1; i++) {
      const b = i * 4;
      const n = b + 4;
      // Inner track-side face
      wIdx.push(b, b + 1, n, b + 1, n + 1, n);
      // Top concrete cap
      wIdx.push(b + 1, b + 2, n + 1, b + 2, n + 2, n + 1);
      // Outer pit-side face
      wIdx.push(b + 2, b + 3, n + 2, b + 3, n + 3, n + 2);
    }
    const pitWallTex = this.trackTex(createPitWallTexture(this.maxAniso));
    if (wIdx.length > 0) {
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
    const outerSlices = owPos.length / 12;
    for (let i = 0; i < outerSlices - 1; i++) {
      const b = i * 4;
      const n = b + 4;
      owIdx.push(b, b + 1, n, b + 1, n + 1, n);
      owIdx.push(b + 1, b + 2, n + 1, b + 2, n + 2, n + 1);
      owIdx.push(b + 2, b + 3, n + 2, b + 3, n + 3, n + 2);
    }
    if (owIdx.length > 0) {
      const outerWallGeo = this.trackGeo(new THREE.BufferGeometry());
      outerWallGeo.setAttribute('position', new THREE.Float32BufferAttribute(owPos, 3));
      outerWallGeo.setAttribute('uv', new THREE.Float32BufferAttribute(owUv, 2));
      outerWallGeo.setIndex(owIdx);
      outerWallGeo.computeVertexNormals();
      const outerWallMesh = new THREE.Mesh(
        outerWallGeo,
        this.trackMat(new THREE.MeshLambertMaterial({ map: pitWallTex, side: THREE.DoubleSide }))
      );
      this.freezeStatic(outerWallMesh);
      this.group.add(outerWallMesh);
    }

    if (isYasTunnel) {
      this.buildYasMarinaTunnel(s, pitAsphaltTex);
    }

    // Transverse white FIA Pit Speed Limit Entry Line & Pit Exit Line across the Fast Lane
    const lineMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc, side: THREE.DoubleSide }));
    for (const lineT of [pit.entryLineT, pit.exitLineT]) {
      this.sampleAt(lineT, s);
      const lHW = this.getHalfWidthAt(lineT);
      const isEntry = lineT === pit.entryLineT;
      const barWidth = isTrackSideGarages ? (isEntry ? 9.4 : 4.6) : 9.2;
      const barOff = isTrackSideGarages ? (isEntry ? 13.5 : 4.0) : 6.5;
      const bar = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(barWidth, 0.52)), lineMat);
      bar.rotation.set(-Math.PI / 2, s.yaw, 0, 'YXZ');
      bar.position.set(
        s.px + s.rx * pitDir * (lHW + barOff),
        s.py + 0.042,
        s.pz + s.rz * pitDir * (lHW + barOff)
      );
      this.freezeStatic(bar);
      this.group.add(bar);
    }

    // Authentic FIA pit-entry gore nose: slim orange/white flexible bollard + dark foam impact attenuator block
    const gateMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b }));
    const attHW = this.getHalfWidthAt(pit.entryLineT);
    this.sampleAt(wrapT(entryStartT + (entryLineFrac + 0.008) * totalSpanT), s);
    const attBlock = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(1.12, 0.96, 1.32)),
      this.trackMat(new THREE.MeshLambertMaterial({ color: 0x181c22 }))
    );
    attBlock.position.set(s.px + s.rx * pitDir * (attHW + 1.85), s.py + 0.48, s.pz + s.rz * pitDir * (attHW + 1.85));
    attBlock.rotation.y = s.yaw;
    this.freezeStatic(attBlock);
    this.group.add(attBlock);

    // Slim flexible orange/white FIA pit-entry bollard (just ahead of dividing wall nose)
    this.sampleAt(wrapT(pit.entryLineT - 6.0 / this.lengthMeters), s);
    const flexBollard = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.11, 0.14, 1.05, 8)),
      this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf97316 }))
    );
    flexBollard.position.set(s.px + s.rx * pitDir * (attHW + 1.10), s.py + 0.525, s.pz + s.rz * pitDir * (attHW + 1.10));
    const whiteBandGeo = this.trackGeo(new THREE.CylinderGeometry(0.125, 0.128, 0.16, 8));
    const whiteBandMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc }));
    const wb1 = new THREE.Mesh(whiteBandGeo, whiteBandMat); wb1.position.set(0, 0.24, 0);
    const wb2 = new THREE.Mesh(whiteBandGeo, whiteBandMat); wb2.position.set(0, -0.04, 0);
    flexBollard.add(wb1, wb2);
    this.freezeStatic(flexBollard);
    this.group.add(flexBollard);

    // Twin ground-level white FIA speed-limit sign boards (no overhead arch!) on inner dividing wall & outer entry wall
    const entryHW = this.getHalfWidthAt(pit.entryLineT);
    const speedLimitTex = this.trackTex(createSignTexture(`${pit.speedLimitKmh}`, '#ffffff', '#dc2626', '#0f172a', this.maxAniso));
    const speedGeo = this.trackGeo(new THREE.BoxGeometry(1.08, 1.18, 0.12));
    const speedMat = this.trackMat(new THREE.MeshBasicMaterial({ map: speedLimitTex }));
    this.sampleAt(pit.entryLineT, s);
    const innerSignOff = isTrackSideGarages ? 8.85 : 2.15;
    const outerSignOff = isTrackSideGarages ? INVERTED_PIT_OUTER_EXTRA + 0.2 : 11.95;
    for (const sOff of [innerSignOff, outerSignOff]) {
      const speedBoard = new THREE.Mesh(speedGeo, speedMat);
      speedBoard.position.set(s.px + s.rx * pitDir * (entryHW + sOff), s.py + 0.62, s.pz + s.rz * pitDir * (entryHW + sOff));
      speedBoard.rotation.set(0, s.yaw, 0);
      this.freezeStatic(speedBoard);
      this.group.add(speedBoard);
    }

    // Ground-level 100 / 50 pit-entry countdown marker boards along the outer entry barrier (never blocking spur!)
    for (const distM of [100, 50]) {
      const bt = wrapT(pit.entryLineT - distM / this.lengthMeters);
      const outerBarrierW = this.getBarrierHalfWidthAt(bt, pitDir);
      this.sampleAt(bt, s);
      const bTex = this.trackTex(createSignTexture(`${distM}`, '#ffffff', '#0f172a', '#0f172a', this.maxAniso));
      const bMesh = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.95, 0.62, 0.10)),
        this.trackMat(new THREE.MeshBasicMaterial({ map: bTex }))
      );
      const off = outerBarrierW + 0.45;
      bMesh.position.set(s.px + s.rx * pitDir * off, s.py + 0.34, s.pz + s.rz * pitDir * off);
      bMesh.rotation.set(0, s.yaw, 0);
      this.freezeStatic(bMesh);
      this.group.add(bMesh);
    }

    // Visual-only flexible orange/white apex bollards framing pit-entry chicanes (Baku, Montreal, Spa, Miami, Zandvoort, Austin)
    if (pit.entryStyle === 'chicane') {
      const chicaneSpan = forwardDeltaT(pit.entryT, pit.entryLineT);
      const chBollardGeo = this.trackGeo(new THREE.CylinderGeometry(0.10, 0.13, 0.92, 8));
      const chBollardMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf97316 }));
      for (const [cu, shoulderSide] of [
        [0.42, 'inner'],
        [0.72, 'outer'],
      ] as const) {
        const ct = wrapT(pit.entryT + chicaneSpan * cu);
        const cHW = this.getHalfWidthAt(ct);
        this.sampleAt(ct, s);
        const cOff = shoulderSide === 'inner' ? cHW + 0.95 : this.getBarrierHalfWidthAt(ct, pitDir) - 1.25;
        const bol = new THREE.Mesh(chBollardGeo, chBollardMat);
        bol.position.set(s.px + s.rx * pitDir * cOff, s.py + 0.46, s.pz + s.rz * pitDir * cOff);
        const band = new THREE.Mesh(whiteBandGeo, whiteBandMat);
        band.position.set(0, 0.2, 0);
        bol.add(band);
        this.freezeStatic(bol);
        this.group.add(bol);
      }
    }

    // Tall roadside `PIT IN` cue board WITH grounded steel support post right before the Pit Entry Road peels off
    const pitCueT = wrapT(entryStartT - 0.008);
    const pitCueHW = this.getHalfWidthAt(pitCueT);
    this.sampleAt(pitCueT, s);
    const pitCueTex = this.trackTex(createSignTexture(pitDir > 0 ? 'PIT ENTRY >' : '< PIT ENTRY', '#facc15', '#0f172a', '#0f172a', this.maxAniso));
    const pitCueGrp = new THREE.Group();
    pitCueGrp.position.set(s.px + s.rx * pitDir * (pitCueHW + 4.8), s.py, s.pz + s.rz * pitDir * (pitCueHW + 4.8));
    pitCueGrp.rotation.y = s.yaw;
    const pitCuePost = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.18, 2.6, 0.18)), gateMat);
    pitCuePost.position.set(0, 1.3, 0);
    const pitCueBoard = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(3.2, 1.35, 0.16)),
      this.trackMat(new THREE.MeshBasicMaterial({ map: pitCueTex }))
    );
    pitCueBoard.position.set(0, 2.65, 0);
    pitCueGrp.add(pitCuePost, pitCueBoard);
    this.freezeStatic(pitCueGrp);
    this.group.add(pitCueGrp);

    // Orange/white FIA safety bollard, slashed end-of-speed-limit sign & green release lamp at pit exit (positioned cleanly before Yas Marina tunnel mouth!)
    {
      const exitHW = this.getHalfWidthAt(pit.exitLineT);
      this.sampleAt(pit.exitLineT, s);
      const signSideOff = isYasTunnel ? exitHW + getPitFastLaneExtra(pit) + 2.45 : exitHW + 2.0;
      if (!isYasTunnel) {
        const exitBollard = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.38, 0.46, 1.24, 10)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf97316 }))
        );
        exitBollard.position.set(s.px + s.rx * pitDir * (exitHW + 1.85), s.py + 0.62, s.pz + s.rz * pitDir * (exitHW + 1.85));
        this.freezeStatic(exitBollard);
        this.group.add(exitBollard);
      }

      const exitGrp = new THREE.Group();
      exitGrp.position.set(s.px + s.rx * pitDir * signSideOff, s.py, s.pz + s.rz * pitDir * signSideOff);
      exitGrp.rotation.y = s.yaw;
      const exitPole = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.24, 3.8, 0.24)), gateMat);
      exitPole.position.set(0, 1.9, 0);
      const exitLamp = new THREE.Mesh(this.trackGeo(new THREE.CircleGeometry(0.32, 10)), this.trackMat(new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide })));
      exitLamp.position.set(0, 3.55, 0.14);
      const endLimitTex = this.trackTex(createSignTexture(`${pit.speedLimitKmh}/`, '#f8fafc', '#0f172a', '#475569', this.maxAniso));
      const endLimitMesh = new THREE.Mesh(
        this.trackGeo(new THREE.PlaneGeometry(1.15, 1.15)),
        this.trackMat(new THREE.MeshBasicMaterial({ map: endLimitTex, side: THREE.DoubleSide }))
      );
      endLimitMesh.position.set(0, 2.55, 0.15);
      exitGrp.add(exitPole, exitLamp, endLimitMesh);
      this.freezeStatic(exitGrp);
      this.group.add(exitGrp);
    }

    // Official FIA Safety Car Line 1 (SC1) & Safety Car Line 2 (SC2) crisp white lines + marker boards
    const scLineMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      })
    );
    for (const [label, lineT, includePitExit] of [
      ['SC1', this.getSc1T(), false],
      ['SC2', this.getSc2T(), true],
    ] as const) {
      const lHW = this.getHalfWidthAt(lineT);
      this.sampleAt(lineT, s);
      const scLineDir = includePitExit && isYasTunnel
        ? ((pit.exitRejoinSide ?? 'left') === 'right' ? 1 : -1)
        : pitDir;
      const spanW = includePitExit ? lHW * 2.0 + 7.2 : lHW * 2.0;
      const lineShift = includePitExit ? scLineDir * 3.2 : 0;
      const lineGeo = this.trackGeo(new THREE.PlaneGeometry(spanW, 0.42));
      lineGeo.rotateX(-Math.PI / 2);
      const lineMesh = new THREE.Mesh(lineGeo, scLineMat);
      lineMesh.position.set(
        s.px + s.rx * lineShift,
        s.py + 0.055,
        s.pz + s.rz * lineShift
      );
      lineMesh.rotation.set(s.pitch, s.yaw, 0, 'YXZ');
      this.freezeStatic(lineMesh);
      this.group.add(lineMesh);

      const boardSide = (-scLineDir) as -1 | 1;
      const bOff = this.getBarrierHalfWidthAt(lineT, boardSide) + 0.55;
      const scTex = this.trackTex(createSignTexture(label, '#facc15', '#0f172a', '#0f172a', this.maxAniso));
      const scBoard = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(1.18, 0.72, 0.12)),
        this.trackMat(new THREE.MeshBasicMaterial({ map: scTex }))
      );
      scBoard.position.set(
        s.px + s.rx * boardSide * bOff,
        s.py + 1.55,
        s.pz + s.rz * boardSide * bOff
      );
      scBoard.rotation.set(0, s.yaw, 0);
      this.freezeStatic(scBoard);
      this.group.add(scBoard);
    }

    // Full Multi-Story Pit Building + 11 Team Garages dynamically sized cleanly past entryLineT!
    const entryPadT = Math.min(0.015, 34 / Math.max(500, this.lengthMeters));
    const garageStartT = wrapT(pit.entryLineT + entryPadT);
    const spanT = Math.max(0.012, forwardDeltaT(garageStartT, pit.exitLineT) - (isTrackSideGarages ? 42 / this.lengthMeters : 0.008));
    const numGarages = 11;
    const garageLen = Math.max(8.5, Math.min(21.0, (spanT * this.lengthMeters * 0.80) / numGarages - 1.0));
    const pitBuildingTex = this.trackTex(createPitBuildingTexture(this.maxAniso));
    const bWidth = isTrackSideGarages ? 6.2 : 10.0;
    const bHeight = isTrackSideGarages ? 8.6 : 9.8;
    const bGeo = this.trackGeo(new THREE.BoxGeometry(bWidth, bHeight, garageLen));
    const bMat = this.trackMat(new THREE.MeshLambertMaterial({ map: pitBuildingTex, color: 0xffffff }));
    const aGeo = this.trackGeo(new THREE.BoxGeometry(2.8, 0.55, garageLen * 0.88));
    const aMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    const pitBoxTex = this.trackTex(createPitBoxMarkingTexture(this.maxAniso));
    const boxGeo = this.trackGeo(new THREE.PlaneGeometry(3.5, 7.0));
    boxGeo.rotateX(-Math.PI / 2);
    const boxMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: pitBoxTex,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    );
    const bayGeo = this.trackGeo(new THREE.BoxGeometry(0.18, 3.1, garageLen * 0.64));
    const bayMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x0f172a }));
    const boomGeo = this.trackGeo(new THREE.BoxGeometry(4.4, 0.16, 0.30));
    const crewGeo = this.trackGeo(new THREE.CylinderGeometry(0.24, 0.30, 1.48, 6));
    const crewMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }));
    const canopyGeo = this.trackGeo(new THREE.BoxGeometry(1.85, 0.18, Math.min(12.0, garageLen * 0.9)));
    const canopyMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b }));
    const canopyLegGeo = this.trackGeo(new THREE.BoxGeometry(0.14, 2.35, 0.14));
    const boxLaneExtra = getPitBoxLaneExtra(pit);
    const boxTurnDir = getPitBoxTurnDir(pit);

    const validGarages: Array<{
      g: number;
      bx: number;
      bz: number;
      ax: number;
      az: number;
      px: number;
      pz: number;
      wx: number;
      wz: number;
      py: number;
      bankRad: number;
      gh: number;
      yaw: number;
      hex: number;
      rx: number;
      rz: number;
      hasBuilding: boolean;
    }> = [];
    for (let g = 0; g < numGarages; g++) {
      const frac = getTeamGarageFrac(this.data.id, g, numGarages);
      const t = wrapT(garageStartT + frac * spanT);
      this.sampleAt(t, s);
      const gh = this.getHalfWidthAt(t);
      const bOff = isTrackSideGarages ? 5.45 : 16.6;
      const aOff = isTrackSideGarages ? 9.0 : 11.4;
      const bx = s.px + s.rx * pitDir * (gh + bOff);
      const bz = s.pz + s.rz * pitDir * (gh + bOff);
      const hasBuilding = this.isClearOfTrack(bx, s.py, bz, isTrackSideGarages ? 2.4 : 4.2, t, false, true);
      validGarages.push({
        g,
        bx,
        bz,
        hasBuilding,
        ax: s.px + s.rx * pitDir * (gh + aOff),
        az: s.pz + s.rz * pitDir * (gh + aOff),
        px: s.px + s.rx * pitDir * (gh + boxLaneExtra),
        pz: s.pz + s.rz * pitDir * (gh + boxLaneExtra),
        wx: s.px + s.rx * pitDir * (gh + 1.85),
        wz: s.pz + s.rz * pitDir * (gh + 1.85),
        py: s.py,
        bankRad: s.bankRad,
        gh,
        yaw: s.yaw,
        hex: TEAM_AWNING_COLORS[g % TEAM_AWNING_COLORS.length],
        rx: s.rx,
        rz: s.rz,
      });
    }

    if (validGarages.length > 0) {
      const bCount = validGarages.filter((vg) => vg.hasBuilding).length;
      const bMesh = bCount > 0 ? new THREE.InstancedMesh(bGeo, bMat, bCount) : null;
      const bayMesh = bCount > 0 ? new THREE.InstancedMesh(bayGeo, bayMat, bCount) : null;
      const aMesh = new THREE.InstancedMesh(aGeo, aMat, validGarages.length);
      const boxMesh = new THREE.InstancedMesh(boxGeo, boxMat, validGarages.length);
      const boomMesh = new THREE.InstancedMesh(boomGeo, gateMat, validGarages.length);
      const crewMesh = new THREE.InstancedMesh(crewGeo, crewMat, validGarages.length * 4);
      const canopyMesh = !isTrackSideGarages ? new THREE.InstancedMesh(canopyGeo, canopyMat, Math.min(6, validGarages.length)) : null;
      const canopyLegMesh = !isTrackSideGarages ? new THREE.InstancedMesh(canopyLegGeo, gateMat, Math.min(6, validGarages.length) * 2) : null;
      const dummy = new THREE.Object3D();
      const col = new THREE.Color();
      let bi = 0;
      let bayI = 0;
      let ci = 0;
      let canI = 0;
      let legI = 0;
      const bOff = isTrackSideGarages ? 5.45 : 16.6;
      const bayWallShift = isTrackSideGarages ? bWidth * 0.5 + 0.06 : -(bWidth * 0.5 + 0.06);

      for (let i = 0; i < validGarages.length; i++) {
        const vg = validGarages[i];
        const bankSin = Math.sin(vg.bankRad);
        const bY = vg.py + bankSin * pitDir * (vg.gh + bOff);
        if (bMesh && vg.hasBuilding) {
          dummy.position.set(vg.bx, bY + bHeight * 0.5, vg.bz);
          dummy.rotation.set(0, vg.yaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          bMesh.setMatrixAt(bi++, dummy.matrix);
          if (bayMesh) {
            dummy.position.set(
              vg.bx + vg.rx * pitDir * bayWallShift,
              bY + 1.55,
              vg.bz + vg.rz * pitDir * bayWallShift
            );
            dummy.rotation.set(0, vg.yaw, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            bayMesh.setMatrixAt(bayI++, dummy.matrix);
          }
        }

        dummy.position.set(vg.ax, vg.py + 3.85, vg.az);
        dummy.rotation.set(0, vg.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        aMesh.setMatrixAt(i, dummy.matrix);
        aMesh.setColorAt(i, col.setHex(vg.hex));

        const boxY = vg.py + bankSin * pitDir * (vg.gh + boxLaneExtra) + 0.045;
        dummy.position.set(vg.px, boxY, vg.pz);
        dummy.rotation.set(0, vg.yaw, 0);
        dummy.updateMatrix();
        boxMesh.setMatrixAt(i, dummy.matrix);

        dummy.position.set(vg.px + vg.rx * boxTurnDir * 1.6, vg.py + 3.45, vg.pz + vg.rz * boxTurnDir * 1.6);
        dummy.rotation.set(0, vg.yaw, 0);
        dummy.updateMatrix();
        boomMesh.setMatrixAt(i, dummy.matrix);

        if (canopyMesh && canopyLegMesh && i % 2 === 0 && canI < 6) {
          dummy.position.set(vg.wx, vg.py + 3.45, vg.wz);
          dummy.rotation.set(0, vg.yaw, 0);
          dummy.updateMatrix();
          canopyMesh.setMatrixAt(canI++, dummy.matrix);
          for (const zOff of [-4.8, 4.8]) {
            dummy.position.set(vg.wx + Math.sin(vg.yaw) * zOff, vg.py + 2.3, vg.wz + Math.cos(vg.yaw) * zOff);
            dummy.rotation.set(0, vg.yaw, 0);
            dummy.updateMatrix();
            canopyLegMesh.setMatrixAt(legI++, dummy.matrix);
          }
        }

        for (let m = 0; m < 4; m++) {
          const latShift = (m - 1.5) * 1.4;
          dummy.position.set(
            vg.ax - vg.rx * boxTurnDir * 0.8 + Math.sin(vg.yaw) * latShift,
            vg.py + 0.74,
            vg.az - vg.rz * boxTurnDir * 0.8 + Math.cos(vg.yaw) * latShift
          );
          dummy.rotation.set(0, vg.yaw, 0);
          dummy.updateMatrix();
          crewMesh.setMatrixAt(ci, dummy.matrix);
          crewMesh.setColorAt(ci, col.setHex(vg.hex));
          ci++;
        }
      }
      const toFreeze: THREE.InstancedMesh[] = [aMesh, boxMesh, boomMesh, crewMesh];
      if (canopyMesh && canopyLegMesh) {
        canopyMesh.count = canI;
        canopyLegMesh.count = legI;
        toFreeze.push(canopyMesh, canopyLegMesh);
      }
      if (bayMesh) toFreeze.unshift(bayMesh);
      if (bMesh) toFreeze.unshift(bMesh);
      for (const m of toFreeze) {
        m.instanceMatrix.needsUpdate = true;
        m.frustumCulled = false;
        this.freezeStatic(m);
      }
      if (aMesh.instanceColor) aMesh.instanceColor.needsUpdate = true;
      if (crewMesh.instanceColor) crewMesh.instanceColor.needsUpdate = true;
      this.group.add(...toFreeze);
    }

    // Madrid (Madring 562m split 5+6 pit complex): sleek white/glass IFEMA pavilion wall inside the ~150m gap
    if (this.data.id === 'madrid') {
      const gapT = wrapT(garageStartT + 0.47 * spanT);
      this.sampleAt(gapT, s);
      const gh = this.getHalfWidthAt(gapT);
      const gapLen = Math.max(24, spanT * this.lengthMeters * 0.24);
      const ifemaMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xe2e8f0 }));
      const ifemaGlassMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 }));
      const ifemaGrp = new THREE.Group();
      ifemaGrp.position.set(s.px + s.rx * pitDir * (gh + 17.5), s.py, s.pz + s.rz * pitDir * (gh + 17.5));
      ifemaGrp.rotation.y = s.yaw;
      const body = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(9.0, 11.2, gapLen)), ifemaMat);
      body.position.set(0, 5.6, 0);
      const ribbon = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(9.2, 3.2, gapLen * 0.94)), ifemaGlassMat);
      ribbon.position.set(0, 7.0, 0);
      ifemaGrp.add(body, ribbon);
      this.freezeStatic(ifemaGrp);
      this.group.add(ifemaGrp);
    }

    // 3D Translucent Holographic ("Illusory") F1 25 Turn-In Box inside the Fast Lane!
    // Glows Cyan during countdown -> vivid Purple inside optimal turn-in window -> Green/Amber/Red on trigger!
    const holoGroup = new THREE.Group();
    holoGroup.visible = false;
    const holoWallMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.28,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const chevTex = this.trackTex(createPitHoloChevronTexture(boxTurnDir > 0 ? 'right' : 'left', this.maxAniso));
    const holoChevMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        map: chevTex,
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    const gateW = 3.8;
    const gateH = 2.4;
    const gateD = 5.2;
    // Left & right translucent holographic curtains
    const sideWallGeo = this.trackGeo(new THREE.PlaneGeometry(gateD, gateH));
    const leftWall = new THREE.Mesh(sideWallGeo, holoWallMat);
    leftWall.rotation.y = Math.PI / 2;
    leftWall.position.set(-gateW * 0.5, gateH * 0.5, 0);
    const rightWall = new THREE.Mesh(sideWallGeo, holoWallMat);
    rightWall.rotation.y = Math.PI / 2;
    rightWall.position.set(gateW * 0.5, gateH * 0.5, 0);
    // Overhead translucent archway visor + glowing front chevron frame facing the driver
    const topVisor = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(gateW, gateD)), holoWallMat);
    topVisor.rotation.x = Math.PI / 2;
    topVisor.position.set(0, gateH, 0);
    const floorPad = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(gateW, gateD)), holoWallMat);
    floorPad.rotation.x = -Math.PI / 2;
    floorPad.position.set(0, 0.03, 0);
    const frontChevrons = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(gateW * 0.96, gateH * 0.88)), holoChevMat);
    frontChevrons.position.set(0, gateH * 0.52, gateD * 0.48);
    // Diagonal ground guide strip pointing from the Fast Lane into the player's pit box!
    const diagArrow = new THREE.Mesh(this.trackGeo(new THREE.PlaneGeometry(2.6, 5.4)), holoWallMat);
    diagArrow.rotation.set(-Math.PI / 2, 0, boxTurnDir * -0.45);
    diagArrow.position.set(boxTurnDir * 2.2, 0.035, -gateD * 0.65);

    // 4 high-visibility glowing corner light-pillars anchoring the holographic box
    const pillarGeo = this.trackGeo(new THREE.BoxGeometry(0.14, gateH + 0.35, 0.14));
    for (const [px, pz] of [
      [-gateW * 0.5, -gateD * 0.5],
      [gateW * 0.5, -gateD * 0.5],
      [-gateW * 0.5, gateD * 0.5],
      [gateW * 0.5, gateD * 0.5],
    ] as const) {
      const pil = new THREE.Mesh(pillarGeo, holoChevMat);
      pil.position.set(px, (gateH + 0.35) * 0.5, pz);
      holoGroup.add(pil);
    }

    holoGroup.add(leftWall, rightWall, topVisor, floorPad, frontChevrons, diagArrow);
    this.pitTurnInGroup = holoGroup;
    this.pitTurnInWallMat = holoWallMat;
    this.pitTurnInChevMat = holoChevMat;
    this.group.add(holoGroup);
    this.configurePlayerPitBox(pit.boxStopT);
  }

  private buildCornerKerbs(_halfW: number, s: FrenetSample): void {
    const kerbs = this.data.cornerKerbs;
    if (!kerbs || kerbs.length === 0) return;

    // Smooth curved 3D beveled kerb ribbons (~1.6m arc spacing, tapered entry/exit ramps, weathered painted blocks!)
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let base = 0;

    for (const k of kerbs) {
      const span = forwardDeltaT(k.startT, k.endT);
      const spanM = span * this.lengthMeters;
      const segs = Math.max(10, Math.round(spanM / 1.55));
      const sides = k.side === 'both' ? [-1, 1] : [k.side === 'right' ? 1 : -1];

      for (const dir of sides) {
        const startV = base;
        for (let i = 0; i <= segs; i++) {
          const frac = i / segs;
          const t = wrapT(k.startT + frac * span);
          this.sampleAt(t, s);
          const halfW = this.getHalfWidthAt(t);
          const bSin = Math.sin(s.bankRad);
          // Smooth entry/exit height taper (0 -> 1 -> 0 over first/last 12%)
          const ramp = frac < 0.12 ? frac / 0.12 : frac > 0.88 ? (1 - frac) / 0.12 : 1.0;
          const uCoord = (frac * spanM) / 2.8;

          const innerOff = halfW - 0.14;
          const peakOff = halfW + 0.56;
          const outerOff = halfW + 1.32;

          const iy = s.py + bSin * dir * innerOff + 0.022 + 0.012 * ramp;
          const py = s.py + bSin * dir * peakOff + 0.024 + 0.068 * ramp;
          const oy = s.py + bSin * dir * outerOff + 0.020 + 0.024 * ramp;

          pos.push(
            s.px + s.rx * dir * innerOff, iy, s.pz + s.rz * dir * innerOff,
            s.px + s.rx * dir * peakOff,  py, s.pz + s.rz * dir * peakOff,
            s.px + s.rx * dir * outerOff, oy, s.pz + s.rz * dir * outerOff
          );
          uv.push(0.0, uCoord, 0.5, uCoord, 1.0, uCoord);
        }

        for (let i = 0; i < segs; i++) {
          const r0 = startV + i * 3;
          const r1 = r0 + 3;
          // Inner sloped face + outer sloped face
          idx.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1);
          idx.push(r0 + 1, r0 + 2, r1 + 1, r0 + 2, r1 + 2, r1 + 1);
        }
        base += (segs + 1) * 3;
      }
    }

    if (idx.length === 0) return;
    const c1 = this.data.kerbs[0] || '#c81e1e';
    const c2 = this.data.kerbs[1] || '#f1f5f9';
    const kerbTex = this.trackTex(createKerbTexture(c1, c2, this.maxAniso));
    const geo = this.trackGeo(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(
      geo,
      this.trackMat(new THREE.MeshLambertMaterial({ map: kerbTex, color: 0xffffff, side: THREE.DoubleSide }))
    );
    this.freezeStatic(mesh);
    this.group.add(mesh);
  }

  /** Iconic Yas Marina (Abu Dhabi) underground pit-exit tunnel beneath Turn 1 with red-and-white kerbs & left-side merge road. */
  private buildYasMarinaTunnel(s: FrenetSample, asphaltTex: THREE.Texture): void {
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const rejoinDir = (pit.exitRejoinSide ?? 'left') === 'right' ? 1 : -1;
    const tunnelLenM = pit.tunnelLengthM ?? 185;
    const exitMergeM = this.getExitMergeM();
    const tunnelEndT = wrapT(pit.exitLineT + tunnelLenM / this.lengthMeters);
    const mergeEndT = wrapT(pit.exitLineT + exitMergeM / this.lengthMeters);
    const smoothstep = (x: number) => {
      const c = Math.max(0, Math.min(1, x));
      return c * c * (3 - 2 * c);
    };

    const steps = 64;
    const deckPos: number[] = [];
    const deckUv: number[] = [];
    const deckIdx: number[] = [];
    const kerbLPos: number[] = [];
    const kerbRPos: number[] = [];
    const kerbIdx: number[] = [];
    const wallLPos: number[] = [];
    const wallRPos: number[] = [];
    const wallIdx: number[] = [];
    const roofPos: number[] = [];
    const roofIdx: number[] = [];
    const ledMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xfef3c7 }));

    let roofBase = 0;
    const halfDeck = 2.75;
    const wallH = 3.2;

    for (let i = 0; i <= steps; i++) {
      const uRaw = i / steps;
      const u = -0.02 + uRaw * 1.04;
      const uClamped = Math.max(0, Math.min(1, u));
      const t = wrapT(pit.exitLineT + (u * tunnelLenM) / this.lengthMeters);
      this.sampleAt(t, s);
      const hw = this.getHalfWidthAt(t);
      const startLat = pitDir * (hw + 4.15);
      const endLat = rejoinDir * (hw + 4.15);
      const centerLat = startLat + (endLat - startLat) * smoothstep(uClamped);
      const yDip = -4.2 * Math.pow(Math.sin(Math.PI * uClamped), 1.35);
      const y = s.py + yDip;
      const underRoad = Math.abs(centerLat) - halfDeck < hw + 0.3;
      const localWallH = underRoad ? Math.max(1.6, Math.min(wallH, s.py - 0.14 - y)) : wallH;

      const lOff = centerLat - halfDeck;
      const rOff = centerLat + halfDeck;
      const lx = s.px + s.rx * lOff;
      const lz = s.pz + s.rz * lOff;
      const rx = s.px + s.rx * rOff;
      const rz = s.pz + s.rz * rOff;

      deckPos.push(lx, y + 0.02, lz, rx, y + 0.02, rz);
      deckUv.push(0, uRaw * 12, 1, uRaw * 12);
      if (i < steps) {
        const b = i * 2;
        deckIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }

      // Signature red-and-white tunnel kerbs on both sides
      kerbLPos.push(lx, y + 0.05, lz, s.px + s.rx * (lOff + 0.55), y + 0.05, s.pz + s.rz * (lOff + 0.55));
      kerbRPos.push(s.px + s.rx * (rOff - 0.55), y + 0.05, s.pz + s.rz * (rOff - 0.55), rx, y + 0.05, rz);
      if (i < steps) {
        const b = i * 2;
        kerbIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }

      // Left & right concrete tunnel retaining walls (never poke above Turn 1 asphalt!)
      wallLPos.push(lx, y, lz, lx, y + localWallH, lz);
      wallRPos.push(rx, y, rz, rx, y + localWallH, rz);
      if (i < steps) {
        const b = i * 2;
        wallIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }

      // Concrete roof slab covering the underground span beneath Turn 1
      if (uClamped >= 0.14 && uClamped <= 0.86) {
        roofPos.push(lx, y + localWallH, lz, rx, y + localWallH, rz);
        if (roofBase >= 2) {
          const b = roofBase - 2;
          roofIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        }
        roofBase += 2;
        if (i % 6 === 0) {
          const strip = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(2.6, 0.08, 0.25)), ledMat);
          strip.position.set(s.px + s.rx * centerLat, y + localWallH - 0.06, s.pz + s.rz * centerLat);
          strip.rotation.y = s.yaw;
          this.freezeStatic(strip);
          this.group.add(strip);
        }
      }
    }

    const deckGeo = this.trackGeo(new THREE.BufferGeometry());
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deckPos, 3));
    deckGeo.setAttribute('uv', new THREE.Float32BufferAttribute(deckUv, 2));
    deckGeo.setIndex(deckIdx);
    deckGeo.computeVertexNormals();
    const deckMesh = new THREE.Mesh(deckGeo, this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff, map: asphaltTex, side: THREE.DoubleSide })));
    this.freezeStatic(deckMesh);
    this.group.add(deckMesh);

    const kerbTex = this.trackTex(createKerbTexture('#dc2626', '#f8fafc', this.maxAniso));
    const kerbMat = this.trackMat(new THREE.MeshLambertMaterial({ map: kerbTex, side: THREE.DoubleSide }));
    for (const kp of [kerbLPos, kerbRPos]) {
      const kGeo = this.trackGeo(new THREE.BufferGeometry());
      kGeo.setAttribute('position', new THREE.Float32BufferAttribute(kp, 3));
      const uv: number[] = [];
      for (let i = 0; i <= steps; i++) uv.push(0, i * 0.5, 1, i * 0.5);
      kGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      kGeo.setIndex(kerbIdx);
      kGeo.computeVertexNormals();
      const km = new THREE.Mesh(kGeo, kerbMat);
      this.freezeStatic(km);
      this.group.add(km);
    }

    const wallMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xd6d3d1, side: THREE.DoubleSide }));
    for (const wp of [wallLPos, wallRPos]) {
      const wGeo = this.trackGeo(new THREE.BufferGeometry());
      wGeo.setAttribute('position', new THREE.Float32BufferAttribute(wp, 3));
      wGeo.setIndex(wallIdx);
      wGeo.computeVertexNormals();
      const wm = new THREE.Mesh(wGeo, wallMat);
      this.freezeStatic(wm);
      this.group.add(wm);
    }

    if (roofIdx.length > 0) {
      const rGeo = this.trackGeo(new THREE.BufferGeometry());
      rGeo.setAttribute('position', new THREE.Float32BufferAttribute(roofPos, 3));
      rGeo.setIndex(roofIdx);
      rGeo.computeVertexNormals();
      const rm = new THREE.Mesh(rGeo, this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155, side: THREE.DoubleSide })));
      this.freezeStatic(rm);
      this.group.add(rm);
    }

    // Open-air left-side post-tunnel acceleration merge road (tunnelEndT -> mergeEndT) with solid white blend line
    const mSteps = 32;
    const mPos: number[] = [];
    const mUv: number[] = [];
    const mIdx: number[] = [];
    const blPos: number[] = [];
    const blIdx: number[] = [];
    const mergeSpanT = forwardDeltaT(tunnelEndT, mergeEndT);
    for (let i = 0; i <= mSteps; i++) {
      const u = i / mSteps;
      const t = wrapT(tunnelEndT + u * mergeSpanT);
      this.sampleAt(t, s);
      const hw = this.getHalfWidthAt(t);
      const taperU = u < 0.55 ? 0 : smoothstep((u - 0.55) / 0.45);
      const innerExtra = 0.05 * (1 - smoothstep(u)) - 0.25 * smoothstep(u);
      const outerExtra = 5.6 * (1 - taperU) + 0.55 * taperU;
      const eA = rejoinDir * (hw + innerExtra);
      const eB = rejoinDir * (hw + outerExtra);
      const inner = Math.min(eA, eB);
      const outer = Math.max(eA, eB);
      mPos.push(s.px + s.rx * inner, s.py + 0.018, s.pz + s.rz * inner, s.px + s.rx * outer, s.py + 0.018, s.pz + s.rz * outer);
      mUv.push(0, u * 8, 1, u * 8);
      const ln = rejoinDir * (hw + Math.max(0.15, innerExtra + 0.22));
      blPos.push(s.px + s.rx * (ln - 0.16), s.py + 0.036, s.pz + s.rz * (ln - 0.16), s.px + s.rx * (ln + 0.16), s.py + 0.036, s.pz + s.rz * (ln + 0.16));
      if (i < mSteps) {
        const b = i * 2;
        mIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
        blIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }
    const mGeo = this.trackGeo(new THREE.BufferGeometry());
    mGeo.setAttribute('position', new THREE.Float32BufferAttribute(mPos, 3));
    mGeo.setAttribute('uv', new THREE.Float32BufferAttribute(mUv, 2));
    mGeo.setIndex(mIdx);
    mGeo.computeVertexNormals();
    const mMesh = new THREE.Mesh(mGeo, this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff, map: asphaltTex })));
    this.freezeStatic(mMesh);
    this.group.add(mMesh);

    const blGeo = this.trackGeo(new THREE.BufferGeometry());
    blGeo.setAttribute('position', new THREE.Float32BufferAttribute(blPos, 3));
    blGeo.setIndex(blIdx);
    const blMesh = new THREE.Mesh(blGeo, this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc, side: THREE.DoubleSide })));
    this.freezeStatic(blMesh);
    this.group.add(blMesh);
  }

  private buildInstancedWorld(_halfW: number, s: FrenetSample, adaptiveT: number[]): void {
    const barrierData: Array<{ x: number; y: number; z: number; yaw: number; len: number; hex: number }> = [];
    const boardData: Array<{ x: number; y: number; z: number; yaw: number; hex: number }> = [];
    const treeData: Array<{ x: number; y: number; z: number; sx: number; sy: number; hex: number }> = [];
    const standData: Array<{ x: number; y: number; z: number; yaw: number; dir: number; sx: number; sy: number; sz: number }> = [];
    const bldgData: Array<{ x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; hex: number }> = [];

    const samples = 140;
    const pit = this.data.pitLane;
    const pitDir = pit.side === 'right' ? 1 : -1;
    const isMonaco = this.data.id === 'monaco';
    const pitEntryStart = wrapT(pit.entryT - 0.024);
    const pitExitMerge = wrapT(pit.exitLineT + this.getExitMergeM() / this.lengthMeters);

    // Helper: smooth continuous barrier offset matched 1:1 to physics getBarrierHalfWidthAt!
    const computeBarrierOffset = (t: number, dir: number): number => {
      return this.getBarrierHalfWidthAt(t, dir < 0 ? -1 : 1);
    };

    // Build smooth adaptive-resolution continuous CURVED banked barrier ribbons + catchfence!
    const ribbonSteps = adaptiveT.length - 1;
    const rawOffsetsL = new Float32Array(adaptiveT.length);
    const rawOffsetsR = new Float32Array(adaptiveT.length);
    for (let i = 0; i <= ribbonSteps; i++) {
      const t = adaptiveT[i];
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
      new THREE.MeshBasicMaterial({ map: fenceTex, transparent: true, opacity: isMonaco ? 0.34 : 0.50, side: THREE.DoubleSide, depthWrite: false })
    );

    const flushRibbon = (
      bPos: number[], bUv: number[], bIdx: number[], bPairs: number,
      fPos: number[], fUv: number[], fIdx: number[], fPairs: number
    ): void => {
      if (bPairs > 1) {
        // 4 vertices per slice: 0=innerBot, 1=innerTop, 2=outerTop, 3=outerBot
        for (let j = 0; j < bPairs - 1; j++) {
          const b = j * 4;
          const n = b + 4;
          // Inner wall face
          bIdx.push(b, b + 1, n, b + 1, n + 1, n);
          // Solid concrete top cap
          bIdx.push(b + 1, b + 2, n + 1, b + 2, n + 2, n + 1);
          // Outer wall face
          bIdx.push(b + 2, b + 3, n + 2, b + 3, n + 3, n + 2);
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

    const isYasTun = pit.exitStyle === 'yas_marina_tunnel';
    const yasTunEndT = isYasTun ? wrapT(pit.exitLineT + (pit.tunnelLengthM ?? 185) / this.lengthMeters) : pit.exitLineT;
    const yasRejoinDir = (pit.exitRejoinSide ?? 'left') === 'right' ? 1 : -1;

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
        const t = adaptiveT[i];
        const halfW = this.getHalfWidthAt(t);
        const inPitOpening = side.dir === pitDir && isInRangeT(t, pitEntryStart, pitExitMerge);
        const inInvertedOuterWall =
          Boolean(pit.garagesTrackSide) && side.dir === pitDir && isInRangeT(t, pit.entryLineT, wrapT(pit.exitLineT + 0.0025));
        const inYasPortalBreak =
          isYasTun &&
          ((side.dir === pitDir && isInRangeT(t, wrapT(pit.exitLineT - 0.002), wrapT(pit.exitLineT + 0.014))) ||
           (side.dir === yasRejoinDir && isInRangeT(t, wrapT(yasTunEndT - 0.010), wrapT(yasTunEndT + 0.005))));
        if (inYasPortalBreak || inInvertedOuterWall) {
          if (bPairs > 0 || fPairs > 0) {
            flushRibbon(bPos, bUv, bIdx, bPairs, fPos, fUv, fIdx, fPairs);
            bPos.length = 0; bUv.length = 0; bIdx.length = 0; bPairs = 0;
            fPos.length = 0; fUv.length = 0; fIdx.length = 0; fPairs = 0;
          }
          continue;
        }
        const iPrev = ((i - 1) % ribbonSteps + ribbonSteps) % ribbonSteps;
        const iPrev2 = ((i - 2) % ribbonSteps + ribbonSteps) % ribbonSteps;
        const iNext = (i + 1) % ribbonSteps;
        const iNext2 = (i + 2) % ribbonSteps;
        let off =
          pit.garagesTrackSide && inPitOpening
            ? side.raw[i]
            : 0.1 * side.raw[iPrev2] + 0.2 * side.raw[iPrev] + 0.4 * side.raw[i] + 0.2 * side.raw[iNext] + 0.1 * side.raw[iNext2];

        this.sampleAt(t, s);
        const bankSin = Math.sin(s.bankRad);
        let useOff = off;
        // Anti-fold clamp on tight inside corners (NEVER inside a pit opening — keeps pit entry/lane/exit 100% clear!)
        if (!inPitOpening && s.curv * side.dir > 0.015) {
          useOff = Math.min(useOff, Math.max(halfW + 0.55, 0.80 / Math.abs(s.curv)));
        }
        let bx = s.px + s.rx * side.dir * useOff;
        let bz = s.pz + s.rz * side.dir * useOff;
        let by = s.py + bankSin * side.dir * useOff;
        if (!inPitOpening) {
          const clear = this.minDistToOtherTrackLeg(bx, bz, t);
          if (clear < 1.0) {
            const safeDist = this.minDistToOtherTrackLeg(s.px + s.rx * side.dir * (halfW + 0.6), s.pz + s.rz * side.dir * (halfW + 0.6), t);
            useOff = Math.max(halfW + 0.65, Math.min(useOff, halfW + Math.max(0.65, safeDist - 0.55)));
            bx = s.px + s.rx * side.dir * useOff;
            bz = s.pz + s.rz * side.dir * useOff;
            by = s.py + bankSin * side.dir * useOff;
          }
        }
        const outOff = useOff + 0.42;
        const ox = s.px + s.rx * side.dir * outOff;
        const oz = s.pz + s.rz * side.dir * outOff;
        const oy = s.py + bankSin * side.dir * outOff;
        const u = t * (this.lengthMeters / (isMonaco ? 9 : 12));
        const inHarborOpen = isMonaco && side.dir < 0 && t > 0.65 && t < 0.90;
        const wallH = isMonaco ? (inHarborOpen ? 1.02 : 1.18) : this.isStreetCircuit ? 1.32 : 1.22;

        bPos.push(
          bx, by - 0.22, bz,
          bx, by + wallH, bz,
          ox, oy + wallH, oz,
          ox, oy - 0.22, oz
        );
        bUv.push(u, 0, u, 1, u, 1, u, 0);
        bPairs++;
        if (!inHarborOpen) {
          fPos.push(bx, by + wallH, bz, bx, by + wallH + 1.75, bz);
          fUv.push(u * 1.4, 0, u * 1.4, 1);
          fPairs++;
        } else if (fPairs > 0) {
          flushRibbon([], [], [], 0, fPos, fUv, fIdx, fPairs);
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
      const inPit = isInRangeT(t, pitEntryStart, pitExitMerge);

      if (Math.abs(s.curv) > 0.0052 && i % 2 === 0) {
        const outDir = s.curv > 0 ? -1 : 1;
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
          const bakuPalette = [0xe8dcc4, 0xdfd0b4, 0xd8c7a6, 0xede3cf, 0xd0c2a8];
          const euroPalette = [0xe2ddd2, 0xcfd4dc, 0xdcd2c4, 0xbec7d2];
          const cityPalette = this.isNightTrack ? [0x334155, 0x263954, 0x3b4d68, 0x1e293b] : [0xd2dce8, 0xb9c7d9, 0xe5e9f0, 0xa8b8cc];
          const isBakuBldg = this.data.id === 'baku';
          const bHex = isMonaco
            ? monacoPalette[i % monacoPalette.length]
            : isBakuBldg
              ? bakuPalette[i % bakuPalette.length]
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

    // 200 / 150 / 100 / 50 braking distance boards (NEVER inside pit lane or main track!)
    this.brakingBoardPositions = [];
    const boardBuckets: Record<number, Array<{ x: number; y: number; z: number; yaw: number }>> = {
      200: [],
      150: [],
      100: [],
      50: [],
    };
    const pitBoardGuardStart = wrapT(pitEntryStart - 0.012);
    const pitBoardGuardEnd = wrapT(pitExitMerge + 0.012);
    if (this.data.brakingZones) {
      for (const bz of this.data.brakingZones) {
        const prefDir = bz.boardsSide === 'right' ? 1 : -1;
        for (const d of bz.distancesM ?? [150, 100, 50]) {
          const bt = wrapT(bz.apexT - d / this.lengthMeters);
          this.sampleAt(bt, s);
          const hw = this.getHalfWidthAt(bt);
          const inPitSpan = isInRangeT(bt, pitBoardGuardStart, pitBoardGuardEnd);

          let chosenDir: -1 | 1 | null = null;
          let bx = 0;
          let bzPos = 0;
          let by = 0;
          for (const candDir of [prefDir, -prefDir] as const) {
            if (inPitSpan && candDir === pitDir) continue;
            const barrierOff = computeBarrierOffset(bt, candDir);
            const edgeOff = Math.max(hw + (isMonaco ? 1.4 : 2.1), Math.min(barrierOff + 0.35, hw + (isMonaco ? 1.8 : 3.4)));
            const cx = s.px + s.rx * candDir * edgeOff;
            const cz = s.pz + s.rz * candDir * edgeOff;
            const cy = s.py + Math.sin(s.bankRad) * candDir * edgeOff + 1.35;
            if (this.minDistToOtherTrackLeg(cx, cz, bt) < 1.8) continue;
            if (!this.isClearOfTrack(cx, cy, cz, 0.9, bt)) continue;
            chosenDir = candDir as -1 | 1;
            bx = cx;
            bzPos = cz;
            by = cy;
            break;
          }
          if (chosenDir === null) continue;
          const key = d >= 175 ? 200 : d >= 125 ? 150 : d >= 75 ? 100 : 50;
          const faceYaw = s.yaw + chosenDir * -0.14;
          boardBuckets[key].push({ x: bx, y: by, z: bzPos, yaw: faceYaw });
          boardData.push({ x: bx, y: by, z: bzPos, yaw: faceYaw, hex: 0xffffff });
          this.brakingBoardPositions.push({ x: bx, z: bzPos, dist: key, t: bt, side: chosenDir });
        }
      }
    }

    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    void boardData;

    const boardGeo = this.trackGeo(new THREE.BoxGeometry(1.55, 1.05, 0.14));
    const postGeo = this.trackGeo(new THREE.BoxGeometry(0.10, 2.8, 0.10));
    const postMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 }));
    const allBoards: Array<{ x: number; y: number; z: number; yaw: number }> = [];
    for (const dist of [200, 150, 100, 50] as const) {
      const list = boardBuckets[dist];
      if (list.length === 0) continue;
      const bg = dist === 200 ? '#e0f2fe' : dist === 150 ? '#f8fafc' : dist === 100 ? '#fde047' : '#f97316';
      const border = dist === 200 ? '#0284c7' : '#0f172a';
      const fg = '#0f172a';
      const bTex = this.trackTex(createSignTexture(`${dist}`, bg, border, fg, this.maxAniso));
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

    // Keep authentic FIA 150/100/50m distance boards above + corner chevrons below (no noisy per-corner turn guides!)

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

    // Deep-rooted organic layered trees (NO pointy toy cones, NO floating roots on hillsides!)
    if (treeData.length > 0) {
      const trunkGeo = this.trackGeo(new THREE.CylinderGeometry(0.22, 0.46, 8.6, 7));
      const trunkMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x563d2d }));
      const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, treeData.length);

      const useConifers = this.data.id === 'spa' || this.data.id === 'spielberg' || this.data.id === 'suzuka';
      const crownGeo = this.trackGeo(new THREE.IcosahedronGeometry(1.0, 0));
      const crownMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }));
      const crownMesh = new THREE.InstancedMesh(crownGeo, crownMat, treeData.length * 3);
      const tShadowGeo = this.trackGeo(new THREE.CircleGeometry(1.0, 10));
      tShadowGeo.rotateX(-Math.PI / 2);
      const tShadowMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x1e2b1d, transparent: true, opacity: 0.22, depthWrite: false }));
      const tShadowMesh = new THREE.InstancedMesh(tShadowGeo, tShadowMat, treeData.length);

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

        dummy.position.set(tr.x + 0.6, tr.y + 0.08, tr.z + 0.4);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(tr.sx * 1.05 * jScale, 1, tr.sx * 0.92 * jScale);
        dummy.updateMatrix();
        tShadowMesh.setMatrixAt(i, dummy.matrix);

        if (useConifers) {
          for (const [hFrac, wMult, hMult, lShift] of [[0.42, 1.02, 0.24, -0.025], [0.64, 0.82, 0.23, 0.01], [0.83, 0.56, 0.21, 0.035]] as const) {
            const jx = Math.sin(i * 2.3 + hFrac * 7) * 0.45;
            const jz = Math.cos(i * 1.9 + hFrac * 5) * 0.45;
            dummy.position.set(tr.x + jx, tr.y + tr.sy * hFrac * jScale, tr.z + jz);
            dummy.rotation.set(0, i * 0.9 + hFrac * 4, 0);
            dummy.scale.set(tr.sx * wMult * jScale, tr.sy * hMult * jScale, tr.sx * wMult * jScale);
            dummy.updateMatrix();
            crownMesh.setMatrixAt(ci, dummy.matrix);
            crownMesh.setColorAt(ci, col.setHex(tr.hex).offsetHSL(0.01, -0.04, lShift));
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
      tShadowMesh.instanceMatrix.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      trunkMesh.frustumCulled = false;
      crownMesh.frustumCulled = false;
      tShadowMesh.frustumCulled = false;
      this.freezeStatic(trunkMesh);
      this.freezeStatic(crownMesh);
      this.freezeStatic(tShadowMesh);
      this.group.add(tShadowMesh, trunkMesh, crownMesh);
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
      const isBakuArch = this.data.id === 'baku';
      const archStyle = isMonaco || isBakuArch
        ? 'monaco'
        : this.isStreetCircuit
          ? 'glass_tower'
          : 'classic_europe';
      const bTex = this.trackTex(createCityArchitectureTexture(archStyle, this.maxAniso, this.isNightTrack));
      const geo = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
      const mat = this.trackMat(new THREE.MeshLambertMaterial({ map: bTex, color: 0xffffff }));
      const mesh = new THREE.InstancedMesh(geo, mat, bldgData.length);

      const roofColor = isMonaco ? 0xb45338 : isBakuArch ? 0x9e8f7a : this.isNightTrack ? 0x1e293b : 0x64748b;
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
    void halfW;
    const startHW = this.getHalfWidthAt(0.0);
    this.sampleAt(0.0, s);
    const gantry = new THREE.Group();
    gantry.position.set(s.px, s.py, s.pz);
    gantry.rotation.set(0, s.yaw, 0);

    const beamMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b }));
    const accentMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xe10600 }));
    const whiteMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc }));
    const spanW = startHW * 2 + 4.8;

    const sfTex = this.trackTex(createCheckeredLineTexture(this.maxAniso));
    const sfMat = this.trackMat(new THREE.MeshBasicMaterial({ map: sfTex }));
    const sfGeo = this.trackGeo(new THREE.PlaneGeometry(startHW * 2, 1.8));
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
    let minSpineY = 0;
    for (let i = 0; i < this.data.spine.length; i++) {
      const sp = this.data.spine[i];
      const r = Math.hypot(sp.x, sp.z);
      if (r > maxTrackR) maxTrackR = r;
      if (sp.y < minSpineY) minSpineY = sp.y;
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
      ? 0x1a273a
      : this.data.id === 'monaco'
        ? 0xb5afa3
        : this.data.id === 'baku'
          ? 0x8c97a1
          : this.data.region === 'MIDDLE_EAST'
            ? 0xc9b48f
            : this.data.id === 'zandvoort'
              ? 0xcdc0a2
              : 0x8ea99a;
    const farCol = this.isNightTrack
      ? 0x22324a
      : this.data.id === 'monaco'
        ? 0xcbc6bc
        : this.data.id === 'baku'
          ? 0xb8c3cc
          : this.data.region === 'MIDDLE_EAST'
            ? 0xdcccb0
            : this.data.id === 'zandvoort'
              ? 0xddd4bf
              : 0xc2d5d1;
    const nearR = maxTrackR + 320;
    const farR = maxTrackR + 620;
    addHillRing(nearR, this.data.id === 'monaco' || this.data.id === 'spielberg' || this.data.id === 'spa' ? 52 : 30, 22, 12, nearCol, 0.4, 1);
    addHillRing(farR, this.data.id === 'monaco' || this.data.id === 'spielberg' || this.data.id === 'spa' ? 84 : 54, 30, 16, farCol, 1.9, 0.85);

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
        const side = i % 2 === 0 ? -1 : 1;
        const pStart = wrapT(this.data.pitLane.entryT - 0.018);
        const pEnd = wrapT(this.data.pitLane.exitLineT + this.getExitMergeM() / this.lengthMeters);
        const pDir = this.data.pitLane.side === 'right' ? 1 : -1;
        if (side === pDir && isInRangeT(mt, pStart, pEnd)) continue;
        if (this.data.pitLane.exitStyle === 'yas_marina_tunnel' && isInRangeT(mt, wrapT(this.data.pitLane.exitLineT - 0.005), pEnd)) continue;
        this.sampleAt(mt, s);
        const off = this.getHalfWidthAt(mt) + (this.isStreetCircuit ? 5.5 : 13.5);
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

    // Iconic multi-part architectural landmark per circuit (strict full-height XZ footprint clearance!)
    const findClearSpot = (
      prefT: number,
      sideDir: number,
      dist: number,
      footprintRadius: number
    ): { x: number; y: number; z: number; yaw: number } | null => {
      for (const extraDist of [0, 55, 115, 190]) {
        const d = dist + extraDist;
        for (let off = 0; off < 25; off++) {
          const tryT = wrapT(prefT + off * 0.04);
          this.sampleAt(tryT, s);
          const lx = s.px + s.rx * sideDir * d;
          const lz = s.pz + s.rz * sideDir * d;
          if (this.isClearOfTrack(lx, s.py, lz, footprintRadius, tryT, true)) {
            return { x: lx, y: s.py, z: lz, yaw: s.yaw };
          }
        }
      }
      // Guaranteed non-blocking fallback strictly outside circuit outer radius
      const fbAng = prefT * Math.PI * 2;
      const fbR = maxTrackR + footprintRadius + 55;
      return { x: Math.cos(fbAng) * fbR, y: minSpineY, z: Math.sin(fbAng) * fbR, yaw: fbAng };
    };

    const id = this.data.id;
    const spot = findClearSpot(0.35, 1, 118, 42);
    this.vegasSphereMesh = null;

    if (id === 'suzuka' || id === 'singapore') {
      if (spot) {
        const wheelGroup = new THREE.Group();
        wheelGroup.position.set(spot.x, spot.y, spot.z);
        wheelGroup.rotation.y = spot.yaw + Math.PI * 0.25;
        const steelMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc }));
        const darkMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 }));
        const rim = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(28, 1.35, 8, 30)), steelMat);
        rim.position.y = 34;
        const innerRim = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(22.5, 0.7, 6, 24)), steelMat);
        innerRim.position.y = 34;
        const hub = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(3.2, 3.2, 4.2, 12)),
          this.trackMat(new THREE.MeshBasicMaterial({ color: id === 'singapore' ? 0x38bdf8 : 0xe11d48 }))
        );
        hub.rotation.x = Math.PI / 2; hub.position.y = 34;
        const spokeGeo = this.trackGeo(new THREE.BoxGeometry(0.42, 56, 0.42));
        for (let k = 0; k < 8; k++) {
          const sp = new THREE.Mesh(spokeGeo, steelMat);
          sp.position.y = 34; sp.rotation.z = (k / 8) * Math.PI;
          wheelGroup.add(sp);
        }
        // Passenger gondolas / capsules around rim
        const podCount = id === 'singapore' ? 20 : 16;
        const podGeo = this.trackGeo(id === 'singapore' ? new THREE.CylinderGeometry(1.3, 1.3, 3.4, 8) : new THREE.BoxGeometry(2.0, 2.2, 2.0));
        const suzukaCols = [0xe11d48, 0xfacc15, 0x0284c7, 0xf8fafc];
        for (let k = 0; k < podCount; k++) {
          const ang = (k / podCount) * Math.PI * 2;
          const pMat = this.trackMat(
            id === 'singapore'
              ? new THREE.MeshBasicMaterial({ color: k % 2 === 0 ? 0xbae6fd : 0x7dd3fc })
              : new THREE.MeshLambertMaterial({ color: suzukaCols[k % suzukaCols.length] })
          );
          const pod = new THREE.Mesh(podGeo, pMat);
          pod.position.set(Math.cos(ang) * 28.6, 34 + Math.sin(ang) * 28.6, 0);
          if (id === 'singapore') pod.rotation.x = Math.PI / 2;
          wheelGroup.add(pod);
        }
        const legGeo = this.trackGeo(new THREE.BoxGeometry(1.8, 39, 1.8));
        for (const sd of [-1, 1]) {
          const leg = new THREE.Mesh(legGeo, darkMat);
          leg.position.set(sd * 9.5, 17.5, 0); leg.rotation.z = sd * 0.24;
          wheelGroup.add(leg);
        }
        wheelGroup.add(rim, innerRim, hub);
        this.freezeStatic(wheelGroup);
        this.group.add(wheelGroup);
      }
      if (id === 'singapore') {
        const baySpot = findClearSpot(0.62, -1, 185, 95);
        if (baySpot) {
          const bayTex = this.trackTex(createWaterShimmerTexture('#09192f', '#38bdf8', this.maxAniso));
          const bay = new THREE.Mesh(
            this.trackGeo(new THREE.PlaneGeometry(340, 220)),
            this.trackMat(new THREE.MeshBasicMaterial({ map: bayTex }))
          );
          bay.rotation.x = -Math.PI / 2;
          bay.position.set(baySpot.x, minSpineY - 2.3, baySpot.z);
          bay.rotation.z = baySpot.yaw;
          this.freezeStatic(bay);
          this.group.add(bay);
        }
        const mbsSpot = findClearSpot(0.58, -1, 148, 52);
        if (mbsSpot) {
          const mbs = new THREE.Group();
          mbs.position.set(mbsSpot.x, mbsSpot.y, mbsSpot.z);
          mbs.rotation.y = mbsSpot.yaw;
          const mbsTex = this.trackTex(createCityArchitectureTexture('glass_tower', this.maxAniso, true));
          const tMat = this.trackMat(new THREE.MeshLambertMaterial({ map: mbsTex, color: 0xcbd5e1 }));
          const hullMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b }));
          const poolMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
          const deckGoldMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xfde68a }));
          for (const ox of [-24, 0, 24]) {
            const pairL = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(5.5, 68, 16)), tMat);
            pairL.position.set(ox - 3.6, 33, 0); pairL.rotation.z = -0.06;
            const pairR = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(5.5, 68, 16)), tMat);
            pairR.position.set(ox + 3.6, 33, 0); pairR.rotation.z = 0.06;
            mbs.add(pairL, pairR);
          }
          // Cantilevered boat-shaped SkyPark
          const deck = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(82, 4.2, 20)), hullMat);
          deck.position.set(4, 67.5, 0);
          const prow = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(10.5, 18, 6)), hullMat);
          prow.rotation.z = -Math.PI / 2;
          prow.scale.set(1, 1, 0.35);
          prow.position.set(52, 68.4, 0);
          const poolStrip = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(66, 0.9, 6)), poolMat);
          poolStrip.position.set(2, 70.0, 6);
          const warmStrip = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(78, 0.8, 20.4)), deckGoldMat);
          warmStrip.position.set(4, 66.0, 0);
          mbs.add(deck, prow, poolStrip, warmStrip);
          this.freezeStatic(mbs);
          this.group.add(mbs);
        }
      }
    } else if (id === 'monaco') {
      // Port Hercule turquoise Mediterranean harbor + multi-deck white superyachts on LEFT harbor side!
      this.sampleAt(0.76, s);
      const hX = s.px - s.rx * 112;
      const hZ = s.pz - s.rz * 112;
      const harbTex = this.trackTex(createWaterShimmerTexture('#0277b5', '#7dd3fc', this.maxAniso));
      const water = new THREE.Mesh(
        this.trackGeo(new THREE.PlaneGeometry(460, 320)),
        this.trackMat(new THREE.MeshBasicMaterial({ map: harbTex }))
      );
      water.rotation.x = -Math.PI / 2;
      water.position.set(hX, -1.6, hZ);
      this.freezeStatic(water);
      this.group.add(water);
      const quay = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(220, 2.2, 6)),
        this.trackMat(new THREE.MeshLambertMaterial({ color: 0xe6dfd3 }))
      );
      quay.position.set(s.px - s.rx * 26, -0.5, s.pz - s.rz * 26);
      quay.rotation.y = s.yaw;
      this.freezeStatic(quay);
      this.group.add(quay);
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
      // Iconic Monte-Carlo Belle Epoque Casino dome cleanly outside track right edge
      const casSpot = findClearSpot(0.31, 1, 56, 34);
      if (casSpot) {
        const cas = new THREE.Group();
        cas.position.set(casSpot.x, casSpot.y, casSpot.z);
        cas.rotation.y = casSpot.yaw;
        const creamMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf4ead2 }));
        const copperMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x5c8d7a }));
        cas.add(new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(28, 16, 44)), creamMat));
        const domeL = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(5.5, 12, 10)), copperMat);
        domeL.position.set(0, 10, -12);
        const domeR = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(5.5, 12, 10)), copperMat);
        domeR.position.set(0, 10, +12);
        cas.add(domeL, domeR);
        this.freezeStatic(cas);
        this.group.add(cas);
      }
    } else if (id === 'baku') {
      // 1. Caspian Sea Waterfront on seaside (LEFT of Neftchilar Avenue main straight)
      const seaSpot = findClearSpot(0.84, -1, 185, 118);
      if (seaSpot) {
        const seaTex = this.trackTex(createWaterShimmerTexture('#1b6b8c', '#7dd3fc', this.maxAniso));
        const sea = new THREE.Mesh(
          this.trackGeo(new THREE.PlaneGeometry(480, 260)),
          this.trackMat(new THREE.MeshBasicMaterial({ map: seaTex }))
        );
        sea.rotation.x = -Math.PI / 2;
        sea.position.set(seaSpot.x, minSpineY - 2.3, seaSpot.z);
        sea.rotation.z = seaSpot.yaw;
        this.freezeStatic(sea);
        this.group.add(sea);
      }
      // 2. Classical Limestone Government House (Azadliq Square) on city side of main straight
      const govSpot = findClearSpot(0.92, 1, 68, 36);
      if (govSpot) {
        const gov = new THREE.Group();
        gov.position.set(govSpot.x, govSpot.y, govSpot.z);
        gov.rotation.y = govSpot.yaw;
        const govTex = this.trackTex(createCityArchitectureTexture('monaco', this.maxAniso, false));
        const stoneMat = this.trackMat(new THREE.MeshLambertMaterial({ map: govTex, color: 0xede0c8 }));
        const trimMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xcab897 }));
        const mainHall = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(20, 18, 56)), stoneMat);
        mainHall.position.y = 9;
        const wingN = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(26, 15, 14)), stoneMat);
        wingN.position.set(-4, 7.5, -24);
        const wingS = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(26, 15, 14)), stoneMat);
        wingS.position.set(-4, 7.5, 24);
        const crown = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(16, 8, 22)), trimMat);
        crown.position.set(0, 21, 0);
        const spire = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(10, 6, 12)), trimMat);
        spire.position.set(0, 27, 0);
        gov.add(mainHall, wingN, wingS, crown, spire);
        this.freezeStatic(gov);
        this.group.add(gov);
      }
      // 3. Three iconic curved-blade glass Flame Towers with glowing amber/blue LED flame art
      const fSpot = findClearSpot(0.46, 1, 142, 48);
      if (fSpot) {
        const flames = new THREE.Group();
        flames.position.set(fSpot.x, fSpot.y, fSpot.z);
        flames.rotation.y = fSpot.yaw;
        const flameTex = this.trackTex(createFlameTowerTexture(this.maxAniso));
        const flameMat = this.trackMat(new THREE.MeshBasicMaterial({ map: flameTex }));
        const heights = [78, 96, 84];
        const offsets = [[-28, -6, 0.2], [0, 8, 0.0], [28, -4, -0.22]];
        for (let k = 0; k < 3; k++) {
          const fh = heights[k];
          const [ox, oz, yawOff] = offsets[k];
          const blade = new THREE.Group();
          blade.position.set(ox, 0, oz);
          blade.rotation.y = yawOff;
          // 4 progressively curved/tapered blade tiers create the unmistakable flame silhouette
          for (let tier = 0; tier < 4; tier++) {
            const frac = tier / 4;
            const th = fh * 0.28;
            const rBot = 10.5 * (1 - frac * 0.58);
            const rTop = 10.5 * (1 - (frac + 0.25) * 0.62);
            const seg = new THREE.Mesh(
              this.trackGeo(new THREE.CylinderGeometry(Math.max(1.2, rTop), rBot, th, 8)),
              flameMat
            );
            seg.scale.set(1.25, 1, 0.62);
            seg.position.set(Math.sin(frac * 1.4) * 3.8, fh * (frac + 0.12), 0);
            seg.rotation.z = -0.18 + frac * 0.26;
            blade.add(seg);
          }
          flames.add(blade);
        }
        this.freezeStatic(flames);
        this.group.add(flames);
      }
      // 4. Icherisheher Old City honey-limestone Fortress Wall & Maiden Tower
      const cSpot = findClearSpot(0.48, -1, 30, 18);
      if (cSpot) {
        const oldCity = new THREE.Group();
        oldCity.position.set(cSpot.x, cSpot.y, cSpot.z);
        oldCity.rotation.y = cSpot.yaw;
        const fortMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xd8c39b }));
        const darkStone = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xb7a07a }));
        const tower = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(7.2, 8.2, 26, 14)), fortMat);
        tower.position.y = 13;
        // Signature Maiden Tower projecting stone buttress fin
        const fin = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(5.5, 24, 3.6)), darkStone);
        fin.position.set(7.5, 12, 0);
        const cap = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(7.3, 0.65, 6, 14)), darkStone);
        cap.rotation.x = Math.PI / 2;
        cap.position.y = 26;
        const wall = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(3.2, 11, 28)), fortMat);
        wall.position.set(-7.5, 5.5, 6);
        oldCity.add(tower, fin, cap, wall);
        this.freezeStatic(oldCity);
        this.group.add(oldCity);
      }
    } else if (id === 'spielberg') {
      const bSpot = findClearSpot(0.45, 1, 56, 22);
      if (bSpot) {
        const bull = new THREE.Group();
        bull.position.set(bSpot.x, bSpot.y, bSpot.z);
        bull.rotation.y = bSpot.yaw;
        const gold = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xd4a017 }));
        const base = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(20, 4.5, 10)), this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 })));
        base.position.y = 2.25;
        const torso = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(2.6, 3.4, 11, 10)), gold);
        torso.rotation.z = -Math.PI * 0.45;
        torso.position.set(0, 7.6, 0);
        const shoulder = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(3.2, 10, 8)), gold);
        shoulder.position.set(4.5, 8.6, 0);
        const head = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(2.1, 4.8, 6)), gold);
        head.rotation.z = -Math.PI * 0.58;
        head.position.set(8.2, 8.9, 0);
        for (const sd of [-1, 1]) {
          const horn = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(0.45, 3.6, 5)), gold);
          horn.position.set(8.8, 10.6, sd * 1.4);
          horn.rotation.set(sd * 0.55, 0, -0.35);
          bull.add(horn);
          const legF = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.1, 3.4, 1.1)), gold);
          legF.position.set(4.2, 5.6, sd * 1.6);
          const legR = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.2, 3.6, 1.2)), gold);
          legR.position.set(-4.0, 5.6, sd * 1.5);
          bull.add(legF, legR);
        }
        bull.add(base, torso, shoulder, head);
        this.freezeStatic(bull);
        this.group.add(bull);
      }
      // Sleek Red Bull Ring Wing paddock building
      const wingSpot = findClearSpot(0.04, 1, 88, 38);
      if (wingSpot) {
        const wing = new THREE.Group();
        wing.position.set(wingSpot.x, wingSpot.y, wingSpot.z);
        wing.rotation.y = wingSpot.yaw;
        const body = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(18, 10, 62)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf1f5f9 }))
        );
        body.position.y = 5;
        const canopy = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(24, 1.8, 68)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0x0f172a }))
        );
        canopy.position.set(-2, 11.2, 0);
        canopy.rotation.z = 0.08;
        wing.add(body, canopy);
        this.freezeStatic(wing);
        this.group.add(wing);
      }
    } else if (id === 'miami') {
      // Hard Rock Stadium with iconic crisp white corner-cabled floating canopy roof
      const stSpot = findClearSpot(0.50, 1, 148, 76);
      if (stSpot) {
        const std = new THREE.Group();
        std.position.set(stSpot.x, stSpot.y, stSpot.z);
        const bowl = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(58, 52, 20, 20)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0xe2e8f0 }))
        );
        bowl.position.y = 10;
        const canopy = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(118, 2.2, 92)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }))
        );
        canopy.position.y = 24;
        const openPit = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(58, 2.5, 42)),
          this.trackMat(new THREE.MeshBasicMaterial({ color: 0x15803d }))
        );
        openPit.position.y = 24.0;
        const spireMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc }));
        for (const sx of [-52, 52]) for (const sz of [-40, 40]) {
          const sp = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(1.0, 1.7, 52, 6)), spireMat);
          sp.position.set(sx, 26, sz);
          std.add(sp);
        }
        std.add(bowl, canopy, openPit);
        this.freezeStatic(std);
        this.group.add(std);
      }
      // Miami turquoise Faux Marina basin with white docked yachts
      const mSpot = findClearSpot(0.38, -1, 80, 36);
      if (mSpot) {
        const marina = new THREE.Group();
        marina.position.set(mSpot.x, minSpineY - 2.1, mSpot.z);
        marina.rotation.y = mSpot.yaw;
        const water = new THREE.Mesh(
          this.trackGeo(new THREE.PlaneGeometry(58, 36)),
          this.trackMat(new THREE.MeshBasicMaterial({ color: 0x06b6d4 }))
        );
        water.rotation.x = -Math.PI / 2;
        marina.add(water);
        const yMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xffffff }));
        for (let k = 0; k < 4; k++) {
          const yacht = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(3.8, 1.8, 12)), yMat);
          yacht.position.set(-18 + k * 12, 0.9, (k % 2 === 0 ? -6 : 6));
          marina.add(yacht);
        }
        this.freezeStatic(marina);
        this.group.add(marina);
      }
    } else if (id === 'sepang') {
      // Twin-lobe sculpted white Hibiscus-petal tensile grandstand roof
      const sSpot = findClearSpot(0.02, -1, 108, 82);
      if (sSpot) {
        const sep = new THREE.Group();
        sep.position.set(sSpot.x, sSpot.y, sSpot.z);
        sep.rotation.y = sSpot.yaw;
        const sailMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc, side: THREE.DoubleSide }));
        const mastMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x64748b }));
        for (const oz of [-34, 34]) {
          const lobe = new THREE.Mesh(
            this.trackGeo(new THREE.CylinderGeometry(18, 22, 62, 10, 1, false, 0, Math.PI)),
            sailMat
          );
          lobe.rotation.x = Math.PI / 2;
          lobe.position.set(0, 18, oz);
          sep.add(lobe);
          const mast = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(0.6, 1.0, 34, 6)), mastMat);
          mast.position.set(0, 17, oz);
          sep.add(mast);
        }
        this.freezeStatic(sep);
        this.group.add(sep);
      }
    } else if (id === 'lasvegas') {
      // 1. Grounded realistic MSG Sphere Exosphere on LEFT inside T5-T9 sweep (t ≈ 0.34)
      const spSpot = findClearSpot(0.34, -1, 94, 52);
      if (spSpot) {
        const spGrp = new THREE.Group();
        spGrp.position.set(spSpot.x, spSpot.y, spSpot.z);
        // Architectural dark podium base + plaza LED trim ring
        const podium = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(49, 53, 12, 32)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b }))
        );
        podium.position.y = 3;
        const plazaRing = new THREE.Mesh(
          this.trackGeo(new THREE.TorusGeometry(49.2, 0.7, 8, 36)),
          this.trackMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }))
        );
        plazaRing.rotation.x = Math.PI / 2;
        plazaRing.position.y = 9.0;
        spGrp.add(podium, plazaRing);
        this.freezeStatic(spGrp);
        this.group.add(spGrp);

        // Animated glowing LED Exosphere dome (kept unfrozen for smooth slow rotation!)
        const sphereTex = this.trackTex(createVegasSphereTexture(this.maxAniso));
        const sphere = new THREE.Mesh(
          this.trackGeo(new THREE.SphereGeometry(46, 40, 26)),
          this.trackMat(new THREE.MeshBasicMaterial({ map: sphereTex }))
        );
        sphere.position.set(spSpot.x, spSpot.y + 33, spSpot.z);
        this.vegasSphereMesh = sphere;
        this.group.add(sphere);

        // Soft additive atmospheric bloom halo
        const halo = new THREE.Mesh(
          this.trackGeo(new THREE.SphereGeometry(48.8, 28, 18)),
          this.trackMat(
            new THREE.MeshBasicMaterial({
              color: 0x38bdf8,
              transparent: true,
              opacity: 0.12,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
              side: THREE.BackSide,
            })
          )
        );
        halo.position.set(spSpot.x, spSpot.y + 33, spSpot.z);
        this.freezeStatic(halo);
        this.group.add(halo);
      }
      // 2. Paris Las Vegas Eiffel Tower replica (LEFT near t ≈ 0.70)
      const efSpot = findClearSpot(0.70, -1, 78, 26);
      if (efSpot) {
        const eiffel = new THREE.Group();
        eiffel.position.set(efSpot.x, efSpot.y, efSpot.z);
        const ironMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x6b5b4b }));
        const glowGold = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xfbbf24 }));
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
          const leg = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(2.6, 28, 2.6)), ironMat);
          leg.position.set(sx * 7.5, 13, sz * 7.5);
          leg.rotation.z = sx * 0.22;
          leg.rotation.x = -sz * 0.22;
          eiffel.add(leg);
        }
        const deck1 = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(16, 2.4, 16)), glowGold);
        deck1.position.y = 25;
        const shaft = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(3.2, 6.2, 30, 4)), ironMat);
        shaft.rotation.y = Math.PI * 0.25;
        shaft.position.y = 40;
        const deck2 = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(7.2, 2.0, 7.2)), glowGold);
        deck2.position.y = 55;
        const spire = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(0.4, 2.2, 24, 6)), ironMat);
        spire.position.y = 67;
        const beacon = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(1.4, 8, 8)), glowGold);
        beacon.position.y = 79;
        eiffel.add(deck1, shaft, deck2, spire, beacon);
        this.freezeStatic(eiffel);
        this.group.add(eiffel);
      }
      // 3. Bellagio Fountains & Lagoon (RIGHT near t ≈ 0.72)
      const belSpot = findClearSpot(0.72, 1, 92, 46);
      if (belSpot) {
        const bel = new THREE.Group();
        bel.position.set(belSpot.x, belSpot.y, belSpot.z);
        bel.rotation.y = belSpot.yaw;
        const lagTex = this.trackTex(createWaterShimmerTexture('#0b2545', '#38bdf8', this.maxAniso));
        const lagoon = new THREE.Mesh(
          this.trackGeo(new THREE.PlaneGeometry(56, 108)),
          this.trackMat(new THREE.MeshBasicMaterial({ map: lagTex }))
        );
        lagoon.rotation.x = -Math.PI / 2;
        lagoon.position.y = minSpineY - belSpot.y - 2.1;
        const jetMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xfef3c7, transparent: true, opacity: 0.78 }));
        for (let k = -4; k <= 4; k++) {
          const jh = 10 + (4 - Math.abs(k)) * 3.8;
          const jet = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(1.5, jh, 6)), jetMat);
          jet.position.set(-4, jh * 0.5 - 1.5, k * 9.5);
          bel.add(jet);
        }
        const hotel = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(18, 42, 86)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0xdfd3be }))
        );
        hotel.position.set(32, 21, 0);
        bel.add(lagoon, hotel);
        this.freezeStatic(bel);
        this.group.add(bel);
      }
      // 4. Curved bronze-gold Wynn / Strip Resort Tower
      const wynnSpot = findClearSpot(0.54, 1, 96, 36);
      if (wynnSpot) {
        const wynn = new THREE.Group();
        wynn.position.set(wynnSpot.x, wynnSpot.y, wynnSpot.z);
        wynn.rotation.y = wynnSpot.yaw;
        const wTex = this.trackTex(createCityArchitectureTexture('glass_tower', this.maxAniso, true));
        const tower = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(28, 28, 72, 16, 1, false, -0.5, 1.0)),
          this.trackMat(new THREE.MeshLambertMaterial({ map: wTex, color: 0xd9a76a, side: THREE.DoubleSide }))
        );
        tower.position.y = 36;
        const marquee = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(4, 3.2, 34)),
          this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf472b6 }))
        );
        marquee.position.set(-22, 8, 0);
        wynn.add(tower, marquee);
        this.freezeStatic(wynn);
        this.group.add(wynn);
      }
    } else if (id === 'austin') {
      // Iconic COTA Observation Tower with sweeping red tubular steel veil
      const tSpot = findClearSpot(0.35, 1, 108, 34);
      if (tSpot) {
        const tower = new THREE.Group();
        tower.position.set(tSpot.x, tSpot.y, tSpot.z);
        const redMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xdc2626 }));
        const whiteMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc }));
        const glassMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
        const shaft = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(3.2, 8.2, 58, 12)), whiteMat);
        shaft.position.y = 29;
        const deck = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(9.6, 7.2, 4.5, 14)), glassMat);
        deck.position.y = 55;
        const cap = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(10.2, 9.6, 1.8, 14)), whiteMat);
        cap.position.y = 58.2;
        for (let k = 0; k < 5; k++) {
          const ang = (k / 5) * Math.PI * 1.4 - 0.7;
          const rib = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.1, 66, 2.2)), redMat);
          rib.position.set(Math.sin(ang) * 9.5, 32, Math.cos(ang) * 9.5);
          rib.rotation.z = -Math.sin(ang) * 0.16;
          rib.rotation.x = Math.cos(ang) * 0.14;
          tower.add(rib);
        }
        tower.add(shaft, deck, cap);
        this.freezeStatic(tower);
        this.group.add(tower);
      }
    } else if (id === 'abudhabi') {
      // Iconic W Hotel (Yas Hotel) curved LED Gridshell Canopy bridge spanning t = 0.80
      const bh = this.getHalfWidthAt(0.80);
      this.sampleAt(0.80, s);
      const bridge = new THREE.Group();
      bridge.position.set(s.px, s.py, s.pz);
      bridge.rotation.y = s.yaw;
      const gridTex = this.trackTex(createYasGridshellTexture(this.maxAniso));
      const shellMat = this.trackMat(new THREE.MeshBasicMaterial({ map: gridTex, side: THREE.DoubleSide }));
      const pierMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf1f5f9 }));
      const arch = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(14, 14, bh * 2 + 40, 20, 1, true, 0, Math.PI)),
        shellMat
      );
      arch.rotation.z = Math.PI / 2;
      arch.scale.set(0.68, 1, 1.0);
      arch.position.y = 11.5;
      for (const sd of [-1, 1]) {
        const tower = new THREE.Mesh(this.trackGeo(new THREE.CylinderGeometry(9.5, 11, 26, 14)), pierMat);
        tower.position.set(sd * (bh + 21), 13, 0);
        bridge.add(tower);
      }
      bridge.add(arch);
      this.freezeStatic(bridge);
      this.group.add(bridge);
      // Yas Marina Harbor & Superyachts
      const ymSpot = findClearSpot(0.76, -1, 130, 62);
      if (ymSpot) {
        const ymTex = this.trackTex(createWaterShimmerTexture('#0c4a6e', '#38bdf8', this.maxAniso));
        const marina = new THREE.Mesh(
          this.trackGeo(new THREE.PlaneGeometry(180, 120)),
          this.trackMat(new THREE.MeshBasicMaterial({ map: ymTex }))
        );
        marina.rotation.x = -Math.PI / 2;
        marina.position.set(ymSpot.x, minSpineY - 2.4, ymSpot.z);
        this.freezeStatic(marina);
        this.group.add(marina);
      }
    } else if (id === 'shanghai') {
      // Iconic Shanghai Twin Sky-Bridge Pavilions (piers strictly outside track AND pit lane!)
      const pitSideDir = this.data.pitLane.side === 'right' ? 1 : -1;
      const shSpot = findClearSpot(0.06, -pitSideDir, 108, 46);
      if (shSpot) {
        const sh = new THREE.Group();
        sh.position.set(shSpot.x, shSpot.y, shSpot.z);
        sh.rotation.y = shSpot.yaw;
        const silverMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xe2e8f0 }));
        const redMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xdc2626 }));
        const darkMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 }));
        for (const oz of [-24, 24]) {
          const pod = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(28, 8.5, 16)), silverMat);
          pod.position.set(0, 26, oz);
          const trim = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(28.5, 1.4, 16.5)), redMat);
          trim.position.set(0, 30.2, oz);
          const colA = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(6, 26, 8)), darkMat);
          colA.position.set(-10, 13, oz);
          const colB = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(6, 26, 8)), darkMat);
          colB.position.set(10, 13, oz);
          sh.add(pod, trim, colA, colB);
        }
        const canopy = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(14, 18, 82, 10, 1, false, 0, Math.PI)),
          silverMat
        );
        canopy.rotation.x = Math.PI / 2;
        canopy.position.set(18, 15, 0);
        sh.add(canopy);
        this.freezeStatic(sh);
        this.group.add(sh);
      }
    } else if (id === 'mexico') {
      // Foro Sol (Estadio GNP Seguros) multi-tier concrete grandstands flanking the stadium section
      for (const sd of [-1, 1]) {
        const fsSpot = findClearSpot(0.84, sd, 58, 30);
        if (!fsSpot) continue;
        const fs = new THREE.Group();
        fs.position.set(fsSpot.x, fsSpot.y, fsSpot.z);
        fs.rotation.y = fsSpot.yaw;
        const seatTex = this.trackTex(createGrandstandSeatingTexture(this.maxAniso));
        const bowl = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(16, 18, 52)),
          this.trackMat(new THREE.MeshLambertMaterial({ map: seatTex, color: 0xf8fafc }))
        );
        bowl.position.y = 9;
        const fascia = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(16.6, 2.2, 52.6)),
          this.trackMat(new THREE.MeshBasicMaterial({ color: 0xdc2626 }))
        );
        fascia.position.y = 18.2;
        const pylon = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.6, 0.9, 32, 6)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0x475569 }))
        );
        pylon.position.set(sd * 7, 16, 22);
        fs.add(bowl, fascia, pylon);
        this.freezeStatic(fs);
        this.group.add(fs);
      }
    } else if (id === 'silverstone') {
      // The Wing — iconic jagged Z-profile silver-and-glass paddock complex
      const wSpot = findClearSpot(0.04, 1, 90, 44);
      if (wSpot) {
        const wing = new THREE.Group();
        wing.position.set(wSpot.x, wSpot.y, wSpot.z);
        wing.rotation.y = wSpot.yaw;
        const glassMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 }));
        const silverMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xe2e8f0 }));
        const base = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(20, 14, 78)), glassMat);
        base.position.y = 7;
        wing.add(base);
        for (let k = -1; k <= 1; k++) {
          const roof = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(28, 2.4, 24)), silverMat);
          roof.position.set(k * 2, 16 + (k === 0 ? 3.5 : 0), k * 25);
          roof.rotation.z = k % 2 === 0 ? 0.18 : -0.18;
          wing.add(roof);
        }
        this.freezeStatic(wing);
        this.group.add(wing);
      }
    } else if (id === 'madrid') {
      // IFEMA Exhibition Pavilions + La Monumental sweeping amphitheater bowl
      const ifSpot = findClearSpot(0.06, 1, 92, 42);
      if (ifSpot) {
        const ifema = new THREE.Group();
        ifema.position.set(ifSpot.x, ifSpot.y, ifSpot.z);
        ifema.rotation.y = ifSpot.yaw;
        const hallMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xe5e7eb }));
        const blueMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x0284c7 }));
        for (const oz of [-24, 24]) {
          const hall = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(32, 14, 34)), hallMat);
          hall.position.set(0, 7, oz);
          const fascia = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(32.6, 2.0, 34.6)), blueMat);
          fascia.position.set(0, 13.8, oz);
          ifema.add(hall, fascia);
        }
        this.freezeStatic(ifema);
        this.group.add(ifema);
      }
      const monSpot = findClearSpot(0.55, 1, 112, 50);
      if (monSpot) {
        const mon = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(42, 34, 18, 20, 1, true)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf1f5f9, side: THREE.DoubleSide }))
        );
        mon.position.set(monSpot.x, monSpot.y + 9, monSpot.z);
        this.freezeStatic(mon);
        this.group.add(mon);
      }
    } else if (id === 'monza') {
      // Historic steeply-banked concrete Monza Oval ribbon inside the Royal Park
      const ovSpot = findClearSpot(0.68, 1, 128, 56);
      if (ovSpot) {
        const oval = new THREE.Group();
        oval.position.set(ovSpot.x, ovSpot.y, ovSpot.z);
        oval.rotation.y = ovSpot.yaw;
        const concMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0xc8c2b6, side: THREE.DoubleSide }));
        const ribbon = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(46, 46, 12, 20, 1, true, 0, Math.PI * 0.65)),
          concMat
        );
        ribbon.rotation.z = 0.42;
        ribbon.position.y = 8;
        oval.add(ribbon);
        this.freezeStatic(oval);
        this.group.add(oval);
      }
    } else if (id === 'spa') {
      // Eau Rouge / Raidillon hilltop Ardennes chalet & grandstand
      const spSpot = findClearSpot(0.14, 1, 64, 28);
      if (spSpot) {
        const chalet = new THREE.Group();
        chalet.position.set(spSpot.x, spSpot.y, spSpot.z);
        chalet.rotation.y = spSpot.yaw;
        const woodMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x7c5338 }));
        const roofMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x334155 }));
        const base = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(16, 10, 36)), woodMat);
        base.position.y = 5;
        const roof = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(22, 9, 4)), roofMat);
        roof.rotation.y = Math.PI * 0.25;
        roof.scale.set(0.65, 1, 1.35);
        roof.position.y = 14.2;
        chalet.add(base, roof);
        this.freezeStatic(chalet);
        this.group.add(chalet);
      }
    } else if (id === 'zandvoort') {
      // North Sea coastal ocean horizon + sculpted sand dunes
      const zSpot = findClearSpot(0.45, -1, 138, 62);
      if (zSpot) {
        const seaTex = this.trackTex(createWaterShimmerTexture('#1d6fa3', '#bae6fd', this.maxAniso));
        const sea = new THREE.Mesh(
          this.trackGeo(new THREE.PlaneGeometry(360, 220)),
          this.trackMat(new THREE.MeshBasicMaterial({ map: seaTex }))
        );
        sea.rotation.x = -Math.PI / 2;
        sea.position.set(zSpot.x, minSpineY - 2.4, zSpot.z);
        this.freezeStatic(sea);
        this.group.add(sea);
      }
    } else if (id === 'barcelona') {
      // Iconic Barcelona tall digital Scoreboard Tower
      const bSpot = findClearSpot(0.04, -1, 56, 22);
      if (bSpot) {
        const sc = new THREE.Group();
        sc.position.set(bSpot.x, bSpot.y, bSpot.z);
        sc.rotation.y = bSpot.yaw;
        const tower = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(6.5, 42, 6.5)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b }))
        );
        tower.position.y = 21;
        for (let k = 0; k < 5; k++) {
          const band = new THREE.Mesh(
            this.trackGeo(new THREE.BoxGeometry(6.9, 1.8, 6.9)),
            this.trackMat(new THREE.MeshBasicMaterial({ color: k % 2 === 0 ? 0xef4444 : 0xfbbf24 }))
          );
          band.position.y = 14 + k * 5.2;
          sc.add(band);
        }
        sc.add(tower);
        this.freezeStatic(sc);
        this.group.add(sc);
      }
    } else if (id === 'budapest') {
      // Red & white Hungaroring Race Control Tower & Paddock
      const hSpot = findClearSpot(0.06, 1, 74, 30);
      if (hSpot) {
        const hun = new THREE.Group();
        hun.position.set(hSpot.x, hSpot.y, hSpot.z);
        hun.rotation.y = hSpot.yaw;
        const body = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(14, 24, 14)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc }))
        );
        body.position.y = 12;
        const cap = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(16, 4, 16)),
          this.trackMat(new THREE.MeshBasicMaterial({ color: 0xdc2626 }))
        );
        cap.position.y = 25;
        hun.add(body, cap);
        this.freezeStatic(hun);
        this.group.add(hun);
      }
    } else if (id === 'interlagos') {
      // São Paulo urban skyline cluster behind the natural amphitheater bowl
      const spSpot = findClearSpot(0.58, 1, 158, 58);
      if (spSpot) {
        const sky = new THREE.Group();
        sky.position.set(spSpot.x, spSpot.y, spSpot.z);
        sky.rotation.y = spSpot.yaw;
        const sTex = this.trackTex(createCityArchitectureTexture('glass_tower', this.maxAniso, false));
        const mat = this.trackMat(new THREE.MeshLambertMaterial({ map: sTex, color: 0xd6d3d1 }));
        const specs = [[-32, -8, 16, 56, 14], [-10, 4, 18, 72, 16], [14, -10, 15, 48, 15], [34, 6, 18, 64, 16]];
        for (const [ox, oz, w, h, d] of specs) {
          const b = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(w, h, d)), mat);
          b.position.set(ox, h * 0.5, oz);
          sky.add(b);
        }
        this.freezeStatic(sky);
        this.group.add(sky);
      }
    } else if (id === 'lusail') {
      // Lusail sweeping illuminated desert paddock canopy & night control tower
      const lSpot = findClearSpot(0.32, 1, 112, 42);
      if (lSpot) {
        const lu = new THREE.Group();
        lu.position.set(lSpot.x, lSpot.y, lSpot.z);
        lu.rotation.y = lSpot.yaw;
        const arch = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(14, 16, 68, 12, 1, false, 0, Math.PI)),
          this.trackMat(new THREE.MeshLambertMaterial({ color: 0xf8fafc, side: THREE.DoubleSide }))
        );
        arch.rotation.x = Math.PI / 2;
        arch.position.y = 14;
        const glowTower = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(4.5, 6.2, 42, 10)),
          this.trackMat(new THREE.MeshBasicMaterial({ color: 0xfbbf24 }))
        );
        glowTower.position.set(0, 21, 0);
        lu.add(arch, glowTower);
        this.freezeStatic(lu);
        this.group.add(lu);
      }
    } else if (id === 'melbourne' || id === 'montreal') {
      // Albert Park Lake / Île Notre-Dame rowing basin cleanly lowered below track plane (zero road crossing!)
      const wSpot = findClearSpot(0.55, 1, 210, 150);
      if (wSpot) {
        const lakeTex = this.trackTex(
          createWaterShimmerTexture(id === 'melbourne' ? '#227c9d' : '#256991', '#93c5fd', this.maxAniso)
        );
        const lake = new THREE.Mesh(
          this.trackGeo(new THREE.CircleGeometry(145, 24)),
          this.trackMat(new THREE.MeshBasicMaterial({ map: lakeTex }))
        );
        lake.rotation.x = -Math.PI / 2;
        lake.position.set(wSpot.x, minSpineY - 2.6, wSpot.z);
        this.freezeStatic(lake);
        this.group.add(lake);
      }
      if (id === 'melbourne') {
        const skySpot = findClearSpot(0.52, 1, 280, 55);
        if (skySpot) {
          const sky = new THREE.Group();
          sky.position.set(skySpot.x, skySpot.y, skySpot.z);
          sky.rotation.y = skySpot.yaw;
          const mTex = this.trackTex(createCityArchitectureTexture('glass_tower', this.maxAniso, false));
          const mat = this.trackMat(new THREE.MeshLambertMaterial({ map: mTex, color: 0xcbd5e1 }));
          for (const [ox, h] of [[-30, 58], [-8, 84], [14, 68], [36, 52]]) {
            const b = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(16, h, 16)), mat);
            b.position.set(ox, h * 0.5, 0);
            sky.add(b);
          }
          this.freezeStatic(sky);
          this.group.add(sky);
        }
      } else {
        // Montreal iconic Biosphère open silver geodesic dome
        const bioSpot = findClearSpot(0.42, 1, 138, 38);
        if (bioSpot) {
          const bio = new THREE.Group();
          bio.position.set(bioSpot.x, bioSpot.y, bioSpot.z);
          const plinth = new THREE.Mesh(
            this.trackGeo(new THREE.CylinderGeometry(28, 30, 5, 16)),
            this.trackMat(new THREE.MeshLambertMaterial({ color: 0x94a3b8 }))
          );
          plinth.position.y = 2.5;
          const dome = new THREE.Mesh(
            this.trackGeo(new THREE.IcosahedronGeometry(26, 2)),
            this.trackMat(new THREE.MeshBasicMaterial({ color: 0xe2e8f0, wireframe: true }))
          );
          dome.position.y = 22;
          bio.add(plinth, dome);
          this.freezeStatic(bio);
          this.group.add(bio);
        }
      }
    }

    // Distant clean steel sponsor arch bridge mid-lap (piers safely outside barriers!)
    if (id !== 'monaco') {
      const ah = this.getHalfWidthAt(0.26);
      this.sampleAt(0.26, s);
      const spArch = new THREE.Group();
      spArch.position.set(s.px, s.py, s.pz);
      spArch.rotation.y = s.yaw;
      const archSpan = ah * 2 + 12;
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

  private buildDrsMarshalAndSkidmarks(s: FrenetSample): void {
    const zones = this.data.drsZones ?? [];
    const otDetT = this.data.overtakeDetectionT ?? zones[0]?.detectionT;
    const otActT = this.data.overtakeActivationT;
    const postMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x1e293b }));
    const signGeo = this.trackGeo(new THREE.PlaneGeometry(1.9, 1.35));
    const postGeo = this.trackGeo(new THREE.BoxGeometry(0.14, 1.85, 0.14));

    const pitSide: -1 | 1 = this.data.pitLane.side === 'right' ? 1 : -1;
    const smSide: -1 | 1 = pitSide === 1 ? -1 : 1;

    const placeLineAndBoard = (
      t: number,
      lineColor: number,
      lineDepth: number,
      lineY: number,
      boardMat: THREE.MeshBasicMaterial,
      side: -1 | 1,
    ) => {
      this.sampleAt(t, s);
      const halfW = this.getHalfWidthAt(t);
      const lineMat = this.trackMat(new THREE.MeshBasicMaterial({ color: lineColor }));
      const line = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(halfW * 2 - 0.8, 0.02, lineDepth)), lineMat);
      line.position.set(s.px, s.py + lineY, s.pz);
      line.rotation.set(s.pitch, s.yaw, s.bankRad, 'YXZ');
      this.freezeStatic(line);
      this.group.add(line);

      const boardOff = Math.min(halfW + 2.4, this.getBarrierHalfWidthAt(t, side) - 0.35);
      const bx = s.px + s.rx * side * boardOff;
      const bz = s.pz + s.rz * side * boardOff;
      const by = s.py + Math.sin(s.bankRad) * side * boardOff;
      const grp = new THREE.Group();
      grp.position.set(bx, by, bz);
      grp.rotation.y = s.yaw;
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.y = 0.92;
      const boardFront = new THREE.Mesh(signGeo, boardMat);
      boardFront.position.set(0, 1.85, 0.09);
      const boardBack = new THREE.Mesh(signGeo, boardMat);
      boardBack.position.set(0, 1.85, -0.09);
      boardBack.rotation.y = Math.PI;
      grp.add(post, boardFront, boardBack);
      this.freezeStatic(grp);
      this.group.add(grp);
    };

    // 2026 FIA Overtake Mode Detection (OT D) & Activation (OT A) lines + boards on pit side (present even at Monaco!)
    if (otDetT !== undefined) {
      const otDetTex = this.trackTex(createSignTexture('OT D', '#15803d', '#bbf7d0', '#ffffff', this.maxAniso));
      const otDetMat = this.trackMat(new THREE.MeshBasicMaterial({ map: otDetTex }));
      placeLineAndBoard(otDetT, 0x16a34a, 0.34, 0.036, otDetMat, pitSide);
    }
    if (otActT !== undefined && (otDetT === undefined || Math.abs(deltaT(otDetT, otActT)) > 0.001)) {
      const otActTex = this.trackTex(createSignTexture('OT A', '#16a34a', '#dcfce7', '#ffffff', this.maxAniso));
      const otActMat = this.trackMat(new THREE.MeshBasicMaterial({ map: otActTex }));
      placeLineAndBoard(otActT, 0x22c55e, 0.38, 0.037, otActMat, pitSide);
    }

    // 2026 FIA Straight Mode: RED Normal-Grip SM line/board + BLUE Low-Grip SM LG line/board on non-pit side
    if (zones.length > 0) {
      const smTex = this.trackTex(createSignTexture('SM', '#dc2626', '#fecaca', '#ffffff', this.maxAniso));
      const smMat = this.trackMat(new THREE.MeshBasicMaterial({ map: smTex }));
      const smLgTex = this.trackTex(createSignTexture('SM LG', '#2563eb', '#bfdbfe', '#ffffff', this.maxAniso));
      const smLgMat = this.trackMat(new THREE.MeshBasicMaterial({ map: smLgTex }));

      for (const z of zones) {
        placeLineAndBoard(z.startT, 0xef4444, 0.42, 0.038, smMat, smSide);
        if (typeof z.lowGripStartT === 'number' && Math.abs(deltaT(z.startT, z.lowGripStartT)) > 0.0005) {
          placeLineAndBoard(z.lowGripStartT, 0x3b82f6, 0.36, 0.035, smLgMat, smSide);
        }
      }
    }

    // 8 trackside FIA Digital Marshal Light Panels (shared material -> O(1) flag updates)
    const panelCount = 8;
    const housingGeo = this.trackGeo(new THREE.BoxGeometry(1.45, 0.95, 0.22));
    const housingMat = this.trackMat(new THREE.MeshLambertMaterial({ color: 0x0f172a }));
    const ledGeo = this.trackGeo(new THREE.BoxGeometry(1.24, 0.74, 0.26));
    this.marshalPanelMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0x1e293b }));
    const housingInst = new THREE.InstancedMesh(housingGeo, housingMat, panelCount);
    const ledInst = new THREE.InstancedMesh(ledGeo, this.marshalPanelMat, panelCount);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < panelCount; i++) {
      const mt = wrapT((i + 0.5) / panelCount);
      this.sampleAt(mt, s);
      const side: -1 | 1 = i % 2 === 0 ? -1 : 1;
      const off = this.getBarrierHalfWidthAt(mt, side) + 0.35;
      dummy.position.set(
        s.px + s.rx * side * off,
        s.py + Math.sin(s.bankRad) * side * off + 2.35,
        s.pz + s.rz * side * off
      );
      dummy.rotation.set(0, s.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      housingInst.setMatrixAt(i, dummy.matrix);
      ledInst.setMatrixAt(i, dummy.matrix);
    }
    housingInst.instanceMatrix.needsUpdate = true;
    ledInst.instanceMatrix.needsUpdate = true;
    housingInst.frustumCulled = false;
    ledInst.frustumCulled = false;
    this.freezeStatic(housingInst);
    this.freezeStatic(ledInst);
    this.group.add(housingInst, ledInst);

    // Pre-allocated ring-buffered dynamic tyre skidmark mesh (180 quads, 1 draw call)
    for (let i = 0; i < this.skidMaxQuads * 4; i++) {
      this.skidPos[i * 3 + 1] = -999;
    }
    const skidIdx = new Uint16Array(this.skidMaxQuads * 6);
    for (let q = 0; q < this.skidMaxQuads; q++) {
      const vb = q * 4;
      const ib = q * 6;
      skidIdx[ib + 0] = vb;
      skidIdx[ib + 1] = vb + 1;
      skidIdx[ib + 2] = vb + 2;
      skidIdx[ib + 3] = vb + 1;
      skidIdx[ib + 4] = vb + 3;
      skidIdx[ib + 5] = vb + 2;
    }
    const sg = this.trackGeo(new THREE.BufferGeometry());
    const posAttr = new THREE.BufferAttribute(this.skidPos, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    sg.setAttribute('position', posAttr);
    sg.setIndex(new THREE.BufferAttribute(skidIdx, 1));
    this.skidGeo = sg;
    const skidMat = this.trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x181b20,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    const skidMesh = new THREE.Mesh(sg, skidMat);
    skidMesh.frustumCulled = false;
    this.group.add(skidMesh);
  }

  public dispose(): void {
    for (const g of this.createdGeos) g.dispose();
    for (const m of this.createdMats) m.dispose();
    for (const t of this.createdTex) t.dispose();
  }
}

/* ==================== PROCEDURAL 256×256 TEXTURES (CREATED ONCE AT LOAD) ==================== */

function createSkyCloudTexture(top: string, mid: string, horiz: string, mode: TimeOfDay): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0.0, top);
  grad.addColorStop(0.28, mid);
  grad.addColorStop(0.50, horiz);
  grad.addColorStop(1.0, horiz);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Silky feathered radial-gradient cloud puff (zero hard edges!)
  const drawSoftCloud = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    r: number,
    g: number,
    b: number,
    alpha: number
  ) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / Math.max(1, rx));
    const rg = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    rg.addColorStop(0.0, `rgba(${r}, ${g}, ${b}, ${alpha})`);
    rg.addColorStop(0.42, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.48).toFixed(3)})`);
    rg.addColorStop(0.75, `rgba(${r}, ${g}, ${b}, ${(alpha * 0.14).toFixed(3)})`);
    rg.addColorStop(1.0, `rgba(${r}, ${g}, ${b}, 0)`);
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  if (mode === 'SUNSET') {
    // Low golden-apricot horizon solar glow
    const sunGrad = ctx.createRadialGradient(660, 228, 0, 660, 228, 250);
    sunGrad.addColorStop(0.0, 'rgba(255, 232, 186, 0.72)');
    sunGrad.addColorStop(0.22, 'rgba(255, 194, 128, 0.40)');
    sunGrad.addColorStop(0.55, 'rgba(244, 146, 108, 0.16)');
    sunGrad.addColorStop(1.0, 'rgba(244, 146, 108, 0)');
    ctx.fillStyle = sunGrad;
    ctx.fillRect(0, 0, W, 360);

    // Stretched golden-hour stratocumulus / cirrus wisps: dusky lavender-plum top + warm peach-gold underlit edge
    const wisps: Array<[number, number, number, number]> = [
      [110, 178, 125, 16], [285, 148, 165, 20], [470, 192, 138, 15],
      [635, 162, 175, 18], [820, 184, 148, 17], [960, 154, 118, 13],
      [195, 208, 112, 12], [540, 126, 132, 14], [740, 212, 120, 12],
      [380, 116, 105, 11], [895, 134, 108, 12], [58, 140, 96, 11],
    ];
    for (const [cx, cy, rx, ry] of wisps) {
      // Dusky plum-lavender upper cloud shadow
      drawSoftCloud(cx - 8, cy - 3, rx * 1.05, ry * 1.08, 96, 70, 112, 0.22);
      // Warm coral / peach-gold underlit rim
      drawSoftCloud(cx + 10, cy + ry * 0.42, rx * 0.92, ry * 0.68, 255, 182, 124, 0.28);
      drawSoftCloud(cx + 22, cy + ry * 0.55, rx * 0.62, ry * 0.48, 246, 148, 114, 0.22);
    }
  } else if (mode === 'NOON') {
    // Soft wide atmospheric solar glow (zero hard circular edge!)
    const sunGrad = ctx.createRadialGradient(680, 136, 0, 680, 136, 240);
    sunGrad.addColorStop(0.0, 'rgba(255, 252, 238, 0.52)');
    sunGrad.addColorStop(0.30, 'rgba(255, 246, 218, 0.20)');
    sunGrad.addColorStop(0.68, 'rgba(255, 244, 215, 0.05)');
    sunGrad.addColorStop(1.0, 'rgba(255, 244, 215, 0)');
    ctx.fillStyle = sunGrad;
    ctx.fillRect(0, 0, W, 380);

    // Soft feathered cumulus puffs (cool underside + warm-white sunlit crown)
    const clouds: Array<[number, number, number, number]> = [
      [148, 188, 96, 24], [364, 164, 124, 28], [592, 204, 104, 24],
      [856, 174, 132, 28], [64, 224, 78, 18], [488, 220, 88, 20],
      [252, 142, 72, 18], [760, 218, 86, 18],
    ];
    for (const [cx, cy, rx, ry] of clouds) {
      drawSoftCloud(cx + 6, cy + 8, rx * 0.98, ry * 0.85, 188, 208, 232, 0.28);
      drawSoftCloud(cx, cy, rx * 0.95, ry * 0.92, 255, 255, 255, 0.50);
      drawSoftCloud(cx - rx * 0.20, cy - ry * 0.22, rx * 0.56, ry * 0.72, 255, 255, 252, 0.60);
      drawSoftCloud(cx + rx * 0.24, cy - ry * 0.14, rx * 0.44, ry * 0.60, 255, 255, 252, 0.48);
    }
  } else {
    // Faint soft horizon luminance + crisp subtle starlight dots on night circuits
    const hGlow = ctx.createLinearGradient(0, H * 0.36, 0, H * 0.56);
    hGlow.addColorStop(0.0, 'rgba(36, 52, 77, 0)');
    hGlow.addColorStop(0.6, 'rgba(56, 78, 112, 0.22)');
    hGlow.addColorStop(1.0, 'rgba(36, 52, 77, 0)');
    ctx.fillStyle = hGlow;
    ctx.fillRect(0, H * 0.36, W, H * 0.20);
    let seed = 777;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
    for (let i = 0; i < 84; i++) {
      seed = (seed * 16807) % 2147483647; const x = seed % W;
      seed = (seed * 16807) % 2147483647; const y = seed % 192;
      ctx.fillRect(x, y, 1.5, 1.5);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

function createKerbTexture(c1: string, c2: string, aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  // Alternating concrete kerb segments with crisp painted edges + rubber tyre scuffs
  ctx.fillStyle = c1;
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = c2;
  ctx.fillRect(0, 64, 64, 64);
  // Subtle concrete joint seams & bevel ridge highlight
  ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
  ctx.fillRect(0, 0, 64, 2);
  ctx.fillRect(0, 63, 64, 2);
  ctx.fillRect(0, 126, 64, 2);
  // Slight ridge highlight along center crest (u=0.5)
  const ridge = ctx.createLinearGradient(0, 0, 64, 0);
  ridge.addColorStop(0.0, 'rgba(0,0,0,0.16)');
  ridge.addColorStop(0.45, 'rgba(255,255,255,0.14)');
  ridge.addColorStop(0.55, 'rgba(255,255,255,0.08)');
  ridge.addColorStop(1.0, 'rgba(0,0,0,0.22)');
  ctx.fillStyle = ridge;
  ctx.fillRect(0, 0, 64, 128);
  // Light dark rubber scuffing on inside half
  ctx.fillStyle = 'rgba(15, 18, 24, 0.14)';
  ctx.fillRect(4, 10, 16, 44);
  ctx.fillRect(6, 72, 14, 46);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createPitBoxMarkingTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 256);
  // Subtle dark rubber stop marks
  ctx.fillStyle = 'rgba(15, 18, 24, 0.36)';
  ctx.fillRect(14, 24, 24, 208);
  ctx.fillRect(90, 24, 24, 208);
  // Crisp yellow FIA pit-box bracket lines + white front tyre stop line
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 8;
  ctx.strokeRect(8, 12, 112, 232);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(12, 54, 104, 10);
  // Painted red/white 'STOP' chevron bars
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(36, 12, 56, 12);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createAsphaltTexture(baseHex: string, aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 512, 256);

  // Silky smooth longitudinal matte crown tone (ZERO polka-dot aggregate shimmer!)
  const baseGrad = ctx.createLinearGradient(0, 0, 512, 0);
  baseGrad.addColorStop(0.0, 'rgba(0,0,0,0.06)');
  baseGrad.addColorStop(0.14, 'rgba(255,255,255,0.03)');
  baseGrad.addColorStop(0.50, 'rgba(255,255,255,0.015)');
  baseGrad.addColorStop(0.86, 'rgba(255,255,255,0.03)');
  baseGrad.addColorStop(1.0, 'rgba(0,0,0,0.06)');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, 512, 256);

  // Whisper-soft natural rubbered wheel-track darkening (NOT harsh stripes!)
  for (const gx of [176, 336]) {
    const gr = ctx.createLinearGradient(gx - 68, 0, gx + 68, 0);
    gr.addColorStop(0.0, 'rgba(15,18,24,0.00)');
    gr.addColorStop(0.5, 'rgba(15,18,24,0.095)');
    gr.addColorStop(1.0, 'rgba(15,18,24,0.00)');
    ctx.fillStyle = gr;
    ctx.fillRect(gx - 68, 0, 136, 256);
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
  // Calm matte turf — ultra-subtle low-frequency gradient bands (zero Moiré/strobing!)
  ctx.fillStyle = c1;
  ctx.fillRect(0, 0, 256, 256);
  const g = ctx.createLinearGradient(0, 0, 256, 0);
  g.addColorStop(0.0, c1);
  g.addColorStop(0.5, c2);
  g.addColorStop(1.0, c1);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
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
    // Sleek modern glass skyscraper curtain-wall with varied lit offices / casino lights
    ctx.fillStyle = isNight ? '#152033' : '#d5e0ec';
    ctx.fillRect(0, 0, 256, 256);
    for (let row = 0; row < 8; row++) {
      const y = 6 + row * 31;
      for (let col = 0; col < 8; col++) {
        const x = 5 + col * 31;
        const hash = (row * 17 + col * 31) % 15;
        if (isNight) {
          ctx.fillStyle =
            hash < 2 ? '#fde68a'
              : hash < 4 ? '#fbbf24'
                : hash === 4 ? '#e2e8f0'
                  : hash === 5 ? '#7dd3fc'
                    : hash === 6 ? '#f472b6'
                      : hash < 10 ? '#273549'
                        : '#0f172a';
        } else {
          ctx.fillStyle = hash < 4 ? '#475569' : hash < 9 ? '#334155' : '#64748b';
        }
        ctx.fillRect(x, y, 25, 22);
        if (!isNight) {
          ctx.fillStyle = 'rgba(186, 230, 253, 0.32)';
          ctx.fillRect(x, y, 25, 7);
        }
      }
    }
    if (isNight) {
      // Subtle horizontal floor cornice LED accent strips
      ctx.fillStyle = 'rgba(251, 191, 36, 0.25)';
      ctx.fillRect(0, 2, 256, 3);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.fillRect(0, 126, 256, 3);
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

function clampFrac(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function createPitHoloChevronTexture(dir: 'left' | 'right', aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 160;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 160);
  // Subtle glowing holographic frame border
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, 240, 144);
  // Crisp F1 25-style triple chevron turn-in arrows (tinted dynamically by material color: Cyan -> Purple -> Green!)
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < 3; i++) {
    const ox = 24 + i * 70;
    ctx.beginPath();
    if (dir === 'right') {
      ctx.moveTo(ox, 28);
      ctx.lineTo(ox + 28, 28);
      ctx.lineTo(ox + 60, 80);
      ctx.lineTo(ox + 28, 132);
      ctx.lineTo(ox, 132);
      ctx.lineTo(ox + 32, 80);
    } else {
      ctx.moveTo(ox + 60, 28);
      ctx.lineTo(ox + 32, 28);
      ctx.lineTo(ox, 80);
      ctx.lineTo(ox + 32, 132);
      ctx.lineTo(ox + 60, 132);
      ctx.lineTo(ox + 28, 80);
    }
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createVegasSphereTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  // Deep midnight indigo base of the MSG Sphere Exosphere
  const base = ctx.createLinearGradient(0, 0, 0, 256);
  base.addColorStop(0.0, '#0c102d');
  base.addColorStop(0.45, '#11163b');
  base.addColorStop(0.85, '#0b122c');
  base.addColorStop(1.0, '#060916');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 512, 256);

  // Seamless wrapping aurora / cosmic F1 Exosphere nebula waves
  const blobs = [
    { x: 96, y: 112, r: 95, c0: 'rgba(34, 211, 238, 0.88)', c1: 'rgba(34, 211, 238, 0)' },
    { x: 224, y: 128, r: 108, c0: 'rgba(236, 72, 153, 0.85)', c1: 'rgba(236, 72, 153, 0)' },
    { x: 356, y: 102, r: 96, c0: 'rgba(124, 58, 237, 0.88)', c1: 'rgba(124, 58, 237, 0)' },
    { x: 468, y: 132, r: 88, c0: 'rgba(245, 158, 11, 0.82)', c1: 'rgba(245, 158, 11, 0)' },
    { x: 16, y: 132, r: 82, c0: 'rgba(245, 158, 11, 0.65)', c1: 'rgba(245, 158, 11, 0)' },
    { x: 280, y: 180, r: 78, c0: 'rgba(56, 189, 248, 0.68)', c1: 'rgba(56, 189, 248, 0)' },
  ];
  for (const b of blobs) {
    const g = ctx.createRadialGradient(b.x, b.y, 4, b.x, b.y, b.r);
    g.addColorStop(0, b.c0);
    g.addColorStop(1, b.c1);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 256);
  }

  // Flowing glowing equatorial ribbons wrapping seamlessly
  for (let band = 0; band < 3; band++) {
    ctx.beginPath();
    const baseY = 82 + band * 40;
    for (let x = 0; x <= 512; x += 8) {
      const yy = baseY + Math.sin((x / 512) * Math.PI * 4 + band * 1.9) * 18;
      if (x === 0) ctx.moveTo(x, yy);
      else ctx.lineTo(x, yy);
    }
    ctx.strokeStyle = band === 0 ? 'rgba(103, 232, 249, 0.65)' : band === 1 ? 'rgba(244, 114, 182, 0.62)' : 'rgba(251, 191, 36, 0.55)';
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  // Subtle dark geodesic rib seams
  ctx.strokeStyle = 'rgba(6, 9, 22, 0.34)';
  ctx.lineWidth = 1;
  for (let x = 0; x < 512; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 256);
    ctx.stroke();
  }
  for (let y = 24; y < 256; y += 28) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }

  // Micro LED-puck dot grid for unmistakable Exosphere texture
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  for (let y = 6; y < 256; y += 8) {
    const off = (y / 8) % 2 === 0 ? 0 : 4;
    for (let x = off; x < 512; x += 8) {
      ctx.fillRect(x, y, 2, 2);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createYasGridshellTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 256, 256);
  grad.addColorStop(0.0, '#1e3a8a');
  grad.addColorStop(0.5, '#0284c7');
  grad.addColorStop(1.0, '#6d28d9');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Translucent diamond-lattice white/cyan LED canopy mesh
  ctx.strokeStyle = 'rgba(224, 242, 254, 0.72)';
  ctx.lineWidth = 2.5;
  for (let i = -256; i <= 512; i += 24) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 256, 256);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i, 256);
    ctx.lineTo(i + 256, 0);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  for (let y = 12; y < 256; y += 24) {
    for (let x = 12; x < 256; x += 24) {
      ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createFlameTowerTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, '#0c4a6e');
  grad.addColorStop(0.55, '#075985');
  grad.addColorStop(1.0, '#0f172a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Flowing amber/orange/gold LED flame ribbons
  const flameGrad = ctx.createLinearGradient(0, 256, 0, 12);
  flameGrad.addColorStop(0.0, 'rgba(234, 88, 12, 0.85)');
  flameGrad.addColorStop(0.45, 'rgba(249, 115, 22, 0.72)');
  flameGrad.addColorStop(0.85, 'rgba(253, 224, 71, 0.55)');
  flameGrad.addColorStop(1.0, 'rgba(253, 224, 71, 0.05)');
  ctx.fillStyle = flameGrad;
  for (let i = 0; i < 4; i++) {
    const cx = 32 + i * 64;
    ctx.beginPath();
    ctx.moveTo(cx - 22, 256);
    ctx.quadraticCurveTo(cx - 10, 140, cx + (i % 2 === 0 ? 12 : -10), 18);
    ctx.quadraticCurveTo(cx + 18, 136, cx + 22, 256);
    ctx.closePath();
    ctx.fill();
  }
  // Vertical glass curtain-wall mullions
  ctx.fillStyle = 'rgba(15, 23, 42, 0.42)';
  for (let x = 0; x < 256; x += 16) ctx.fillRect(x, 0, 2, 256);
  for (let y = 0; y < 256; y += 22) ctx.fillRect(0, y, 256, 1.5);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

function createWaterShimmerTexture(baseHex: string, shimmerHex: string, aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = shimmerHex;
  ctx.lineWidth = 2;
  for (let i = 0; i < 36; i++) {
    const x = (i * 53) % 256;
    const y = (i * 37) % 256;
    const w = 18 + (i % 5) * 9;
    ctx.globalAlpha = 0.08 + (i % 4) * 0.04;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y + Math.sin(i) * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 4);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  return tex;
}

