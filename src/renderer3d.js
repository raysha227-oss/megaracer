/**
 * F1 2026-2027 Simulator — 3D Camera-Space Perspective Canvas 2D Renderer
 *
 * Zero-dependency pure ES module compatible with modern browsers and Node.js ESM tests.
 * Uses true world-space track coordinates (x, y, z), banking, slope, near-plane clipping
 * (zNear = 1.1m), adaptive road segmentation, circuit-specific lighting/scenery/weather,
 * Monaco tunnel, start gantry with 5 live red lights, articulated 2026 F1 cars with all
 * 11 constructor liveries, active wing animations, FIA 2026 rear/endplate ERS lights,
 * rain/smoke/spark VFX, and dual live rear-view mirrors.
 */

import { CAR_CONSTANTS, TYRE_COMPOUNDS, BROADCAST_COLORS } from './constants.js';

// ---------------------------------------------------------------------------
// Projection & Simulation Constants
// ---------------------------------------------------------------------------
const Z_NEAR = 1.1;
const EYE_HEIGHT = 0.94;          // Authentic low tub driver eye height above track surface (m)
const MAX_DRAW_DIST = 1150;       // Long forward sightline (920..1150m) on ~66 world-locked slices
const MIRROR_DRAW_DIST = 260;     // Panoramic rear-view mirror lookback distance (>= 240m)
const MAX_CAR_DIST = 850;         // Max rival car draw distance (m)
const TAG_MAX_DIST = 98;          // Max distance for floating 3-letter broadcast tags (m)
const V_FOV_TAN = 0.50;           // ~53 deg natural non-fisheye vertical cockpit FOV
const HORIZON_FRAC = 0.43;        // Balanced horizon showing road, apexes & kerbs
const PI = Math.PI;
const TWO_PI = Math.PI * 2;

// Adaptive forward step profile (meters) — dense nearby, sparser in distance for 60 fps
const ADAPTIVE_STEPS = buildAdaptiveSteps(MAX_DRAW_DIST);
const MIRROR_STEPS = buildMirrorSteps(MIRROR_DRAW_DIST);

function buildAdaptiveSteps(maxDist) {
  const arr = [-14.0, -10.5, -7.5, -5.0, -3.0, -1.2, 0.5];
  let d = 0.5;
  while (d < maxDist) {
    let step;
    if (d < 22) step = 2.5;
    else if (d < 64) step = 4.6;
    else if (d < 140) step = 8.2;
    else if (d < 260) step = 14.5;
    else if (d < 370) step = 21.0;
    else step = 27.0;
    d += step;
    arr.push(d);
  }
  return arr;
}

function buildMirrorSteps(maxDist) {
  const arr = [1.5];
  let d = 1.5;
  while (d < maxDist) {
    let step;
    if (d < 28) step = 5.0;
    else if (d < 85) step = 10.0;
    else step = 18.0;
    d += step;
    arr.push(d);
  }
  return arr;
}

// ---------------------------------------------------------------------------
// Circuit Sky / Lighting / Atmosphere Palettes
// ---------------------------------------------------------------------------
const SKY_PRESETS = {
  monza: {
    zenith: [43, 106, 168],
    mid: [110, 164, 210],
    horizon: [244, 218, 178],
    fogDry: [232, 210, 178],
    fogWet: [108, 120, 134],
    sunColor: '#fff3cf',
    sunGlow: 'rgba(255, 224, 154, 0.42)',
    sunElev: 0.24,
    sunAzimuthDefault: -0.55,
    farHill: [116, 132, 146],
    midHill: [84, 108, 92],
    nearHill: [60, 92, 62],
    cloudLight: [255, 246, 232],
    cloudShade: [204, 198, 192],
    groundA: [78, 114, 58],
    groundB: [71, 105, 53],
    gravelA: [188, 175, 146],
    gravelB: [176, 163, 135],
    kerbA: '#d91e18',
    kerbB: '#f4f4f2',
    kerbAlt: '#008c45',
    hasSea: false,
    treeType: 'cypress',
    fogDensityDry: 0.00061,
    fogDensityWet: 0.0038,
    ambientBright: 1.0,
    asphaltBase: [56, 58, 63],
    asphaltAlt: [61, 63, 68],
    asphaltWet: [34, 38, 45],
  },
  silverstone: {
    zenith: [66, 108, 152],
    mid: [128, 160, 192],
    horizon: [204, 218, 232],
    fogDry: [194, 209, 224],
    fogWet: [96, 108, 122],
    sunColor: '#f6f9ff',
    sunGlow: 'rgba(230, 242, 255, 0.30)',
    sunElev: 0.32,
    sunAzimuthDefault: 0.85,
    farHill: [124, 142, 156],
    midHill: [88, 116, 94],
    nearHill: [64, 98, 64],
    cloudLight: [244, 248, 252],
    cloudShade: [172, 184, 198],
    groundA: [68, 110, 56],
    groundB: [61, 101, 50],
    gravelA: [172, 164, 148],
    gravelB: [160, 152, 136],
    kerbA: '#1d4ed8',     // Silverstone iconic blue/white + black/yellow outer accents
    kerbB: '#f3f4f6',
    kerbAlt: '#eab308',
    kerbBlack: '#1f2329',
    isSilverstoneKerb: true,
    hasSea: false,
    treeType: 'oak',
    fogDensityDry: 0.00076,
    fogDensityWet: 0.0044,
    ambientBright: 0.96,
    asphaltBase: [54, 57, 62],
    asphaltAlt: [59, 62, 67],
    asphaltWet: [32, 36, 44],
  },
  spa: {
    zenith: [48, 76, 106],
    mid: [102, 132, 156],
    horizon: [168, 190, 206],
    fogDry: [152, 174, 190],
    fogWet: [82, 94, 106],
    sunColor: '#e8f1fa',
    sunGlow: 'rgba(205, 224, 242, 0.25)',
    sunElev: 0.27,
    sunAzimuthDefault: -1.1,
    farHill: [92, 116, 128],
    midHill: [54, 82, 74],
    nearHill: [36, 66, 52],
    cloudLight: [222, 232, 240],
    cloudShade: [128, 142, 156],
    groundA: [50, 84, 48],
    groundB: [45, 76, 43],
    gravelA: [156, 148, 138],
    gravelB: [144, 136, 126],
    kerbA: '#d91e18',
    kerbB: '#f5f2e6',
    kerbAlt: '#eab308',
    hasSea: false,
    treeType: 'pine',
    fogDensityDry: 0.00082,
    fogDensityWet: 0.0046,
    ambientBright: 0.89,
    asphaltBase: [50, 53, 58],
    asphaltAlt: [50, 53, 58],
    asphaltWet: [29, 34, 41],
  },
  monaco: {
    zenith: [26, 104, 184],
    mid: [78, 158, 220],
    horizon: [182, 224, 244],
    fogDry: [176, 214, 236],
    fogWet: [96, 114, 130],
    sunColor: '#fff9e6',
    sunGlow: 'rgba(255, 242, 200, 0.36)',
    sunElev: 0.36,
    sunAzimuthDefault: 0.42,
    farHill: [122, 148, 168],
    midHill: [146, 152, 144],
    nearHill: [164, 156, 142],
    cloudLight: [255, 255, 255],
    cloudShade: [204, 220, 234],
    groundA: [98, 102, 108],    // Urban Riviera paving
    groundB: [90, 94, 100],
    gravelA: [110, 114, 120],
    gravelB: [102, 106, 112],
    kerbA: '#d91e18',
    kerbB: '#f8fafc',
    kerbAlt: '#1e293b',
    hasSea: true,
    treeType: 'villa',
    fogDensityDry: 0.00057,
    fogDensityWet: 0.0036,
    ambientBright: 1.04,
    asphaltBase: [58, 61, 66],
    asphaltAlt: [63, 66, 71],
    asphaltWet: [34, 38, 46],
  },
  melbourne: {
    zenith: [28, 114, 192],
    mid: [92, 168, 224],
    horizon: [198, 232, 238],
    fogDry: [188, 220, 228],
    fogWet: [94, 112, 124],
    sunColor: '#fff9e0',
    sunGlow: 'rgba(255, 240, 190, 0.34)',
    sunElev: 0.34,
    sunAzimuthDefault: -0.78,
    farHill: [112, 146, 152],
    midHill: [76, 118, 92],
    nearHill: [54, 102, 68],
    cloudLight: [252, 254, 255],
    cloudShade: [186, 206, 222],
    groundA: [66, 116, 62],
    groundB: [58, 106, 56],
    gravelA: [194, 180, 148],
    gravelB: [180, 166, 136],
    kerbA: '#00875a',     // Albert Park green/white kerbs
    kerbB: '#f8fafc',
    kerbAlt: '#eab308',
    hasLake: true,
    treeType: 'oak',
    fogDensityDry: 0.00059,
    fogDensityWet: 0.0038,
    ambientBright: 1.03,
    asphaltBase: [55, 58, 64],
    asphaltAlt: [60, 63, 69],
    asphaltWet: [32, 36, 44],
  },
  suzuka: {
    zenith: [36, 94, 162],
    mid: [104, 158, 208],
    horizon: [214, 228, 240],
    fogDry: [204, 220, 234],
    fogWet: [94, 108, 122],
    sunColor: '#fffef4',
    sunGlow: 'rgba(244, 246, 255, 0.28)',
    sunElev: 0.30,
    sunAzimuthDefault: 0.62,
    farHill: [102, 124, 144],
    midHill: [64, 96, 80],
    nearHill: [46, 82, 58],
    cloudLight: [248, 250, 254],
    cloudShade: [176, 190, 206],
    groundA: [62, 102, 54],
    groundB: [55, 93, 49],
    gravelA: [176, 166, 146],
    gravelB: [164, 154, 134],
    kerbA: '#d91e18',
    kerbB: '#f8fafc',
    kerbAlt: '#f8fafc',
    hasFerrisWheel: true,
    treeType: 'pine',
    fogDensityDry: 0.00069,
    fogDensityWet: 0.0042,
    ambientBright: 0.99,
    asphaltBase: [52, 55, 61],
    asphaltAlt: [57, 60, 66],
    asphaltWet: [31, 35, 42],
  },
  abudhabi: {
    zenith: [22, 26, 58],     // Yas Marina twilight indigo
    mid: [112, 62, 88],       // Dusky rose-violet transition
    horizon: [242, 136, 62],  // Warm sunset amber horizon
    fogDry: [174, 102, 76],
    fogWet: [58, 54, 72],
    sunColor: '#ffb85c',
    sunGlow: 'rgba(255, 142, 54, 0.48)',
    sunElev: 0.08,
    sunAzimuthDefault: 0.18,
    farHill: [54, 42, 64],
    midHill: [42, 34, 52],
    nearHill: [32, 28, 44],
    cloudLight: [252, 174, 114],
    cloudShade: [96, 62, 88],
    groundA: [142, 116, 86],   // Desert sand & twilight stone
    groundB: [128, 104, 78],
    gravelA: [184, 150, 106],
    gravelB: [170, 138, 96],
    kerbA: '#0284c7',          // Yas Marina blue/white/red kerbs
    kerbB: '#f1f5f9',
    kerbAlt: '#dc2626',
    hasFloodlights: true,
    isTwilight: true,
    treeType: 'palm',
    fogDensityDry: 0.00071,
    fogDensityWet: 0.0040,
    ambientBright: 0.86,
    asphaltBase: [54, 54, 62],
    asphaltAlt: [60, 58, 66],
    asphaltWet: [32, 34, 44],
  },
  night_street: {
    zenith: [6, 9, 20],
    mid: [14, 20, 42],
    horizon: [34, 38, 62],
    fogDry: [28, 32, 52],
    fogWet: [18, 22, 34],
    sunColor: '#ffe9c2',
    sunGlow: 'rgba(255, 220, 150, 0.16)',
    sunElev: 0.48,
    sunAzimuthDefault: 0.5,
    farHill: [18, 22, 38],
    midHill: [22, 26, 40],
    nearHill: [26, 30, 44],
    cloudLight: [56, 62, 86],
    cloudShade: [22, 26, 42],
    groundA: [40, 44, 52],
    groundB: [34, 38, 46],
    gravelA: [78, 82, 90],
    gravelB: [70, 74, 82],
    kerbA: '#e10600',
    kerbB: '#f4f4f6',
    kerbAlt: '#facc15',
    hasFloodlights: true,
    isNight: true,
    treeType: 'palm',
    fogDensityDry: 0.0008,
    fogDensityWet: 0.0044,
    ambientBright: 0.78,
    asphaltBase: [46, 48, 56],
    asphaltAlt: [52, 54, 62],
    asphaltWet: [26, 30, 40],
  },
  desert_night: {
    zenith: [8, 10, 24],
    mid: [20, 22, 46],
    horizon: [62, 48, 56],
    fogDry: [48, 40, 50],
    fogWet: [26, 26, 38],
    sunColor: '#ffe0a8',
    sunGlow: 'rgba(255, 200, 120, 0.18)',
    sunElev: 0.40,
    sunAzimuthDefault: 0.25,
    farHill: [34, 28, 40],
    midHill: [46, 38, 44],
    nearHill: [62, 50, 46],
    cloudLight: [72, 62, 74],
    cloudShade: [30, 26, 40],
    groundA: [96, 78, 56],
    groundB: [86, 70, 50],
    gravelA: [142, 118, 86],
    gravelB: [130, 108, 78],
    kerbA: '#7f1d1d',
    kerbB: '#f1f5f9',
    kerbAlt: '#cbd5e1',
    hasFloodlights: true,
    isNight: true,
    treeType: 'palm',
    fogDensityDry: 0.00076,
    fogDensityWet: 0.0042,
    ambientBright: 0.80,
    asphaltBase: [48, 48, 56],
    asphaltAlt: [54, 54, 62],
    asphaltWet: [28, 30, 38],
  },
  tropical_humid: {
    zenith: [32, 110, 178],
    mid: [94, 166, 214],
    horizon: [198, 224, 232],
    fogDry: [188, 214, 224],
    fogWet: [88, 106, 118],
    sunColor: '#fff6d8',
    sunGlow: 'rgba(255, 238, 185, 0.34)',
    sunElev: 0.38,
    sunAzimuthDefault: -0.5,
    farHill: [110, 140, 146],
    midHill: [72, 114, 88],
    nearHill: [48, 96, 62],
    cloudLight: [250, 252, 252],
    cloudShade: [176, 194, 208],
    groundA: [60, 108, 56],
    groundB: [52, 98, 48],
    gravelA: [188, 176, 146],
    gravelB: [176, 164, 134],
    kerbA: '#0891b2',
    kerbB: '#f8fafc',
    kerbAlt: '#f43f5e',
    hasSea: true,
    treeType: 'palm',
    fogDensityDry: 0.00078,
    fogDensityWet: 0.0048,
    ambientBright: 1.02,
    asphaltBase: [54, 58, 64],
    asphaltAlt: [59, 63, 69],
    asphaltWet: [31, 36, 44],
  },
  dunes_overcast: {
    zenith: [62, 94, 128],
    mid: [122, 152, 176],
    horizon: [198, 212, 218],
    fogDry: [188, 202, 210],
    fogWet: [94, 106, 118],
    sunColor: '#f5f4ea',
    sunGlow: 'rgba(235, 236, 224, 0.28)',
    sunElev: 0.31,
    sunAzimuthDefault: 0.9,
    farHill: [132, 144, 142],
    midHill: [124, 124, 102],
    nearHill: [108, 114, 84],
    cloudLight: [238, 244, 248],
    cloudShade: [164, 178, 190],
    groundA: [148, 134, 98],
    groundB: [136, 122, 90],
    gravelA: [186, 170, 136],
    gravelB: [174, 158, 126],
    kerbA: '#ea580c',
    kerbB: '#f8fafc',
    kerbAlt: '#1e293b',
    hasSea: true,
    treeType: 'pine',
    fogDensityDry: 0.00082,
    fogDensityWet: 0.0048,
    ambientBright: 0.95,
    asphaltBase: [54, 56, 62],
    asphaltAlt: [59, 61, 67],
    asphaltWet: [32, 35, 42],
  },
  canadian_spring: {
    zenith: [38, 104, 174],
    mid: [98, 158, 214],
    horizon: [196, 220, 236],
    fogDry: [186, 212, 228],
    fogWet: [90, 106, 120],
    sunColor: '#fff9e8',
    sunGlow: 'rgba(255, 242, 204, 0.32)',
    sunElev: 0.33,
    sunAzimuthDefault: -0.65,
    farHill: [106, 134, 148],
    midHill: [68, 106, 78],
    nearHill: [48, 92, 58],
    cloudLight: [248, 252, 255],
    cloudShade: [178, 194, 212],
    groundA: [62, 104, 54],
    groundB: [54, 95, 48],
    gravelA: [176, 168, 146],
    gravelB: [164, 156, 136],
    kerbA: '#dc2626',
    kerbB: '#f8fafc',
    kerbAlt: '#dc2626',
    hasLake: true,
    treeType: 'oak',
    fogDensityDry: 0.00065,
    fogDensityWet: 0.0041,
    ambientBright: 1.0,
    asphaltBase: [54, 57, 62],
    asphaltAlt: [59, 62, 67],
    asphaltWet: [32, 36, 44],
  },
  alpine_sun: {
    zenith: [30, 96, 178],
    mid: [94, 154, 216],
    horizon: [204, 228, 242],
    fogDry: [192, 216, 232],
    fogWet: [92, 108, 122],
    sunColor: '#fff9ea',
    sunGlow: 'rgba(255, 246, 210, 0.34)',
    sunElev: 0.34,
    sunAzimuthDefault: 0.45,
    farHill: [112, 136, 156],
    midHill: [62, 106, 68],
    nearHill: [44, 92, 52],
    cloudLight: [250, 252, 255],
    cloudShade: [182, 198, 214],
    groundA: [62, 114, 52],
    groundB: [54, 104, 46],
    gravelA: [182, 170, 144],
    gravelB: [170, 158, 132],
    kerbA: '#e10600',
    kerbB: '#f8fafc',
    kerbAlt: '#eab308',
    hasSea: false,
    treeType: 'pine',
    fogDensityDry: 0.00063,
    fogDensityWet: 0.0042,
    ambientBright: 1.02,
    asphaltBase: [53, 56, 62],
    asphaltAlt: [58, 61, 67],
    asphaltWet: [31, 35, 42],
  },
};

const SKY_PRESET_ALIASES = {
  australian_sun: 'melbourne',
  british_overcast: 'silverstone',
  japanese_crisp: 'suzuka',
  mediterranean_harbour: 'monaco',
  italian_sun: 'monza',
  ardennes_mist: 'spa',
  twilight: 'abudhabi',
};

const OVERCAST_ZENITH = [46, 56, 68];
const OVERCAST_MID = [78, 90, 104];
const OVERCAST_HORIZON = [122, 134, 146];
const OVERCAST_CLOUD_L = [152, 162, 174];
const OVERCAST_CLOUD_D = [76, 86, 98];

// Precomputed deterministic cloud deck
const CLOUD_PUFFS = [];
for (let i = 0; i < 24; i++) {
  const s = hashFloat(i * 37 + 11);
  CLOUD_PUFFS.push({
    az: (i / 24) * TWO_PI + (s - 0.5) * 0.16,
    elev: 0.08 + hashFloat(i * 53 + 7) * 0.24,
    w: 0.16 + hashFloat(i * 71 + 3) * 0.24,
    h: 0.032 + hashFloat(i * 29 + 19) * 0.048,
    drift: 0.004 + hashFloat(i * 13 + 5) * 0.008,
    alpha: 0.42 + hashFloat(i * 41 + 23) * 0.34,
  });
}

// Precomputed raindrop particles
const RAIN_DROPS = [];
for (let i = 0; i < 95; i++) {
  RAIN_DROPS.push({
    x: hashFloat(i * 17 + 1),
    y: hashFloat(i * 31 + 2),
    speed: 1.4 + hashFloat(i * 47 + 3) * 1.1,
    len: 0.035 + hashFloat(i * 61 + 4) * 0.045,
    alpha: 0.18 + hashFloat(i * 73 + 5) * 0.28,
  });
}

// Precomputed team garage colors for pit straight realism
const GARAGE_COLORS = [
  '#00d2be', '#dc0000', '#162044', '#ff8000', '#1d4ed8',
  '#f472b6', '#da291c', '#f50537', '#1868db', '#006f62', '#c9a227',
];

// ---------------------------------------------------------------------------
// Fast Math, Color & Deterministic Hash Helpers
// ---------------------------------------------------------------------------
function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function wrapS(s, len) {
  if (!len || !Number.isFinite(len)) return 0;
  let r = s % len;
  if (r < 0) r += len;
  return r;
}

function wrapPi(a) {
  let r = a % TWO_PI;
  if (r > PI) r -= TWO_PI;
  else if (r < -PI) r += TWO_PI;
  return r;
}

function hashInt(n) {
  let x = (n | 0) ^ 0x45d9f3b;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return (x ^ (x >>> 16)) >>> 0;
}

function hashFloat(n) {
  return (hashInt(n) & 0xffff) / 65536;
}

function rgbStr(r, g, b) {
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}

function rgbaStr(r, g, b, a) {
  return `rgba(${r | 0},${g | 0},${b | 0},${a.toFixed(3)})`;
}

function fogRGB(c, fogC, f) {
  const r = c[0] + (fogC[0] - c[0]) * f;
  const g = c[1] + (fogC[1] - c[1]) * f;
  const b = c[2] + (fogC[2] - c[2]) * f;
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}

function mixRGBArr(a, b, t, out) {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
  return out;
}

function parseHexRGB(hex, fallback) {
  if (typeof hex !== 'string' || hex.length < 4) return fallback;
  if (hex[0] === '#') {
    const h = hex.slice(1);
    if (h.length === 3) {
      return [
        parseInt(h[0] + h[0], 16) || fallback[0],
        parseInt(h[1] + h[1], 16) || fallback[1],
        parseInt(h[2] + h[2], 16) || fallback[2],
      ];
    }
    if (h.length >= 6) {
      return [
        parseInt(h.slice(0, 2), 16) || 0,
        parseInt(h.slice(2, 4), 16) || 0,
        parseInt(h.slice(4, 6), 16) || 0,
      ];
    }
  }
  return fallback;
}

const _hexCache = new Map();
function getHexRGB(hex, fallback) {
  let c = _hexCache.get(hex);
  if (c) return c;
  c = parseHexRGB(hex, fallback);
  if (_hexCache.size < 128) _hexCache.set(hex, c);
  return c;
}

function shadeHex(hex, mult, fogArr, fogAmt) {
  const c = getHexRGB(hex, [120, 120, 128]);
  let r = c[0] * mult;
  let g = c[1] * mult;
  let b = c[2] * mult;
  if (fogAmt > 0 && fogArr) {
    r += (fogArr[0] - r) * fogAmt;
    g += (fogArr[1] - g) * fogAmt;
    b += (fogArr[2] - b) * fogAmt;
  }
  return `rgb(${clamp(r, 0, 255) | 0},${clamp(g, 0, 255) | 0},${clamp(b, 0, 255) | 0})`;
}

function parseAnyColorRGB(str, fallback) {
  if (Array.isArray(str) && str.length >= 3) {
    return [clamp(+str[0] || 0, 0, 255), clamp(+str[1] || 0, 0, 255), clamp(+str[2] || 0, 0, 255)];
  }
  if (typeof str !== 'string') return fallback;
  const s = str.trim();
  if (s[0] === '#') return parseHexRGB(s, fallback);
  const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m) {
    return [clamp(+m[1], 0, 255), clamp(+m[2], 0, 255), clamp(+m[3], 0, 255)];
  }
  return fallback;
}

const _trackCache = new WeakMap();

function getBaseSkyPreset(track) {
  if (!track) return SKY_PRESETS.monza;
  if (track.id && SKY_PRESETS[track.id]) return SKY_PRESETS[track.id];
  const sp = track.skyPreset;
  if (sp && SKY_PRESETS[sp]) return SKY_PRESETS[sp];
  const mapped = sp && SKY_PRESET_ALIASES[sp];
  if (mapped && SKY_PRESETS[mapped]) return SKY_PRESETS[mapped];
  return SKY_PRESETS.monza;
}

function getSkyPreset(track) {
  if (!track || typeof track !== 'object') return SKY_PRESETS.monza;
  const cached = _trackCache.get(track);
  if (cached && cached.preset) return cached.preset;
  const base = getBaseSkyPreset(track);
  const v = track.visuals;
  const preset = { ...base };
  // Enforce calm dry fog cap <= 0.00085 for long crisp sightlines
  preset.fogDensityDry = Math.min(0.00085, base.fogDensityDry || 0.00068);
  if (v && typeof v === 'object') {
    if (Array.isArray(v.skyGradient) && v.skyGradient.length >= 2) {
      preset.zenith = parseAnyColorRGB(v.skyGradient[0], base.zenith);
      if (v.skyGradient.length >= 3) {
        preset.mid = parseAnyColorRGB(v.skyGradient[1], base.mid);
        preset.horizon = parseAnyColorRGB(v.skyGradient[2], base.horizon);
      } else {
        preset.horizon = parseAnyColorRGB(v.skyGradient[1], base.horizon);
        preset.mid = [
          (preset.zenith[0] + preset.horizon[0]) * 0.5,
          (preset.zenith[1] + preset.horizon[1]) * 0.5,
          (preset.zenith[2] + preset.horizon[2]) * 0.5,
        ];
      }
    }
    if (v.fogColor) preset.fogDry = parseAnyColorRGB(v.fogColor, preset.fogDry);
    if (Number.isFinite(v.fogDensity)) {
      preset.fogDensityDry = clamp(v.fogDensity, 0.00018, 0.00085);
    }
    if (v.asphaltColor) {
      const asp = parseAnyColorRGB(v.asphaltColor, base.asphaltBase);
      preset.asphaltBase = asp;
      preset.asphaltAlt = asp;
    } else {
      preset.asphaltAlt = preset.asphaltBase;
    }
    if (v.groundColor) {
      const gc = parseAnyColorRGB(v.groundColor, base.groundA);
      preset.groundA = gc;
      preset.groundB = gc;
    }
    if (v.gravelColor) {
      const gr = parseAnyColorRGB(v.gravelColor, base.gravelA);
      preset.gravelA = gr;
      preset.gravelB = gr;
    }
    if (v.sandColor) {
      preset.sandCol = parseAnyColorRGB(v.sandColor, [196, 168, 122]);
    }
    if (v.paintedRunoffColor) {
      preset.paintedRunoffCol = parseAnyColorRGB(v.paintedRunoffColor, [38, 92, 148]);
    }
    if (v.kerbPrimary) preset.kerbA = v.kerbPrimary;
    if (v.kerbSecondary) preset.kerbB = v.kerbSecondary;
    if (typeof v.hasFloodlights === 'boolean') preset.hasFloodlights = v.hasFloodlights;
    if (typeof v.isNight === 'boolean') preset.isNight = v.isNight;
    if (typeof v.isTwilight === 'boolean') preset.isTwilight = v.isTwilight;
    if (typeof v.hasSea === 'boolean') preset.hasSea = v.hasSea;
    if (typeof v.hasLake === 'boolean') preset.hasLake = v.hasLake;
    if (typeof v.treeType === 'string') preset.treeType = v.treeType;
    if (v.farHillColor) preset.farHill = parseAnyColorRGB(v.farHillColor, base.farHill);
    if (v.midHillColor) preset.midHill = parseAnyColorRGB(v.midHillColor, base.midHill);
    if (Number.isFinite(v.sunElev)) preset.sunElev = clamp(v.sunElev, 0.04, 0.72);
    if (v.sunColor) preset.sunColor = v.sunColor;
  } else {
    preset.asphaltAlt = preset.asphaltBase;
    if (track.groundColor) {
      const gc = parseAnyColorRGB(track.groundColor, base.groundA);
      preset.groundA = gc;
      preset.groundB = gc;
    }
    if (track.kerbPrimary) preset.kerbA = track.kerbPrimary;
    if (track.kerbSecondary) preset.kerbB = track.kerbSecondary;
  }
  if (!preset.sandCol) preset.sandCol = [194, 166, 120];
  if (!preset.paintedRunoffCol) preset.paintedRunoffCol = [34, 86, 142];
  const entry = cached || {};
  entry.preset = preset;
  _trackCache.set(track, entry);
  return preset;
}

function getTrackMetaCache(track) {
  if (!track || typeof track !== 'object') return null;
  let entry = _trackCache.get(track);
  if (entry && entry.metaReady) return entry;
  if (!entry) entry = {};
  entry.metaReady = true;
  entry.preset = entry.preset || getSkyPreset(track);

  // Normalize track.brakingZones into fast flat list [{ s, dist, side }]
  const bList = [];
  const rawBZ = track.brakingZones;
  const trackLen = track.length || 5000;
  if (Array.isArray(rawBZ)) {
    for (let i = 0; i < rawBZ.length; i++) {
      const bz = rawBZ[i];
      if (!bz) continue;
      const sideRaw = String(bz.boardsSide || bz.side || '').toLowerCase();
      const side = sideRaw === 'left' || bz.side === -1 ? -1 : sideRaw === 'right' || bz.side === 1 ? 1 : 0;
      if (Array.isArray(bz.boards) && Number.isFinite(bz.cornerS ?? bz.s)) {
        const apexS = Number.isFinite(bz.brakeStartS) ? bz.brakeStartS : (bz.cornerS ?? bz.s);
        for (let k = 0; k < bz.boards.length; k++) {
          const bVal = typeof bz.boards[k] === 'object' ? (bz.boards[k].dist || bz.boards[k].value || 0) : Number(bz.boards[k]);
          if (bVal > 0) {
            const bs = typeof bz.boards[k] === 'object' && Number.isFinite(bz.boards[k].s)
              ? wrapS(bz.boards[k].s, trackLen)
              : wrapS(apexS - bVal, trackLen);
            bList.push({ s: bs, dist: bVal, side });
          }
        }
      } else if (Number.isFinite(bz.s) && (bz.dist || bz.distance || bz.board)) {
        bList.push({ s: wrapS(bz.s, trackLen), dist: Number(bz.dist || bz.distance || bz.board), side });
      }
    }
  }
  entry.brakingBoards = bList;

  // Normalize track.corridors lookup
  entry.corridors = Array.isArray(track.corridors) ? track.corridors : null;
  entry.overhead = Array.isArray(track.overhead) ? track.overhead : null;
  entry.landmarks = Array.isArray(track.sightlineLandmarks) ? track.sightlineLandmarks : null;
  _trackCache.set(track, entry);
  return entry;
}

function inWrappedArc(s, startS, endS) {
  if (!Number.isFinite(startS) || !Number.isFinite(endS)) return false;
  return startS <= endS ? (s >= startS && s <= endS) : (s >= startS || s <= endS);
}

function parseVergeType(v, fallbackSurf) {
  if (typeof v === 'string') {
    const u = v.toLowerCase();
    if (u === 'none') return 'none';
    if (u.includes('sand') || u.includes('dune')) return 'sand';
    if (u.includes('gravel')) return 'gravel';
    if (u.includes('paint') || u.includes('runoff') || u.includes('tarmac') || u.includes('asphalt')) return 'painted_asphalt';
    if (u.includes('grass') || u.includes('turf')) return 'grass';
  }
  const f = String(fallbackSurf || 'GRASS').toUpperCase();
  if (f.includes('SAND')) return 'sand';
  if (f.includes('GRAVEL')) return 'gravel';
  if (f.includes('RUNOFF') || f.includes('TARMAC') || f.includes('ASPHALT')) return 'painted_asphalt';
  if (f === 'NONE') return 'none';
  return 'grass';
}

