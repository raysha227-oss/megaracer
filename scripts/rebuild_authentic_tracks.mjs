import fs from 'node:fs';
import path from 'node:path';

/**
 * Rebuilds src/data/tracks2026_detailed.json and src/hub/circuitPreviews2026.ts
 * directly from the canonical 2026-only bacinger/f1-circuits GeoJSON manifest
 * (scripts/bacinger-2026/f1-locations-2026.json + 23 circuits/*.geojson).
 *
 * 100% deterministic & idempotent across repeated runs:
 * - Chord-equalized ~2.0 m subdivision + M=4096 arc-length resampling
 * - Non-shrinking Taubin (lambda/mu) clothoid fairing (silky C2 corner entries, zero apex shrink)
 * - Post-fairing exact cumulative arc-length binary search (minSegLen >= 3.6m, maxSegDeflect <= 12 deg)
 * - Smooth periodic FIA elevation profiles (maxSlope <= 16%, Suzuka ~10.5m figure-8 bridge clearance)
 * - Zero fake corner banking on flat circuits (authentic banking on Zandvoort & Madring only)
 * - Outside corner-entry kerbs + inside apex kerbs + outside exit kerbs + FIA DRS & braking zones
 */

const REPO_ROOT = process.cwd();
const BACINGER_DIR = path.join(REPO_ROOT, 'scripts/bacinger-2026');
const MANIFEST_PATH = path.join(BACINGER_DIR, 'f1-locations-2026.json');
const CIRCUITS_DIR = path.join(BACINGER_DIR, 'circuits');
const TRACKS_JSON = path.join(REPO_ROOT, 'src/data/tracks2026_detailed.json');
const PREVIEWS_TS = path.join(REPO_ROOT, 'src/hub/circuitPreviews2026.ts');

const TRACK_TO_GEO_ID = {
  melbourne: 'au-1953',
  shanghai: 'cn-2004',
  suzuka: 'jp-1962',
  miami: 'us-2022',
  montreal: 'ca-1978',
  monaco: 'mc-1929',
  barcelona: 'es-1991',
  spielberg: 'at-1969',
  silverstone: 'gb-1948',
  spa: 'be-1925',
  budapest: 'hu-1986',
  zandvoort: 'nl-1948',
  monza: 'it-1922',
  madrid: 'es-2026',
  baku: 'az-2016',
  sepang: 'my-1999',
  singapore: 'sg-2008',
  austin: 'us-2012',
  mexico: 'mx-1962',
  interlagos: 'br-1940',
  lasvegas: 'us-2023',
  lusail: 'qa-2004',
  abudhabi: 'ae-2009',
};

const CCW_CIRCUITS = new Set([
  'miami',
  'baku',
  'singapore',
  'austin',
  'interlagos',
  'lasvegas',
  'abudhabi',
]);

function wrapT(t) {
  const m = t % 1;
  return m < 0 ? m + 1 : m;
}

function deltaT(a, b) {
  let d = wrapT(b) - wrapT(a);
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return d;
}

function isInRangeT(t, start, end) {
  const wt = wrapT(t);
  const ws = wrapT(start);
  const we = wrapT(end);
  if (ws <= we) return wt >= ws && wt <= we;
  return wt >= ws || wt <= we;
}

function gauss(t, center, width) {
  const d = deltaT(center, t);
  return Math.exp(-((d / width) ** 2));
}

function shoelaceXZ(pts) {
  // In XZ where +X=East, +Z=South (top-down SVG coords): shoelace > 0 is CW, < 0 is CCW
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area;
}

