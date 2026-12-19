/**
 * FIA 2026-2027 Formula 1 Simulation — All 23 Official 2026 Calendar 3D Spline Circuits
 * Zero external dependencies. Safe for both browser ES modules and Node.js.
 *
 * Geometry source: 1:1 real-world GPS centerlines from MIT-licensed bacinger/f1-circuits GeoJSON.
 *   (sg-2008 reversed to real CCW Marina Bay direction; mc-1929 rotated so index 0 sits at S/F Blvd Albert 1er.)
 *
 * Coordinate Convention (matching ARCHITECTURE.md):
 *   - Arc-length s in [0, track.length)
 *   - Lateral offset d: d < 0 LEFT, d > 0 RIGHT
 *   - Forward tangent T = (dx, 0, dz), unit length (+x = East, +z = North)
 *   - Right normal   R = (nx, 0, nz) = (dz, 0, -dx), unit length
 *   - curvature > 0 => RIGHT-hand turn (clockwise from +y above; CW total turn = +2π)
 *   - curvature < 0 => LEFT-hand turn  (counter-clockwise; CCW total turn = -2π)
 *   - banking   > 0 => left side higher, sloping down to right
 *   - slope = dy/ds => positive uphill, negative downhill
 */

import { TRACK_LIST } from './constants.js';

const MAX_CURVATURE = 0.111;       // rad/m (min radius >= 9.0 m)
const MAX_SLOPE = 0.20;            // 20% grade safety cap
const SAMPLE_SPACING_HINT = 3.0;   // meters between uniform samples (2.5m for tight street)
const TRACK_META = new Map(TRACK_LIST.map((t) => [t.id, t]));

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapS(s, length) {
  if (!Number.isFinite(s) || !Number.isFinite(length) || length <= 0) return 0;
  let w = s % length;
  if (w < 0) w += length;
  if (w >= length) w -= length;
  return w === 0 ? 0 : w;
}

function inWrappedRange(s, start, end) {
  return start <= end ? s >= start && s <= end : s >= start || s <= end;
}

function knotDist(a, b) {
  const az = a.length > 2 ? a[2] : 0;
  const bz = b.length > 2 ? b[2] : 0;
  return Math.max(Math.hypot(b[0] - a[0], b[1] - a[1], (bz - az) * 0.25), 1e-3);
}

/**
 * Closed Centripetal Catmull-Rom (alpha = 0.5, Barry-Goldman form) — prevents cusps/overshoots.
 * Accepts both [x, z] and [x, z, y] control points.
 */
function catmullRomCentripetal(p0, p1, p2, p3, u) {
  const t1 = Math.pow(knotDist(p0, p1), 0.5);
  const t2 = t1 + Math.pow(knotDist(p1, p2), 0.5);
  const t3 = t2 + Math.pow(knotDist(p2, p3), 0.5);
  const t = t1 + u * (t2 - t1);

  const d10 = Math.max(t1, 1e-6);
  const d21 = Math.max(t2 - t1, 1e-6);
  const d32 = Math.max(t3 - t2, 1e-6);
  const d20 = Math.max(t2, 1e-6);
  const d31 = Math.max(t3 - t1, 1e-6);

  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const v0 = c < p0.length ? p0[c] : 0;
    const v1 = c < p1.length ? p1[c] : 0;
    const v2 = c < p2.length ? p2[c] : 0;
    const v3 = c < p3.length ? p3[c] : 0;
    const a1 = ((t1 - t) * v0 + t * v1) / d10;
    const a2 = ((t2 - t) * v1 + (t - t1) * v2) / d21;
    const a3 = ((t3 - t) * v2 + (t - t2) * v3) / d32;
    const b1 = ((t2 - t) * a1 + t * a2) / d20;
    const b2 = ((t3 - t) * a2 + (t - t1) * a3) / d31;
    out[c] = ((t2 - t) * b1 + (t - t1) * b2) / d21;
  }
  return out;
}

function sampleClosedSpline(controlPoints) {
  const n = controlPoints.length;
  const dense = [];
  for (let i = 0; i < n; i++) {
    const p0 = controlPoints[(i - 1 + n) % n];
    const p1 = controlPoints[i];
    const p2 = controlPoints[(i + 1) % n];
    const p3 = controlPoints[(i + 2) % n];
    const segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const steps = Math.max(8, Math.min(80, Math.ceil(segLen / 3.5)));
    for (let j = 0; j < steps; j++) {
      const pt = catmullRomCentripetal(p0, p1, p2, p3, j / steps);
      dense.push({ x: pt[0], z: pt[1], y: pt[2] });
    }
  }
  return dense;
}

function smoothClosedPoints(pts, passes, weightXZ, weightY) {
  if (passes <= 0) return;
  const n = pts.length;
  const tx = new Float64Array(n);
  const tz = new Float64Array(n);
  const ty = new Float64Array(n);
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < n; i++) {
      const a = pts[(i - 1 + n) % n];
      const c = pts[i];
      const b = pts[(i + 1) % n];
      tx[i] = c.x + (0.5 * (a.x + b.x) - c.x) * weightXZ;
      tz[i] = c.z + (0.5 * (a.z + b.z) - c.z) * weightXZ;
      ty[i] = c.y + (0.5 * (a.y + b.y) - c.y) * weightY;
    }
    for (let i = 0; i < n; i++) {
      pts[i].x = tx[i];
      pts[i].z = tz[i];
      pts[i].y = ty[i];
    }
  }
}

function computeClosedArcLengths(pts) {
  const n = pts.length;
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    cum[i + 1] = cum[i] + Math.hypot(b.x - a.x, b.z - a.z);
  }
  return cum;
}

function resampleClosedUniform(pts, spacingHint) {
  const cum = computeClosedArcLengths(pts);
  const totalLen = cum[pts.length];
  const n = pts.length;
  const count = Math.max(60, Math.round(totalLen / spacingHint));
  const ds = totalLen / count;
  const out = new Array(count);
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const targetS = i * ds;
    while (seg < n - 1 && cum[seg + 1] < targetS) seg++;
    const s0 = cum[seg];
    const t = clamp((targetS - s0) / Math.max(cum[seg + 1] - s0, 1e-9), 0, 1);
    const a = pts[seg];
    const b = pts[(seg + 1) % n];
    out[i] = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, y: a.y + (b.y - a.y) * t };
  }
  return { points: out, length: totalLen, sampleSpacing: ds };
}

function smoothClosedArray(arr, passes) {
  const n = arr.length;
  const tmp = new Float64Array(n);
  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < n; i++) {
      tmp[i] = 0.25 * arr[(i - 1 + n) % n] + 0.5 * arr[i] + 0.25 * arr[(i + 1) % n];
    }
    for (let i = 0; i < n; i++) arr[i] = tmp[i];
  }
}

/**
 * Periodic cosine-eased elevation profile interpolation across arc-length fractions [0, 1).
 * C1 smooth, bounded strictly within knot min/max (zero overshoot across Suzuka bridge / Eau Rouge).
 */
function applyElevationProfile(points, profile) {
  if (!profile || profile.length === 0) return;
  const N = points.length;
  const knots = profile.slice().sort((a, b) => a[0] - b[0]);
  const m = knots.length;
  for (let i = 0; i < N; i++) {
    const f = i / N;
    let k0 = knots[m - 1];
    let k1 = knots[0];
    let f0 = k0[0] - 1;
    let f1 = k1[0];
    if (f > knots[m - 1][0]) {
      f0 = k0[0];
      f1 = k1[0] + 1;
    } else {
      for (let j = 0; j < m - 1; j++) {
        if (f >= knots[j][0] && f <= knots[j + 1][0]) {
          k0 = knots[j];
          k1 = knots[j + 1];
          f0 = k0[0];
          f1 = k1[0];
          break;
        }
      }
    }
    const span = Math.max(f1 - f0, 1e-6);
    const u = clamp((f - f0) / span, 0, 1);
    const mu = 0.5 * (1 - Math.cos(u * Math.PI));
    points[i].y = k0[1] + (k1[1] - k0[1]) * mu;
  }
}

/**
 * Compile declarative circuit definition into uniformly resampled 3D spline track.
 */