function parseBarrierType(v, isStreet, hasFence, isCorner) {
  if (typeof v === 'string') {
    const u = v.toLowerCase();
    if (u.includes('tyre') || u.includes('tire')) return 'tyrewall';
    if (u.includes('concrete')) return 'concrete_wall';
    if (u.includes('catch') || u.includes('fence')) return 'armco_catchfence';
    if (u.includes('armco')) return 'armco_tight';
  }
  if (isStreet) return 'concrete_wall';
  if (hasFence) return 'armco_catchfence';
  if (isCorner) return 'tyrewall';
  return 'armco_tight';
}

function findCorridorAt(corridors, s) {
  if (!corridors || corridors.length === 0) return null;
  for (let i = 0; i < corridors.length; i++) {
    const c = corridors[i];
    if (!c) continue;
    if (Number.isFinite(c.startS) && Number.isFinite(c.endS)) {
      if (inWrappedArc(s, c.startS, c.endS)) return c;
    } else if (Number.isFinite(c.s) && Number.isFinite(c.length)) {
      if (inWrappedArc(s, c.s, c.s + c.length)) return c;
    }
  }
  return null;
}

function getKerbWidth(v) {
  if (typeof v === 'number') return v > 0 ? Math.min(2.4, v) : 0;
  return v ? 1.15 : 0;
}

function getRunoffWidth(v, fallback) {
  if (typeof v === 'number') return Math.max(0, v);
  if (v === true) return fallback;
  return fallback;
}

function getBrakingDist(b) {
  if (!b) return 0;
  if (typeof b === 'number') return b > 0 ? b : 0;
  if (typeof b === 'string') {
    const n = parseInt(b, 10);
    return n > 0 ? n : 0;
  }
  if (typeof b === 'object') return b.dist || b.distance || b.value || 0;
  return 0;
}

// ---------------------------------------------------------------------------
// Fast Zero-GC Track Sampling
// ---------------------------------------------------------------------------
function makeEmptySample() {
  return {
    s: 0, x: 0, y: 0, z: 0,
    dx: 0, dz: 1, nx: 1, nz: 0,
    curvature: 0, slope: 0, banking: 0,
    roadWidth: 12,
    runoffLeft: 8, runoffRight: 8,
    kerbLeft: 0, kerbRight: 0,
    surfaceLeft: 'GRASS', surfaceRight: 'GRASS',
    activeAeroZone: null, isOvertakeZone: false,
    isPitEntry: false, isPitExit: false, isPitBox: false,
    brakingBoard: 0,
    fenceLeft: false, fenceRight: false,
    grandstandLeft: false, grandstandRight: false,
    treesLeft: false, treesRight: false,
    isTunnel: false,
  };
}

function sampleTrackInto(track, rawS, out) {
  const samples = track && track.samples;
  if (!samples || samples.length === 0) {
    out.s = 0; out.x = 0; out.y = 0; out.z = rawS || 0;
    out.dx = 0; out.dz = 1; out.nx = 1; out.nz = 0;
    out.curvature = 0; out.slope = 0; out.banking = 0;
    out.roadWidth = 12; out.runoffLeft = 8; out.runoffRight = 8;
    out.kerbLeft = 0; out.kerbRight = 0; out.isTunnel = false;
    return out;
  }
  const n = samples.length;
  const len = track.length || (n * (track.sampleSpacing || 4));
  const s = wrapS(rawS, len);
  const spacing = track.sampleSpacing || (len / n);
  const fIdx = s / spacing;
  const i0 = ((Math.floor(fIdx) % n) + n) % n;
  const i1 = (i0 + 1) % n;
  const t = clamp(fIdx - Math.floor(fIdx), 0, 1);
  const a = samples[i0];
  const b = samples[i1];

  out.s = s;
  out.x = a.x + (b.x - a.x) * t;
  out.y = (a.y || 0) + ((b.y || 0) - (a.y || 0)) * t;
  out.z = a.z + (b.z - a.z) * t;

  let dx = a.dx + (b.dx - a.dx) * t;
  let dz = a.dz + (b.dz - a.dz) * t;
  const dLen = Math.hypot(dx, dz) || 1;
  dx /= dLen;
  dz /= dLen;
  out.dx = dx;
  out.dz = dz;
  // Unit RIGHT vector per ARCHITECTURE.md: R = (dz, 0, -dx)
  out.nx = dz;
  out.nz = -dx;

  out.curvature = (a.curvature || 0) + ((b.curvature || 0) - (a.curvature || 0)) * t;
  out.slope = (a.slope || 0) + ((b.slope || 0) - (a.slope || 0)) * t;
  out.banking = (a.banking || 0) + ((b.banking || 0) - (a.banking || 0)) * t;
  out.roadWidth = (a.roadWidth || 12) + ((b.roadWidth || 12) - (a.roadWidth || 12)) * t;
  out.runoffLeft = getRunoffWidth(a.runoffLeft, 6) + (getRunoffWidth(b.runoffLeft, 6) - getRunoffWidth(a.runoffLeft, 6)) * t;
  out.runoffRight = getRunoffWidth(a.runoffRight, 6) + (getRunoffWidth(b.runoffRight, 6) - getRunoffWidth(a.runoffRight, 6)) * t;

  // Discrete flags snapped to nearest sample so markings never smear
  const src = t < 0.5 ? a : b;
  out.kerbLeft = src.kerbLeft;
  out.kerbRight = src.kerbRight;
  out.surfaceLeft = src.surfaceLeft || 'GRASS';
  out.surfaceRight = src.surfaceRight || 'GRASS';
  out.activeAeroZone = src.activeAeroZone || null;
  out.isOvertakeZone = Boolean(src.isOvertakeZone);
  out.isPitEntry = Boolean(src.isPitEntry);
  out.isPitExit = Boolean(src.isPitExit);
  out.isPitBox = Boolean(src.isPitBox);
  out.brakingBoard = src.brakingBoard || 0;
  out.fenceLeft = src.fenceLeft;
  out.fenceRight = src.fenceRight;
  out.grandstandLeft = src.grandstandLeft;
  out.grandstandRight = src.grandstandRight;
  out.treesLeft = src.treesLeft;
  out.treesRight = src.treesRight;
  out.isTunnel = Boolean(src.isTunnel);
  return out;
}

// ---------------------------------------------------------------------------
// Camera Basis & Near-Plane Clipping
// ---------------------------------------------------------------------------
function makeCameraBasis() {
  return {
    camX: 0, camY: 0, camZ: 0,
    fX: 0, fZ: 1,
    rX: 1, rZ: 0,
    cosP: 1, sinP: 0,
    cosR: 1, sinR: 0,
    pitch: 0, roll: 0,
    heading: 0,
    focal: 600,
    cxCenter: 640,
    horizonY: 320,
    width: 1280,
    height: 720,
    isMirror: false,
    mirrorSide: 0,
    inTunnel: false,
    refS: 0,
    refD: 0,
  };
}

function fillCameraBasis(cam, track, cameraCar, width, height, refSample, dt, prevRollPitch, isMirror, mirrorSide) {
  const s0 = cameraCar ? (cameraCar.s || 0) : 0;
  const d0 = cameraCar ? (cameraCar.d || 0) : 0;
  const yawErr = cameraCar ? (cameraCar.yawErr || 0) : 0;
  sampleTrackInto(track, s0, refSample);

  const cosY = Math.cos(yawErr);
  const sinY = Math.sin(yawErr);
  // Forward tangent & Right normal rotated by car yawErr (positive = right/clockwise)
  const carFX = refSample.dx * cosY + refSample.nx * sinY;
  const carFZ = refSample.dz * cosY + refSample.nz * sinY;
  const carRX = -refSample.dx * sinY + refSample.nx * cosY;
  const carRZ = -refSample.dz * sinY + refSample.nz * cosY;

  const bank0 = refSample.banking || 0;
  const slope0 = Math.atan(clamp(refSample.slope || 0, -0.35, 0.35));

  if (!isMirror) {
    // Subtle physics G-force head movement + physical impact shake (NO mouse-look!)
    const heave = clamp(cameraCar?.heave || 0, -0.04, 0.04);
    const rumble = (cameraCar?.kerbRumble || 0) * Math.sin(s0 * 2.8) * 0.004;
    const imp = clamp(cameraCar?.impactShake || 0, 0, 1);
    const shakeX = imp * Math.sin(s0 * 9.7 + (cameraCar?.speed || 1) * 3.1) * 0.14;
    const shakeY = imp * Math.cos(s0 * 13.3) * 0.08;
    const mode = cam.cameraMode || 'CHASE';
    const isChase = mode === 'CHASE';
    const isTCam = mode === 'TCAM';

    const rawPitch = isChase
      ? slope0 * 0.65 - 0.048
      : isTCam
        ? slope0 * 0.85 - 0.115 + clamp((cameraCar?.pitch || 0) * 0.06, -0.004, 0.004)
        : slope0 * 0.85 + clamp((cameraCar?.pitch || 0) * 0.12, -0.008, 0.008);
    // Calm, non-dizzying horizon roll damping (never twists wildly across banked/bumpy sections!)
    const rawRoll = isChase
      ? bank0 * 0.06
      : isTCam
        ? bank0 * 0.10
        : bank0 * 0.12 + clamp((cameraCar?.roll || 0) * 0.08, -0.006, 0.006);
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0.016;
    const smooth = clamp(safeDt * (isChase ? 3.2 : 5.2), 0.04, 0.35);
    if (prevRollPitch) {
      prevRollPitch.pitch = lerp(prevRollPitch.pitch, rawPitch, smooth);
      prevRollPitch.roll = lerp(prevRollPitch.roll, rawRoll, smooth);
      cam.pitch = prevRollPitch.pitch;
      cam.roll = prevRollPitch.roll;
    } else {
      cam.pitch = rawPitch;
      cam.roll = rawRoll;
    }

    const backDist = isChase ? 6.75 : isTCam ? 0.15 : 0;
    const camHeight = isChase ? 2.15 : isTCam ? 1.48 : EYE_HEIGHT;
    const baseLatX = refSample.x + refSample.nx * d0;
    const baseLatZ = refSample.z + refSample.nz * d0;
    cam.camX = baseLatX - carFX * backDist + carRX * shakeX;
    cam.camZ = baseLatZ - carFZ * backDist + carRZ * shakeX;
    cam.camY = refSample.y - Math.sin(bank0) * d0 + camHeight + heave + rumble + shakeY;
    cam.fX = carFX;
    cam.fZ = carFZ;
    cam.rX = carRX;
    cam.rZ = carRZ;
    // Tight realistic non-fisheye FOVs: CHASE 0.54, TCAM 0.49 (~52 deg vert), COCKPIT 0.50 (~53 deg vert)
    cam.focal = (height * 0.5) / (isChase ? 0.54 : isTCam ? 0.49 : V_FOV_TAN);
    cam.cxCenter = width * 0.5;
    cam.horizonY = height * (isChase ? 0.42 : isTCam ? 0.40 : HORIZON_FRAC);
    cam.isMirror = false;
    cam.mirrorSide = 0;
  } else {
    // Rear-view mirror:
    //   mirrorSide === 0 => virtual panoramic cockpit mirror looking straight behind (>= 260m)
    //   mirrorSide === -1/+1 => left/right wing mirrors angled slightly outboard
    const sgn = mirrorSide === 0 ? 0 : (mirrorSide < 0 ? -1 : 1);
    const outAngle = sgn === 0 ? 0 : 0.13;
    const co = Math.cos(outAngle);
    const so = Math.sin(outAngle);
    cam.fX = -carFX * co + sgn * carRX * so;
    cam.fZ = -carFZ * co + sgn * carRZ * so;
    // Keep horizontal right axis aligned to driver's right (true mirror reflection!)
    cam.rX = carRX * co + sgn * carFX * so;
    cam.rZ = carRZ * co + sgn * carFZ * so;
    const mirrorLat = d0 + sgn * 0.56;
    cam.camX = refSample.x + refSample.nx * mirrorLat - carFX * (sgn === 0 ? 0.55 : 0.28);
    cam.camZ = refSample.z + refSample.nz * mirrorLat - carFZ * (sgn === 0 ? 0.55 : 0.28);
    cam.camY = refSample.y - Math.sin(bank0) * mirrorLat + (sgn === 0 ? 1.12 : 0.74);
    cam.pitch = -slope0 * 0.75 - (sgn === 0 ? 0.02 : 0);
    cam.roll = bank0 * 0.12;
    cam.focal = sgn === 0
      ? Math.max(height * 1.48, width * 0.52)
      : Math.max(height * 1.38, width * 0.72);
    cam.cxCenter = width * 0.5;
    cam.horizonY = height * (sgn === 0 ? 0.42 : 0.44);
    cam.isMirror = true;
    cam.mirrorSide = sgn;
  }

  cam.cosP = Math.cos(cam.pitch);
  cam.sinP = Math.sin(cam.pitch);
  cam.cosR = Math.cos(cam.roll);
  cam.sinR = Math.sin(cam.roll);
  cam.heading = Math.atan2(cam.fX, cam.fZ);
  if (!isMirror && prevRollPitch) {
    if (!Number.isFinite(prevRollPitch.heading)) {
      prevRollPitch.heading = cam.heading;
    } else {
      const hDiff = wrapPi(cam.heading - prevRollPitch.heading);
      const hSmooth = clamp((Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0.016) * 9.0, 0.08, 0.55);
      prevRollPitch.heading = wrapPi(prevRollPitch.heading + hDiff * hSmooth);
    }
    cam.smoothHeading = prevRollPitch.heading;
  } else {
    cam.smoothHeading = cam.heading;
  }
  cam.width = width;
  cam.height = height;
  cam.inTunnel = Boolean(refSample.isTunnel);
  cam.refS = s0;
  cam.refD = d0;
}

// Transform world point -> camera space (out = {x, y, z})
function worldToCam(cam, wx, wy, wz, out) {
  const dx = wx - cam.camX;
  const dy = wy - cam.camY;
  const dz = wz - cam.camZ;
  const hx = dx * cam.rX + dz * cam.rZ;
  const hz = dx * cam.fX + dz * cam.fZ;
  const cy0 = dy * cam.cosP - hz * cam.sinP;
  const cz = dy * cam.sinP + hz * cam.cosP;
  out.x = hx * cam.cosR - cy0 * cam.sinR;
  out.y = hx * cam.sinR + cy0 * cam.cosR;
  out.z = cz;
}

// Project camera-space point -> screen pixel (assumes cz >= Z_NEAR)
function camToScreenX(cam, cx, cz) {
  return cam.cxCenter + (cx * cam.focal) / cz;
}
function camToScreenY(cam, cy, cz) {
  return cam.horizonY - (cy * cam.focal) / cz;
}