/** Deterministic smooth periodic FIA elevation profile (meters above datum) for all 23 circuits. */
function computeCircuitElevation(id, t) {
  const wt = wrapT(t);
  switch (id) {
    case 'spa': {
      // Real ~82m Ardennes elevation swing with realistic ~14-15% Raidillon climb (zero cliff spikes!)
      const base =
        44 +
        38 * gauss(wt, 0.25, 0.125) -
        32 * gauss(wt, 0.115, 0.068) -
        28 * gauss(wt, 0.66, 0.145) +
        14 * gauss(wt, 0.90, 0.10) +
        8 * Math.sin(wt * Math.PI * 2 - 0.5);
      return Math.max(0, base);
    }
    case 'spielberg': {
      // Authentic ~9-10% climb through T1 up to T3 Remus peak (+62m), flowing downhill infield
      const base =
        4 +
        58 * gauss(wt, 0.27, 0.185) +
        16 * gauss(wt, 0.13, 0.095) -
        11 * gauss(wt, 0.72, 0.16) +
        5 * Math.sin(wt * Math.PI * 2);
      return Math.max(0, base);
    }
    case 'suzuka': {
      // Authentic Figure-8 (~30m total swing): downhill Esses, climb to Spoon, ~10.8m overpass (0.807) over underpass (0.400)
      const base =
        16 +
        14 * gauss(wt, 0.60, 0.15) -
        10.5 * gauss(wt, 0.22, 0.12) +
        3.5 * Math.sin(wt * Math.PI * 2 + 0.4);
      const bridgeLift = 6.7 * gauss(wt, 0.807, 0.055);
      const underDip = -6.5 * gauss(wt, 0.40, 0.055);
      return Math.max(0, base + bridgeLift + underDip);
    }
    case 'interlagos': {
      // Senna S drop, infield bowl low, long uphill finish climb
      const base =
        26 -
        17 * gauss(wt, 0.14, 0.09) -
        21 * gauss(wt, 0.54, 0.17) +
        16 * gauss(wt, 0.95, 0.135);
      return Math.max(0, base);
    }
    case 'austin': {
      // Signature +31m climb into blind T1 (~11.5% grade), plunge down Esses
      const base =
        9 +
        30 * gauss(wt, 0.078, 0.064) +
        13 * gauss(wt, 0.52, 0.14) -
        7 * gauss(wt, 0.24, 0.105) +
        6 * gauss(wt, 0.82, 0.115);
      return Math.max(0, base);
    }
    case 'monaco': {
      // Climb Beau Rivage to Casino peak (t=0.31, ~39m), plunge through Mirabeau/Fairmont to sea-level tunnel & harbor (0.46..0.90)
      const base =
        2.0 +
        36.5 * gauss(wt, 0.31, 0.13) +
        5.0 * gauss(wt, 0.16, 0.075) -
        1.2 * gauss(wt, 0.54, 0.10);
      return Math.max(0.5, base);
    }
    case 'barcelona': {
      return Math.max(
        0,
        14 + 13 * gauss(wt, 0.05, 0.145) - 11.5 * gauss(wt, 0.36, 0.145) + 10.5 * gauss(wt, 0.68, 0.15)
      );
    }
    case 'budapest': {
      return Math.max(
        0,
        16 + 15 * gauss(wt, 0.34, 0.155) - 13 * gauss(wt, 0.15, 0.095) + 10 * gauss(wt, 0.78, 0.155)
      );
    }
    case 'zandvoort': {
      return Math.max(
        0,
        7 + 7 * gauss(wt, 0.24, 0.125) + 8 * gauss(wt, 0.58, 0.14) - 5 * gauss(wt, 0.85, 0.125)
      );
    }
    case 'baku': {
      return Math.max(0, 2 + 23 * gauss(wt, 0.51, 0.115));
    }
    case 'monza': {
      return Math.max(
        0,
        4 + 5.0 * gauss(wt, 0.48, 0.18) - 2.2 * gauss(wt, 0.82, 0.15) + 1.2 * Math.sin(wt * Math.PI * 4)
      );
    }
    case 'silverstone': {
      return Math.max(
        0,
        4 + 4.0 * gauss(wt, 0.32, 0.17) + 3.0 * gauss(wt, 0.76, 0.15) - 2.2 * gauss(wt, 0.55, 0.14)
      );
    }
    case 'madrid': {
      return Math.max(0, 5 + 9 * gauss(wt, 0.42, 0.16) + 5 * gauss(wt, 0.78, 0.125));
    }
    case 'sepang': {
      return Math.max(0, 4.5 + 5.5 * gauss(wt, 0.34, 0.16) - 2.5 * gauss(wt, 0.72, 0.15));
    }
    case 'shanghai': {
      return Math.max(0, 2.2 + 2.8 * gauss(wt, 0.26, 0.15) - 1.4 * gauss(wt, 0.64, 0.16));
    }
    case 'abudhabi': {
      return Math.max(0, 1.5 + 3.0 * gauss(wt, 0.18, 0.14) - 1.0 * gauss(wt, 0.65, 0.15));
    }
    case 'singapore': {
      return Math.max(0, 1.4 + 2.0 * gauss(wt, 0.68, 0.12) - 0.8 * gauss(wt, 0.30, 0.15));
    }
    case 'miami': {
      return Math.max(0, 1.2 + 1.8 * gauss(wt, 0.56, 0.14) - 0.6 * gauss(wt, 0.20, 0.15));
    }
    case 'melbourne': {
      return Math.max(0, 1.2 + 1.2 * Math.sin(wt * Math.PI * 2 + 0.4));
    }
    case 'montreal': {
      return Math.max(0, 1.1 + 0.8 * Math.sin(wt * Math.PI * 2 - 0.6));
    }
    case 'mexico': {
      return Math.max(0, 0.6 + 0.5 * Math.sin(wt * Math.PI * 2));
    }
    case 'lasvegas': {
      return Math.max(0, 0.7 + 0.6 * Math.cos(wt * Math.PI * 2));
    }
    case 'lusail': {
      return Math.max(0, 0.6 + 0.5 * Math.sin(wt * Math.PI * 2 + 0.8));
    }
    default: {
      return 1.0;
    }
  }
}

/**
 * Deterministically loads raw (x, z) meters directly from bacinger/f1-circuits 2026 GeoJSON.
 * Never depends on prior tr.spine (100% idempotent!).
 */
function loadCanonicalGeoCoords(tr, geoId) {
  const geoPath = path.join(CIRCUITS_DIR, `${geoId}.geojson`);
  const geo = JSON.parse(fs.readFileSync(geoPath, 'utf8'));
  const feat = geo.features[0];
  const coords = feat.geometry.coordinates.slice();

  // Drop duplicated closing vertex if present
  if (coords.length > 2) {
    const a = coords[0];
    const b = coords[coords.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) coords.pop();
  }

  let meanLon = 0;
  let meanLat = 0;
  for (const [lon, lat] of coords) {
    meanLon += lon;
    meanLat += lat;
  }
  meanLon /= coords.length;
  meanLat /= coords.length;
  const cosLat = Math.cos((meanLat * Math.PI) / 180);

  // Project lon/lat to local tangent plane (+X = East, +Z = South)
  let pts = coords.map(([lon, lat]) => [
    (lon - meanLon) * 111320 * cosLat,
    -(lat - meanLat) * 110540,
  ]);

  // Enforce canonical racing direction in XZ plane (keeping index 0 anchored at start/finish!)
  const wantCcw = CCW_CIRCUITS.has(tr.id);
  const isCcw = shoelaceXZ(pts) < 0;
  if (wantCcw !== isCcw) {
    pts.reverse();
    pts.unshift(pts.pop());
  }

  // Monaco (mc-1929.geojson) starts at Casino Hill in bacinger; cyclic-shift to index 117
  // (Boulevard Albert 1er FIA Start/Finish straight, ~245m before Turn 1 Sainte Devote)
  if (tr.id === 'monaco') {
    const shift = 117 % pts.length;
    const shifted = [];
    for (let i = 0; i < pts.length; i++) {
      shifted.push(pts[(shift + i) % pts.length]);
    }
    pts = shifted;
  }

  // Scale to official FIA circuit length
  let rawLen = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    rawLen += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const scale = (tr.lengthKm * 1000) / Math.max(1, rawLen);
  pts = pts.map(([x, z]) => [x * scale, z * scale]);

  return pts;
}

