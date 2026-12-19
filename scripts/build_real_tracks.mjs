import fs from 'node:fs';
import path from 'node:path';

/**
 * Generates real 1:1 GPS-accurate `src/data/tracks2026_detailed.json` AND
 * `src/hub/circuitPreviews2026.ts` by combining the uploaded 2026 Track Bible
 * metadata with MIT-licensed `bacinger/f1-circuits` GeoJSON centerlines.
 */

const GEO_DIR = '/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/093f2546-1114-4847-ba5a-3733069642de/scratch/geojson';
const UPLOAD_TRACKS = '/home/antigravity/f1-2026/igpu-stage/tracks2026_detailed.json';
const UPLOAD_PREVIEWS = '/home/antigravity/f1-2026/igpu-stage/circuitPreviews2026.ts';
const OUT_JSON = '/home/antigravity/f1-2026-igpu/src/data/tracks2026_detailed.json';
const OUT_PREVIEWS = '/home/antigravity/f1-2026-igpu/src/hub/circuitPreviews2026.ts';

// Match each track id -> GeoJSON file, rotation (deg), reverse flag, real lengthKm, laps, country, region, elevation peak (m), banked turns
const GEO_MAP = {
  melbourne:   { file: 'au-1953.geojson', lengthKm: 5.278, laps: 58, country: 'Australia', region: 'ASIA_PACIFIC', pitSpeedLimitKmh: 60, elevAmp: 4, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Late Afternoon Sun', landmarks: ['Albert Park Lake', 'Melbourne Skyline'], shortName: 'Albert Park' },
  shanghai:    { file: 'cn-2004.geojson', lengthKm: 5.451, laps: 56, country: 'China', region: 'ASIA_PACIFIC', pitSpeedLimitKmh: 80, elevAmp: 7, bankMax: 2, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Overcast Hazy Day', landmarks: ['Twin Bridge Towers', 'Lotus Roof Stands'], shortName: 'Shanghai Int’l' },
  suzuka:      { file: 'jp-1962.geojson', lengthKm: 5.807, laps: 53, country: 'Japan', region: 'ASIA_PACIFIC', pitSpeedLimitKmh: 80, elevAmp: 40, bankMax: 2, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Crisp Daylight', landmarks: ['Overpass Bridge', 'Ferris Wheel'], shortName: 'Suzuka Circuit' },
  miami:       { file: 'us-2022.geojson', lengthKm: 5.412, laps: 57, country: 'United States', region: 'AMERICAS', pitSpeedLimitKmh: 80, elevAmp: 5, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Bright Florida Sun', landmarks: ['Hard Rock Stadium', 'Faux Marina'], shortName: 'Miami Int’l' },
  montreal:    { file: 'ca-1978.geojson', lengthKm: 4.361, laps: 70, country: 'Canada', region: 'AMERICAS', pitSpeedLimitKmh: 80, elevAmp: 4, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Bright Summer Sun', landmarks: ['Rowing Basin', 'Wall of Champions'], shortName: 'Gilles Villeneuve' },
  monaco:      { file: 'mc-1929.geojson', lengthKm: 3.337, laps: 78, country: 'Monaco', region: 'EUROPE', pitSpeedLimitKmh: 60, elevAmp: 42, bankMax: 0, rot: 118, reverse: false, sfOffset: 0, lightingLabel: 'Mediterranean Sun', landmarks: ['Harbor Yachts', 'Louis II Tunnel'], shortName: 'Monaco' },
  barcelona:   { file: 'es-1991.geojson', lengthKm: 4.657, laps: 66, country: 'Spain', region: 'EUROPE', pitSpeedLimitKmh: 80, elevAmp: 29, bankMax: 1.5, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Warm Spanish Sun', landmarks: ['Scoreboard Tower', 'Catalan Hills'], shortName: 'Barcelona' },
  spielberg:   { file: 'at-1969.geojson', lengthKm: 4.318, laps: 71, country: 'Austria', region: 'EUROPE', pitSpeedLimitKmh: 80, elevAmp: 65, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Crisp Alpine Daylight', landmarks: ['Red Bull Statue', 'Styrian Mountains'], shortName: 'Red Bull Ring' },
  silverstone: { file: 'gb-1948.geojson', lengthKm: 5.891, laps: 52, country: 'Great Britain', region: 'EUROPE', pitSpeedLimitKmh: 80, elevAmp: 9, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Bright UK Overcast', landmarks: ['The Wing Pit Building', 'Copse Stands'], shortName: 'Silverstone' },
  spa:         { file: 'be-1925.geojson', lengthKm: 7.004, laps: 44, country: 'Belgium', region: 'EUROPE', pitSpeedLimitKmh: 80, elevAmp: 101, bankMax: 2, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Moody Ardennes Sky', landmarks: ['Eau Rouge Climb', 'Ardennes Pines'], shortName: 'Spa-Francorchamps' },
  budapest:    { file: 'hu-1986.geojson', lengthKm: 4.381, laps: 70, country: 'Hungary', region: 'EUROPE', pitSpeedLimitKmh: 80, elevAmp: 28, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Hot Summer Sun', landmarks: ['Natural Bowl', 'Red/White Paddock'], shortName: 'Hungaroring' },
  zandvoort:   { file: 'nl-1948.geojson', lengthKm: 4.259, laps: 72, country: 'Netherlands', region: 'EUROPE', pitSpeedLimitKmh: 80, elevAmp: 15, bankMax: 17.2, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Breezy Coastal Day', landmarks: ['Sand Dunes', 'Banked Luyendyk'], shortName: 'Zandvoort' },
  monza:       { file: 'it-1922.geojson', lengthKm: 5.793, laps: 53, country: 'Italy', region: 'EUROPE', pitSpeedLimitKmh: 80, elevAmp: 11, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Golden Italian Sun', landmarks: ['Old Oval Banking', 'Royal Park Canopy'], shortName: 'Monza' },
  madrid:      { file: 'es-2026.geojson', lengthKm: 5.474, laps: 57, country: 'Spain', region: 'EUROPE', pitSpeedLimitKmh: 80, elevAmp: 16, bankMax: 13.5, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Warm Madrid Daylight', landmarks: ['La Monumental', 'IFEMA Pavilions'], shortName: 'Madring Madrid' },
  baku:        { file: 'az-2016.geojson', lengthKm: 6.003, laps: 51, country: 'Azerbaijan', region: 'MIDDLE_EAST', pitSpeedLimitKmh: 80, elevAmp: 25, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Crisp Late Afternoon', landmarks: ['Castle Wall', 'Flame Towers'], shortName: 'Baku City' },
  sepang:      { file: 'my-1999.geojson', lengthKm: 5.543, laps: 56, country: 'Malaysia', region: 'ASIA_PACIFIC', pitSpeedLimitKmh: 80, elevAmp: 14, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Tropical Daylight', landmarks: ['Hibiscus Grandstand', 'Twin Straights'], shortName: 'Sepang (Bahrain GP)' },
  singapore:   { file: 'sg-2008.geojson', lengthKm: 4.940, laps: 62, country: 'Singapore', region: 'ASIA_PACIFIC', pitSpeedLimitKmh: 80, elevAmp: 5, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Floodlit Night', landmarks: ['Marina Bay Sands', 'Singapore Flyer'], shortName: 'Marina Bay' },
  austin:      { file: 'us-2012.geojson', lengthKm: 5.513, laps: 56, country: 'United States', region: 'AMERICAS', pitSpeedLimitKmh: 80, elevAmp: 41, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Bright Texas Sun', landmarks: ['Observation Tower', 'Blind T1 Climb'], shortName: 'COTA Austin' },
  mexico:      { file: 'mx-1962.geojson', lengthKm: 4.304, laps: 71, country: 'Mexico', region: 'AMERICAS', pitSpeedLimitKmh: 80, elevAmp: 3, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'High-Altitude Sun', landmarks: ['Foro Sol Stadium', '1.2km Straight'], shortName: 'Mexico City' },
  interlagos:  { file: 'br-1940.geojson', lengthKm: 4.309, laps: 71, country: 'Brazil', region: 'AMERICAS', pitSpeedLimitKmh: 80, elevAmp: 43, bankMax: 2, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Tropical Daylight', landmarks: ['Senna S Drop', 'São Paulo Skyline'], shortName: 'Interlagos' },
  lasvegas:    { file: 'us-2023.geojson', lengthKm: 6.201, laps: 50, country: 'United States', region: 'AMERICAS', pitSpeedLimitKmh: 80, elevAmp: 4, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Desert Night', landmarks: ['The Sphere', 'Las Vegas Strip'], shortName: 'Las Vegas Strip' },
  lusail:      { file: 'qa-2004.geojson', lengthKm: 5.419, laps: 57, country: 'Qatar', region: 'MIDDLE_EAST', pitSpeedLimitKmh: 80, elevAmp: 3, bankMax: 0, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Floodlit Desert Night', landmarks: ['Arched Pit Building', 'Light Towers'], shortName: 'Lusail Qatar' },
  abudhabi:    { file: 'ae-2009.geojson', lengthKm: 5.281, laps: 58, country: 'UAE', region: 'MIDDLE_EAST', pitSpeedLimitKmh: 80, elevAmp: 8, bankMax: 4.9, rot: 0, reverse: false, sfOffset: 0, lightingLabel: 'Golden Twilight', landmarks: ['W Hotel Bridge', 'Marina Yachts'], shortName: 'Yas Marina' },
};

// Alias normalization between uploaded JSON ids and canonical ids
const ID_ALIASES = {
  las_vegas: 'lasvegas',
  qatar: 'lusail',
  abu_dhabi: 'abudhabi',
  bahrain_sepang: 'sepang',
  austria: 'spielberg',
  hungary: 'budapest',
  brazil: 'interlagos',
  madring: 'madrid',
  cota: 'austin',
  mexico_city: 'mexico',
  great_britain: 'silverstone',
};

function normalizeId(raw) {
  return ID_ALIASES[raw] || raw;
}

function loadGeoRing(filename, lengthMeters, elevAmp, bankMax, rotDeg, reverse, isSuzuka, isMonaco) {
  const geo = JSON.parse(fs.readFileSync(path.join(GEO_DIR, filename), 'utf8'));
  const coords = geo.features[0].geometry.coordinates; // [lon, lat][]
  const pts = coords.slice();
  // Remove closing duplicate if present
  if (pts.length > 2) {
    const first = pts[0], last = pts[pts.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6) pts.pop();
  }
  if (reverse) pts.reverse();

  // Equirectangular projection to local meters
  let meanLat = 0, meanLon = 0;
  for (const [lon, lat] of pts) { meanLon += lon; meanLat += lat; }
  meanLon /= pts.length; meanLat /= pts.length;
  const cosLat = Math.cos(meanLat * Math.PI / 180);
  const radRot = (rotDeg * Math.PI) / 180;
  const cr = Math.cos(radRot), sr = Math.sin(radRot);

  let raw = pts.map(([lon, lat]) => {
    const x0 = (lon - meanLon) * 111320 * cosLat;
    const z0 = -(lat - meanLat) * 110540; // north = -Z (Three.js forward!)
    return [x0 * cr - z0 * sr, x0 * sr + z0 * cr];
  });

  // Compute raw perimeter & scale accurately to official FIA lengthMeters
  let rawLen = 0;
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i], b = raw[(i + 1) % raw.length];
    rawLen += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const scale = lengthMeters / rawLen;
  raw = raw.map(([x, z]) => [x * scale, z * scale]);

  // Cumulative arc-length resampling to 120 uniform points (lightweight, silky smooth Catmull-Rom)
  const N = 120;
  const cum = [0];
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i], b = raw[(i + 1) % raw.length];
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = cum[raw.length];
  const resampled = [];
  for (let k = 0; k < N; k++) {
    const target = (k / N) * total;
    let idx = 0;
    while (idx < raw.length - 1 && cum[idx + 1] < target) idx++;
    const segLen = Math.max(1e-6, cum[idx + 1] - cum[idx]);
    const frac = (target - cum[idx]) / segLen;
    const a = raw[idx], b = raw[(idx + 1) % raw.length];
    resampled.push([a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac]);
  }

  // Smoothly align signed elevation y(t) and banking deg(t)
  const spine = [];
  for (let k = 0; k < N; k++) {
    const t = k / N;
    const [x, z] = resampled[k];
    // Signed curvature for apex kerb / braking board / banking detection
    const prev = resampled[(k - 1 + N) % N];
    const next = resampled[(k + 1) % N];
    const dx1 = x - prev[0], dz1 = z - prev[1];
    const dx2 = next[0] - x, dz2 = next[1] - z;
    const l1 = Math.max(1e-3, Math.hypot(dx1, dz1));
    const l2 = Math.max(1e-3, Math.hypot(dx2, dz2));
    const cross = (dx1 * dz2 - dz1 * dx2) / (l1 * l2);
    const curv = Math.max(-0.08, Math.min(0.08, cross / ((l1 + l2) * 0.5)));

    let y = 0;
    if (isSuzuka) {
      // Smooth figure-8 bridge clearance (+7.5m over lower deck around t=0.42..0.48)
      const dBridge = Math.min(Math.abs(t - 0.44), 1 - Math.abs(t - 0.44));
      const bump = dBridge < 0.08 ? Math.cos((dBridge / 0.08) * Math.PI * 0.5) ** 2 * 7.8 : 0;
      y = bump + elevAmp * 0.35 * (0.5 - 0.5 * Math.cos(t * Math.PI * 2 + 0.6)) + elevAmp * 0.14 * Math.sin(t * Math.PI * 4);
    } else if (isMonaco) {
      // Steep climb up to Casino (t=0.14..0.28), drop to harbor tunnel (t=0.45..0.55)
      const hill = Math.exp(-(((t - 0.23) / 0.12) ** 2));
      y = hill * elevAmp * 0.92 + (1 - hill) * 2.0 * (0.5 + 0.5 * Math.sin(t * Math.PI * 2));
    } else {
      // Periodic smooth cosine terrain profile matching real elevation swing
      y = elevAmp * 0.5 * (1 - Math.cos(t * Math.PI * 2)) * 0.65 + elevAmp * 0.18 * Math.sin(t * Math.PI * 4);
    }

    const bankDeg = bankMax > 0 && Math.abs(curv) > 0.008 ? Math.sign(curv) * Math.min(bankMax, Math.abs(curv) * 420) : 0;
    spine.push({
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(2)),
      z: Number(z.toFixed(1)),
      bankDeg: Number(bankDeg.toFixed(1)),
      curv: Number(curv.toFixed(5)),
    });
  }

  // Signed winding area (determine true CW vs CCW)
  let area2 = 0;
  for (let k = 0; k < N; k++) {
    const a = resampled[k], b = resampled[(k + 1) % N];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return { spine, totalLengthM: Math.round(total), area2 };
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
  const step = 2; // 60 crisp vertices per SVG preview
  const dParts = [];
  for (let i = 0; i < spine.length; i += step) {
    const [sx, sy] = mapPt(spine[i]);
    dParts.push(`${i === 0 ? 'M' : 'L'} ${sx} ${sy}`);
  }
  dParts.push('Z');
  const startXY = mapPt(spine[0]);

  // Pit line parallel offset near start/finish (t=0.92..0.04)
  const pitSign = pitSide === 'right' ? 1 : -1;
  const pitPts = [];
  const idxs = [];
  for (let i = spine.length - 8; i < spine.length; i += 2) idxs.push(i);
  for (let i = 0; i <= 6; i += 2) idxs.push(i);
  for (let k = 0; k < idxs.length; k++) {
    const i = idxs[k];
    const p = spine[i];
    const n = spine[(i + 1) % spine.length];
    const tx = n.x - p.x, tz = n.z - p.z;
    const tl = Math.max(1e-4, Math.hypot(tx, tz));
    // screen right vector perpendicular to tangent (tx, tz)
    const rx = -tz / tl, rz = tx / tl;
    const [px, py] = mapPt(p);
    pitPts.push(`${k === 0 ? 'M' : 'L'} ${(px + rx * pitSign * 5.2).toFixed(1)} ${(py + rz * pitSign * 5.2).toFixed(1)}`);
  }

  // Landmark pin around mid-lap peak interest point (curv max away from start)
  let lmIdx = Math.floor(spine.length * 0.5);
  let bestCurv = 0;
  for (let i = Math.floor(spine.length * 0.25); i < Math.floor(spine.length * 0.78); i++) {
    if (Math.abs(spine[i].curv) > bestCurv) { bestCurv = Math.abs(spine[i].curv); lmIdx = i; }
  }
  const landmarkPin = mapPt(spine[lmIdx]);

  return { svgPath: dParts.join(' '), pitPath: pitPts.join(' '), startXY, landmarkPin };
}

function detectBrakingAndKerbs(spine) {
  const N = spine.length;
  const kerbs = [];
  const brakingZones = [];
  const strictCornersT = [];
  const mistakeZonesT = [];
  let inKerb = false;
  let kStart = 0;
  let kSide = 'left';

  for (let i = 0; i < N; i++) {
    const absK = Math.abs(spine[i].curv);
    if (absK > 0.011 && !inKerb) {
      inKerb = true;
      kStart = i;
      kSide = spine[i].curv >= 0 ? 'right' : 'left';
    } else if ((absK <= 0.008 || i === N - 1) && inKerb) {
      inKerb = false;
      const startT = Number((kStart / N).toFixed(3));
      const endT = Number((i / N).toFixed(3));
      if (endT - startT >= 0.008) {
        kerbs.push({ startT, endT, side: kSide });
        if (endT - startT <= 0.07) {
          strictCornersT.push([startT, endT]);
        }
      }
    }
  }

  // Pick top 6 sharpest corners separated by at least 8% lap for braking boards (150/100/50m)
  const candidates = spine.map((p, i) => ({ i, absK: Math.abs(p.curv), sign: p.curv >= 0 ? 1 : -1 }))
    .sort((a, b) => b.absK - a.absK);
  const chosen = [];
  for (const c of candidates) {
    if (chosen.length >= 6 || c.absK < 0.013) break;
    const tooClose = chosen.some(o => {
      const d = Math.abs(o.i - c.i);
      return Math.min(d, N - d) < 10;
    });
    if (!tooClose) chosen.push(c);
  }
  chosen.sort((a, b) => a.i - b.i);
  chosen.forEach((c, idx) => {
    const apexT = Number((c.i / N).toFixed(3));
    brakingZones.push({
      corner: `Turn ${idx + 1}`,
      apexT,
      boardsSide: c.sign > 0 ? 'left' : 'right',
      distancesM: [150, 100, 50],
    });
    if (idx < 3) {
      mistakeZonesT.push({ t: apexT, type: 'lockup_wide', probability: 0.04 });
    }
  });

  // Straightest sections become overtake zones
  const overtakeZonesT = [];
  let inStr = false, s0 = 0;
  for (let i = 0; i < N; i++) {
    if (Math.abs(spine[i].curv) < 0.0045 && !inStr) { inStr = true; s0 = i; }
    else if ((Math.abs(spine[i].curv) >= 0.0045 || i === N - 1) && inStr) {
      inStr = false;
      if (i - s0 >= 8) {
        overtakeZonesT.push([Number((s0 / N).toFixed(3)), Number((i / N).toFixed(3))]);
      }
    }
  }

  return { kerbs, brakingZones, strictCornersT, mistakeZonesT, overtakeZonesT };
}

const uploaded = JSON.parse(fs.readFileSync(UPLOAD_TRACKS, 'utf8'));
const tracksOut = [];
const previewsOut = [];

for (let idx = 0; idx < uploaded.tracks.length; idx++) {
  const src = uploaded.tracks[idx];
  const cid = normalizeId(src.id);
  const meta = GEO_MAP[cid];
  if (!meta) {
    console.warn('Skipping unmapped track id:', src.id);
    continue;
  }
  const { spine } = loadGeoRing(
    meta.file,
    meta.lengthKm * 1000,
    meta.elevAmp,
    meta.bankMax,
    meta.rot,
    meta.reverse,
    cid === 'suzuka',
    cid === 'monaco'
  );

  // Singapore/Baku/Miami/Austin/Interlagos/Vegas/AbuDhabi are CCW -> check pit side matches uploaded Bible
  const pitSide = src.pitLane?.side || 'right';
  const { svgPath, pitPath, startXY, landmarkPin } = buildSvgFromSpine(spine, pitSide);
  const { kerbs, brakingZones, strictCornersT, mistakeZonesT, overtakeZonesT } = detectBrakingAndKerbs(spine);

  const trackEntry = {
    round: src.round ?? (idx + 1),
    id: cid,
    name: src.name,
    shortName: meta.shortName,
    country: meta.country,
    region: meta.region,
    lengthKm: meta.lengthKm,
    laps: meta.laps,
    direction: src.direction,
    widthM: src.widthM,
    lighting: src.lighting,
    lightingLabel: meta.lightingLabel,
    sky: src.sky,
    kerbs: src.kerbs,
    sectors: [0.33, 0.67],
    pitLane: {
      ...src.pitLane,
      side: pitSide,
      speedLimitKmh: meta.pitSpeedLimitKmh,
      optimalTurnInSpeedKmh: meta.pitSpeedLimitKmh === 60 ? 105 : 125,
    },
    segments: src.segments,
    landmarks: meta.landmarks,
    cornerKerbs: kerbs,
    brakingZones,
    trackLimits: {
      whiteLineMarginMeters: 0.2,
      warningsAllowed: 3,
      penaltySeconds: 5,
      strictCornersT,
    },
    aiProfile: {
      overtakeZonesT,
      mistakeZonesT,
      basePitLossSec: cid === 'monaco' ? 20.5 : cid === 'silverstone' ? 21.0 : 22.5,
    },
    hasTunnel: cid === 'monaco' || cid === 'madrid',
    tunnelRangeT: cid === 'monaco' ? [0.44, 0.56] : cid === 'madrid' ? [0.32, 0.37] : null,
    spine, // 120 1:1 GPS [x, y, z, bankDeg, curv] samples
  };
  tracksOut.push(trackEntry);

  previewsOut.push({
    round: trackEntry.round,
    id: cid,
    name: meta.shortName,
    country: meta.country,
    region: meta.region,
    lengthKm: meta.lengthKm,
    laps: meta.laps,
    direction: src.direction,
    pitSide,
    pitSpeedLimitKmh: meta.pitSpeedLimitKmh,
    sky: src.sky,
    kerbs: src.kerbs,
    lightingLabel: meta.lightingLabel,
    landmarks: meta.landmarks,
    svgPath,
    pitPath,
    startXY,
    landmarkPin,
  });
}

tracksOut.sort((a, b) => a.round - b.round);
previewsOut.sort((a, b) => a.round - b.round);

fs.writeFileSync(OUT_JSON, JSON.stringify({ season: 2026, tracks: tracksOut }));
const tsCode = `// Auto-generated 1:1 GPS circuit previews from bacinger/f1-circuits GeoJSON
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
fs.writeFileSync(OUT_PREVIEWS, tsCode);
console.log(`Generated ${tracksOut.length} 1:1 GPS circuits -> ${OUT_JSON} (${(fs.statSync(OUT_JSON).size/1024).toFixed(1)} KB) & ${OUT_PREVIEWS}`);