// Draw a near-plane-clipped 3D quad given 4 camera-space points (nearL, nearR, farR, farL)
const _clipIn = [
  { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
  { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
];
const _clipOut = [
  { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
  { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
  { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
];

function clipPolyNear(pts, count) {
  let outN = 0;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % count];
    const aIn = a.z >= Z_NEAR;
    const bIn = b.z >= Z_NEAR;
    if (aIn && bIn) {
      const dst = _clipOut[outN++];
      dst.x = b.x; dst.y = b.y; dst.z = b.z;
    } else if (aIn && !bIn) {
      const denom = b.z - a.z;
      const t = Math.abs(denom) > 1e-6 ? (Z_NEAR - a.z) / denom : 0;
      const dst = _clipOut[outN++];
      dst.x = a.x + (b.x - a.x) * t;
      dst.y = a.y + (b.y - a.y) * t;
      dst.z = Z_NEAR;
    } else if (!aIn && bIn) {
      const denom = b.z - a.z;
      const t = Math.abs(denom) > 1e-6 ? (Z_NEAR - a.z) / denom : 0;
      const dst1 = _clipOut[outN++];
      dst1.x = a.x + (b.x - a.x) * t;
      dst1.y = a.y + (b.y - a.y) * t;
      dst1.z = Z_NEAR;
      const dst2 = _clipOut[outN++];
      dst2.x = b.x; dst2.y = b.y; dst2.z = b.z;
    }
  }
  return outN;
}

function drawWorldQuad(ctx, cam, p0, p1, p2, p3, fillStyle, strokeStyle, lineWidth) {
  if (p0.z < Z_NEAR && p1.z < Z_NEAR && p2.z < Z_NEAR && p3.z < Z_NEAR) return false;
  let pts;
  let count;
  if (p0.z >= Z_NEAR && p1.z >= Z_NEAR && p2.z >= Z_NEAR && p3.z >= Z_NEAR) {
    _clipOut[0].x = p0.x; _clipOut[0].y = p0.y; _clipOut[0].z = p0.z;
    _clipOut[1].x = p1.x; _clipOut[1].y = p1.y; _clipOut[1].z = p1.z;
    _clipOut[2].x = p2.x; _clipOut[2].y = p2.y; _clipOut[2].z = p2.z;
    _clipOut[3].x = p3.x; _clipOut[3].y = p3.y; _clipOut[3].z = p3.z;
    pts = _clipOut;
    count = 4;
  } else {
    _clipIn[0] = p0; _clipIn[1] = p1; _clipIn[2] = p2; _clipIn[3] = p3;
    count = clipPolyNear(_clipIn, 4);
    if (count < 3) return false;
    pts = _clipOut;
  }
  const f = cam.focal;
  const cxC = cam.cxCenter;
  const hy = cam.horizonY;
  const minX = -cam.width * 4.0;
  const maxX = cam.width * 5.0;
  const minY = -cam.height * 4.0;
  const maxY = cam.height * 5.0;
  ctx.beginPath();
  let anyFinite = false;
  for (let i = 0; i < count; i++) {
    const p = pts[i];
    const z = p.z > Z_NEAR ? p.z : Z_NEAR;
    const sx = clamp(cxC + (p.x * f) / z, minX, maxX);
    const sy = clamp(hy - (p.y * f) / z, minY, maxY);
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return false;
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
    anyFinite = true;
  }
  if (!anyFinite) return false;
  ctx.closePath();
  if (fillStyle) {
    ctx.fillStyle = fillStyle;
    ctx.fill();
  }
  if (strokeStyle) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth || 1;
    ctx.stroke();
  }
  return true;
}

// Fast ribbon quad helper: fills strip between lateral offsets [dL0..dR0] on slice0 and [dL1..dR1] on slice1
const _q0 = { x: 0, y: 0, z: 0 };
const _q1 = { x: 0, y: 0, z: 0 };
const _q2 = { x: 0, y: 0, z: 0 };
const _q3 = { x: 0, y: 0, z: 0 };

function slicePointCam(sl, d, yOff, out) {
  out.x = sl.cX + sl.rCamX * d + sl.uCamX * yOff;
  out.y = sl.cY + sl.rCamY * d + sl.uCamY * yOff;
  out.z = sl.cZ + sl.rCamZ * d + sl.uCamZ * yOff;
}

function drawTrackStrip(ctx, cam, s0, s1, dL0, dR0, dL1, dR1, yOffL, yOffR, fillStyle) {
  slicePointCam(s0, dL0, yOffL, _q0);
  slicePointCam(s0, dR0, yOffR, _q1);
  slicePointCam(s1, dR1, yOffR, _q2);
  slicePointCam(s1, dL1, yOffL, _q3);
  return drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, fillStyle);
}

// ---------------------------------------------------------------------------
// Pre-Allocated Slice Pool
// ---------------------------------------------------------------------------
function makeSlice() {
  return {
    s: 0, dist: 0,
    x: 0, y: 0, z: 0,
    dx: 0, dz: 1, nx: 1, nz: 0,
    cX: 0, cY: 0, cZ: 0,           // Centerline point in camera space
    rCamX: 1, rCamY: 0, rCamZ: 0,  // Lateral right vector (1m, incl. banking) in camera space
    uCamX: 0, uCamY: 1, uCamZ: 0,  // Up vector (1m) in camera space
    curvature: 0, banking: 0, slope: 0,
    halfW: 6,
    runoffL: 8, runoffR: 8,
    kerbWL: 0, kerbWR: 0,
    surfaceL: 'GRASS', surfaceR: 'GRASS',
    activeAeroZone: null, isOvertakeZone: false,
    isPitEntry: false, isPitExit: false, isPitBox: false,
    brakingBoard: 0,
    fenceL: false, fenceR: false,
    grandstandL: false, grandstandR: false,
    treesL: false, treesR: false,
    isTunnel: false,
    fog: 0,
    grooveD: 0,
    vergeL: 'grass', vergeR: 'grass',
    barrierL: 'armco_tight', barrierR: 'armco_tight',
    barrierOffL: 6, barrierOffR: 6,
    hasKerbL: false, hasKerbR: false,
  };
}

function populateSlice(sl, cam, track, rawS, dist, fogDensity, tmpSample, metaCache) {
  sampleTrackInto(track, rawS, tmpSample);
  sl.s = tmpSample.s;
  sl.dist = dist;
  sl.x = tmpSample.x;
  sl.y = tmpSample.y;
  sl.z = tmpSample.z;
  sl.dx = tmpSample.dx;
  sl.dz = tmpSample.dz;
  sl.nx = tmpSample.nx;
  sl.nz = tmpSample.nz;
  sl.curvature = tmpSample.curvature;
  sl.banking = tmpSample.banking;
  sl.slope = tmpSample.slope;
  sl.halfW = Math.max(4.0, (tmpSample.roadWidth || 12) * 0.5);
  sl.runoffL = clamp(getRunoffWidth(tmpSample.runoffLeft, 6), 0.7, 28);
  sl.runoffR = clamp(getRunoffWidth(tmpSample.runoffRight, 6), 0.7, 28);
  sl.kerbWL = getKerbWidth(tmpSample.kerbLeft);
  sl.kerbWR = getKerbWidth(tmpSample.kerbRight);
  sl.surfaceL = tmpSample.surfaceLeft || 'GRASS';
  sl.surfaceR = tmpSample.surfaceRight || 'GRASS';
  sl.activeAeroZone = tmpSample.activeAeroZone;
  sl.isOvertakeZone = tmpSample.isOvertakeZone;
  sl.isPitEntry = tmpSample.isPitEntry;
  sl.isPitExit = tmpSample.isPitExit;
  sl.isPitBox = tmpSample.isPitBox;
  sl.brakingBoard = getBrakingDist(tmpSample.brakingBoard);
  sl.fenceL = Boolean(tmpSample.fenceLeft);
  sl.fenceR = Boolean(tmpSample.fenceRight);
  sl.grandstandL = Boolean(tmpSample.grandstandLeft);
  sl.grandstandR = Boolean(tmpSample.grandstandRight);
  sl.treesL = Boolean(tmpSample.treesLeft);
  sl.treesR = Boolean(tmpSample.treesRight);
  sl.isTunnel = Boolean(tmpSample.isTunnel);

  // Per-segment corridors[] overlay (defensive fallbacks to sample fields!)
  const isStreet = Boolean(track && (track.id === 'monaco' || track.id === 'baku' || track.id === 'singapore' || track.id === 'lasvegas' || track.id === 'jeddah'));
  const isCorner = Math.abs(sl.curvature) > 0.006;
  const cor = metaCache && metaCache.corridors ? findCorridorAt(metaCache.corridors, sl.s) : null;
  if (cor) {
    const cL = cor.left || cor;
    const cR = cor.right || cor;
    sl.vergeL = parseVergeType(cL.verge ?? cor.vergeLeft, sl.surfaceL);
    sl.vergeR = parseVergeType(cR.verge ?? cor.vergeRight, sl.surfaceR);
    sl.barrierL = parseBarrierType(cL.barrier ?? cor.barrierLeft, isStreet, sl.fenceL, isCorner);
    sl.barrierR = parseBarrierType(cR.barrier ?? cor.barrierRight, isStreet, sl.fenceR, isCorner);
    const boL = Number.isFinite(cL.barrierOffsetM) ? cL.barrierOffsetM : (Number.isFinite(cor.barrierOffsetLeft) ? cor.barrierOffsetLeft : null);
    const boR = Number.isFinite(cR.barrierOffsetM) ? cR.barrierOffsetM : (Number.isFinite(cor.barrierOffsetRight) ? cor.barrierOffsetRight : null);
    sl.barrierOffL = boL !== null ? clamp(boL, 0.7, 32) : sl.runoffL;
    sl.barrierOffR = boR !== null ? clamp(boR, 0.7, 32) : sl.runoffR;
    if (boL !== null) sl.runoffL = sl.barrierOffL;
    if (boR !== null) sl.runoffR = sl.barrierOffR;
    const kL = cL.kerbs ?? cor.kerbsLeft;
    const kR = cR.kerbs ?? cor.kerbsRight;
    if (kL === false) sl.kerbWL = 0;
    else if (typeof kL === 'number' && kL > 0) sl.kerbWL = Math.min(2.2, kL);
    else if (kL === true && sl.kerbWL <= 0.05 && isCorner) sl.kerbWL = 1.15;
    if (kR === false) sl.kerbWR = 0;
    else if (typeof kR === 'number' && kR > 0) sl.kerbWR = Math.min(2.2, kR);
    else if (kR === true && sl.kerbWR <= 0.05 && isCorner) sl.kerbWR = 1.15;
  } else {
    sl.vergeL = parseVergeType(null, sl.surfaceL);
    sl.vergeR = parseVergeType(null, sl.surfaceR);
    sl.barrierL = parseBarrierType(null, isStreet, sl.fenceL, isCorner);
    sl.barrierR = parseBarrierType(null, isStreet, sl.fenceR, isCorner);
    sl.barrierOffL = sl.runoffL;
    sl.barrierOffR = sl.runoffR;
  }
  // Never show stray kerbs on pure flat straights unless track explicitly marked a chicane/kerb >= 0.4m
  sl.hasKerbL = sl.kerbWL > 0.05 && (isCorner || !cor || cor.left?.kerbs === true || cor.kerbsLeft === true);
  sl.hasKerbR = sl.kerbWR > 0.05 && (isCorner || !cor || cor.right?.kerbs === true || cor.kerbsRight === true);

  // Compute centerline & unit basis in camera space
  const dx = sl.x - cam.camX;
  const dy = sl.y - cam.camY;
  const dz = sl.z - cam.camZ;
  const hx = dx * cam.rX + dz * cam.rZ;
  const hz = dx * cam.fX + dz * cam.fZ;
  const cy0 = dy * cam.cosP - hz * cam.sinP;
  const cz = dy * cam.sinP + hz * cam.cosP;
  sl.cX = hx * cam.cosR - cy0 * cam.sinR;
  sl.cY = hx * cam.sinR + cy0 * cam.cosR;
  sl.cZ = cz;

  // Unit RIGHT vector (including banking tilt: +banking => left higher, right lower)
  const rYWorld = -Math.sin(sl.banking);
  const rhx = sl.nx * cam.rX + sl.nz * cam.rZ;
  const rhz = sl.nx * cam.fX + sl.nz * cam.fZ;
  const rcy0 = rYWorld * cam.cosP - rhz * cam.sinP;
  sl.rCamZ = rYWorld * cam.sinP + rhz * cam.cosP;
  sl.rCamX = rhx * cam.cosR - rcy0 * cam.sinR;
  sl.rCamY = rhx * cam.sinR + rcy0 * cam.cosR;

  // Unit UP vector (0, 1, 0) in camera space
  const ucy0 = cam.cosP;
  sl.uCamZ = cam.sinP;
  sl.uCamX = -ucy0 * cam.sinR;
  sl.uCamY = ucy0 * cam.cosR;

  const zDist = Math.max(0, cz);
  sl.fog = clamp(1 - Math.exp(-zDist * fogDensity), 0, 0.96);

  // Subtle racing groove offset drifting toward corner apexes
  sl.grooveD = clamp(sl.curvature * 190, -sl.halfW * 0.56, sl.halfW * 0.56);
}

// ---------------------------------------------------------------------------
// Sky, Clouds, Parallax Mountains/Coastline & Weather Atmosphere
// ---------------------------------------------------------------------------
const _tmpZen = [0, 0, 0];
const _tmpMid = [0, 0, 0];
const _tmpHor = [0, 0, 0];
const _tmpFog = [0, 0, 0];
const _tmpCL = [0, 0, 0];
const _tmpCD = [0, 0, 0];
const _tmpGndA = [0, 0, 0];
const _tmpGndB = [0, 0, 0];

function drawSkyAndHorizon(ctx, cam, preset, wetness, time, isMirror, tunnelBlend, xOff, yOff) {
  const w = cam.width;
  const h = cam.height;
  const hy = cam.horizonY;
  const wet = clamp(wetness || 0, 0, 1);
  const overcast = clamp(wet * 1.15, 0, 1);

  mixRGBArr(preset.zenith, OVERCAST_ZENITH, overcast, _tmpZen);
  mixRGBArr(preset.mid, OVERCAST_MID, overcast, _tmpMid);
  mixRGBArr(preset.horizon, OVERCAST_HORIZON, overcast, _tmpHor);
  mixRGBArr(preset.fogDry, preset.fogWet, wet, _tmpFog);
  mixRGBArr(preset.cloudLight, OVERCAST_CLOUD_L, overcast, _tmpCL);
  mixRGBArr(preset.cloudShade, OVERCAST_CLOUD_D, overcast, _tmpCD);

  // Darken interior gently when inside Monaco/Madring tunnel (never slams background black)
  const darkT = clamp(tunnelBlend || 0, 0, 0.55);
  if (darkT > 0.01) {
    for (let i = 0; i < 3; i++) {
      _tmpZen[i] *= (1 - darkT * 0.62);
      _tmpMid[i] *= (1 - darkT * 0.52);
      _tmpHor[i] *= (1 - darkT * 0.38);
    }
  }

  // Sky gradient tilted subtly by camera roll
  const skyTop = yOff;
  const skyBot = yOff + clamp(hy + 14, 16, h);
  const grad = ctx.createLinearGradient(xOff, skyTop, xOff, skyBot);
  grad.addColorStop(0.0, rgbStr(_tmpZen[0], _tmpZen[1], _tmpZen[2]));
  grad.addColorStop(0.54, rgbStr(_tmpMid[0], _tmpMid[1], _tmpMid[2]));
  grad.addColorStop(1.0, rgbStr(_tmpHor[0], _tmpHor[1], _tmpHor[2]));
  ctx.fillStyle = grad;
  ctx.fillRect(xOff, skyTop, w, h);

  // Lower horizon base ground fill (prevents gaps under steep crests)
  const gndMult = lerp(1.0, 0.64, overcast) * (1 - darkT * 0.48);
  mixRGBArr(preset.groundA, _tmpFog, clamp(0.28 + wet * 0.25, 0, 0.7), _tmpGndA);
  ctx.fillStyle = rgbStr(_tmpGndA[0] * gndMult, _tmpGndA[1] * gndMult, _tmpGndA[2] * gndMult);
  const gStart = yOff + clamp(hy - 2, 0, h);
  ctx.fillRect(xOff, gStart, w, h - (gStart - yOff) + 2);

  if (darkT > 0.65) return; // Inside deep tunnel skip distant sky/clouds

  // Sun disc & atmospheric halo (fades gracefully in overcast/rain)
  const sunVis = clamp(1 - overcast * 1.4, 0, 1);
  if (sunVis > 0.04) {
    const sunAz = (typeof cam.sunAzimuth === 'number' ? cam.sunAzimuth : preset.sunAzimuthDefault);
    const relAz = wrapPi(sunAz - cam.heading) * (isMirror ? -1 : 1);
    if (Math.abs(relAz) < 1.25) {
      const sunX = xOff + cam.cxCenter + relAz * cam.focal * 0.92;
      const sunElevY = preset.sunElev;
      const sunY = yOff + hy - sunElevY * cam.focal * 0.72;
      if (sunY < yOff + hy + 40 && sunY > yOff - 120) {
        const haloR = (isMirror ? 24 : 96) * (h / 720);
        const sg = ctx.createRadialGradient(sunX, sunY, haloR * 0.06, sunX, sunY, haloR);
        sg.addColorStop(0, rgbaStr(255, 250, 232, 0.92 * sunVis));
        sg.addColorStop(0.22, rgbaStr(255, 236, 185, 0.48 * sunVis));
        sg.addColorStop(1, 'rgba(255, 224, 150, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(sunX, sunY, haloR, 0, TWO_PI);
        ctx.fill();
      }
    }
  }

  // Calm parallax cloud layer (slow drift, steady vertical anchor against road bumps)
  const cloudOpacityBoost = lerp(0.42, 0.78, overcast);
  for (let i = 0; i < CLOUD_PUFFS.length; i++) {
    const cl = CLOUD_PUFFS[i];
    const rel = wrapPi(cl.az + time * cl.drift * 0.14 - cam.heading) * (isMirror ? -1 : 1);
    if (Math.abs(rel) > 1.35) continue;
    const px = xOff + cam.cxCenter + rel * cam.focal * 0.9;
    const py = yOff + hy - cl.elev * cam.focal * 0.62;
    const pw = cl.w * cam.focal * (isMirror ? 0.55 : 1.0);
    const ph = cl.h * cam.focal * (isMirror ? 0.55 : 1.0);
    if (py + ph < yOff || py - ph > yOff + hy + 10) continue;

    const a = cl.alpha * cloudOpacityBoost * (1 - darkT);
    // Cloud underbelly shadow
    ctx.fillStyle = rgbaStr(_tmpCD[0], _tmpCD[1], _tmpCD[2], a * 0.48);
    drawEllipseFill(ctx, px, py + ph * 0.18, pw * 0.52, ph * 0.52);
    // Cloud sunlit crown
    ctx.fillStyle = rgbaStr(_tmpCL[0], _tmpCL[1], _tmpCL[2], a * 0.68);
    drawEllipseFill(ctx, px - pw * 0.08, py - ph * 0.10, pw * 0.46, ph * 0.48);
    drawEllipseFill(ctx, px + pw * 0.16, py + ph * 0.02, pw * 0.34, ph * 0.40);
  }

  // Subtle Mediterranean Sea glint band for Monaco OR Albert Park Lake for Melbourne
  if (preset.hasSea || preset.hasLake) {
    const isLake = Boolean(preset.hasLake);
    const seaH = isMirror ? 8 : Math.max(12, h * (isLake ? 0.036 : 0.045));
    const seaGrad = ctx.createLinearGradient(0, yOff + hy - 2, 0, yOff + hy + seaH);
    if (wet > 0.3) {
      seaGrad.addColorStop(0, isLake ? '#2f595a' : '#3a5d76');
      seaGrad.addColorStop(1, isLake ? '#1e3c42' : '#263e52');
    } else if (isLake) {
      seaGrad.addColorStop(0, '#1aa79c');
      seaGrad.addColorStop(0.55, '#127a88');
      seaGrad.addColorStop(1, '#0e5b6e');
    } else {
      seaGrad.addColorStop(0, '#1fa2c9');
      seaGrad.addColorStop(0.5, '#0f79a8');
      seaGrad.addColorStop(1, '#0b5a82');
    }
    ctx.fillStyle = seaGrad;
    ctx.fillRect(xOff, yOff + hy - 2, w, seaH);
    if (!isMirror && wet < 0.45) {
      ctx.fillStyle = isLake ? 'rgba(220,255,248,0.24)' : 'rgba(255,255,255,0.22)';
      for (let i = 0; i < 14; i++) {
        const az = i * 0.46 + 0.2;
        const rel = wrapPi(az - cam.heading);
        if (Math.abs(rel) > 1.1) continue;
        const gx = xOff + cam.cxCenter + rel * cam.focal * 0.92;
        const gw = (isLake ? 22 : 16) + Math.sin(time * (isLake ? 1.7 : 2.1) + i) * 7;
        ctx.fillRect(gx - gw * 0.5, yOff + hy + 2 + (i % 3) * 4, gw, 1.5);
      }
    }
  }

  // Layered distant rolling mountains / Riviera skyline silhouette (tilted with cam roll!)
  if (!isMirror) {
    drawMountainLayer(ctx, cam, preset.farHill, _tmpFog, 0.52 + wet * 0.32, 0.085, 3.0, 0.38, 1.1, darkT, preset.treeType === 'villa', xOff, yOff);
    drawMountainLayer(ctx, cam, preset.midHill, _tmpFog, 0.28 + wet * 0.38, 0.052, 5.0, 0.91, 1.8, darkT, false, xOff, yOff);
  } else {
    drawMountainLayer(ctx, cam, preset.farHill, _tmpFog, 0.58 + wet * 0.30, 0.06, 3.0, 0.38, 1.0, darkT, false, xOff, yOff);
  }

  // Iconic Suzuka Ferris Wheel silhouette gently rotating on horizon
  if (preset.hasFerrisWheel && darkT < 0.4 && !isMirror) {
    const fwRel = wrapPi(0.45 - cam.heading);
    if (Math.abs(fwRel) < 1.05) {
      const fx = xOff + cam.cxCenter + fwRel * cam.focal * 0.92;
      const fr = Math.max(18, cam.focal * 0.068);
      const fy = yOff + hy - fr * 1.12;
      const rimCol = rgbaStr(236, 240, 246, lerp(0.55, 0.24, wet));
      const legCol = rgbaStr(90, 108, 128, lerp(0.65, 0.35, wet));
      ctx.save();
      // A-frame support legs
      ctx.strokeStyle = legCol;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(fx - fr * 0.55, yOff + hy + 4);
      ctx.lineTo(fx, fy);
      ctx.lineTo(fx + fr * 0.55, yOff + hy + 4);
      ctx.stroke();
      // Outer wheel rim
      ctx.strokeStyle = rimCol;
      ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.arc(fx, fy, fr, 0, TWO_PI); ctx.stroke();
      ctx.lineWidth = 1.0;
      ctx.beginPath(); ctx.arc(fx, fy, fr * 0.65, 0, TWO_PI); ctx.stroke();
      // Rotating spokes & gondola pods
      const spin = time * 0.08;
      ctx.beginPath();
      for (let k = 0; k < 12; k++) {
        const a = spin + (k / 12) * TWO_PI;
        ctx.moveTo(fx, fy);
        ctx.lineTo(fx + Math.cos(a) * fr, fy + Math.sin(a) * fr);
      }
      ctx.stroke();
      ctx.fillStyle = rimCol;
      for (let k = 0; k < 12; k++) {
        const a = spin + (k / 12) * TWO_PI;
        ctx.fillRect(fx + Math.cos(a) * fr - 2, fy + Math.sin(a) * fr - 1.5, 4, 3);
      }
      ctx.restore();
    }
  }
}

function drawMountainLayer(ctx, cam, baseArr, fogArr, fogMix, amp, freq, phase, rollScale, darkT, hasVillas, xOff, yOff) {
  const w = cam.width;
  const hy = cam.horizonY;
  const r = lerp(baseArr[0], fogArr[0], fogMix) * (1 - darkT * 0.6);
  const g = lerp(baseArr[1], fogArr[1], fogMix) * (1 - darkT * 0.6);
  const b = lerp(baseArr[2], fogArr[2], fogMix) * (1 - darkT * 0.6);

  ctx.fillStyle = rgbStr(r, g, b);
  ctx.beginPath();
  ctx.moveTo(xOff, yOff + hy + 20);
  const segs = 28;
  for (let i = 0; i <= segs; i++) {
    const frac = i / segs;
    const sx = xOff + frac * w;
    const relAng = ((sx - (xOff + cam.cxCenter)) / cam.focal) * (cam.isMirror ? -1 : 1);
    const az = cam.heading + relAng * 0.92;
    const ridge =
      Math.sin(az * freq + phase) * 0.50 +
      Math.sin(az * freq * 2.17 + phase * 1.9) * 0.28 +
      Math.cos(az * freq * 3.8 + phase * 0.5) * 0.16;
    const hPx = (amp * 0.65 + Math.max(-0.45, ridge) * amp) * cam.focal;
    const rollShift = 0;
    ctx.lineTo(sx, yOff + hy + 2 - hPx + rollShift);
  }
  ctx.lineTo(xOff + w, yOff + hy + 20);
  ctx.closePath();
  ctx.fill();

  // Monaco distant hillside terracotta/cream villa flecks
  if (hasVillas && darkT < 0.3) {
    ctx.fillStyle = rgbaStr(228, 214, 194, 0.42);
    for (let i = 0; i < 18; i++) {
      const az = i * 0.35 + 0.1;
      const rel = wrapPi(az - cam.heading);
      if (Math.abs(rel) > 1.0) continue;
      const vx = xOff + cam.cxCenter + rel * cam.focal * 0.92;
      const vy = yOff + hy - (0.015 + (i % 4) * 0.012) * cam.focal;
      ctx.fillRect(vx - 3, vy - 2, 6, 4);
    }
  }
}

function drawRainStreaks(ctx, w, h, wetness, rainRate, speedMs, lateralAy, time) {
  const intensity = clamp(Math.max(rainRate || 0, (wetness - 0.14) * 1.25), 0, 1);
  if (intensity < 0.06) return;
  const count = Math.floor(RAIN_DROPS.length * clamp(0.28 + intensity * 0.72, 0, 1));
  const slant = clamp((lateralAy || 0) * -0.012 + Math.sin(time * 0.7) * 0.04, -0.35, 0.35);
  const spdMult = 0.7 + clamp((speedMs || 0) / 85, 0, 1.1);

  ctx.save();
  ctx.strokeStyle = rgbaStr(218, 232, 248, 0.16 + intensity * 0.24);
  ctx.lineWidth = 1.15;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const d = RAIN_DROPS[i];
    const t = (d.y + time * d.speed * spdMult * 0.9) % 1;
    const x = ((d.x + t * slant + 10) % 1) * w;
    const y = t * h;
    const len = d.len * h * (0.6 + spdMult * 0.45);
    ctx.moveTo(x, y);
    ctx.lineTo(x + len * slant * 1.4, y + len);
  }
  ctx.stroke();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Scenery Props: Trees, Villas, Grandstands, Braking Boards, Pit Wall, Gantry
// ---------------------------------------------------------------------------
function drawTreeProp(ctx, cam, wx, wy, wz, treeType, seed, fogAmt, fogArr, scale) {
  const p = { x: 0, y: 0, z: 0 };
  worldToCam(cam, wx, wy, wz, p);
  if (p.z < Z_NEAR + 0.5 || p.z > 880) return;
  const sx = camToScreenX(cam, p.x, p.z);
  const sy = camToScreenY(cam, p.y, p.z);
  const sc = (cam.focal / p.z) * (scale || 1);
  if (sx < -sc * 6 || sx > cam.width + sc * 6) return;

  if (treeType === 'villa') {
    // Monaco Riviera cream/terracotta apartment block with window dots
    const vw = 7.5 * sc;
    const vh = (8.5 + (seed % 5) * 2.4) * sc;
    if (vw < 2) return;
    const palettes = ['#e6d5bf', '#dfd1be', '#d8b79d', '#cbd5df', '#e5cbb8'];
    const baseHex = palettes[seed % palettes.length];
    ctx.fillStyle = shadeHex(baseHex, 0.95, fogArr, fogAmt);
    ctx.fillRect(sx - vw * 0.5, sy - vh, vw, vh);
    // Side shade
    ctx.fillStyle = shadeHex(baseHex, 0.72, fogArr, fogAmt);
    ctx.fillRect(sx + vw * 0.18, sy - vh, vw * 0.32, vh);
    // Roof band
    ctx.fillStyle = shadeHex('#b55c44', 0.95, fogArr, fogAmt);
    ctx.fillRect(sx - vw * 0.52, sy - vh - vh * 0.08, vw * 1.04, Math.max(1.2, vh * 0.09));
    // Windows if close enough
    if (vw > 12) {
      ctx.fillStyle = shadeHex('#2f4458', 0.85, fogArr, fogAmt * 0.8);
      const cols = 3;
      const rows = Math.min(5, Math.max(2, Math.floor(vh / (vw * 0.35))));
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          ctx.fillRect(
            sx - vw * 0.38 + c * vw * 0.28,
            sy - vh * 0.86 + r * (vh * 0.72 / rows),
            vw * 0.15,
            vh * 0.09
          );
        }
      }
    }
    return;
  }

  if (treeType === 'cypress') {
    const th = (9.5 + (seed % 4) * 1.8) * sc;
    const tw = (1.55 + (seed % 2) * 0.3) * sc;
    if (th < 2) return;
    ctx.fillStyle = shadeHex('#4b3a2c', 0.9, fogArr, fogAmt);
    ctx.fillRect(sx - tw * 0.18, sy - th * 0.22, Math.max(1, tw * 0.36), th * 0.24);
    ctx.fillStyle = shadeHex(seed % 2 ? '#234224' : '#2a4d28', 1.0, fogArr, fogAmt);
    drawEllipseFill(ctx, sx, sy - th * 0.56, tw * 0.72, th * 0.44);
    ctx.fillStyle = shadeHex('#396333', 1.0, fogArr, fogAmt);
    drawEllipseFill(ctx, sx - tw * 0.16, sy - th * 0.58, tw * 0.36, th * 0.32);
    return;
  }

  if (treeType === 'pine') {
    const th = (9.0 + (seed % 5) * 1.8) * sc;
    const tw = (4.2 + (seed % 3) * 0.7) * sc;
    if (th < 2) return;
    ctx.fillStyle = shadeHex('#4a3829', 0.9, fogArr, fogAmt);
    ctx.fillRect(sx - tw * 0.08, sy - th * 0.22, Math.max(1, tw * 0.16), th * 0.24);
    ctx.fillStyle = shadeHex(seed % 2 ? '#1f4232' : '#274f3b', 1.0, fogArr, fogAmt);
    ctx.beginPath();
    ctx.moveTo(sx, sy - th);
    ctx.lineTo(sx - tw * 0.52, sy - th * 0.2);
    ctx.lineTo(sx + tw * 0.52, sy - th * 0.2);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = shadeHex('#2f5f47', 1.0, fogArr, fogAmt);
    ctx.beginPath();
    ctx.moveTo(sx, sy - th * 0.88);
    ctx.lineTo(sx - tw * 0.38, sy - th * 0.42);
    ctx.lineTo(sx + tw * 0.18, sy - th * 0.42);
    ctx.closePath();
    ctx.fill();
    return;
  }

  if (treeType === 'palm') {
    // Yas Marina / desert date palm silhouette in twilight
    const th = (7.8 + (seed % 4) * 1.4) * sc;
    const tw = 2.8 * sc;
    if (th < 2) return;
    ctx.strokeStyle = shadeHex('#423026', 0.9, fogArr, fogAmt);
    ctx.lineWidth = Math.max(1.2, 0.32 * sc);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.quadraticCurveTo(sx + ((seed & 1) ? 0.5 : -0.5) * sc, sy - th * 0.55, sx, sy - th * 0.85);
    ctx.stroke();
    ctx.strokeStyle = shadeHex('#243f2d', 0.95, fogArr, fogAmt);
    ctx.lineWidth = Math.max(1.0, 0.22 * sc);
    const cy = sy - th * 0.86;
    for (let k = -2; k <= 2; k++) {
      ctx.beginPath();
      ctx.moveTo(sx, cy);
      ctx.quadraticCurveTo(sx + k * tw * 0.45, cy - th * 0.14, sx + k * tw * 0.65, cy + th * 0.14);
      ctx.stroke();
    }
    return;
  }

  // Oak / rounded deciduous (Silverstone, Melbourne)
  const th = (7.2 + (seed % 4) * 1.4) * sc;
  const tr = (3.4 + (seed % 3) * 0.65) * sc;
  if (tr < 1.2) return;
  ctx.fillStyle = shadeHex('#4e3c2d', 0.9, fogArr, fogAmt);
  ctx.fillRect(sx - tr * 0.11, sy - th * 0.42, Math.max(1, tr * 0.22), th * 0.44);
  ctx.fillStyle = shadeHex(seed % 2 ? '#31572c' : '#3a6632', 1.0, fogArr, fogAmt);
  ctx.beginPath();
  ctx.arc(sx, sy - th * 0.62, tr, 0, TWO_PI);
  ctx.fill();
  ctx.fillStyle = shadeHex('#4e7c3e', 1.0, fogArr, fogAmt);
  ctx.beginPath();
  ctx.arc(sx - tr * 0.25, sy - th * 0.72, tr * 0.62, 0, TWO_PI);
  ctx.fill();
}

function drawFloodlightMast(ctx, cam, sl, side, fogArr) {
  const sgn = side < 0 ? -1 : 1;
  const off = sgn * ((side < 0 ? sl.halfW + sl.runoffL : sl.halfW + sl.runoffR) + 1.8);
  const pb = { x: 0, y: 0, z: 0 };
  const pt = { x: 0, y: 0, z: 0 };
  slicePointCam(sl, off, 0, pb);
  slicePointCam(sl, off - sgn * 1.35, 11.2, pt);
  if (pb.z < Z_NEAR + 0.5 || pb.z > 320) return;
  const bx = camToScreenX(cam, pb.x, pb.z);
  const by = camToScreenY(cam, pb.y, pb.z);
  const tx = camToScreenX(cam, pt.x, pt.z);
  const ty = camToScreenY(cam, pt.y, pt.z);
  const sc = cam.focal / pt.z;
  if (tx < -40 || tx > cam.width + 40) return;

  // Tall steel stadium mast
  ctx.strokeStyle = shadeHex('#323744', 0.9, fogArr, sl.fog * 0.8);
  ctx.lineWidth = Math.max(1.2, 0.20 * sc);
  ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(tx, ty); ctx.stroke();

  // Horizontal floodlight rack + crisp warm-white layered halo (zero gradient allocs!)
  const lw = Math.max(4, 2.2 * sc);
  const lh = Math.max(2, 0.65 * sc);
  ctx.fillStyle = '#1b1f29';
  ctx.fillRect(tx - lw * 0.5, ty - lh * 0.5, lw, lh);
  const haloR = Math.max(4, 2.4 * sc);
  const glowA = clamp(0.28 * (1 - sl.fog * 0.7), 0.05, 0.28);
  ctx.fillStyle = rgbaStr(255, 232, 186, glowA);
  ctx.beginPath(); ctx.arc(tx, ty, haloR, 0, TWO_PI); ctx.fill();
  ctx.fillStyle = rgbaStr(255, 250, 232, 0.92 * (1 - sl.fog * 0.45));
  ctx.fillRect(tx - lw * 0.42, ty - lh * 0.28, lw * 0.84, lh * 0.56);
}