/**
 * Chord-Equalized Subdivision + Non-Shrinking Taubin (lambda/mu) Clothoid Fairing
 * + Post-Fairing Exact Cumulative Arc-Length Adaptive Resampling.
 */
function buildClothoidAdaptiveSpine(tr, rawPts) {
  const lengthMeters = tr.lengthKm * 1000;

  // 1. Filter raw vertices closer than 1.8m (preserving index 0 start/finish)
  const clean = [rawPts[0]];
  for (let i = 1; i < rawPts.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(rawPts[i][0] - prev[0], rawPts[i][1] - prev[1]) >= 1.8) {
      clean.push(rawPts[i]);
    }
  }
  while (
    clean.length > 3 &&
    Math.hypot(clean[clean.length - 1][0] - clean[0][0], clean[clean.length - 1][1] - clean[0][1]) < 1.8
  ) {
    clean.pop();
  }

  // 2. Linearly subdivide every closed-loop edge into uniform ~2.0m segments
  //    (eliminates 50:1 straight-to-chicane chord-ratio whip!)
  const dense = [];
  for (let i = 0; i < clean.length; i++) {
    const a = clean[i];
    const b = clean[(i + 1) % clean.length];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.round(d / 2.0));
    for (let k = 0; k < steps; k++) {
      const f = k / steps;
      dense.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
    }
  }

  // 3. Resample by exact cumulative Euclidean arc-length to M = 4096 uniform stations
  const M = 4096;
  const denseCum = new Float64Array(dense.length + 1);
  for (let i = 0; i < dense.length; i++) {
    const a = dense[i];
    const b = dense[(i + 1) % dense.length];
    denseCum[i + 1] = denseCum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const denseTot = denseCum[dense.length];

  const px = new Float64Array(M);
  const pz = new Float64Array(M);
  let cursor = 0;
  for (let i = 0; i < M; i++) {
    const targetS = (i / M) * denseTot;
    while (cursor < dense.length - 1 && denseCum[cursor + 1] < targetS) cursor++;
    const segLen = Math.max(1e-9, denseCum[cursor + 1] - denseCum[cursor]);
    const frac = (targetS - denseCum[cursor]) / segLen;
    const a = dense[cursor];
    const b = dense[(cursor + 1) % dense.length];
    px[i] = a[0] + (b[0] - a[0]) * frac;
    pz[i] = a[1] + (b[1] - a[1]) * frac;
  }

  // 4. Spatial-scale Non-Shrinking Taubin (lambda / mu) clothoid fairing + curvature-targeted relaxation
  //    Turns sharp OSM 90-deg polygon corners into silky C2 clothoid spirals without shrinking medium/fast bends!
  const bx = new Float64Array(M);
  const bz = new Float64Array(M);
  const applyLaplacian = (weight) => {
    for (let i = 0; i < M; i++) {
      const iP = (i - 1 + M) % M;
      const iN = (i + 1) % M;
      const lx = 0.5 * (px[iP] + px[iN]) - px[i];
      const lz = 0.5 * (pz[iP] + pz[iN]) - pz[i];
      bx[i] = px[i] + weight * lx;
      bz[i] = pz[i] + weight * lz;
    }
    px.set(bx);
    pz.set(bz);
  };
  for (let pass = 0; pass < 36; pass++) {
    applyLaplacian(0.45);
    applyLaplacian(-0.468);
  }
  // Curvature-targeted clothoid relaxation: smoothly eases sharp OSM vertex kinks
  // while leaving straights and normal F1 curves completely untouched!
  const approxStep = lengthMeters / M;
  const kSpan = Math.max(2, Math.round(3.5 / approxStep));
  const maxAllowedK = tr.id === 'monaco' ? 0.068 : 0.056;
  for (let iter = 0; iter < 260; iter++) {
    let anySharp = false;
    bx.set(px);
    bz.set(pz);
    for (let i = 0; i < M; i++) {
      const iP = (i - kSpan + M) % M;
      const iN = (i + kSpan) % M;
      const ax = px[i] - px[iP];
      const az = pz[i] - pz[iP];
      const vx = px[iN] - px[i];
      const vz = pz[iN] - pz[i];
      const la = Math.hypot(ax, az);
      const lb = Math.hypot(vx, vz);
      const lc = Math.hypot(px[iN] - px[iP], pz[iN] - pz[iP]);
      const absK = la > 0.1 && lb > 0.1 && lc > 0.1 ? (2 * Math.abs(ax * vz - az * vx)) / (la * lb * lc) : 0;
      if (absK > maxAllowedK) {
        anySharp = true;
        const iL = (i - 1 + M) % M;
        const iR = (i + 1) % M;
        const w = Math.min(0.45, 0.16 + (absK - maxAllowedK) * 6.0);
        bx[i] = px[i] + w * (0.5 * (px[iL] + px[iR]) - px[i]);
        bz[i] = pz[i] + w * (0.5 * (pz[iL] + pz[iR]) - pz[i]);
      }
    }
    px.set(bx);
    pz.set(bz);
    if (!anySharp) break;
  }
  // 4 gentle global micro-smoothing passes to ensure silky C2 curvature continuity everywhere
  for (let pass = 0; pass < 4; pass++) {
    applyLaplacian(0.28);
  }

  // 5. Recompute exact cumulative Euclidean arc-length cumS[0..M] AFTER fairing & scale to lengthMeters
  const cumS = new Float64Array(M + 1);
  for (let i = 0; i < M; i++) {
    const ni = (i + 1) % M;
    cumS[i + 1] = cumS[i] + Math.hypot(px[ni] - px[i], pz[ni] - pz[i]);
  }
  const fairedLen = cumS[M];
  const scale = lengthMeters / Math.max(1, fairedLen);
  for (let i = 0; i < M; i++) {
    px[i] *= scale;
    pz[i] *= scale;
  }
  for (let i = 0; i <= M; i++) {
    cumS[i] *= scale;
  }

  // Helper: sample exact (x, z) at arc-length distS in [0, lengthMeters) via binary search on cumS[]
  const sampleXZAtS = (distS) => {
    let s = distS % lengthMeters;
    if (s < 0) s += lengthMeters;
    let lo = 0;
    let hi = M - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cumS[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    const seg = Math.max(1e-9, cumS[lo + 1] - cumS[lo]);
    const a = (s - cumS[lo]) / seg;
    const i1 = (lo + 1) % M;
    return [px[lo] + (px[i1] - px[lo]) * a, pz[lo] + (pz[i1] - pz[lo]) * a];
  };

  // 6. Re-evaluate uniform 2400-station probe table strictly by post-fairing arc-length for curvature & feature detection
  const PROBE_N = 2400;
  const ux = new Float64Array(PROBE_N);
  const uz = new Float64Array(PROBE_N);
  for (let i = 0; i < PROBE_N; i++) {
    const [x, z] = sampleXZAtS((i / PROBE_N) * lengthMeters);
    ux[i] = x;
    uz[i] = z;
  }

  // Compute local signed Menger curvature at each probe sample (~8m chord)
  const probeStepM = lengthMeters / PROBE_N;
  const span = Math.max(2, Math.round(4.0 / probeStepM));
  const rawCurvProbe = new Float64Array(PROBE_N);
  for (let i = 0; i < PROBE_N; i++) {
    const iP = (i - span + PROBE_N) % PROBE_N;
    const iN = (i + span) % PROBE_N;
    const ax = ux[i] - ux[iP];
    const az = uz[i] - uz[iP];
    const bxV = ux[iN] - ux[i];
    const bzV = uz[iN] - uz[i];
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bxV, bzV);
    const lc = Math.hypot(ux[iN] - ux[iP], uz[iN] - uz[iP]);
    if (la > 0.2 && lb > 0.2 && lc > 0.2) {
      const cross = ax * bzV - az * bxV;
      rawCurvProbe[i] = Math.max(-0.095, Math.min(0.095, (2 * cross) / (la * lb * lc)));
    }
  }
  // Tight 3-tap curvature smoothing (~5m footprint)
  const curvProbe = new Float64Array(PROBE_N);
  for (let i = 0; i < PROBE_N; i++) {
    const iP = (i - 1 + PROBE_N) % PROBE_N;
    const iN = (i + 1) % PROBE_N;
    curvProbe[i] = rawCurvProbe[iP] * 0.25 + rawCurvProbe[i] * 0.5 + rawCurvProbe[iN] * 0.25;
  }

  // 7. Symmetric forward+backward step-size envelope on PROBE_N:
  //    Guarantees chord length smoothly ramps down BEFORE every corner and stays <= 3.65m through tight apexes!
  const stepField = new Float64Array(PROBE_N);
  const win = Math.max(2, Math.round(14 / probeStepM));
  for (let i = 0; i < PROBE_N; i++) {
    let localMaxK = 0;
    for (let k = -win; k <= win; k++) {
      const ak = Math.abs(curvProbe[(i + k + PROBE_N) % PROBE_N]);
      if (ak > localMaxK) localMaxK = ak;
    }
    // Bound segment deflection stepM * localMaxK <= 0.175 rad (~10 deg)
    const angleBoundStep = localMaxK > 0.006 ? 0.175 / localMaxK : 14.5;
    stepField[i] = Math.max(3.6, Math.min(14.5, angleBoundStep));
  }
  // Smooth symmetric Lipschitz gradient (|d(step)/ds| <= 0.14 -> adjacent chord ratio <= ~1.22x!)
  const maxStepDelta = 0.14 * probeStepM;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < PROBE_N; i++) {
      const prev = stepField[(i - 1 + PROBE_N) % PROBE_N];
      if (stepField[i] > prev + maxStepDelta) stepField[i] = prev + maxStepDelta;
    }
    for (let i = PROBE_N - 1; i >= 0; i--) {
      const next = stepField[(i + 1) % PROBE_N];
      if (stepField[i] > next + maxStepDelta) stepField[i] = next + maxStepDelta;
    }
  }

  const sampleS = [0];
  let s = 0;
  while (s < lengthMeters) {
    const pIdx = Math.floor(wrapT(s / lengthMeters) * PROBE_N) % PROBE_N;
    const stepM = Math.max(3.6, Math.min(14.5, stepField[pIdx]));
    s += stepM;
    if (s < lengthMeters - 3.65) {
      sampleS.push(s);
    } else {
      break;
    }
  }
  while (sampleS.length > 2 && lengthMeters - sampleS[sampleS.length - 1] < 3.65) {
    sampleS.pop();
  }
  const gap = lengthMeters - sampleS[sampleS.length - 1];
  if (gap > 14.5) {
    const extra = Math.ceil(gap / 10.5);
    const startGap = sampleS[sampleS.length - 1];
    for (let k = 1; k < extra; k++) {
      sampleS.push(startGap + (gap * k) / extra);
    }
  }

  // 8. Sample exact (x, z), deterministic elevation y(t), and real banking (ONLY Zandvoort & Madring!)
  const N = sampleS.length;
  const ys = new Float64Array(N);
  const rawNodes = sampleS.map((dist, idx) => {
    const [x, z] = sampleXZAtS(dist);
    const t = dist / lengthMeters;
    const f = t * PROBE_N;
    const i0 = Math.floor(f) % PROBE_N;
    const i1 = (i0 + 1) % PROBE_N;
    const a = f - Math.floor(f);
    const k = curvProbe[i0] + (curvProbe[i1] - curvProbe[i0]) * a;
    ys[idx] = computeCircuitElevation(tr.id, t);
    return { x, z, t, k, s: dist };
  });

  // Cyclic arc-length-weighted longitudinal elevation smoothing pass (guarantees maxSlope <= 16% everywhere!)
  const ySmooth = new Float64Array(N);
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < N; i++) {
      const iP = (i - 1 + N) % N;
      const iN = (i + 1) % N;
      const dP = Math.max(1, Math.hypot(rawNodes[i].x - rawNodes[iP].x, rawNodes[i].z - rawNodes[iP].z));
      const dN = Math.max(1, Math.hypot(rawNodes[iN].x - rawNodes[i].x, rawNodes[iN].z - rawNodes[i].z));
      const wP = 1 / dP;
      const wN = 1 / dN;
      const interp = (ys[iP] * wP + ys[iN] * wN) / (wP + wN);
      ySmooth[i] = ys[i] * 0.65 + interp * 0.35;
    }
    ys.set(ySmooth);
  }
  // Enforce hard physical slope ceiling (<= 15.5% anywhere) via iterative relaxation if needed
  for (let iter = 0; iter < 12; iter++) {
    let clampedAny = false;
    for (let i = 0; i < N; i++) {
      const ni = (i + 1) % N;
      const segM = Math.max(1, Math.hypot(rawNodes[ni].x - rawNodes[i].x, rawNodes[ni].z - rawNodes[i].z));
      const dy = ys[ni] - ys[i];
      const maxDy = 0.155 * segM;
      if (Math.abs(dy) > maxDy) {
        const excess = (Math.abs(dy) - maxDy) * 0.52 * Math.sign(dy);
        ys[i] += excess;
        ys[ni] -= excess;
        clampedAny = true;
      }
    }
    if (!clampedAny) break;
  }

  // Zero fake corner banking on flat circuits (eliminates hands-off inward gravity camber drift!)
  // Authentic FIA corner banking ONLY on genuinely banked turns: Zandvoort T3/T14 & Madring La Monumental.
  // Coordinate convention in trackRuntime2026.ts: y = py + sin(bankRad) * lat (lat > 0 is RIGHT).
  // Therefore inward banking has sign(bankDeg) === -sign(curv):
  //   - Left-hand turn (curv < 0): bankDeg > 0 (outside/RIGHT edge rises)
  //   - Right-hand turn (curv > 0): bankDeg < 0 (outside/LEFT edge rises)
  const raisedCos = (t, t0, t1) => {
    if (!isInRangeT(t, t0, t1)) return 0;
    const span = ((t1 - t0) % 1 + 1) % 1;
    if (span <= 1e-6) return 0;
    const u = (((t - t0) % 1 + 1) % 1) / span;
    return 0.5 * (1 - Math.cos(2 * Math.PI * u));
  };

  const bankVals = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const t = rawNodes[i].t;
    let bankDeg = 0;
    if (tr.id === 'zandvoort') {
      // T3 Hugenholtzbocht (left-hand, curv < 0)
      bankDeg += 10.0 * raisedCos(t, 0.190, 0.246);
      // T14 Arie Luyendykbocht (right-hand, curv > 0) — returns to 0° strictly before pit entry spur at t=0.944
      bankDeg -= 10.0 * raisedCos(t, 0.892, 0.944);
    } else if (tr.id === 'madrid') {
      // La Monumental banked left-hand sweep (curv < 0)
      bankDeg += 9.0 * raisedCos(t, 0.628, 0.674);
    }
    bankVals[i] = bankDeg;
  }

  // 2 passes of 3-tap cyclic [0.25, 0.5, 0.25] smoothing for butter-smooth banking transitions
  const bankTmp = new Float64Array(N);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < N; i++) {
      const iPrev = (i - 1 + N) % N;
      const iNext = (i + 1) % N;
      bankTmp[i] = 0.25 * bankVals[iPrev] + 0.5 * bankVals[i] + 0.25 * bankVals[iNext];
    }
    bankVals.set(bankTmp);
  }

  // Guarantee 100% dead-flat 0.0° banking across EVERY pit entry spur, pit complex, and 165m pit exit merge
  const flatPitStart = wrapT(tr.pitLane.entryT - 0.014);
  const flatPitEnd = wrapT(tr.pitLane.exitLineT + 165 / lengthMeters);
  for (let i = 0; i < N; i++) {
    if (isInRangeT(rawNodes[i].t, flatPitStart, flatPitEnd)) {
      bankVals[i] = 0;
    }
  }

  const spine = rawNodes.map((n, i) => ({
    x: Number(n.x.toFixed(2)),
    y: Number(Math.max(0, ys[i]).toFixed(2)),
    z: Number(n.z.toFixed(2)),
    bankDeg: Number(bankVals[i].toFixed(2)),
    curv: Number(n.k.toFixed(5)),
  }));

  return { spine, curvProbe, lengthMeters };
}