function compileTrack(def) {
  const isStreet = Boolean(def.isStreet);
  const dense = sampleClosedSpline(def.controlPoints);
  smoothClosedPoints(
    dense,
    def.smoothPasses ?? 1,
    def.smoothWeightXZ ?? 0.16,
    def.smoothWeightY ?? 0.25
  );

  // Uniform XZ scale to match FIA target lap length while keeping elevation y in real meters
  const rawLen = computeClosedArcLengths(dense)[dense.length];
  const scaleXZ = def.targetLengthM / Math.max(rawLen, 1);
  for (let i = 0; i < dense.length; i++) {
    dense[i].x *= scaleXZ;
    dense[i].z *= scaleXZ;
  }

  // Keep index 0 strictly at the real GPS Start/Finish line (avoid jumping across nearby figure-8 / parallel straights)
  const yStart = dense[0].y;
  for (let i = 0; i < dense.length; i++) dense[i].y -= yStart;

  const spacingHint = def.sampleSpacingHint ?? (isStreet ? 2.5 : SAMPLE_SPACING_HINT);
  const { points } = resampleClosedUniform(dense, spacingHint);
  const N = points.length;

  // Very light post-smooth to avoid rounding sharp GPS hairpins/chicanes
  smoothClosedPoints(
    points,
    def.postSmoothPasses ?? 1,
    def.postSmoothWeightXZ ?? 0.10,
    def.postSmoothWeightY ?? 0.18
  );

  if (def.elevationProfile) {
    applyElevationProfile(points, def.elevationProfile);
  }

  const finalLen = computeClosedArcLengths(points)[N];
  const ds = finalLen / N;
  const y0 = points[0].y;
  for (let i = 0; i < N; i++) points[i].y -= y0;

  // Compute unit forward tangent (dx, dz), exact right normal (nx, nz) = (dz, -dx), curvature, slope
  const dxArr = new Float64Array(N);
  const dzArr = new Float64Array(N);
  const nxArr = new Float64Array(N);
  const nzArr = new Float64Array(N);
  const curvArr = new Float64Array(N);
  const slopeArr = new Float64Array(N);

  for (let i = 0; i < N; i++) {
    const prev = points[(i - 1 + N) % N];
    const next = points[(i + 1) % N];
    let tx = next.x - prev.x;
    let tz = next.z - prev.z;
    const len = Math.hypot(tx, tz);
    if (len > 1e-9) { tx /= len; tz /= len; } else { tx = 0; tz = 1; }
    dxArr[i] = tx;
    dzArr[i] = tz;
    nxArr[i] = tz;
    nzArr[i] = -tx;
  }

  const twoDs = Math.max(2 * ds, 1e-6);
  for (let i = 0; i < N; i++) {
    const iP = (i - 1 + N) % N;
    const iN = (i + 1) % N;
    const ddx = (dxArr[iN] - dxArr[iP]) / twoDs;
    const ddz = (dzArr[iN] - dzArr[iP]) / twoDs;
    curvArr[i] = ddx * nxArr[i] + ddz * nzArr[i];
    slopeArr[i] = (points[iN].y - points[iP].y) / twoDs;
  }

  smoothClosedArray(curvArr, def.curvSmoothPasses ?? 1);
  smoothClosedArray(slopeArr, 3);
  const maxCurv = def.maxCurvature ?? (isStreet ? MAX_CURVATURE : 0.108);
  for (let i = 0; i < N; i++) {
    curvArr[i] = clamp(curvArr[i], -maxCurv, maxCurv);
    slopeArr[i] = clamp(slopeArr[i], -MAX_SLOPE, MAX_SLOPE);
  }

  // Straight Mode / Active Aero Zones (empty [] for Monaco!)
  const activeAeroZones = (def.aeroZones ?? []).map((z) => ({
    id: z.id,
    startS: wrapS(z.startFrac * finalLen, finalLen),
    endS: wrapS(z.endFrac * finalLen, finalLen),
    isAccelZone: z.isAccelZone !== false,
  }));
  const overtakeZoneId = def.overtakeAeroZoneId ?? activeAeroZones[0]?.id ?? null;
  const overtakeDetectionS = wrapS((def.overtakeDetectionFrac ?? 0.92) * finalLen, finalLen);

  // Pit lane side derived from real circuit geography ('LEFT' or 'RIGHT')
  const pitSide = def.pitSide === 'LEFT' ? 'LEFT' : 'RIGHT';
  const pitSpeedLimitKmh = TRACK_META.get(def.id)?.pitSpeedLimitKmh ?? 80;
  const pitLane = {
    side: pitSide,
    speedLimitKmh: pitSpeedLimitKmh,
    speedLimitMs: pitSpeedLimitKmh / 3.6,
    offsetD: def.pitOffsetD ?? (def.roadWidth * 0.5 + 4.8),
    width: def.pitWidth ?? (isStreet ? 4.0 : 4.4),
    entryS: wrapS((def.pitEntryFrac ?? 0.930) * finalLen, finalLen),
    boxStartS: wrapS((def.pitBoxStartFrac ?? 0.968) * finalLen, finalLen),
    boxEndS: wrapS((def.pitBoxEndFrac ?? 0.036) * finalLen, finalLen),
    exitS: wrapS((def.pitExitFrac ?? 0.078) * finalLen, finalLen),
  };

  const toSRanges = (list) => (list ?? []).map((r) => [wrapS(r[0] * finalLen, finalLen), wrapS(r[1] * finalLen, finalLen)]);
  const tunnelRanges = toSRanges(def.tunnels);
  const gsLeftRanges = toSRanges(def.grandstandsLeft ?? [[0.955, 0.055]]);
  const gsRightRanges = toSRanges(def.grandstandsRight ?? [[0.962, 0.048]]);
  const tarmacRunoffRanges = toSRanges(def.tarmacRunoffs);
  const gravelTrapRanges = (def.gravelTraps ?? []).map((r) => ({
    startS: wrapS(r[0] * finalLen, finalLen),
    endS: wrapS(r[1] * finalLen, finalLen),
    side: r[2] ?? 'OUTSIDE',
  }));
  const bankRanges = (def.bankZones ?? []).map((r) => ({
    startS: wrapS(r[0] * finalLen, finalLen),
    endS: wrapS(r[1] * finalLen, finalLen),
    bankRad: r[2],
  }));

  // Kerbs (apex inside + downstream outside exit kerb)
  const absCurv = new Float64Array(N);
  for (let i = 0; i < N; i++) absCurv[i] = Math.abs(curvArr[i]);
  const kerbLeftArr = new Float64Array(N);
  const kerbRightArr = new Float64Array(N);
  const kerbThresh = def.kerbThreshold ?? (isStreet ? 0.008 : 0.0048);
  const kerbW = def.kerbWidth ?? (isStreet ? 0.90 : 1.22);
  const exitStart = Math.round(18 / ds);
  const exitEnd = Math.round(75 / ds);

  for (let i = 0; i < N; i++) {
    const k = curvArr[i];
    if (k > kerbThresh) kerbRightArr[i] = kerbW;
    else if (k < -kerbThresh) kerbLeftArr[i] = kerbW;
  }
  for (let i = 0; i < N; i++) {
    const k = curvArr[i];
    if (Math.abs(k) > kerbThresh * 1.45) {
      for (let off = exitStart; off <= exitEnd; off++) {
        const j = (i + off) % N;
        if (absCurv[j] < kerbThresh * 1.1) {
          if (k > 0) kerbLeftArr[j] = Math.max(kerbLeftArr[j], kerbW);
          else kerbRightArr[j] = Math.max(kerbRightArr[j], kerbW);
        }
      }
    }
  }

  // Braking marker boards (150, 100, 50) & post-braking acceleration exit detection (~180m)
  const brakingBoards = new Uint8Array(N);
  const isCornerExitAccel = new Uint8Array(N);
  const brakeCurvTrigger = def.brakeCurvTrigger ?? (isStreet ? 0.020 : 0.012);
  const brakeTurnInThresh = def.brakeTurnInThresh ?? (isStreet ? 0.011 : 0.0068);
  const brakeApproachAvgMax = def.brakeApproachAvgMax ?? (isStreet ? 0.010 : 0.0062);
  const minBoardGap = Math.round((def.minBrakeGapM ?? (isStreet ? 120 : 200)) / ds);
  const lookAheadPeak = Math.round(65 / ds);
  const lookBackStart = Math.round(25 / ds);
  const lookBackApproach = Math.round(155 / ds);
  const accelExitSamples = Math.round(180 / ds);

  const placedStarts = [];
  for (let i = 0; i < N; i++) {
    if (absCurv[i] < brakeTurnInThresh || absCurv[(i - 1 + N) % N] >= brakeTurnInThresh) continue;
    let peak = 0;
    for (let j = 0; j <= lookAheadPeak; j++) peak = Math.max(peak, absCurv[(i + j) % N]);
    if (peak < brakeCurvTrigger) continue;
    let sum = 0;
    let cnt = 0;
    for (let j = lookBackStart; j <= lookBackApproach; j++) { sum += absCurv[(i - j + N) % N]; cnt++; }
    if (cnt === 0 || sum / cnt > brakeApproachAvgMax) continue;
    if (placedStarts.some((p) => Math.min(Math.abs(i - p), N - Math.abs(i - p)) < minBoardGap)) continue;
    placedStarts.push(i);
    for (const distM of [150, 100, 50]) {
      const bi = (i - Math.round(distM / ds) + N) % N;
      if (brakingBoards[bi] === 0 && absCurv[bi] < brakeCurvTrigger * 1.15) brakingBoards[bi] = distM;
    }
  }
  for (const frac of def.extraBrakeZoneFracs ?? []) {
    const ci = Math.round(wrapS(frac * finalLen, finalLen) / ds) % N;
    if (placedStarts.some((p) => Math.min(Math.abs(ci - p), N - Math.abs(ci - p)) < minBoardGap * 0.72)) continue;
    placedStarts.push(ci);
    for (const distM of [150, 100, 50]) {
      const bi = (ci - Math.round(distM / ds) + N) % N;
      if (brakingBoards[bi] === 0) brakingBoards[bi] = distM;
    }
  }

  // Mark ~180m acceleration zones immediately exiting heavy corners
  const exitTrigger = brakeCurvTrigger * 0.85;
  const exitDrop = brakeTurnInThresh * 0.90;
  for (let i = 0; i < N; i++) {
    if (absCurv[(i - 1 + N) % N] >= exitDrop && absCurv[i] < exitDrop) {
      let hadHeavy = false;
      for (let b = 1; b <= Math.round(70 / ds); b++) {
        if (absCurv[(i - b + N) % N] >= exitTrigger) { hadHeavy = true; break; }
      }
      if (!hadHeavy) continue;
      for (let f = 0; f <= accelExitSamples; f++) {
        const j = (i + f) % N;
        if (absCurv[j] >= brakeCurvTrigger * 0.95 && f > Math.round(25 / ds)) break;
        isCornerExitAccel[j] = 1;
      }
    }
  }

  // Assemble uniform samples
  const treeDensity = def.treeDensity ?? (isStreet ? 0.0 : 0.45);
  const pitOnLeft = pitSide === 'LEFT';
  const samples = new Array(N);
  for (let i = 0; i < N; i++) {
    const s = i * ds;
    const k = curvArr[i];
    const ak = absCurv[i];

    let activeAeroZone = null;
    for (let z = 0; z < activeAeroZones.length; z++) {
      const zone = activeAeroZones[z];
      if (inWrappedRange(s, zone.startS, zone.endS)) { activeAeroZone = zone; break; }
    }
    const isAccelZone = Boolean((activeAeroZone && activeAeroZone.isAccelZone) || isCornerExitAccel[i] === 1);
    const isOvertakeZone = activeAeroZone !== null && activeAeroZone.id === overtakeZoneId;
    const isPitEntry = inWrappedRange(s, pitLane.entryS, pitLane.boxStartS) && s !== pitLane.boxStartS;
    const isPitBox = inWrappedRange(s, pitLane.boxStartS, pitLane.boxEndS);
    const isPitExit = inWrappedRange(s, pitLane.boxEndS, pitLane.exitS) && s !== pitLane.boxEndS;
    const isPitSpan = isPitEntry || isPitBox || isPitExit;
    const isTunnel = tunnelRanges.some((r) => inWrappedRange(s, r[0], r[1]));
    const grandstandLeft = gsLeftRanges.some((r) => inWrappedRange(s, r[0], r[1]));
    const grandstandRight = gsRightRanges.some((r) => inWrappedRange(s, r[0], r[1]));
    const inTarmacRunoff = tarmacRunoffRanges.some((r) => inWrappedRange(s, r[0], r[1]));

    let runoffLeft;
    let runoffRight;
    let surfaceLeft;
    let surfaceRight;
    let fenceLeft;
    let fenceRight;
    let treesLeft;
    let treesRight;

    if (isStreet) {
      const escapePad = inTarmacRunoff ? 1.5 : 0;
      runoffLeft = (isTunnel ? 1.2 : 1.7) + (k > 0.01 ? escapePad : 0);
      runoffRight = (isTunnel ? 1.2 : 1.7) + (k < -0.01 ? escapePad : 0);
      surfaceLeft = 'RUNOFF';
      surfaceRight = 'RUNOFF';
      fenceLeft = true;
      fenceRight = true;
      treesLeft = def.treeDensity > 0 && !isTunnel && !grandstandLeft && !(isPitSpan && pitOnLeft) && Math.sin(i * 0.11 + def.scenerySeed) > (1 - def.treeDensity * 2);
      treesRight = def.treeDensity > 0 && !isTunnel && !grandstandRight && !(isPitSpan && !pitOnLeft) && Math.cos(i * 0.09 + def.scenerySeed) > (1 - def.treeDensity * 2);
    } else {
      const outsideRight = k < -0.0052;
      const outsideLeft = k > 0.0052;
      const heavyCorner = ak > 0.010;
      runoffLeft = outsideLeft ? (heavyCorner ? 16.0 : 11.5) : 7.0;
      runoffRight = outsideRight ? (heavyCorner ? 16.0 : 11.5) : 7.0;

      if (inTarmacRunoff && heavyCorner) {
        surfaceLeft = outsideLeft ? 'RUNOFF' : 'GRASS';
        surfaceRight = outsideRight ? 'RUNOFF' : 'GRASS';
      } else {
        surfaceLeft = outsideLeft ? 'GRAVEL' : 'GRASS';
        surfaceRight = outsideRight ? 'GRAVEL' : 'GRASS';
      }

      for (let g = 0; g < gravelTrapRanges.length; g++) {
        const gt = gravelTrapRanges[g];
        if (!inWrappedRange(s, gt.startS, gt.endS)) continue;
        if (gt.side === 'LEFT' || (gt.side === 'OUTSIDE' && k >= -0.001)) {
          surfaceLeft = 'GRAVEL';
          runoffLeft = Math.max(runoffLeft, 16.0);
        }
        if (gt.side === 'RIGHT' || (gt.side === 'OUTSIDE' && k <= 0.001)) {
          surfaceRight = 'GRAVEL';
          runoffRight = Math.max(runoffRight, 16.0);
        }
      }

      if (isPitSpan) {
        const pitRunoff = pitLane.offsetD - def.roadWidth * 0.5 + 3.0;
        if (pitOnLeft) {
          surfaceLeft = 'RUNOFF';
          runoffLeft = Math.max(runoffLeft, pitRunoff);
        } else {
          surfaceRight = 'RUNOFF';
          runoffRight = Math.max(runoffRight, pitRunoff);
        }
      }

      fenceLeft = outsideLeft || surfaceLeft === 'GRAVEL' || (isPitSpan && pitOnLeft) || grandstandLeft;
      fenceRight = outsideRight || surfaceRight === 'GRAVEL' || (isPitSpan && !pitOnLeft) || grandstandRight;
      treesLeft = treeDensity > 0 && !isTunnel && !grandstandLeft && !(isPitSpan && pitOnLeft) && Math.sin(i * 0.09 + def.scenerySeed) > (1 - treeDensity * 2);
      treesRight = treeDensity > 0 && !isTunnel && !grandstandRight && !(isPitSpan && !pitOnLeft) && Math.cos(i * 0.083 + def.scenerySeed) > (1 - treeDensity * 2);
    }

    // Banking: positive = left higher sloping down right; supports custom banked bowls (Zandvoort, Madrid, Abu Dhabi)
    const maxBank = isStreet ? 0.032 : 0.075;
    let banking = clamp(curvArr[i] * (isStreet ? 0.7 : 2.1), -maxBank, maxBank);
    for (let b = 0; b < bankRanges.length; b++) {
      const bz = bankRanges[b];
      if (!inWrappedRange(s, bz.startS, bz.endS)) continue;
      const span = bz.endS >= bz.startS ? bz.endS - bz.startS : finalLen - bz.startS + bz.endS;
      const off = bz.endS >= bz.startS ? s - bz.startS : (s >= bz.startS ? s - bz.startS : finalLen - bz.startS + s);
      const u = clamp(off / Math.max(span, 1), 0, 1);
      const env = Math.sin(u * Math.PI);
      const targetB = bz.bankRad * Math.pow(env, 0.55);
      if (Math.abs(targetB) > Math.abs(banking)) banking = targetB;
    }

    samples[i] = {
      s,
      x: points[i].x,
      z: points[i].z,
      y: points[i].y,
      dx: dxArr[i],
      dz: dzArr[i],
      nx: nxArr[i],
      nz: nzArr[i],
      curvature: curvArr[i],
      slope: slopeArr[i],
      banking,
      roadWidth: def.roadWidth,
      runoffLeft,
      runoffRight,
      kerbLeft: kerbLeftArr[i],
      kerbRight: kerbRightArr[i],
      surfaceLeft,
      surfaceRight,
      activeAeroZone,
      isAccelZone,
      isOvertakeZone,
      isPitEntry,
      isPitExit,
      isPitBox,
      brakingBoard: brakingBoards[i],
      fenceLeft,
      fenceRight,
      grandstandLeft,
      grandstandRight,
      treesLeft,
      treesRight,
      isTunnel,
    };
  }

  const meta = TRACK_META.get(def.id);
  return {
    id: def.id,
    name: meta?.name ?? def.name,
    city: meta?.city ?? def.city,
    length: finalLen,
    sampleSpacing: ds,
    samples,
    activeAeroZones,
    overtakeDetectionS,
    sectors: [0, finalLen / 3, (2 * finalLen) / 3],
    pitLane,
    startGridSpacing: def.startGridSpacing ?? (isStreet ? 6.5 : 8.0),
    sunAngle: def.sunAngle ?? 0.85,
    skyPreset: def.skyPreset ?? 'italian_sun',
    groundColor: def.groundColor ?? '#3f6a34',
    kerbPrimary: def.kerbPrimary ?? '#e10600',
    kerbSecondary: def.kerbSecondary ?? '#f8fafc',
    scenerySeed: def.scenerySeed ?? 101,
    totalCorners: meta?.corners ?? def.totalCorners,
    climate: meta?.climate ?? def.climate ?? { rainChance: 0.25, trackTempC: 30, label: 'Mild' },
  };
}

/* ============================================================================
 * 23 OFFICIAL 2026 FIA FORMULA 1 CALENDAR CIRCUITS (R01–R23) — 1:1 GPS DATA
 * Source: bacinger/f1-circuits GeoJSON (MIT License).
 * Convention: +z = North, +x = East, y = elevation (m).
 * Right turn = CW (curvature > 0), Left turn = CCW (curvature < 0).
 * ============================================================================ */