function drawBrakingBoard(ctx, cam, sl, side, distVal, fogArr) {
  if (sl.cZ < Z_NEAR + 0.5 || sl.cZ > 220) return;
  const off = side < 0 ? -(sl.halfW + Math.min(sl.runoffL, 6.2) + 0.8) : (sl.halfW + Math.min(sl.runoffR, 6.2) + 0.8);
  const wx = sl.x + sl.nx * off;
  const wz = sl.z + sl.nz * off;
  const wy = sl.y - Math.sin(sl.banking) * off;
  const p = { x: 0, y: 0, z: 0 };
  worldToCam(cam, wx, wy, wz, p);
  if (p.z < Z_NEAR + 0.4 || p.z > 220) return;
  const sx = camToScreenX(cam, p.x, p.z);
  const sy = camToScreenY(cam, p.y, p.z);
  const sc = cam.focal / p.z;
  const bw = 2.05 * sc;
  const bh = 1.25 * sc;
  if (bw < 6 || sx < -bw || sx > cam.width + bw) return;
  const legH = 1.05 * sc;

  // Support legs
  ctx.fillStyle = shadeHex('#4b5563', 0.9, fogArr, sl.fog);
  ctx.fillRect(sx - bw * 0.36, sy - legH, Math.max(1, bw * 0.08), legH);
  ctx.fillRect(sx + bw * 0.28, sy - legH, Math.max(1, bw * 0.08), legH);

  // Dark board backing with crisp thin red top/bottom F1 accent
  const topY = sy - legH - bh;
  ctx.fillStyle = shadeHex('#14161a', 1.0, fogArr, sl.fog * 0.7);
  ctx.fillRect(sx - bw * 0.5, topY, bw, bh);
  ctx.fillStyle = shadeHex('#e10600', 1.0, fogArr, sl.fog * 0.65);
  ctx.fillRect(sx - bw * 0.5, topY, bw, Math.max(1.2, bh * 0.13));
  ctx.strokeStyle = shadeHex('#e2e8f0', 0.95, fogArr, sl.fog * 0.7);
  ctx.lineWidth = Math.max(0.8, 0.05 * sc);
  ctx.strokeRect(sx - bw * 0.5, topY, bw, bh);

  if (bw > 18) {
    ctx.fillStyle = shadeHex('#ffffff', 1.0, fogArr, sl.fog * 0.55);
    ctx.font = `700 ${Math.max(8, Math.round(bh * 0.62))}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(distVal), sx, topY + bh * 0.56);
  }
}

function drawAeroMarker(ctx, cam, sl, isOvertake, fogArr) {
  if (sl.cZ < Z_NEAR + 0.5 || sl.cZ > 240) return;
  const col = isOvertake ? BROADCAST_COLORS.overtakeGreen : BROADCAST_COLORS.straightPink;
  for (let side = -1; side <= 1; side += 2) {
    const off = side < 0 ? -(sl.halfW + sl.runoffL * 0.85 + 0.35) : (sl.halfW + sl.runoffR * 0.85 + 0.35);
    slicePointCam(sl, off, 0, _q0);
    if (_q0.z < Z_NEAR + 0.2) continue;
    const sx = camToScreenX(cam, _q0.x, _q0.z);
    const sy = camToScreenY(cam, _q0.y, _q0.z);
    const sc = cam.focal / _q0.z;
    const pw = Math.max(1.6, 0.22 * sc);
    const ph = 2.4 * sc;
    if (ph < 4 || sx < -20 || sx > cam.width + 20) continue;
    ctx.fillStyle = shadeHex('#15171c', 1, fogArr, sl.fog * 0.7);
    ctx.fillRect(sx - pw * 0.8, sy - ph, pw * 1.6, ph);
    ctx.fillStyle = col;
    ctx.globalAlpha = clamp(1 - sl.fog * 0.7, 0.25, 0.95);
    ctx.fillRect(sx - pw * 0.42, sy - ph * 0.92, pw * 0.84, ph * 0.78);
    ctx.globalAlpha = 1;
  }
}

function drawStartGantry(ctx, cam, sl, raceState, fogArr) {
  const halfSpan = sl.halfW + Math.min(Math.max(sl.runoffL, sl.runoffR), 10) + 1.8;
  const pL = { x: 0, y: 0, z: 0 };
  const pR = { x: 0, y: 0, z: 0 };
  slicePointCam(sl, -halfSpan, 0, pL);
  slicePointCam(sl, halfSpan, 0, pR);
  if (pL.z < Z_NEAR && pR.z < Z_NEAR) return;
  const avgZ = Math.max(Z_NEAR, (pL.z + pR.z) * 0.5);
  if (avgZ > 360) return;

  // Truss pillars
  const pillarCol = shadeHex('#2c323a', 1.0, fogArr, sl.fog * 0.75);
  const topH = 6.2;
  const beamBot = 5.3;
  const beamTop = 6.9;

  // Left & Right support legs (quad thickness ~0.55m)
  slicePointCam(sl, -halfSpan - 0.35, 0, _q0);
  slicePointCam(sl, -halfSpan + 0.35, 0, _q1);
  slicePointCam(sl, -halfSpan + 0.35, topH + 0.6, _q2);
  slicePointCam(sl, -halfSpan - 0.35, topH + 0.6, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, pillarCol);

  slicePointCam(sl, halfSpan - 0.35, 0, _q0);
  slicePointCam(sl, halfSpan + 0.35, 0, _q1);
  slicePointCam(sl, halfSpan + 0.35, topH + 0.6, _q2);
  slicePointCam(sl, halfSpan - 0.35, topH + 0.6, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, pillarCol);

  // Horizontal dark bridge fascia
  slicePointCam(sl, -halfSpan, beamBot, _q0);
  slicePointCam(sl, halfSpan, beamBot, _q1);
  slicePointCam(sl, halfSpan, beamTop, _q2);
  slicePointCam(sl, -halfSpan, beamTop, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#121419', 1.0, fogArr, sl.fog * 0.65));

  // Crisp F1 red top stripe on gantry
  slicePointCam(sl, -halfSpan, beamTop - 0.22, _q0);
  slicePointCam(sl, halfSpan, beamTop - 0.22, _q1);
  slicePointCam(sl, halfSpan, beamTop, _q2);
  slicePointCam(sl, -halfSpan, beamTop, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#e10600', 1.0, fogArr, sl.fog * 0.6));

  // 5 LIVE GLOWING RED STARTING LIGHT PODS
  const phase = raceState ? raceState.phase : '';
  const litCount = (phase === 'LIGHTS' && raceState) ? clamp(raceState.lightsCount || 0, 0, 5) : 0;
  const goGreen = phase === 'RACING' && (raceState?.time || 99) < 1.2;

  for (let i = 0; i < 5; i++) {
    const lx = (i - 2) * 1.42;
    const lp = { x: 0, y: 0, z: 0 };
    slicePointCam(sl, lx, beamBot - 0.35, lp);
    if (lp.z < Z_NEAR + 0.2) continue;
    const sx = camToScreenX(cam, lp.x, lp.z);
    const sy = camToScreenY(cam, lp.y, lp.z);
    const sc = cam.focal / lp.z;
    const pw = Math.max(2.5, 0.85 * sc);
    const ph = Math.max(4.5, 1.35 * sc);

    ctx.fillStyle = '#0d0e12';
    ctx.fillRect(sx - pw * 0.5, sy - ph * 0.5, pw, ph);

    const isLit = i < litCount;
    const rad = Math.max(1.4, 0.26 * sc);
    for (let r = 0; r < 2; r++) {
      const ly = sy + (r === 0 ? -ph * 0.18 : ph * 0.20);
      if (isLit) {
        const g = ctx.createRadialGradient(sx, ly, rad * 0.15, sx, ly, rad * 2.5);
        g.addColorStop(0, '#ff8078');
        g.addColorStop(0.35, '#ff1818');
        g.addColorStop(1, 'rgba(255, 0, 0, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(sx, ly, rad * 2.5, 0, TWO_PI);
        ctx.fill();
      } else if (goGreen) {
        ctx.fillStyle = '#00e676';
        ctx.beginPath();
        ctx.arc(sx, ly, rad * 0.8, 0, TWO_PI);
        ctx.fill();
      } else {
        ctx.fillStyle = '#2d1a1a';
        ctx.beginPath();
        ctx.arc(sx, ly, rad * 0.82, 0, TWO_PI);
        ctx.fill();
      }
    }
  }
}

function drawAeroGantry(ctx, cam, sl, isOvertake, fogArr) {
  const halfSpan = sl.halfW + 3.2;
  const col = isOvertake ? BROADCAST_COLORS.overtakeGreen : BROADCAST_COLORS.straightPink;
  slicePointCam(sl, -halfSpan, 0, _q0);
  slicePointCam(sl, -halfSpan + 0.35, 0, _q1);
  slicePointCam(sl, -halfSpan + 0.35, 5.4, _q2);
  slicePointCam(sl, -halfSpan, 5.4, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#2a3038', 1, fogArr, sl.fog * 0.75));
  slicePointCam(sl, halfSpan - 0.35, 0, _q0);
  slicePointCam(sl, halfSpan, 0, _q1);
  slicePointCam(sl, halfSpan, 5.4, _q2);
  slicePointCam(sl, halfSpan - 0.35, 5.4, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#2a3038', 1, fogArr, sl.fog * 0.75));
  slicePointCam(sl, -halfSpan, 4.9, _q0);
  slicePointCam(sl, halfSpan, 4.9, _q1);
  slicePointCam(sl, halfSpan, 5.45, _q2);
  slicePointCam(sl, -halfSpan, 5.45, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#14161b', 1, fogArr, sl.fog * 0.7));
  slicePointCam(sl, -halfSpan * 0.9, 4.92, _q0);
  slicePointCam(sl, halfSpan * 0.9, 4.92, _q1);
  slicePointCam(sl, halfSpan * 0.9, 5.06, _q2);
  slicePointCam(sl, -halfSpan * 0.9, 5.06, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, col);
}

function drawGrandstandSlice(ctx, cam, s0, s1, side, fogArr) {
  const sgn = side < 0 ? -1 : 1;
  const baseOff = sgn * ((side < 0 ? s0.halfW + s0.runoffL : s0.halfW + s0.runoffR) + 2.6);
  const backOff = baseOff + sgn * 8.5;
  const baseOff1 = sgn * ((side < 0 ? s1.halfW + s1.runoffL : s1.halfW + s1.runoffR) + 2.6);
  const backOff1 = baseOff1 + sgn * 8.5;

  // Sloped concrete seating bank
  slicePointCam(s0, baseOff, 0.8, _q0);
  slicePointCam(s0, backOff, 7.6, _q1);
  slicePointCam(s1, backOff1, 7.6, _q2);
  slicePointCam(s1, baseOff1, 0.8, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#3e4550', 0.92, fogArr, s0.fog));

  // Realistic muted stadium crowd tones (avoids cartoonish rainbow stripes)
  const stripe = Math.floor(s0.s / 6.0);
  const crowdCols = ['#3a404a', '#49505c', '#5a3a3d', '#344254', '#575d66', '#6c7078'];
  for (let row = 0; row < 3; row++) {
    const f0 = 0.16 + row * 0.27;
    const f1 = f0 + 0.15;
    const d0a = lerp(baseOff, backOff, f0);
    const d0b = lerp(baseOff, backOff, f1);
    const d1a = lerp(baseOff1, backOff1, f0);
    const d1b = lerp(baseOff1, backOff1, f1);
    const yA = lerp(0.9, 7.6, f0);
    const yB = lerp(0.9, 7.6, f1);
    const colHex = crowdCols[hashInt(stripe * 7 + row * 13 + (side > 0 ? 3 : 0)) % crowdCols.length];
    slicePointCam(s0, d0a, yA, _q0);
    slicePointCam(s0, d0b, yB, _q1);
    slicePointCam(s1, d1b, yB, _q2);
    slicePointCam(s1, d1a, yA, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex(colHex, 0.85, fogArr, s0.fog * 0.85));
  }

  // Steel canopy roof overhang + angled structural columns (no floating roof!)
  slicePointCam(s0, baseOff - sgn * 0.6, 8.9, _q0);
  slicePointCam(s0, backOff + sgn * 0.6, 9.6, _q1);
  slicePointCam(s1, backOff1 + sgn * 0.6, 9.6, _q2);
  slicePointCam(s1, baseOff1 - sgn * 0.6, 8.9, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#cbd5e1', 0.82, fogArr, s0.fog));
  slicePointCam(s0, baseOff - sgn * 0.6, 8.65, _q0);
  slicePointCam(s0, baseOff - sgn * 0.6, 8.9, _q1);
  slicePointCam(s1, baseOff1 - sgn * 0.6, 8.9, _q2);
  slicePointCam(s1, baseOff1 - sgn * 0.6, 8.65, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#64748b', 0.85, fogArr, s0.fog));
  if (Math.floor(s0.s / 24) !== Math.floor(s1.s / 24) && s0.dist < 320) {
    const colCol = shadeHex('#475569', 0.9, fogArr, s0.fog * 0.85);
    const pb = { x: 0, y: 0, z: 0 };
    const pt = { x: 0, y: 0, z: 0 };
    slicePointCam(s0, backOff + sgn * 0.1, 7.2, pb);
    slicePointCam(s0, backOff + sgn * 0.1, 9.5, pt);
    if (pb.z > Z_NEAR + 0.2) {
      ctx.strokeStyle = colCol;
      ctx.lineWidth = clamp((cam.focal / pb.z) * 0.24, 1.0, 5.0);
      ctx.beginPath();
      ctx.moveTo(camToScreenX(cam, pb.x, pb.z), camToScreenY(cam, pb.y, pb.z));
      ctx.lineTo(camToScreenX(cam, pt.x, pt.z), camToScreenY(cam, pt.y, pt.z));
      ctx.stroke();
    }
    slicePointCam(s0, lerp(baseOff, backOff, 0.2), 1.4, pb);
    slicePointCam(s0, baseOff - sgn * 0.35, 8.85, pt);
    if (pb.z > Z_NEAR + 0.2) {
      ctx.strokeStyle = colCol;
      ctx.lineWidth = clamp((cam.focal / pb.z) * 0.14, 0.8, 3.0);
      ctx.beginPath();
      ctx.moveTo(camToScreenX(cam, pb.x, pb.z), camToScreenY(cam, pb.y, pb.z));
      ctx.lineTo(camToScreenX(cam, pt.x, pt.z), camToScreenY(cam, pt.y, pt.z));
      ctx.stroke();
    }
  }
}

function drawPitWallSlice(ctx, cam, s0, s1, side, fogArr) {
  const sgn = side < 0 ? -1 : 1;
  const wallD0 = sgn * (s0.halfW + 1.35);
  const wallD1 = sgn * (s1.halfW + 1.35);
  const f = s0.fog;

  // 1. Low FIA concrete jersey wall (1.05m tall, painted architectural white/grey)
  slicePointCam(s0, wallD0, 0, _q0);
  slicePointCam(s0, wallD0, 1.05, _q1);
  slicePointCam(s1, wallD1, 1.05, _q2);
  slicePointCam(s1, wallD1, 0, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#cbd2da', 0.94, fogArr, f));

  // Subtle base shadow kerb band
  slicePointCam(s0, wallD0, 0, _q0);
  slicePointCam(s0, wallD0, 0.19, _q1);
  slicePointCam(s1, wallD1, 0.19, _q2);
  slicePointCam(s1, wallD1, 0, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#68707c', 0.9, fogArr, f));

  // Subtle FIA/circuit sponsor trim stripe along wall face
  const stripeIdx = Math.abs(Math.floor(s0.s / 6.0)) % 4;
  const sponsorCol = stripeIdx === 0 ? '#181c24' : (stripeIdx === 2 ? '#c91d1d' : '#1f2937');
  slicePointCam(s0, wallD0, 0.62, _q0);
  slicePointCam(s0, wallD0, 0.86, _q1);
  slicePointCam(s1, wallD1, 0.86, _q2);
  slicePointCam(s1, wallD1, 0.62, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex(sponsorCol, 0.88, fogArr, f * 0.9));

  // Concrete top coping lip
  slicePointCam(s0, wallD0, 0.97, _q0);
  slicePointCam(s0, wallD0 + sgn * 0.24, 1.06, _q1);
  slicePointCam(s1, wallD1 + sgn * 0.24, 1.06, _q2);
  slicePointCam(s1, wallD1, 0.97, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#e5e9ef', 0.96, fogArr, f));

  // 2. Angled steel debris catch-fence mesh rail (1.05m -> 2.85m, angled slightly trackside!)
  if (s0.dist < 235) {
    const railCol = shadeHex('#2c323c', 0.88, fogArr, f * 0.85);
    const fenceTopD0 = wallD0 - sgn * 0.16;
    const fenceTopD1 = wallD1 - sgn * 0.16;
    const fenceMidD0 = wallD0 - sgn * 0.08;
    const fenceMidD1 = wallD1 - sgn * 0.08;
    // Slim top rail + mid wire guide rail
    slicePointCam(s0, fenceTopD0, 2.78, _q0);
    slicePointCam(s0, fenceTopD0, 2.88, _q1);
    slicePointCam(s1, fenceTopD1, 2.88, _q2);
    slicePointCam(s1, fenceTopD1, 2.78, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, railCol);

    slicePointCam(s0, fenceMidD0, 1.92, _q0);
    slicePointCam(s0, fenceMidD0, 1.97, _q1);
    slicePointCam(s1, fenceMidD1, 1.97, _q2);
    slicePointCam(s1, fenceMidD1, 1.92, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, rgbaStr(192, 202, 214, 0.34 * (1 - f * 0.7)));

    // Faint translucent catch-mesh sheen
    slicePointCam(s0, wallD0, 1.06, _q0);
    slicePointCam(s0, fenceTopD0, 2.78, _q1);
    slicePointCam(s1, fenceTopD1, 2.78, _q2);
    slicePointCam(s1, wallD1, 1.06, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, rgbaStr(160, 174, 190, 0.08 * (1 - f * 0.8)));

    // Crisp angled steel fence posts every ~7m
    if (Math.floor(s0.s / 12.0) !== Math.floor(s1.s / 12.0)) {
      const pb = { x: 0, y: 0, z: 0 };
      const pt = { x: 0, y: 0, z: 0 };
      slicePointCam(s0, wallD0, 1.05, pb);
      slicePointCam(s0, fenceTopD0, 2.88, pt);
      if (pb.z > Z_NEAR + 0.2) {
        ctx.strokeStyle = railCol;
        ctx.lineWidth = clamp((cam.focal / pb.z) * 0.085, 0.9, 2.8);
        ctx.beginPath();
        ctx.moveTo(camToScreenX(cam, pb.x, pb.z), camToScreenY(cam, pb.y, pb.z));
        ctx.lineTo(camToScreenX(cam, pt.x, pt.z), camToScreenY(cam, pt.y, pt.z));
        ctx.stroke();
      }
    }
  }

  // 3. Team-branded pit-wall command booths/stands behind fence (every 11m bay!)
  const bayIdx = Math.abs(Math.floor(s0.s / 12)) % GARAGE_COLORS.length;
  const bayLocal = s0.s - Math.floor(s0.s / 12) * 12;
  if (bayLocal >= 2.0 && bayLocal <= 9.5 && s0.dist < 200) {
    const teamCol = GARAGE_COLORS[bayIdx];
    const gIn0 = wallD0 + sgn * 0.10;
    const gOut0 = wallD0 + sgn * 1.48;
    const gIn1 = wallD1 + sgn * 0.10;
    const gOut1 = wallD1 + sgn * 1.48;

    // Dark carbon canopy roof
    slicePointCam(s0, gIn0, 2.86, _q0);
    slicePointCam(s0, gOut0, 2.98, _q1);
    slicePointCam(s1, gOut1, 2.98, _q2);
    slicePointCam(s1, gIn1, 2.86, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#141820', 0.98, fogArr, f * 0.8));

    // Canopy fascia edge with slim team accent LED header strip
    slicePointCam(s0, gIn0, 2.66, _q0);
    slicePointCam(s0, gIn0, 2.88, _q1);
    slicePointCam(s1, gIn1, 2.88, _q2);
    slicePointCam(s1, gIn1, 2.66, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex(bayIdx % 2 === 0 ? '#11151d' : '#dfe4ea', 0.96, fogArr, f * 0.78));
    slicePointCam(s0, gIn0 - sgn * 0.02, 2.69, _q0);
    slicePointCam(s0, gIn0 - sgn * 0.02, 2.78, _q1);
    slicePointCam(s1, gIn1 - sgn * 0.02, 2.78, _q2);
    slicePointCam(s1, gIn1 - sgn * 0.02, 2.69, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex(teamCol, 1.05, fogArr, f * 0.55));

    // Glass booth side panel tint + glowing cyan/blue telemetry screens + engineer silhouettes!
    if (bayLocal >= 2.8 && bayLocal <= 8.0) {
      slicePointCam(s0, gIn0 + sgn * 0.06, 1.72, _q0);
      slicePointCam(s0, gIn0 + sgn * 0.06, 2.65, _q1);
      slicePointCam(s1, gIn1 + sgn * 0.06, 2.65, _q2);
      slicePointCam(s1, gIn1 + sgn * 0.06, 1.72, _q3);
      drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, rgbaStr(132, 168, 198, 0.22 * (1 - f * 0.75)));

      const scrD0 = wallD0 + sgn * 0.42;
      const scrD1 = wallD1 + sgn * 0.42;
      slicePointCam(s0, scrD0, 1.24, _q0);
      slicePointCam(s0, scrD0, 1.68, _q1);
      slicePointCam(s1, scrD1, 1.68, _q2);
      slicePointCam(s1, scrD1, 1.24, _q3);
      drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#121822', 0.95, fogArr, f * 0.7));
      slicePointCam(s0, scrD0 - sgn * 0.03, 1.30, _q0);
      slicePointCam(s0, scrD0 - sgn * 0.03, 1.62, _q1);
      slicePointCam(s1, scrD1 - sgn * 0.03, 1.62, _q2);
      slicePointCam(s1, scrD1 - sgn * 0.03, 1.30, _q3);
      drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, rgbaStr(56, 189, 248, 0.80 * (1 - f * 0.7)));
      if (s0.dist < 85) {
        slicePointCam(s0, scrD0 - sgn * 0.04, 1.44, _q0);
        slicePointCam(s0, scrD0 - sgn * 0.04, 1.47, _q1);
        slicePointCam(s1, scrD1 - sgn * 0.04, 1.47, _q2);
        slicePointCam(s1, scrD1 - sgn * 0.04, 1.44, _q3);
        drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, rgbaStr(224, 242, 254, 0.65 * (1 - f)));
        // Subtle race-engineer head/shoulder silhouettes behind monitors
        if (Math.floor(bayLocal) !== Math.floor(bayLocal + 0.5)) {
          const ep = { x: 0, y: 0, z: 0 };
          slicePointCam(s0, scrD0 + sgn * 0.34, 1.88, ep);
          if (ep.z > Z_NEAR + 0.3) {
            const ex = camToScreenX(cam, ep.x, ep.z);
            const ey = camToScreenY(cam, ep.y, ep.z);
            const esc = cam.focal / ep.z;
            ctx.fillStyle = rgbaStr(20, 24, 32, 0.78 * (1 - f));
            ctx.beginPath(); ctx.arc(ex, ey - 0.14 * esc, Math.max(1.5, 0.11 * esc), 0, TWO_PI); ctx.fill();
            ctx.fillRect(ex - 0.16 * esc, ey - 0.02 * esc, 0.32 * esc, 0.28 * esc);
          }
        }
      }
    }

    // Slender angled steel corner support struts + tiny vertical radio masts!
    if (bayLocal < 3.6 || bayLocal > 7.2) {
      const pb = { x: 0, y: 0, z: 0 };
      const pt = { x: 0, y: 0, z: 0 };
      slicePointCam(s0, wallD0 + sgn * 0.22, 1.05, pb);
      slicePointCam(s0, gIn0 + sgn * 0.10, 2.75, pt);
      if (pb.z > Z_NEAR + 0.2) {
        ctx.strokeStyle = shadeHex('#262c36', 0.92, fogArr, f * 0.8);
        ctx.lineWidth = clamp((cam.focal / pb.z) * 0.08, 0.9, 2.6);
        ctx.beginPath();
        ctx.moveTo(camToScreenX(cam, pb.x, pb.z), camToScreenY(cam, pb.y, pb.z));
        ctx.lineTo(camToScreenX(cam, pt.x, pt.z), camToScreenY(cam, pt.y, pt.z));
        ctx.stroke();
      }
      // Tiny vertical telemetry/radio mast above booth roof
      if (bayLocal > 7.2 && s0.dist < 145) {
        slicePointCam(s0, gOut0 - sgn * 0.35, 2.95, pb);
        slicePointCam(s0, gOut0 - sgn * 0.35, 4.05, pt);
        if (pb.z > Z_NEAR + 0.2) {
          ctx.strokeStyle = shadeHex('#334155', 0.9, fogArr, f * 0.8);
          ctx.lineWidth = clamp((cam.focal / pb.z) * 0.032, 0.6, 1.6);
          ctx.beginPath();
          ctx.moveTo(camToScreenX(cam, pb.x, pb.z), camToScreenY(cam, pb.y, pb.z));
          ctx.lineTo(camToScreenX(cam, pt.x, pt.z), camToScreenY(cam, pt.y, pt.z));
          ctx.stroke();
        }
      }
    }
  }
}

function drawPitExitSign(ctx, cam, sl, side, trackId, raceState, fogArr) {
  if (sl.cZ < Z_NEAR + 0.4 || sl.cZ > 220) return;
  const sgn = side < 0 ? -1 : 1;
  const d = sgn * (sl.halfW + 1.45);
  const f = sl.fog;
  const p = _carPtA;
  slicePointCam(sl, d, 0, p);
  if (p.z < Z_NEAR + 0.3) return;
  const sc = cam.focal / p.z;
  const sx = camToScreenX(cam, p.x, p.z);
  const sy = camToScreenY(cam, p.y, p.z);
  const poleH = 3.55 * sc;
  if (poleH < 12 || sx < -40 || sx > cam.width + 40) return;

  // Vertical gantry pole
  ctx.fillStyle = shadeHex('#262c36', 0.94, fogArr, f * 0.8);
  ctx.fillRect(sx - Math.max(1.2, 0.08 * sc), sy - poleH, Math.max(2.4, 0.16 * sc), poleH);

  // Pit Exit traffic light pod (green on RACING, red during LIGHTS/red flag)
  const isRed = raceState && (raceState.phase === 'LIGHTS' || raceState.flag === 'RED');
  const lightW = Math.max(6, 0.44 * sc);
  const lightH = Math.max(11, 0.92 * sc);
  const lx = sx - lightW * 0.5;
  const ly = sy - poleH - lightH * 0.25;
  ctx.fillStyle = '#0f1218';
  ctx.fillRect(lx, ly, lightW, lightH);
  const rDot = Math.max(1.6, 0.12 * sc);
  ctx.fillStyle = isRed ? '#ff2424' : '#3a1414';
  ctx.beginPath(); ctx.arc(sx, ly + lightH * 0.30, rDot, 0, TWO_PI); ctx.fill();
  ctx.fillStyle = isRed ? '#143322' : '#00e676';
  ctx.beginPath(); ctx.arc(sx, ly + lightH * 0.72, rDot, 0, TWO_PI); ctx.fill();

  // Pit speed limit round sign (60 for Monaco/Melbourne, 80 otherwise!)
  const limitNum = (trackId === 'monaco' || trackId === 'melbourne') ? '60' : '80';
  const sr = Math.max(4.5, 0.38 * sc);
  const sySign = sy - 2.1 * sc;
  ctx.fillStyle = '#f8fafc';
  ctx.beginPath(); ctx.arc(sx, sySign, sr, 0, TWO_PI); ctx.fill();
  ctx.strokeStyle = '#dc2626';
  ctx.lineWidth = Math.max(1.2, 0.08 * sc);
  ctx.stroke();
  if (sr > 8) {
    ctx.fillStyle = '#111827';
    ctx.font = `800 ${Math.max(7, Math.round(sr * 1.05))}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(limitNum, sx, sySign + 0.5);
  }
}