function detectFeatures(tr, curvProbe, lengthMeters) {
  const N = curvProbe.length;
  const pit = tr.pitLane;
  const pitSide = pit.side;
  const pitEntryMargin = wrapT(pit.entryT - 0.015);
  const pitExitMargin = wrapT(pit.exitLineT + 165 / lengthMeters);

  // 1. Detect corners -> Outside Entry Kerbs + Inside Apex Kerbs + Outside Exit Kerbs + Strict Corners
  const cornerKerbs = [];
  const strictCornersT = [];
  const corners = [];
  let inCorner = false;
  let cStart = 0;
  let cSign = 1;
  let peakK = 0;
  let peakI = 0;

  for (let i = 0; i < N; i++) {
    const k = curvProbe[i];
    const absK = Math.abs(k);
    const sgn = k >= 0 ? 1 : -1;
    if (!inCorner && absK > 0.0115) {
      inCorner = true;
      cStart = i;
      cSign = sgn;
      peakK = absK;
      peakI = i;
    } else if (inCorner) {
      if (absK > peakK && sgn === cSign) {
        peakK = absK;
        peakI = i;
      }
      if (absK < 0.0075 || sgn !== cSign || i === N - 1) {
        const cEnd = i;
        inCorner = false;
        const spanM = ((cEnd - cStart) / N) * lengthMeters;
        if (spanM >= 14 && peakK >= 0.013) {
          const startT = wrapT(cStart / N);
          const endT = wrapT(cEnd / N);
          const apexT = wrapT(peakI / N);
          corners.push({ startT, endT, apexT, sign: cSign, peakK });

          const insideSide = cSign > 0 ? 'right' : 'left';
          const outsideSide = cSign > 0 ? 'left' : 'right';

          const overlapsPit = (side, tA, tB) =>
            side === pitSide &&
            (isInRangeT(tA, pitEntryMargin, pitExitMargin) ||
              isInRangeT(tB, pitEntryMargin, pitExitMargin));

          // Outside corner-entry kerb on major braking corners (authentic FIA visual turn-in cue!)
          if (peakK >= 0.017) {
            const entryStartT = wrapT(startT - 28 / lengthMeters);
            const entryEndT = wrapT(startT + 4 / lengthMeters);
            if (!overlapsPit(outsideSide, entryStartT, entryEndT)) {
              cornerKerbs.push({
                startT: Number(entryStartT.toFixed(4)),
                endT: Number(entryEndT.toFixed(4)),
                side: outsideSide,
              });
            }
          }

          // Inside apex kerb
          if (!overlapsPit(insideSide, startT, endT)) {
            cornerKerbs.push({
              startT: Number(startT.toFixed(4)),
              endT: Number(endT.toFixed(4)),
              side: insideSide,
            });
          }

          // Outside exit kerb (late apex past corner exit)
          const exitStartT = wrapT(endT - 0.003);
          const exitEndT = wrapT(endT + Math.min(0.018, 80 / lengthMeters));
          if (!overlapsPit(outsideSide, exitStartT, exitEndT)) {
            cornerKerbs.push({
              startT: Number(exitStartT.toFixed(4)),
              endT: Number(exitEndT.toFixed(4)),
              side: outsideSide,
            });
          }

          strictCornersT.push([Number(startT.toFixed(4)), Number(exitEndT.toFixed(4))]);
        }
        // Immediately start opposite corner in S-bends / chicanes
        if (absK > 0.0115 && sgn !== cSign && i < N - 1) {
          inCorner = true;
          cStart = i;
          cSign = sgn;
          peakK = absK;
          peakI = i;
        }
      }
    }
  }

  // 2. Braking Zones: top 8 heavy braking corners separated by >= 260m
  const sortedCorners = corners.slice().sort((a, b) => b.peakK - a.peakK);
  const chosenBraking = [];
  for (const c of sortedCorners) {
    if (chosenBraking.length >= 8 || c.peakK < 0.015) break;
    const tooClose = chosenBraking.some((o) => Math.abs(deltaT(o.apexT, c.apexT)) * lengthMeters < 260);
    if (!tooClose) chosenBraking.push(c);
  }
  chosenBraking.sort((a, b) => a.apexT - b.apexT);
  const brakingZones = chosenBraking.map((c, idx) => ({
    corner: `Turn ${idx + 1}`,
    apexT: Number(c.apexT.toFixed(4)),
    boardsSide: c.sign > 0 ? 'left' : 'right',
    distancesM: c.peakK > 0.024 ? [200, 150, 100, 50] : [150, 100, 50],
  }));

  // 3. FIA DRS Zones: longest low-curvature straights (|curv| < 0.0052)
  const straights = [];
  let inStr = false;
  let sStart = 0;
  for (let i = 0; i < N * 2; i++) {
    const idx = i % N;
    const straightHere = Math.abs(curvProbe[idx]) < 0.0052;
    if (!inStr && straightHere && i < N) {
      inStr = true;
      sStart = i;
    } else if (inStr && (!straightHere || i === sStart + N - 1)) {
      inStr = false;
      const lenM = ((i - sStart) / N) * lengthMeters;
      if (lenM >= 220) {
        straights.push({
          startIdx: sStart % N,
          endIdx: i % N,
          spanFrac: (i - sStart) / N,
          lenM,
        });
      }
      if (i >= N) break;
    }
  }
  const uniqueStraights = [];
  for (const st of straights) {
    const midT = wrapT(st.startIdx / N + st.spanFrac * 0.5);
    if (!uniqueStraights.some((u) => Math.abs(deltaT(u.midT, midT)) * lengthMeters < 220)) {
      uniqueStraights.push({ ...st, midT });
    }
  }
  uniqueStraights.sort((a, b) => b.lenM - a.lenM);
  const maxDrsCount = tr.id === 'monaco' ? 1 : 2;
  const drsZones = uniqueStraights.slice(0, maxDrsCount).map((st) => {
    const marginStartT = Math.min(st.spanFrac * 0.25, 75 / lengthMeters);
    const marginEndT = Math.min(st.spanFrac * 0.22, 65 / lengthMeters);
    const startT = wrapT(st.startIdx / N + marginStartT);
    const endT = wrapT(st.startIdx / N + Math.max(marginStartT + 0.04, st.spanFrac - marginEndT));
    const detectionT = wrapT(st.startIdx / N - 140 / lengthMeters);
    return {
      detectionT: Number(detectionT.toFixed(4)),
      startT: Number(startT.toFixed(4)),
      endT: Number(endT.toFixed(4)),
    };
  });
  if (drsZones.length === 0) {
    drsZones.push({ detectionT: 0.88, startT: 0.94, endT: 0.04 });
  }

  const overtakeZonesT = uniqueStraights
    .slice(0, 4)
    .map((st) => [Number(wrapT(st.startIdx / N).toFixed(4)), Number(wrapT(st.endIdx / N).toFixed(4))]);

  const mistakeZonesT = chosenBraking.slice(0, 4).map((c) => ({
    t: Number(c.apexT.toFixed(4)),
    severity: 0.55,
    reason: 'lockup_wide',
  }));

  return { cornerKerbs, brakingZones, strictCornersT, drsZones, overtakeZonesT, mistakeZonesT };
}