const CIRCUIT_DEFS = {
  // R01 — Albert Park Circuit, Melbourne (5278m, CW, lakeside parkland)
  melbourne: {
    id: "melbourne",
    targetLengthM: 5278,
    roadWidth: 12,
    totalCorners: 14,
    pitSide: "RIGHT",
    treeDensity: 0.78,
    sunAngle: 0.88,
    skyPreset: "australian_sun",
    groundColor: "#366842",
    kerbPrimary: "#e10600",
    kerbSecondary: "#facc15",
    scenerySeed: 505,
    pitOffsetD: 11,
    pitEntryFrac: 0.925,
    pitBoxStartFrac: 0.962,
    pitBoxEndFrac: 0.036,
    pitExitFrac: 0.068,
    overtakeDetectionFrac: 0.9,
    overtakeAeroZoneId: "MEL_A2",
    smoothPasses: 2,
    smoothWeightXZ: 0.2,
    aeroZones: [
      { id: 'MEL_A1', startFrac: 0.92, endFrac: 0.052, isAccelZone: true },
      { id: 'MEL_A2', startFrac: 0.498, endFrac: 0.566, isAccelZone: true },
      { id: 'MEL_A3', startFrac: 0.715, endFrac: 0.762, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.08,1.5],[0.22,3.5],[0.45,5],[0.65,2.5],[0.78,1],[0.92,0]],
    grandstandsLeft: [[0.945,0.058],[0.068,0.115],[0.865,0.92]],
    grandstandsRight: [[0.955,0.048],[0.575,0.635]],
    tarmacRunoffs: [[0.565,0.625]],
    gravelTraps: [[0.06,0.115,"LEFT"],[0.2,0.255,"LEFT"],[0.34,0.395,"OUTSIDE"],[0.575,0.63,"OUTSIDE"],[0.77,0.84,"LEFT"],[0.88,0.925,"LEFT"]],
    extraBrakeZoneFracs: [0.065,0.21,0.58,0.778,0.895],
    controlPoints: [
      [0,0],[-89.5,87.5],[-222,221.5],[-229.5,229.5],[-232.5,240],[-232,244.5],[-230,249],[-225.5,260],[-218,273],[-213.5,290],
      [-210.5,310.5],[-210,325.5],[-215,355],[-220.5,370],[-229.5,386],[-240.5,398.5],[-264,422],[-292,447],[-331,485],[-379,536],
      [-398.5,556.5],[-449.5,620],[-475,654],[-501.5,695],[-552,782.5],[-564.5,807.5],[-572,826],[-571,836],[-566.5,843.5],[-556,848.5],
      [-520.5,855],[-453,868.5],[-445,871.5],[-440,875],[-436.5,879.5],[-432,894],[-431,909.5],[-435.5,1040],[-437,1088],[-436,1092],
      [-421.5,1109],[-408.5,1118.5],[-308,1190.5],[-286,1203.5],[-182,1245.5],[-143,1259.5],[-107.5,1280.5],[-80.5,1297],[-68.5,1299],[-59,1299],
      [-50,1294],[-38.5,1280],[-24.5,1268],[-5,1254],[19.5,1245],[51.5,1241],[80.5,1240],[105,1236],[132,1227],[156,1215.5],
      [182.5,1196],[200.5,1180],[218.5,1157],[235,1128],[244.5,1099],[250.5,1076],[253.5,1057],[277.5,925.5],[278,909],[275,889],
      [268.5,869],[261,851.5],[247.5,832.5],[235,817],[221,798.5],[214,785],[208,770],[203.5,752.5],[176,607.5],[174,590],
      [172.5,569],[172.5,549.5],[174.5,515],[178.5,487.5],[186,456.5],[195,426.5],[207,400.5],[219.5,376.5],[240.5,344.5],[254,324],
      [282,295],[374,213.5],[388.5,202.5],[402,195],[412,190.5],[431.5,184.5],[450,183],[472.5,184],[493,184],[513,184.5],
      [530,184],[544.5,180.5],[559,173.5],[568.5,168],[586,152.5],[687.5,67],[725.5,35.5],[744,13.5],[757.5,-2.5],[772.5,-26],
      [787.5,-61],[803,-104.5],[843,-242.5],[867,-330],[871.5,-354.5],[874,-366.5],[874.5,-374],[868,-377.5],[849,-384.5],[759,-421],
      [665.5,-457.5],[658.5,-459.5],[647,-461],[632.5,-460],[618,-454],[603.5,-444],[594.5,-436],[586.5,-423],[531,-322],[497.5,-268.5],
      [493,-261],[488.5,-257],[484,-255],[476,-255],[470.5,-258],[410.5,-325.5],[402,-333.5],[393,-339],[382,-343.5],[371.5,-345.5],
      [363,-345.5],[352,-343.5],[337,-338.5],[326,-330.5],[322,-326.5]
    ],
  },

  // R02 — Shanghai International Circuit (5451m, CW, T1-T3 snail + 1.17km back straight)
  shanghai: {
    id: "shanghai",
    targetLengthM: 5451,
    roadWidth: 12.5,
    totalCorners: 16,
    pitSide: "RIGHT",
    treeDensity: 0.32,
    sunAngle: 0.72,
    skyPreset: "british_overcast",
    groundColor: "#4b663f",
    kerbPrimary: "#e10600",
    kerbSecondary: "#f8fafc",
    scenerySeed: 2026,
    pitOffsetD: 11.2,
    pitEntryFrac: 0.92,
    pitBoxStartFrac: 0.958,
    pitBoxEndFrac: 0.032,
    pitExitFrac: 0.065,
    overtakeDetectionFrac: 0.56,
    overtakeAeroZoneId: "SHA_A2",
    aeroZones: [
      { id: 'SHA_A1', startFrac: 0.89, endFrac: 0.015, isAccelZone: true },
      { id: 'SHA_A2', startFrac: 0.594, endFrac: 0.794, isAccelZone: true },
      { id: 'SHA_A3', startFrac: 0.43, endFrac: 0.493, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.03,1.5],[0.08,6.5],[0.16,2],[0.3,4],[0.45,1.5],[0.58,0],[0.8,0],[0.9,0.5]],
    grandstandsLeft: [[0.925,0.038],[0.795,0.86]],
    grandstandsRight: [[0.935,0.032],[0.045,0.12]],
    tarmacRunoffs: [[0.035,0.115],[0.8,0.86]],
    gravelTraps: [[0.28,0.34,"OUTSIDE"],[0.495,0.555,"OUTSIDE"],[0.82,0.875,"LEFT"]],
    extraBrakeZoneFracs: [0.038,0.305,0.505,0.812,0.88],
    controlPoints: [
      [0,0],[-92.5,-23],[-109,-24.5],[-129.5,-24.5],[-147.5,-19],[-160,-13.5],[-176,-3],[-188,7.5],[-197,19],[-204,33.5],
      [-209.5,47.5],[-210,62.5],[-209.5,79.5],[-207,92.5],[-203,105],[-196,116],[-185.5,125.5],[-163,135.5],[-142.5,135.5],[-126,129],
      [-119.5,122],[-115,114],[-114.5,103],[-117.5,87.5],[-124.5,64],[-126,54],[-122,44],[-112.5,34],[-96,27.5],[-78.5,31.5],
      [-68.5,37.5],[-62.5,48],[-57,58.5],[-51,72.5],[-48,88],[-46.5,106],[-49.5,121],[-58.5,137.5],[-65,148],[-83.5,170.5],
      [-133,223],[-171,272.5],[-202.5,306.5],[-242,350.5],[-254.5,371.5],[-260,386.5],[-300.5,505],[-313.5,540.5],[-324.5,575.5],[-325.5,584],
      [-320,591.5],[-310,595.5],[-292.5,592.5],[-274.5,580.5],[-259.5,568],[-244.5,552],[-223,530],[-204.5,503],[-171.5,446],[-128,369.5],
      [-113.5,348],[-99.5,331.5],[-84,316.5],[-65.5,306.5],[-45.5,299],[-25.5,295],[-1.5,295],[19,299],[39.5,306.5],[59.5,319],
      [79,334.5],[94,352],[110.5,387],[135.5,440.5],[146.5,456.5],[157.5,467.5],[171.5,475.5],[192.5,484.5],[212,486],[229,484.5],
      [244.5,479],[258,470],[267.5,462],[275.5,453],[317.5,372.5],[327.5,361.5],[340,358],[351.5,360],[362.5,364],[404,419],
      [409.5,430],[409.5,439.5],[406.5,449.5],[304.5,621.5],[241,723.5],[171,838.5],[161.5,841.5],[152,839],[143,831],[132.5,819],
      [122,806.5],[112.5,800.5],[100.5,796.5],[88.5,799],[76,809.5],[61.5,826],[54,839],[49.5,851],[47.5,868.5],[48.5,885],
      [51,900.5],[56.5,915],[70,932.5],[82.5,942.5],[100.5,950.5],[120,954.5],[135,956],[153.5,955],[178,949.5],[193.5,942.5],
      [210,933.5],[232.5,913],[252,885],[466,560],[599.5,360],[668.5,256],[729.5,161.5],[810,42],[896,-83],[901,-94],
      [900.5,-104],[893,-111.5],[881.5,-110.5],[857,-99],[843,-89],[827.5,-77.5],[662.5,146],[655,150],[641.5,151],[435,102.5]
    ],
  },

  // R03 — Suzuka Circuit (5807m, Figure-8 CW loop, bridge overpass at f=0.808 over underpass f=0.400)
  suzuka: {
    id: "suzuka",
    targetLengthM: 5807,
    roadWidth: 11.5,
    totalCorners: 18,
    pitSide: "RIGHT",
    treeDensity: 0.72,
    sunAngle: 0.8,
    skyPreset: "japanese_crisp",
    groundColor: "#3d6338",
    kerbPrimary: "#e10600",
    kerbSecondary: "#f8fafc",
    scenerySeed: 606,
    pitOffsetD: 10.6,
    pitEntryFrac: 0.93,
    pitBoxStartFrac: 0.966,
    pitBoxEndFrac: 0.038,
    pitExitFrac: 0.072,
    overtakeDetectionFrac: 0.9,
    overtakeAeroZoneId: "SUZ_A1",
    aeroZones: [
      { id: 'SUZ_A1', startFrac: 0.955, endFrac: 0.066, isAccelZone: true },
      { id: 'SUZ_A2', startFrac: 0.728, endFrac: 0.804, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.074,-8],[0.13,-4],[0.195,8],[0.268,21],[0.315,32],[0.355,20],[0.384,6],[0.4,2],[0.432,4],[0.46,10],[0.54,18],[0.64,21],[0.715,15],[0.77,11.5],[0.808,9.5],[0.855,6],[0.889,2],[0.914,1],[0.95,0]],
    grandstandsLeft: [[0.95,0.055],[0.075,0.125],[0.895,0.945]],
    grandstandsRight: [[0.96,0.048],[0.44,0.495]],
    tarmacRunoffs: [[0.925,0.955]],
    gravelTraps: [[0.07,0.13,"LEFT"],[0.145,0.26,"OUTSIDE"],[0.34,0.395,"LEFT"],[0.44,0.495,"OUTSIDE"],[0.61,0.68,"LEFT"],[0.84,0.895,"RIGHT"]],
    extraBrakeZoneFracs: [0.075,0.352,0.455,0.625,0.885],
    controlPoints: [
      [0,0],[121,-145],[263,-317],[276,-335.5],[283,-354.5],[287,-371.5],[286.5,-388.5],[284.5,-401.5],[268,-452],[260,-465.5],
      [248.5,-475.5],[239,-481],[221.5,-485],[206,-484.5],[189,-478.5],[172.5,-466],[156.5,-441.5],[72.5,-314],[57,-301],[43.5,-296.5],
      [22.5,-293],[-20.5,-292.5],[-42,-286.5],[-57.5,-275.5],[-69,-261.5],[-74.5,-248],[-94,-174.5],[-102,-156],[-115,-139.5],[-130.5,-128.5],
      [-149.5,-120],[-168.5,-116],[-219,-115.5],[-242,-111],[-258,-103.5],[-274.5,-91],[-286.5,-73.5],[-294,-55.5],[-297.5,-38.5],[-297,-22.5],
      [-294,-8.5],[-269.5,58.5],[-265.5,72],[-265,90],[-267.5,101.5],[-274,119],[-284,133.5],[-302.5,146.5],[-325,158.5],[-351.5,172],
      [-375.5,181.5],[-393,186.5],[-417.5,190.5],[-445.5,191],[-467.5,190],[-486,185],[-501,178.5],[-524,169],[-548.5,155.5],[-576.5,132.5],
      [-598.5,109.5],[-690.5,-1.5],[-695.5,-8],[-710,-11.5],[-844.5,-23.5],[-853.5,-22.5],[-862.5,-16],[-866.5,-5.5],[-868,3],[-888.5,87],
      [-915.5,243.5],[-921,272.5],[-922,287],[-920.5,302],[-918,318],[-911.5,334],[-904.5,350],[-883,399.5],[-880.5,407],[-882,414],
      [-886.5,420.5],[-893.5,425],[-901.5,428],[-909.5,427],[-918.5,421.5],[-925.5,410.5],[-957.5,356.5],[-983,315.5],[-1000,291],[-1014,275],
      [-1026,264.5],[-1046.5,248.5],[-1068,237],[-1090.5,230.5],[-1130,224.5],[-1167.5,223],[-1195.5,225],[-1229,232.5],[-1266,242.5],[-1307,258],
      [-1333,270],[-1355.5,283.5],[-1376.5,299],[-1399,319],[-1422,344],[-1437,366],[-1450.5,390],[-1484.5,479],[-1502.5,518],[-1511.5,533.5],
      [-1524,545],[-1540,552.5],[-1559.5,556],[-1583,555.5],[-1604.5,552.5],[-1625.5,547.5],[-1646,539.5],[-1663,526.5],[-1673,510.5],[-1677,494.5],
      [-1676,475],[-1671,460],[-1664.5,445],[-1653,432.5],[-1630.5,411.5],[-1602.5,388],[-1574.5,364],[-1539.5,338],[-1499.5,311],[-1459,285.5],
      [-1413,263.5],[-1372,243],[-1330,227],[-1262,203.5],[-1186.5,174.5],[-1096,143],[-1005.5,114.5],[-943,93],[-862.5,62.5],[-844,58],
      [-825.5,57.5],[-806.5,61],[-787.5,66],[-753.5,79.5],[-722,95],[-695.5,111],[-668.5,132],[-617.5,179.5],[-548,244],[-528.5,260],
      [-514.5,269.5],[-502,277.5],[-493,283],[-488,283.5],[-482,281],[-466,267],[-455,257.5],[-445.5,255],[-437,256.5],[-426.5,263],
      [-410,278.5],[-391,292],[-370,300.5],[-344,303],[-320,301.5],[-294.5,296.5],[-269,286.5],[-247.5,276],[-220.5,258],[-196.5,235.5],
      [-171.5,208]
    ],
  },

  // R04 — Miami International Autodrome (5412m, CCW, 3 SM zones)
  miami: {
    id: "miami",
    targetLengthM: 5412,
    roadWidth: 12,
    totalCorners: 19,
    pitSide: "LEFT",
    treeDensity: 0.28,
    sunAngle: 1.02,
    skyPreset: "tropical_humid",
    groundColor: "#2d7b8c",
    kerbPrimary: "#ec4899",
    kerbSecondary: "#06b6d4",
    scenerySeed: 4041,
    pitOffsetD: 11,
    pitEntryFrac: 0.925,
    pitBoxStartFrac: 0.962,
    pitBoxEndFrac: 0.036,
    pitExitFrac: 0.07,
    overtakeDetectionFrac: 0.62,
    overtakeAeroZoneId: "MIA_A2",
    aeroZones: [
      { id: 'MIA_A1', startFrac: 0.966, endFrac: 0.038, isAccelZone: true },
      { id: 'MIA_A2', startFrac: 0.65, endFrac: 0.866, isAccelZone: true },
      { id: 'MIA_A3', startFrac: 0.466, endFrac: 0.538, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.08,1],[0.25,1.5],[0.55,3.5],[0.62,2],[0.78,0.5],[0.92,0]],
    grandstandsLeft: [[0.955,0.055],[0.35,0.425]],
    grandstandsRight: [[0.96,0.048],[0.86,0.92]],
    tarmacRunoffs: [[0.045,0.105],[0.865,0.925]],
    gravelTraps: [[0.055,0.1,"RIGHT"],[0.545,0.61,"RIGHT"],[0.865,0.915,"RIGHT"]],
    extraBrakeZoneFracs: [0.052,0.405,0.585,0.878],
    controlPoints: [
      [0,0],[205.5,-127.5],[209,-136.5],[207.5,-145.5],[201.5,-157],[157.5,-189.5],[144,-204],[139.5,-230.5],[144,-258],[139.5,-292.5],
      [129,-314.5],[89.5,-346],[44.5,-361.5],[15,-368],[-28,-369],[-62,-363],[-102,-345],[-303.5,-225],[-332.5,-208],[-347,-205.5],
      [-364,-204],[-381,-206],[-403,-213],[-421,-223],[-439.5,-238],[-459,-251],[-484.5,-255],[-507.5,-253],[-532,-241],[-555,-220.5],
      [-576,-200],[-600,-188],[-624,-183.5],[-653.5,-188.5],[-680.5,-197],[-703,-207.5],[-719.5,-223],[-735.5,-247.5],[-742,-274],[-741,-296],
      [-736.5,-310.5],[-728,-321],[-711.5,-330],[-691.5,-330],[-667,-324.5],[-639.5,-324.5],[-583,-336.5],[-479,-357.5],[-371.5,-354.5],[-207.5,-347.5],
      [-162,-362],[-106,-381.5],[-61,-397.5],[-0.5,-416.5],[62.5,-427],[126,-428],[192.5,-417],[253.5,-396],[392,-345.5],[472.5,-315],
      [511.5,-298],[611,-245.5],[664.5,-211.5],[675,-197],[671.5,-185.5],[662,-176],[637.5,-161.5],[620,-148.5],[611,-130],[609,-110.5],
      [614.5,-87],[627.5,-74],[643,-68],[689,-70.5],[712,-67.5],[722,-61],[737.5,-46],[761.5,-3.5],[760,5.5],[748,10.5],
      [737.5,18],[737.5,34],[756.5,95],[755,105],[746,112],[698.5,116.5],[7.5,141],[-543.5,165.5],[-559.5,161.5],[-563,149],
      [-557.5,133],[-538.5,116.5],[-508.5,94],[-476.5,77],[-450.5,70.5],[-428,72],[-400,82],[-334.5,113],[-298,122.5],[-252.5,126.5],
      [-208.5,120],[-166.5,103]
    ],
  },

  // R05 — Circuit Gilles-Villeneuve, Montreal (4361m, CW, heavy braking + Wall of Champions)
  montreal: {
    id: "montreal",
    targetLengthM: 4361,
    roadWidth: 11.5,
    totalCorners: 14,
    pitSide: "RIGHT",
    treeDensity: 0.82,
    sunAngle: 0.78,
    skyPreset: "canadian_spring",
    groundColor: "#366842",
    kerbPrimary: "#e10600",
    kerbSecondary: "#f8fafc",
    scenerySeed: 5052,
    pitOffsetD: 10.6,
    pitEntryFrac: 0.942,
    pitBoxStartFrac: 0.968,
    pitBoxEndFrac: 0.04,
    pitExitFrac: 0.075,
    overtakeDetectionFrac: 0.76,
    overtakeAeroZoneId: "MTL_A2",
    aeroZones: [
      { id: 'MTL_A1', startFrac: 0.96, endFrac: 0.052, isAccelZone: true },
      { id: 'MTL_A2', startFrac: 0.789, endFrac: 0.928, isAccelZone: true },
      { id: 'MTL_A3', startFrac: 0.542, endFrac: 0.612, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.2,1.5],[0.45,3],[0.66,0.5],[0.85,0],[0.95,0.5]],
    grandstandsLeft: [[0.955,0.058],[0.64,0.7]],
    grandstandsRight: [[0.96,0.05],[0.07,0.13],[0.925,0.96]],
    tarmacRunoffs: [[0.06,0.125],[0.64,0.7],[0.925,0.96]],
    gravelTraps: [[0.075,0.115,"LEFT"],[0.24,0.31,"OUTSIDE"],[0.645,0.695,"LEFT"]],
    extraBrakeZoneFracs: [0.068,0.235,0.4,0.658,0.938],
    controlPoints: [
      [0,0],[23.5,-109],[41,-189],[51,-248.5],[52,-297.5],[37,-429],[40,-444.5],[50.5,-454.5],[89.5,-471.5],[97.5,-477.5],
      [101,-488.5],[100,-500],[94.5,-511.5],[83.5,-520.5],[70,-525.5],[52.5,-525.5],[33.5,-521.5],[-13,-508.5],[-44.5,-498],[-74.5,-482],
      [-103,-463],[-169,-407],[-208,-370.5],[-215.5,-359],[-217.5,-349.5],[-217,-340],[-210,-319.5],[-208,-306.5],[-209,-296],[-214,-287],
      [-289,-196],[-302.5,-184.5],[-328,-166.5],[-343,-154],[-359.5,-132.5],[-369,-109],[-375.5,-85],[-377.5,-65.5],[-377,76.5],[-377,88.5],
      [-382.5,98],[-391.5,105],[-407.5,109],[-429.5,103.5],[-442,102],[-457,106.5],[-470,114.5],[-479.5,123.5],[-487.5,134.5],[-492.5,144.5],
      [-499.5,164],[-505.5,188.5],[-512.5,219],[-513.5,244.5],[-522.5,353.5],[-521.5,412],[-520,459.5],[-516,511.5],[-510.5,553],[-504.5,585],
      [-466,740.5],[-459.5,754.5],[-450,760],[-440.5,762.5],[-426,763.5],[-415,767],[-404.5,773],[-393,785.5],[-384,799.5],[-376.5,818.5],
      [-338,973.5],[-323,1057],[-317.5,1116],[-315.5,1176.5],[-316,1196.5],[-318,1217],[-346.5,1355],[-347.5,1363],[-346.5,1370.5],[-340,1377.5],
      [-327.5,1380],[-319.5,1377],[-314,1371],[-312,1365.5],[-309,1335],[-304.5,1288],[-302.5,1272.5],[-296.5,1255],[-276,1214],[-258,1177.5],
      [-167,944],[-156.5,914],[-21.5,273],[-16,246.5],[-17.5,237.5],[-23.5,231],[-34,226.5],[-41,220],[-44,212],[-43.5,202],
      [-19,91]
    ],
  },

  // R06 — Circuit de Monaco (3337m, CW, STREET, rotated to S/F Blvd Albert 1er, 0 SM zones)
  monaco: {
    id: "monaco",
    targetLengthM: 3337,
    roadWidth: 9.5,
    totalCorners: 19,
    pitSide: "RIGHT",
    isStreet: true,
    treeDensity: 0,
    sunAngle: 1.05,
    skyPreset: "mediterranean_harbour",
    groundColor: "#1f6e96",
    kerbPrimary: "#e10600",
    kerbSecondary: "#f8fafc",
    scenerySeed: 404,
    pitOffsetD: 8.6,
    pitWidth: 4,
    pitEntryFrac: 0.922,
    pitBoxStartFrac: 0.96,
    pitBoxEndFrac: 0.036,
    pitExitFrac: 0.078,
    overtakeDetectionFrac: 0.915,
    smoothPasses: 1,
    smoothWeightXZ: 0.14,
    maxCurvature: 0.111,
    aeroZones: [],
    elevationProfile: [[0,0],[0.066,2],[0.151,16],[0.23,36],[0.275,44],[0.31,41],[0.34,34],[0.38,22],[0.411,12],[0.435,5],[0.462,3],[0.562,1],[0.633,0.5],[0.718,0.5],[0.883,0]],
    tunnels: [[0.462,0.562]],
    grandstandsLeft: [[0.945,0.06],[0.16,0.22],[0.71,0.785]],
    grandstandsRight: [[0.955,0.048],[0.615,0.675],[0.72,0.8],[0.85,0.9]],
    tarmacRunoffs: [[0.06,0.092],[0.6,0.64]],
    extraBrakeZoneFracs: [0.064,0.335,0.376,0.628,0.88],
    controlPoints: [
      [0,0],[-4.5,51],[-4.5,84.5],[-3,110],[0,136.5],[5,155],[10.5,171.5],[13,182],[14.5,191],[14,204.5],
      [13.5,213],[16.5,218],[23.5,221],[40.5,225],[55.5,226],[76.5,228.5],[105.5,232],[131.5,236.5],[196.5,255.5],[233.5,265.5],
      [267,271],[290,273],[308,279.5],[359.5,304],[382.5,313],[415.5,320.5],[443.5,324.5],[470,328.5],[485,334],[503,345],
      [518.5,361.5],[527.5,375],[531.5,389.5],[530.5,404.5],[528,418.5],[522.5,434.5],[515,449],[503.5,458],[492,468.5],[486.5,473.5],
      [481.5,478.5],[476,490],[474.5,500],[477,509],[482.5,521.5],[488,530],[505,551.5],[592,668],[598,676.5],[606.5,679],
      [617.5,676],[625,670],[630.5,660],[631.5,649],[632,640],[633,632.5],[637.5,624],[642.5,617],[652.5,603.5],[659,591.5],
      [661.5,584],[665,580],[670,578.5],[676,580],[680.5,585],[682,591.5],[679,597],[671.5,602.5],[648.5,631],[645.5,638],
      [645.5,644.5],[647,650],[649.5,654.5],[660,660],[676.5,664],[685.5,667.5],[694.5,671],[707.5,675.5],[721,676.5],[728.5,673],
      [731.5,661.5],[728.5,595.5],[718.5,528],[708,485],[696,454],[676,419],[652.5,389],[618.5,352.5],[570.5,323],[541.5,309],
      [486,283.5],[448.5,270.5],[393.5,257.5],[358,252],[339.5,248.5],[336,243],[336,238.5],[335,233],[332.5,227.5],[324.5,224.5],
      [313,223],[300.5,230],[294,230.5],[194.5,217.5],[145.5,210.5],[100,203.5],[87.5,201.5],[79,200],[73,194],[63.5,175],
      [55.5,157],[49,139],[46,126.5],[43,104],[43,66],[43.5,56.5],[46,49.5],[52,43.5],[64.5,34.5],[72.5,27],
      [76.5,18.5],[77.5,6.5],[92,-74.5],[95.5,-89],[96.5,-93.5],[96.5,-99.5],[92.5,-104.5],[84.5,-110],[76.5,-113.5],[75,-119.5],
      [76.5,-131],[85.5,-157.5],[94,-177],[102,-193],[116.5,-213.5],[135,-231.5],[148,-239.5],[163,-246.5],[170.5,-249.5],[174.5,-254],
      [179,-266.5],[176.5,-273.5],[170,-277.5],[140,-285.5],[123,-288],[112,-288.5],[102.5,-287],[96,-282],[92.5,-278.5],[92.5,-269.5],
      [91,-262],[88,-253],[71,-232.5],[58.5,-212.5],[49,-198],[39,-169.5],[16,-91.5],[10,-66.5],[5.5,-39.5]
    ],
  },

  // R07 — Circuit de Barcelona-Catalunya (4657m, CW, sweeping T3 + Montmeló elevation)
  barcelona: {
    id: "barcelona",
    targetLengthM: 4657,
    roadWidth: 12,
    totalCorners: 14,
    pitSide: "RIGHT",
    treeDensity: 0.4,
    sunAngle: 1,
    skyPreset: "italian_sun",
    groundColor: "#7a7542",
    kerbPrimary: "#e10600",
    kerbSecondary: "#facc15",
    scenerySeed: 7071,
    pitOffsetD: 11,
    pitEntryFrac: 0.925,
    pitBoxStartFrac: 0.962,
    pitBoxEndFrac: 0.045,
    pitExitFrac: 0.095,
    overtakeDetectionFrac: 0.9,
    overtakeAeroZoneId: "BAR_A1",
    aeroZones: [
      { id: 'BAR_A1', startFrac: 0.928, endFrac: 0.138, isAccelZone: true },
      { id: 'BAR_A2', startFrac: 0.62, endFrac: 0.708, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.14,-3],[0.26,12],[0.38,2],[0.52,20],[0.6,27],[0.72,4],[0.84,6],[0.93,1]],
    grandstandsLeft: [[0.94,0.105],[0.71,0.77]],
    grandstandsRight: [[0.95,0.085],[0.145,0.25]],
    gravelTraps: [[0.135,0.195,"LEFT"],[0.205,0.285,"LEFT"],[0.32,0.38,"OUTSIDE"],[0.54,0.605,"LEFT"],[0.71,0.77,"LEFT"],[0.865,0.925,"LEFT"]],
    extraBrakeZoneFracs: [0.145,0.335,0.47,0.718],
    controlPoints: [
      [0,0],[-124.5,-196],[-193,-306],[-265,-418.5],[-339.5,-538],[-365,-578],[-373.5,-587.5],[-380.5,-593.5],[-387,-596.5],[-398.5,-598],
      [-408.5,-597.5],[-416.5,-595.5],[-423.5,-591.5],[-449.5,-575],[-457.5,-571.5],[-472.5,-568],[-484,-568],[-501,-572],[-510.5,-578],[-582.5,-631],
      [-592.5,-636],[-602.5,-639.5],[-616.5,-644.5],[-629.5,-646.5],[-641,-646.5],[-653.5,-645.5],[-667,-644],[-680.5,-639.5],[-696.5,-631.5],[-705,-625.5],
      [-712.5,-619],[-719.5,-612.5],[-738,-589],[-747,-570.5],[-753.5,-550],[-755,-535.5],[-757,-518],[-756.5,-500],[-753.5,-480.5],[-746,-450],
      [-737.5,-425],[-728,-405.5],[-718.5,-390],[-594,-193.5],[-586.5,-186.5],[-576,-180.5],[-556.5,-176],[-544.5,-177.5],[-534.5,-180.5],[-523,-186.5],
      [-510,-197],[-501.5,-206.5],[-491.5,-226.5],[-488,-241.5],[-487,-264.5],[-488,-278.5],[-491.5,-294.5],[-498,-309.5],[-510.5,-333.5],[-601,-474],
      [-603.5,-483.5],[-603.5,-491.5],[-601.5,-501.5],[-597,-508.5],[-592.5,-514],[-585.5,-519],[-576.5,-522],[-569.5,-523.5],[-558,-521],[-553,-519],
      [-417,-458],[-398,-446.5],[-379.5,-432],[-360.5,-414.5],[-347.5,-398.5],[-293,-314.5],[-287.5,-301.5],[-285,-293],[-287,-279],[-294,-266.5],
      [-304.5,-257],[-329.5,-242.5],[-343,-231.5],[-350,-223.5],[-357.5,-212.5],[-361.5,-205.5],[-395.5,-125],[-434,-34.5],[-437,-19],[-437,-3],
      [-435.5,9.5],[-433,21],[-425.5,35],[-419.5,44],[-407.5,58],[-395,67.5],[37.5,287.5],[52.5,296],[60.5,304.5],[64.5,312.5],
      [65.5,322.5],[62,333],[57,342],[50,349],[39,357],[22,364.5],[11,367],[-3.5,369],[-16,369.5],[-29,369],
      [-43,365],[-62,356],[-75.5,348.5],[-94,332],[-112,319],[-125,313.5],[-144.5,312],[-156,314.5],[-170,321.5],[-181,331],
      [-188,342],[-193.5,354],[-195.5,367.5],[-196,373.5],[-192,391.5],[-185,404],[-174.5,414],[-71.5,498.5],[-61.5,507],[-48.5,514.5],
      [-37,518.5],[-20.5,521],[-4.5,521.5],[10,518.5],[22,513.5],[46.5,498],[73.5,480.5],[97,464.5],[112,456],[163.5,423.5],
      [175.5,415],[183.5,407],[190.5,397.5],[196.5,386.5],[201,371.5],[203.5,358],[204,338.5],[201,321],[187,293]
    ],
  },

  // R08 — Red Bull Ring, Spielberg (4318m, CW, real 65m alpine elevation!)
  spielberg: {
    id: "spielberg",
    targetLengthM: 4318,
    roadWidth: 12,
    totalCorners: 10,
    pitSide: "RIGHT",
    treeDensity: 0.88,
    sunAngle: 0.82,
    skyPreset: "alpine_sun",
    groundColor: "#3f7436",
    kerbPrimary: "#e10600",
    kerbSecondary: "#f8fafc",
    scenerySeed: 8081,
    pitOffsetD: 11,
    pitEntryFrac: 0.922,
    pitBoxStartFrac: 0.96,
    pitBoxEndFrac: 0.038,
    pitExitFrac: 0.072,
    overtakeDetectionFrac: 0.89,
    overtakeAeroZoneId: "RBR_A2",
    aeroZones: [
      { id: 'RBR_A1', startFrac: 0.932, endFrac: 0.064, isAccelZone: true },
      { id: 'RBR_A2', startFrac: 0.098, endFrac: 0.278, isAccelZone: true },
      { id: 'RBR_A3', startFrac: 0.308, endFrac: 0.465, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.076,12],[0.18,34],[0.294,62],[0.38,40],[0.479,16],[0.622,8],[0.737,2],[0.81,-3],[0.894,-2],[0.935,0]],
    grandstandsLeft: [[0.94,0.068],[0.275,0.34]],
    grandstandsRight: [[0.955,0.055],[0.815,0.905]],
    gravelTraps: [[0.072,0.125,"LEFT"],[0.285,0.34,"LEFT"],[0.47,0.53,"LEFT"],[0.64,0.72,"OUTSIDE"],[0.835,0.91,"LEFT"]],
    extraBrakeZoneFracs: [0.076,0.294,0.478,0.89],
    controlPoints: [
      [0,0],[-86.5,-23],[-300,-80.5],[-315,-81.5],[-325,-73],[-341.5,-41],[-394,29.5],[-450.5,109.5],[-495.5,180.5],[-536,250.5],
      [-602.5,394.5],[-621,433],[-649.5,478.5],[-692.5,531],[-765,603],[-831.5,669],[-835.5,678],[-835,687.5],[-827.5,692],[-810,695],
      [-755.5,701.5],[-700.5,703.5],[-644.5,703],[-590.5,698],[-528.5,688],[-338.5,651.5],[-251.5,640],[-64,632],[-48.5,627],[-39.5,616.5],
      [-36,605],[-36.5,593],[-41.5,581.5],[-60.5,555],[-75,537.5],[-102.5,513.5],[-132.5,497],[-168.5,485.5],[-208,479],[-249,481.5],
      [-409,507],[-430.5,504.5],[-448,498.5],[-463,488],[-476.5,474],[-485,457],[-489.5,439],[-490.5,422],[-487.5,404],[-483,390.5],
      [-405.5,256],[-392.5,242],[-372,229],[-348,223.5],[-325.5,225.5],[-301,235.5],[-286.5,247.5],[-271,266.5],[-257,284.5],[-241.5,300],
      [-223.5,312.5],[-202,325.5],[-172,336.5],[-140.5,343],[107.5,348],[298,353],[318,352.5],[338,345.5],[354,333.5],[367,317.5],
      [377,296],[416,166],[418,154],[416,145],[411.5,138],[396,126],[376,114.5],[350,101.5],[320.5,89],[285.5,77.5]
    ],
  },

  // R09 — Silverstone Circuit (5891m, CW, 4 OFFICIAL 2026 STRAIGHT MODE ZONES)
  silverstone: {
    id: "silverstone",
    targetLengthM: 5891,
    roadWidth: 12,
    totalCorners: 18,
    pitSide: "RIGHT",
    treeDensity: 0.34,
    sunAngle: 0.72,
    skyPreset: "british_overcast",
    groundColor: "#4c703c",
    kerbPrimary: "#111827",
    kerbSecondary: "#f8fafc",
    scenerySeed: 202,
    pitOffsetD: 11,
    pitEntryFrac: 0.925,
    pitBoxStartFrac: 0.962,
    pitBoxEndFrac: 0.032,
    pitExitFrac: 0.068,
    overtakeDetectionFrac: 0.71,
    overtakeAeroZoneId: "SILV_A4",
    aeroZones: [
      { id: 'SILV_A1', startFrac: 0.968, endFrac: 0.033, isAccelZone: true },
      { id: 'SILV_A2', startFrac: 0.242, endFrac: 0.354, isAccelZone: true },
      { id: 'SILV_A3', startFrac: 0.514, endFrac: 0.578, isAccelZone: true },
      { id: 'SILV_A4', startFrac: 0.74, endFrac: 0.834, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.15,2.5],[0.3,5],[0.46,1],[0.58,4],[0.7,9],[0.84,3],[0.92,1]],
    grandstandsLeft: [[0.955,0.048],[0.365,0.425],[0.865,0.925]],
    grandstandsRight: [[0.96,0.042],[0.515,0.57],[0.6,0.655],[0.865,0.91]],
    tarmacRunoffs: [[0.045,0.095],[0.36,0.395],[0.895,0.945]],
    gravelTraps: [[0.145,0.205,"OUTSIDE"],[0.375,0.435,"LEFT"],[0.575,0.615,"LEFT"],[0.65,0.725,"OUTSIDE"],[0.84,0.885,"LEFT"]],
    extraBrakeZoneFracs: [0.148,0.372,0.848,0.898],
    controlPoints: [
      [0,0],[186.5,16],[220,14],[245.5,5.5],[262,-5],[282,-28],[294.5,-54],[304.5,-87],[318.5,-142.5],[333.5,-197.5],
      [342,-258],[345.5,-296],[350.5,-388],[352.5,-467],[355.5,-497.5],[367.5,-526.5],[389.5,-566.5],[399,-589.5],[398.5,-606.5],[394.5,-627],
      [363,-709.5],[361,-743],[365.5,-767],[377,-787.5],[408,-830.5],[415.5,-850.5],[416.5,-874],[411,-895],[392,-918.5],[367.5,-936],
      [334.5,-955],[308.5,-970],[290.5,-988],[269.5,-1023],[228,-1100],[1,-1515],[-73.5,-1630.5],[-95,-1658.5],[-111.5,-1673.5],[-131.5,-1683.5],
      [-152,-1688.5],[-171,-1687],[-192.5,-1682.5],[-210,-1674.5],[-226,-1662],[-239.5,-1642.5],[-243.5,-1634.5],[-263.5,-1591],[-286,-1551.5],[-310.5,-1519.5],
      [-327,-1499.5],[-346,-1479],[-378.5,-1446],[-452,-1359],[-459,-1354],[-469.5,-1353],[-479.5,-1358],[-510,-1385.5],[-520.5,-1389],[-531,-1388],
      [-540,-1384.5],[-552.5,-1372.5],[-566,-1359],[-582.5,-1337],[-595,-1313.5],[-603.5,-1289.5],[-610.5,-1262.5],[-611.5,-1251.5],[-609.5,-1240.5],[-603.5,-1230],
      [-589,-1207],[-365,-917.5],[-315,-853.5],[-304.5,-841.5],[-286,-829.5],[-264.5,-824.5],[-246.5,-823.5],[-222,-826],[-153,-836],[-130.5,-839],
      [-107,-840],[-80,-836],[-56,-830],[-34,-818],[108.5,-705.5],[118,-699.5],[129,-693.5],[141,-692.5],[150,-695.5],[158,-703],
      [163,-711],[187,-795.5],[194.5,-807.5],[204.5,-815],[216.5,-815.5],[229.5,-809.5],[237.5,-799.5],[242.5,-788.5],[252.5,-760.5],[261,-737.5],
      [267,-714.5],[270,-692],[272,-668.5],[270.5,-644],[265.5,-633],[253,-619],[-209,-200],[-221.5,-192],[-239,-183.5],[-260.5,-180.5],
      [-282.5,-183],[-305.5,-194],[-313.5,-203.5],[-319,-218.5],[-328.5,-294.5],[-333.5,-310],[-345,-322.5],[-362,-331],[-380.5,-333.5],[-401.5,-328],
      [-416,-318.5],[-424.5,-307],[-431.5,-293.5],[-433,-279],[-430,-263],[-418.5,-237.5],[-359,-120.5],[-340,-98],[-321.5,-79],[-294.5,-56.5],
      [-273,-41],[-245.5,-29.5],[-221.5,-22],[-171,-15.5]
    ],
  },

  // R10 — Spa-Francorchamps (7004m, CW, real 101m Ardennes elevation + Eau Rouge/Raidillon)
  spa: {
    id: "spa",
    targetLengthM: 7004,
    roadWidth: 12,
    totalCorners: 19,
    pitSide: "RIGHT",
    treeDensity: 0.92,
    sunAngle: 0.65,
    skyPreset: "ardennes_mist",
    groundColor: "#36582c",
    kerbPrimary: "#e10600",
    kerbSecondary: "#facc15",
    scenerySeed: 303,
    pitOffsetD: 11,
    pitEntryFrac: 0.938,
    pitBoxStartFrac: 0.97,
    pitBoxEndFrac: 0.024,
    pitExitFrac: 0.056,
    overtakeDetectionFrac: 0.19,
    overtakeAeroZoneId: "SPA_A1",
    aeroZones: [
      { id: 'SPA_A1', startFrac: 0.22, endFrac: 0.314, isAccelZone: true },
      { id: 'SPA_A2', startFrac: 0.77, endFrac: 0.85, isAccelZone: true },
      { id: 'SPA_A3', startFrac: 0.96, endFrac: 0.025, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.034,4],[0.08,-10],[0.122,-24],[0.18,18],[0.222,29],[0.325,77],[0.36,68],[0.415,42],[0.45,28],[0.52,12],[0.62,2],[0.69,-16],[0.78,-6],[0.86,2],[0.943,1]],
    grandstandsLeft: [[0.96,0.03],[0.095,0.13],[0.915,0.95]],
    grandstandsRight: [[0.968,0.026],[0.038,0.068],[0.105,0.14]],
    tarmacRunoffs: [[0.03,0.055],[0.925,0.955]],
    gravelTraps: [[0.045,0.075,"LEFT"],[0.095,0.145,"RIGHT"],[0.322,0.365,"LEFT"],[0.405,0.46,"LEFT"],[0.515,0.565,"RIGHT"],[0.62,0.675,"LEFT"],[0.91,0.945,"LEFT"]],
    extraBrakeZoneFracs: [0.033,0.325,0.408,0.52,0.942],
    controlPoints: [
      [0,0],[-113.5,197],[-114.5,206],[-109.5,213.5],[-99,217.5],[-87.5,214],[-50,195.5],[40.5,152],[84,125.5],[129.5,92],
      [170,58.5],[202.5,23.5],[376,-182],[388,-193.5],[409,-206.5],[446.5,-230.5],[462.5,-246.5],[476.5,-268.5],[485.5,-288],[491,-310.5],
      [496,-351.5],[499,-366.5],[504,-380],[514,-397.5],[599.5,-533.5],[654,-620],[669,-652.5],[678.5,-676.5],[690,-715],[758.5,-952],
      [863.5,-1312],[887.5,-1398.5],[889,-1412.5],[886.5,-1428],[878,-1440.5],[866,-1451],[850.5,-1459.5],[841,-1468.5],[835,-1478.5],[830,-1494.5],
      [830.5,-1510],[851.5,-1603.5],[851,-1619.5],[848,-1634],[836.5,-1650],[823,-1661],[584,-1825],[569,-1831.5],[553.5,-1832],[538,-1827.5],
      [524.5,-1818],[515.5,-1804.5],[512,-1791],[511,-1776.5],[515.5,-1762.5],[524,-1748.5],[536,-1739],[640.5,-1674.5],[652,-1663],[658,-1651.5],
      [660.5,-1638],[659.5,-1621.5],[616,-1495.5],[603,-1444],[572,-1285],[557,-1193.5],[553.5,-1178],[546,-1161.5],[536,-1148],[521,-1133.5],
      [504,-1122.5],[486,-1115],[466.5,-1112],[404,-1107.5],[380,-1110.5],[358,-1116.5],[336,-1126],[318,-1138],[297,-1157],[283.5,-1176.5],
      [269,-1204],[209.5,-1351],[156.5,-1482],[145.5,-1502],[132,-1516.5],[113.5,-1526.5],[95,-1532],[78,-1532.5],[60.5,-1529],[46,-1522],
      [21.5,-1506.5],[5.5,-1499.5],[-13.5,-1496.5],[-33,-1498.5],[-50.5,-1504],[-65.5,-1514.5],[-75.5,-1526.5],[-87,-1543],[-184,-1694],[-193.5,-1703],
      [-205.5,-1709],[-219.5,-1712],[-235.5,-1711],[-249.5,-1705],[-315,-1657.5],[-353.5,-1629.5],[-363,-1617],[-373,-1601.5],[-379,-1587],[-383,-1570],
      [-384,-1552],[-381,-1531],[-374.5,-1512.5],[-365.5,-1489],[-352.5,-1453.5],[-330,-1413.5],[-305,-1378.5],[-267.5,-1336.5],[-204.5,-1275.5],[-167.5,-1247],
      [-136,-1228.5],[26,-1145],[49.5,-1130],[71.5,-1113],[92,-1093.5],[109.5,-1073],[126,-1051],[148,-1011],[165.5,-972.5],[206,-883],
      [213,-864],[217,-843],[218,-817],[214,-793.5],[190,-732.5],[164,-665.5],[132.5,-581.5],[124.5,-550.5],[117,-513],[112.5,-479],
      [109.5,-449.5],[100,-314.5],[102,-306],[107.5,-299.5],[115.5,-297.5],[130,-299.5],[144.5,-299.5],[154.5,-297.5],[161.5,-290],[163,-282],
      [159,-271],[107.5,-187]
    ],
  },

  // R11 — Hungaroring, Budapest (4381m, CW, twisty high-downforce bowl)
  budapest: {
    id: "budapest",
    targetLengthM: 4381,
    roadWidth: 11.5,
    totalCorners: 14,
    pitSide: "RIGHT",
    treeDensity: 0.65,
    sunAngle: 0.98,
    skyPreset: "italian_sun",
    groundColor: "#5c6b3a",
    kerbPrimary: "#e10600",
    kerbSecondary: "#22c55e",
    scenerySeed: 1101,
    pitOffsetD: 10.6,
    pitEntryFrac: 0.92,
    pitBoxStartFrac: 0.958,
    pitBoxEndFrac: 0.042,
    pitExitFrac: 0.08,
    overtakeDetectionFrac: 0.88,
    overtakeAeroZoneId: "HUN_A1",
    aeroZones: [
      { id: 'HUN_A1', startFrac: 0.902, endFrac: 0.065, isAccelZone: true },
      { id: 'HUN_A2', startFrac: 0.258, endFrac: 0.322, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.08,-4],[0.2,-10],[0.32,20],[0.45,24],[0.6,12],[0.76,4],[0.88,0]],
    grandstandsLeft: [[0.94,0.072],[0.805,0.89]],
    grandstandsRight: [[0.95,0.062],[0.085,0.145]],
    gravelTraps: [[0.075,0.13,"LEFT"],[0.215,0.265,"RIGHT"],[0.46,0.525,"OUTSIDE"],[0.855,0.915,"LEFT"]],
    extraBrakeZoneFracs: [0.08,0.21,0.47,0.745,0.88],
    controlPoints: [
      [0,0],[-200,158.5],[-259,204.5],[-264.5,213.5],[-267.5,222.5],[-266.5,232],[-262.5,240],[-257,245],[-249,249],[-238,250.5],
      [-221.5,250.5],[-176,249.5],[-145,244],[-117,236],[-88,224.5],[-65.5,212],[-49,200.5],[114.5,72],[126.5,66],[138,63.5],
      [149.5,63.5],[159,66.5],[169,70],[177,76.5],[183.5,83.5],[188,90.5],[192,100],[193.5,113],[193,120],[189.5,130],
      [186.5,140],[139.5,218.5],[135,233],[134,244.5],[136.5,254.5],[140,267],[144.5,278.5],[196,380.5],[287.5,564.5],[304,594],
      [323.5,619.5],[347,647],[352,654.5],[355.5,662.5],[356.5,671.5],[354,681.5],[312,837.5],[311.5,849.5],[312.5,861],[315.5,872.5],
      [320.5,883.5],[329.5,892.5],[340,900],[351,906],[362.5,908],[376,907.5],[389.5,904.5],[405.5,897.5],[423.5,886],[436.5,877],
      [451.5,866.5],[467.5,854],[487.5,833],[573,741.5],[577,732.5],[578.5,725.5],[578,718.5],[573.5,712],[566.5,705.5],[560.5,699.5],
      [558.5,694.5],[559,685],[561,674.5],[592,558.5],[599,543],[603.5,536.5],[608.5,531],[615,525.5],[623.5,523],[638.5,520],
      [703,510.5],[716,505.5],[724.5,499.5],[731.5,494],[738,484],[740,475],[743,464.5],[743,453],[740.5,440.5],[724.5,328.5],
      [724,308.5],[725.5,296],[729,283.5],[734,270.5],[797,170.5],[803.5,155.5],[804.5,145],[805,135.5],[803.5,125],[801.5,114.5],
      [797,105],[790,95.5],[681.5,-25],[585,-136],[552,-172.5],[544,-177.5],[536.5,-178.5],[529.5,-177.5],[523,-173.5],[517,-168],
      [451,-94],[440.5,-83.5],[390.5,-43],[381.5,-38],[372.5,-34.5],[362,-33],[352.5,-34],[340,-40],[332.5,-48],[327,-57],
      [324,-65],[323.5,-75.5],[324.5,-85.5],[329,-95.5],[335,-103.5],[434,-182.5],[452,-199],[457.5,-208],[461.5,-220.5],[463,-235],
      [462,-248.5],[457.5,-260],[452,-271],[443.5,-280.5],[430,-289.5],[415.5,-295],[400,-297],[383.5,-295],[369,-289.5],[355.5,-280]
    ],
  },

  // R12 — Circuit Zandvoort (4259m, CW, BANKED DUNES: Hugenholtz -16.6°, Luyendyk +17.2°)
  zandvoort: {
    id: "zandvoort",
    targetLengthM: 4259,
    roadWidth: 11,
    totalCorners: 14,
    pitSide: "RIGHT",
    treeDensity: 0.16,
    sunAngle: 0.68,
    skyPreset: "dunes_overcast",
    groundColor: "#a6986c",
    kerbPrimary: "#f97316",
    kerbSecondary: "#f8fafc",
    scenerySeed: 1201,
    pitOffsetD: 10.2,
    pitEntryFrac: 0.935,
    pitBoxStartFrac: 0.968,
    pitBoxEndFrac: 0.042,
    pitExitFrac: 0.08,
    overtakeDetectionFrac: 0.89,
    overtakeAeroZoneId: "ZAN_A1",
    aeroZones: [
      { id: 'ZAN_A1', startFrac: 0.938, endFrac: 0.08, isAccelZone: true },
      { id: 'ZAN_A2', startFrac: 0.63, endFrac: 0.72, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.094,1],[0.21,6],[0.31,12],[0.416,15],[0.54,7],[0.65,3],[0.745,7],[0.87,2],[0.935,0]],
    bankZones: [[0.2,0.236,-0.29],[0.87,0.938,0.3]],
    grandstandsLeft: [[0.945,0.068],[0.715,0.79]],
    grandstandsRight: [[0.955,0.058],[0.095,0.165]],
    gravelTraps: [[0.085,0.135,"LEFT"],[0.205,0.245,"RIGHT"],[0.41,0.47,"LEFT"],[0.54,0.61,"OUTSIDE"],[0.735,0.785,"LEFT"]],
    extraBrakeZoneFracs: [0.092,0.205,0.49,0.742],
    controlPoints: [
      [0,0],[109,262],[150.5,358],[160,368.5],[172.5,374.5],[186.5,376],[199.5,373.5],[211.5,365.5],[220,355],[224.5,342],
      [224.5,328],[212.5,300],[178,216.5],[167,177.5],[162.5,137],[165,99],[161,83.5],[152.5,73.5],[135.5,59.5],[117.5,52.5],
      [67,33],[54,23],[50.5,8.5],[50,-4],[55,-17.5],[65,-27],[77,-31.5],[96,-31.5],[188.5,-2],[231.5,6],
      [268.5,7],[301,5],[332,-0.5],[354,-7],[390.5,-15],[423.5,-17.5],[447.5,-13],[476,-5.5],[510,11.5],[550,38],
      [577.5,50.5],[601.5,57.5],[633.5,61],[659,60.5],[764,54],[788.5,48.5],[811,37.5],[827,24],[837,9.5],[847,-7],
      [852.5,-26.5],[854,-46.5],[852,-66.5],[846.5,-86.5],[833.5,-108.5],[785.5,-174],[767.5,-203],[727,-289.5],[708,-296],[684,-299],
      [661,-298],[634,-293.5],[606,-284],[576,-269.5],[546.5,-248.5],[528,-228.5],[524.5,-216],[527.5,-203],[539,-186.5],[555.5,-176],
      [579.5,-167.5],[620.5,-161],[660,-151],[696,-137.5],[715.5,-123.5],[723,-107],[724,-88.5],[718,-70.5],[701,-54],[686,-48.5],
      [608.5,-39.5],[530.5,-39.5],[447,-49.5],[377,-67],[333.5,-80.5],[285.5,-98.5],[239.5,-117.5],[202.5,-139.5],[188.5,-145.5],[179,-143.5],
      [169.5,-131],[160,-113],[146.5,-104.5],[129,-104],[112.5,-111.5],[103.5,-123.5],[99,-136.5],[103.5,-163],[141,-381],[142,-395.5],
      [137.5,-410.5],[131,-423.5],[124.5,-431.5],[108.5,-442],[91.5,-446],[19,-447],[4.5,-446.5],[-17,-443],[-39,-436],[-57.5,-427.5],
      [-82,-408.5],[-97.5,-387.5],[-108.5,-369.5],[-116.5,-345],[-119,-324],[-116.5,-289],[-110,-264.5],[-5.5,-13]
    ],
  },

  // R13 — Autodromo Nazionale Monza (5793m, CW, 3 high-speed SM zones)
  monza: {
    id: "monza",
    targetLengthM: 5793,
    roadWidth: 12,
    totalCorners: 11,
    pitSide: "RIGHT",
    treeDensity: 0.85,
    sunAngle: 0.95,
    skyPreset: "italian_sun",
    groundColor: "#3f6a34",
    kerbPrimary: "#e10600",
    kerbSecondary: "#f8fafc",
    scenerySeed: 101,
    pitOffsetD: 11,
    pitEntryFrac: 0.93,
    pitBoxStartFrac: 0.968,
    pitBoxEndFrac: 0.042,
    pitExitFrac: 0.088,
    overtakeDetectionFrac: 0.88,
    overtakeAeroZoneId: "MONZA_A1",
    aeroZones: [
      { id: 'MONZA_A1', startFrac: 0.905, endFrac: 0.096, isAccelZone: true },
      { id: 'MONZA_A2', startFrac: 0.528, endFrac: 0.62, isAccelZone: true },
      { id: 'MONZA_A3', startFrac: 0.674, endFrac: 0.822, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.11,1],[0.25,4],[0.39,11],[0.45,12],[0.55,6],[0.65,2],[0.8,0],[0.9,0]],
    grandstandsLeft: [[0.945,0.075],[0.095,0.125],[0.835,0.9]],
    grandstandsRight: [[0.955,0.065],[0.1,0.125],[0.62,0.655]],
    tarmacRunoffs: [[0.095,0.12],[0.315,0.345]],
    gravelTraps: [[0.105,0.145,"LEFT"],[0.318,0.355,"RIGHT"],[0.385,0.46,"LEFT"],[0.625,0.675,"OUTSIDE"],[0.83,0.905,"LEFT"]],
    extraBrakeZoneFracs: [0.105,0.322,0.388,0.442,0.628,0.834],
    controlPoints: [
      [0,0],[36.5,426.5],[53,605],[55,612.5],[60,616.5],[66.5,617.5],[74.5,616.5],[81.5,616],[88.5,616.5],[93,620],
      [97,625.5],[98,630],[98,635.5],[72,733],[68.5,759.5],[67,783.5],[69,809.5],[78.5,936.5],[82,957.5],[86.5,976.5],
      [93.5,997.5],[103,1020],[113.5,1041.5],[129,1066.5],[145,1086.5],[167,1109.5],[190.5,1130],[216.5,1148.5],[245,1164.5],[276.5,1180.5],
      [308.5,1191.5],[343.5,1201],[383,1208],[423.5,1211.5],[581.5,1225],[775.5,1236.5],[787,1237.5],[793,1241],[798,1246],[804,1268.5],
      [807,1274.5],[811.5,1279],[819.5,1281.5],[845.5,1286],[874.5,1292.5],[915,1305.5],[1096,1366],[1111.5,1369.5],[1126.5,1369.5],[1140.5,1367],
      [1151,1362.5],[1160.5,1357],[1169.5,1350.5],[1181,1338],[1187.5,1328.5],[1192.5,1316.5],[1194.5,1303],[1202.5,1217.5],[1217,1071.5],[1216.5,1058.5],
      [1214.5,1050],[1210.5,1042.5],[1204.5,1037.5],[1193.5,1030],[1075,966.5],[979,913],[919,880],[890,863.5],[857,840.5],[833.5,823],
      [813.5,805],[708.5,715.5],[634,648.5],[476,511],[381,428],[368.5,415],[363,406.5],[362.5,398.5],[362.5,388.5],[365.5,366.5],
      [366.5,354.5],[366.5,337.5],[365,328],[361.5,316],[356,302],[346.5,287.5],[334,273],[320,261],[308.5,252.5],[302.5,245.5],
      [298,236],[293.5,219],[284,140.5],[274,56.5],[195.5,-696],[192,-723],[189,-735.5],[182.5,-748.5],[174,-759],[163.5,-768.5],
      [149.5,-778],[134,-783.5],[116,-786.5],[100.5,-785.5],[86.5,-782.5],[69.5,-776],[53.5,-769],[41.5,-760.5],[27.5,-749.5],[11,-732.5],
      [0,-717],[-9.5,-700],[-18,-680.5],[-25.5,-658.5],[-31.5,-636],[-34.5,-617],[-37.5,-587.5],[-38,-558.5],[-38.5,-531],[-40,-476],
      [-41,-428],[-40,-376],[-34,-308],[-11.5,-92]
    ],
  },

  // R14 — Madring IFEMA Circuit, Madrid (5474m, CW, 2026 Debut, La Monumental 13.5° + 2 M-11 tunnels)
  madrid: {
    id: "madrid",
    targetLengthM: 5474,
    roadWidth: 11.5,
    totalCorners: 22,
    pitSide: "RIGHT",
    treeDensity: 0.2,
    sunAngle: 0.96,
    skyPreset: "italian_sun",
    groundColor: "#7d6e58",
    kerbPrimary: "#e10600",
    kerbSecondary: "#facc15",
    scenerySeed: 1401,
    pitOffsetD: 10.6,
    pitEntryFrac: 0.928,
    pitBoxStartFrac: 0.962,
    pitBoxEndFrac: 0.032,
    pitExitFrac: 0.068,
    overtakeDetectionFrac: 0.9,
    overtakeAeroZoneId: "MAD_A1",
    aeroZones: [
      { id: 'MAD_A1', startFrac: 0.935, endFrac: 0.026, isAccelZone: true },
      { id: 'MAD_A2', startFrac: 0.088, endFrac: 0.15, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.08,1],[0.18,-4],[0.24,2],[0.34,6],[0.42,8],[0.46,11],[0.52,7],[0.64,-4],[0.76,1],[0.88,0]],
    bankZones: [[0.418,0.51,0.236]],
    tunnels: [[0.172,0.195],[0.63,0.655]],
    grandstandsLeft: [[0.945,0.045],[0.418,0.515]],
    grandstandsRight: [[0.955,0.038],[0.68,0.77]],
    tarmacRunoffs: [[0.035,0.085],[0.825,0.89]],
    gravelTraps: [[0.42,0.51,"LEFT"],[0.56,0.61,"OUTSIDE"]],
    extraBrakeZoneFracs: [0.036,0.236,0.306,0.562,0.69,0.835],
    controlPoints: [
      [0,0],[-187,-32.5],[-198.5,-39.5],[-200,-82],[-205.5,-88.5],[-236,-94],[-271,-99.5],[-302,-97.5],[-340,-82],[-367.5,-56],
      [-511,173],[-589,293],[-612,340.5],[-626.5,372.5],[-633,392.5],[-649.5,453],[-656.5,518],[-654,567],[-647.5,619.5],[-629,669.5],
      [-610.5,700],[-603,710.5],[-603,719],[-613.5,725],[-622,733.5],[-621,744],[-613.5,754.5],[-609,766.5],[-611.5,791],[-624.5,836],
      [-635.5,866.5],[-652,891.5],[-665.5,910],[-672.5,931.5],[-692,1008.5],[-702.5,1037.5],[-715.5,1051.5],[-716,1061.5],[-705,1070],[-685,1085],
      [-674.5,1102],[-674.5,1119],[-681.5,1140],[-712.5,1196.5],[-714.5,1212],[-716,1318.5],[-713,1360],[-700.5,1377.5],[-673.5,1398.5],[-643,1423],
      [-631.5,1446.5],[-632,1474.5],[-635.5,1491.5],[-672.5,1580],[-676.5,1609.5],[-674,1639.5],[-661,1666.5],[-641.5,1689.5],[-611.5,1704.5],[-579.5,1709.5],
      [-545,1707.5],[-511,1690.5],[-478.5,1661.5],[-458.5,1628.5],[-453,1590],[-455.5,1555],[-469,1518.5],[-489.5,1483],[-500,1466],[-602,1339.5],
      [-652.5,1262.5],[-656.5,1249],[-653,1230],[-631.5,1210],[-558.5,1159.5],[-529,1133.5],[-516,1112],[-510,1090],[-510,980.5],[-506,959.5],
      [-494.5,934],[-477,908],[-458.5,888],[-433.5,872.5],[-403.5,863],[-267.5,863],[-244,873.5],[-220,887],[-208,890],[-197.5,880.5],
      [-160.5,825.5],[-114.5,745],[-105,724.5],[-93.5,707.5],[-72,694],[-51,690.5],[29.5,701],[67.5,700],[106.5,687],[132.5,661.5],
      [144.5,638],[189,391.5],[193.5,361],[199,346.5],[215,344.5],[238.5,362],[252.5,365.5],[347.5,377],[356.5,368],[375,306],
      [394.5,225],[413,117],[415,89],[399.5,71],[375.5,65.5]
    ],
  },

  // R15 — Baku City Circuit (6003m, CCW, STREET, Old City +25m climb + 2.2km Caspian blast)
  baku: {
    id: "baku",
    targetLengthM: 6003,
    roadWidth: 10,
    totalCorners: 20,
    pitSide: "LEFT",
    isStreet: true,
    treeDensity: 0.1,
    sunAngle: 0.86,
    skyPreset: "italian_sun",
    groundColor: "#5c6b7a",
    kerbPrimary: "#e10600",
    kerbSecondary: "#f8fafc",
    scenerySeed: 1501,
    pitOffsetD: 9,
    pitWidth: 4,
    pitEntryFrac: 0.94,
    pitBoxStartFrac: 0.97,
    pitBoxEndFrac: 0.024,
    pitExitFrac: 0.058,
    overtakeDetectionFrac: 0.81,
    overtakeAeroZoneId: "BAK_A1",
    aeroZones: [
      { id: 'BAK_A1', startFrac: 0.828, endFrac: 0.02, isAccelZone: true },
      { id: 'BAK_A2', startFrac: 0.098, endFrac: 0.22, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.3,0],[0.39,4],[0.44,18],[0.47,25],[0.52,16],[0.58,4],[0.62,0],[0.95,0]],
    grandstandsLeft: [[0.94,0.04],[0.05,0.095]],
    grandstandsRight: [[0.95,0.032],[0.515,0.56]],
    tarmacRunoffs: [[0.03,0.065],[0.225,0.265]],
    extraBrakeZoneFracs: [0.03,0.084,0.23,0.398,0.602,0.662],
    controlPoints: [
      [0,0],[150.5,64],[158.5,70.5],[163.5,79.5],[164.5,88.5],[162,101.5],[122.5,186],[80,280],[37,376.5],[30,381],
      [21,382.5],[-123,325],[-299,257.5],[-539.5,150],[-747,56],[-764.5,46],[-768.5,24],[-691.5,-163],[-692,-175],[-744.5,-199],
      [-848.5,-243],[-919,-285.5],[-959.5,-310.5],[-976.5,-331.5],[-976,-354],[-966,-380.5],[-969.5,-393],[-982.5,-406],[-1118,-508.5],[-1213,-581],
      [-1252.5,-610],[-1266,-620.5],[-1278.5,-621],[-1288.5,-608.5],[-1340.5,-461],[-1348.5,-438],[-1357.5,-435],[-1370,-439],[-1387,-430],[-1400.5,-423.5],
      [-1426,-425],[-1441,-423],[-1448.5,-417],[-1452.5,-402],[-1462,-372.5],[-1472,-358.5],[-1486.5,-359.5],[-1546,-381],[-1600,-402.5],[-1719,-458.5],
      [-1806.5,-510.5],[-1828,-527],[-1841,-552],[-1864.5,-630.5],[-1891.5,-726],[-1893,-744],[-1881,-941.5],[-1882.5,-960],[-1877.5,-970],[-1676.5,-1075],
      [-1641.5,-1091.5],[-1602,-1111],[-1575,-1121.5],[-1561,-1118.5],[-1548,-1099],[-1522,-1051],[-1493.5,-998.5],[-1467,-948],[-1460,-938.5],[-1314.5,-807],
      [-1293.5,-787.5],[-1281,-758.5],[-1265,-659.5],[-1260,-638],[-1248,-621.5],[-1223.5,-603],[-1024.5,-450.5],[-988,-424.5],[-966,-412],[-901,-382],
      [-760.5,-322.5],[-624.5,-263.5],[-490.5,-206.5],[-387,-162.5],[-153,-63.5]
    ],
  },

  // R16 — Sepang International Circuit, Malaysia (5543m, CW, 14m wide, twin straights)
  sepang: {
    id: "sepang",
    targetLengthM: 5543,
    roadWidth: 14,
    totalCorners: 15,
    pitSide: "RIGHT",
    treeDensity: 0.88,
    sunAngle: 0.9,
    skyPreset: "tropical_humid",
    groundColor: "#2d5c32",
    kerbPrimary: "#e10600",
    kerbSecondary: "#f8fafc",
    scenerySeed: 1601,
    pitOffsetD: 12.2,
    pitEntryFrac: 0.93,
    pitBoxStartFrac: 0.966,
    pitBoxEndFrac: 0.038,
    pitExitFrac: 0.075,
    overtakeDetectionFrac: 0.71,
    overtakeAeroZoneId: "SEP_A2",
    aeroZones: [
      { id: 'SEP_A1', startFrac: 0.896, endFrac: 0.046, isAccelZone: true },
      { id: 'SEP_A2', startFrac: 0.725, endFrac: 0.86, isAccelZone: true },
      { id: 'SEP_A3', startFrac: 0.443, endFrac: 0.506, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.06,2],[0.15,8],[0.25,18],[0.38,10],[0.5,4],[0.62,12],[0.72,2],[0.86,0],[0.95,0]],
    grandstandsLeft: [[0.945,0.06],[0.87,0.935]],
    grandstandsRight: [[0.955,0.05],[0.07,0.13]],
    gravelTraps: [[0.065,0.115,"LEFT"],[0.23,0.285,"LEFT"],[0.515,0.585,"OUTSIDE"],[0.868,0.925,"LEFT"]],
    extraBrakeZoneFracs: [0.062,0.235,0.52,0.875],
    controlPoints: [
      [0,0],[-300,-24.5],[-314,-23.5],[-326.5,-17],[-335,-8.5],[-339.5,4],[-340,17.5],[-335,32],[-323.5,43],[-307.5,48],
      [-289,44],[-255,32],[-243.5,34],[-234,43.5],[-230.5,55],[-234,70],[-244,85.5],[-267.5,114],[-277.5,131.5],[-284,152],
      [-287,172.5],[-287,196],[-281,254],[-272,281],[-257.5,308.5],[-243.5,326.5],[-221,346.5],[-197.5,361.5],[-173,370.5],[-36,415],
      [67,455.5],[136,485],[180,505],[195.5,511],[207,510.5],[217,504.5],[220.5,492],[239.5,386],[251.5,331.5],[267.5,265.5],
      [280,240],[293,221.5],[316.5,203],[339,191],[362,185.5],[384.5,184.5],[410,188],[436,198.5],[454.5,211.5],[490.5,250],
      [508,260.5],[536,270],[559.5,270.5],[583,267.5],[602,260],[618.5,246.5],[820.5,18],[821.5,6.5],[817,-6],[782.5,-82.5],
      [772,-90],[760,-92.5],[575.5,-103],[402.5,-123.5],[308,-139],[299,-146],[296,-158],[304,-171.5],[371.5,-209],[386.5,-223.5],
      [396.5,-245.5],[402,-268.5],[401,-301],[396.5,-328],[390.5,-354.5],[374.5,-389],[350.5,-423.5],[337,-432],[324.5,-434],[310,-431.5],
      [298.5,-424],[87.5,-251],[72.5,-245.5],[53.5,-244.5],[32.5,-249.5],[-44.5,-289],[-65,-295.5],[-89.5,-298.5],[-111,-298.5],[-151,-291],
      [-178,-280],[-196,-266],[-219.5,-235],[-228,-212],[-229,-198],[-219,-182],[-198,-173],[640.5,-20],[652.5,-9.5],[661,10.5],
      [656.5,27.5],[641.5,43],[616.5,47]
    ],
  },

  // R17 — Marina Bay Street Circuit, Singapore (4928m, CCW — sg-2008 reversed to real racing direction!)
  singapore: {
    id: "singapore",
    targetLengthM: 4928,
    roadWidth: 10.5,
    totalCorners: 19,
    pitSide: "LEFT",
    isStreet: true,
    treeDensity: 0.14,
    sunAngle: 0.12,
    skyPreset: "night_street",
    groundColor: "#1f2b38",
    kerbPrimary: "#e10600",
    kerbSecondary: "#f8fafc",
    scenerySeed: 1701,
    pitOffsetD: 9.2,
    pitWidth: 4,
    pitEntryFrac: 0.935,
    pitBoxStartFrac: 0.968,
    pitBoxEndFrac: 0.036,
    pitExitFrac: 0.072,
    overtakeDetectionFrac: 0.17,
    overtakeAeroZoneId: "SGP_A2",
    aeroZones: [
      { id: 'SGP_A1', startFrac: 0.958, endFrac: 0.048, isAccelZone: true },
      { id: 'SGP_A2', startFrac: 0.192, endFrac: 0.252, isAccelZone: true },
      { id: 'SGP_A3', startFrac: 0.612, endFrac: 0.68, isAccelZone: true },
      { id: 'SGP_A4', startFrac: 0.772, endFrac: 0.842, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.3,1],[0.54,3.5],[0.62,1.5],[0.78,0.5],[0.95,0]],
    grandstandsLeft: [[0.945,0.055],[0.775,0.855]],
    grandstandsRight: [[0.955,0.048],[0.26,0.32]],
    tarmacRunoffs: [[0.055,0.1],[0.265,0.31]],
    extraBrakeZoneFracs: [0.06,0.27,0.595,0.855],
    controlPoints: [
      [0,0],[-21,151],[-31,270],[-34.5,284],[-41,293],[-53.5,298],[-77.5,295.5],[-97,301],[-120,312],[-130,320.5],
      [-135.5,328],[-141.5,335.5],[-152,348],[-161.5,350.5],[-172.5,349.5],[-185,337],[-194.5,315.5],[-199.5,262],[-199.5,238],[-196.5,219],
      [-191,204],[-182,185.5],[-150.5,98],[-140,44],[-137.5,4.5],[-140,-12],[-149.5,-29.5],[-164.5,-40.5],[-183,-49],[-197,-51.5],
      [-561,-30.5],[-590.5,-25],[-632.5,-9],[-891,139.5],[-900,144.5],[-915.5,151.5],[-924,148.5],[-932.5,135.5],[-981.5,53.5],[-1017.5,-17],
      [-1024,-28.5],[-1030.5,-30.5],[-1039,-26],[-1131,69.5],[-1153.5,85],[-1171,96],[-1191,92],[-1197,87],[-1211.5,73.5],[-1227,45.5],
      [-1315,-111],[-1383,-232.5],[-1400,-261],[-1399.5,-276],[-1396.5,-293.5],[-1390.5,-306],[-1374,-320.5],[-1352.5,-335.5],[-1335,-346.5],[-1314.5,-353.5],
      [-1303,-357.5],[-1300,-365],[-1306,-376.5],[-1308.5,-387],[-1310,-400.5],[-1301,-429.5],[-1293,-441],[-1279,-454.5],[-1257,-474.5],[-1213,-509.5],
      [-1203.5,-518.5],[-1195,-537.5],[-1183.5,-554],[-1171.5,-568.5],[-1167,-570.5],[-1157,-570.5],[-1148.5,-568.5],[-1141.5,-564],[-1138,-559],[-1135.5,-554],
      [-1085.5,-300.5],[-1061,-175],[-1051.5,-133.5],[-1033,-78],[-1026.5,-71.5],[-1017,-65],[-1004,-63],[-993.5,-64.5],[-986.5,-70.5],[-943,-107],
      [-841.5,-195.5],[-816.5,-208],[-792.5,-214.5],[-758,-218.5],[-471.5,-233.5],[-370,-239.5],[-350,-240],[-331,-241],[-327.5,-247],[-328,-258],
      [-327,-276.5],[-319.5,-295.5],[-311,-305],[-300,-311.5],[-282.5,-316],[-144.5,-330.5],[-55.5,-335.5],[-36,-336.5],[-27.5,-335.5],[-21,-332],
      [-14.5,-323.5],[21,-270],[28.5,-258],[31.5,-244],[28.5,-216]
    ],
  },

  // R18 — Circuit of The Americas, Austin (5513m, CCW, real 41m elevation w/ steep T1 blind climb!)
  austin: {
    id: "austin",
    targetLengthM: 5513,
    roadWidth: 12.5,
    totalCorners: 20,
    pitSide: "LEFT",
    treeDensity: 0.3,
    sunAngle: 0.94,
    skyPreset: "italian_sun",
    groundColor: "#7b6b4b",
    kerbPrimary: "#e10600",
    kerbSecondary: "#3b82f6",
    scenerySeed: 1801,
    pitOffsetD: 11.2,
    pitEntryFrac: 0.93,
    pitBoxStartFrac: 0.966,
    pitBoxEndFrac: 0.036,
    pitExitFrac: 0.072,
    overtakeDetectionFrac: 0.4,
    overtakeAeroZoneId: "AUS_A2",
    aeroZones: [
      { id: 'AUS_A1', startFrac: 0.925, endFrac: 0.05, isAccelZone: true },
      { id: 'AUS_A2', startFrac: 0.425, endFrac: 0.618, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.062,31],[0.116,27],[0.18,16],[0.255,2],[0.32,6],[0.411,-10],[0.52,2],[0.628,-2],[0.76,8],[0.86,2],[0.925,0]],
    grandstandsLeft: [[0.945,0.06],[0.63,0.7]],
    grandstandsRight: [[0.955,0.05],[0.055,0.105]],
    tarmacRunoffs: [[0.055,0.105],[0.63,0.705],[0.895,0.95]],
    gravelTraps: [[0.06,0.095,"RIGHT"],[0.405,0.445,"RIGHT"],[0.625,0.67,"RIGHT"]],
    extraBrakeZoneFracs: [0.058,0.41,0.626,0.855],
    controlPoints: [
      [0,0],[165,-131],[211,-162.5],[246,-183.5],[259.5,-189.5],[264.5,-191],[270,-190],[275,-187],[278.5,-182],[280.5,-177],
      [280,-171.5],[244,-69],[228,-21.5],[225,-6.5],[224.5,5.5],[225,20.5],[228,34],[233,51],[241,65.5],[249.5,78.5],
      [261.5,92.5],[274.5,101.5],[292.5,112.5],[388.5,172],[428,196.5],[436.5,205],[444,215],[450,223],[455.5,234.5],[459,244.5],
      [469.5,273],[476.5,282.5],[485,293.5],[496.5,300.5],[505.5,305.5],[528,314.5],[546,323],[556,331],[562.5,338.5],[568,349],
      [570.5,361.5],[574,383],[575.5,396.5],[579,411.5],[583.5,422.5],[589,433],[596.5,443.5],[604.5,453],[616.5,463.5],[630,473],
      [645,481.5],[661,488.5],[674.5,491.5],[686,492],[695,491.5],[710,487.5],[804.5,444],[813.5,440.5],[823.5,440.5],[831,443.5],
      [849.5,455],[872,472.5],[888,489],[904,510],[915.5,524],[926.5,532.5],[938.5,538],[947.5,540],[961,540],[975.5,535.5],
      [987,529.5],[996,520.5],[1001,514.5],[1006.5,506.5],[1011,497.5],[1018,490.5],[1025.5,487.5],[1033.5,487.5],[1204,524.5],[1215,528.5],
      [1222,532],[1227,537],[1326.5,657],[1414.5,762.5],[1448,805],[1461.5,830],[1462.5,836.5],[1461,842],[1457,845],[1452,849],
      [1446.5,850.5],[1440,850],[1431.5,848],[1249,790],[1122,754.5],[982,720.5],[814.5,687.5],[709.5,670],[612.5,656],[327,625],
      [295,619],[291,616.5],[289.5,611.5],[290,607],[294,601.5],[313,580.5],[378,492],[406.5,446],[408,439.5],[406.5,429.5],
      [402,422.5],[395,417.5],[388.5,416],[376.5,414.5],[323.5,418.5],[318.5,421],[314,425],[309.5,430.5],[305.5,437.5],[294.5,467],
      [290,478.5],[282.5,489],[248,524],[242.5,528.5],[236.5,531],[230,532],[196,535],[189,534.5],[185,532],[181,527.5],
      [179.5,521],[182,514],[248,400.5],[274.5,350.5],[277,337],[276.5,323.5],[274,312.5],[271,302],[264,281.5],[253.5,259],
      [246.5,250],[235.5,242],[222,235.5],[168,211],[157,208.5],[146.5,208],[126.5,209.5],[107.5,212],[89.5,218],[69.5,225.5],
      [52,236],[40,245],[32,258.5],[-30,345],[-78.5,405.5],[-85,411.5],[-92.5,415],[-102,417],[-110.5,416.5],[-122.5,413],
      [-137,408.5],[-148.5,404],[-349,317],[-360,309],[-364.5,302],[-367,294],[-364.5,288],[-360,283],[-354.5,278],[-249.5,194]
    ],
  },

  // R19 — Autódromo Hermanos Rodríguez, Mexico City (4304m, CW, 1.25km straight + Foro Sol stadium)
  mexico: {
    id: "mexico",
    targetLengthM: 4304,
    roadWidth: 12,
    totalCorners: 17,
    pitSide: "RIGHT",
    treeDensity: 0.48,
    sunAngle: 0.99,
    skyPreset: "italian_sun",
    groundColor: "#506b3f",
    kerbPrimary: "#e10600",
    kerbSecondary: "#16a34a",
    scenerySeed: 1901,
    pitOffsetD: 11,
    pitEntryFrac: 0.94,
    pitBoxStartFrac: 0.972,
    pitBoxEndFrac: 0.048,
    pitExitFrac: 0.095,
    overtakeDetectionFrac: 0.94,
    overtakeAeroZoneId: "MEX_A1",
    aeroZones: [
      { id: 'MEX_A1', startFrac: 0.975, endFrac: 0.255, isAccelZone: true },
      { id: 'MEX_A2', startFrac: 0.342, endFrac: 0.453, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.3,1],[0.6,2],[0.85,1],[0.95,0]],
    grandstandsLeft: [[0.945,0.095],[0.835,0.945]],
    grandstandsRight: [[0.955,0.085],[0.84,0.94]],
    tarmacRunoffs: [[0.265,0.325],[0.46,0.52]],
    gravelTraps: [[0.265,0.305,"LEFT"],[0.47,0.525,"OUTSIDE"],[0.725,0.775,"LEFT"]],
    extraBrakeZoneFracs: [0.266,0.478,0.845],
    controlPoints: [
      [0,0],[358.5,-49.5],[474.5,-64.5],[597,-75.5],[656,-83],[808.5,-104],[1073.5,-143.5],[1128.5,-154],[1137.5,-158],[1142.5,-162],
      [1145,-169],[1145.5,-175],[1135.5,-240],[1137,-246],[1140,-251],[1168,-266],[1176,-270.5],[1180.5,-277],[1180.5,-283.5],[1175,-324],
      [1166,-360.5],[1152.5,-396],[1137,-428],[1015,-633],[869,-861],[860,-876.5],[858.5,-886],[860.5,-893.5],[865,-899.5],[908.5,-926],
      [912.5,-930],[913.5,-937],[910,-942.5],[903,-949.5],[821.5,-1010.5],[813,-1014],[806.5,-1015],[800,-1013],[785.5,-1003.5],[782.5,-997.5],
      [782.5,-985],[820,-696],[819.5,-687],[815.5,-679],[810,-672],[801.5,-666],[758,-639.5],[742.5,-625],[733,-616],[723.5,-598],
      [714,-572],[704,-556.5],[692.5,-545.5],[680.5,-537.5],[663.5,-530.5],[529,-510],[514.5,-505.5],[505,-497.5],[500.5,-492.5],[497,-485],
      [479.5,-431.5],[474,-421],[465,-411],[443.5,-398],[344,-345],[315.5,-333],[274,-323],[-59.5,-275],[-66,-272.5],[-70,-268.5],
      [-73,-261.5],[-73.5,-252.5],[-79,-167.5],[-86,-109],[-88.5,-102],[-93.5,-97.5],[-100.5,-94.5],[-109,-95.5],[-118.5,-103.5],[-130,-121.5],
      [-137,-126.5],[-145,-129.5],[-154.5,-129],[-165,-124.5],[-177.5,-118.5],[-189,-115],[-245.5,-109],[-255,-106],[-259.5,-102],[-263,-95.5],
      [-263.5,-88.5],[-260,-72.5],[-252,-51],[-241.5,-33.5],[-226,-12],[-208,2.5],[-185,14],[-163.5,20],[-143,20.5],[-113.5,16.5]
    ],
  },

  // R20 — Autódromo José Carlos Pace, Interlagos (4309m, CCW, real 43m roller-coaster!)
  interlagos: {
    id: "interlagos",
    targetLengthM: 4309,
    roadWidth: 12,
    totalCorners: 15,
    pitSide: "LEFT",
    treeDensity: 0.45,
    sunAngle: 0.88,
    skyPreset: "ardennes_mist",
    groundColor: "#456b38",
    kerbPrimary: "#22c55e",
    kerbSecondary: "#facc15",
    scenerySeed: 2001,
    pitOffsetD: 11,
    pitEntryFrac: 0.925,
    pitBoxStartFrac: 0.962,
    pitBoxEndFrac: 0.04,
    pitExitFrac: 0.075,
    overtakeDetectionFrac: 0.88,
    overtakeAeroZoneId: "INT_A1",
    aeroZones: [
      { id: 'INT_A1', startFrac: 0.948, endFrac: 0.055, isAccelZone: true },
      { id: 'INT_A2', startFrac: 0.178, endFrac: 0.306, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.068,-5],[0.125,-22],[0.24,-14],[0.323,-8],[0.461,-36],[0.534,-43],[0.633,-36],[0.749,-33],[0.85,-18],[0.945,-2]],
    grandstandsLeft: [[0.93,0.062],[0.105,0.165]],
    grandstandsRight: [[0.94,0.055],[0.805,0.895]],
    gravelTraps: [[0.075,0.125,"RIGHT"],[0.32,0.38,"RIGHT"],[0.53,0.61,"OUTSIDE"]],
    extraBrakeZoneFracs: [0.078,0.322,0.532,0.748],
    controlPoints: [
      [0,0],[58.5,-225.5],[65,-249.5],[71,-263],[85,-284],[92.5,-289.5],[103,-294],[113,-294],[124.5,-291.5],[130.5,-288.5],
      [148.5,-272],[166.5,-252],[173.5,-247],[183,-243.5],[192,-243],[205.5,-247.5],[234,-265],[256.5,-274],[273.5,-278.5],[289,-280.5],
      [303,-281],[323.5,-279],[339.5,-275.5],[359,-268.5],[377,-258],[395,-244],[410,-228.5],[421.5,-212.5],[430,-197],[437,-180],
      [465,-88.5],[476.5,-42.5],[497,35.5],[521.5,135.5],[565,299],[580.5,357.5],[591.5,399],[596.5,418.5],[598.5,430.5],[597.5,442],
      [594.5,449.5],[588,458.5],[577,466.5],[564,472],[545,476],[488.5,487],[466.5,489.5],[453,488.5],[436.5,486],[420.5,481.5],
      [406.5,473],[393.5,465.5],[380,454.5],[367.5,440.5],[350,418.5],[292.5,341.5],[259,294.5],[230.5,254],[199,213],[182.5,190],
      [169.5,173],[161,163.5],[151,157.5],[137,152.5],[121.5,150.5],[98,151],[82.5,153.5],[70.5,157.5],[59.5,162.5],[40.5,172.5],
      [31,180.5],[25,189],[19,200.5],[14.5,217],[8.5,240.5],[4,262],[-2.5,302],[-3.5,318.5],[-3.5,335],[0.5,348],
      [7,354],[11.5,356.5],[17,358.5],[25,359.5],[33,357.5],[41.5,354],[64,336.5],[73.5,331.5],[80.5,328.5],[88,327],
      [95,326],[103,327],[113.5,331],[126,341.5],[133,351.5],[137,363],[137.5,373],[136,384],[131.5,393],[122,407],
      [113,416],[81.5,446.5],[65.5,465],[54.5,481],[46.5,503],[40,530.5],[37.5,546.5],[36,561.5],[37,573.5],[41.5,582],
      [45.5,587],[52,589],[57.5,590.5],[64,589.5],[72,586],[110.5,543],[143.5,506.5],[149,502],[161.5,493.5],[172.5,488.5],
      [182,485.5],[193.5,484],[204.5,482.5],[216.5,482.5],[236,485.5],[250.5,490],[266.5,499],[282.5,512],[291,523.5],[300.5,536.5],
      [326,576],[354,623],[386,673.5],[388,679.5],[388.5,687],[386.5,693.5],[382.5,701.5],[375.5,708],[359,716.5],[335,725],
      [286,743.5],[276.5,746],[264,748],[239.5,745.5],[218,741.5],[170.5,731.5],[155,726],[123.5,713.5],[108,706.5],[71.5,687],
      [57,677],[44.5,666],[32,654.5],[21.5,642.5],[12.5,628],[4,610],[-2.5,591],[-13.5,551.5],[-25,502.5],[-32.5,456],
      [-45.5,406],[-54,369],[-61.5,343],[-64,324],[-64.5,298.5],[-63,268.5],[-59.5,245.5],[-54,219],[-44,181],[-15,60.5]
    ],
  },

  // R21 — Las Vegas Strip Circuit (6201m, CCW, COLD NIGHT STREET, 1.9km Strip blast)
  lasvegas: {
    id: "lasvegas",
    targetLengthM: 6201,
    roadWidth: 12,
    totalCorners: 17,
    pitSide: "LEFT",
    isStreet: true,
    treeDensity: 0,
    sunAngle: 0.08,
    skyPreset: "night_street",
    groundColor: "#1a1b26",
    kerbPrimary: "#e10600",
    kerbSecondary: "#f43f8e",
    scenerySeed: 2101,
    pitOffsetD: 10.6,
    pitWidth: 4.2,
    pitEntryFrac: 0.935,
    pitBoxStartFrac: 0.968,
    pitBoxEndFrac: 0.025,
    pitExitFrac: 0.052,
    overtakeDetectionFrac: 0.56,
    overtakeAeroZoneId: "LAS_A1",
    aeroZones: [
      { id: 'LAS_A1', startFrac: 0.585, endFrac: 0.786, isAccelZone: true },
      { id: 'LAS_A2', startFrac: 0.096, endFrac: 0.218, isAccelZone: true },
      { id: 'LAS_A3', startFrac: 0.842, endFrac: 0.926, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.3,1],[0.5,2],[0.7,0.5],[0.95,0]],
    grandstandsLeft: [[0.945,0.032],[0.22,0.285]],
    grandstandsRight: [[0.955,0.026],[0.62,0.72]],
    tarmacRunoffs: [[0.025,0.065],[0.79,0.84]],
    extraBrakeZoneFracs: [0.026,0.304,0.795,0.935],
    controlPoints: [
      [0,0],[55,61.5],[67,74.5],[75,88.5],[78,105],[71,120.5],[59.5,130],[38.5,137.5],[18.5,141],[-0.5,140],
      [-18.5,134.5],[-57.5,111],[-94,75.5],[-108,66],[-138.5,59.5],[-155,60],[-184.5,70],[-201,79],[-216.5,91.5],[-241.5,126],
      [-252,154.5],[-259,1009.5],[-253.5,1022.5],[-243.5,1029],[-66,1025.5],[-12.5,1026],[15,1032],[26.5,1042],[58,1072],[72,1092],
      [82.5,1113.5],[90.5,1132],[95,1156.5],[98.5,1185.5],[97.5,1202.5],[88,1208.5],[62,1211.5],[53,1217],[45.5,1229],[42.5,1247],
      [44,1260.5],[68.5,1303.5],[73,1315],[83.5,1334.5],[79.5,1355],[59.5,1368.5],[22,1372.5],[-259.5,1380],[-363.5,1395],[-398,1411.5],
      [-436,1450],[-468.5,1514.5],[-518.5,1631],[-550.5,1664.5],[-583.5,1687],[-617,1699.5],[-670,1716.5],[-730,1728.5],[-738,1726.5],[-746,1720.5],
      [-752,1700],[-758,1686],[-820.5,1565.5],[-859,1494],[-879,1457.5],[-900,1422.5],[-935.5,1361],[-972.5,1278],[-991.5,1215.5],[-1013,1143.5],
      [-1027.5,1092],[-1038,1040.5],[-1046.5,989],[-1055.5,912.5],[-1058,868],[-1060,815],[-1059,672],[-1058.5,590],[-1058.5,528],[-1070.5,203],
      [-1074,36.5],[-1074,-46.5],[-1077.5,-146.5],[-1071.5,-155],[-1064,-157.5],[-1045.5,-157],[-1031.5,-162.5],[-1001,-193],[-974,-208],[-938.5,-215],
      [-782.5,-218.5],[-578.5,-216],[-411,-217],[-329,-216],[-262,-206.5],[-191.5,-193.5],[-173.5,-185],[-158.5,-176],[-147,-165]
    ],
  },

  // R22 — Lusail International Circuit, Qatar (5419m, CW, desert floodlit night flow)
  lusail: {
    id: "lusail",
    targetLengthM: 5419,
    roadWidth: 12.5,
    totalCorners: 16,
    pitSide: "RIGHT",
    treeDensity: 0,
    sunAngle: 0.14,
    skyPreset: "desert_night",
    groundColor: "#3d3328",
    kerbPrimary: "#7c2d12",
    kerbSecondary: "#f8fafc",
    scenerySeed: 2201,
    pitOffsetD: 11.2,
    pitEntryFrac: 0.915,
    pitBoxStartFrac: 0.955,
    pitBoxEndFrac: 0.045,
    pitExitFrac: 0.088,
    overtakeDetectionFrac: 0.88,
    overtakeAeroZoneId: "LUS_A1",
    aeroZones: [
      { id: 'LUS_A1', startFrac: 0.892, endFrac: 0.074, isAccelZone: true },
      { id: 'LUS_A2', startFrac: 0.208, endFrac: 0.256, isAccelZone: true },
      { id: 'LUS_A3', startFrac: 0.8, endFrac: 0.854, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.25,1.5],[0.55,2.5],[0.8,0.5]],
    grandstandsLeft: [[0.92,0.075]],
    grandstandsRight: [[0.935,0.065],[0.09,0.145]],
    gravelTraps: [[0.095,0.155,"LEFT"],[0.27,0.34,"OUTSIDE"],[0.49,0.56,"OUTSIDE"],[0.68,0.785,"LEFT"],[0.855,0.905,"LEFT"]],
    extraBrakeZoneFracs: [0.095,0.285,0.53,0.865],
    controlPoints: [
      [0,0],[-155,281.5],[-215.5,391],[-220,411.5],[-217,432.5],[-209.5,449],[-197.5,461],[-178.5,472],[-157,475.5],[-137,472],
      [17.5,378.5],[32.5,374.5],[52,374],[74.5,380.5],[92.5,397],[103,415.5],[105.5,434],[102,568],[104,586],[109.5,602],
      [117,617],[127.5,629.5],[348,872],[360.5,882],[379,887],[397,888.5],[415.5,884],[430,875.5],[495.5,813],[503,800],
      [506,782],[505.5,766.5],[501,751],[491.5,737],[348,581],[342,569.5],[341.5,557],[345,546],[352,538],[362,531.5],
      [376.5,529.5],[386.5,532.5],[399.5,538.5],[649.5,638],[666,639.5],[686.5,637],[703.5,629],[716.5,616],[724.5,599],[728,582.5],
      [727.5,568],[723,554],[712.5,538],[704,530],[684.5,514],[663,489.5],[644.5,464.5],[629.5,438],[617.5,407],[610.5,385.5],
      [603,348.5],[597,332.5],[586,319],[575,310.5],[559.5,303.5],[417,269.5],[404.5,262],[395,253.5],[389.5,239.5],[387.5,226],
      [390,206],[405.5,185.5],[432,159],[473,128],[515.5,104],[559,88.5],[602.5,79.5],[644.5,76],[691,80.5],[903.5,103.5],
      [923,99.5],[945.5,89],[963,76],[979,54],[1028.5,-37],[1032.5,-53],[1032.5,-67],[1030.5,-82],[1020,-101],[943.5,-223.5],
      [934,-233],[919.5,-239.5],[905,-244],[885,-243],[640.5,-194],[623,-194],[605.5,-199],[591,-209],[580.5,-222],[410.5,-550.5],
      [397,-566.5],[381.5,-576],[359,-579.5],[342,-577.5],[325.5,-570.5],[308.5,-556]
    ],
  },

  // R23 — Yas Marina Circuit, Abu Dhabi (5281m, CCW, twilight finale, banked T9 Marsa)
  abudhabi: {
    id: "abudhabi",
    targetLengthM: 5281,
    roadWidth: 12.5,
    totalCorners: 16,
    pitSide: "LEFT",
    treeDensity: 0.22,
    sunAngle: 0.28,
    skyPreset: "twilight",
    groundColor: "#3a3f4d",
    kerbPrimary: "#e10600",
    kerbSecondary: "#38bdf8",
    scenerySeed: 707,
    pitOffsetD: 11.2,
    pitEntryFrac: 0.93,
    pitBoxStartFrac: 0.966,
    pitBoxEndFrac: 0.036,
    pitExitFrac: 0.072,
    overtakeDetectionFrac: 0.26,
    overtakeAeroZoneId: "ABU_A1",
    aeroZones: [
      { id: 'ABU_A1', startFrac: 0.286, endFrac: 0.464, isAccelZone: true },
      { id: 'ABU_A2', startFrac: 0.552, endFrac: 0.654, isAccelZone: true },
      { id: 'ABU_A3', startFrac: 0.955, endFrac: 0.042, isAccelZone: true },
    ],
    elevationProfile: [[0,0],[0.1,4],[0.19,7],[0.35,1.5],[0.55,1],[0.7,2.5],[0.8,3],[0.92,0]],
    bankZones: [[0.663,0.716,-0.085]],
    grandstandsLeft: [[0.955,0.048],[0.29,0.345],[0.67,0.745]],
    grandstandsRight: [[0.962,0.042],[0.485,0.545],[0.81,0.895]],
    tarmacRunoffs: [[0.47,0.53],[0.825,0.9]],
    gravelTraps: [[0.06,0.11,"RIGHT"],[0.24,0.285,"RIGHT"],[0.465,0.52,"RIGHT"],[0.665,0.735,"RIGHT"],[0.91,0.95,"RIGHT"]],
    extraBrakeZoneFracs: [0.068,0.255,0.476,0.675,0.915],
    controlPoints: [
      [0,0],[240,32.5],[252.5,36.5],[262,46.5],[268.5,60],[270,73.5],[266.5,87.5],[228,249.5],[221.5,267.5],[212.5,280.5],
      [197.5,293],[184.5,299],[116.5,320],[94,331.5],[77.5,343],[62,357],[50.5,370.5],[42,381.5],[32,406],[28,425],
      [28,445],[32,469],[39.5,494.5],[56.5,559],[62.5,607],[63,640.5],[60,670],[41.5,821.5],[29,916.5],[26.5,927.5],
      [24,936.5],[17,946],[4.5,956],[-2.5,958.5],[-11,959.5],[-19.5,958],[-28,954.5],[-34.5,948],[-38.5,942],[-43.5,931.5],
      [-58.5,887.5],[-72.5,824],[-192.5,469],[-239.5,331.5],[-265.5,254.5],[-284.5,195],[-305,121.5],[-348,-14.5],[-388.5,-137],[-393.5,-149],
      [-394.5,-158],[-393.5,-163],[-389,-168.5],[-378.5,-168.5],[-340.5,-164],[-332,-164],[-325,-172],[-303.5,-254],[-299,-269.5],[-285.5,-303.5],
      [-273,-327.5],[-246,-366.5],[-215.5,-402],[-177,-434.5],[-13.5,-562.5],[23.5,-592.5],[53,-613.5],[92,-638.5],[125.5,-657.5],[179.5,-683.5],
      [229,-705.5],[303,-740.5],[334.5,-753],[352,-753],[371,-749],[388,-739.5],[397,-730.5],[403,-722],[409,-709.5],[412.5,-697],
      [414.5,-685.5],[413,-666.5],[409,-652.5],[404,-639.5],[396,-627.5],[384.5,-616.5],[370.5,-607],[355.5,-600.5],[334,-597.5],[162,-584],
      [140.5,-581],[131.5,-579],[122,-575.5],[29.5,-518.5],[20.5,-511.5],[14,-503.5],[7.5,-486.5],[-14,-386.5],[-12.5,-378.5],[-7.5,-373.5],
      [0,-371.5],[76.5,-360],[85.5,-356],[91,-353],[97.5,-347],[103.5,-335.5],[105,-321.5],[105,-252.5],[99.5,-240.5],[92.5,-233.5],
      [82,-229.5],[68,-226.5],[55.5,-225],[38.5,-224.5],[22.5,-225.5],[-137.5,-250],[-151.5,-251],[-169,-250.5],[-186,-247.5],[-198,-243.5],
      [-205.5,-236.5],[-213.5,-227.5],[-257.5,-148.5],[-280.5,-112],[-285,-101.5],[-288.5,-87],[-289.5,-75],[-289.5,-60.5],[-287,-50.5],[-281.5,-43.5],
      [-274,-39.5],[-257.5,-36.5]
    ],
  },
};