function drawPitGaragesSlice(ctx, cam, s0, s1, side, fogArr) {
  const sgn = side < 0 ? -1 : 1;
  const f = s0.fog;

  // Architectural white pit-garage building behind pit lane (10.6m setback)
  const garD0 = sgn * (s0.halfW + 10.6);
  const garD1 = sgn * (s1.halfW + 10.6);
  const bayIdx = Math.abs(Math.floor(s0.s / 12)) % GARAGE_COLORS.length;
  const bayLocal = s0.s - Math.floor(s0.s / 12) * 12;
  slicePointCam(s0, garD0, 0, _q0);
  slicePointCam(s0, garD0, 6.75, _q1);
  slicePointCam(s1, garD1, 6.75, _q2);
  slicePointCam(s1, garD1, 0, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#e6e9ee', 0.96, fogArr, f));

  // Subtle architectural roof overhang lip
  slicePointCam(s0, garD0 - sgn * 0.55, 6.40, _q0);
  slicePointCam(s0, garD0 - sgn * 0.55, 6.78, _q1);
  slicePointCam(s1, garD1 - sgn * 0.55, 6.78, _q2);
  slicePointCam(s1, garD1 - sgn * 0.55, 6.40, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#f3f4f6', 0.98, fogArr, f));

  // Dark recessed open garage bay door with glowing interior ceiling strip
  if (bayLocal >= 1.0 && bayLocal <= 9.8) {
    slicePointCam(s0, garD0 - sgn * 0.08, 0, _q0);
    slicePointCam(s0, garD0 - sgn * 0.08, 3.35, _q1);
    slicePointCam(s1, garD1 - sgn * 0.08, 3.35, _q2);
    slicePointCam(s1, garD1 - sgn * 0.08, 0, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#13171e', 1.0, fogArr, f));
    slicePointCam(s0, garD0 - sgn * 0.09, 2.95, _q0);
    slicePointCam(s0, garD0 - sgn * 0.09, 3.24, _q1);
    slicePointCam(s1, garD1 - sgn * 0.09, 3.24, _q2);
    slicePointCam(s1, garD1 - sgn * 0.09, 2.95, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, rgbaStr(236, 244, 255, 0.74 * (1 - f * 0.65)));
  }

  // Crisp glowing team lightbox header signage + car number accent above each bay
  slicePointCam(s0, garD0 - sgn * 0.06, 3.48, _q0);
  slicePointCam(s0, garD0 - sgn * 0.06, 4.16, _q1);
  slicePointCam(s1, garD1 - sgn * 0.06, 4.16, _q2);
  slicePointCam(s1, garD1 - sgn * 0.06, 3.48, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex(GARAGE_COLORS[bayIdx], 0.96, fogArr, f * 0.72));
  if (bayLocal >= 2.1 && bayLocal <= 5.6 && s0.dist < 145) {
    slicePointCam(s0, garD0 - sgn * 0.08, 3.74, _q0);
    slicePointCam(s0, garD0 - sgn * 0.08, 3.92, _q1);
    slicePointCam(s1, garD1 - sgn * 0.08, 3.92, _q2);
    slicePointCam(s1, garD1 - sgn * 0.08, 3.74, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, rgbaStr(248, 250, 252, 0.86 * (1 - f * 0.7)));
  }

  // Colored sponsor fascia banner band across second level (muted gold / red / white!)
  const fasciaCol = (bayIdx % 3 === 0) ? '#c79a2b' : (bayIdx % 3 === 1 ? '#b91c1c' : '#e5e7eb');
  slicePointCam(s0, garD0 - sgn * 0.06, 4.24, _q0);
  slicePointCam(s0, garD0 - sgn * 0.06, 4.62, _q1);
  slicePointCam(s1, garD1 - sgn * 0.06, 4.62, _q2);
  slicePointCam(s1, garD1 - sgn * 0.06, 4.24, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex(fasciaCol, 0.90, fogArr, f * 0.82));

  // Overhanging smoked-glass Paddock Club suite above
  if (bayLocal >= 0.7 && bayLocal <= 10.3) {
    slicePointCam(s0, garD0 - sgn * 0.25, 4.72, _q0);
    slicePointCam(s0, garD0 - sgn * 0.25, 6.22, _q1);
    slicePointCam(s1, garD1 - sgn * 0.25, 6.22, _q2);
    slicePointCam(s1, garD1 - sgn * 0.25, 4.72, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#4f6478', 0.92, fogArr, f * 0.82));
    slicePointCam(s0, garD0 - sgn * 0.26, 5.45, _q0);
    slicePointCam(s0, garD0 - sgn * 0.26, 6.14, _q1);
    slicePointCam(s1, garD1 - sgn * 0.26, 6.14, _q2);
    slicePointCam(s1, garD1 - sgn * 0.26, 5.45, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, rgbaStr(194, 214, 232, 0.34 * (1 - f * 0.75)));
  }

  // Overhead steel pit-box gantry boom jutting over each garage bay box (+ pneumatic hoses!)
  if (bayLocal >= 5.0 && bayLocal <= 6.2 && s0.dist < 175) {
    const bOut0 = sgn * (s0.halfW + 6.55);
    const bOut1 = sgn * (s1.halfW + 6.55);
    slicePointCam(s0, bOut0, 3.35, _q0);
    slicePointCam(s0, garD0 - sgn * 0.08, 3.35, _q1);
    slicePointCam(s1, garD1 - sgn * 0.08, 3.55, _q2);
    slicePointCam(s1, bOut1, 3.55, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#1e242e', 0.95, fogArr, f * 0.8));
    slicePointCam(s0, bOut0, 3.30, _q0);
    slicePointCam(s0, garD0 - sgn * 0.08, 3.30, _q1);
    slicePointCam(s1, garD1 - sgn * 0.08, 3.36, _q2);
    slicePointCam(s1, bOut1, 3.36, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex(GARAGE_COLORS[bayIdx], 0.95, fogArr, f * 0.65));
    // Hanging coiled air hoses
    if (s0.dist < 110) {
      const ht = { x: 0, y: 0, z: 0 }, hb = { x: 0, y: 0, z: 0 };
      slicePointCam(s0, sgn * (s0.halfW + 7.7), 3.30, ht);
      slicePointCam(s0, sgn * (s0.halfW + 7.7), 1.65, hb);
      if (ht.z > Z_NEAR + 0.3) {
        ctx.strokeStyle = rgbaStr(22, 26, 32, 0.82 * (1 - f));
        ctx.lineWidth = clamp((cam.focal / ht.z) * 0.055, 0.8, 2.2);
        ctx.beginPath();
        ctx.moveTo(camToScreenX(cam, ht.x, ht.z), camToScreenY(cam, ht.y, ht.z));
        ctx.lineTo(camToScreenX(cam, hb.x, hb.z), camToScreenY(cam, hb.y, hb.z));
        ctx.stroke();
      }
    }
  }
}

function drawTunnelArchSlice(ctx, cam, s0, s1, fogArr) {
  const hw0 = s0.halfW + 1.1;
  const hw1 = s1.halfW + 1.1;
  const segs = 6;
  const concA = shadeHex('#2c2f34', 0.95, fogArr, s0.fog * 0.45);
  const concB = shadeHex('#24272b', 0.95, fogArr, s0.fog * 0.45);
  const band = (Math.floor(s0.s / 12) & 1) === 0 ? concA : concB;

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * PI;
    const a1 = ((i + 1) / segs) * PI;
    const x0a = -Math.cos(a0) * hw0;
    const y0a = 0.6 + Math.sin(a0) * 4.4;
    const x0b = -Math.cos(a1) * hw0;
    const y0b = 0.6 + Math.sin(a1) * 4.4;
    const x1a = -Math.cos(a0) * hw1;
    const y1a = 0.6 + Math.sin(a0) * 4.4;
    const x1b = -Math.cos(a1) * hw1;
    const y1b = 0.6 + Math.sin(a1) * 4.4;
    slicePointCam(s0, x0a, y0a, _q0);
    slicePointCam(s0, x0b, y0b, _q1);
    slicePointCam(s1, x1b, y1b, _q2);
    slicePointCam(s1, x1a, y1a, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, band);
  }

  // Warm recessed sodium ceiling lights every ~14m
  if (Math.floor(s0.s / 24) !== Math.floor(s1.s / 24)) {
    const lp = { x: 0, y: 0, z: 0 };
    slicePointCam(s0, 0, 4.65, lp);
    if (lp.z > Z_NEAR + 0.3) {
      const sx = camToScreenX(cam, lp.x, lp.z);
      const sy = camToScreenY(cam, lp.y, lp.z);
      const r = clamp((cam.focal / lp.z) * 1.15, 2, 34);
      ctx.fillStyle = 'rgba(255, 162, 56, 0.34)';
      ctx.beginPath(); ctx.arc(sx, sy, r, 0, TWO_PI); ctx.fill();
      ctx.fillStyle = 'rgba(255, 224, 150, 0.88)';
      ctx.beginPath(); ctx.arc(sx, sy, r * 0.44, 0, TWO_PI); ctx.fill();
    }
  }
}

function drawBarrierAndFence(ctx, cam, s0, s1, side, fogArr, isMonaco) {
  const sgn = side < 0 ? -1 : 1;
  const r0 = side < 0 ? s0.runoffL : s0.runoffR;
  const r1 = side < 0 ? s1.runoffL : s1.runoffR;
  const d0 = sgn * (s0.halfW + r0);
  const d1 = sgn * (s1.halfW + r1);
  const blockIdx = Math.floor(s0.s / 6.0);
  const highRisk = Math.abs(s0.curvature) > 0.008 || isMonaco;

  // Armco metallic double rail or TecPro red/white foam barrier blocks
  let col;
  if (highRisk) {
    col = (blockIdx & 1) === 0 ? shadeHex('#d4d8de', 0.92, fogArr, s0.fog) : shadeHex('#cc2222', 0.92, fogArr, s0.fog);
  } else {
    col = (blockIdx & 1) === 0 ? shadeHex('#9aa2ac', 0.92, fogArr, s0.fog) : shadeHex('#858d97', 0.92, fogArr, s0.fog);
  }

  // Main barrier wall face (1.05m tall)
  slicePointCam(s0, d0, 0, _q0);
  slicePointCam(s0, d0, 1.05, _q1);
  slicePointCam(s1, d1, 1.05, _q2);
  slicePointCam(s1, d1, 0, _q3);
  drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, col);

  // Subtle horizontal metallic Armco corrugation stripe
  if (!highRisk) {
    slicePointCam(s0, d0, 0.45, _q0);
    slicePointCam(s0, d0, 0.62, _q1);
    slicePointCam(s1, d1, 0.62, _q2);
    slicePointCam(s1, d1, 0.45, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, shadeHex('#5a626d', 0.85, fogArr, s0.fog));
  }

  // Catch-fence vertical steel posts & top rail (when fenced or Monaco street circuit)
  const hasFence = side < 0 ? s0.fenceL : s0.fenceR;
  if ((hasFence || isMonaco) && s0.dist < 220) {
    const postCol = shadeHex('#2f353d', 0.85, fogArr, s0.fog);
    // Top thin horizontal mesh rail
    slicePointCam(s0, d0, 3.05, _q0);
    slicePointCam(s0, d0, 3.22, _q1);
    slicePointCam(s1, d1, 3.22, _q2);
    slicePointCam(s1, d1, 3.05, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, postCol);

    if (Math.floor(s0.s / 12) !== Math.floor(s1.s / 12)) {
      slicePointCam(s0, d0, 1.05, _q0);
      slicePointCam(s0, d0, 3.35, _q1);
      slicePointCam(s0, d0, 3.35, _q2);
      slicePointCam(s0, d0, 1.05, _q3);
      // Use line stroke for crisp non-flickering post
      const pb = { x: 0, y: 0, z: 0 };
      const pt = { x: 0, y: 0, z: 0 };
      slicePointCam(s0, d0, 1.05, pb);
      slicePointCam(s0, d0, 3.35, pt);
      if (pb.z > Z_NEAR + 0.2) {
        const bx = camToScreenX(cam, pb.x, pb.z);
        const by = camToScreenY(cam, pb.y, pb.z);
        const tx = camToScreenX(cam, pt.x, pt.z);
        const ty = camToScreenY(cam, pt.y, pt.z);
        ctx.strokeStyle = postCol;
        ctx.lineWidth = clamp((cam.focal / pb.z) * 0.10, 0.9, 3.2);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(tx, ty);
        ctx.stroke();
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 3D Track Ribbon Renderer (Back-to-Front Slices)
// ---------------------------------------------------------------------------
function renderTrackSlices(ctx, cam, slices, count, preset, wetness, track, raceState, time, isMirror) {
  const wet = clamp(wetness || 0, 0, 1);
  const fogArr = _tmpFog;
  mixRGBArr(preset.groundA, preset.groundB, 0.0, _tmpGndA);
  mixRGBArr(preset.groundB, preset.groundB, 0.0, _tmpGndB);

  // Asphalt dry/wet blend
  const aspA = [
    lerp(preset.asphaltBase[0], preset.asphaltWet[0], wet),
    lerp(preset.asphaltBase[1], preset.asphaltWet[1], wet),
    lerp(preset.asphaltBase[2], preset.asphaltWet[2], wet),
  ];
  const aspB = [
    lerp(preset.asphaltAlt[0], preset.asphaltWet[0] + 3, wet),
    lerp(preset.asphaltAlt[1], preset.asphaltWet[1] + 3, wet),
    lerp(preset.asphaltAlt[2], preset.asphaltWet[2] + 3, wet),
  ];
  const grooveCol = [aspA[0] * 0.68, aspA[1] * 0.68, aspA[2] * 0.68];
  const wetSheenCol = [132 + preset.horizon[0] * 0.28, 144 + preset.horizon[1] * 0.28, 160 + preset.horizon[2] * 0.28];
  const runoffTarmac = [lerp(82, 48, wet), lerp(85, 52, wet), lerp(92, 58, wet)];
  const whiteLine = [232, 236, 240];

  const isMonaco = track && track.id === 'monaco';
  const trackLen = (track && track.length) || 5000;
  const rawPitSide = (track && (track.pitSide || (track.pitLane && track.pitLane.side))) || 'RIGHT';
  const pitSide = String(rawPitSide).toLowerCase() === 'left' ? -1 : 1;
  const aeroZones = (track && track.activeAeroZones) || [];
  let gantryDrawn = false;
  const camInPit = pitSide * cam.refD > ((slices[0] && slices[0].halfW) || 6) + 1.35;

  // Iterate far -> near (painter's algorithm)
  for (let i = count - 2; i >= 0; i--) {
    const s0 = slices[i];     // closer to camera
    const s1 = slices[i + 1]; // farther from camera
    if (s0.cZ < Z_NEAR && s1.cZ < Z_NEAR) continue;

    const band = Math.floor(s0.s / 12.0);
    const bandAlt = (band & 1) === 0;
    const f = s0.fog;
    const isPitZone = s0.isPitBox || s0.isPitEntry || s0.isPitExit;

    // 1. Extended Ground Plane / Grass / Urban Paving
    const gCol = fogRGB(preset.groundA, fogArr, clamp(f * 0.92, 0, 0.94));
    const gDark = [
      preset.groundA[0] * lerp(1, 0.62, wet),
      preset.groundA[1] * lerp(1, 0.62, wet),
      preset.groundA[2] * lerp(1, 0.62, wet),
    ];
    const groundFill = fogRGB(gDark, fogArr, f);
    const gSpan = 135;
    drawTrackStrip(ctx, cam, s0, s1, -gSpan, -s0.halfW - s0.runoffL, -gSpan, -s1.halfW - s1.runoffL, 0, 0, groundFill);
    drawTrackStrip(ctx, cam, s0, s1, s0.halfW + s0.runoffR, gSpan, s1.halfW + s1.runoffR, gSpan, 0, 0, groundFill);

    // 2. Runoff Aprons (skip pit-side runoff during pit zone — replaced by continuous pit tarmac apron!)
    if (!(isPitZone && pitSide < 0)) {
      drawRunoffStrip(ctx, cam, s0, s1, -1, preset, runoffTarmac, fogArr, bandAlt, wet, gCol);
    }
    if (!(isPitZone && pitSide > 0)) {
      drawRunoffStrip(ctx, cam, s0, s1, 1, preset, runoffTarmac, fogArr, bandAlt, wet, gCol);
    }

    // 3. Main Multi-Band Asphalt (darker inside Monaco tunnel!)
    const tunMult = s0.isTunnel ? 0.62 : 1.0;
    const baseAsp = aspA;
    const roadRGB = fogRGB([baseAsp[0] * tunMult, baseAsp[1] * tunMult, baseAsp[2] * tunMult], fogArr, f);
    drawTrackStrip(ctx, cam, s0, s1, -s0.halfW, s0.halfW, -s1.halfW, s1.halfW, 0, 0, roadRGB);

    // Continuous pit lane tarmac apron split into Fast Lane, colored blend band, and Inner Working Lane!
    if (isPitZone && !isMirror) {
      const ps = pitSide;
      const pFastIn0 = ps * (s0.halfW + 0.05);
      const pWorkIn0 = ps * (s0.halfW + 5.60);
      const pOut0 = ps * (s0.halfW + 10.60);
      const pFastIn1 = ps * (s1.halfW + 0.05);
      const pWorkIn1 = ps * (s1.halfW + 5.60);
      const pOut1 = ps * (s1.halfW + 10.60);
      const fastAsp = bandAlt ? [runoffTarmac[0] - 12, runoffTarmac[1] - 12, runoffTarmac[2] - 10] : [runoffTarmac[0] - 16, runoffTarmac[1] - 16, runoffTarmac[2] - 14];
      const workAsp = bandAlt ? [runoffTarmac[0] + 10, runoffTarmac[1] + 12, runoffTarmac[2] + 14] : [runoffTarmac[0] + 6, runoffTarmac[1] + 8, runoffTarmac[2] + 10];
      drawTrackStrip(ctx, cam, s0, s1, Math.min(pFastIn0, pWorkIn0), Math.max(pFastIn0, pWorkIn0), Math.min(pFastIn1, pWorkIn1), Math.max(pFastIn1, pWorkIn1), 0, 0, fogRGB(fastAsp, fogArr, f));
      drawTrackStrip(ctx, cam, s0, s1, Math.min(pWorkIn0, pOut0), Math.max(pWorkIn0, pOut0), Math.min(pWorkIn1, pOut1), Math.max(pWorkIn1, pOut1), 0, 0, fogRGB(workAsp, fogArr, f));

      const lineW = fogRGB([242, 245, 248], fogArr, f * 0.78);
      // Colored sponsor blend band separating Fast Lane from Inner Working Lane + crisp white borders!
      if (s0.dist < 195) {
        const bA0 = ps * (s0.halfW + 5.55);
        const bB0 = ps * (s0.halfW + 6.28);
        const bA1 = ps * (s1.halfW + 5.55);
        const bB1 = ps * (s1.halfW + 6.28);
        const blendHex = (track && (track.id === 'melbourne' || track.id === 'silverstone')) ? '#0e7490' : '#2563eb';
        drawTrackStrip(ctx, cam, s0, s1, Math.min(bA0, bB0), Math.max(bA0, bB0), Math.min(bA1, bB1), Math.max(bA1, bB1), 0.015, 0.015, shadeHex(blendHex, 0.88, fogArr, f * 0.8));
        drawTrackStrip(ctx, cam, s0, s1, bA0 - 0.10, bA0 + 0.10, bA1 - 0.10, bA1 + 0.10, 0.022, 0.022, lineW);
        drawTrackStrip(ctx, cam, s0, s1, bB0 - 0.09, bB0 + 0.09, bB1 - 0.09, bB1 + 0.09, 0.022, 0.022, lineW);
        if (!s0.isPitBox && bandAlt) {
          const blD0 = ps * (s0.halfW + 0.55);
          const blD1 = ps * (s1.halfW + 0.55);
          drawTrackStrip(ctx, cam, s0, s1, blD0 - 0.08, blD0 + 0.08, blD1 - 0.08, blD1 + 0.08, 0.02, 0.02, lineW);
        }
      }

      // Crisp yellow/white U-brackets, diagonal entry arrows & team pads in inner Working Lane!
      if (s0.isPitBox && s0.dist < 185) {
        const bayIdx = Math.floor(s0.s / 12);
        const localM = s0.s - bayIdx * 12;
        const boxCenter = ps * (s0.halfW + 8.30);
        const boxHW = 1.55;
        const bayAccent = shadeHex(GARAGE_COLORS[Math.abs(bayIdx) % GARAGE_COLORS.length], 0.96, fogArr, f * 0.72);
        const markY = fogRGB([246, 204, 48], fogArr, f * 0.76);
        const padCol = fogRGB([baseAsp[0] * 0.78, baseAsp[1] * 0.78, baseAsp[2] * 0.80], fogArr, f);

        if (localM >= 1.6 && localM <= 8.8) {
          drawTrackStrip(ctx, cam, s0, s1, boxCenter - boxHW, boxCenter + boxHW, boxCenter - boxHW, boxCenter + boxHW, 0.012, 0.012, padCol);
          drawTrackStrip(ctx, cam, s0, s1, boxCenter - boxHW, boxCenter - boxHW + 0.16, boxCenter - boxHW, boxCenter - boxHW + 0.16, 0.022, 0.022, markY);
          drawTrackStrip(ctx, cam, s0, s1, boxCenter + boxHW - 0.16, boxCenter + boxHW, boxCenter + boxHW - 0.16, boxCenter + boxHW, 0.022, 0.022, markY);
        }
        if (localM < 2.1 && (Math.floor(s0.s) & 1) === 0) {
          drawTrackStrip(ctx, cam, s0, s1, boxCenter - boxHW * 0.88, boxCenter + boxHW * 0.88, boxCenter - boxHW * 0.42, boxCenter + boxHW * 0.42, 0.025, 0.025, bayAccent);
        }
        if (localM >= 5.2 && localM <= 6.8) {
          drawTrackStrip(ctx, cam, s0, s1, boxCenter - boxHW + 0.20, boxCenter + boxHW - 0.20, boxCenter - boxHW + 0.20, boxCenter + boxHW - 0.20, 0.026, 0.026, localM > 6.1 ? bayAccent : lineW);
        }
      }
    }



    // Darkened Rubbered Racing Groove along racing line
    if (s0.dist < 280) {
      const gHalf = 2.05;
      const grCol = fogRGB(grooveCol, fogArr, f);
      drawTrackStrip(ctx, cam, s0, s1, s0.grooveD - gHalf, s0.grooveD + gHalf, s1.grooveD - gHalf, s1.grooveD + gHalf, 0.01, 0.01, grCol);
    }

    // Wet road sky specular sheen reflection bands
    if (wet > 0.14 && !isMirror && s0.dist < 185) {
      const sheenAlpha = clamp((wet - 0.12) * 0.24 * (1 - f), 0, 0.22);
      if (sheenAlpha > 0.02) {
        const sh = rgbaStr(wetSheenCol[0], wetSheenCol[1], wetSheenCol[2], sheenAlpha);
        const shimmer = Math.sin(s0.s * 0.12 + time * 1.4) * 0.4;
        drawTrackStrip(ctx, cam, s0, s1, -1.6 + shimmer, 1.6 + shimmer, -1.8 + shimmer, 1.8 + shimmer, 0.015, 0.015, sh);
        if (s0.isTunnel) {
          drawTrackStrip(ctx, cam, s0, s1, -0.7, 0.7, -0.7, 0.7, 0.02, 0.02, 'rgba(255,190,92,0.16)');
        }
      }
    }

    // Active Aero Zone subtle trackside paint highlight near edge lines
    if (s0.activeAeroZone && !isMirror && s0.dist < 185) {
      const zCol = s0.isOvertakeZone ? 'rgba(0, 230, 118, 0.55)' : 'rgba(244, 63, 142, 0.50)';
      if (bandAlt) {
        drawTrackStrip(ctx, cam, s0, s1, -s0.halfW - 0.45, -s0.halfW - 0.12, -s1.halfW - 0.45, -s1.halfW - 0.12, 0.02, 0.02, zCol);
        drawTrackStrip(ctx, cam, s0, s1, s0.halfW + 0.12, s0.halfW + 0.45, s1.halfW + 0.12, s1.halfW + 0.45, 0.02, 0.02, zCol);
      }
    }

    // Crisp White Track Edge Lines
    const wlCol = fogRGB(whiteLine, fogArr, f * 0.85);
    const lw = 0.24;
    drawTrackStrip(ctx, cam, s0, s1, -s0.halfW, -s0.halfW + lw, -s1.halfW, -s1.halfW + lw, 0.02, 0.02, wlCol);
    drawTrackStrip(ctx, cam, s0, s1, s0.halfW - lw, s0.halfW, s1.halfW - lw, s1.halfW, 0.02, 0.02, wlCol);

    // 4. Raised 3D Kerbs (alternating world-locked blocks!)
    const kBlock = Math.floor(s0.s / 3.0);
    if (s0.kerbWL > 0.05) {
      const kc = getKerbColor(preset, kBlock, -1, fogArr, f);
      drawTrackStrip(ctx, cam, s0, s1, -s0.halfW - s0.kerbWL, -s0.halfW, -s1.halfW - (s1.kerbWL || s0.kerbWL), -s1.halfW, 0.08, 0.02, kc);
    }
    if (s0.kerbWR > 0.05) {
      const kc = getKerbColor(preset, kBlock, 1, fogArr, f);
      drawTrackStrip(ctx, cam, s0, s1, s0.halfW, s0.halfW + s0.kerbWR, s1.halfW, s1.halfW + (s1.kerbWR || s0.kerbWR), 0.02, 0.08, kc);
    }

    // 5. Start/Finish Checkered Line (starting grid U-brackets drawn crisp via drawStartingGridBoxes!)
    const straddlesSF = !isMirror && ((s0.s > s1.s && s0.s > trackLen * 0.5) || (s0.s <= 0.1 && s1.s > 0.1));
    if (straddlesSF || (s0.s < 4.5 && s0.s >= 0)) {
      drawCheckeredLine(ctx, cam, s0, s1, fogArr, f);
    }

    // 6. Trackside Barriers & Catch-Fence Posts (open on pitSide during pit entry/box/exit!)
    if (!(isPitZone && pitSide < 0)) {
      drawBarrierAndFence(ctx, cam, s0, s1, -1, fogArr, isMonaco);
    }
    if (!(isPitZone && pitSide > 0)) {
      drawBarrierAndFence(ctx, cam, s0, s1, 1, fogArr, isMonaco);
    }

    // 7. Monaco Vaulted Tunnel Arch OR Exterior Scenery (Grandstands, Garages, Pit Wall, Trees/Villas)
    if (s0.isTunnel && !isMirror) {
      drawTunnelArchSlice(ctx, cam, s0, s1, fogArr);
    } else if (!isMirror && s0.dist < 640) {
      if (s0.isPitBox) {
        if (camInPit) {
          drawPitWallSlice(ctx, cam, s0, s1, pitSide, fogArr);
          drawPitGaragesSlice(ctx, cam, s0, s1, pitSide, fogArr);
        } else {
          drawPitGaragesSlice(ctx, cam, s0, s1, pitSide, fogArr);
          drawPitWallSlice(ctx, cam, s0, s1, pitSide, fogArr);
        }
        // Pit exit traffic light pod & speed limit sign right where the pit wall ends!
        if (!s1.isPitBox) {
          drawPitExitSign(ctx, cam, s0, pitSide, track && track.id, raceState, fogArr);
        }
      }
      if (s0.grandstandL && !(isPitZone && pitSide < 0)) {
        drawGrandstandSlice(ctx, cam, s0, s1, -1, fogArr);
      }
      if (s0.grandstandR && !(isPitZone && pitSide > 0)) {
        drawGrandstandSlice(ctx, cam, s0, s1, 1, fogArr);
      }

      // Trees / Riviera Villas on world-locked intervals
      const propBucket0 = Math.floor(s0.s / 24);
      const propBucket1 = Math.floor(s1.s / 24);
      if (propBucket0 !== propBucket1 || (i === 0 && propBucket0 >= 0)) {
        const seed = hashInt(propBucket0 * 31 + ((track && track.scenerySeed) || 17));
        if (s0.treesL && !(isPitZone && pitSide < 0) && !s0.grandstandL) {
          const dTree = -(s0.halfW + s0.runoffL + 4.5 + (seed % 7) * 1.8);
          drawTreeProp(ctx, cam, s0.x + s0.nx * dTree, s0.y, s0.z + s0.nz * dTree, preset.treeType, seed, f, fogArr, 0.9 + (seed % 4) * 0.14);
        }
        if (s0.treesR && !(isPitZone && pitSide > 0) && !s0.grandstandR) {
          const dTree = s0.halfW + s0.runoffR + 4.5 + ((seed >>> 4) % 7) * 1.8;
          drawTreeProp(ctx, cam, s0.x + s0.nx * dTree, s0.y, s0.z + s0.nz * dTree, preset.treeType, seed + 5, f, fogArr, 0.9 + ((seed >>> 2) % 4) * 0.14);
        }
      }

      // Yas Marina glowing twilight floodlight masts lining both sides of track
      if (preset.hasFloodlights && Math.floor(s0.s / 48) !== Math.floor(s1.s / 48)) {
        drawFloodlightMast(ctx, cam, s0, -1, fogArr);
        drawFloodlightMast(ctx, cam, s0, 1, fogArr);
      }

      // Active Aero Zone trackside vertical LED markers
      if (s0.activeAeroZone && Math.floor(s0.s / 48) !== Math.floor(s1.s / 48)) {
        drawAeroMarker(ctx, cam, s0, s0.isOvertakeZone, fogArr);
      }

      // Distance Braking Boards (150, 100, 50)
      if (s0.brakingBoard > 0) {
        // Place on outer side opposite upcoming turn direction
        const lookIdx = Math.min(count - 1, i + 4);
        const turnSign = slices[lookIdx].curvature >= 0 ? -1 : 1;
        drawBrakingBoard(ctx, cam, s0, turnSign, s0.brakingBoard, fogArr);
      }
    }

    // 8. Start/Finish Overhead Gantry (straddle-safe from ANY distance up to 465m!)
    if (!isMirror && !gantryDrawn && straddlesSF && s0.dist > 1.2) {
      drawStartGantry(ctx, cam, s1.s < (trackLen - s0.s) ? s1 : s0, raceState, fogArr);
      gantryDrawn = true;
    } else if (!isMirror && aeroZones.length > 0 && s0.dist > 2.5 && s0.dist < 280) {
      for (let z = 0; z < aeroZones.length; z++) {
        const az = aeroZones[z];
        const st = az.startS;
        const hitsStart = (s0.s <= st && s1.s > st) || (s0.s > s1.s && (st >= s0.s || st < s1.s));
        if (hitsStart) {
          drawAeroGantry(ctx, cam, s0, Boolean(az.isAccelZone), fogArr);
          break;
        }
      }
    }
  }
}

function drawRunoffStrip(ctx, cam, s0, s1, side, preset, runoffTarmac, fogArr, bandAlt, wet, gCol) {
  const sgn = side < 0 ? -1 : 1;
  const r0 = side < 0 ? s0.runoffL : s0.runoffR;
  const r1 = side < 0 ? s1.runoffL : s1.runoffR;
  const surf = String(side < 0 ? s0.surfaceL : s0.surfaceR).toUpperCase();
  const isGravel = surf.includes('GRAVEL');
  let col;
  if (isGravel) {
    const gr = bandAlt ? preset.gravelA : preset.gravelB;
    col = fogRGB([gr[0] * lerp(1, 0.72, wet), gr[1] * lerp(1, 0.72, wet), gr[2] * lerp(1, 0.72, wet)], fogArr, s0.fog);
  } else if (surf.includes('RUNOFF') || surf.includes('TARMAC') || surf.includes('ASPHALT')) {
    const tint = bandAlt ? runoffTarmac : [runoffTarmac[0] + 6, runoffTarmac[1] + 7, runoffTarmac[2] + 9];
    col = fogRGB(tint, fogArr, s0.fog);
  } else {
    col = gCol;
  }
  const dIn0 = sgn * s0.halfW;
  const dOut0 = sgn * (s0.halfW + r0);
  const dIn1 = sgn * s1.halfW;
  const dOut1 = sgn * (s1.halfW + r1);
  if (side < 0) drawTrackStrip(ctx, cam, s0, s1, dOut0, dIn0, dOut1, dIn1, 0, 0, col);
  else drawTrackStrip(ctx, cam, s0, s1, dIn0, dOut0, dIn1, dOut1, 0, 0, col);

  // Rich gravel-trap visual detail: raked longitudinal furrows & speckled pebble-grain chips!
  if (isGravel && !cam.isMirror && s0.dist < 130 && r0 > 1.2) {
    const gr = bandAlt ? preset.gravelB : preset.gravelA;
    const rakeCol = fogRGB([gr[0] * 0.78 * lerp(1, 0.72, wet), gr[1] * 0.76 * lerp(1, 0.72, wet), gr[2] * 0.72 * lerp(1, 0.72, wet)], fogArr, s0.fog);
    for (let k = 1; k <= 2; k++) {
      const f0 = k / 3;
      const gD0 = lerp(dIn0, dOut0, f0);
      const gD1 = lerp(dIn1, dOut1, f0);
      drawTrackStrip(ctx, cam, s0, s1, gD0 - 0.14, gD0 + 0.14, gD1 - 0.14, gD1 + 0.14, 0.012, 0.012, rakeCol);
    }
    // World-locked speckled stone/pebble flecks in near-to-mid field
    if (s0.dist < 85) {
      const seedBase = hashInt(Math.floor(s0.s / 6.0) * 37 + (side > 0 ? 11 : 5));
      const pLight = fogRGB([Math.min(255, gr[0] * 1.18), Math.min(255, gr[1] * 1.16), Math.min(255, gr[2] * 1.12)], fogArr, s0.fog);
      const pDark = fogRGB([gr[0] * 0.58, gr[1] * 0.55, gr[2] * 0.50], fogArr, s0.fog);
      for (let p = 0; p < 3; p++) {
        const h = hashInt(seedBase + p * 17);
        const lat = 0.12 + ((h & 0xff) / 255) * 0.78;
        const pD = lerp(dIn0, dOut0, lat);
        slicePointCam(s0, pD, 0.02, _q0);
        if (_q0.z < Z_NEAR + 0.2) continue;
        const sx = camToScreenX(cam, _q0.x, _q0.z);
        const sy = camToScreenY(cam, _q0.y, _q0.z);
        const sz = clamp((cam.focal / _q0.z) * (0.09 + ((h >>> 8) & 3) * 0.04), 1.2, 4.8);
        ctx.fillStyle = (p & 1) === 0 ? pDark : pLight;
        ctx.fillRect(sx - sz * 0.5, sy - sz * 0.4, sz, sz * 0.7);
      }
    }
  }
}

function getKerbColor(preset, blockIdx, side, fogArr, fogAmt) {
  if (preset.isSilverstoneKerb) {
    // Silverstone blue/white alternating + occasional crisp yellow/black apex accent
    const m = ((blockIdx % 4) + 4) % 4;
    if (side < 0) {
      return shadeHex(m % 2 === 0 ? preset.kerbA : preset.kerbB, 0.96, fogArr, fogAmt);
    }
    return shadeHex(m === 0 ? preset.kerbAlt : (m === 2 ? preset.kerbBlack : preset.kerbB), 0.96, fogArr, fogAmt);
  }
  return shadeHex((blockIdx & 1) === 0 ? preset.kerbA : preset.kerbB, 0.96, fogArr, fogAmt);
}

function drawCheckeredLine(ctx, cam, s0, s1, fogArr, fogAmt) {
  const cols = 12;
  const w0 = (s0.halfW * 2) / cols;
  const w1 = (s1.halfW * 2) / cols;
  const wCol = shadeHex('#f8fafc', 1.0, fogArr, fogAmt * 0.68);
  const bCol = shadeHex('#14161a', 1.0, fogArr, fogAmt * 0.68);
  // Crisp 2-row FIA checkered band (row 0 closer half, row 1 farther half)
  for (let c = 0; c < cols; c++) {
    const isEven = (c & 1) === 0;
    const x0a = -s0.halfW + c * w0;
    const x0b = x0a + w0;
    const x1a = -s1.halfW + c * w1;
    const x1b = x1a + w1;
    const xm0a = (x0a + x1a) * 0.5;
    const xm0b = (x0b + x1b) * 0.5;
    // Row 0
    slicePointCam(s0, x0a, 0.03, _q0);
    slicePointCam(s0, x0b, 0.03, _q1);
    const mX = (s0.cX + s1.cX) * 0.5;
    const mY = (s0.cY + s1.cY) * 0.5;
    const mZ = (s0.cZ + s1.cZ) * 0.5;
    const rX = (s0.rCamX + s1.rCamX) * 0.5;
    const rY = (s0.rCamY + s1.rCamY) * 0.5;
    const rZ = (s0.rCamZ + s1.rCamZ) * 0.5;
    const uX = (s0.uCamX + s1.uCamX) * 0.5;
    const uY = (s0.uCamY + s1.uCamY) * 0.5;
    const uZ = (s0.uCamZ + s1.uCamZ) * 0.5;
    _q2.x = mX + rX * xm0b + uX * 0.03; _q2.y = mY + rY * xm0b + uY * 0.03; _q2.z = mZ + rZ * xm0b + uZ * 0.03;
    _q3.x = mX + rX * xm0a + uX * 0.03; _q3.y = mY + rY * xm0a + uY * 0.03; _q3.z = mZ + rZ * xm0a + uZ * 0.03;
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, isEven ? wCol : bCol);
    // Row 1 (inverted checkerboard)
    _q0.x = _q3.x; _q0.y = _q3.y; _q0.z = _q3.z;
    _q1.x = _q2.x; _q1.y = _q2.y; _q1.z = _q2.z;
    slicePointCam(s1, x1b, 0.03, _q2);
    slicePointCam(s1, x1a, 0.03, _q3);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, isEven ? bCol : wCol);
  }
}

// Pre-allocated scratch slices for crisp exact FIA starting grid U-brackets (matches rules.js!)
const _gridS0 = makeSlice();
const _gridS1 = makeSlice();
const _gridTmpSample = makeEmptySample();

function drawStartingGridBoxes(ctx, cam, track, fogArr, fogDensity) {
  if (!track || !track.length) return;
  const trackLen = track.length;
  const slotSpacing = (Number.isFinite(track.startGridSpacing) && track.startGridSpacing > 0)
    ? track.startGridSpacing
    : 8.0;
  const s0 = cam.refS;

  for (let slotIdx = 21; slotIdx >= 0; slotIdx--) {
    const distBehind = 8.0 + slotIdx * slotSpacing;
    const slotS = wrapS(trackLen - distBehind, trackLen);
    let ds = slotS - s0;
    if (ds > trackLen * 0.5) ds -= trackLen;
    else if (ds < -trackLen * 0.5) ds += trackLen;
    if (ds < -10 || ds > 195) continue;

    populateSlice(_gridS0, cam, track, slotS - 1.85, ds - 1.85, fogDensity, _gridTmpSample);
    populateSlice(_gridS1, cam, track, slotS + 2.25, ds + 2.25, fogDensity, _gridTmpSample);
    if (_gridS0.cZ < Z_NEAR && _gridS1.cZ < Z_NEAR) continue;

    const rawD = slotIdx % 2 === 0 ? -2.4 : 2.4;
    const maxSafeD = Math.max(1.8, _gridS0.halfW - 1.3);
    const gd = clamp(rawD, -maxSafeD, maxSafeD);
    const gCol = fogRGB([244, 246, 249], fogArr, clamp(_gridS1.fog * 0.85, 0, 0.9));

    // Symmetric left & right white FIA U-bracket side arms flanking the car
    const armHW = 1.12;
    const armT = 0.16;
    drawTrackStrip(ctx, cam, _gridS0, _gridS1, gd - armHW, gd - armHW + armT, gd - armHW, gd - armHW + armT, 0.025, 0.025, gCol);
    drawTrackStrip(ctx, cam, _gridS0, _gridS1, gd + armHW - armT, gd + armHW, gd + armHW - armT, gd + armHW, 0.025, 0.025, gCol);

    // Crisp front wheel stop bar across the bracket tip
    populateSlice(_gridS0, cam, track, slotS + 1.98, ds + 1.98, fogDensity, _gridTmpSample);
    drawTrackStrip(ctx, cam, _gridS0, _gridS1, gd - armHW, gd + armHW, gd - armHW, gd + armHW, 0.026, 0.026, gCol);
  }
}

// ---------------------------------------------------------------------------
// Articulated 3D F1 Car Renderer (All 11 2026 Liveries + Active Aero + ERS Lights)
// ---------------------------------------------------------------------------
function getLivery(team) {
  const p = (team && team.primary) || '#94a3b8';
  const s = (team && team.secondary) || '#18181b';
  const a = (team && team.accent) || '#38bdf8';
  const w = (team && team.wing) || '#111827';
  const pat = (team && team.liveryPattern) || 'stripe_mono';
  switch (pat) {
    case 'silver_chevron':
      return { body: p, lower: s, stripe: a, wingMain: w, wingFlap: p, nose: p, endplate: a, trim: a, fin: s };
    case 'stripe_mono':
      return { body: p, lower: '#16161a', stripe: a, wingMain: w, wingFlap: w, nose: p, endplate: w, trim: a, fin: s };
    case 'racing_bull':
      return { body: p, lower: '#0b1021', stripe: s, wingMain: w, wingFlap: p, nose: p, endplate: a, trim: a, fin: s };
    case 'papaya_wedge':
      return { body: p, lower: s, stripe: a, wingMain: w, wingFlap: s, nose: p, endplate: p, trim: a, fin: s };
    case 'white_cobalt':
      return { body: p, lower: s, stripe: a, wingMain: w, wingFlap: s, nose: p, endplate: a, trim: s, fin: s };
    case 'alpine_pink':
      return { body: p, lower: s, stripe: a, wingMain: w, wingFlap: a, nose: p, endplate: a, trim: a, fin: p };
    case 'haas_split':
      return { body: p, lower: s, stripe: a, wingMain: w, wingFlap: p, nose: p, endplate: a, trim: a, fin: s };
    case 'audi_blade':
      return { body: p, lower: s, stripe: a, wingMain: w, wingFlap: a, nose: p, endplate: a, trim: a, fin: s };
    case 'williams_flow':
      return { body: p, lower: s, stripe: a, wingMain: w, wingFlap: p, nose: p, endplate: a, trim: a, fin: s };
    case 'aston_wing':
      return { body: p, lower: s, stripe: a, wingMain: w, wingFlap: p, nose: p, endplate: a, trim: a, fin: p };
    case 'cadillac_duo':
      return { body: p, lower: s, stripe: a, wingMain: w, wingFlap: s, nose: s, endplate: a, trim: a, fin: s };
    default:
      return { body: p, lower: s, stripe: a, wingMain: w, wingFlap: p, nose: p, endplate: a, trim: a, fin: s };
  }
}

function getRearLightInfo(car, wetness, time) {
  let mode = car.rearLightMode || 'OFF';
  if (mode === 'OFF') {
    if (car.lowPowerStart) mode = 'LOW_START';
    else if (car.superClipping) mode = 'SUPERCLIP';
    else if (car.brakingRegen || car.liftRegen || (car.mgukKW !== undefined && car.mgukKW < -20)) mode = 'HARVEST';
    else if (wetness > 0.25) mode = 'WET';
  }
  if (mode === 'LOW_START') {
    const on = Math.sin(time * 28) > 0;
    return { active: on, color: '#ff9d00', glow: 'rgba(255,155,0,0.65)', mode };
  }
  if (mode === 'SUPERCLIP') {
    const on = Math.sin(time * 32) > -0.15;
    return { active: on, color: '#ff3b14', glow: 'rgba(255,52,18,0.72)', mode };
  }
  if (mode === 'HARVEST') {
    const on = Math.sin(time * 18) > 0.0;
    return { active: on, color: '#ff1212', glow: 'rgba(255,18,18,0.68)', mode };
  }
  if (mode === 'WET') {
    const on = Math.sin(time * 10) > -0.4;
    return { active: on, color: '#ff0808', glow: 'rgba(255,0,0,0.58)', mode };
  }
  return { active: false, color: '#3b0c0c', glow: null, mode: 'OFF' };
}

function isSecondDriver(car) {
  const drivers = car && car.team && car.team.drivers;
  if (!drivers || drivers.length < 2 || !car.driver) return false;
  return drivers[1].code === car.driver.code || drivers[1].number === car.driver.number;
}

// Car local -> camera space projector builder
const _carProj = {
  ox: 0, oy: 0, oz: 0,
  rx: 1, ry: 0, rz: 0,
  ux: 0, uy: 1, uz: 0,
  fx: 0, fy: 0, fz: 1,
};

function setupCarProjector(cam, track, car, tmpS) {
  const s = car.s || 0;
  const d = car.d || 0;
  const yawErr = car.yawErr || 0;
  sampleTrackInto(track, s, tmpS);

  const bank = tmpS.banking || 0;
  const slope = Math.atan(clamp(tmpS.slope || 0, -0.35, 0.35));
  const wx = tmpS.x + tmpS.nx * d;
  const wz = tmpS.z + tmpS.nz * d;
  const wy = tmpS.y - Math.sin(bank) * d;

  // World car axes
  const cosY = Math.cos(yawErr);
  const sinY = Math.sin(yawErr);
  const cFX = tmpS.dx * cosY + tmpS.nx * sinY;
  const cFZ = tmpS.dz * cosY + tmpS.nz * sinY;
  const cFY = Math.sin(slope) + clamp(car.pitch || 0, -0.06, 0.06);

  const cRX = -tmpS.dx * sinY + tmpS.nx * cosY;
  const cRZ = -tmpS.dz * sinY + tmpS.nz * cosY;
  const cRY = -Math.sin(bank + clamp(car.roll || 0, -0.06, 0.06));

  const cUX = 0;
  const cUY = 1;
  const cUZ = 0;

  // Origin in camera space
  const dx = wx - cam.camX;
  const dy = wy - cam.camY;
  const dz = wz - cam.camZ;
  const hx = dx * cam.rX + dz * cam.rZ;
  const hz = dx * cam.fX + dz * cam.fZ;
  const cy0 = dy * cam.cosP - hz * cam.sinP;
  _carProj.oz = dy * cam.sinP + hz * cam.cosP;
  _carProj.ox = hx * cam.cosR - cy0 * cam.sinR;
  _carProj.oy = hx * cam.sinR + cy0 * cam.cosR;

  // Axis vectors in camera space
  const mapVec = (vx, vy, vz, prefix) => {
    const vhX = vx * cam.rX + vz * cam.rZ;
    const vhZ = vx * cam.fX + vz * cam.fZ;
    const vcy0 = vy * cam.cosP - vhZ * cam.sinP;
    _carProj[prefix + 'z'] = vy * cam.sinP + vhZ * cam.cosP;
    _carProj[prefix + 'x'] = vhX * cam.cosR - vcy0 * cam.sinR;
    _carProj[prefix + 'y'] = vhX * cam.sinR + vcy0 * cam.cosR;
  };
  mapVec(cRX, cRY, cRZ, 'r');
  mapVec(cUX, cUY, cUZ, 'u');
  mapVec(cFX, cFY, cFZ, 'f');

  // Relative viewing direction dot carForward (< 0 means camera sees REAR of car!)
  const toCamDotF = (cam.camX - wx) * cFX + (cam.camZ - wz) * cFZ;
  return { cz: _carProj.oz, cx: _carProj.ox, cy: _carProj.oy, fromRear: toCamDotF < 0, dist: Math.hypot(dx, dy, dz) };
}

const _carPtA = { x: 0, y: 0, z: 0 };
const _carPtB = { x: 0, y: 0, z: 0 };
const _carPtC = { x: 0, y: 0, z: 0 };
const _carPtD = { x: 0, y: 0, z: 0 };
let _carZNear = Z_NEAR;

function carPt(cam, lx, ly, lz, out) {
  const cz = Math.max(_carZNear, _carProj.oz + _carProj.rz * lx + _carProj.uz * ly + _carProj.fz * lz);
  const cx = _carProj.ox + _carProj.rx * lx + _carProj.ux * ly + _carProj.fx * lz;
  const cy = _carProj.oy + _carProj.ry * lx + _carProj.uy * ly + _carProj.fy * lz;
  out.x = cam.cxCenter + (cx * cam.focal) / cz;
  out.y = cam.horizonY - (cy * cam.focal) / cz;
  out.z = cz;
  return out;
}

function drawCarLine(ctx, cam, x0, y0, z0, x1, y1, z1) {
  carPt(cam, x0, y0, z0, _carPtA);
  carPt(cam, x1, y1, z1, _carPtB);
  if (!Number.isFinite(_carPtA.x) || !Number.isFinite(_carPtB.x)) return;
  ctx.beginPath();
  ctx.moveTo(_carPtA.x, _carPtA.y);
  ctx.lineTo(_carPtB.x, _carPtB.y);
  ctx.stroke();
}

function drawCarQuad(ctx, cam, x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, fill, stroke, lw) {
  carPt(cam, x0, y0, z0, _carPtA);
  carPt(cam, x1, y1, z1, _carPtB);
  carPt(cam, x2, y2, z2, _carPtC);
  carPt(cam, x3, y3, z3, _carPtD);
  if (!Number.isFinite(_carPtA.x) || !Number.isFinite(_carPtB.x) ||
      !Number.isFinite(_carPtC.x) || !Number.isFinite(_carPtD.x)) return;
  ctx.beginPath();
  ctx.moveTo(_carPtA.x, _carPtA.y);
  ctx.lineTo(_carPtB.x, _carPtB.y);
  ctx.lineTo(_carPtC.x, _carPtC.y);
  ctx.lineTo(_carPtD.x, _carPtD.y);
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
}

function drawCarPoly(ctx, cam, coords, fill, stroke, lw) {
  ctx.beginPath();
  for (let i = 0; i < coords.length; i++) {
    carPt(cam, coords[i][0], coords[i][1], coords[i][2], _carPtA);
    if (!Number.isFinite(_carPtA.x) || !Number.isFinite(_carPtA.y)) return;
    if (i === 0) ctx.moveTo(_carPtA.x, _carPtA.y);
    else ctx.lineTo(_carPtA.x, _carPtA.y);
  }
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
}

function drawWheel3D(ctx, cam, side, lxCenter, lzCenter, halfW, radius, compoundId, compoundRing, frontCaliperGlow, fogArr, fogAmt, isFront) {
  const sgn = side < 0 ? -1 : 1;
  const pOut = _carPtA;
  const pIn = _carPtB;
  const pTop = _carPtC;
  const pBot = _carPtD;
  carPt(cam, lxCenter + sgn * halfW, radius, lzCenter, pOut);
  carPt(cam, lxCenter - sgn * halfW, radius, lzCenter, pIn);
  carPt(cam, lxCenter, radius * 2.0, lzCenter, pTop);
  carPt(cam, lxCenter, 0.0, lzCenter, pBot);

  const cX = _carProj.ox + _carProj.rx * lxCenter + _carProj.ux * radius + _carProj.fx * lzCenter;
  const cY = _carProj.oy + _carProj.ry * lxCenter + _carProj.uy * radius + _carProj.fy * lzCenter;
  const cZ = Math.max(_carZNear, _carProj.oz + _carProj.rz * lxCenter + _carProj.uz * radius + _carProj.fz * lzCenter);
  const sc = cam.focal / cZ;
  const cx = cam.cxCenter + (cX * cam.focal) / cZ;
  const cy = cam.horizonY - (cY * cam.focal) / cZ;
  const rPx = Math.max(1.8, Math.max(radius * sc, Math.abs(pBot.y - pTop.y) * 0.5));

  // How directly the camera views the wheel's outer sidewall (0 = pure tread, 1 = pure side profile)
  const distW = Math.hypot(cX, cY, cZ) || 1;
  const dotSide = sgn * (-(cX * _carProj.rx + cY * _carProj.ry + cZ * _carProj.rz)) / distW;
  const sideVis = clamp(dotSide, 0, 1);

  const faceRx = Math.max(0.8, rPx * sideVis * 0.96);
  const xMin = Math.min(pOut.x, pIn.x);
  const xMax = Math.max(pOut.x, pIn.x);
  const barrelW = Math.max(2.0, (xMax - xMin));
  const tyreDark = shadeHex('#0d0f13', 1.0, fogArr, fogAmt);
  const tyreMain = shadeHex('#12151a', 1.0, fogArr, fogAmt);
  const tyreCrown = shadeHex('#242933', 1.0, fogArr, fogAmt);
  const tyreHi = shadeHex('#313744', 1.0, fogArr, fogAmt);

  // 1. Tight contact patch shadow under rubber
  ctx.fillStyle = rgbaStr(4, 6, 9, 0.52 * (1 - fogAmt * 0.7));
  drawEllipseFill(ctx, cx, pBot.y + Math.max(0.5, 0.015 * sc), barrelW * 0.62 + faceRx * 0.7, Math.max(1.2, 0.065 * sc));

  // 2. Rounded pneumatic tyre barrel (inner endcap + curved tread body + outer endcap)
  ctx.fillStyle = tyreMain;
  drawEllipseFill(ctx, pIn.x, pIn.y, Math.max(1.0, faceRx * 0.85), rPx * 0.98);
  const barrelLeft = xMin - (sideVis < 0.25 ? faceRx * 0.45 : 0);
  const barrelTotalW = barrelW + (sideVis < 0.25 ? faceRx * 0.90 : 0);
  const shldR = Math.min(rPx * 0.28, barrelTotalW * 0.36);
  roundRectPath(ctx, barrelLeft, cy - rPx, barrelTotalW, rPx * 2.0, shldR);
  ctx.fill();

  // Lower ground-bounce shade on bottom third of slick rubber
  ctx.fillStyle = tyreDark;
  roundRectPath(ctx, barrelLeft + 0.5, cy + rPx * 0.24, Math.max(1, barrelTotalW - 1), rPx * 0.76, shldR * 0.8);
  ctx.fill();

  // Subtle curved matte rubber tread sheen along upper crown (NOT a bright grey slab!)
  if (rPx > 4) {
    ctx.fillStyle = tyreCrown;
    drawEllipseFill(ctx, cx, cy - rPx * 0.46, Math.max(1.2, barrelTotalW * 0.38), rPx * 0.34);
    ctx.fillStyle = tyreHi;
    drawEllipseFill(ctx, cx, cy - rPx * 0.62, Math.max(0.8, barrelTotalW * 0.26), rPx * 0.14);
  }

  // Wet/Inter tread grooves across barrel
  if ((compoundId === 'INTER' || compoundId === 'WET') && barrelTotalW > 8 && rPx > 6) {
    ctx.strokeStyle = shadeHex('#08090c', 1.0, fogArr, fogAmt * 0.8);
    ctx.lineWidth = Math.max(0.7, 0.018 * sc);
    for (let g = -1; g <= 1; g++) {
      const gx = cx + g * barrelTotalW * 0.22;
      ctx.beginPath();
      ctx.moveTo(gx, cy - rPx * 0.92);
      ctx.lineTo(gx, cy + rPx * 0.90);
      ctx.stroke();
    }
  }

  // Tiny subtle inner caliper ember ONLY on FRONT wheels under heavy high-speed braking!
  if (isFront && frontCaliperGlow > 0.08 && rPx > 7 && sideVis < 0.75) {
    const embR = Math.max(1.2, rPx * 0.13);
    const ex = lerp(pIn.x, cx, 0.28);
    const ey = pIn.y + rPx * 0.06;
    ctx.fillStyle = rgbaStr(255, 92, 24, frontCaliperGlow * 0.52);
    ctx.beginPath(); ctx.arc(ex, ey, embR, 0, TWO_PI); ctx.fill();
    ctx.fillStyle = rgbaStr(255, 198, 96, frontCaliperGlow * 0.72);
    ctx.beginPath(); ctx.arc(ex, ey, embR * 0.48, 0, TWO_PI); ctx.fill();
  }

  // 3. Outer tyre sidewall, dark recessed 18" aero wheel cover, silver lock nut & thin Pirelli ring
  if (rPx > 4.2) {
    const outSideRx = Math.max(1.2, faceRx);
    ctx.fillStyle = shadeHex('#101216', 1.0, fogArr, fogAmt * 0.9);
    drawEllipseFill(ctx, pOut.x, pOut.y, outSideRx, rPx * 0.98);

    // Crisp thin Pirelli compound sidewall stripe (0.036-0.040m — subtle sliver when viewed dead-rear!)
    if (compoundRing && (sideVis > 0.07 || rPx > 14)) {
      const ringLw = clamp((isFront ? 0.036 : 0.040) * sc, 0.75, 2.8);
      ctx.strokeStyle = shadeHex(compoundRing, 0.96, fogArr, fogAmt * 0.65);
      ctx.lineWidth = ringLw;
      drawEllipseStroke(ctx, pOut.x, pOut.y, outSideRx * 0.81, rPx * 0.81);
    }

    // Recessed dark carbon 18" aero wheel cover disc (when angled enough to see inside rim)
    if (sideVis > 0.16 && rPx > 7.5) {
      ctx.fillStyle = shadeHex('#1a1d24', 1.0, fogArr, fogAmt * 0.85);
      drawEllipseFill(ctx, pOut.x, pOut.y, outSideRx * 0.58, rPx * 0.58);
      ctx.strokeStyle = shadeHex('#2a2f3a', 0.95, fogArr, fogAmt * 0.8);
      ctx.lineWidth = Math.max(0.6, 0.018 * sc);
      drawEllipseStroke(ctx, pOut.x, pOut.y, outSideRx * 0.58, rPx * 0.58);
      // Tiny silver center lock nut
      const nutR = clamp(0.068 * sc, 0.9, 3.2);
      ctx.fillStyle = shadeHex('#cbd5e1', 0.95, fogArr, fogAmt * 0.75);
      drawEllipseFill(ctx, pOut.x, pOut.y, Math.max(0.7, nutR * Math.max(0.35, sideVis)), nutR);
    }
  }
}

function drawEllipseFill(ctx, cx, cy, rx, ry) {
  if (rx <= 0.1 || ry <= 0.1) return;
  if (typeof ctx.ellipse === 'function') {
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, TWO_PI);
    ctx.fill();
  } else {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, TWO_PI);
    ctx.restore();
    ctx.fill();
  }
}

function drawEllipseStroke(ctx, cx, cy, rx, ry) {
  if (rx <= 0.1 || ry <= 0.1) return;
  if (typeof ctx.ellipse === 'function') {
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, TWO_PI);
    ctx.stroke();
  } else {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx, ry);
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, TWO_PI);
    ctx.restore();
    ctx.stroke();
  }
}