function buildSvgFromSpine(spine, pitSide) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of spine) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxZ - minZ);
  const pad = 16;
  const sc = Math.min((180 - pad * 2) / w, (120 - pad * 2) / h);
  const ox = (180 - w * sc) * 0.5 - minX * sc;
  const oz = (120 - h * sc) * 0.5 - minZ * sc;
  const mapPt = (p) => [Number((p.x * sc + ox).toFixed(1)), Number((p.z * sc + oz).toFixed(1))];

  const step = Math.max(1, Math.floor(spine.length / 130));
  const dParts = [];
  for (let i = 0; i < spine.length; i += step) {
    const [sx, sy] = mapPt(spine[i]);
    dParts.push(`${i === 0 ? 'M' : 'L'} ${sx} ${sy}`);
  }
  dParts.push('Z');
  const startXY = mapPt(spine[0]);

  const pitSign = pitSide === 'right' ? 1 : -1;
  const pitPts = [];
  const pitN = 10;
  for (let k = 0; k < pitN; k++) {
    const frac = -0.06 + (k / (pitN - 1)) * 0.11;
    const idx = Math.floor(wrapT(frac) * spine.length) % spine.length;
    const p = spine[idx];
    const n = spine[(idx + 1) % spine.length];
    const tx = n.x - p.x;
    const tz = n.z - p.z;
    const tl = Math.max(1e-4, Math.hypot(tx, tz));
    const rx = -tz / tl;
    const rz = tx / tl;
    const [px, py] = mapPt(p);
    pitPts.push(
      `${k === 0 ? 'M' : 'L'} ${(px + rx * pitSign * 5.2).toFixed(1)} ${(py + rz * pitSign * 5.2).toFixed(1)}`
    );
  }

  let lmIdx = Math.floor(spine.length * 0.5);
  let bestCurv = 0;
  for (let i = Math.floor(spine.length * 0.2); i < Math.floor(spine.length * 0.8); i++) {
    if (Math.abs(spine[i].curv) > bestCurv) {
      bestCurv = Math.abs(spine[i].curv);
      lmIdx = i;
    }
  }
  const landmarkPin = mapPt(spine[lmIdx]);
  return { svgPath: dParts.join(' '), pitPath: pitPts.join(' '), startXY, landmarkPin };
}