const TRACK_CACHE = new Map();

/**
 * Build (or retrieve cached) parametric closed 3D spline track for any of the 23 rounds in TRACK_LIST.
 */
export function buildTrack(trackId) {
  const key = typeof trackId === 'string' ? trackId.toLowerCase() : 'melbourne';
  const resolved = CIRCUIT_DEFS[key] ? key : 'melbourne';
  if (TRACK_CACHE.has(resolved)) return TRACK_CACHE.get(resolved);
  const track = compileTrack(CIRCUIT_DEFS[resolved]);
  TRACK_CACHE.set(resolved, track);
  return track;
}

/**
 * O(1) linearly interpolated track sample at wrapped arc-length s.
 * Optional `out` parameter avoids per-frame GC allocations in hot loops.
 */
export function sampleTrack(track, s, out) {
  const samples = track.samples;
  const n = samples.length;
  const ws = wrapS(s, track.length);
  const f = ws / track.sampleSpacing;
  let i0 = Math.floor(f);
  if (i0 >= n) i0 = n - 1;
  if (i0 < 0) i0 = 0;
  const i1 = i0 + 1 < n ? i0 + 1 : 0;
  const t = clamp(f - i0, 0, 1);
  const omt = 1 - t;

  const a = samples[i0];
  const b = samples[i1];

  let dx = a.dx * omt + b.dx * t;
  let dz = a.dz * omt + b.dz * t;
  const dLen = Math.hypot(dx, dz);
  if (dLen > 1e-9) { dx /= dLen; dz /= dLen; } else { dx = a.dx; dz = a.dz; }

  const near = t < 0.5 ? a : b;
  const res = out || {};

  res.s = ws;
  res.x = a.x * omt + b.x * t;
  res.z = a.z * omt + b.z * t;
  res.y = a.y * omt + b.y * t;
  res.dx = dx;
  res.dz = dz;
  res.nx = dz;
  res.nz = -dx;
  res.curvature = a.curvature * omt + b.curvature * t;
  res.slope = a.slope * omt + b.slope * t;
  res.banking = a.banking * omt + b.banking * t;
  res.roadWidth = a.roadWidth * omt + b.roadWidth * t;
  res.runoffLeft = a.runoffLeft * omt + b.runoffLeft * t;
  res.runoffRight = a.runoffRight * omt + b.runoffRight * t;
  res.kerbLeft = near.kerbLeft;
  res.kerbRight = near.kerbRight;
  res.surfaceLeft = near.surfaceLeft;
  res.surfaceRight = near.surfaceRight;
  res.activeAeroZone = near.activeAeroZone;
  res.isAccelZone = near.isAccelZone;
  res.isOvertakeZone = near.isOvertakeZone;
  res.isPitEntry = near.isPitEntry;
  res.isPitExit = near.isPitExit;
  res.isPitBox = near.isPitBox;
  res.brakingBoard = near.brakingBoard;
  res.fenceLeft = near.fenceLeft;
  res.fenceRight = near.fenceRight;
  res.grandstandLeft = near.grandstandLeft;
  res.grandstandRight = near.grandstandRight;
  res.treesLeft = near.treesLeft;
  res.treesRight = near.treesRight;
  res.isTunnel = near.isTunnel;

  return res;
}