function roundRectPath(ctx, x, y, w, h, r) {
  const cr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + w - cr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + cr);
  ctx.lineTo(x + w, y + h - cr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - cr, y + h);
  ctx.lineTo(x + cr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - cr);
  ctx.lineTo(x, y + cr);
  ctx.quadraticCurveTo(x, y, x + cr, y);
  ctx.closePath();
}

function drawCar3D(ctx, cam, car, info, fogArr, fogDensity, wetness, time, isMirror, isPlayerTCam) {
  const liv = getLivery(car.team);
  const f = isPlayerTCam ? 0 : clamp(1 - Math.exp(-info.cz * fogDensity), 0, 0.88);
  const compId = car.tyreCompound || 'MEDIUM';
  const compoundDef = TYRE_COMPOUNDS[compId] || TYRE_COMPOUNDS.MEDIUM;
  const ringCol = compoundDef.ringColor || '#ffd400';
  const aeroOpen = clamp(car.aeroOpen || 0, 0, 1);
  // Subtle caliper ember ONLY on front axle under heavy braking above 20 m/s (NEVER on rear tyres!)
  const frontCaliperGlow = ((car.speed || 0) > 20 && (car.brake || 0) > 0.6)
    ? clamp((car.brake - 0.55) * 1.4, 0, 0.75)
    : 0;
  const rearLight = getRearLightInfo(car, wetness, time);
  const effZ = Math.max(isPlayerTCam ? 1.5 : Z_NEAR, info.cz);
  const sc = cam.focal / effZ;
  const prevZNear = _carZNear;
  _carZNear = isPlayerTCam ? 0.24 : Z_NEAR;

  // Exact 2026 FIA Dimensions
  const LZ_F = 1.68;
  const LZ_R = -1.72;
  const HALF_TRACK_F = (CAR_CONSTANTS.trackFrontM || 1.56) * 0.5;
  const HALF_TRACK_R = (CAR_CONSTANTS.trackRearM || 1.52) * 0.5;
  const HW_F = 0.140;
  const HW_R = 0.188;
  const RAD_F = 0.352;
  const RAD_R = 0.355;

  // 1. Soft sculpted contact shadow beneath car (skip in T-CAM to avoid obscuring tarmac near lens)
  if (!isPlayerTCam) {
    drawCarPoly(ctx, cam, [
      [-1.02, 0.015, -2.44], [1.02, 0.015, -2.44],
      [1.06, 0.015, -0.55], [1.02, 0.015, 2.58],
      [-1.02, 0.015, 2.58], [-1.06, 0.015, -0.55],
    ], rgbaStr(5, 7, 11, 0.30 * (1 - f * 0.7)));
    drawCarPoly(ctx, cam, [
      [-0.86, 0.018, -2.32], [0.86, 0.018, -2.32],
      [0.88, 0.018, 0.70], [0.22, 0.018, 2.48],
      [-0.22, 0.018, 2.48], [-0.88, 0.018, 0.70],
    ], rgbaStr(5, 7, 11, 0.56 * (1 - f * 0.7)));
  }

  // LOD fallback for very distant cars
  if (!isPlayerTCam && sc * 1.9 < 8) {
    carPt(cam, 0, 0.48, -0.2, _carPtA);
    const dw = Math.max(3, sc * 1.88);
    const dh = Math.max(2, sc * 0.86);
    ctx.fillStyle = shadeHex(liv.body, 0.96, fogArr, f);
    ctx.fillRect(_carPtA.x - dw * 0.5, _carPtA.y - dh * 0.5, dw, dh);
    ctx.fillStyle = shadeHex(liv.wingFlap, 0.92, fogArr, f);
    ctx.fillRect(_carPtA.x - dw * 0.28, _carPtA.y - dh * 0.9, dw * 0.56, Math.max(1.2, dh * 0.28));
    if (info.fromRear && rearLight.active) {
      ctx.fillStyle = rearLight.color;
      ctx.fillRect(_carPtA.x - 1, _carPtA.y - dh * 0.14, 2, Math.max(2, dh * 0.36));
    }
    _carZNear = prevZNear;
    return;
  }

  const drawCarbonStrutCol = shadeHex('#1c2028', 0.95, fogArr, f);
  const darkCarbon = shadeHex('#14171d', 1.0, fogArr, f);
  const midCarbon = shadeHex('#242933', 1.0, fogArr, f);

  // --- FRONT SECTION: 3-Element Swept 1.80m Front Wing, Inwash Endplates, Shark-fin Tyre-cutter, Drooping Nosecone ---
  const drawFrontSection = () => {
    const fLift = aeroOpen * 0.06;
    // Lower swept gull-wing mainplane (1.80m = ±0.90)
    drawCarQuad(ctx, cam, -0.90, 0.115, 2.48, 0.0, 0.105, 2.66, 0.0, 0.125, 2.34, -0.90, 0.145, 2.18, darkCarbon);
    drawCarQuad(ctx, cam, 0.0, 0.105, 2.66, 0.90, 0.115, 2.48, 0.90, 0.145, 2.18, 0.0, 0.125, 2.34, darkCarbon);
    // Element 2 mid flap
    drawCarQuad(ctx, cam, -0.88, 0.175, 2.40, 0.0, 0.165, 2.52, 0.0, 0.215 - fLift * 0.5, 2.28, -0.88, 0.23 - fLift * 0.5, 2.18, shadeHex(liv.wingMain, 0.96, fogArr, f));
    drawCarQuad(ctx, cam, 0.0, 0.165, 2.52, 0.88, 0.175, 2.40, 0.88, 0.23 - fLift * 0.5, 2.18, 0.0, 0.215 - fLift * 0.5, 2.28, shadeHex(liv.wingMain, 1.04, fogArr, f));
    // Element 3 pivoting upper active-aero flap
    drawCarQuad(ctx, cam, -0.85, 0.235 - fLift * 0.5, 2.34, -0.14, 0.22 - fLift * 0.4, 2.44, -0.14, 0.305 - fLift * 1.4, 2.22, -0.85, 0.315 - fLift * 1.4, 2.13, shadeHex(liv.stripe, 0.98, fogArr, f));
    drawCarQuad(ctx, cam, 0.14, 0.22 - fLift * 0.4, 2.44, 0.85, 0.235 - fLift * 0.5, 2.34, 0.85, 0.315 - fLift * 1.4, 2.13, 0.14, 0.305 - fLift * 1.4, 2.22, shadeHex(liv.stripe, 1.05, fogArr, f));

    // Curved 2026 inwash front wing endplates + footplate + vertical shark-fin tyre-cutter vane!
    for (let s = -1; s <= 1; s += 2) {
      drawCarPoly(ctx, cam, [
        [s * 0.90, 0.095, 2.50], [s * 0.90, 0.10, 2.12],
        [s * 0.88, 0.34, 2.12], [s * 0.87, 0.37, 2.24], [s * 0.89, 0.24, 2.44],
      ], shadeHex(liv.endplate, s > 0 ? 1.02 : 0.90, fogArr, f), midCarbon, 0.6);
      // Footplate lower blade
      drawCarQuad(ctx, cam, s * 0.92, 0.095, 2.46, s * 0.86, 0.095, 2.46, s * 0.86, 0.105, 2.10, s * 0.92, 0.105, 2.10, darkCarbon);
      // Small vertical shark-fin tyre-cutter vane ahead of front wheel
      drawCarPoly(ctx, cam, [
        [s * 0.63, 0.12, 2.18], [s * 0.63, 0.13, 1.98],
        [s * 0.62, 0.38, 2.02], [s * 0.62, 0.26, 2.16],
      ], midCarbon);
    }

    // Twin stubby front wing nose pylons
    ctx.strokeStyle = darkCarbon;
    ctx.lineWidth = Math.max(0.9, 0.028 * sc);
    drawCarLine(ctx, cam, -0.075, 0.13, 2.48, -0.075, 0.23, 2.44);
    drawCarLine(ctx, cam, 0.075, 0.13, 2.48, 0.075, 0.23, 2.44);

    // Long narrow drooping tapered 2026 Nosecone (3-facet 3D shaded crown + left/right bevels!)
    drawCarQuad(ctx, cam, -0.10, 0.25, 2.52, -0.22, 0.56, 0.72, -0.22, 0.30, 0.72, -0.09, 0.18, 2.50, shadeHex(liv.nose, 0.78, fogArr, f));
    drawCarQuad(ctx, cam, 0.10, 0.25, 2.52, 0.22, 0.56, 0.72, 0.22, 0.30, 0.72, 0.09, 0.18, 2.50, shadeHex(liv.nose, 0.88, fogArr, f));
    drawCarQuad(ctx, cam, -0.10, 0.25, 2.52, 0.10, 0.25, 2.52, 0.22, 0.58, 0.72, -0.22, 0.58, 0.72, shadeHex(liv.nose, 1.08, fogArr, f));
    // Nosecone center racing stripe & rounded nose tip cap
    drawCarQuad(ctx, cam, -0.045, 0.258, 2.50, 0.045, 0.258, 2.50, 0.085, 0.586, 0.74, -0.085, 0.586, 0.74, shadeHex(liv.stripe, 1.04, fogArr, f));
    drawCarQuad(ctx, cam, -0.09, 0.19, 2.54, 0.09, 0.19, 2.54, 0.10, 0.25, 2.52, -0.10, 0.25, 2.52, shadeHex(liv.trim, 0.92, fogArr, f));
    // Subtle pitot sensor mast on nose top
    if (sc > 16) {
      ctx.strokeStyle = darkCarbon;
      ctx.lineWidth = Math.max(0.7, 0.014 * sc);
      drawCarLine(ctx, cam, 0, 0.44, 1.38, 0, 0.54, 1.38);
    }
  };

  // --- FRONT AXLE: Exposed Carbon Double-Wishbones, Pushrods & Narrower 280mm Front Tyres ---
  const drawFrontAxle = () => {
    const lwSusp = Math.max(0.9, 0.036 * sc);
    ctx.strokeStyle = drawCarbonStrutCol;
    ctx.lineWidth = lwSusp;
    for (let s = -1; s <= 1; s += 2) {
      // Upper wishbone A-arm
      drawCarLine(ctx, cam, s * 0.16, 0.45, 1.88, s * 0.64, 0.43, LZ_F);
      drawCarLine(ctx, cam, s * 0.21, 0.48, 1.36, s * 0.64, 0.43, LZ_F);
      // Lower wishbone A-arm
      drawCarLine(ctx, cam, s * 0.15, 0.24, 1.84, s * 0.64, 0.25, LZ_F);
      drawCarLine(ctx, cam, s * 0.20, 0.22, 1.34, s * 0.64, 0.25, LZ_F);
      // Steering trackrod / pushrod
      ctx.lineWidth = Math.max(0.75, 0.024 * sc);
      drawCarLine(ctx, cam, s * 0.20, 0.49, 1.62, s * 0.64, 0.28, LZ_F);
      ctx.lineWidth = lwSusp;
    }
    drawWheel3D(ctx, cam, -1, -HALF_TRACK_F, LZ_F, HW_F, RAD_F, compId, ringCol, frontCaliperGlow, fogArr, f, true);
    drawWheel3D(ctx, cam, 1, HALF_TRACK_F, LZ_F, HW_F, RAD_F, compId, ringCol, frontCaliperGlow, fogArr, f, true);
  };

  // --- FORWARD COCKPIT, HALO & WING MIRRORS (used in BOTH full car and T-CAM!) ---
  const drawCockpitFrontAndHalo = () => {
    // Monocoque upper scuttle deck forward of cockpit opening
    drawCarQuad(ctx, cam, -0.22, 0.58, 0.72, 0.22, 0.58, 0.72, 0.26, 0.61, 0.34, -0.26, 0.61, 0.34, shadeHex(liv.body, 1.08, fogArr, f));
    // Twin curved wing mirrors on carbon stalks + 2026 lateral AMBER safety lights!
    const amberOn = !cam.onGrid && ((car.speed || 0) < 5.55 || Boolean(car.isSpinning));
    for (let s = -1; s <= 1; s += 2) {
      ctx.strokeStyle = darkCarbon;
      ctx.lineWidth = Math.max(0.85, 0.024 * sc);
      drawCarLine(ctx, cam, s * 0.27, 0.58, 0.58, s * 0.50, 0.63, 0.64);
      drawCarLine(ctx, cam, s * 0.48, 0.48, 0.50, s * 0.52, 0.62, 0.62);
      drawCarQuad(ctx, cam,
        s * 0.46, 0.60, 0.64, s * 0.60, 0.61, 0.63,
        s * 0.60, 0.675, 0.63, s * 0.46, 0.665, 0.64,
        shadeHex(liv.body, s > 0 ? 1.04 : 0.90, fogArr, f), darkCarbon, 0.6);
      if (amberOn && sc > 10) {
        carPt(cam, s * 0.61, 0.64, 0.63, _carPtA);
        const ar = clamp(0.055 * sc, 1.4, 4.2);
        ctx.fillStyle = 'rgba(255, 168, 0, 0.45)';
        ctx.beginPath(); ctx.arc(_carPtA.x, _carPtA.y, ar * 1.9, 0, TWO_PI); ctx.fill();
        ctx.fillStyle = '#ffae00';
        ctx.beginPath(); ctx.arc(_carPtA.x, _carPtA.y, ar * 0.9, 0, TWO_PI); ctx.fill();
      }
    }

    // Curved Titanium Halo Hoop + Central Front Pillar (smooth multi-segment arch!)
    const hLW = Math.max(1.3, 0.052 * sc);
    const haloDark = shadeHex('#181c22', 1.0, fogArr, f);
    const haloRim = shadeHex('#495261', 0.95, fogArr, f);
    for (let pass = 0; pass < 2; pass++) {
      ctx.strokeStyle = pass === 0 ? haloDark : haloRim;
      ctx.lineWidth = pass === 0 ? hLW : Math.max(0.7, hLW * 0.28);
      const yLift = pass === 0 ? 0 : 0.015;
      // Left Halo brow rail
      ctx.beginPath();
      carPt(cam, -0.26, 0.72 + yLift, isPlayerTCam ? 0.34 : 0.02, _carPtA);
      carPt(cam, -0.25, 0.74 + yLift, 0.58, _carPtB);
      carPt(cam, 0.0, 0.71 + yLift, 0.88, _carPtC);
      ctx.moveTo(_carPtA.x, _carPtA.y);
      ctx.quadraticCurveTo(_carPtB.x, _carPtB.y, _carPtC.x, _carPtC.y);
      ctx.stroke();
      // Right Halo brow rail
      ctx.beginPath();
      carPt(cam, 0.26, 0.72 + yLift, isPlayerTCam ? 0.34 : 0.02, _carPtA);
      carPt(cam, 0.25, 0.74 + yLift, 0.58, _carPtB);
      carPt(cam, 0.0, 0.71 + yLift, 0.88, _carPtC);
      ctx.moveTo(_carPtA.x, _carPtA.y);
      ctx.quadraticCurveTo(_carPtB.x, _carPtB.y, _carPtC.x, _carPtC.y);
      ctx.stroke();
    }
    // Central Halo V-pillar down to nose bulkhead
    ctx.strokeStyle = haloDark;
    ctx.lineWidth = Math.max(1.2, 0.044 * sc);
    drawCarLine(ctx, cam, 0, 0.71, 0.88, 0, 0.56, 0.96);
  };

  // --- MID BODY: Flat Floor, Bargeboards, Sculpted Coke-Bottle Sidepods, Cockpit/Helmet, Sloping Cover, Sharkfin, T-Cam ---
  const drawMidBody = () => {
    const isCad = car.team && car.team.liveryPattern === 'cadillac_duo';
    const spLeftCol = isCad ? liv.lower : liv.body;
    const spRightCol = liv.body;

    // 1. Narrower 2026 flat carbon floor plank (-150mm inboard of tyres: ±0.80 vs ±0.95!)
    drawCarPoly(ctx, cam, [
      [-0.80, 0.075, 0.72], [0.80, 0.075, 0.72],
      [0.80, 0.075, -1.32], [0.56, 0.075, -1.56],
      [-0.56, 0.075, -1.56], [-0.80, 0.075, -1.32],
    ], darkCarbon, midCarbon, 0.65);

    // 2. Floor edge bargeboards / control boards ahead of sidepods (signature 2026 aero!)
    for (let s = -1; s <= 1; s += 2) {
      drawCarPoly(ctx, cam, [
        [s * 0.46, 0.08, 0.92], [s * 0.80, 0.08, 0.72],
        [s * 0.79, 0.25, 0.62], [s * 0.55, 0.34, 0.72],
      ], shadeHex(s > 0 ? spRightCol : spLeftCol, 0.32, fogArr, f), midCarbon, 0.6);
      drawCarLine(ctx, cam, s * 0.80, 0.085, 0.72, s * 0.80, 0.085, -1.32);
    }

    // 3. Sculpted multi-facet "Coke-bottle" undercut sidepods (top deck lit, outer wall mid, undercut deep shadow, tight rear waist!)
    for (let side = -1; side <= 1; side += 2) {
      const col = side < 0 ? spLeftCol : spRightCol;
      const litTop = side > 0 ? 1.13 : 1.07;
      const litSide = side > 0 ? 0.88 : 0.78;
      const litRear = side > 0 ? 0.66 : 0.58;

      // Deep dark undercut tunnel (pinched inward underneath sidepod bulge!)
      drawCarQuad(ctx, cam,
        side * 0.30, 0.085, 0.48, side * 0.74, 0.34, 0.46,
        side * 0.76, 0.32, -0.22, side * 0.34, 0.095, -0.22,
        shadeHex(col, 0.22, fogArr, f));
      drawCarQuad(ctx, cam,
        side * 0.34, 0.095, -0.22, side * 0.76, 0.32, -0.22,
        side * 0.40, 0.22, -1.24, side * 0.20, 0.09, -1.24,
        shadeHex(col, 0.18, fogArr, f));

      // Shaded outer flank bevel (widest at front/mid, curving sharply inward to coke-bottle waist!)
      drawCarQuad(ctx, cam,
        side * 0.74, 0.34, 0.46, side * 0.76, 0.47, 0.36,
        side * 0.78, 0.43, -0.24, side * 0.76, 0.32, -0.22,
        shadeHex(col, litSide, fogArr, f));
      drawCarQuad(ctx, cam,
        side * 0.76, 0.32, -0.22, side * 0.78, 0.43, -0.24,
        side * 0.42, 0.36, -1.26, side * 0.40, 0.22, -1.24,
        shadeHex(col, litRear, fogArr, f));

      // Bright sunlit top downwash deck sloping down cleanly into floor!
      drawCarQuad(ctx, cam,
        side * 0.27, 0.56, 0.36, side * 0.76, 0.47, 0.36,
        side * 0.78, 0.43, -0.24, side * 0.26, 0.50, -0.28,
        shadeHex(col, litTop, fogArr, f));
      drawCarQuad(ctx, cam,
        side * 0.26, 0.50, -0.28, side * 0.78, 0.43, -0.24,
        side * 0.42, 0.36, -1.26, side * 0.21, 0.42, -1.26,
        shadeHex(col, litTop * 0.94, fogArr, f));

      // Team pinstripe contour bevel sweeping along shoulder ridge
      drawCarQuad(ctx, cam,
        side * 0.62, 0.485, 0.32, side * 0.76, 0.46, 0.28,
        side * 0.77, 0.425, -0.24, side * 0.63, 0.445, -0.26,
        shadeHex(liv.stripe, side > 0 ? 1.06 : 0.96, fogArr, f));
      drawCarQuad(ctx, cam,
        side * 0.63, 0.445, -0.26, side * 0.77, 0.425, -0.24,
        side * 0.41, 0.365, -1.22, side * 0.32, 0.38, -1.22,
        shadeHex(liv.stripe, side > 0 ? 1.02 : 0.92, fogArr, f));

      // Front radiator intake shark-mouth OR rear cooling cannon outlet apertures
      if (!info.fromRear) {
        drawCarQuad(ctx, cam, side * 0.30, 0.29, 0.48, side * 0.72, 0.34, 0.47, side * 0.74, 0.45, 0.43, side * 0.30, 0.49, 0.44, '#07090d');
      } else {
        drawCarQuad(ctx, cam, side * 0.21, 0.20, -1.25, side * 0.40, 0.22, -1.25, side * 0.41, 0.35, -1.27, side * 0.21, 0.40, -1.27, '#090b10');
        // Dark cannon gill cooling louvers on shoulder deck
        if (sc > 12) {
          ctx.strokeStyle = '#0d1016';
          ctx.lineWidth = Math.max(0.7, 0.022 * sc);
          drawCarLine(ctx, cam, side * 0.28, 0.46, -0.78, side * 0.36, 0.44, -0.92);
          drawCarLine(ctx, cam, side * 0.26, 0.44, -0.98, side * 0.34, 0.41, -1.12);
        }
      }
    }

    // 4. Dark cockpit opening & padded headrest collar
    drawCarPoly(ctx, cam, [
      [-0.25, 0.60, 0.34], [0.25, 0.60, 0.34],
      [0.24, 0.63, -0.10], [-0.24, 0.63, -0.10],
    ], '#0b0d12');
    drawCarQuad(ctx, cam, -0.22, 0.61, -0.12, 0.22, 0.61, -0.12, 0.20, 0.71, -0.04, -0.20, 0.71, -0.04, shadeHex('#1b1f27', 1.0, fogArr, f));

    // 5. Driver Helmet (rounded crown + tinted visor + subtle sunlit sheen)
    const helPt = carPt(cam, 0, 0.69, 0.14, _carPtA);
    const helR = Math.max(1.8, 0.138 * sc);
    ctx.fillStyle = shadeHex((car.driver && car.driver.helmetColor) || '#f8fafc', 1.0, fogArr, f * 0.7);
    ctx.beginPath(); ctx.arc(helPt.x, helPt.y, helR, 0, TWO_PI); ctx.fill();
    if (helR > 3.2) {
      ctx.fillStyle = rgbaStr(255, 255, 255, 0.24 * (1 - f));
      drawEllipseFill(ctx, helPt.x - helR * 0.22, helPt.y - helR * 0.36, helR * 0.45, helR * 0.26);
      if (!info.fromRear) {
        ctx.fillStyle = '#0d1118';
        ctx.fillRect(helPt.x - helR * 0.66, helPt.y - helR * 0.16, helR * 1.32, helR * 0.32);
      }
    }

    // 6. Rounded sloping Engine Cover + Oval Rollhoop Airbox Intake (white SF-26 cowl for Ferrari!)
    const cowlCol = (car.team && car.team.id === 'ferrari') ? '#f3f5f8' : liv.body;
    drawCarQuad(ctx, cam, -0.24, 0.56, -0.08, -0.11, 0.93, -0.04, -0.06, 0.58, -1.46, -0.16, 0.44, -1.46, shadeHex(cowlCol, 0.86, fogArr, f));
    drawCarQuad(ctx, cam, 0.24, 0.56, -0.08, 0.11, 0.93, -0.04, 0.06, 0.58, -1.46, 0.16, 0.44, -1.46, shadeHex(cowlCol, 0.96, fogArr, f));
    drawCarQuad(ctx, cam, -0.11, 0.93, -0.04, 0.11, 0.93, -0.04, 0.06, 0.58, -1.46, -0.06, 0.58, -1.46, shadeHex(cowlCol, 1.10, fogArr, f));
    // Oval rollhoop fairing
    const rhPt = carPt(cam, 0, 0.85, -0.03, _carPtA);
    ctx.fillStyle = shadeHex(cowlCol, 1.04, fogArr, f);
    drawEllipseFill(ctx, rhPt.x, rhPt.y, Math.max(1.8, 0.115 * sc), Math.max(1.6, 0.092 * sc));
    if (!info.fromRear) {
      ctx.fillStyle = '#080a0f';
      drawEllipseFill(ctx, rhPt.x, rhPt.y, Math.max(1.2, 0.082 * sc), Math.max(1.1, 0.068 * sc));
    }

    // 7. Swept Triangular Shark Fin running cleanly back from rollhoop to gearbox tail
    drawCarPoly(ctx, cam, [
      [0, 0.92, -0.06], [0, 0.72, -1.56],
      [0, 0.50, -1.58], [0, 0.56, -0.08],
    ], shadeHex(liv.fin, 0.96, fogArr, f), shadeHex(liv.trim, 0.92, fogArr, f), Math.max(0.5, 0.015 * sc));

    // 8. Halo arch + mirrors
    drawCockpitFrontAndHalo();

    // 9. T-Cam Pod (Neon Yellow = #2 driver, Matte Black = #1 driver!)
    const tcCol = isSecondDriver(car) ? '#eaff00' : '#14161a';
    const tcColShade = shadeHex(tcCol, 1.0, fogArr, f * 0.55);
    ctx.strokeStyle = tcColShade;
    ctx.lineWidth = Math.max(1.2, 0.036 * sc);
    drawCarLine(ctx, cam, 0, 0.93, -0.04, 0, 1.025, -0.04);
    ctx.lineWidth = Math.max(1.6, 0.042 * sc);
    drawCarLine(ctx, cam, -0.145, 1.03, -0.04, 0.145, 1.03, -0.04);
    if (sc > 13) {
      ctx.fillStyle = '#0c0e12';
      carPt(cam, -0.155, 1.03, -0.04, _carPtA);
      ctx.fillRect(_carPtA.x - 1.5, _carPtA.y - 2, 3, 4);
      carPt(cam, 0.155, 1.03, -0.04, _carPtA);
      ctx.fillRect(_carPtA.x - 1.5, _carPtA.y - 2, 3, 4);
    }
  };

  // --- REAR SECTION (HERO CHASE VIEW!): Diffuser + 4 Strakes, NO BEAM WING, Gearbox + Wishbones, Floating Swan-Neck Wing + Endplate LEDs ---
  const drawRearSection = () => {
    // 1. Wide flat rear floor edge + sculpted curved Diffuser Ramp with 4 crisp vertical strakes!
    drawCarQuad(ctx, cam, -0.58, 0.075, -1.56, 0.58, 0.075, -1.56, 0.56, 0.085, -2.35, -0.56, 0.085, -2.35, darkCarbon);
    // Dark inner diffuser cavity
    drawCarQuad(ctx, cam, -0.55, 0.09, -2.35, 0.55, 0.09, -2.35, 0.49, 0.34, -2.23, -0.49, 0.34, -2.23, shadeHex('#0b0d12', 1.0, fogArr, f));
    // Sculpted diffuser upper arch lip
    drawCarQuad(ctx, cam, -0.53, 0.33, -2.24, 0.53, 0.33, -2.24, 0.51, 0.37, -2.22, -0.51, 0.37, -2.22, midCarbon);
    // 4 crisp vertical diffuser strakes!
    if (sc > 7) {
      ctx.strokeStyle = shadeHex('#3c4452', 0.96, fogArr, f);
      ctx.lineWidth = Math.max(0.85, 0.026 * sc);
      for (let k = 0; k < 4; k++) {
        const sx = -0.36 + k * 0.24;
        drawCarLine(ctx, cam, sx, 0.09, -2.36, sx * 0.94, 0.34, -2.24);
      }
      // Outer diffuser end fences
      drawCarLine(ctx, cam, -0.54, 0.09, -2.36, -0.50, 0.35, -2.23);
      drawCarLine(ctx, cam, 0.54, 0.09, -2.36, 0.50, 0.35, -2.23);
    }

    // 2. Tapered dark carbon Gearbox Casing + Center Exhaust + Rear Crash Structure (NO BEAM WING — true 2026 open air gap!)
    drawCarQuad(ctx, cam, -0.17, 0.16, -1.32, 0.17, 0.16, -1.32, 0.10, 0.18, -2.32, -0.10, 0.18, -2.32, darkCarbon);
    drawCarQuad(ctx, cam, -0.17, 0.16, -1.32, -0.14, 0.48, -1.32, -0.085, 0.39, -2.36, -0.10, 0.18, -2.32, shadeHex('#151820', 0.9, fogArr, f));
    drawCarQuad(ctx, cam, 0.17, 0.16, -1.32, 0.14, 0.48, -1.32, 0.085, 0.39, -2.36, 0.10, 0.18, -2.32, shadeHex('#1d212a', 0.95, fogArr, f));
    drawCarQuad(ctx, cam, -0.14, 0.48, -1.32, 0.14, 0.48, -1.32, 0.085, 0.40, -2.34, -0.085, 0.40, -2.34, midCarbon);
    // Rear crash structure trailing tip
    drawCarQuad(ctx, cam, -0.08, 0.18, -2.40, 0.08, 0.18, -2.40, 0.08, 0.39, -2.36, -0.08, 0.39, -2.36, shadeHex('#11141a', 1.0, fogArr, f));
    // Center titanium exhaust tailpipe
    if (info.fromRear && sc > 10) {
      carPt(cam, 0, 0.425, -2.28, _carPtA);
      const exR = Math.max(1.4, 0.048 * sc);
      ctx.fillStyle = shadeHex('#424a58', 0.95, fogArr, f);
      ctx.beginPath(); ctx.arc(_carPtA.x, _carPtA.y, exR, 0, TWO_PI); ctx.fill();
      ctx.fillStyle = '#07080b';
      ctx.beginPath(); ctx.arc(_carPtA.x, _carPtA.y, exR * 0.65, 0, TWO_PI); ctx.fill();
    }

    // 3. Exposed Rear Double-Wishbone / Pullrod Carbon Suspension Arms bridging gearbox -> rear uprights!
    const suspCol = shadeHex('#1e232c', 0.96, fogArr, f);
    for (let s = -1; s <= 1; s += 2) {
      // Rear inner carbon brake duct upright pod
      drawCarQuad(ctx, cam, s * 0.56, 0.20, -1.80, s * 0.56, 0.20, -1.64, s * 0.56, 0.46, -1.64, s * 0.56, 0.46, -1.80, darkCarbon);
      // Thicker lower driveshaft
      ctx.strokeStyle = suspCol;
      ctx.lineWidth = Math.max(1.1, 0.042 * sc);
      drawCarLine(ctx, cam, s * 0.13, 0.32, LZ_R, s * 0.57, 0.355, LZ_R);
      // Upper wishbone A-arm
      ctx.lineWidth = Math.max(0.9, 0.032 * sc);
      drawCarLine(ctx, cam, s * 0.12, 0.45, -1.48, s * 0.57, 0.44, LZ_R);
      drawCarLine(ctx, cam, s * 0.10, 0.43, -1.98, s * 0.57, 0.44, LZ_R);
      // Lower wishbone A-arm
      drawCarLine(ctx, cam, s * 0.13, 0.21, -1.46, s * 0.57, 0.23, LZ_R);
      drawCarLine(ctx, cam, s * 0.10, 0.20, -1.98, s * 0.57, 0.23, LZ_R);
      // Diagonal pullrod
      ctx.lineWidth = Math.max(0.75, 0.024 * sc);
      drawCarLine(ctx, cam, s * 0.11, 0.22, -1.60, s * 0.57, 0.46, LZ_R);
    }

    // 4. Authentic wide rounded matte 18" Rear Pirelli Slicks (NO brake glow circles!)
    drawWheel3D(ctx, cam, -1, -HALF_TRACK_R, LZ_R, HW_R, RAD_R, compId, ringCol, 0, fogArr, f, false);
    drawWheel3D(ctx, cam, 1, HALF_TRACK_R, LZ_R, HW_R, RAD_R, compId, ringCol, 0, fogArr, f, false);

    // 5. Twin Swan-Neck Pylons arching cleanly across the open air gap (zero beam wing!)
    ctx.strokeStyle = midCarbon;
    ctx.lineWidth = Math.max(1.1, 0.042 * sc);
    for (let s = -1; s <= 1; s += 2) {
      ctx.beginPath();
      carPt(cam, s * 0.085, 0.42, -2.02, _carPtA);
      carPt(cam, s * 0.115, 0.62, -2.14, _carPtB);
      carPt(cam, s * 0.125, 0.725, -2.26, _carPtC);
      ctx.moveTo(_carPtA.x, _carPtA.y);
      ctx.quadraticCurveTo(_carPtB.x, _carPtB.y, _carPtC.x, _carPtC.y);
      ctx.stroke();
    }

    // 6. Floating Curved 2026 Upper Rear Wing Mainplane (narrower ±0.49m, slight center spoon dip)
    drawCarQuad(ctx, cam, -0.49, 0.715, -2.36, 0.0, 0.692, -2.38, 0.0, 0.742, -2.22, -0.49, 0.755, -2.24, shadeHex(liv.wingMain, 0.96, fogArr, f));
    drawCarQuad(ctx, cam, 0.0, 0.692, -2.38, 0.49, 0.715, -2.36, 0.49, 0.755, -2.24, 0.0, 0.742, -2.22, shadeHex(liv.wingMain, 1.05, fogArr, f));
    // Crisp lit leading-edge lip
    ctx.strokeStyle = midCarbon;
    ctx.lineWidth = Math.max(0.7, 0.018 * sc);
    drawCarLine(ctx, cam, -0.49, 0.715, -2.36, 0.49, 0.715, -2.36);

    // 7. Continuous Active-Aero Pivoting Upper Rear Flap (visibly opens upward & flattens in Straight Mode!)
    const flapBotY = lerp(0.73, 0.895, aeroOpen);
    const flapTopY = lerp(0.945, 0.955, aeroOpen);
    const flapBotZ = lerp(-2.365, -2.28, aeroOpen);
    const flapTopZ = lerp(-2.405, -2.42, aeroOpen);
    drawCarQuad(ctx, cam, -0.485, flapBotY, flapBotZ, 0.485, flapBotY, flapBotZ, 0.485, flapTopY, flapTopZ, -0.485, flapTopY, flapTopZ, shadeHex(liv.wingFlap, 1.06, fogArr, f));
    // Bold team livery stripe along flap when closed/partially open
    if (aeroOpen < 0.78) {
      const s0y = lerp(flapBotY, flapTopY, 0.34);
      const s1y = lerp(flapBotY, flapTopY, 0.56);
      const s0z = lerp(flapBotZ, flapTopZ, 0.34) - 0.005;
      const s1z = lerp(flapBotZ, flapTopZ, 0.56) - 0.005;
      drawCarQuad(ctx, cam, -0.46, s0y, s0z, 0.46, s0y, s0z, 0.46, s1y, s1z, -0.46, s1y, s1z, shadeHex(liv.trim, 1.02, fogArr, f));
    }
    // Subtle active-aero pink rim cue only when wide open in Straight Mode
    if (aeroOpen > 0.65 && sc > 10 && !isMirror) {
      ctx.strokeStyle = 'rgba(244, 63, 142, 0.62)';
      ctx.lineWidth = Math.max(0.85, 0.022 * sc);
      drawCarLine(ctx, cam, -0.46, flapBotY - 0.008, flapBotZ - 0.01, 0.46, flapBotY - 0.008, flapBotZ - 0.01);
    }

    // 8. Curved Swept 2026 Rear Wing Endplates (wider rounded base tapering gracefully upward!)
    for (let s = -1; s <= 1; s += 2) {
      drawCarPoly(ctx, cam, [
        [s * 0.495, 0.58, -2.41], [s * 0.495, 0.56, -2.20],
        [s * 0.490, 0.76, -2.14], [s * 0.486, 0.955, -2.23],
        [s * 0.488, 0.96, -2.45], [s * 0.495, 0.78, -2.45],
      ], shadeHex(liv.endplate, s > 0 ? 1.02 : 0.88, fogArr, f), darkCarbon, 0.7);
    }

    // 9. AUTHENTIC FIA 2026 OVAL CENTER RIS LIGHT + ALWAYS-RED ENDPLATE LED SAFETY STRIPS!
    if (info.fromRear) {
      carPt(cam, 0, 0.285, -2.41, _carPtA);
      const lEnd = _carPtB;
      const rEnd = _carPtC;
      carPt(cam, -0.492, 0.78, -2.455, lEnd);
      carPt(cam, 0.492, 0.78, -2.455, rEnd);
      const lRx = Math.max(1.3, 0.036 * sc);
      const lRy = Math.max(2.8, 0.096 * sc);
      const eLw = Math.max(1.4, 0.032 * sc);
      const eLh = Math.max(4.5, 0.28 * sc);

      if (rearLight.active) {
        // Center crash-structure OVAL LED + layered halo
        const gr = Math.max(4.5, 0.27 * sc);
        ctx.fillStyle = rearLight.glow;
        ctx.beginPath(); ctx.arc(_carPtA.x, _carPtA.y, gr * 0.82, 0, TWO_PI); ctx.fill();
        ctx.fillStyle = rearLight.color;
        drawEllipseFill(ctx, _carPtA.x, _carPtA.y, lRx * 1.25, lRy * 1.15);
        ctx.fillStyle = '#fff5ea';
        drawEllipseFill(ctx, _carPtA.x, _carPtA.y, lRx * 0.62, lRy * 0.68);

        // Both vertical rear-wing endplate LED strips (ALWAYS red, mirroring RIS flash pattern!)
        ctx.fillStyle = 'rgba(255, 18, 18, 0.66)';
        ctx.fillRect(lEnd.x - eLw * 1.7, lEnd.y - eLh * 0.58, eLw * 3.4, eLh * 1.16);
        ctx.fillRect(rEnd.x - eLw * 1.7, rEnd.y - eLh * 0.58, eLw * 3.4, eLh * 1.16);
        ctx.fillStyle = '#ff1212';
        ctx.fillRect(lEnd.x - eLw * 0.55, lEnd.y - eLh * 0.5, eLw * 1.1, eLh);
        ctx.fillRect(rEnd.x - eLw * 0.55, rEnd.y - eLh * 0.5, eLw * 1.1, eLh);
      } else {
        // Subtle dark crimson oval RIS lens + vertical endplate LED strips visible even when OFF
        ctx.fillStyle = '#4a1216';
        drawEllipseFill(ctx, _carPtA.x, _carPtA.y, lRx, lRy);
        ctx.fillStyle = '#5c1418';
        ctx.fillRect(lEnd.x - eLw * 0.45, lEnd.y - eLh * 0.48, eLw * 0.9, eLh * 0.96);
        ctx.fillRect(rEnd.x - eLw * 0.45, rEnd.y - eLh * 0.48, eLw * 0.9, eLh * 0.96);
      }
    }
  };

  // Correct back-to-front sub-part order for every view!
  if (isPlayerTCam) {
    // Onboard T-Cam: skip rear section & rear cowl behind lz = 0.0 -> zero camera clipping!
    drawFrontSection();
    drawFrontAxle();
    drawCockpitFrontAndHalo();
  } else if (info.fromRear) {
    drawFrontSection();
    drawFrontAxle();
    drawMidBody();
    drawRearSection();
  } else {
    drawRearSection();
    drawMidBody();
    drawFrontAxle();
    drawFrontSection();
  }

  _carZNear = prevZNear;
}