// Validate 1:1 against authoritative bacinger/f1-circuits 2026 championship manifest
const manifest2026 = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
if (manifest2026.length !== 23) {
  throw new Error(`Expected 23 circuits in f1-locations-2026.json, got ${manifest2026.length}`);
}

const existing = JSON.parse(fs.readFileSync(TRACKS_JSON, 'utf8'));
existing.tracks.sort((a, b) => a.round - b.round);

const tracksOut = [];
const previewsOut = [];

for (let idx = 0; idx < existing.tracks.length; idx++) {
  const baseTr = existing.tracks[idx];
  const manifestEntry = manifest2026[idx];
  const geoId = TRACK_TO_GEO_ID[baseTr.id];
  if (!manifestEntry || manifestEntry.id !== geoId) {
    throw new Error(
      `Round ${baseTr.round} (${baseTr.id}) mapped to ${geoId}, but f1-locations-2026.json expects ${manifestEntry?.id}`
    );
  }

  // Calibrated Monaco mc-1929.geojson landmark metadata (t=0 at Boulevard Albert 1er start/finish)
  const tr =
    baseTr.id === 'monaco'
      ? {
          ...baseTr,
          hasTunnel: true,
          tunnelRangeT: [0.46, 0.59],
          pitLane: {
            side: 'right',
            entryT: 0.905,
            entryLineT: 0.935,
            boxStopT: 0.975,
            exitLineT: 0.045,
            speedLimitKmh: 60,
            optimalTurnInSpeedKmh: 95,
          },
          segments: [
            {
              name: 'Start Straight, Sainte Devote & Beau Rivage Climb',
              rangeT: [0.0, 0.28],
              left: 'zero_runoff,armco_tight,cream_belle_epoque_apartments',
              right: 'zero_runoff,stone_retaining_wall,casino_palms_and_facade',
            },
            {
              name: 'Casino Square, Mirabeau & Fairmont Hairpin',
              rangeT: [0.28, 0.46],
              left: 'zero_runoff,armco_tight,hotel_facades_then_dark_tunnel',
              right: 'zero_runoff,stone_retaining_wall,casino_palms_and_facade',
            },
            {
              name: 'Portier & Harbor Tunnel',
              rangeT: [0.46, 0.62],
              left: 'zero_runoff,concrete_wall,hotel_facades_then_dark_tunnel',
              right: 'zero_runoff,armco_tight,tunnel_pillars_sea_glimpse',
            },
            {
              name: 'Nouvelle Chicane, Tabac, Swimming Pool & Rascasse',
              rangeT: [0.62, 1.0],
              left: 'zero_runoff,armco_tight,harbor_packed_with_white_yachts',
              right: 'zero_runoff,armco_tight,blue_swimming_pool,grandstands,cafe_buildings',
            },
          ],
        }
      : baseTr.id === 'zandvoort'
        ? {
            ...baseTr,
            pitLane: {
              ...baseTr.pitLane,
              side: 'right',
              entryT: 0.958,      // entryStartT = 0.944 (dead-flat 128m pit entry spur after T14 banking finishes!)
              entryLineT: 0.974,  // Speed limit line right at start of flat front straight
              boxStopT: 0.002,    // Team pit boxes along main straight (~101m run-up to holographic turn-in box)
              exitLineT: 0.032,   // Pit exit line ~128m after box, ~68m before Tarzanbocht T1
              speedLimitKmh: 80,
              optimalTurnInSpeedKmh: 125,
            },
          }
        : baseTr;

  const rawPts = loadCanonicalGeoCoords(tr, geoId);
  const { spine, curvProbe, lengthMeters } = buildClothoidAdaptiveSpine(tr, rawPts);
  const features = detectFeatures(tr, curvProbe, lengthMeters);

  // Measure smoothness stats
  let minSeg = Infinity;
  let maxSeg = 0;
  let maxDeflectDeg = 0;
  let maxSlopePct = 0;
  for (let i = 0; i < spine.length; i++) {
    const p = spine[(i - 1 + spine.length) % spine.length];
    const q = spine[i];
    const r = spine[(i + 1) % spine.length];
    const ax = q.x - p.x;
    const az = q.z - p.z;
    const bx = r.x - q.x;
    const bz = r.z - q.z;
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    if (lb < minSeg) minSeg = lb;
    if (lb > maxSeg) maxSeg = lb;
    const dot = Math.max(-1, Math.min(1, (ax * bx + az * bz) / Math.max(1e-6, la * lb)));
    const deg = (Math.acos(dot) * 180) / Math.PI;
    if (deg > maxDeflectDeg) maxDeflectDeg = deg;
    const slopePct = (Math.abs(r.y - q.y) / Math.max(0.5, lb)) * 100;
    if (slopePct > maxSlopePct) maxSlopePct = slopePct;
  }

  const ys = spine.map((p) => p.y);
  const yRange = Math.max(...ys) - Math.min(...ys);
  const maxCurv = Math.max(...spine.map((p) => Math.abs(p.curv)));
  const minR = maxCurv > 1e-5 ? 1 / maxCurv : 999;

  const cleanShortName =
    tr.id === 'sepang' ? 'Sepang International' : (tr.shortName || tr.name);
  const updated = {
    ...tr,
    shortName: cleanShortName,
    geojsonId: geoId,
    cornerKerbs: features.cornerKerbs,
    brakingZones: features.brakingZones,
    drsZones: features.drsZones,
    trackLimits: {
      ...(tr.trackLimits || { whiteLineMarginMeters: 0.2, warningsAllowed: 3, penaltySeconds: 5 }),
      strictCornersT: features.strictCornersT,
    },
    aiProfile: {
      ...(tr.aiProfile || { basePitLossSec: 22.0 }),
      overtakeZonesT: features.overtakeZonesT,
      mistakeZonesT: features.mistakeZonesT,
    },
    spine,
  };
  tracksOut.push(updated);

  const { svgPath, pitPath, startXY, landmarkPin } = buildSvgFromSpine(spine, tr.pitLane.side);
  previewsOut.push({
    round: tr.round,
    id: tr.id,
    name: cleanShortName,
    country: tr.country,
    region: tr.region,
    lengthKm: tr.lengthKm,
    laps: tr.laps,
    direction: tr.direction,
    pitSide: tr.pitLane.side,
    pitSpeedLimitKmh: tr.pitLane.speedLimitKmh,
    sky: tr.sky,
    kerbs: tr.kerbs,
    lightingLabel: tr.lightingLabel,
    landmarks: tr.landmarks,
    svgPath,
    pitPath,
    startXY,
    landmarkPin,
  });

  console.log(
    `R${String(tr.round).padStart(2, '0')} ${tr.id.padEnd(11)} [${geoId}] pts=${String(spine.length).padEnd(3)} seg=[${minSeg.toFixed(1)},${maxSeg.toFixed(1)}]m defl=${maxDeflectDeg.toFixed(1).padStart(4)}deg slope=${maxSlopePct.toFixed(1).padStart(4)}% minR=${minR.toFixed(1).padStart(5)}m yRng=${yRange.toFixed(1).padStart(4)}m kerbs=${features.cornerKerbs.length}`
  );
}