/**
 * 3D world position at curvilinear coordinates (s, d). d < 0 LEFT, d > 0 RIGHT.
 */
export function getWorldPos(track, s, d = 0) {
  const lat = Number.isFinite(d) ? d : 0;
  const sample = sampleTrack(track, s);
  return {
    x: sample.x + sample.nx * lat,
    y: sample.y - Math.sin(sample.banking) * lat,
    z: sample.z + sample.nz * lat,
    sample,
  };
}

/**
 * Positive forward track distance (m) from sBehind to sAhead, wrapping across length.
 */
export function getGapDistance(track, sAhead, sBehind) {
  const len = track.length;
  if (!Number.isFinite(sAhead) || !Number.isFinite(sBehind) || !Number.isFinite(len) || len <= 0) return 0;
  let diff = (sAhead - sBehind) % len;
  if (diff < 0) diff += len;
  return diff === 0 ? 0 : diff;
}

/**
 * Return Active Aero Zone object { id, startS, endS, isAccelZone } containing s, or null.
 */
export function getActiveAeroZone(track, s) {
  const zones = track.activeAeroZones;
  if (!zones || zones.length === 0) return null;
  const ws = wrapS(s, track.length);
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    if (inWrappedRange(ws, z.startS, z.endS)) return z;
  }
  return null;
}