function drawCarVFX(ctx, cam, car, info, wetness, time) {
  const sc = cam.focal / info.cz;
  const spd = car.speed || 0;
  const p = { x: 0, y: 0, z: 0 };

  // 1. Wet spray rooster-tails behind rear tyres (layered mist puffs, zero gradient allocs!)
  const spray = Math.max(car.sprayLevel || 0, wetness > 0.14 ? (wetness - 0.10) * clamp(spd / 75, 0, 1.15) : 0);
  if (spray > 0.08 && spd > 15 && info.cz < 190) {
    const a = clamp(spray * 0.20, 0, 0.22);
    for (let s = -1; s <= 1; s += 2) {
      for (let k = 0; k < 2; k++) {
        const zOff = -2.2 - k * 1.15 - (Math.sin(time * 22 + k * 2 + car.index) * 0.18);
        carPt(cam, s * 0.78 + Math.sin(time * 14 + k + s) * 0.14, 0.44 + k * 0.32, zOff, p);
        const rad = Math.max(3, (0.62 + k * 0.48) * sc);
        ctx.fillStyle = rgbaStr(220, 232, 244, a * (1 - k * 0.32));
        ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, TWO_PI); ctx.fill();
      }
    }
  }

  // 2. Skid / Lockup smoke
  const smoke = Math.max(car.smokeLevel || 0, (car.tyres?.fl?.lockup || car.tyres?.fr?.lockup) ? 0.5 : 0);
  if (smoke > 0.08 && info.cz < 170) {
    const a = clamp(smoke * 0.28, 0, 0.32);
    for (let s = -1; s <= 1; s += 2) {
      carPt(cam, s * 0.76, 0.28, 1.55, p);
      const rad = Math.max(4, (0.65 + smoke * 0.50) * sc);
      ctx.fillStyle = rgbaStr(236, 238, 242, a * 0.55);
      ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, TWO_PI); ctx.fill();
      ctx.fillStyle = rgbaStr(242, 244, 248, a * 0.8);
      ctx.beginPath(); ctx.arc(p.x, p.y, rad * 0.55, 0, TWO_PI); ctx.fill();
    }
  }

  // 3. Titanium skid-block floor sparks at high speed / kerbs / compression!
  const sparking = (car.sparkTimer || 0) > 0 || (spd > 78 && ((car.kerbRumble || 0) > 0.22 || ((car.downforceN || 0) > 15000 && Math.sin(time * 31 + car.index * 5) > 0.65)));
  if (sparking && info.cz < 150) {
    carPt(cam, 0, 0.08, -2.25, p);
    ctx.save();
    for (let i = 0; i < 6; i++) {
      const ang = (hashFloat(i * 19 + Math.floor(time * 40) + car.index) - 0.5) * 1.1;
      const len = (0.35 + hashFloat(i * 29 + Math.floor(time * 50)) * 0.75) * sc;
      const ex = p.x + Math.sin(ang) * len * 1.4;
      const ey = p.y - Math.abs(Math.cos(ang)) * len * 0.28 + (hashFloat(i * 41) - 0.2) * len * 0.3;
      ctx.strokeStyle = i < 2 ? 'rgba(255, 250, 200, 0.95)' : 'rgba(255, 148, 28, 0.88)';
      ctx.lineWidth = Math.max(1.0, 0.04 * sc);
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(ex, ey); ctx.stroke();
    }
    ctx.restore();
  }

  // 4. Sandy-brown gravel-trap dust rooster-tails & kicked-up pebble chips!
  const inGravel = car.surface === 'GRAVEL' || (car.gravelDust || 0) > 0.05;
  if (inGravel && spd > 6 && info.cz < 200) {
    const dustStrength = clamp(spd / 55, 0.25, 1.0);
    const a = clamp(dustStrength * 0.36, 0.10, 0.36);
    for (let s = -1; s <= 1; s += 2) {
      for (let k = 0; k < 2; k++) {
        const zOff = -2.0 - k * 1.25 - Math.sin(time * 18 + k * 2 + car.index) * 0.2;
        carPt(cam, s * 0.82 + Math.sin(time * 11 + k + s) * 0.20, 0.36 + k * 0.34, zOff, p);
        const rad = Math.max(4, (0.72 + k * 0.56) * sc * dustStrength);
        ctx.fillStyle = rgbaStr(178, 152, 114, a * (1 - k * 0.28));
        ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, TWO_PI); ctx.fill();
      }
      // Flying dark pebble flecks
      carPt(cam, s * 0.80, 0.24, -2.0, p);
      ctx.fillStyle = 'rgba(92, 74, 52, 0.85)';
      for (let c = 0; c < 3; c++) {
        const h = hashFloat(c * 23 + Math.floor(time * 32) + car.index * 7 + (s > 0 ? 5 : 0));
        const px = p.x + (h - 0.5) * 1.4 * sc;
        const py = p.y - hashFloat(c * 41 + Math.floor(time * 28)) * 0.7 * sc;
        const psz = clamp(0.06 * sc, 1.4, 3.6);
        ctx.fillRect(px, py, psz, psz);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Player Screen-Space Gravel Dust Plume
// ---------------------------------------------------------------------------
function drawPlayerGravelDust(ctx, w, h, blend, speedMs, time) {
  if (blend < 0.04) return;
  const spdF = clamp(speedMs / 50, 0.25, 1.1);
  const a = clamp(blend * spdF * 0.26, 0, 0.30);
  // Billowing sandy haze off lower left/right edges
  for (let side = -1; side <= 1; side += 2) {
    for (let k = 0; k < 3; k++) {
      const sway = Math.sin(time * (6.5 + k * 1.7) + side * 1.3) * 28;
      const cx = (side < 0 ? w * 0.14 : w * 0.86) + side * k * 34 + sway;
      const cy = h * (0.72 + k * 0.08) + Math.cos(time * 5 + k) * 14;
      const rad = (90 + k * 42) * (w / 1280);
      ctx.fillStyle = rgbaStr(180, 152, 112, a * (1 - k * 0.22));
      ctx.beginPath(); ctx.arc(cx, cy, rad, 0, TWO_PI); ctx.fill();
    }
  }
  // Kicked-up gravel pebble flecks whipping diagonally downward
  ctx.fillStyle = rgbaStr(96, 76, 52, clamp(blend * 0.65, 0, 0.65));
  for (let i = 0; i < 16; i++) {
    const t = (hashFloat(i * 19) + time * (1.8 + spdF)) % 1;
    const side = (i & 1) === 0 ? -1 : 1;
    const x = w * 0.5 + side * (0.18 + t * 0.36 + hashFloat(i * 31) * 0.08) * w;
    const y = h * (0.52 + t * 0.48);
    ctx.fillRect(x, y, 2.5 + t * 2.5, 2.0 + t * 2.0);
  }
}

// ---------------------------------------------------------------------------
// Active 3D Pit Box, Overhead Team Gantry, Release Light & Animated Pit Crew
// ---------------------------------------------------------------------------
function getPitCameraParams(cam) {
  const mode = (cam && cam.cameraMode) || 'CHASE';
  if (mode === 'CHASE') return { carZOffset: 6.45, camH: 2.02, isChase: true, isTCam: false };
  if (mode === 'TCAM') return { carZOffset: 0.25, camH: 1.54, isChase: false, isTCam: true };
  return { carZOffset: 0.0, camH: EYE_HEIGHT, isChase: false, isTCam: false };
}

function pitLocalToCam(cam, lx, ly, lz, out, camH = EYE_HEIGHT) {
  const hy = ly - camH;
  const cy0 = hy * cam.cosP - lz * cam.sinP;
  const cz = Math.max(Z_NEAR, hy * cam.sinP + lz * cam.cosP);
  out.x = lx * cam.cosR - cy0 * cam.sinR;
  out.y = lx * cam.sinR + cy0 * cam.cosR;
  out.z = cz;
}

function pitLocalToScreen(cam, lx, ly, lz, out, camH = EYE_HEIGHT) {
  pitLocalToCam(cam, lx, ly, lz, out, camH);
  out.x = cam.cxCenter + (out.x * cam.focal) / out.z;
  out.y = cam.horizonY - (out.y * cam.focal) / out.z;
  return out;
}

function drawMechanic3D(ctx, cam, lx, lz, facingSign, team, time, isDone, role, tireRingCol, pitProgress, camH) {
  const primary = (team && team.primary) || '#e2e8f0';
  const secondary = (team && team.secondary) || '#18181b';
  const accent = (team && team.accent) || '#38bdf8';

  const bob = isDone ? 0 : Math.sin(time * 16 + lx * 3) * 0.024;
  const crouchH = isDone ? 1.62 : (role === 'jack' ? 1.24 : 1.06) + bob;
  const shoulderY = crouchH - 0.26;
  const waistY = crouchH * 0.48;
  const pFoot = _carPtA;
  const pHead = _carPtB;
  pitLocalToScreen(cam, lx, 0, lz, pFoot, camH);
  pitLocalToScreen(cam, lx, crouchH, lz, pHead, camH);
  const sc = cam.focal / pFoot.z;
  if (sc < 12) return;

  // Ground contact shadow
  ctx.fillStyle = 'rgba(6, 8, 12, 0.46)';
  drawEllipseFill(ctx, pFoot.x, pFoot.y + 1, 0.28 * sc, 0.075 * sc);

  // Articulated legs (fireproof suit trousers + boots)
  const pHipL = { x: 0, y: 0, z: 0 }, pHipR = { x: 0, y: 0, z: 0 };
  const pKneeL = { x: 0, y: 0, z: 0 }, pKneeR = { x: 0, y: 0, z: 0 };
  const pFtL = { x: 0, y: 0, z: 0 }, pFtR = { x: 0, y: 0, z: 0 };
  pitLocalToScreen(cam, lx - 0.11, waistY, lz, pHipL, camH);
  pitLocalToScreen(cam, lx + 0.11, waistY, lz, pHipR, camH);
  pitLocalToScreen(cam, lx - 0.16, waistY * 0.5, lz - 0.08, pKneeL, camH);
  pitLocalToScreen(cam, lx + 0.16, waistY * 0.5, lz - 0.08, pKneeR, camH);
  pitLocalToScreen(cam, lx - 0.18, 0.02, lz + 0.05, pFtL, camH);
  pitLocalToScreen(cam, lx + 0.18, 0.02, lz + 0.05, pFtR, camH);
  ctx.strokeStyle = secondary;
  ctx.lineWidth = Math.max(2.6, 0.125 * sc);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(pHipL.x, pHipL.y); ctx.lineTo(pKneeL.x, pKneeL.y); ctx.lineTo(pFtL.x, pFtL.y);
  ctx.moveTo(pHipR.x, pHipR.y); ctx.lineTo(pKneeR.x, pKneeR.y); ctx.lineTo(pFtR.x, pFtR.y);
  ctx.stroke();

  // Tapered athletic torso (team fireproof suit + dark harness side trim)
  const pSL = { x: 0, y: 0, z: 0 }, pSR = { x: 0, y: 0, z: 0 };
  pitLocalToScreen(cam, lx - 0.21, shoulderY, lz, pSL, camH);
  pitLocalToScreen(cam, lx + 0.21, shoulderY, lz, pSR, camH);
  ctx.fillStyle = primary;
  ctx.beginPath();
  ctx.moveTo(pSL.x, pSL.y); ctx.lineTo(pSR.x, pSR.y);
  ctx.lineTo(pHipR.x, pHipR.y); ctx.lineTo(pHipL.x, pHipL.y);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(1.5, 0.045 * sc);
  ctx.beginPath(); ctx.moveTo(pSL.x, pSL.y); ctx.lineTo(pHipR.x, pHipR.y); ctx.stroke();

  // Arms holding gun / jack / tyre (or raised on release!)
  const pHandL = { x: 0, y: 0, z: 0 }, pHandR = { x: 0, y: 0, z: 0 };
  if (isDone) {
    pitLocalToScreen(cam, lx - 0.30, crouchH + 0.24, lz, pHandL, camH);
    pitLocalToScreen(cam, lx + 0.30, crouchH + 0.24, lz, pHandR, camH);
  } else if (role === 'gun') {
    const reach = 0.88 + Math.sin(pitProgress * PI * 2) * 0.08;
    pitLocalToScreen(cam, lx - facingSign * 0.38 * reach, 0.38 + bob, lz, pHandL, camH);
    pitLocalToScreen(cam, lx - facingSign * 0.26, shoulderY - 0.16, lz, pHandR, camH);
  } else if (role === 'jack') {
    pitLocalToScreen(cam, lx - 0.13, 0.72 + bob, lz - 0.20, pHandL, camH);
    pitLocalToScreen(cam, lx + 0.13, 0.72 + bob, lz - 0.20, pHandR, camH);
  } else {
    pitLocalToScreen(cam, lx - facingSign * 0.26, 0.50 + bob, lz - 0.08, pHandL, camH);
    pitLocalToScreen(cam, lx - facingSign * 0.12, 0.62 + bob, lz - 0.12, pHandR, camH);
  }
  ctx.strokeStyle = primary;
  ctx.lineWidth = Math.max(2.2, 0.085 * sc);
  ctx.beginPath();
  ctx.moveTo(pSL.x, pSL.y); ctx.lineTo(pHandL.x, pHandL.y);
  ctx.moveTo(pSR.x, pSR.y); ctx.lineTo(pHandR.x, pHandR.y);
  ctx.stroke();

  // Role-specific equipment
  if (role === 'gun' && !isDone) {
    ctx.strokeStyle = '#9ca3af';
    ctx.lineWidth = Math.max(2.4, 0.075 * sc);
    const pTip = { x: 0, y: 0, z: 0 };
    pitLocalToScreen(cam, lx - facingSign * 0.56, 0.36, lz, pTip, camH);
    ctx.beginPath(); ctx.moveTo(pHandL.x, pHandL.y); ctx.lineTo(pTip.x, pTip.y); ctx.stroke();
    ctx.fillStyle = accent;
    ctx.fillRect(pHandL.x - 3, pHandL.y - 3, 6, 6);
    const pulse = (time * 5.2 + (facingSign > 0 ? 0.4 : 0)) % 1;
    if (pulse < 0.55) {
      const puffR = (0.10 + pulse * 0.28) * sc;
      ctx.fillStyle = rgbaStr(236, 244, 252, (0.55 - pulse) * 0.52);
      ctx.beginPath(); ctx.arc(pTip.x - facingSign * pulse * 10, pTip.y - pulse * 7, puffR, 0, TWO_PI); ctx.fill();
    }
  } else if (role === 'tyre' && !isDone) {
    const tPt = { x: 0, y: 0, z: 0 };
    pitLocalToScreen(cam, lx - facingSign * 0.34, 0.42 + (pitProgress > 0.45 ? 0.0 : 0.08), lz - 0.12, tPt, camH);
    const tR = Math.max(6, 0.33 * sc);
    ctx.fillStyle = '#111419';
    drawEllipseFill(ctx, tPt.x, tPt.y, tR * 0.48, tR * 0.96);
    ctx.strokeStyle = tireRingCol || '#ffd400';
    ctx.lineWidth = Math.max(1.2, 0.042 * sc);
    drawEllipseStroke(ctx, tPt.x, tPt.y, tR * 0.36, tR * 0.74);
    ctx.fillStyle = '#1a1e26';
    drawEllipseFill(ctx, tPt.x, tPt.y, tR * 0.24, tR * 0.50);
  } else if (role === 'jack' && !isDone) {
    const jTop = { x: 0, y: 0, z: 0 }, jFoot = { x: 0, y: 0, z: 0 };
    pitLocalToScreen(cam, lx, 0.88 + bob, lz - 0.18, jTop, camH);
    pitLocalToScreen(cam, lx, 0.08, lz - 0.86, jFoot, camH);
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = Math.max(2.6, 0.068 * sc);
    ctx.beginPath(); ctx.moveTo(jTop.x, jTop.y); ctx.lineTo(jFoot.x, jFoot.y); ctx.stroke();
    ctx.fillStyle = '#e5e7eb';
    ctx.fillRect(jTop.x - 0.18 * sc, jTop.y - 2.5, 0.36 * sc, 5);
  }

  // Contoured F1 pit-crew helmet & visor
  const hR = Math.max(3.5, 0.132 * sc);
  ctx.fillStyle = secondary;
  ctx.beginPath(); ctx.arc(pHead.x, pHead.y, hR, 0, TWO_PI); ctx.fill();
  ctx.fillStyle = primary;
  drawEllipseFill(ctx, pHead.x, pHead.y - hR * 0.35, hR * 0.72, hR * 0.38);
  ctx.fillStyle = '#090d14';
  ctx.fillRect(pHead.x - hR * 0.72, pHead.y - hR * 0.22, hR * 1.44, hR * 0.36);
  ctx.fillStyle = accent;
  ctx.fillRect(pHead.x - hR * 0.68, pHead.y - hR * 0.14, hR * 1.36, Math.max(1.5, hR * 0.14));
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
}

function drawActivePitStopScene(ctx, cam, cameraCar, time, releaseTimer, layer = 'ALL') {
  const isStopping = cameraCar && cameraCar.pitState === 'STOPPING';
  const isDone = !isStopping && releaseTimer > 0.01;
  if (!isStopping && !isDone) return;

  const { carZOffset, camH, isChase } = getPitCameraParams(cam);
  const team = (cameraCar && cameraCar.team) || {};
  const primary = team.primary || '#18181b';
  const accent = team.accent || '#00d2be';
  const nextComp = (cameraCar && (cameraCar.nextPitCompound || cameraCar.tyreCompound)) || 'MEDIUM';
  const tireRingCol = (TYRE_COMPOUNDS[nextComp] && TYRE_COMPOUNDS[nextComp].ringColor) || '#ffd400';
  const pitProgress = isStopping ? clamp(1 - (cameraCar.pitTimer || 0) / 2.5, 0, 1) : 1;
  const pullOff = isDone ? (1.8 - releaseTimer) * 2.2 : 0;
  // Convert car-frame lz -> camera-frame lz cleanly!
  const carZ = (lzCar) => lzCar + carZOffset - pullOff;
  const stepBack = isDone ? 0.38 : 0;

  const drawPitQuad = (pts, fill) => {
    pitLocalToCam(cam, pts[0][0], pts[0][1], carZ(pts[0][2]), _q0, camH);
    pitLocalToCam(cam, pts[1][0], pts[1][1], carZ(pts[1][2]), _q1, camH);
    pitLocalToCam(cam, pts[2][0], pts[2][1], carZ(pts[2][2]), _q2, camH);
    pitLocalToCam(cam, pts[3][0], pts[3][1], carZ(pts[3][2]), _q3, camH);
    drawWorldQuad(ctx, cam, _q0, _q1, _q2, _q3, fill);
  };

  if (layer === 'PAD' || layer === 'ALL') {
    // 1. Dark asphalt pit-service pad + crisp painted STOP marks centered on the car!
    drawPitQuad([[-2.65, 0.012, -2.9], [2.65, 0.012, -2.9], [2.65, 0.012, 3.6], [-2.65, 0.012, 3.6]], 'rgba(42, 46, 54, 0.88)');
    drawPitQuad([[-1.65, 0.022, -2.2], [-1.45, 0.022, -2.2], [-1.45, 0.022, 2.9], [-1.65, 0.022, 2.9]], 'rgba(248, 250, 252, 0.88)');
    drawPitQuad([[1.45, 0.022, -2.2], [1.65, 0.022, -2.2], [1.65, 0.022, 2.9], [1.45, 0.022, 2.9]], 'rgba(248, 250, 252, 0.88)');
    drawPitQuad([[-1.65, 0.024, 1.56], [1.65, 0.024, 1.56], [1.65, 0.024, 1.80], [-1.65, 0.024, 1.80]], accent);
    if (layer === 'PAD') return;
  }

  if (layer === 'ALL' || layer === 'BACK') {

    // 2. Front jack mechanic ahead of front wing tip (car-frame lz = +3.35)
    const jackZ = carZ(3.35);
    if (jackZ > Z_NEAR + 0.4) {
      drawMechanic3D(ctx, cam, isDone ? 1.15 : 0, jackZ, 1, team, time, isDone, 'jack', tireRingCol, pitProgress, camH);
    }

    // 3. Front wheel tyre carriers & gunners flanking front axle (car-frame lz = +1.68)
    const fZ = carZ(1.68);
    if (fZ > Z_NEAR + 0.4) {
      drawMechanic3D(ctx, cam, -(2.08 + stepBack), fZ + 0.52, -1, team, time, isDone, 'tyre', tireRingCol, pitProgress, camH);
      drawMechanic3D(ctx, cam, 2.08 + stepBack, fZ + 0.52, 1, team, time, isDone, 'tyre', tireRingCol, pitProgress, camH);
      drawMechanic3D(ctx, cam, -(1.52 + stepBack), fZ, -1, team, time, isDone, 'gun', tireRingCol, pitProgress, camH);
      drawMechanic3D(ctx, cam, 1.52 + stepBack, fZ, 1, team, time, isDone, 'gun', tireRingCol, pitProgress, camH);
    }

    // 4. Overhead team-branded pit gantry boom spanning over front axle (clears T-cam cleanly!)
    const gzCar = 1.95;
    const gzCam = carZ(gzCar);
    if (gzCam > Z_NEAR + 0.3) {
      const gH = isChase ? 2.86 : 2.38;
      const gBot = gH - 0.34;
      drawPitQuad([[-2.48, 0, gzCar], [-2.28, 0, gzCar], [-2.28, gH, gzCar], [-2.48, gH, gzCar]], '#1c2028');
      drawPitQuad([[2.28, 0, gzCar], [2.48, 0, gzCar], [2.48, gH, gzCar], [2.28, gH, gzCar]], '#1c2028');
      drawPitQuad([[-2.50, gBot, gzCar], [2.50, gBot, gzCar], [2.50, gH, gzCar], [-2.50, gH, gzCar]], '#12151b');
      drawPitQuad([[-2.50, gH - 0.10, gzCar], [2.50, gH - 0.10, gzCar], [2.50, gH, gzCar], [-2.50, gH, gzCar]], primary);
      drawPitQuad([[-2.50, gBot, gzCar], [2.50, gBot, gzCar], [2.50, gBot + 0.07, gzCar], [-2.50, gBot + 0.07, gzCar]], accent);

      // Coiled overhead pneumatic air hoses dropping cleanly to wheel gunners
      if (!isDone) {
        ctx.strokeStyle = 'rgba(20, 24, 30, 0.90)';
        ctx.lineWidth = isChase ? 2.2 : 3.2;
        const hT = { x: 0, y: 0, z: 0 }, hB = { x: 0, y: 0, z: 0 };
        for (let s = -1; s <= 1; s += 2) {
          pitLocalToScreen(cam, s * 1.38, gBot, gzCam, hT, camH);
          pitLocalToScreen(cam, s * 1.48, 0.62, fZ, hB, camH);
          ctx.beginPath(); ctx.moveTo(hT.x, hT.y);
          ctx.quadraticCurveTo(hT.x + s * 22, (hT.y + hB.y) * 0.52, hB.x, hB.y);
          ctx.stroke();
        }
      }

      // Live Overhead Release Light Pod (RED stopping -> AMBER get ready -> BRIGHT GREEN go!)
      const lp = { x: 0, y: 0, z: 0 };
      pitLocalToScreen(cam, 0, gBot - 0.14, gzCam, lp, camH);
      const lsc = cam.focal / lp.z;
      const lw = Math.max(24, 0.78 * lsc);
      const lh = Math.max(11, 0.28 * lsc);
      ctx.fillStyle = '#0d0f14';
      roundRectPath(ctx, lp.x - lw * 0.5, lp.y - lh * 0.5, lw, lh, 4);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      const holdAmber = isStopping && (cameraCar.pitTimer || 9) < 0.35;
      const lightCol = isDone ? '#00e676' : (holdAmber ? '#facc15' : '#ff1e1e');
      const glowCol = isDone ? 'rgba(0,230,118,0.42)' : (holdAmber ? 'rgba(250,204,21,0.42)' : 'rgba(255,30,30,0.42)');
      const lr = Math.max(3.5, lh * 0.32);
      for (let k = -1; k <= 1; k += 2) {
        const lx = lp.x + k * lw * 0.24;
        ctx.fillStyle = glowCol;
        ctx.beginPath(); ctx.arc(lx, lp.y, lr * 1.9, 0, TWO_PI); ctx.fill();
        ctx.fillStyle = lightCol;
        ctx.beginPath(); ctx.arc(lx, lp.y, lr, 0, TWO_PI); ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(lx, lp.y, lr * 0.36, 0, TWO_PI); ctx.fill();
      }
    }
  }

  // 5. Rear wheel gunners & tyre carriers (drawn AFTER cameraCar in CHASE view for crisp depth layering!)
  if ((layer === 'ALL' || layer === 'FRONT') && isChase) {
    const rZ = carZ(-1.72);
    if (rZ > Z_NEAR + 0.4) {
      drawMechanic3D(ctx, cam, -(2.14 + stepBack), rZ - 0.42, -1, team, time, isDone, 'tyre', tireRingCol, pitProgress, camH);
      drawMechanic3D(ctx, cam, 2.14 + stepBack, rZ - 0.42, 1, team, time, isDone, 'tyre', tireRingCol, pitProgress, camH);
      drawMechanic3D(ctx, cam, -(1.56 + stepBack), rZ, -1, team, time, isDone, 'gun', tireRingCol, pitProgress, camH);
      drawMechanic3D(ctx, cam, 1.56 + stepBack, rZ, 1, team, time, isDone, 'gun', tireRingCol, pitProgress, camH);
    }
  }
}

function drawMirrorPitCrew(ctx, w, h, side, cameraCar, time, isDone) {
  const team = (cameraCar && cameraCar.team) || {};
  const primary = team.primary || '#cbd5e1';
  const secondary = team.secondary || '#18181b';
  const accent = team.accent || '#38bdf8';
  const sgn = side < 0 ? -1 : 1;
  const bob = isDone ? 0 : Math.sin(time * 15 + sgn) * 2.5;
  // Rear wheel gunner & tyre carrier silhouettes flanking rear tyre in mirror!
  const mx = sgn < 0 ? w * 0.38 : w * 0.62;
  const my = h * 0.72 + bob;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(mx - 12, my + 8, 24, 5);
  // Body silhouette in team suit
  ctx.fillStyle = primary;
  ctx.fillRect(mx - 9, my - 14, 18, 22);
  ctx.fillStyle = accent;
  ctx.fillRect(mx - 9, my - 7, 18, 4);
  // Helmet
  ctx.fillStyle = secondary;
  ctx.beginPath(); ctx.arc(mx, my - 19, 6, 0, TWO_PI); ctx.fill();
  // Rear jack/tyre carrier secondary figure further back
  const bx = sgn < 0 ? w * 0.56 : w * 0.44;
  ctx.fillStyle = secondary;
  ctx.fillRect(bx - 6, my - 11, 12, 18);
  ctx.beginPath(); ctx.arc(bx, my - 15, 4.5, 0, TWO_PI); ctx.fill();
  // Raised arms when released
  if (isDone) {
    ctx.strokeStyle = primary; ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(mx - 9, my - 12); ctx.lineTo(mx - 15, my - 26);
    ctx.moveTo(mx + 9, my - 12); ctx.lineTo(mx + 15, my - 26);
    ctx.stroke();
  }
}

function drawDriverTag(ctx, cam, car, info, wetness, time, placedTags) {
  if (info.cz > TAG_MAX_DIST || info.cz < 4.5 || (placedTags && placedTags.length >= 4)) return;
  const code = (car.driver && car.driver.code) || 'DRV';
  const p = { x: 0, y: 0, z: 0 };
  carPt(cam, 0, 1.42, -0.2, p);
  if (p.x < 10 || p.x > cam.width - 10 || p.y < 14 || p.y > cam.height - 20) return;

  const alpha = clamp((TAG_MAX_DIST - info.cz) / 36, 0, 0.88);
  const tagW = 38;
  const tagH = 15;
  const tx = Math.round(p.x - tagW * 0.5);
  let ty = Math.round(p.y - tagH);

  // Skip overlapping tags cleanly instead of stacking sky-high towers
  if (placedTags) {
    for (let j = 0; j < placedTags.length; j++) {
      const pt = placedTags[j];
      if (Math.abs(tx - pt.x) < tagW + 6 && Math.abs(ty - pt.y) < tagH + 4) {
        return;
      }
    }
    placedTags.push({ x: tx, y: ty });
  }
  if (ty < 8) return;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = 'rgba(13, 15, 20, 0.78)';
  roundRectPath(ctx, tx, ty, tagW, tagH, 3);
  ctx.fill();

  // Left team color stripe only (no rival internal ERS/CHG telemetry!)
  ctx.fillStyle = (car.team && car.team.primary) || '#94a3b8';
  ctx.fillRect(tx, ty + 1, 3, tagH - 2);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(code, tx + 6, ty + tagH * 0.5 + 0.5);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Public Factory: createRenderer3D()
// ---------------------------------------------------------------------------
export function createRenderer3D() {
  const mainCam = makeCameraBasis();
  const mirrorCam = makeCameraBasis();
  const refSample = makeEmptySample();
  const tmpSample = makeEmptySample();
  const carTmpSample = makeEmptySample();

  // Pre-allocated pools (avoids per-frame GC allocations!)
  const mainSlices = Array.from({ length: 112 }, () => makeSlice());
  const mirrorSlices = MIRROR_STEPS.map(() => makeSlice());
  const visibleCars = [];
  const placedTags = [];
  const prevRollPitch = { pitch: 0, roll: 0 };
  let tunnelBlend = 0;
  let smoothWetness = -1;
  let internalTime = 0;
  let gravelDustBlend = 0;
  let pitReleaseTimer = 0;
  let lastPitState = 'NONE';

  function collectVisibleCars(cam, cars, cameraCar, track, maxDist, includeCameraCar = false) {
    visibleCars.length = 0;
    if (!cars || cars.length === 0) return;
    const len = (track && track.length) || 5000;
    const s0 = cameraCar ? (cameraCar.s || 0) : 0;

    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      if (!car || (!includeCameraCar && car === cameraCar)) continue;
      // Quick wrapped longitudinal cull before 3D projection
      let ds = (car.s || 0) - s0;
      if (ds > len * 0.5) ds -= len;
      else if (ds < -len * 0.5) ds += len;
      if (Math.abs(ds) > maxDist + 10) continue;

      const info = setupCarProjector(cam, track, car, carTmpSample);
      const isSelfTCam = includeCameraCar && car === cameraCar && cam.cameraMode === 'TCAM';
      if (!isSelfTCam && (info.cz < Z_NEAR + 0.1 || info.cz > maxDist)) continue;
      if (!isSelfTCam) {
        const sx = camToScreenX(cam, info.cx, info.cz);
        if (sx < -cam.width * 0.5 || sx > cam.width * 1.5) continue;
      }

      visibleCars.push({
        car,
        cz: info.cz,
        cx: info.cx,
        cy: info.cy,
        fromRear: info.fromRear,
        dist: info.dist,
        // Snapshot projector so sorting preserves per-car matrices
        ox: _carProj.ox, oy: _carProj.oy, oz: _carProj.oz,
        rx: _carProj.rx, ry: _carProj.ry, rz: _carProj.rz,
        ux: _carProj.ux, uy: _carProj.uy, uz: _carProj.uz,
        fx: _carProj.fx, fy: _carProj.fy, fz: _carProj.fz,
      });
    }

    // Back-to-front depth sort
    visibleCars.sort((a, b) => b.cz - a.cz);
  }

  function restoreCarProjector(v) {
    _carProj.ox = v.ox; _carProj.oy = v.oy; _carProj.oz = v.oz;
    _carProj.rx = v.rx; _carProj.ry = v.ry; _carProj.rz = v.rz;
    _carProj.ux = v.ux; _carProj.uy = v.uy; _carProj.uz = v.uz;
    _carProj.fx = v.fx; _carProj.fy = v.fy; _carProj.fz = v.fz;
  }

  function render(ctx, width, height, cameraCar, cars, track, raceState, regSpec, dt) {
    if (!ctx || width <= 0 || height <= 0) return;
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0.016;
    internalTime += safeDt;
    const time = (raceState && Number.isFinite(raceState.time)) ? raceState.time : internalTime;
    const rawWetness = clamp((raceState && raceState.wetness) || 0, 0, 1);
    if (smoothWetness < 0 || Math.abs(rawWetness - smoothWetness) > 0.35) {
      smoothWetness = rawWetness;
    } else {
      smoothWetness = lerp(smoothWetness, rawWetness, clamp(safeDt * 0.65, 0.01, 0.08));
    }
    const wetness = smoothWetness;
    const rainRate = (raceState && raceState.rainRate) || 0;
    const preset = getSkyPreset(track);
    mainCam.sunAzimuth = (track && typeof track.sunAngle === 'number') ? track.sunAngle : preset.sunAzimuthDefault;
    mainCam.cameraMode = (raceState && raceState.cameraMode) || 'CHASE';
    mainCam.onGrid = Boolean(raceState && raceState.phase === 'LIGHTS');
    const isChase = mainCam.cameraMode === 'CHASE';
    const isTCam = mainCam.cameraMode === 'TCAM';

    fillCameraBasis(mainCam, track, cameraCar, width, height, refSample, safeDt, prevRollPitch, false, 0);

    // Gentle ambient shift entering/exiting tunnels (avoids abrupt sky/background flashes!)
    const targetTunnel = mainCam.inTunnel ? 1.0 : 0.0;
    tunnelBlend = lerp(tunnelBlend, targetTunnel, clamp(safeDt * 1.8, 0.02, 0.14));

    const fogDensity = lerp(preset.fogDensityDry, preset.fogDensityWet, wetness) * (1 + tunnelBlend * 0.25);

    // 1. Sky, Sun, Clouds, Sea, Distant Mountains
    drawSkyAndHorizon(ctx, mainCam, preset, wetness, time, false, tunnelBlend, 0, 0);

    const qPreset = (raceState && raceState.qualityPreset) || null;
    const maxDraw = qPreset && Number.isFinite(qPreset.maxDrawDistM) ? clamp(qPreset.maxDrawDistM, 520, 1080) : MAX_DRAW_DIST;
    const distScale = maxDraw / MAX_DRAW_DIST;
    const maxCarDraw = MAX_CAR_DIST * distScale;
    const effectiveMaxDraw = qPreset?.id === 'LITE' ? Math.min(maxDraw, 650) : maxDraw;

    // 2. World-Locked Adaptive 3D Track Ribbon Slices (eliminates sliding threshold flicker!)
    const s0 = mainCam.refS;
    const trackLenW = (track && track.length) || 5000;
    let activeSlices = 0;
    const nearEnd = s0 + (qPreset?.id === 'LITE' ? 36 : 48);
    const midEnd = s0 + (qPreset?.id === 'LITE' ? 96 : 120);
    const farEnd = s0 + 264;
    const ultraEnd = s0 + 504;
    let rawS = Math.floor((s0 - 18.0) / 3.0) * 3.0;
    while (activeSlices < mainSlices.length && rawS <= s0 + effectiveMaxDraw) {
      const dist = rawS - s0;
      const wrappedS = ((rawS % trackLenW) + trackLenW) % trackLenW;
      populateSlice(mainSlices[activeSlices], mainCam, track, wrappedS, dist, fogDensity, tmpSample);
      activeSlices++;
      let step;
      if (rawS < nearEnd) {
        step = 3.0;
      } else if (rawS < midEnd) {
        step = 6.0;
      } else if (rawS < farEnd) {
        step = 12.0;
      } else if (rawS < ultraEnd) {
        step = 24.0;
      } else {
        step = 48.0;
      }
      rawS = Math.ceil((rawS + 0.01) / step) * step;
    }

    // 3. Draw Track Ribbon, Pit Apron, Kerbs, Barriers, Pit Wall + Command Booths, Garages, Grandstands, Trees & Tunnel
    renderTrackSlices(ctx, mainCam, mainSlices, activeSlices, preset, wetness, track, raceState, time, false);

    // 3b. Crisp Exact FIA Starting Grid U-Brackets (matching rules.js!)
    drawStartingGridBoxes(ctx, mainCam, track, _tmpFog, fogDensity);

    // Track active pit-stop release hold (1.8s animation pulling out of box!)
    const curPitState = (cameraCar && cameraCar.pitState) || 'NONE';
    if (curPitState !== 'STOPPING' && lastPitState === 'STOPPING') {
      pitReleaseTimer = 1.8;
    } else if (curPitState === 'STOPPING') {
      pitReleaseTimer = 0;
    } else if (pitReleaseTimer > 0) {
      pitReleaseTimer = Math.max(0, pitReleaseTimer - safeDt);
    }
    lastPitState = curPitState;
    const pitActive = curPitState === 'STOPPING' || pitReleaseTimer > 0.01;
    if (pitActive) {
      drawActivePitStopScene(ctx, mainCam, cameraCar, time, pitReleaseTimer, 'PAD');
    }

    // 4. Depth-Sorted Articulated 2026 F1 Cars (+ player car in CHASE only; cockpit.js draws TCAM/COCKPIT overlays!)
    collectVisibleCars(mainCam, cars, cameraCar, track, maxCarDraw, isChase);
    let pitBackDrawn = false;
    for (let i = 0; i < visibleCars.length; i++) {
      const v = visibleCars[i];
      const isSelf = v.car === cameraCar;
      const isSelfTCam = isSelf && isTCam;
      if (pitActive && isSelf && isChase && !pitBackDrawn) {
        drawActivePitStopScene(ctx, mainCam, cameraCar, time, pitReleaseTimer, 'BACK');
        pitBackDrawn = true;
      }
      restoreCarProjector(v);
      if (!isSelfTCam) {
        drawCarVFX(ctx, mainCam, v.car, v, wetness, time);
      }
      drawCar3D(ctx, mainCam, v.car, v, _tmpFog, fogDensity, wetness, time, false, isSelfTCam);
      if (pitActive && isSelf && isChase) {
        drawActivePitStopScene(ctx, mainCam, cameraCar, time, pitReleaseTimer, 'FRONT');
      }
    }
    // Fallback if cockpit mode (cameraCar not in visibleCars) or player car was outside loop
    if (pitActive && (!pitBackDrawn || !isChase)) {
      drawActivePitStopScene(ctx, mainCam, cameraCar, time, pitReleaseTimer, 'BACK');
      if (isChase) drawActivePitStopScene(ctx, mainCam, cameraCar, time, pitReleaseTimer, 'FRONT');
    }

    // Floating minimal broadcast driver tags (skip player car, max 4 closest rivals, zero ERS dots)
    placedTags.length = 0;
    for (let i = visibleCars.length - 1; i >= 0; i--) {
      const v = visibleCars[i];
      if (v.car === cameraCar) continue;
      restoreCarProjector(v);
      drawDriverTag(ctx, mainCam, v.car, v, wetness, time, placedTags);
    }

    // 5. Screen-Space Gravel Dust Plume (player off-track in gravel trap!)
    const onGravel = cameraCar && cameraCar.surface === 'GRAVEL' && (cameraCar.speed || 0) > 6;
    gravelDustBlend = lerp(gravelDustBlend, onGravel ? 1.0 : 0.0, clamp(safeDt * (onGravel ? 7.0 : 2.8), 0.08, 1.0));
    if (gravelDustBlend > 0.04) {
      drawPlayerGravelDust(ctx, width, height, gravelDustBlend, cameraCar?.speed || 0, time);
    }

    // 6. Screen-Space Rain Streaks & Subtle High-Speed Peripheral Mist in Heavy Rain
    if (wetness > 0.14 || rainRate > 0.05) {
      drawRainStreaks(ctx, width, height, wetness, rainRate, cameraCar?.speed || 0, cameraCar?.ay || 0, time);
    }
  }

  function renderMirror(ctx, x, y, w, h, side, cameraCar, cars, track, raceState) {
    if (!ctx || w <= 2 || h <= 2) return;
    const sgn = (side === 'left' || side === -1) ? -1 : 1;
    const qPreset = (raceState && raceState.qualityPreset) || null;
    const time = (raceState && Number.isFinite(raceState.time)) ? raceState.time : internalTime;
    const wetness = clamp((raceState && raceState.wetness) || 0, 0, 1);
    const preset = getSkyPreset(track);
    mirrorCam.sunAzimuth = (track && typeof track.sunAngle === 'number') ? track.sunAngle : preset.sunAzimuthDefault;
    mirrorCam.onGrid = Boolean(raceState && raceState.phase === 'LIGHTS');

    fillCameraBasis(mirrorCam, track, cameraCar, w, h, refSample, 0.016, null, true, sgn);
    const fogDensity = lerp(preset.fogDensityDry, preset.fogDensityWet, wetness) * 1.15;

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.translate(x, y);

    // 1. Mirror sky & horizon
    drawSkyAndHorizon(ctx, mirrorCam, preset, wetness, time, true, mirrorCam.inTunnel ? 0.72 : 0, 0, 0);

    // 2. Track ribbon behind player (decreasing s!)
    const s0 = mirrorCam.refS;
    const mSlices = qPreset?.id === 'LITE' ? Math.max(8, Math.floor(MIRROR_STEPS.length * 0.6)) : MIRROR_STEPS.length;
    for (let i = 0; i < mSlices; i++) {
      const dist = MIRROR_STEPS[i];
      populateSlice(mirrorSlices[i], mirrorCam, track, s0 - dist, dist, fogDensity, tmpSample);
    }
    renderTrackSlices(ctx, mirrorCam, mirrorSlices, mSlices, preset, wetness, track, raceState, time, true);

    // 3. Rival cars approaching from behind!
    collectVisibleCars(mirrorCam, cars, cameraCar, track, qPreset?.id === 'LITE' ? MIRROR_DRAW_DIST * 0.65 : MIRROR_DRAW_DIST);
    for (let i = 0; i < visibleCars.length; i++) {
      const v = visibleCars[i];
      restoreCarProjector(v);
      drawCar3D(ctx, mirrorCam, v.car, v, _tmpFog, fogDensity, wetness, time, true);
    }

    // 3b. Rear pit crew silhouettes flanking car inside mirrors during pit stops!
    const curPit = (cameraCar && cameraCar.pitState) || 'NONE';
    if (curPit === 'STOPPING' || pitReleaseTimer > 0.01) {
      drawMirrorPitCrew(ctx, w, h, sgn, cameraCar, time, curPit !== 'STOPPING');
    }

    // Subtle mirror glass reflection tint
    const gl = ctx.createLinearGradient(0, 0, w, h);
    gl.addColorStop(0, 'rgba(210, 232, 255, 0.10)');
    gl.addColorStop(0.5, 'rgba(255, 255, 255, 0.0)');
    gl.addColorStop(1, 'rgba(10, 14, 22, 0.18)');
    ctx.fillStyle = gl;
    ctx.fillRect(0, 0, w, h);

    ctx.restore();
  }

  return { render, renderMirror };
}