tracksOut.sort((a, b) => a.round - b.round);
previewsOut.sort((a, b) => a.round - b.round);

fs.writeFileSync(TRACKS_JSON, JSON.stringify({ season: 2026, tracks: tracksOut }));
const tsCode = `// Auto-generated 1:1 GPS circuit previews from bacinger/f1-circuits 2026 GeoJSON
export type CircuitRegion = 'ASIA_PACIFIC' | 'MIDDLE_EAST' | 'EUROPE' | 'AMERICAS';
export type TrackDirection = 'CW' | 'CCW' | 'FIGURE_8';

export interface CircuitPreview2026 {
  round: number;
  id: string;
  name: string;
  country: string;
  region: CircuitRegion;
  lengthKm: number;
  laps: number;
  direction: TrackDirection;
  pitSide: 'left' | 'right';
  pitSpeedLimitKmh: number;
  sky: [string, string, string];
  kerbs: string[];
  lightingLabel: string;
  landmarks: string[];
  svgPath: string;
  pitPath: string;
  startXY: [number, number];
  landmarkPin: [number, number];
}

export const CIRCUITS_2026: CircuitPreview2026[] = ${JSON.stringify(previewsOut, null, 2)};
`;
fs.writeFileSync(PREVIEWS_TS, tsCode);
console.log(
  `\nRebuilt ${tracksOut.length} canonical 2026 bacinger/f1-circuits tracks -> ${(fs.statSync(TRACKS_JSON).size / 1024).toFixed(1)} KB`
);
