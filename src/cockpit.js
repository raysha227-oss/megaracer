/**
 * FIA 2026-2027 Formula 1 Simulator — Hyper-Detailed Interactive Cockpit View
 * Zero-dependency pure ES module. Safe for modern browsers and Node.js ESM tests.
 *
 * Layered back-to-front over the 3D track projection:
 *   1. Front suspension wishbones, active dual-flap front wing & steering 18" tyres
 *   2. Tapered team-painted nosecone with crisp racing number & pitot/camera pods
 *   3. Wet spray mist particles & glowing front brake ducts
 *   4. Matte carbon-fiber monocoque tub, team pinstripe & alcantara cockpit padding
 *   5. Sleek 2026 central Halo pillar, arched upper hoop & F1 TV Halo glass glow
 *   6. Dual aerodynamic carbon rear-view mirrors with live renderer3d mirror feeds
 *   7. Rotating articulated butterfly F1 steering wheel, gloved hands, shift paddles,
 *      15-LED RPM strip, 3+3 flag/ERS LEDs, OLED telemetry display & 8 clickable controls
 */

import {
  ASSIST_MODES,
  BROADCAST_COLORS,
  CAR_CONSTANTS,
  DEPLOY_MODES,
  ERS_MODES,
  ERS_MODE_ORDER,
  REG_SPECS,
  TEAMS_2026,
  TYRE_COMPOUNDS,
} from './constants.js';

const DEG2RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;
const DEFAULT_REG = REG_SPECS.MIAMI_2026;
const DEFAULT_TEAM = TEAMS_2026[0];
const DEFAULT_DRIVER = DEFAULT_TEAM.drivers[0];

// Single source of truth for all interactive steering wheel controls (local wheelR units)
// Local origin (0, 0) = steering wheel hub center; +X right, +Y down.
// Inspired by real 2026 Mercedes F1 wheel: minimal raised-collar side switches + 3 bottom rotary dials.
const WHEEL_CONTROLS = [
  // Clean well-spaced raised-collar side airplane buttons
  { id: 'BST',  label: 'BST',  kind: 'button', x: -0.575, y: -0.255, r: 0.076, hitPad: 1.24, color: '#dc2626', collar: '#ef4444', ring: '#22c55e' },
  { id: 'AERO', label: 'AERO', kind: 'button', x:  0.575, y: -0.255, r: 0.076, hitPad: 1.24, color: '#db2777', collar: '#f43f8e', ring: '#a3e635' },
  { id: 'BOX',  label: 'BOX',  kind: 'button', x: -0.585, y: -0.025, r: 0.072, hitPad: 1.24, color: '#1d4ed8', collar: '#3b82f6', ring: '#facc15' },
  { id: 'MS',   label: 'MS',   kind: 'button', x:  0.585, y: -0.025, r: 0.072, hitPad: 1.24, color: '#1e293b', collar: '#64748b', ring: '#e2e8f0' },
  { id: 'BB-',  label: 'BB-',  kind: 'button', x: -0.545, y:  0.195, r: 0.064, hitPad: 1.26, color: '#b45309', collar: '#f59e0b', ring: '#fde68a' },
  { id: 'BB+',  label: 'BB+',  kind: 'button', x:  0.545, y:  0.195, r: 0.064, hitPad: 1.26, color: '#b45309', collar: '#f59e0b', ring: '#fde68a' },
  // 3 signature bottom rotary dials: Yellow (ERS), Blue (DIFF), Teal (BB)
  { id: 'ERS',  label: 'ERS',  kind: 'rotary', x: -0.255, y:  0.300, r: 0.090, hitPad: 1.22, color: '#eab308', accent: '#fde047', rimDark: '#713f12', labelBg: '#ca8a04', labelFg: '#09090b' },
  { id: 'DIFF', label: 'DIFF', kind: 'rotary', x:  0.000, y:  0.308, r: 0.090, hitPad: 1.22, color: '#2563eb', accent: '#93c5fd', rimDark: '#1e3a8a', labelBg: '#1d4ed8', labelFg: '#f8fafc' },
  { id: 'BB',   label: 'BB',   kind: 'rotary', x:  0.255, y:  0.300, r: 0.090, hitPad: 1.22, color: '#0d9488', accent: '#5eead4', rimDark: '#134e4a', labelBg: '#0f766e', labelFg: '#f8fafc' },
];

// Precomputed RPM shift strip LED colors (5 Green -> 5 Red -> 5 Blue)
const SHIFT_LED_COLORS = [
  '#22c55e', '#22c55e', '#22c55e', '#22c55e', '#22c55e',
  '#ef4444', '#ef4444', '#ef4444', '#ef4444', '#ef4444',
  '#3b82f6', '#3b82f6', '#3b82f6', '#3b82f6', '#3b82f6',
];
const SHIFT_LED_DIM = [
  '#0d2415', '#0d2415', '#0d2415', '#0d2415', '#0d2415',
  '#2a0e10', '#2a0e10', '#2a0e10', '#2a0e10', '#2a0e10',
  '#0c1c32', '#0c1c32', '#0c1c32', '#0c1c32', '#0c1c32',
];

const SPRAY_COUNT_PER_SIDE = 20;

function clamp(v, min, max) {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function finiteOr(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

function hexToRgba(hex, alpha) {
  if (typeof hex !== 'string') return `rgba(255,255,255,${alpha})`;
  let h = hex.trim();
  if (h.startsWith('rgba') || h.startsWith('rgb')) return h;
  if (h.startsWith('#')) h = h.slice(1);
  if (h.length === 3) {
    h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  }
  if (h.length !== 6) return `rgba(255,255,255,${alpha})`;
  const r = parseInt(h.slice(0, 2), 16) || 0;
  const g = parseInt(h.slice(2, 4), 16) || 0;
  const b = parseInt(h.slice(4, 6), 16) || 0;
  return `rgba(${r},${g},${b},${alpha})`;
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function extractControlId(val) {
  if (!val) return null;
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && typeof val.id === 'string') return val.id;
  return null;
}

function createCarbonTile() {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  const tile = document.createElement('canvas');
  tile.width = 12;
  tile.height = 12;
  const t = tile.getContext('2d');
  if (!t) return null;
  // Base dark weave
  t.fillStyle = '#121418';
  t.fillRect(0, 0, 12, 12);
  // 2x2 twill carbon diagonals
  const cells = [
    [0, 0, '#1e2228'], [3, 0, '#171a20'], [6, 0, '#0f1114'], [9, 0, '#191d23'],
    [0, 3, '#171a20'], [3, 3, '#1f242b'], [6, 3, '#181c22'], [9, 3, '#0e1014'],
    [0, 6, '#0f1114'], [3, 6, '#171a20'], [6, 6, '#20252c'], [9, 6, '#181b21'],
    [0, 9, '#191d23'], [3, 9, '#0f1114'], [6, 9, '#171a20'], [9, 9, '#1d2229'],
  ];
  for (let i = 0; i < cells.length; i++) {
    t.fillStyle = cells[i][2];
    t.fillRect(cells[i][0], cells[i][1], 3, 3);
  }
  // Subtle micro-gloss highlight threads
  t.fillStyle = 'rgba(255,255,255,0.04)';
  t.fillRect(0, 0, 3, 1);
  t.fillRect(3, 3, 3, 1);
  t.fillRect(6, 6, 3, 1);
  t.fillRect(9, 9, 3, 1);
  return tile;
}

function createAlcantaraTile() {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  const tile = document.createElement('canvas');
  tile.width = 24;
  tile.height = 24;
  const t = tile.getContext('2d');
  if (!t) return null;
  t.fillStyle = '#181a1f';
  t.fillRect(0, 0, 24, 24);
  // Deterministic suede micro-stipple (no Math.random flicker across reloads)
  let seed = 1337;
  for (let i = 0; i < 160; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const x = seed % 24;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const y = seed % 24;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const bright = (seed & 1) === 0;
    t.fillStyle = bright ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.22)';
    t.fillRect(x, y, 1, 1);
  }
  return tile;
}

function getTyreTempColor(temp, compound) {
  const minOpt = compound ? compound.optTempMin : 88;
  const maxOpt = compound ? compound.optTempMax : 112;
  if (!Number.isFinite(temp)) return '#22c55e';
  if (temp < minOpt - 16) return '#3b82f6';
  if (temp < minOpt - 4) return '#38bdf8';
  if (temp <= maxOpt) return '#22c55e';
  if (temp <= maxOpt + 12) return '#f59e0b';
  if (temp <= maxOpt + 24) return '#f97316';
  return '#ef4444';
}

function computeMirrorWarnings(car, cars, track) {
  let warnLeft = 0;  // 0=none, 1=closing amber, 2=alongside red, 3=blue flag
  let warnRight = 0;
  if (!car || !Array.isArray(cars) || cars.length < 2) {
    return { warnLeft, warnRight };
  }
  const len = finiteOr(track?.length, 0);
  const myS = finiteOr(car.s, 0);
  const myD = finiteOr(car.d, 0);
  for (let i = 0; i < cars.length; i++) {
    const other = cars[i];
    if (!other || other === car || other.id === car.id) continue;
    let ds = myS - finiteOr(other.s, 0); // positive means other is BEHIND me
    if (len > 100) {
      while (ds > len * 0.5) ds -= len;
      while (ds < -len * 0.5) ds += len;
    }
    if (ds < -2.2 || ds > 26) continue;
    const dd = finiteOr(other.d, 0) - myD; // <0 left, >0 right
    if (Math.abs(dd) > 7.5) continue;
    const sev = car.blueFlag && ds < 18
      ? 3
      : ds < 7.5
        ? 2
        : 1;
    if (dd <= 0.4) {
      if (sev > warnLeft) warnLeft = sev;
    }
    if (dd >= -0.4) {
      if (sev > warnRight) warnRight = sev;
    }
  }
  return { warnLeft, warnRight };
}

function updateLayout(out, width, height) {
  const aspect = width / Math.max(1, height);
  const isNarrow = width < 600 || aspect < 0.9;
  const cx = width * 0.5;

  // Steering wheel dimensions: crisp wide OLED + 3 dials, cleanly clear of bottom .key-legend
  const wheelR = isNarrow
    ? Math.min(width * 0.37, height * 0.195)
    : Math.min(width * 0.156, height * 0.244);
  const wheelX = cx;
  const wheelY = isNarrow
    ? height - wheelR * 0.56 - 38
    : height - wheelR * 0.55 - 40;

  // Nosecone & chassis horizon anchor (wide uncluttered forward track view)
  const noseBaseY = wheelY - wheelR * 0.44;
  const noseTipY = isNarrow ? height * 0.648 : height * 0.616;
  const noseBaseHalfW = isNarrow ? width * 0.118 : Math.min(width * 0.044, height * 0.080);
  const noseTipHalfW = isNarrow ? width * 0.036 : Math.min(width * 0.0145, height * 0.027);

  // Front 18" narrow 2026 tyres — big rounded matte crowns peeking forward left & right (no 2025 eyebrows)
  const tyreTrackX = isNarrow ? width * 0.345 : Math.min(width * 0.258, height * 0.460);
  const tyreY = isNarrow ? height * 0.688 : height * 0.656;
  const tyreH = isNarrow ? height * 0.145 : height * 0.178;
  const tyreW = tyreH * 0.68;

  // Active front wing (sleek low curved gull-wing forward/outboard of nose tip)
  const wingY = isNarrow ? height * 0.665 : height * 0.642;
  const wingSpanHalf = isNarrow ? width * 0.455 : tyreTrackX + tyreW * 0.46;

  // Slim binocular Halo pillar with smooth flared Y-junction into sweeping upper arch
  const haloBaseHalfW = Math.max(4.6, width * 0.0064);
  const haloMidHalfW = Math.max(2.7, width * 0.0036);
  const haloTopY = Math.max(4, height * 0.012);
  const haloCrownHalfW = isNarrow ? width * 0.45 : width * 0.46;
  const haloArchEndY = isNarrow ? height * 0.098 : height * 0.132;

  // Rear-view mirrors (outboard, slim aerodynamic carbon housings)
  const mirrorW = isNarrow
    ? clamp(width * 0.21, 60, 102)
    : clamp(width * 0.114, 98, 182);
  const mirrorH = mirrorW * (isNarrow ? 0.42 : 0.355);
  const mirrorEdgeX = isNarrow
    ? width * 0.022
    : clamp(width * 0.022, 16, 48);
  const mirrorY = isNarrow ? height * 0.525 : height * 0.514;

  // Low-slung sculpted monocoque cockpit tub coaming edge
  const tubTopY = isNarrow ? height * 0.778 : height * 0.742;

  out.width = width;
  out.height = height;
  out.aspect = aspect;
  out.isNarrow = isNarrow;
  out.cx = cx;
  out.wheelR = wheelR;
  out.wheelX = wheelX;
  out.wheelY = wheelY;
  out.noseBaseY = noseBaseY;
  out.noseTipY = noseTipY;
  out.noseBaseHalfW = noseBaseHalfW;
  out.noseTipHalfW = noseTipHalfW;
  out.tyreTrackX = tyreTrackX;
  out.tyreY = tyreY;
  out.tyreW = tyreW;
  out.tyreH = tyreH;
  out.wingY = wingY;
  out.wingSpanHalf = wingSpanHalf;
  out.haloBaseHalfW = haloBaseHalfW;
  out.haloMidHalfW = haloMidHalfW;
  out.haloTopY = haloTopY;
  out.haloCrownHalfW = haloCrownHalfW;
  out.haloArchEndY = haloArchEndY;
  out.mirrorW = mirrorW;
  out.mirrorH = mirrorH;
  out.mirrorEdgeX = mirrorEdgeX;
  out.mirrorY = mirrorY;
  out.tubTopY = tubTopY;
}

export function createCockpit() {
  const layout = {};
  updateLayout(layout, 1280, 720);

  let patternCtx = null;
  let carbonTile = null;
  let alcantaraTile = null;
  let carbonPattern = null;
  let alcantaraPattern = null;

  // Persistent smoothed visual state (no per-frame allocations)
  let gLatSmooth = 0;
  let gLonSmooth = 0;
  let heaveSmooth = 0;
  let wheelSpinPhase = 0;
  let haloPulsePhase = 0;
  let shiftLedPhase = 0;
  let deltaSmooth = 0;
  let lastGear = 1;
  let lastShiftDir = 1; // +1 upshift, -1 downshift
  let hasRenderedOnce = false;
  let lastMirrorWarnTick = 0;
  let cachedWarnLeft = 0;
  let cachedWarnRight = 0;

  // Pre-allocated spray particle pools for left & right front tyres
  const sprayPool = [];
  for (let i = 0; i < SPRAY_COUNT_PER_SIDE * 2; i++) {
    const side = i < SPRAY_COUNT_PER_SIDE ? -1 : 1;
    const frac = (i % SPRAY_COUNT_PER_SIDE) / SPRAY_COUNT_PER_SIDE;
    sprayPool.push({
      side,
      life: frac,
      xOff: ((i * 73) % 100) / 100 - 0.5,
      yOff: ((i * 37) % 100) / 100,
      size: 0.65 + (((i * 19) % 10) / 10) * 0.9,
      drift: ((i * 53) % 100) / 100 - 0.5,
    });
  }

  function ensurePatterns(ctx) {
    if (patternCtx === ctx) return;
    patternCtx = ctx;
    if (typeof ctx.createPattern !== 'function') {
      carbonPattern = null;
      alcantaraPattern = null;
      return;
    }
    if (!carbonTile) carbonTile = createCarbonTile();
    if (!alcantaraTile) alcantaraTile = createAlcantaraTile();
    carbonPattern = carbonTile ? ctx.createPattern(carbonTile, 'repeat') : null;
    alcantaraPattern = alcantaraTile ? ctx.createPattern(alcantaraTile, 'repeat') : null;
  }

  function fillCarbon(ctx, fallback = '#14171c', fillRule) {
    ctx.fillStyle = carbonPattern || fallback;
    if (fillRule) ctx.fill(fillRule);
    else ctx.fill();
  }

  function fillAlcantara(ctx, fallback = '#191b20') {
    ctx.fillStyle = alcantaraPattern || fallback;
    ctx.fill();
  }

  function drawActiveFrontWing(ctx, L, car, team, shiftX, shiftY) {
    const aeroOpen = clamp(finiteOr(car.aeroOpen, 0), 0, 1);
    const wingDmg = clamp(finiteOr(car.wingDamage, 0), 0, 1);
    const wingY = L.wingY + shiftY;
    const span = L.wingSpanHalf;
    const cx = L.cx + shiftX;
    const aeroAccent = aeroOpen > 0.12 ? BROADCAST_COLORS.straightPink : null;

    for (let side = -1; side <= 1; side += 2) {
      ctx.save();
      const innerX = cx + side * (L.noseTipHalfW * 0.85);
      const outerX = cx + side * span;
      // Asymmetric bend/droop on outer damaged flap & endplate when wingDamage > 0.25
      const dmgNorm = wingDmg > 0.25 ? (wingDmg - 0.25) / 0.75 : 0;
      const dmgBendY = dmgNorm * (side > 0 ? 1.0 : 0.45);

      // Shadow cast onto road underneath wing
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.beginPath();
      ctx.moveTo(innerX, wingY + 12);
      ctx.lineTo(outerX, wingY + 18);
      ctx.lineTo(outerX - side * 8, wingY + 30);
      ctx.lineTo(innerX, wingY + 22);
      ctx.closePath();
      ctx.fill();

      // Main fixed lower plane (sleek sculpted gull-wing sweep)
      const mainH = Math.max(6.2, L.tyreH * 0.072);
      const bendPx = dmgBendY * mainH * 1.15;
      ctx.beginPath();
      ctx.moveTo(innerX, wingY + mainH * 0.55);
      ctx.quadraticCurveTo(
        lerp(innerX, outerX, 0.50),
        wingY + mainH * 0.12,
        outerX,
        wingY + mainH * 0.72 + bendPx * 0.35
      );
      ctx.lineTo(outerX, wingY + mainH * 1.38 + bendPx * 0.35);
      ctx.quadraticCurveTo(
        lerp(innerX, outerX, 0.50),
        wingY + mainH * 0.92,
        innerX,
        wingY + mainH * 1.20
      );
      ctx.closePath();
      const mainGrad = ctx.createLinearGradient(0, wingY, 0, wingY + mainH * 1.5);
      mainGrad.addColorStop(0, '#222730');
      mainGrad.addColorStop(0.5, team.wing || '#101318');
      mainGrad.addColorStop(1, '#07080b');
      ctx.fillStyle = mainGrad;
      ctx.fill();

      // Dual Active Aero Upper Flaps — sleek tapered profile flattening in Straight Mode
      const flapLift1 = lerp(mainH * 1.35, mainH * 0.44, aeroOpen);
      const flapLift2 = lerp(mainH * 2.05, mainH * 0.76, aeroOpen);
      const slotGap1 = lerp(1.6, 4.4, aeroOpen);
      const slotGap2 = lerp(1.4, 3.8, aeroOpen);
      const flapStartX = cx + side * (L.noseTipHalfW * 1.05);
      const flapEndX = outerX - side * (L.tyreW * 0.08);

      // Flap 1 (mid element)
      ctx.beginPath();
      ctx.moveTo(flapStartX, wingY + mainH * 0.32 - slotGap1 * 0.35);
      ctx.quadraticCurveTo(
        lerp(flapStartX, flapEndX, 0.46),
        wingY - flapLift1 * 0.65,
        flapEndX,
        wingY + mainH * 0.25 - flapLift1 * 0.30 + bendPx * 0.55
      );
      ctx.lineTo(flapEndX, wingY + mainH * 0.55 - slotGap1 * 0.18 + bendPx * 0.55);
      ctx.quadraticCurveTo(
        lerp(flapStartX, flapEndX, 0.46),
        wingY + mainH * 0.12 - slotGap1 * 0.52,
        flapStartX,
        wingY + mainH * 0.60
      );
      ctx.closePath();
      const f1Grad = ctx.createLinearGradient(0, wingY - flapLift1, 0, wingY + mainH);
      f1Grad.addColorStop(0, '#2a303a');
      f1Grad.addColorStop(0.55, '#13171e');
      f1Grad.addColorStop(1, '#080a0e');
      ctx.fillStyle = f1Grad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 0.7;
      ctx.stroke();

      // Flap 2 (top active aero trailing flap — bends noticeably under wingDamage!)
      ctx.beginPath();
      ctx.moveTo(flapStartX + side * 4, wingY - flapLift1 * 0.24 - slotGap2 * 0.35);
      ctx.quadraticCurveTo(
        lerp(flapStartX, flapEndX, 0.44),
        wingY - flapLift2 * 0.80 + bendPx * 0.18,
        flapEndX - side * 4,
        wingY - flapLift2 * 0.34 + bendPx
      );
      ctx.lineTo(flapEndX - side * 4, wingY - flapLift1 * 0.10 - slotGap2 * 0.22 + bendPx);
      ctx.quadraticCurveTo(
        lerp(flapStartX, flapEndX, 0.44),
        wingY - flapLift1 * 0.56 - slotGap2 * 0.52 + bendPx * 0.18,
        flapStartX + side * 4,
        wingY - slotGap2 * 0.18
      );
      ctx.closePath();
      const f2Grad = ctx.createLinearGradient(0, wingY - flapLift2, 0, wingY);
      f2Grad.addColorStop(0, hexToRgba(team.accent || '#38bdf8', 0.85));
      f2Grad.addColorStop(0.24, team.primary || '#334155');
      f2Grad.addColorStop(1, '#0d1015');
      ctx.fillStyle = f2Grad;
      ctx.fill();

      // Subtle pink/magenta F1 2026 active aero glint when Straight Mode open/transitioning
      if (aeroAccent) {
        ctx.strokeStyle = hexToRgba(aeroAccent, 0.28 + aeroOpen * 0.62);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(flapStartX + side * 4, wingY - flapLift1 * 0.26 - slotGap2 * 0.35);
        ctx.quadraticCurveTo(
          lerp(flapStartX, flapEndX, 0.42),
          wingY - flapLift2 * 0.86 + bendPx * 0.18,
          flapEndX - side * 4,
          wingY - flapLift2 * 0.42 + bendPx
        );
        ctx.stroke();
      }

      // Active Aero hydraulic actuator pod midway across wing
      const podX = lerp(flapStartX, flapEndX, 0.36);
      const podTopY = wingY - flapLift2 * 0.72 + bendPx * 0.1;
      const podBotY = wingY + mainH * 0.55;
      ctx.fillStyle = '#0c0e12';
      ctx.fillRect(podX - 2.6, podTopY, 5.2, Math.max(4, podBotY - podTopY));
      ctx.strokeStyle = aeroOpen > 0.25 ? hexToRgba(BROADCAST_COLORS.straightPink, 0.7) : 'rgba(226,232,240,0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(podX, podTopY + 1);
      ctx.lineTo(podX, podBotY - 1);
      ctx.stroke();

      // Sculpted curved 2026 Endplate with team accent trim
      const epW = Math.max(5.5, L.tyreW * 0.085);
      const epTop = wingY - mainH * 1.9 + bendPx * 0.65;
      const epBot = wingY + mainH * 1.75 + bendPx * 0.3;
      ctx.beginPath();
      ctx.moveTo(outerX - side * epW * 0.2, epBot);
      ctx.quadraticCurveTo(outerX + side * epW * 1.25, lerp(epBot, epTop, 0.42), outerX + side * epW * 0.55, epTop);
      ctx.lineTo(outerX - side * epW * 0.75, epTop + 4);
      ctx.quadraticCurveTo(outerX + side * epW * 0.1, lerp(epBot, epTop, 0.5), outerX - side * epW * 0.9, epBot - 2);
      ctx.closePath();
      const epGrad = ctx.createLinearGradient(outerX - epW, 0, outerX + epW, 0);
      epGrad.addColorStop(0, '#101318');
      epGrad.addColorStop(0.5, team.secondary || '#1e242c');
      epGrad.addColorStop(1, '#2f3642');
      ctx.fillStyle = epGrad;
      ctx.fill();
      ctx.strokeStyle = hexToRgba(team.accent || '#38bdf8', dmgNorm > 0.2 ? 0.45 : 0.85);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(outerX + side * epW * 0.55, epTop + 2);
      ctx.quadraticCurveTo(outerX + side * epW * 1.05, lerp(epBot, epTop, 0.45), outerX - side * epW * 0.1, epBot - 2);
      ctx.stroke();

      // Cracked carbon fracture & scuff marks when car.wingDamage > 0.25
      if (dmgNorm > 0) {
        const crackAlpha = clamp(0.45 + dmgNorm * 0.5, 0, 0.95);
        // Jagged crack across outer Flap 2 & main plane
        const cxCrack = lerp(flapStartX, flapEndX, 0.76);
        const cyCrack = wingY - flapLift2 * 0.55 + bendPx * 0.65;
        ctx.strokeStyle = `rgba(10,12,16,${crackAlpha})`;
        ctx.lineWidth = Math.max(1.2, 1.8 * dmgNorm);
        ctx.beginPath();
        ctx.moveTo(cxCrack - side * 5, cyCrack - 3);
        ctx.lineTo(cxCrack + side * 2, cyCrack + 4);
        ctx.lineTo(cxCrack - side * 1, cyCrack + 10);
        ctx.lineTo(cxCrack + side * 6, cyCrack + 16);
        ctx.stroke();

        // Raw frayed carbon highlight along crack edge
        ctx.strokeStyle = `rgba(226,232,240,${crackAlpha * 0.65})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(cxCrack - side * 4, cyCrack - 3);
        ctx.lineTo(cxCrack + side * 3, cyCrack + 4);
        ctx.lineTo(cxCrack, cyCrack + 10);
        ctx.stroke();

        // Scuffed paint abrasions on endplate outer edge
        ctx.strokeStyle = `rgba(203,213,225,${0.32 + dmgNorm * 0.42})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(outerX + side * epW * 0.35, epTop + mainH * 0.4);
        ctx.lineTo(outerX - side * epW * 0.5, epTop + mainH * 1.1);
        ctx.moveTo(outerX + side * epW * 0.45, lerp(epTop, epBot, 0.55));
        ctx.lineTo(outerX - side * epW * 0.4, lerp(epTop, epBot, 0.72));
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  function drawSuspension(ctx, L, car, steerAngle, shiftX, shiftY) {
    const cx = L.cx + shiftX;
    const baseY = L.noseTipY + shiftY;
    const steerLatPx = Math.sin(steerAngle) * L.tyreW * 0.28;

    for (let side = -1; side <= 1; side += 2) {
      const wheelCenterX = cx + side * L.tyreTrackX;
      const wheelInnerX = wheelCenterX - side * (L.tyreW * 0.45);
      const wheelCenterY = L.tyreY + shiftY + (steerAngle * side) * 2.5;

      const chassisUpperFwdX = cx + side * (L.noseTipHalfW * 1.15);
      const chassisUpperRearX = cx + side * (L.noseBaseHalfW * 0.92);
      const chassisUpperFwdY = baseY + 14;
      const chassisUpperRearY = L.noseBaseY + shiftY - 4;

      const chassisLowerFwdX = cx + side * (L.noseTipHalfW * 1.08);
      const chassisLowerRearX = cx + side * (L.noseBaseHalfW * 0.88);
      const chassisLowerFwdY = baseY + 34;
      const chassisLowerRearY = L.noseBaseY + shiftY + 16;

      const knuckleTopX = wheelInnerX + steerLatPx * 0.35;
      const knuckleTopY = wheelCenterY - L.tyreH * 0.14;
      const knuckleBotX = wheelInnerX - steerLatPx * 0.25;
      const knuckleBotY = wheelCenterY + L.tyreH * 0.18;

      const carbonW = Math.max(3.6, L.tyreW * 0.068);

      // Lower wishbone (clean matte carbon aero fairing)
      ctx.strokeStyle = 'rgba(9,11,15,0.92)';
      ctx.lineCap = 'round';
      ctx.lineWidth = carbonW * 1.0;
      ctx.beginPath();
      ctx.moveTo(chassisLowerFwdX, chassisLowerFwdY);
      ctx.lineTo(knuckleBotX, knuckleBotY);
      ctx.moveTo(chassisLowerRearX, chassisLowerRearY);
      ctx.lineTo(knuckleBotX, knuckleBotY + 2);
      ctx.stroke();

      // Steering track rod (moves dynamically with steerAngle!)
      const rodChassisX = cx + side * (L.noseTipHalfW * 1.25) + steerLatPx * 0.42;
      const rodChassisY = lerp(chassisUpperFwdY, chassisLowerFwdY, 0.52);
      const rodWheelX = wheelInnerX + steerLatPx * 0.72;
      const rodWheelY = wheelCenterY - L.tyreH * 0.02;
      ctx.strokeStyle = '#2c3542';
      ctx.lineWidth = Math.max(2.0, carbonW * 0.48);
      ctx.beginPath();
      ctx.moveTo(rodChassisX, rodChassisY);
      ctx.lineTo(rodWheelX, rodWheelY);
      ctx.stroke();

      // Upper wishbone (exposed matte carbon aero shroud)
      ctx.strokeStyle = '#111419';
      ctx.lineWidth = carbonW * 1.18;
      ctx.beginPath();
      ctx.moveTo(chassisUpperFwdX, chassisUpperFwdY);
      ctx.lineTo(knuckleTopX, knuckleTopY);
      ctx.moveTo(chassisUpperRearX, chassisUpperRearY);
      ctx.lineTo(knuckleTopX, knuckleTopY + 1.5);
      ctx.stroke();

      // Subtle specular carbon top ridge highlights
      ctx.strokeStyle = 'rgba(190,205,225,0.22)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(chassisUpperFwdX, chassisUpperFwdY - 1.1);
      ctx.lineTo(knuckleTopX, knuckleTopY - 1.1);
      ctx.moveTo(chassisUpperRearX, chassisUpperRearY - 1.1);
      ctx.lineTo(knuckleTopX, knuckleTopY + 0.4);
      ctx.stroke();

      // Diagonal pushrod strut (front lower upright -> top bulkhead)
      const pushTopX = cx + side * (L.noseTipHalfW * 1.44);
      const pushTopY = chassisUpperFwdY - 3;
      ctx.strokeStyle = '#0d0f13';
      ctx.lineWidth = Math.max(2.8, carbonW * 0.68);
      ctx.beginPath();
      ctx.moveTo(pushTopX, pushTopY);
      ctx.lineTo(knuckleBotX, knuckleBotY - L.tyreH * 0.08);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.20)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(pushTopX, pushTopY - 0.8);
      ctx.lineTo(knuckleBotX, knuckleBotY - L.tyreH * 0.08 - 0.8);
      ctx.stroke();

      // Inner carbon upright / titanium clevis joint
      ctx.fillStyle = '#1b2028';
      ctx.beginPath();
      ctx.arc(knuckleTopX, knuckleTopY, carbonW * 0.66, 0, TWO_PI);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.2)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
  }

  function drawFrontTyres(ctx, L, car, steerAngle, wetness, shiftX, shiftY) {
    const compoundKey = car.tyreCompound && TYRE_COMPOUNDS[car.tyreCompound] ? car.tyreCompound : 'MEDIUM';
    const compound = TYRE_COMPOUNDS[compoundKey];
    const isTreaded = compoundKey === 'INTER' || compoundKey === 'WET';
    const isWet = compoundKey === 'WET';
    const brakeTempF = finiteOr(car.brakeTempF, 260);
    const brakeInput = clamp(finiteOr(car.brake, 0), 0, 1);
    const brakeGlowNorm = clamp(
      Math.max((brakeTempF - 350) / 520, brakeInput * clamp(finiteOr(car.speed, 0) / 60, 0, 1) * 0.88),
      0,
      1
    );

    const cx = L.cx + shiftX;
    const tyreW = L.tyreW;
    const tyreH = L.tyreH;
    const halfW = tyreW * 0.5;
    const halfH = tyreH * 0.5;
    const sinSteer = Math.sin(steerAngle);
    const cosSteer = Math.cos(steerAngle);

    for (let side = -1; side <= 1; side += 2) {
      const cornerObj = side < 0 ? car.tyres?.fl : car.tyres?.fr;
      const wear = clamp(finiteOr(cornerObj?.wear, 0), 0, 1);
      const lockup = Boolean(cornerObj?.lockup);

      // Turning pivot offset: steering right shifts tyre slightly right & rotates top edge right
      const baseX = cx + side * L.tyreTrackX + sinSteer * tyreW * 0.14;
      const baseY = L.tyreY + shiftY + side * sinSteer * tyreH * 0.04;

      // Ground shadow under tyre
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.beginPath();
      ctx.ellipse(baseX + side * 4, baseY + halfH * 0.86, halfW * 1.15, halfH * 0.24, 0, 0, TWO_PI);
      ctx.fill();
      ctx.restore();

      // Inner brake duct & glowing carbon brake disc peeking on the chassis-facing side
      // Opens more visibly when steering exposes the inside of that wheel!
      const ductOpen = side * sinSteer > 0 ? 1.35 : 0.72;
      const ductX = baseX - side * (halfW * 0.86 + ductOpen * 4);
      const ductY = baseY + halfH * 0.06;
      const ductRx = Math.max(5, tyreW * 0.11 * ductOpen);
      const ductRy = halfH * 0.44;
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(ductX, ductY, ductRx, ductRy, 0, 0, TWO_PI);
      ctx.fillStyle = '#0d0f13';
      ctx.fill();
      ctx.strokeStyle = '#2b323d';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Glowing brake disc/caliper heat inside inner barrel!
      if (brakeGlowNorm > 0.04) {
        const glowGrad = ctx.createRadialGradient(
          ductX, ductY, ductRx * 0.1,
          ductX, ductY, ductRx * 2.1
        );
        glowGrad.addColorStop(0, `rgba(255,220,120,${brakeGlowNorm * 0.95})`);
        glowGrad.addColorStop(0.38, `rgba(255,95,20,${brakeGlowNorm * 0.78})`);
        glowGrad.addColorStop(1, 'rgba(255,40,0,0)');
        ctx.fillStyle = glowGrad;
        ctx.beginPath();
        ctx.ellipse(ductX, ductY, ductRx * 2.0, ductRy * 1.15, 0, 0, TWO_PI);
        ctx.fill();

        ctx.strokeStyle = `rgba(255,190,85,${brakeGlowNorm * 0.95})`;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.ellipse(ductX, ductY, ductRx * 0.72, ductRy * 0.62, 0, 0, TWO_PI);
        ctx.stroke();
      }
      ctx.restore();

      // Main 18" Tyre Body transformed by steering yaw shear + subtle foreshortening
      ctx.save();
      ctx.translate(baseX, baseY);
      // Negative c-shear shifts top edge (-Y, forward of wheel) RIGHT (+X) when steerAngle > 0!
      const shearX = -sinSteer * 1.18;
      const scaleX = lerp(1.0, 1.09, Math.abs(sinSteer)) * lerp(0.95, 1.0, cosSteer);
      ctx.transform(scaleX, 0, shearX, 1.0, 0, 0);

      // Big rounded matte 18" front tyre crown silhouette (no 2025 eyebrow wheel arches in 2026!)
      ctx.beginPath();
      ctx.moveTo(-halfW, halfH * 0.88);
      ctx.lineTo(-halfW, -halfH * 0.18);
      ctx.bezierCurveTo(-halfW, -halfH * 0.96, -halfW * 0.42, -halfH * 1.06, 0, -halfH * 1.06);
      ctx.bezierCurveTo(halfW * 0.42, -halfH * 1.06, halfW, -halfH * 0.96, halfW, -halfH * 0.18);
      ctx.lineTo(halfW, halfH * 0.88);
      ctx.quadraticCurveTo(0, halfH * 1.02, -halfW, halfH * 0.88);
      ctx.closePath();

      ctx.save();
      ctx.clip();

      // Matte racing rubber shading (deep rounded charcoal dome, soft sky crown highlight)
      const rubGrad = ctx.createLinearGradient(-halfW, 0, halfW, 0);
      rubGrad.addColorStop(0.0, '#090a0d');
      rubGrad.addColorStop(0.18, '#171a20');
      rubGrad.addColorStop(0.42, '#272c33');
      rubGrad.addColorStop(0.60, '#22262d');
      rubGrad.addColorStop(0.84, '#14171c');
      rubGrad.addColorStop(1.0, '#08090c');
      ctx.fillStyle = rubGrad;
      ctx.fillRect(-halfW, -halfH * 1.1, tyreW, tyreH * 1.15);

      // Rounded crown dome sky-reflection roll-off
      const domeGrad = ctx.createRadialGradient(
        -side * halfW * 0.12, -halfH * 0.48, halfW * 0.08,
        0, -halfH * 0.25, tyreH * 0.85
      );
      domeGrad.addColorStop(0.0, 'rgba(255,255,255,0.16)');
      domeGrad.addColorStop(0.32, 'rgba(255,255,255,0.05)');
      domeGrad.addColorStop(0.75, 'rgba(0,0,0,0.28)');
      domeGrad.addColorStop(1.0, 'rgba(0,0,0,0.72)');
      ctx.fillStyle = domeGrad;
      ctx.fillRect(-halfW, -halfH * 1.1, tyreW, tyreH * 1.15);

      // Subtle rolling tread / rubber sheen horizontal bands driven by wheelSpinPhase
      const phaseNorm = ((wheelSpinPhase % TWO_PI) + TWO_PI) % TWO_PI / TWO_PI;
      const bandCount = isTreaded ? 9 : 5;
      for (let b = -1; b <= bandCount; b++) {
        const py = -halfH + (((b + phaseNorm) / bandCount) * tyreH);
        if (isTreaded) {
          ctx.strokeStyle = isWet ? 'rgba(6,8,12,0.88)' : 'rgba(8,10,14,0.72)';
          ctx.lineWidth = isWet ? Math.max(2.6, tyreH * 0.032) : Math.max(1.8, tyreH * 0.022);
          ctx.beginPath();
          ctx.moveTo(-halfW * 0.90, py + 7);
          ctx.lineTo(0, py - 4);
          ctx.lineTo(halfW * 0.90, py + 7);
          ctx.stroke();

          ctx.strokeStyle = 'rgba(180,200,220,0.07)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(-halfW * 0.82, py + 4);
          ctx.lineTo(0, py - 6);
          ctx.lineTo(halfW * 0.82, py + 4);
          ctx.stroke();
        } else {
          ctx.fillStyle = `rgba(255,255,255,${0.015 + wear * 0.025})`;
          ctx.fillRect(-halfW * 0.78, py, tyreW * 0.78, Math.max(1.2, tyreH * 0.02));
        }
      }

      // Wet specular sheen streak along tyre crown when track damp/wet
      if (wetness > 0.08) {
        ctx.fillStyle = `rgba(185,220,255,${clamp(wetness * 0.30, 0, 0.28)})`;
        ctx.fillRect(-halfW * 0.28, -halfH * 1.1, halfW * 0.52, tyreH * 1.15);
      }

      // Lockup smoke scuff flash on center contact crown
      if (lockup) {
        ctx.fillStyle = 'rgba(235,240,250,0.26)';
        ctx.fillRect(-halfW * 0.36, -halfH * 0.18, tyreW * 0.36, halfH * 0.65);
      }

      // Razor-thin curved Pirelli compound ring tucked cleanly along inner shoulder arc
      const innerEdgeX = -side * (halfW - 3.0);
      const innerCurveX = -side * (halfW - 5.2);
      ctx.strokeStyle = hexToRgba(compound.ringColor, 0.92);
      ctx.lineWidth = Math.max(1.3, tyreW * 0.021);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(innerEdgeX, -halfH * 0.66);
      ctx.quadraticCurveTo(innerCurveX, 0, innerEdgeX, halfH * 0.66);
      ctx.stroke();

      // Whisper-thin faint outer shoulder compound glint
      const outerEdgeX = side * (halfW - 2.4);
      const outerCurveX = side * (halfW - 3.8);
      ctx.strokeStyle = hexToRgba(compound.ringColor, 0.38);
      ctx.lineWidth = Math.max(1.0, tyreW * 0.014);
      ctx.beginPath();
      ctx.moveTo(outerEdgeX, -halfH * 0.50);
      ctx.quadraticCurveTo(outerCurveX, 0, outerEdgeX, halfH * 0.50);
      ctx.stroke();

      // Subtle central wear stripe darkening when rubber approaches cliff
      if (wear > 0.35) {
        ctx.fillStyle = `rgba(115,112,108,${(wear - 0.35) * 0.24})`;
        ctx.fillRect(-halfW * 0.40, -halfH * 1.1, tyreW * 0.40, tyreH * 1.15);
      }

      ctx.restore(); // unclip tyre interior

      // Subtle crisp rim highlight around rounded dome crown
      ctx.beginPath();
      ctx.moveTo(-halfW, halfH * 0.88);
      ctx.lineTo(-halfW, -halfH * 0.18);
      ctx.bezierCurveTo(-halfW, -halfH * 0.96, -halfW * 0.42, -halfH * 1.06, 0, -halfH * 1.06);
      ctx.bezierCurveTo(halfW * 0.42, -halfH * 1.06, halfW, -halfH * 0.96, halfW, -halfH * 0.18);
      ctx.lineTo(halfW, halfH * 0.88);
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1.0;
      ctx.stroke();

      ctx.restore();
    }
  }

  function drawWetSpray(ctx, L, car, wetness, dt, shiftX, shiftY) {
    const sprayIntensity = clamp(Math.max(wetness * 0.9, finiteOr(car.sprayLevel, 0)), 0, 1);
    const speedFactor = clamp((finiteOr(car.speed, 0) - 8) / 68, 0, 1);
    const level = sprayIntensity * speedFactor;
    if (level < 0.04) return;

    const rate = 1.6 + speedFactor * 2.8;
    const cx = L.cx + shiftX;

    ctx.save();
    for (let i = 0; i < sprayPool.length; i++) {
      const p = sprayPool[i];
      p.life += dt * rate * (0.75 + p.size * 0.35);
      if (p.life >= 1) p.life -= Math.floor(p.life);

      const age = p.life;
      const alpha = Math.sin(age * Math.PI) * level * 0.28;
      if (alpha < 0.01) continue;

      const startX = cx + p.side * (L.tyreTrackX + p.xOff * L.tyreW * 0.65);
      const startY = L.tyreY + shiftY - L.tyreH * 0.35 + p.yOff * L.tyreH * 0.25;
      const x = startX + p.side * (age * L.tyreW * 1.15) + p.drift * age * 45;
      const y = startY - age * L.tyreH * 0.92;
      const radius = (L.tyreW * 0.16 + age * L.tyreW * 0.52) * p.size;

      const grad = ctx.createRadialGradient(x, y, radius * 0.1, x, y, radius);
      grad.addColorStop(0, `rgba(220,235,250,${alpha})`);
      grad.addColorStop(1, 'rgba(200,220,245,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, TWO_PI);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawNosecone(ctx, L, car, team, driver, shiftX, shiftY) {
    const cx = L.cx + shiftX;
    const baseY = L.noseBaseY + shiftY + 18;
    const tipY = L.noseTipY + shiftY;
    const bw = L.noseBaseHalfW;
    const tw = L.noseTipHalfW;

    ctx.save();

    // Nosecone outer sculpted body path
    ctx.beginPath();
    ctx.moveTo(cx - bw, baseY);
    ctx.quadraticCurveTo(cx - bw * 0.88, lerp(baseY, tipY, 0.56), cx - tw, tipY + 6);
    ctx.quadraticCurveTo(cx, tipY - 5, cx + tw, tipY + 6);
    ctx.quadraticCurveTo(cx + bw * 0.88, lerp(baseY, tipY, 0.56), cx + bw, baseY);
    ctx.closePath();

    // Save & clip for livery stripes, specular highlights, camera pods, racing number
    ctx.save();
    ctx.clip();

    // Base metallic cylindrical paint gradient (team.primary)
    const bodyGrad = ctx.createLinearGradient(cx - bw, 0, cx + bw, 0);
    bodyGrad.addColorStop(0.0, team.secondary || '#0f1217');
    bodyGrad.addColorStop(0.18, team.primary || '#dc0000');
    bodyGrad.addColorStop(0.45, team.primary || '#dc0000');
    bodyGrad.addColorStop(0.76, team.primary || '#dc0000');
    bodyGrad.addColorStop(1.0, team.secondary || '#0f1217');
    ctx.fillStyle = bodyGrad;
    ctx.fillRect(cx - bw - 4, tipY - 12, bw * 2 + 8, baseY - tipY + 24);

    // Subtle secondary carbon side cheeks tapering up nose
    ctx.fillStyle = hexToRgba(team.secondary || '#111318', 0.82);
    ctx.beginPath();
    ctx.moveTo(cx - bw, baseY);
    ctx.lineTo(cx - bw * 0.62, baseY);
    ctx.lineTo(cx - tw * 0.78, tipY + 12);
    ctx.lineTo(cx - tw * 1.3, tipY + 12);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(cx + bw, baseY);
    ctx.lineTo(cx + bw * 0.62, baseY);
    ctx.lineTo(cx + tw * 0.78, tipY + 12);
    ctx.lineTo(cx + tw * 1.3, tipY + 12);
    ctx.closePath();
    ctx.fill();

    // Team accent center-shoulder pinstripes
    ctx.strokeStyle = team.accent || '#38bdf8';
    ctx.lineWidth = Math.max(2, bw * 0.055);
    ctx.beginPath();
    ctx.moveTo(cx - bw * 0.52, baseY);
    ctx.lineTo(cx - tw * 0.62, tipY + 8);
    ctx.moveTo(cx + bw * 0.52, baseY);
    ctx.lineTo(cx + tw * 0.62, tipY + 8);
    ctx.stroke();

    // Longitudinal clear-coat reflection sheen down nose crown
    const sheenGrad = ctx.createLinearGradient(0, tipY, 0, baseY);
    sheenGrad.addColorStop(0.0, 'rgba(255,255,255,0.34)');
    sheenGrad.addColorStop(0.35, 'rgba(255,255,255,0.10)');
    sheenGrad.addColorStop(0.85, 'rgba(0,0,0,0.18)');
    sheenGrad.addColorStop(1.0, 'rgba(0,0,0,0.42)');
    ctx.fillStyle = sheenGrad;
    ctx.beginPath();
    ctx.moveTo(cx - tw * 0.58, tipY);
    ctx.lineTo(cx + tw * 0.58, tipY);
    ctx.lineTo(cx + bw * 0.36, baseY);
    ctx.lineTo(cx - bw * 0.36, baseY);
    ctx.closePath();
    ctx.fill();

    // Panel seam / vanity bulkhead line
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.moveTo(cx - bw * 0.9, lerp(baseY, tipY, 0.32));
    ctx.quadraticCurveTo(cx, lerp(baseY, tipY, 0.37), cx + bw * 0.9, lerp(baseY, tipY, 0.32));
    ctx.stroke();

    // Crisp stenciled racing number on nosecone (car.driver.number!)
    const numStr = String(driver?.number ?? 1);
    const numY = lerp(tipY, baseY, 0.44);
    const fontSize = clamp(bw * 0.48, 12, 34);
    // Subtle dark backing pad for contrast regardless of light/dark livery
    ctx.save();
    ctx.translate(cx, numY);
    ctx.transform(1, 0, 0, 0.62, 0, 0); // perspective foreshortening flat on nose!
    ctx.font = `900 italic ${fontSize}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = Math.max(2.5, fontSize * 0.16);
    ctx.strokeStyle = 'rgba(0,0,0,0.72)';
    ctx.strokeText(numStr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(numStr, 0, 0);
    ctx.restore();

    ctx.restore(); // unclip nosecone

    // Crisp nosecone rim highlight
    ctx.strokeStyle = 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx - bw, baseY);
    ctx.quadraticCurveTo(cx - bw * 0.88, lerp(baseY, tipY, 0.56), cx - tw, tipY + 6);
    ctx.quadraticCurveTo(cx, tipY - 5, cx + tw, tipY + 6);
    ctx.quadraticCurveTo(cx + bw * 0.88, lerp(baseY, tipY, 0.56), cx + bw, baseY);
    ctx.stroke();

    // Left & Right tiny FIA nose-mounted aero camera pods
    const podY = lerp(tipY, baseY, 0.24);
    const podOff = lerp(tw, bw, 0.24) + 1;
    ctx.fillStyle = '#111419';
    ctx.fillRect(cx - podOff - 8, podY, 9, 4.5);
    ctx.fillRect(cx + podOff - 1, podY, 9, 4.5);
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(cx - podOff - 8, podY, 9, 1.2);
    ctx.fillRect(cx + podOff - 1, podY, 9, 1.2);

    // Subtle nose pitot tube antenna right ahead of Halo mount
    const pitotBaseY = lerp(tipY, baseY, 0.62);
    ctx.strokeStyle = 'rgba(220,230,240,0.55)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx + tw * 0.35, pitotBaseY);
    ctx.lineTo(cx + tw * 0.35, pitotBaseY - Math.max(8, bw * 0.2));
    ctx.stroke();

    ctx.restore();
  }

  function drawMonocoqueTub(ctx, L, team, shiftX, shiftY) {
    const w = L.width;
    const h = L.height;
    const cx = L.cx + shiftX * 0.42;
    const tubY = L.tubTopY + shiftY * 0.42;
    const innerEdge = L.wheelR * 1.06;
    const paintPrimary = team.primary || '#c7d0d6';
    const paintSecondary = team.secondary || '#101318';
    const paintAccent = team.accent || '#00d2be';

    ctx.save();

    // Forward sweeping team-painted cockpit brow / bulkhead apron curving gracefully into nosecone
    // (matches real F1 POV reference photos images.jpg / images_2.jpg / images_3.jpg / images_4.jpg!)
    const browTopY = L.noseBaseY + shiftY * 0.42 + 6;
    const browHalfW = L.isNarrow ? w * 0.38 : Math.min(w * 0.27, L.wheelR * 1.62);
    ctx.beginPath();
    ctx.moveTo(cx - browHalfW * 1.15, tubY + h * 0.015);
    ctx.quadraticCurveTo(cx - browHalfW * 0.56, browTopY - 2, cx, browTopY - 8);
    ctx.quadraticCurveTo(cx + browHalfW * 0.56, browTopY - 2, cx + browHalfW * 1.15, tubY + h * 0.015);
    ctx.quadraticCurveTo(cx, tubY - h * 0.02, cx - browHalfW * 1.15, tubY + h * 0.015);
    ctx.closePath();
    const browGrad = ctx.createLinearGradient(0, browTopY - 8, 0, tubY + h * 0.02);
    browGrad.addColorStop(0.0, '#ffffff');
    browGrad.addColorStop(0.08, paintPrimary);
    browGrad.addColorStop(0.65, paintPrimary);
    browGrad.addColorStop(1.0, paintSecondary);
    ctx.fillStyle = browGrad;
    ctx.fill();
    ctx.globalAlpha = 0.22;
    const browSpec = ctx.createLinearGradient(cx - browHalfW, browTopY, cx + browHalfW, browTopY);
    browSpec.addColorStop(0.0, 'rgba(0,0,0,0.45)');
    browSpec.addColorStop(0.35, 'rgba(255,255,255,0.8)');
    browSpec.addColorStop(0.65, 'rgba(255,255,255,0.8)');
    browSpec.addColorStop(1.0, 'rgba(0,0,0,0.45)');
    ctx.fillStyle = browSpec;
    ctx.fill();
    ctx.globalAlpha = 1.0;

    // Sculpted team-painted cockpit side coaming walls angling smoothly forward left & right
    for (let side = -1; side <= 1; side += 2) {
      const outerX = side < 0 ? -18 : w + 18;
      const shoulderX = side < 0 ? w * 0.14 : w * 0.86;
      const forwardX = cx + side * browHalfW * 0.86;
      const forwardY = browTopY + h * 0.022;
      const lipX = cx + side * innerEdge;

      // Upper team-painted aerodynamic coaming blade angling smoothly forward
      ctx.beginPath();
      ctx.moveTo(outerX, tubY - h * 0.055);
      ctx.quadraticCurveTo(shoulderX, tubY - h * 0.048, forwardX, forwardY);
      ctx.lineTo(forwardX - side * w * 0.025, forwardY + h * 0.042);
      ctx.quadraticCurveTo(shoulderX, tubY + h * 0.018, outerX, tubY + h * 0.055);
      ctx.closePath();

      const coamGrad = ctx.createLinearGradient(outerX, tubY - h * 0.055, forwardX, forwardY + h * 0.045);
      coamGrad.addColorStop(0.0, paintSecondary);
      coamGrad.addColorStop(0.30, paintPrimary);
      coamGrad.addColorStop(0.75, paintPrimary);
      coamGrad.addColorStop(1.0, paintSecondary);
      ctx.fillStyle = coamGrad;
      ctx.fill();

      // Sunlit sky-facing clearcoat highlight bevel along top edge of painted coaming
      ctx.strokeStyle = 'rgba(255,255,255,0.42)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(outerX, tubY - h * 0.055);
      ctx.quadraticCurveTo(shoulderX, tubY - h * 0.048, forwardX, forwardY);
      ctx.stroke();

      // Crisp team accent stripe curving cleanly along painted shoulder ridge
      ctx.strokeStyle = hexToRgba(paintAccent, 0.90);
      ctx.lineWidth = Math.max(2.0, h * 0.0040);
      ctx.beginPath();
      ctx.moveTo(outerX, tubY - h * 0.032);
      ctx.quadraticCurveTo(shoulderX, tubY - h * 0.024, forwardX - side * 6, forwardY + h * 0.018);
      ctx.stroke();

      // Dark matte inner carbon tub wall dropping down cleanly beside steering wheel
      ctx.beginPath();
      ctx.moveTo(outerX, tubY + h * 0.048);
      ctx.quadraticCurveTo(shoulderX, tubY + h * 0.012, lipX + side * w * 0.042, tubY + h * 0.052);
      ctx.quadraticCurveTo(cx + side * (innerEdge * 0.78), h * 0.90, cx + side * (innerEdge * 0.30), h + 18);
      ctx.lineTo(outerX, h + 18);
      ctx.closePath();
      fillCarbon(ctx, '#101318');

      const shadeGrad = ctx.createLinearGradient(outerX, tubY, lipX, h);
      shadeGrad.addColorStop(0.0, 'rgba(30,36,44,0.40)');
      shadeGrad.addColorStop(0.32, 'rgba(10,12,16,0.62)');
      shadeGrad.addColorStop(0.78, 'rgba(5,6,9,0.90)');
      shadeGrad.addColorStop(1.0, 'rgba(2,3,5,0.98)');
      ctx.fillStyle = shadeGrad;
      ctx.fill();

      // Curved sculpted padded Alcantara collar / headrest shoulder bolster
      ctx.beginPath();
      ctx.moveTo(outerX, tubY + h * 0.085);
      ctx.quadraticCurveTo(shoulderX + side * 6, tubY + h * 0.075, lipX + side * 8, tubY + h * 0.135);
      ctx.quadraticCurveTo(cx + side * (innerEdge * 0.78), h * 0.90, cx + side * (innerEdge * 0.36), h + 18);
      ctx.lineTo(outerX, h + 18);
      ctx.closePath();
      fillAlcantara(ctx, '#14171c');

      const padShade = ctx.createLinearGradient(0, tubY + h * 0.06, 0, h);
      padShade.addColorStop(0.0, 'rgba(255,255,255,0.06)');
      padShade.addColorStop(0.35, 'rgba(0,0,0,0.20)');
      padShade.addColorStop(1.0, 'rgba(0,0,0,0.74)');
      ctx.fillStyle = padShade;
      ctx.fill();

      // Fine matte contrast stitching curving along padded Alcantara edge
      ctx.save();
      ctx.setLineDash([3, 5]);
      ctx.strokeStyle = hexToRgba(paintAccent, 0.34);
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(outerX, tubY + h * 0.098);
      ctx.quadraticCurveTo(shoulderX + side * 4, tubY + h * 0.088, lipX - side * 2, tubY + h * 0.148);
      ctx.stroke();
      ctx.restore();
    }

    // Deep recessed footwell bulkhead directly behind steering wheel
    const colTopY = L.wheelY - L.wheelR * 0.38 + shiftY * 0.42;
    const wellGrad = ctx.createLinearGradient(0, colTopY, 0, h);
    wellGrad.addColorStop(0.0, 'rgba(6,8,12,0.72)');
    wellGrad.addColorStop(0.35, 'rgba(5,7,10,0.92)');
    wellGrad.addColorStop(1.0, '#030406');
    ctx.beginPath();
    ctx.moveTo(cx - L.wheelR * 0.95, colTopY + L.wheelR * 0.38);
    ctx.lineTo(cx + L.wheelR * 0.95, colTopY + L.wheelR * 0.38);
    ctx.lineTo(cx + L.wheelR * 0.85, h + 10);
    ctx.lineTo(cx - L.wheelR * 0.85, h + 10);
    ctx.closePath();
    ctx.fillStyle = wellGrad;
    ctx.fill();

    // Small flush FIA 'E' safety pull-tab emblem recessed on left shoulder
    if (!L.isNarrow) {
      const tabX = w * 0.145;
      const tabY = tubY + h * 0.06;
      roundedRectPath(ctx, tabX - 1.5, tabY - 1.5, 13, 10, 2);
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fill();
      roundedRectPath(ctx, tabX, tabY, 10, 7, 1.5);
      ctx.fillStyle = '#dc2626';
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.font = '800 5.8px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('E', tabX + 5, tabY + 3.8);
    }

    ctx.restore();
  }

  function drawHalo(ctx, L, car, raceState, team, shiftX, shiftY) {
    const w = L.width;
    const cx = L.cx + shiftX * 0.55;
    const baseY = L.noseBaseY + shiftY * 0.55 + 14;
    const topY = L.haloTopY + shiftY * 0.35;
    const bHW = L.haloBaseHalfW;
    const mHW = L.haloMidHalfW;
    const archSpan = L.haloCrownHalfW;
    const archEndY = L.haloArchEndY + shiftY * 0.35;

    // 2026 F1 TV Halo Glass Accent Glow color based on live regulations state
    let glowColor = null;
    let glowAlpha = 0;
    const pulse = 0.5 + 0.5 * Math.sin(haloPulsePhase * 5.2);
    if (car.pitLimiter || car.inPitLane || raceState?.flag === 'YELLOW' || raceState?.flag === 'SC') {
      glowColor = BROADCAST_COLORS.cautionYellow;
      glowAlpha = 0.32 + pulse * 0.28;
    } else if (car.boostActive || car.overtakeActive) {
      glowColor = BROADCAST_COLORS.overtakeGreen;
      glowAlpha = 0.34 + pulse * 0.30;
    } else if (finiteOr(car.aeroOpen, 0) > 0.25) {
      glowColor = BROADCAST_COLORS.straightPink;
      glowAlpha = 0.28 + pulse * 0.22;
    }

    ctx.save();

    // Subtle 2026 F1 TV Halo glass edge glow along inner lower arc before opaque frame
    if (glowColor) {
      ctx.save();
      ctx.strokeStyle = hexToRgba(glowColor, glowAlpha * 0.52);
      ctx.lineWidth = Math.max(7, w * 0.011);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - mHW * 2.8, topY + 18);
      ctx.quadraticCurveTo(cx, topY + 8, cx + mHW * 2.8, topY + 18);
      ctx.stroke();

      ctx.strokeStyle = hexToRgba(glowColor, glowAlpha * 0.78);
      ctx.lineWidth = Math.max(2.2, w * 0.003);
      ctx.beginPath();
      ctx.moveTo(cx - archSpan * 0.65, topY + 34);
      ctx.quadraticCurveTo(cx, topY + 14, cx + archSpan * 0.65, topY + 34);
      ctx.stroke();

      // Faint edge halo pulse down sides of central pillar
      ctx.strokeStyle = hexToRgba(glowColor, glowAlpha * 0.45);
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(cx - bHW - 1.5, baseY);
      ctx.quadraticCurveTo(cx - mHW - 1.5, lerp(baseY, topY, 0.55), cx - mHW * 1.1 - 1.5, topY + 26);
      ctx.moveTo(cx + bHW + 1.5, baseY);
      ctx.quadraticCurveTo(cx + mHW + 1.5, lerp(baseY, topY, 0.55), cx + mHW * 1.1 + 1.5, topY + 26);
      ctx.stroke();
      ctx.restore();
    }

    // Smooth sculpted upper Halo arch + wide flared Y-junction flowing organically into slim central pillar
    // (matches real F1 POV photos images.jpg / images_2.jpg / images_3.jpg — NO awkward stick on a flat bar!)
    const hoopThick = Math.max(20, L.height * 0.044);
    const yFlareSpan = Math.min(w * 0.175, L.height * 0.30);
    const yJoinY = topY + hoopThick * 0.82;
    const yPinchY = lerp(topY + hoopThick, baseY, 0.34);

    // Unified sweeping arched canopy + continuous tangent-curved Y-junction path
    ctx.beginPath();
    ctx.moveTo(-28, archEndY + hoopThick * 0.5);
    ctx.quadraticCurveTo(w * 0.15, topY + hoopThick * 0.25, cx - yFlareSpan, yJoinY);
    // Left smooth flared curve sweeping down tangentially into slender central pillar
    ctx.bezierCurveTo(
      cx - yFlareSpan * 0.42, yJoinY + hoopThick * 0.35,
      cx - mHW * 2.2, yPinchY - hoopThick * 0.65,
      cx - mHW, yPinchY
    );
    ctx.quadraticCurveTo(cx - mHW * 1.05, lerp(yPinchY, baseY, 0.60), cx - bHW * 1.15, baseY);
    ctx.lineTo(cx + bHW * 1.15, baseY);
    ctx.quadraticCurveTo(cx + mHW * 1.05, lerp(yPinchY, baseY, 0.60), cx + mHW, yPinchY);
    // Right smooth flared curve sweeping back out into sweeping upper arch
    ctx.bezierCurveTo(
      cx + mHW * 2.2, yPinchY - hoopThick * 0.65,
      cx + yFlareSpan * 0.42, yJoinY + hoopThick * 0.35,
      cx + yFlareSpan, yJoinY
    );
    ctx.quadraticCurveTo(w * 0.85, topY + hoopThick * 0.25, w + 28, archEndY + hoopThick * 0.5);
    ctx.lineTo(w + 28, -28);
    ctx.lineTo(-28, -28);
    ctx.closePath();

    // Matte woven carbon base with binocular-vision optical translucency in the lower pillar core
    ctx.save();
    ctx.clip();
    fillCarbon(ctx, '#12151a');
    const haloShade = ctx.createLinearGradient(0, topY, 0, baseY);
    haloShade.addColorStop(0.0, 'rgba(6,8,12,0.92)');
    haloShade.addColorStop(0.14, 'rgba(30,36,46,0.78)');
    haloShade.addColorStop(0.32, 'rgba(18,22,29,0.68)');
    haloShade.addColorStop(0.62, 'rgba(28,34,44,0.48)');
    haloShade.addColorStop(1.0, 'rgba(10,12,16,0.88)');
    ctx.fillStyle = haloShade;
    ctx.fillRect(-30, -30, w + 60, baseY + 45);

    // Subtle cylindrical specular reflection fanning down the flared Y-junction crown
    const yHighlight = ctx.createLinearGradient(cx - yFlareSpan * 0.5, yJoinY, cx + yFlareSpan * 0.5, yPinchY);
    yHighlight.addColorStop(0.0, 'rgba(255,255,255,0.0)');
    yHighlight.addColorStop(0.45, 'rgba(220,232,245,0.18)');
    yHighlight.addColorStop(0.55, 'rgba(255,255,255,0.22)');
    yHighlight.addColorStop(1.0, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = yHighlight;
    ctx.fillRect(cx - yFlareSpan, topY, yFlareSpan * 2, yPinchY - topY + 25);

    // Recessed matte carbon central camera mount pod nestled in the Y-junction crotch
    const podW = Math.max(8, mHW * 2.4);
    const podH = Math.max(14, hoopThick * 0.72);
    roundedRectPath(ctx, cx - podW * 0.5, topY + hoopThick * 0.62, podW, podH, podW * 0.35);
    ctx.fillStyle = 'rgba(5,7,10,0.76)';
    ctx.fill();
    ctx.restore();

    // Subtle continuous curved team accent trim along underside of arch
    ctx.strokeStyle = hexToRgba(team.accent || '#00d2be', 0.62);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(-10, archEndY + hoopThick * 0.5 - 4);
    ctx.quadraticCurveTo(w * 0.15, topY + hoopThick * 0.25 - 4, cx - yFlareSpan, yJoinY - 4);
    ctx.moveTo(cx + yFlareSpan, yJoinY - 4);
    ctx.quadraticCurveTo(w * 0.85, topY + hoopThick * 0.25 - 4, w + 10, archEndY + hoopThick * 0.5 - 4);
    ctx.stroke();

    // Crisp continuous underside rim highlight (or glowing 2026 F1 TV active state edge!)
    ctx.strokeStyle = glowColor ? hexToRgba(glowColor, 0.76 + pulse * 0.22) : 'rgba(220,232,245,0.24)';
    ctx.lineWidth = glowColor ? 2.4 : 1.25;
    ctx.beginPath();
    ctx.moveTo(-24, archEndY + hoopThick * 0.5);
    ctx.quadraticCurveTo(w * 0.15, topY + hoopThick * 0.25, cx - yFlareSpan, yJoinY);
    ctx.bezierCurveTo(
      cx - yFlareSpan * 0.42, yJoinY + hoopThick * 0.35,
      cx - mHW * 2.2, yPinchY - hoopThick * 0.65,
      cx - mHW, yPinchY
    );
    ctx.quadraticCurveTo(cx - mHW * 1.05, lerp(yPinchY, baseY, 0.60), cx - bHW * 1.15, baseY);
    ctx.moveTo(cx + bHW * 1.15, baseY);
    ctx.quadraticCurveTo(cx + mHW * 1.05, lerp(yPinchY, baseY, 0.60), cx + mHW, yPinchY);
    ctx.bezierCurveTo(
      cx + mHW * 2.2, yPinchY - hoopThick * 0.65,
      cx + yFlareSpan * 0.42, yJoinY + hoopThick * 0.35,
      cx + yFlareSpan, yJoinY
    );
    ctx.quadraticCurveTo(w * 0.85, topY + hoopThick * 0.25, w + 24, archEndY + hoopThick * 0.5);
    ctx.stroke();

    // Central titanium mounting fillet highlight line
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(cx - mHW * 0.14, baseY - 3);
    ctx.lineTo(cx - mHW * 0.10, yPinchY - hoopThick * 0.35);
    ctx.stroke();

    // Team accent center micro-pin on lower mounting collar
    ctx.fillStyle = team.accent || '#00d2be';
    ctx.fillRect(cx - bHW * 0.85, baseY - 7, bHW * 1.7, 2.8);

    // Titanium base fairing collar bolt bezel
    ctx.fillStyle = '#181c23';
    ctx.beginPath();
    ctx.moveTo(cx - bHW * 1.6, baseY + 6);
    ctx.lineTo(cx - bHW * 1.18, baseY - 4);
    ctx.lineTo(cx + bHW * 1.18, baseY - 4);
    ctx.lineTo(cx + bHW * 1.6, baseY + 6);
    ctx.closePath();
    ctx.fill();

    // Small sculpted 2026 Halo center-pillar badge line (subtle metallic reflection)
    ctx.strokeStyle = glowColor ? hexToRgba(glowColor, 0.85) : 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(cx - bHW * 1.25, baseY - 4);
    ctx.lineTo(cx + bHW * 1.25, baseY - 4);
    ctx.stroke();

    ctx.restore();
  }

  function drawHaloGlassDash(ctx, L, car, raceState, regSpec, shiftX, shiftY) {
    const scale = clamp(Math.min(L.width / 1280, L.height / 720), 0.72, 1.12);
    const dashW = Math.min(280 * scale, L.width - 20);
    const dashH = Math.max(25, 36 * scale);
    const cx = L.cx + shiftX * 0.42;
    const topY = L.haloTopY + shiftY * 0.30;
    const hoopThick = Math.max(16, L.height * 0.036);
    const dx = cx - dashW * 0.5;
    const dy = Math.max(4, topY + hoopThick * 0.14);
    const rr = dashH * 0.40;

    // 2026 F1 TV Halo Glass rim glow color
    let rimColor = null;
    const pulse = 0.5 + 0.5 * Math.sin(haloPulsePhase * 5.2);
    if (car.pitLimiter || car.inPitLane || raceState?.flag === 'YELLOW' || raceState?.flag === 'SC') {
      rimColor = BROADCAST_COLORS.cautionYellow;
    } else if (car.boostActive || car.overtakeActive) {
      rimColor = BROADCAST_COLORS.overtakeGreen;
    } else if (finiteOr(car.aeroOpen, 0) > 0.25) {
      rimColor = BROADCAST_COLORS.straightPink;
    }

    ctx.save();

    // Soft outer glow halo when active mode rim lit
    if (rimColor) {
      roundedRectPath(ctx, dx - 1.5, dy - 1.5, dashW + 3, dashH + 3, rr + 1.5);
      ctx.strokeStyle = hexToRgba(rimColor, 0.22 + pulse * 0.22);
      ctx.lineWidth = 4.2;
      ctx.stroke();
    }

    // Matte translucent glass capsule (rgba(15,16,22,0.72))
    roundedRectPath(ctx, dx, dy, dashW, dashH, rr);
    ctx.fillStyle = 'rgba(15, 16, 22, 0.72)';
    ctx.fill();

    // Clip interior for top glass sheen & crisp data layout
    ctx.save();
    ctx.clip();
    const sheen = ctx.createLinearGradient(0, dy, 0, dy + dashH);
    sheen.addColorStop(0.0, 'rgba(255,255,255,0.12)');
    sheen.addColorStop(0.38, 'rgba(255,255,255,0.02)');
    sheen.addColorStop(1.0, 'rgba(0,0,0,0.22)');
    ctx.fillStyle = sheen;
    ctx.fillRect(dx, dy, dashW, dashH);

    // Subtle vertical zone dividers
    const divTop = dy + dashH * 0.22;
    const divBot = dy + dashH * 0.78;
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(dx + dashW * 0.24, divTop);
    ctx.lineTo(dx + dashW * 0.24, divBot);
    ctx.moveTo(dx + dashW * 0.445, divTop);
    ctx.lineTo(dx + dashW * 0.445, divBot);
    ctx.moveTo(dx + dashW * 0.565, divTop);
    ctx.lineTo(dx + dashW * 0.565, divBot);
    ctx.moveTo(dx + dashW * 0.76, divTop);
    ctx.lineTo(dx + dashW * 0.76, divBot);
    ctx.stroke();

    const midY = dy + dashH * 0.5;
    const lblFs = Math.max(5.5, dashH * 0.205);
    const numFs = Math.max(9.5, dashH * 0.40);
    const padX = dashW * 0.036;

    // 1. Throttle Bar (Green, fills left-to-right toward center divider)
    const thr = clamp(finiteOr(car.throttle, 0), 0, 1);
    const thrBarW = dashW * 0.184;
    const thrBarH = Math.max(4.5, dashH * 0.19);
    const thrBarX = dx + padX;
    const thrBarY = dy + dashH * 0.29;
    roundedRectPath(ctx, thrBarX, thrBarY, thrBarW, thrBarH, 2);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fill();
    if (thr > 0.01) {
      roundedRectPath(ctx, thrBarX, thrBarY, Math.max(3, thrBarW * thr), thrBarH, 2);
      ctx.fillStyle = '#00e676';
      ctx.fill();
    }
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${lblFs}px ui-monospace, SFMono-Regular, monospace`;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#86efac';
    ctx.fillText('THR', thrBarX, dy + dashH * 0.72);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(226,232,240,0.85)';
    ctx.fillText(`${Math.round(thr * 100)}`, thrBarX + thrBarW, dy + dashH * 0.72);

    // 2. Speed KM/H
    const kmh = Math.round(clamp(finiteOr(car.speed, 0) * 3.6, 0, 420));
    const spdCx = dx + dashW * 0.342;
    ctx.textAlign = 'center';
    ctx.font = `900 ${numFs}px ui-monospace, SFMono-Regular, monospace`;
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(String(kmh), spdCx, dy + dashH * 0.41);
    ctx.font = `700 ${Math.max(5.0, lblFs * 0.88)}px system-ui, sans-serif`;
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('KM/H', spdCx, dy + dashH * 0.75);

    // 3. Gear + AUTO
    const gear = Math.round(clamp(finiteOr(car.gear, 0), 0, 8));
    const gearStr = gear === 0 ? 'N' : String(gear);
    const shiftRpm = CAR_CONSTANTS.iceShiftRpm || 12450;
    const shiftWarn = finiteOr(car.rpm, 0) >= shiftRpm - 100 && gear > 0;
    const gCx = dx + dashW * 0.505;
    ctx.font = `900 ${Math.max(11, dashH * 0.48)}px ui-monospace, SFMono-Regular, monospace`;
    ctx.fillStyle = shiftWarn ? (Math.sin(shiftLedPhase * 28) > 0 ? '#f87171' : '#fde047') : '#ffffff';
    ctx.fillText(gearStr, gCx, dy + dashH * 0.39);
    ctx.font = `900 ${Math.max(4.6, lblFs * 0.78)}px system-ui, sans-serif`;
    ctx.fillStyle = '#7dd3fc';
    ctx.fillText('AUTO', gCx, dy + dashH * 0.77);

    // 4. Battery SoC % + mini fill bar
    const batCap = Math.max(0.5, finiteOr(regSpec?.batteryCapacityMJ, 4.0));
    const batMJ = clamp(finiteOr(car.batteryMJ, batCap * 0.5), 0, batCap);
    const socFrac = clamp(batMJ / batCap, 0, 1);
    const socCx = dx + dashW * 0.662;
    const socCol = socFrac < 0.18 ? '#ef4444' : socFrac < 0.42 ? '#f59e0b' : '#38bdf8';
    ctx.font = `900 ${Math.max(8.5, dashH * 0.33)}px ui-monospace, SFMono-Regular, monospace`;
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(`${Math.round(socFrac * 100)}%`, socCx, dy + dashH * 0.37);
    const miniW = dashW * 0.145;
    const miniH = Math.max(2.6, dashH * 0.095);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(socCx - miniW * 0.5, dy + dashH * 0.58, miniW, miniH);
    ctx.fillStyle = socCol;
    ctx.fillRect(socCx - miniW * 0.5, dy + dashH * 0.58, miniW * socFrac, miniH);
    ctx.font = `700 ${Math.max(4.6, lblFs * 0.78)}px system-ui, sans-serif`;
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('SOC', socCx, dy + dashH * 0.80);

    // 5. Brake Bar (Red, fills right-to-left symmetrically)
    const brk = clamp(finiteOr(car.brake, 0), 0, 1);
    const brkBarW = dashW * 0.184;
    const brkBarH = thrBarH;
    const brkBarX = dx + dashW - padX - brkBarW;
    const brkBarY = thrBarY;
    roundedRectPath(ctx, brkBarX, brkBarY, brkBarW, brkBarH, 2);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fill();
    if (brk > 0.01) {
      const fw = Math.max(3, brkBarW * brk);
      roundedRectPath(ctx, brkBarX + brkBarW - fw, brkBarY, fw, brkBarH, 2);
      ctx.fillStyle = '#ef4444';
      ctx.fill();
    }
    ctx.font = `800 ${lblFs}px ui-monospace, SFMono-Regular, monospace`;
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(226,232,240,0.85)';
    ctx.fillText(`${Math.round(brk * 100)}`, brkBarX, dy + dashH * 0.72);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fca5a5';
    ctx.fillText('BRK', brkBarX + brkBarW, dy + dashH * 0.72);

    ctx.restore(); // unclip dash glass

    // Crisp rim outline (glowing mode color or faint glass specular border)
    roundedRectPath(ctx, dx, dy, dashW, dashH, rr);
    ctx.strokeStyle = rimColor ? hexToRgba(rimColor, 0.72 + pulse * 0.25) : 'rgba(255,255,255,0.22)';
    ctx.lineWidth = rimColor ? 1.5 : 1.0;
    ctx.stroke();

    // Subtle micro-reflection line along top inner lip
    ctx.strokeStyle = 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(dx + rr, dy + 1.1);
    ctx.lineTo(dx + dashW - rr, dy + 1.1);
    ctx.stroke();

    // Qualifying OUT LAP / HOT LAP pill nestled under bottom-center of Halo Glass Dash
    if (raceState?.sessionMode === 'QUALI') {
      const isOutLap = Boolean(car.isOutLap || car.outLap || finiteOr(car.lap, 1) <= 1);
      const qText = isOutLap ? 'OUT LAP' : 'HOT LAP';
      const qBg = isOutLap ? 'rgba(69, 44, 6, 0.88)' : 'rgba(88, 28, 135, 0.90)';
      const qFg = isOutLap ? '#fbbf24' : '#f0abfc';
      const qStroke = isOutLap ? '#f59e0b' : '#b832ff';
      const qFs = Math.max(5.5, dashH * 0.21);
      const qW = Math.max(50, dashW * 0.25);
      const qH = Math.max(10, dashH * 0.34);
      const qx = cx - qW * 0.5;
      const qy = dy + dashH - 1;
      roundedRectPath(ctx, qx, qy, qW, qH, qH * 0.42);
      ctx.fillStyle = qBg;
      ctx.fill();
      ctx.strokeStyle = qStroke;
      ctx.lineWidth = 1.0;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 ${qFs}px system-ui, sans-serif`;
      ctx.fillStyle = qFg;
      ctx.fillText(qText, cx, qy + qH * 0.5 + 0.3);
    }

    // Ensure unused local silence isn't flagged in strict lints
    void midY;

    ctx.restore();
  }

  function drawRearViewMirrors(ctx, L, car, raceState, team, renderer3d, track, cars, shiftX, shiftY) {
    const w = L.width;
    const mw = L.mirrorW;
    const mh = L.mirrorH;
    const my = L.mirrorY + shiftY * 0.48;
    const pad = Math.max(4, mw * 0.048);

    // Throttle proximity warning scan lightly? Simple O(22) loop is super cheap!
    if (haloPulsePhase - lastMirrorWarnTick > 0.08 || !hasRenderedOnce) {
      lastMirrorWarnTick = haloPulsePhase;
      const warns = computeMirrorWarnings(car, cars, track);
      cachedWarnLeft = warns.warnLeft;
      cachedWarnRight = warns.warnRight;
    }

    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const side = sIdx === 0 ? 'left' : 'right';
      const dir = sIdx === 0 ? -1 : 1;
      const mx = sIdx === 0
        ? L.mirrorEdgeX + shiftX * 0.48
        : w - L.mirrorEdgeX - mw + shiftX * 0.48;

      ctx.save();

      // Aerodynamic carbon mounting stalk descending into monocoque shoulder
      const stalkTopX = sIdx === 0 ? mx + mw * 0.62 : mx + mw * 0.38;
      const stalkBotX = stalkTopX - dir * mw * 0.14;
      const stalkBotY = L.tubTopY + shiftY * 0.45 + 16;
      ctx.beginPath();
      ctx.moveTo(stalkTopX - 10, my + mh * 0.84);
      ctx.lineTo(stalkTopX + 10, my + mh * 0.84);
      ctx.lineTo(stalkBotX + 15, stalkBotY);
      ctx.lineTo(stalkBotX - 15, stalkBotY);
      ctx.closePath();
      const stalkGrad = ctx.createLinearGradient(stalkTopX - 14, 0, stalkTopX + 14, 0);
      stalkGrad.addColorStop(0, '#090b0f');
      stalkGrad.addColorStop(0.5, '#252c36');
      stalkGrad.addColorStop(1, '#090b0f');
      ctx.fillStyle = stalkGrad;
      ctx.fill();

      // Upper 2026 aero stay fin curving over outboard mirror edge
      ctx.strokeStyle = '#181c23';
      ctx.lineWidth = Math.max(3, mh * 0.08);
      ctx.beginPath();
      ctx.moveTo(sIdx === 0 ? mx + mw * 0.18 : mx + mw * 0.82, my - 3);
      ctx.lineTo(sIdx === 0 ? mx + mw * 0.88 : mx + mw * 0.12, my + 2);
      ctx.stroke();

      // Beveled outer trapezoid housing (angled toward driver)
      const skew = mh * 0.18;
      const outTopY = my + skew;
      const outBotY = my + mh;
      const inTopY = my;
      const inBotY = my + mh - skew * 0.55;

      const xOut = sIdx === 0 ? mx : mx + mw;
      const xIn = sIdx === 0 ? mx + mw : mx;

      ctx.beginPath();
      ctx.moveTo(xOut, outTopY);
      ctx.lineTo(xIn, inTopY);
      ctx.lineTo(xIn, inBotY);
      ctx.lineTo(xOut, outBotY);
      ctx.closePath();

      fillCarbon(ctx, '#11141a');
      const bezelGrad = ctx.createLinearGradient(mx, my, mx, my + mh);
      bezelGrad.addColorStop(0.0, 'rgba(255,255,255,0.22)');
      bezelGrad.addColorStop(0.25, 'rgba(20,24,30,0.65)');
      bezelGrad.addColorStop(1.0, 'rgba(0,0,0,0.88)');
      ctx.fillStyle = bezelGrad;
      ctx.fill();

      ctx.strokeStyle = hexToRgba(team.primary || '#475569', 0.85);
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Inner clipped glass trapezoid
      const gx = mx + pad;
      const gy = my + pad;
      const gw = Math.max(10, mw - pad * 2);
      const gh = Math.max(10, mh - pad * 2);
      const gxOut = sIdx === 0 ? gx : gx + gw;
      const gxIn = sIdx === 0 ? gx + gw : gx;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(gxOut, outTopY + pad * 0.8);
      ctx.lineTo(gxIn, inTopY + pad * 0.9);
      ctx.lineTo(gxIn, inBotY - pad * 0.8);
      ctx.lineTo(gxOut, outBotY - pad * 0.85);
      ctx.closePath();
      ctx.clip();

      // Glossy fallback sky/asphalt backdrop before live renderMirror call
      const bgGrad = ctx.createLinearGradient(0, gy, 0, gy + gh);
      bgGrad.addColorStop(0.0, '#3a4a63');
      bgGrad.addColorStop(0.46, '#64768c');
      bgGrad.addColorStop(0.49, '#1f2329');
      bgGrad.addColorStop(1.0, '#101318');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(gx, gy, gw, gh);

      // Live Rear-View Mirror Feed from renderer3d
      if (renderer3d && typeof renderer3d.renderMirror === 'function') {
        renderer3d.renderMirror(ctx, gx, gy, gw, gh, side, car, cars, track, raceState);
      } else if (typeof renderer3d === 'function') {
        renderer3d(ctx, gx, gy, gw, gh, side, car, cars, track, raceState);
      }

      // Subtle convex lens glare & recessed bezel vignette
      const glareGrad = ctx.createLinearGradient(gx, gy, gx + gw, gy + gh);
      glareGrad.addColorStop(0.0, 'rgba(255,255,255,0.20)');
      glareGrad.addColorStop(0.28, 'rgba(255,255,255,0.03)');
      glareGrad.addColorStop(0.75, 'rgba(0,0,0,0.08)');
      glareGrad.addColorStop(1.0, 'rgba(0,0,0,0.34)');
      ctx.fillStyle = glareGrad;
      ctx.fillRect(gx, gy, gw, gh);

      ctx.restore(); // unclip glass

      // Crisp inner bezel hairline
      ctx.strokeStyle = 'rgba(255,255,255,0.26)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(gxOut, outTopY + pad * 0.8);
      ctx.lineTo(gxIn, inTopY + pad * 0.9);
      ctx.lineTo(gxIn, inBotY - pad * 0.8);
      ctx.lineTo(gxOut, outBotY - pad * 0.85);
      ctx.closePath();
      ctx.stroke();

      // Blind-spot proximity warning LED on inner upper corner of mirror bezel
      const warn = sIdx === 0 ? cachedWarnLeft : cachedWarnRight;
      if (warn > 0) {
        const ledX = sIdx === 0 ? mx + mw - pad * 0.72 : mx + pad * 0.72;
        const ledY = inTopY + pad * 1.1;
        const flash = 0.5 + 0.5 * Math.sin(haloPulsePhase * 14);
        const wColor = warn === 3 ? '#3b82f6' : warn === 2 ? '#ef4444' : '#f59e0b';
        ctx.fillStyle = hexToRgba(wColor, 0.55 + flash * 0.45);
        ctx.beginPath();
        ctx.arc(ledX, ledY, Math.max(2.6, mh * 0.06), 0, TWO_PI);
        ctx.fill();
      }

      // 2026 FIA Lateral Safety Amber LED Pips on mirror inner housing (lit when stopped < 20 km/h)
      const speedKmh = finiteOr(car.speed, 0) * 3.6;
      const safetyAmberLit = speedKmh < 20;
      const amberX = sIdx === 0 ? mx + mw - Math.max(2.5, pad * 0.45) : mx + Math.max(2.5, pad * 0.45);
      const amberPipR = Math.max(1.8, mh * 0.048);
      const amberYs = [lerp(inTopY, inBotY, 0.46), lerp(inTopY, inBotY, 0.68)];
      const amberFlash = 0.65 + 0.35 * Math.sin(haloPulsePhase * 8.5);
      for (let a = 0; a < amberYs.length; a++) {
        const ay = amberYs[a];
        if (safetyAmberLit) {
          const ag = ctx.createRadialGradient(amberX, ay, amberPipR * 0.2, amberX, ay, amberPipR * 3.0);
          ag.addColorStop(0, `rgba(251,191,36,${0.78 * amberFlash})`);
          ag.addColorStop(1, 'rgba(245,158,11,0)');
          ctx.fillStyle = ag;
          ctx.beginPath();
          ctx.arc(amberX, ay, amberPipR * 3.0, 0, TWO_PI);
          ctx.fill();

          ctx.fillStyle = '#fde68a';
          ctx.beginPath();
          ctx.arc(amberX, ay, amberPipR, 0, TWO_PI);
          ctx.fill();
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        } else {
          ctx.fillStyle = '#292218';
          ctx.beginPath();
          ctx.arc(amberX, ay, amberPipR * 0.88, 0, TWO_PI);
          ctx.fill();
        }
      }

      // Micro aero vortex lip accent along top outer corner
      ctx.strokeStyle = hexToRgba(team.accent || '#38bdf8', 0.7);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(xOut, outTopY);
      ctx.lineTo(lerp(xOut, xIn, 0.25), lerp(outTopY, inTopY, 0.25));
      ctx.stroke();

      ctx.restore();
    }
  }

  function drawShiftPaddles(ctx, R, car) {
    const shifting = finiteOr(car.shiftTimer, 0) > 0;
    const pullRight = shifting && lastShiftDir > 0 ? 0.04 : 0;
    const pullLeft = shifting && lastShiftDir < 0 ? 0.04 : 0;

    for (let side = -1; side <= 1; side += 2) {
      const pull = side > 0 ? pullRight : pullLeft;
      ctx.save();
      ctx.translate(side * (0.64 - pull) * R, -0.24 * R);
      ctx.rotate(side * (-0.10 + pull * 1.2));

      // Low-profile carbon shift paddle blade tucked behind wheel shoulder
      roundedRectPath(ctx, side > 0 ? 0 : -0.17 * R, -0.078 * R, 0.17 * R, 0.15 * R, 0.025 * R);
      fillCarbon(ctx, '#161a20');
      ctx.strokeStyle = shifting && ((side > 0 && lastShiftDir > 0) || (side < 0 && lastShiftDir < 0))
        ? '#38bdf8'
        : 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      ctx.restore();
    }
  }

  function drawWheelBody(ctx, R, team) {
    // Sleek compact 2026 Mercedes-inspired butterfly carbon steering wheel silhouette
    // Solid matte woven carbon center enclosure + ergonomic curved leather/alcantara outer grips
    // + clean horizontal lower chin cradle for the 3 signature bottom rotary dials.
    ctx.save();
    ctx.beginPath();
    // Subtle arched top brow housing the curved 15-LED shift strip
    ctx.moveTo(-0.46 * R, -0.535 * R);
    ctx.quadraticCurveTo(0, -0.568 * R, 0.46 * R, -0.535 * R);
    ctx.quadraticCurveTo(0.56 * R, -0.525 * R, 0.62 * R, -0.44 * R);
    // Right shoulder flowing organically into sculpted curved butterfly grip
    ctx.quadraticCurveTo(0.76 * R, -0.39 * R, 0.89 * R, -0.28 * R);
    ctx.quadraticCurveTo(0.99 * R, -0.18 * R, 0.99 * R, 0.02 * R);
    ctx.quadraticCurveTo(0.99 * R, 0.25 * R, 0.89 * R, 0.43 * R);
    ctx.quadraticCurveTo(0.81 * R, 0.50 * R, 0.69 * R, 0.42 * R);
    // Sweeping inward beneath thumb switches to clean chin bezel cradling ERS / DIFF / BB dials
    ctx.quadraticCurveTo(0.59 * R, 0.36 * R, 0.46 * R, 0.49 * R);
    ctx.quadraticCurveTo(0, 0.525 * R, -0.46 * R, 0.49 * R);
    // Mirror left grip sweeping back up to top brow
    ctx.quadraticCurveTo(-0.59 * R, 0.36 * R, -0.69 * R, 0.42 * R);
    ctx.quadraticCurveTo(-0.81 * R, 0.50 * R, -0.89 * R, 0.43 * R);
    ctx.quadraticCurveTo(-0.99 * R, 0.25 * R, -0.99 * R, 0.02 * R);
    ctx.quadraticCurveTo(-0.99 * R, -0.18 * R, -0.89 * R, -0.28 * R);
    ctx.quadraticCurveTo(-0.76 * R, -0.39 * R, -0.62 * R, -0.44 * R);
    ctx.quadraticCurveTo(-0.56 * R, -0.525 * R, -0.46 * R, -0.535 * R);
    ctx.closePath();

    // Soft cast shadow lifting wheel cleanly off deep cockpit interior
    ctx.shadowColor = 'rgba(0,0,0,0.78)';
    ctx.shadowBlur = Math.max(12, R * 0.11);
    ctx.shadowOffsetY = Math.max(4, R * 0.032);
    fillCarbon(ctx, '#14171d');
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    // 3D chamfered lighting across woven matte carbon enclosure
    const bodyGrad = ctx.createLinearGradient(0, -0.56 * R, 0, 0.52 * R);
    bodyGrad.addColorStop(0.0, 'rgba(255,255,255,0.16)');
    bodyGrad.addColorStop(0.14, 'rgba(34,40,48,0.22)');
    bodyGrad.addColorStop(0.68, 'rgba(0,0,0,0.34)');
    bodyGrad.addColorStop(1.0, 'rgba(0,0,0,0.74)');
    ctx.fillStyle = bodyGrad;
    ctx.fill();

    // Subtle light bevel around top/outer carbon enclosure rim
    ctx.strokeStyle = 'rgba(255,255,255,0.24)';
    ctx.lineWidth = Math.max(1.2, R * 0.008);
    ctx.stroke();

    // Subtle team pinstripe hugging top shoulder brow & lower chin deck
    const accentCol = team.accent || '#00d2be';
    ctx.strokeStyle = hexToRgba(accentCol, 0.72);
    ctx.lineWidth = Math.max(1.2, R * 0.0075);
    ctx.beginPath();
    ctx.moveTo(-0.45 * R, -0.515 * R);
    ctx.quadraticCurveTo(0, -0.546 * R, 0.45 * R, -0.515 * R);
    ctx.stroke();
    ctx.strokeStyle = hexToRgba(accentCol, 0.45);
    ctx.beginPath();
    ctx.moveTo(-0.39 * R, 0.482 * R);
    ctx.quadraticCurveTo(0, 0.506 * R, 0.39 * R, 0.482 * R);
    ctx.stroke();

    // Subtle recessed dark lower chin deck plate cradling the 3 rotary dials
    roundedRectPath(ctx, -0.405 * R, 0.145 * R, 0.81 * R, 0.325 * R, 0.048 * R);
    ctx.fillStyle = 'rgba(8,10,14,0.68)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // 4 tiny machined Torx chassis fasteners anchoring the lower dial deck
    const screws = [
      [-0.375, 0.175], [0.375, 0.175],
      [-0.375, 0.440], [0.375, 0.440],
    ];
    for (let s = 0; s < screws.length; s++) {
      ctx.fillStyle = '#3f4754';
      ctx.beginPath();
      ctx.arc(screws[s][0] * R, screws[s][1] * R, Math.max(1.4, R * 0.011), 0, TWO_PI);
      ctx.fill();
      ctx.fillStyle = '#090b0f';
      ctx.beginPath();
      ctx.arc(screws[s][0] * R, screws[s][1] * R, Math.max(0.7, R * 0.005), 0, TWO_PI);
      ctx.fill();
    }

    // Ergonomic sculpted matte leather/alcantara grips curving around outer handles
    for (let side = -1; side <= 1; side += 2) {
      ctx.save();
      // Subtle sculpted thumb valley shadow right inboard of handle palm swell
      ctx.beginPath();
      ctx.moveTo(side * 0.72 * R, -0.22 * R);
      ctx.quadraticCurveTo(side * 0.77 * R, 0.0, side * 0.71 * R, 0.24 * R);
      ctx.quadraticCurveTo(side * 0.68 * R, 0.10 * R, side * 0.70 * R, -0.18 * R);
      ctx.closePath();
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.fill();

      // Main sculpted curved leather/alcantara grip bolster
      ctx.beginPath();
      ctx.moveTo(side * 0.77 * R, -0.32 * R);
      ctx.quadraticCurveTo(side * 0.98 * R, -0.20 * R, side * 0.98 * R, 0.02 * R);
      ctx.quadraticCurveTo(side * 0.98 * R, 0.26 * R, side * 0.88 * R, 0.42 * R);
      ctx.quadraticCurveTo(side * 0.78 * R, 0.48 * R, side * 0.73 * R, 0.34 * R);
      ctx.quadraticCurveTo(side * 0.76 * R, 0.04 * R, side * 0.74 * R, -0.22 * R);
      ctx.closePath();
      fillAlcantara(ctx, '#181a1f');

      const gripLight = ctx.createLinearGradient(side * 0.74 * R, -0.28 * R, side * 0.98 * R, 0.38 * R);
      gripLight.addColorStop(0.0, 'rgba(255,255,255,0.12)');
      gripLight.addColorStop(0.45, 'rgba(0,0,0,0.06)');
      gripLight.addColorStop(1.0, 'rgba(0,0,0,0.58)');
      ctx.fillStyle = gripLight;
      ctx.fill();

      ctx.strokeStyle = hexToRgba(accentCol, 0.38);
      ctx.lineWidth = Math.max(0.9, R * 0.0055);
      ctx.stroke();
      ctx.restore();
    }

    // Crisp 12-o'clock centering stripe on top brow edge
    ctx.fillStyle = accentCol;
    roundedRectPath(ctx, -0.015 * R, -0.556 * R, 0.030 * R, 0.022 * R, 0.005 * R);
    ctx.fill();

    ctx.restore();
  }

  function drawShiftLedStrip(ctx, R, car) {
    const rpm = finiteOr(car.rpm, 0);
    const shiftRpm = CAR_CONSTANTS.iceShiftRpm || 12450;
    const minRpm = shiftRpm * 0.72;
    const frac = clamp((rpm - minRpm) / Math.max(100, shiftRpm - minRpm), 0, 1);
    const isShiftFlash = rpm >= shiftRpm - 60 && finiteOr(car.gear, 0) > 0;
    const flashOn = isShiftFlash && Math.sin(shiftLedPhase * 34) > -0.15;
    const litCount = isShiftFlash ? 15 : Math.round(frac * 15);
    const isPit = Boolean(car.pitLimiter || car.inPitLane);

    // Sleek glossy dark curved bezel nestled directly above OLED display (Mercedes photo layout!)
    ctx.beginPath();
    ctx.moveTo(-0.375 * R, -0.420 * R);
    ctx.quadraticCurveTo(0, -0.448 * R, 0.375 * R, -0.420 * R);
    ctx.lineTo(0.375 * R, -0.484 * R);
    ctx.quadraticCurveTo(0, -0.514 * R, -0.375 * R, -0.484 * R);
    ctx.closePath();
    ctx.fillStyle = '#06070a';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 0.85;
    ctx.stroke();

    const ledSpanHalf = 0.335 * R;
    const ledStep = (ledSpanHalf * 2) / 14;
    const ledR = Math.max(2.0, R * 0.0175);

    for (let i = 0; i < 15; i++) {
      const t = (i / 14) * 2 - 1; // [-1..1]
      const x = t * ledSpanHalf;
      // Subtle upward arch crowning gently above OLED center
      const y = -0.453 * R - (1 - t * t) * 0.025 * R;

      let lit = false;
      let color = SHIFT_LED_COLORS[i];

      if (isPit && (i === 0 || i === 1 || i === 13 || i === 14)) {
        lit = Math.sin(haloPulsePhase * 12) > 0;
        color = '#ffd600';
      } else if (isShiftFlash) {
        lit = flashOn;
        color = i >= 10 ? '#60a5fa' : '#e0f2fe';
      } else if (i < litCount) {
        lit = true;
      }

      if (lit) {
        const g = ctx.createRadialGradient(x, y, ledR * 0.15, x, y, ledR * 2.2);
        g.addColorStop(0, color);
        g.addColorStop(1, hexToRgba(color, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, ledR * 2.1, 0, TWO_PI);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(x, y, ledR * 0.80, 0, TWO_PI);
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = ledR * 0.44;
        ctx.stroke();
      } else {
        ctx.fillStyle = SHIFT_LED_DIM[i];
        ctx.beginPath();
        ctx.arc(x, y, ledR * 0.92, 0, TWO_PI);
        ctx.fill();
      }
    }
  }

  function drawSideFlagLeds(ctx, R, car, raceState) {
    const flag = raceState?.flag || 'GREEN';
    const yellowActive = flag === 'YELLOW' || flag === 'SC';
    const blueActive = Boolean(car.blueFlag);
    const overtakeLit = Boolean(car.overtakeActive || car.overtakeEligible || car.boostActive);
    const straightLit = finiteOr(car.aeroOpen, 0) > 0.25;
    const clipLit = Boolean(car.superClipping);
    const regenLit = finiteOr(car.mgukKW, 0) < -25;
    const fastBlink = Math.sin(haloPulsePhase * 14) > 0;
    const pulseBlink = Math.sin(haloPulsePhase * 7) > -0.1;

    // Compact 3+3 recessed LED pips tucked cleanly beside the OLED bezel
    const ledYs = [-0.29 * R, -0.17 * R, -0.05 * R];
    const ledR = Math.max(2.1, R * 0.019);

    for (let side = -1; side <= 1; side += 2) {
      const lx = side * 0.422 * R;
      for (let idx = 0; idx < 3; idx++) {
        let color = null;
        if (idx === 0) {
          if (yellowActive && fastBlink) color = '#ffd600';
          else if (blueActive && fastBlink) color = '#3b82f6';
        } else if (idx === 1) {
          if (overtakeLit) color = '#00e676';
          else if (straightLit) color = '#f43f8e';
        } else if (idx === 2) {
          if (clipLit && pulseBlink) color = '#f59e0b';
          else if (regenLit && pulseBlink) color = '#22d3ee';
        }

        const ly = ledYs[idx];
        ctx.fillStyle = '#07080c';
        ctx.beginPath();
        ctx.arc(lx, ly, ledR * 1.38, 0, TWO_PI);
        ctx.fill();

        if (color) {
          const g = ctx.createRadialGradient(lx, ly, ledR * 0.1, lx, ly, ledR * 2.5);
          g.addColorStop(0, color);
          g.addColorStop(1, hexToRgba(color, 0));
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(lx, ly, ledR * 2.4, 0, TWO_PI);
          ctx.fill();

          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(lx, ly, ledR, 0, TWO_PI);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.65)';
          ctx.beginPath();
          ctx.arc(lx - ledR * 0.25, ly - ledR * 0.25, ledR * 0.30, 0, TWO_PI);
          ctx.fill();
        } else {
          ctx.fillStyle = '#181c24';
          ctx.beginPath();
          ctx.arc(lx, ly, ledR * 0.88, 0, TWO_PI);
          ctx.fill();
        }
      }
    }
  }

  function drawOLEDDisplay(ctx, R, car, raceState, regSpec) {
    // Minimalist high-contrast OLED layout inspired by real Mercedes F1 dash:
    // Zero cramped overlapping text — huge white GEAR hero, clean left/right telemetry columns.
    const x = -0.37 * R;
    const y = -0.39 * R;
    const w = 0.74 * R;
    const h = 0.50 * R;

    // Outer recessed bezel housing
    roundedRectPath(ctx, x - 0.018 * R, y - 0.018 * R, w + 0.036 * R, h + 0.036 * R, 0.034 * R);
    ctx.fillStyle = '#06070a';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1.05;
    ctx.stroke();

    ctx.save();
    roundedRectPath(ctx, x, y, w, h, 0.022 * R);
    ctx.clip();

    // Deep high-contrast navy-black OLED backing
    const bg = ctx.createLinearGradient(0, y, 0, y + h);
    bg.addColorStop(0.0, '#070e1c');
    bg.addColorStop(0.45, '#050a14');
    bg.addColorStop(1.0, '#03060c');
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);

    // Subtle Mercedes-inspired faint structural grid lines (1 horizontal + 2 vertical)
    const topBandH = h * 0.17;
    const col1X = x + w * 0.32;
    const col2X = x + w * 0.68;
    ctx.strokeStyle = 'rgba(96,165,250,0.18)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(x, y + topBandH);
    ctx.lineTo(x + w, y + topBandH);
    ctx.moveTo(col1X, y + topBandH + h * 0.06);
    ctx.lineTo(col1X, y + h - h * 0.06);
    ctx.moveTo(col2X, y + topBandH + h * 0.06);
    ctx.lineTo(col2X, y + h - h * 0.06);
    ctx.stroke();

    // --- Top Strip: Position | SINGLE crisp mode pill | Lap ---
    const topCy = y + topBandH * 0.52;
    const topFs = Math.max(6.2, R * 0.044);
    const pos = Math.max(1, Math.round(finiteOr(car.position, 1)));
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${topFs}px ui-monospace, SFMono-Regular, monospace`;
    ctx.textAlign = 'left';
    ctx.fillStyle = pos === 1 ? '#fde047' : '#e2e8f0';
    ctx.fillText(`P${pos}`, x + w * 0.042, topCy);

    // Pick single highest-priority active status pill (zero crowding!)
    let pillText = finiteOr(car.aeroOpen, 0) > 0.25 ? 'STR' : 'CRN';
    let pillBg = finiteOr(car.aeroOpen, 0) > 0.25 ? '#f43f8e' : '#1e293b';
    let pillFg = '#f8fafc';
    if (car.pitLimiter || car.inPitLane) {
      pillText = 'PIT';
      pillBg = '#ffd600';
      pillFg = '#09090b';
    } else if (car.boostActive) {
      pillText = 'BOOST';
      pillBg = '#ef4444';
      pillFg = '#fef08a';
    } else if (car.superClipping) {
      pillText = 'CLIP';
      pillBg = Math.sin(haloPulsePhase * 16) > -0.25 ? '#f59e0b' : '#451a03';
      pillFg = Math.sin(haloPulsePhase * 16) > -0.25 ? '#09090b' : '#fbbf24';
    } else if (car.overtakeActive || car.overtakeEligible) {
      pillText = 'OVTK';
      pillBg = '#00e676';
      pillFg = '#041b0c';
    }
    const pillW = Math.max(26, w * 0.23);
    const pillH = topBandH * 0.72;
    roundedRectPath(ctx, -pillW * 0.5, topCy - pillH * 0.5, pillW, pillH, 2.2);
    ctx.fillStyle = pillBg;
    ctx.fill();
    ctx.fillStyle = pillFg;
    ctx.textAlign = 'center';
    ctx.font = `900 ${Math.max(5.0, R * 0.036)}px system-ui, sans-serif`;
    ctx.fillText(pillText, 0, topCy + 0.35);

    const lapNum = Math.max(1, Math.round(finiteOr(car.lap, 1)));
    const lapLim = Math.max(lapNum, Math.round(finiteOr(raceState?.lapLimit, 5)));
    ctx.font = `800 ${topFs}px ui-monospace, SFMono-Regular, monospace`;
    ctx.textAlign = 'right';
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(`L${lapNum}/${lapLim}`, x + w * 0.958, topCy);

    // --- Center Hero: HUGE White GEAR Digit ---
    const gear = Math.round(clamp(finiteOr(car.gear, 0), 0, 8));
    const gearStr = gear === 0 ? 'N' : String(gear);
    const shiftRpm = CAR_CONSTANTS.iceShiftRpm || 12450;
    const shiftWarn = finiteOr(car.rpm, 0) >= shiftRpm - 100 && gear > 0;
    const bodyTop = y + topBandH;
    const bodyH = h - topBandH;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.max(22, R * 0.258)}px ui-monospace, SFMono-Regular, monospace`;
    ctx.fillStyle = shiftWarn
      ? (Math.sin(shiftLedPhase * 28) > 0 ? '#f87171' : '#fde047')
      : '#ffffff';
    ctx.fillText(gearStr, 0, bodyTop + bodyH * 0.43);

    // Subtle compound badge pip + tiny AUTO tag neatly tucked below Gear
    const compoundKey = car.tyreCompound && TYRE_COMPOUNDS[car.tyreCompound] ? car.tyreCompound : 'MEDIUM';
    const compound = TYRE_COMPOUNDS[compoundKey];
    const subY = bodyTop + bodyH * 0.84;
    const pipR = Math.max(4.0, R * 0.028);
    ctx.fillStyle = '#070b12';
    ctx.beginPath();
    ctx.arc(-w * 0.075, subY, pipR, 0, TWO_PI);
    ctx.fill();
    ctx.strokeStyle = compound.ringColor;
    ctx.lineWidth = Math.max(1.2, pipR * 0.28);
    ctx.stroke();
    ctx.fillStyle = compound.ringColor;
    ctx.font = `900 ${Math.max(4.8, pipR * 1.18)}px system-ui, sans-serif`;
    ctx.fillText(compound.code, -w * 0.075, subY + 0.3);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#7dd3fc';
    ctx.font = `800 ${Math.max(4.6, R * 0.029)}px system-ui, sans-serif`;
    ctx.fillText('AUTO', -w * 0.025, subY + 0.2);

    // --- Left Column: ERS Mode + DEP label + Delta/Lap Dot ---
    const leftX = x + w * 0.048;
    const ersKey = car.ersMode && ERS_MODES[car.ersMode] ? car.ersMode : 'BAL';
    const ersInfo = ERS_MODES[ersKey];
    const depKey = car.deployMode && DEPLOY_MODES[car.deployMode] ? car.deployMode : 'HIGH';
    const depInfo = DEPLOY_MODES[depKey];

    ctx.textAlign = 'left';
    ctx.font = `700 ${Math.max(4.6, R * 0.029)}px system-ui, sans-serif`;
    ctx.fillStyle = '#64748b';
    ctx.fillText('ERS', leftX, bodyTop + bodyH * 0.16);

    ctx.font = `900 ${Math.max(8.0, R * 0.068)}px ui-monospace, SFMono-Regular, monospace`;
    ctx.fillStyle = ersInfo.color;
    ctx.fillText(ersInfo.label, leftX, bodyTop + bodyH * 0.35);

    ctx.font = `800 ${Math.max(5.0, R * 0.036)}px ui-monospace, SFMono-Regular, monospace`;
    ctx.fillStyle = '#64748b';
    ctx.fillText('DEP', leftX, bodyTop + bodyH * 0.56);
    ctx.fillStyle = depInfo.color;
    ctx.fillText(depInfo.label, leftX + w * 0.118, bodyTop + bodyH * 0.56);

    // Live delta/lap indicator dot + concise readout
    const hasDelta = Number.isFinite(car.delta) || (lapNum >= 2 && finiteOr(car.bestLapTime, 0) > 5);
    const dVal = hasDelta ? clamp(deltaSmooth, -9.99, 9.99) : 0;
    const dColor = !hasDelta ? '#475569' : dVal <= 0 ? '#00e676' : '#ef4444';
    const dotR = Math.max(2.0, R * 0.015);
    const deltaY = bodyTop + bodyH * 0.81;
    ctx.fillStyle = dColor;
    ctx.beginPath();
    ctx.arc(leftX + dotR, deltaY, dotR, 0, TWO_PI);
    ctx.fill();
    ctx.font = `800 ${Math.max(5.6, R * 0.044)}px ui-monospace, SFMono-Regular, monospace`;
    ctx.fillStyle = !hasDelta ? '#64748b' : dColor;
    ctx.fillText(
      hasDelta ? `${dVal <= 0 ? '−' : '+'}${Math.abs(dVal).toFixed(2)}` : '--.--',
      leftX + dotR * 2 + 3,
      deltaY + 0.3
    );

    // --- Right Column: Crisp SPD km/h + SOC % Bar + 4 Tiny Color-Coded Tyre Temp Blocks ---
    const rightX = x + w * 0.952;
    const rColLeft = col2X + w * 0.036;
    const rColW = rightX - rColLeft;
    const kmh = Math.round(clamp(finiteOr(car.speed, 0) * 3.6, 0, 420));

    ctx.textAlign = 'right';
    ctx.font = `900 ${Math.max(10.5, R * 0.094)}px ui-monospace, SFMono-Regular, monospace`;
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(String(kmh), rightX, bodyTop + bodyH * 0.21);
    ctx.font = `700 ${Math.max(4.4, R * 0.027)}px system-ui, sans-serif`;
    ctx.fillStyle = '#64748b';
    ctx.fillText('KM/H', rightX, bodyTop + bodyH * 0.37);

    // Clean SOC % label row (zero overlap with bar!)
    const batCap = Math.max(0.5, finiteOr(regSpec?.batteryCapacityMJ, 4.0));
    const batMJ = clamp(finiteOr(car.batteryMJ, batCap * 0.5), 0, batCap);
    const socFrac = clamp(batMJ / batCap, 0, 1);
    const socCol = socFrac < 0.18
      ? (Math.sin(haloPulsePhase * 14) > 0 ? '#ef4444' : '#f97316')
      : socFrac < 0.42
        ? '#f59e0b'
        : '#00e676';

    ctx.textAlign = 'left';
    ctx.font = `700 ${Math.max(4.4, R * 0.028)}px system-ui, sans-serif`;
    ctx.fillStyle = '#64748b';
    ctx.fillText('SOC', rColLeft, bodyTop + bodyH * 0.51);
    ctx.textAlign = 'right';
    ctx.font = `800 ${Math.max(5.0, R * 0.036)}px ui-monospace, SFMono-Regular, monospace`;
    ctx.fillStyle = socCol;
    ctx.fillText(`${Math.round(socFrac * 100)}%`, rightX, bodyTop + bodyH * 0.51);

    // Clean thin Battery SoC bar strictly BELOW label
    const socBarY = bodyTop + bodyH * 0.57;
    const socBarH = Math.max(3.2, bodyH * 0.068);
    roundedRectPath(ctx, rColLeft, socBarY, rColW, socBarH, 1.5);
    ctx.fillStyle = '#132033';
    ctx.fill();
    if (socFrac > 0.01) {
      roundedRectPath(ctx, rColLeft, socBarY, Math.max(2.5, rColW * socFrac), socBarH, 1.5);
      ctx.fillStyle = socCol;
      ctx.fill();
    }

    // 4 tiny color-coded tyre thermal blocks (2×2 grid: FL FR / RL RR)
    const tGapX = Math.max(2.5, rColW * 0.10);
    const tGapY = Math.max(2.0, bodyH * 0.042);
    const tBlockW = (rColW - tGapX) * 0.5;
    const tBlockH = Math.max(5.8, bodyH * 0.112);
    const tTopY = bodyTop + bodyH * 0.695;
    const tyreGrid = [
      { data: car.tyres?.fl, bx: rColLeft,              by: tTopY },
      { data: car.tyres?.fr, bx: rColLeft + tBlockW + tGapX, by: tTopY },
      { data: car.tyres?.rl, bx: rColLeft,              by: tTopY + tBlockH + tGapY },
      { data: car.tyres?.rr, bx: rColLeft + tBlockW + tGapX, by: tTopY + tBlockH + tGapY },
    ];
    for (let i = 0; i < tyreGrid.length; i++) {
      const tg = tyreGrid[i];
      const temp = finiteOr(tg.data?.temp, compound.startTemp);
      const wear = clamp(finiteOr(tg.data?.wear, 0), 0, 1);
      const life = clamp(1 - wear, 0, 1);
      const tCol = getTyreTempColor(temp, compound);

      roundedRectPath(ctx, tg.bx, tg.by, tBlockW, tBlockH, 1.8);
      ctx.fillStyle = hexToRgba(tCol, 0.28);
      ctx.fill();
      ctx.strokeStyle = tCol;
      ctx.lineWidth = 1.0;
      ctx.stroke();

      // Tiny inner tyre life fill bar scaled horizontally
      const innerPad = 1.2;
      const fillMaxW = Math.max(2, tBlockW - innerPad * 2);
      ctx.fillStyle = hexToRgba(tCol, 0.85);
      ctx.fillRect(tg.bx + innerPad, tg.by + innerPad, fillMaxW * life, Math.max(1.5, tBlockH - innerPad * 2));
    }

    // Subtle anti-glare OLED glass sheen
    const glassGrad = ctx.createLinearGradient(x, y, x + w, y + h);
    glassGrad.addColorStop(0.0, 'rgba(255,255,255,0.06)');
    glassGrad.addColorStop(0.32, 'rgba(255,255,255,0.01)');
    glassGrad.addColorStop(1.0, 'rgba(0,0,0,0.06)');
    ctx.fillStyle = glassGrad;
    ctx.fillRect(x, y, w, h);

    ctx.restore();
  }

  function drawWheelControls(ctx, R, car, inputState) {
    const hoveredId = extractControlId(inputState?.hoveredControl);
    const activeId = extractControlId(inputState?.activeControl);
    const mouseSteerOn = Boolean(inputState?.mouseSteerEnabled);

    const ersKey = car.ersMode && ERS_MODES[car.ersMode] ? car.ersMode : 'BAL';
    const ersIdx = Math.max(0, ERS_MODE_ORDER.indexOf(ersKey));
    const diffNorm = clamp(
      (finiteOr(car.diffLock, CAR_CONSTANTS.defaultDiffLock) - CAR_CONSTANTS.minDiffLock)
        / Math.max(0.01, CAR_CONSTANTS.maxDiffLock - CAR_CONSTANTS.minDiffLock),
      0,
      1
    );
    const bbNorm = clamp(
      (finiteOr(car.brakeBias, CAR_CONSTANTS.defaultBrakeBias) - CAR_CONSTANTS.minBrakeBias)
        / Math.max(0.01, CAR_CONSTANTS.maxBrakeBias - CAR_CONSTANTS.minBrakeBias),
      0,
      1
    );

    for (let i = 0; i < WHEEL_CONTROLS.length; i++) {
      const c = WHEEL_CONTROLS[i];
      const cx = c.x * R;
      const cy = c.y * R;
      const r = c.r * R;
      const isHover = c.id === 'BB'
        ? (hoveredId === 'BB' || hoveredId === 'BB-' || hoveredId === 'BB+')
        : hoveredId === c.id;
      const isActive = c.id === 'BB'
        ? (activeId === 'BB' || activeId === 'BB-' || activeId === 'BB+')
        : activeId === c.id;

      ctx.save();
      ctx.translate(cx, cy);

      if (c.kind === 'rotary') {
        // 3 Signature Mercedes-inspired Bottom Rotary Dials:
        //   Yellow (ERS), Blue (DIFF), Teal (BB) with knurled outer rings, ticks & white pointer needle!
        const dialAngle = c.id === 'ERS'
          ? -Math.PI * 0.80 + (ersIdx / 3) * Math.PI * 0.60
          : c.id === 'DIFF'
            ? -Math.PI * 0.82 + diffNorm * Math.PI * 0.64
            : -Math.PI * 0.82 + bbNorm * Math.PI * 0.64;

        // Crisp recessed outer bezel ring behind dial ticks
        ctx.fillStyle = '#06070a';
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.18, 0, TWO_PI);
        ctx.fill();

        // Radial tick marks around upper/side arc
        const tickCount = c.id === 'ERS' ? 4 : 7;
        for (let t = 0; t < tickCount; t++) {
          const f = tickCount > 1 ? t / (tickCount - 1) : 0;
          const ang = (c.id === 'ERS' ? -Math.PI * 0.80 : -Math.PI * 0.82)
            + f * (c.id === 'ERS' ? Math.PI * 0.60 : Math.PI * 0.64);
          const isCur = c.id === 'ERS'
            ? t === ersIdx
            : c.id === 'DIFF'
              ? Math.abs(f - diffNorm) <= 0.10
              : Math.abs(f - bbNorm) <= 0.10;
          ctx.strokeStyle = isCur ? '#ffffff' : hexToRgba(c.accent, 0.45);
          ctx.lineWidth = isCur ? Math.max(2.0, r * 0.13) : Math.max(1.1, r * 0.075);
          ctx.beginPath();
          ctx.moveTo(Math.cos(ang) * r * 0.98, Math.sin(ang) * r * 0.98);
          ctx.lineTo(Math.cos(ang) * r * 1.24, Math.sin(ang) * r * 1.24);
          ctx.stroke();
        }

        // Hover / Active halo arc (half-rim hint on BB dial for -/+ clickable sides!)
        if (isHover || isActive) {
          ctx.strokeStyle = isActive ? '#ffffff' : '#e2e8f0';
          ctx.lineWidth = Math.max(1.8, r * 0.11);
          ctx.beginPath();
          if (c.id === 'BB' && (hoveredId === 'BB-' || activeId === 'BB-')) {
            ctx.arc(0, 0, r * 1.28, Math.PI * 0.5, Math.PI * 1.5);
          } else if (c.id === 'BB' && (hoveredId === 'BB+' || activeId === 'BB+')) {
            ctx.arc(0, 0, r * 1.28, -Math.PI * 0.5, Math.PI * 0.5);
          } else {
            ctx.arc(0, 0, r * 1.28, 0, TWO_PI);
          }
          ctx.stroke();
        }

        // Knurled scalloped outer grip teeth (16 flutes!)
        const teeth = 16;
        ctx.fillStyle = c.rimDark;
        ctx.beginPath();
        for (let k = 0; k < teeth * 2; k++) {
          const ang = dialAngle + (k / (teeth * 2)) * TWO_PI;
          const tr = (k % 2 === 0) ? r * 1.00 : r * 0.87;
          const tx = Math.cos(ang) * tr;
          const ty = Math.sin(ang) * tr;
          if (k === 0) ctx.moveTo(tx, ty);
          else ctx.lineTo(tx, ty);
        }
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.65)';
        ctx.lineWidth = 0.8;
        ctx.stroke();

        // Anodized color-coded rotary face (Yellow ERS, Blue DIFF, Teal BB)
        const knobGrad = ctx.createRadialGradient(-r * 0.22, -r * 0.24, r * 0.08, 0, 0, r * 0.84);
        knobGrad.addColorStop(0.0, c.accent);
        knobGrad.addColorStop(0.55, c.color);
        knobGrad.addColorStop(1.0, c.rimDark);
        ctx.fillStyle = knobGrad;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.80, 0, TWO_PI);
        ctx.fill();

        // Subtle dark center boss cap + crisp white indicator needle
        ctx.fillStyle = '#0e1117';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.24, 0, TWO_PI);
        ctx.fill();

        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(2.0, r * 0.145);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(Math.cos(dialAngle) * r * 0.16, Math.sin(dialAngle) * r * 0.16);
        ctx.lineTo(Math.cos(dialAngle) * r * 0.86, Math.sin(dialAngle) * r * 0.86);
        ctx.stroke();

        // Tiny subtle - / + indicators flanking right TEAL BB dial (shows clickable halves!)
        if (c.id === 'BB') {
          ctx.fillStyle = 'rgba(203,213,225,0.72)';
          ctx.font = `900 ${Math.max(6, r * 0.42)}px ui-monospace, monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('−', -r * 1.18, r * 0.85);
          ctx.fillText('+', r * 1.18, r * 0.85);
        }

        // Crisp silkscreen color-coded label plaque cleanly below dial
        const lblW = r * 1.48;
        const lblH = r * 0.56;
        const lblY = r * 1.06;
        roundedRectPath(ctx, -lblW * 0.5, lblY, lblW, lblH, lblH * 0.26);
        ctx.fillStyle = c.labelBg;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 0.7;
        ctx.stroke();
        ctx.fillStyle = c.labelFg;
        ctx.font = `900 ${Math.max(5.5, r * 0.37)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(c.label, 0, lblY + lblH * 0.53);
      } else {
        // Minimal raised-collar F1 airplane push switch (like Mercedes guide!)
        let capColor = c.color;
        let collarColor = c.collar;
        let lit = false;
        let ledColor = null;

        if (c.id === 'BST' && (car.boostActive || isActive)) {
          lit = true;
          capColor = '#16a34a';
          collarColor = '#4ade80';
        } else if (c.id === 'AERO' && (finiteOr(car.aeroOpen, 0) > 0.12 || car.aeroRequested)) {
          lit = true;
          capColor = '#f43f8e';
          collarColor = '#fbcfe8';
        } else if (c.id === 'BOX' && (car.pitRequested || car.inPitLane)) {
          lit = true;
          capColor = '#eab308';
          collarColor = '#fef08a';
        } else if (c.id === 'MS') {
          ledColor = mouseSteerOn ? '#22c55e' : '#64748b';
          capColor = mouseSteerOn ? '#14532d' : '#1e293b';
          collarColor = mouseSteerOn ? '#4ade80' : '#94a3b8';
        }

        // Glow aura when active or hovered
        if (lit || isHover || isActive) {
          const glowCol = lit ? collarColor : isActive ? '#ffffff' : '#38bdf8';
          const g = ctx.createRadialGradient(0, 0, r * 0.5, 0, 0, r * 1.65);
          g.addColorStop(0, hexToRgba(glowCol, isActive ? 0.78 : 0.44));
          g.addColorStop(1, hexToRgba(glowCol, 0));
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(0, 0, r * 1.6, 0, TWO_PI);
          ctx.fill();
        }

        // Sculpted raised protective bezel collar socket (prevents accidental presses)
        ctx.fillStyle = '#07090d';
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.24, 0, TWO_PI);
        ctx.fill();

        const collarGrad = ctx.createLinearGradient(0, -r * 1.2, 0, r * 1.2);
        collarGrad.addColorStop(0.0, 'rgba(255,255,255,0.34)');
        collarGrad.addColorStop(0.32, isHover ? '#ffffff' : collarColor);
        collarGrad.addColorStop(1.0, 'rgba(0,0,0,0.82)');
        ctx.strokeStyle = collarGrad;
        ctx.lineWidth = Math.max(2.0, r * (isHover ? 0.24 : 0.20));
        ctx.beginPath();
        ctx.arc(0, 0, r * 1.04, 0, TWO_PI);
        ctx.stroke();

        // Recessed inner collar shadow ring
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.lineWidth = Math.max(1.2, r * 0.12);
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.86, 0, TWO_PI);
        ctx.stroke();

        // Concave tactile cap (depresses slightly on active press)
        const pressOffset = isActive ? r * 0.09 : 0;
        const capGrad = ctx.createRadialGradient(-r * 0.22, -r * 0.26 + pressOffset, r * 0.08, 0, pressOffset, r * 0.84);
        capGrad.addColorStop(0.0, 'rgba(255,255,255,0.32)');
        capGrad.addColorStop(0.36, capColor);
        capGrad.addColorStop(1.0, 'rgba(0,0,0,0.72)');
        ctx.fillStyle = capGrad;
        ctx.beginPath();
        ctx.arc(0, pressOffset, r * 0.78, 0, TWO_PI);
        ctx.fill();

        // MS status micro-LED pip
        if (ledColor) {
          ctx.fillStyle = ledColor;
          ctx.beginPath();
          ctx.arc(0, -r * 0.34 + pressOffset, Math.max(1.7, r * 0.13), 0, TWO_PI);
          ctx.fill();
        }

        // Crisp centered button label
        const fg = (c.id === 'BOX' && lit) ? '#09090b' : '#ffffff';
        ctx.fillStyle = fg;
        const fs = c.label.length >= 4
          ? Math.max(5.0, r * 0.40)
          : Math.max(5.6, r * 0.46);
        ctx.font = `900 ${fs}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(c.label, 0, (ledColor ? r * 0.13 : 0.02) + pressOffset);
      }

      ctx.restore();
    }
  }

  function drawGlovedHands(ctx, R, team) {
    // Minimalist low-bulk gloved driver hands wrapping cleanly around the outer grips
    // (never obscures side buttons, never drops heavily over the bottom .key-legend!)
    const gloveAccent = team.accent || '#00d2be';
    const gloveBase = '#171a20';

    for (let side = -1; side <= 1; side += 2) {
      ctx.save();

      // Subtle tapered Nomex wrist fading smoothly into the dark lower cockpit shadow
      const wristGrad = ctx.createLinearGradient(0, 0.24 * R, 0, 0.62 * R);
      wristGrad.addColorStop(0.0, 'rgba(20,23,29,0.92)');
      wristGrad.addColorStop(0.55, 'rgba(12,14,18,0.68)');
      wristGrad.addColorStop(1.0, 'rgba(8,10,14,0.0)');
      ctx.beginPath();
      ctx.moveTo(side * 0.80 * R, 0.24 * R);
      ctx.lineTo(side * 0.99 * R, 0.20 * R);
      ctx.quadraticCurveTo(side * 1.04 * R, 0.42 * R, side * 1.06 * R, 0.62 * R);
      ctx.lineTo(side * 0.80 * R, 0.62 * R);
      ctx.quadraticCurveTo(side * 0.78 * R, 0.42 * R, side * 0.80 * R, 0.24 * R);
      ctx.closePath();
      ctx.fillStyle = wristGrad;
      ctx.fill();

      // Thin team accent cuff piping
      ctx.strokeStyle = hexToRgba(gloveAccent, 0.82);
      ctx.lineWidth = Math.max(2.0, R * 0.018);
      ctx.beginPath();
      ctx.moveTo(side * 0.81 * R, 0.30 * R);
      ctx.lineTo(side * 1.00 * R, 0.27 * R);
      ctx.stroke();

      // Compact palm/knuckle glove gripping outer wheel rim
      ctx.beginPath();
      ctx.moveTo(side * 0.83 * R, -0.18 * R);
      ctx.quadraticCurveTo(side * 1.01 * R, -0.14 * R, side * 1.03 * R, 0.04 * R);
      ctx.quadraticCurveTo(side * 1.03 * R, 0.24 * R, side * 0.92 * R, 0.31 * R);
      ctx.quadraticCurveTo(side * 0.80 * R, 0.29 * R, side * 0.78 * R, 0.14 * R);
      ctx.quadraticCurveTo(side * 0.77 * R, -0.05 * R, side * 0.83 * R, -0.18 * R);
      ctx.closePath();

      const gGrad = ctx.createRadialGradient(
        side * 0.91 * R, 0.03 * R, R * 0.02,
        side * 0.91 * R, 0.05 * R, R * 0.24
      );
      gGrad.addColorStop(0.0, '#363c47');
      gGrad.addColorStop(0.50, gloveBase);
      gGrad.addColorStop(1.0, '#090b0f');
      ctx.fillStyle = gGrad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      // Subtle team accent knuckle seam
      ctx.strokeStyle = hexToRgba(team.primary || gloveAccent, 0.72);
      ctx.lineWidth = Math.max(1.5, R * 0.013);
      ctx.beginPath();
      ctx.moveTo(side * 0.90 * R, -0.10 * R);
      ctx.quadraticCurveTo(side * 0.97 * R, 0.04 * R, side * 0.91 * R, 0.19 * R);
      ctx.stroke();

      // Subtle finger seams wrapped around grip
      ctx.strokeStyle = 'rgba(0,0,0,0.58)';
      ctx.lineWidth = 1.2;
      for (let f = 0; f < 3; f++) {
        const fy = (-0.06 + f * 0.088) * R;
        ctx.beginPath();
        ctx.moveTo(side * 0.83 * R, fy);
        ctx.quadraticCurveTo(side * 0.92 * R, fy + 0.012 * R, side * 1.00 * R, fy);
        ctx.stroke();
      }

      // Compact ergonomic thumb tucked along grip edge (clear of side buttons!)
      ctx.beginPath();
      ctx.moveTo(side * 0.82 * R, -0.11 * R);
      ctx.quadraticCurveTo(side * 0.75 * R, -0.12 * R, side * 0.73 * R, -0.04 * R);
      ctx.quadraticCurveTo(side * 0.73 * R, 0.04 * R, side * 0.80 * R, 0.04 * R);
      ctx.closePath();
      ctx.fillStyle = '#1b1f26';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 0.8;
      ctx.stroke();

      ctx.restore();
    }
  }

  function render(ctx, width, height, car, raceState, regSpec, inputState, renderer3d, track, cars, dt) {
    if (!ctx || !(width > 0) || !(height > 0)) return;
    if (layout.width !== width || layout.height !== height) {
      updateLayout(layout, width, height);
    }
    ensurePatterns(ctx);

    const safeCar = car || {};
    const safeReg = regSpec || DEFAULT_REG;
    const team = safeCar.team || DEFAULT_TEAM;
    const driver = safeCar.driver || DEFAULT_DRIVER;
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
    const wetness = clamp(finiteOr(raceState?.wetness, 0), 0, 1);

    const phase = raceState?.phase;
    const curGear = Math.round(finiteOr(safeCar.gear, 0));
    if (phase === 'MENU' || (phase === 'LIGHTS' && finiteOr(raceState?.time, 0) < 0.08)) {
      deltaSmooth = 0;
      gLatSmooth = 0;
      gLonSmooth = 0;
      heaveSmooth = 0;
      lastGear = curGear;
      lastShiftDir = 1;
    } else if (curGear !== lastGear) {
      // Update shift direction memory cleanly
      if (hasRenderedOnce) {
        lastShiftDir = curGear > lastGear ? 1 : -1;
      }
      lastGear = curGear;
    }

    // Smooth physics G-force bob & kerb rumble vibrations
    const targetGLat = clamp(finiteOr(safeCar.ay, 0) / CAR_CONSTANTS.gravity, -5, 5);
    const targetGLon = clamp(finiteOr(safeCar.ax, 0) / CAR_CONSTANTS.gravity, -6, 6);
    const targetHeave = clamp(finiteOr(safeCar.heave, 0), -0.08, 0.08);
    const blend = 1 - Math.exp(-safeDt * 12);
    gLatSmooth = lerp(gLatSmooth, targetGLat, blend);
    gLonSmooth = lerp(gLonSmooth, targetGLon, blend);
    heaveSmooth = lerp(heaveSmooth, targetHeave, blend);

    const speed = Math.max(0, finiteOr(safeCar.speed, 0));
    wheelSpinPhase = (wheelSpinPhase + (speed / CAR_CONSTANTS.wheelRadiusFrontM) * safeDt) % (TWO_PI * 100);
    haloPulsePhase += safeDt;
    shiftLedPhase += safeDt;

    // Live lap delta calculation (smoothed)
    let rawDelta = null;
    if (Number.isFinite(safeCar.delta)) {
      rawDelta = safeCar.delta;
    } else if (safeCar.lap >= 2 && finiteOr(safeCar.bestLapTime, 0) > 5 && finiteOr(track?.length, 0) > 100) {
      const sFrac = clamp(finiteOr(safeCar.s, 0) / track.length, 0, 1);
      const elapsed = finiteOr(safeCar.raceTime, 0) - finiteOr(safeCar.lapStartTime, 0);
      if (sFrac > 0.02 && elapsed > 0) {
        rawDelta = elapsed - sFrac * safeCar.bestLapTime;
      } else if (finiteOr(safeCar.lastLapTime, 0) > 5) {
        rawDelta = safeCar.lastLapTime - safeCar.bestLapTime;
      }
    }
    if (rawDelta !== null) {
      deltaSmooth = lerp(deltaSmooth, clamp(rawDelta, -9.99, 9.99), 1 - Math.exp(-safeDt * 4));
    }

    // Subtle cockpit chassis G-force shift + kerb/gravel/spin-out/wall vibration
    const kerbAmp = clamp(finiteOr(safeCar.kerbRumble, 0), 0, 1) * 3.8;
    const speedVib = clamp(speed / 95, 0, 1) * 0.7;
    const wallVib = safeCar.hitWall ? 4.8 : 0;
    const onGravel = safeCar.surface === 'GRAVEL';
    const gravelAmp = onGravel ? clamp(speed / 26, 0.35, 1) * 5.4 : 0;
    const yawErrAbs = Math.abs(finiteOr(safeCar.yawErr, 0));
    const spinSeverity = yawErrAbs > 0.55 ? clamp((yawErrAbs - 0.55) / 0.85, 0, 1) : 0;
    const spinAmp = spinSeverity * clamp(speed / 18, 0.45, 1) * 6.5;

    const totalVibX = kerbAmp + speedVib + wallVib + gravelAmp + spinAmp;
    const totalVibY = kerbAmp * 1.1 + speedVib * 0.9 + wallVib + gravelAmp * 1.25 + spinAmp * 0.95;
    // Layered gravel/spin rattle frequencies for visceral steering-wheel rumble
    const vibX = Math.sin(haloPulsePhase * 59.3) * totalVibX
      + (onGravel ? Math.sin(haloPulsePhase * 117.7) * gravelAmp * 0.45 : 0);
    const vibY = Math.cos(haloPulsePhase * 71.7) * totalVibY
      + (onGravel ? Math.cos(haloPulsePhase * 103.3) * gravelAmp * 0.5 : 0);
    const wheelShudderDeg = (onGravel ? Math.sin(haloPulsePhase * 89.1) * gravelAmp * 0.42 : 0)
      + (spinSeverity > 0 ? Math.sin(haloPulsePhase * 43.7) * spinAmp * 0.55 : 0);

    const chassisShiftX = -gLatSmooth * 1.55 + vibX * 0.45;
    const chassisShiftY = gLonSmooth * 1.05 - heaveSmooth * 52 + vibY * 0.45;

    const steerAngle = clamp(finiteOr(safeCar.steerAngle, 0), -0.45, 0.45);
    const steerWheelDeg = clamp(finiteOr(safeCar.steerWheelDeg, 0), -135, 135);

    ctx.save();

    // 1. Active Front Wing (visible behind tyres & flanking nose tip)
    drawActiveFrontWing(ctx, layout, safeCar, team, chassisShiftX * 1.15, chassisShiftY * 1.15);

    // 2. Exposed Carbon Pushrod Wishbones & Dynamic Steering Track Rod
    drawSuspension(ctx, layout, safeCar, steerAngle, chassisShiftX, chassisShiftY);

    // 3. Steering 18" Narrow 2026 Front Tyres + Pirelli Rings + Glowing Brake Ducts
    drawFrontTyres(ctx, layout, safeCar, steerAngle, wetness, chassisShiftX, chassisShiftY);

    // 4. Wet Front-Tyre Spray Mist Particles
    drawWetSpray(ctx, layout, safeCar, wetness, safeDt, chassisShiftX, chassisShiftY);

    // 5. Tapered Team-Painted Nosecone with Crisp Racing Number
    drawNosecone(ctx, layout, safeCar, team, driver, chassisShiftX, chassisShiftY);

    // 6. Matte Woven-Carbon Monocoque Tub & Alcantara Shoulder Padding
    drawMonocoqueTub(ctx, layout, team, chassisShiftX, chassisShiftY);

    // 7. Sleek Central Titanium/Carbon Halo & Upper Arched Hoop with 2026 Glass Accent Glow
    drawHalo(ctx, layout, safeCar, raceState, team, chassisShiftX, chassisShiftY);

    // 7b. Ultra-Sleek 2026 F1 TV Halo Glass Dash (top center, never blocks horizon)
    drawHaloGlassDash(ctx, layout, safeCar, raceState, safeReg, chassisShiftX, chassisShiftY);

    // 8. Left & Right Aerodynamic Carbon Wing Mirrors with Live Rear-View Feeds
    drawRearViewMirrors(ctx, layout, safeCar, raceState, team, renderer3d, track, cars, chassisShiftX, chassisShiftY);

    // 9. Hyper-Detailed Interactive Rotating F1 Steering Wheel
    const wheelShiftX = chassisShiftX * 0.35 + vibX * 0.72;
    const wheelShiftY = chassisShiftY * 0.35 + vibY * 0.72;
    ctx.save();
    ctx.translate(layout.wheelX + wheelShiftX, layout.wheelY + wheelShiftY);
    ctx.rotate((steerWheelDeg + wheelShudderDeg) * DEG2RAD);

    drawShiftPaddles(ctx, layout.wheelR, safeCar);
    drawWheelBody(ctx, layout.wheelR, team);
    drawShiftLedStrip(ctx, layout.wheelR, safeCar);
    drawSideFlagLeds(ctx, layout.wheelR, safeCar, raceState);
    drawOLEDDisplay(ctx, layout.wheelR, safeCar, raceState, safeReg);
    drawWheelControls(ctx, layout.wheelR, safeCar, inputState);
    drawGlovedHands(ctx, layout.wheelR, team);

    ctx.restore();
    ctx.restore();

    hasRenderedOnce = true;
  }

  function renderTCam(ctx, width, height, car, raceState, regSpec, inputState, renderer3d, track, cars, dt) {
    // Authentic F1 Broadcast T-CAM perspective overlay (matching real Mercedes #12 T-Cam reference!)
    // Keeps center & top 65% of the track completely wide open for fast racing visibility.
    void inputState;
    void regSpec;
    if (!ctx || !(width > 0) || !(height > 0)) return;
    if (layout.width !== width || layout.height !== height) {
      updateLayout(layout, width, height);
    }
    ensurePatterns(ctx);

    const safeCar = car || {};
    const team = safeCar.team || DEFAULT_TEAM;
    const driver = safeCar.driver || DEFAULT_DRIVER;
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;
    const wetness = clamp(finiteOr(raceState?.wetness, 0), 0, 1);

    const speed = Math.max(0, finiteOr(safeCar.speed, 0));
    wheelSpinPhase = (wheelSpinPhase + (speed / CAR_CONSTANTS.wheelRadiusFrontM) * safeDt) % (TWO_PI * 100);
    haloPulsePhase += safeDt;

    // Gentle physics G-force sway
    const targetGLat = clamp(finiteOr(safeCar.ay, 0) / CAR_CONSTANTS.gravity, -5, 5);
    const targetGLon = clamp(finiteOr(safeCar.ax, 0) / CAR_CONSTANTS.gravity, -6, 6);
    const blend = 1 - Math.exp(-safeDt * 12);
    gLatSmooth = lerp(gLatSmooth, targetGLat, blend);
    gLonSmooth = lerp(gLonSmooth, targetGLon, blend);

    const kerbAmp = clamp(finiteOr(safeCar.kerbRumble, 0), 0, 1) * 2.2;
    const vibX = Math.sin(haloPulsePhase * 59.3) * kerbAmp;
    const vibY = Math.cos(haloPulsePhase * 71.7) * kerbAmp;
    const sx = -gLatSmooth * 1.1 + vibX * 0.4;
    const sy = gLonSmooth * 0.75 + vibY * 0.4;

    const cx = width * 0.5 + sx;
    const paintPrimary = team.primary || '#c7d0d6';
    const paintSecondary = team.secondary || '#0b0f13';
    const paintAccent = team.accent || '#00d2be';
    const steerAngle = clamp(finiteOr(safeCar.steerAngle, 0), -0.45, 0.45);
    const sinSteer = Math.sin(steerAngle);
    const steerWheelDeg = clamp(finiteOr(safeCar.steerWheelDeg, 0), -135, 135);
    const compoundKey = safeCar.tyreCompound && TYRE_COMPOUNDS[safeCar.tyreCompound] ? safeCar.tyreCompound : 'MEDIUM';
    const compound = TYRE_COMPOUNDS[compoundKey];
    const isTreaded = compoundKey === 'INTER' || compoundKey === 'WET';
    const brakeTempF = finiteOr(safeCar.brakeTempF, 260);
    const brakeInput = clamp(finiteOr(safeCar.brake, 0), 0, 1);
    const brakeGlowNorm = clamp(
      Math.max((brakeTempF - 350) / 520, brakeInput * clamp(speed / 60, 0, 1) * 0.78),
      0,
      1
    );

    const isNarrow = layout.isNarrow;

    // Anchor Y ratios so top 65% of track remains completely wide open!
    const crestY = (isNarrow ? 0.695 : 0.665) * height + sy;
    const haloHalfSpan = isNarrow ? width * 0.46 : Math.min(width * 0.40, height * 0.72);
    const tyreOffX = isNarrow ? width * 0.30 : Math.min(width * 0.232, height * 0.42);
    const tyreCenterY = (isNarrow ? 0.72 : 0.692) * height + sy;
    const tyreW = isNarrow ? width * 0.22 : Math.min(width * 0.145, height * 0.258);
    const tyreH = isNarrow ? height * 0.145 : height * 0.205;

    ctx.save();

    // --- 1. Massive Rounded Matte 18" Front Tyre Crowns peeking left & right (NO 2025 eyebrow arches) ---
    for (let side = -1; side <= 1; side += 2) {
      const tx = cx + side * tyreOffX + sinSteer * tyreW * 0.16;
      const ty = tyreCenterY + side * sinSteer * tyreH * 0.03;
      const hw = tyreW * 0.5;
      const hh = tyreH * 0.5;

      // Subtle inner wishbone strut behind tyre
      ctx.strokeStyle = '#101318';
      ctx.lineWidth = Math.max(4, tyreW * 0.055);
      ctx.beginPath();
      ctx.moveTo(cx + side * tyreOffX * 0.32, ty + hh * 0.08);
      ctx.lineTo(tx - side * hw * 0.65, ty + hh * 0.02);
      ctx.stroke();

      // Subtle inner brake glow when hard braking
      if (brakeGlowNorm > 0.06) {
        const dx = tx - side * hw * 0.92;
        const dy = ty + hh * 0.12;
        const bg = ctx.createRadialGradient(dx, dy, 2, dx, dy, hw * 0.42);
        bg.addColorStop(0, `rgba(255,190,85,${brakeGlowNorm * 0.85})`);
        bg.addColorStop(1, 'rgba(255,40,0,0)');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(dx, dy, hw * 0.42, 0, TWO_PI);
        ctx.fill();
      }

      ctx.save();
      ctx.translate(tx, ty);
      ctx.transform(1.0, 0, -sinSteer * 0.92, 1.0, 0, 0);

      // Dome-crowned matte 18" slick silhouette
      ctx.beginPath();
      ctx.moveTo(-hw, hh * 0.92);
      ctx.lineTo(-hw, -hh * 0.08);
      ctx.bezierCurveTo(-hw, -hh * 0.98, -hw * 0.45, -hh * 1.08, 0, -hh * 1.08);
      ctx.bezierCurveTo(hw * 0.45, -hh * 1.08, hw, -hh * 0.98, hw, -hh * 0.08);
      ctx.lineTo(hw, hh * 0.92);
      ctx.closePath();

      ctx.save();
      ctx.clip();

      const rubGrad = ctx.createLinearGradient(-hw, 0, hw, 0);
      rubGrad.addColorStop(0.0, '#090a0d');
      rubGrad.addColorStop(0.20, '#191c22');
      rubGrad.addColorStop(0.45, '#292e36');
      rubGrad.addColorStop(0.68, '#1d2127');
      rubGrad.addColorStop(1.0, '#07080b');
      ctx.fillStyle = rubGrad;
      ctx.fillRect(-hw, -hh * 1.15, tyreW, tyreH * 1.2);

      // Sky-facing dome specular roll-off
      const crownGrad = ctx.createRadialGradient(-side * hw * 0.14, -hh * 0.56, hw * 0.08, 0, -hh * 0.2, tyreH * 0.85);
      crownGrad.addColorStop(0.0, 'rgba(255,255,255,0.22)');
      crownGrad.addColorStop(0.32, 'rgba(255,255,255,0.06)');
      crownGrad.addColorStop(0.80, 'rgba(0,0,0,0.34)');
      crownGrad.addColorStop(1.0, 'rgba(0,0,0,0.72)');
      ctx.fillStyle = crownGrad;
      ctx.fillRect(-hw, -hh * 1.15, tyreW, tyreH * 1.2);

      if (isTreaded) {
        const phaseNorm = ((wheelSpinPhase % TWO_PI) + TWO_PI) % TWO_PI / TWO_PI;
        for (let b = -1; b <= 8; b++) {
          const py = -hh + (((b + phaseNorm) / 8) * tyreH);
          ctx.strokeStyle = 'rgba(6,8,12,0.78)';
          ctx.lineWidth = Math.max(2.0, tyreH * 0.024);
          ctx.beginPath();
          ctx.moveTo(-hw * 0.88, py + 7);
          ctx.lineTo(0, py - 4);
          ctx.lineTo(hw * 0.88, py + 7);
          ctx.stroke();
        }
      }

      if (wetness > 0.08) {
        ctx.fillStyle = `rgba(185,220,255,${clamp(wetness * 0.28, 0, 0.26)})`;
        ctx.fillRect(-hw * 0.30, -hh * 1.15, hw * 0.60, tyreH * 1.2);
      }

      // Razor-thin curved Pirelli compound ring along inner shoulder arc
      const innerX = -side * (hw - 3.2);
      const innerCX = -side * (hw - 6.0);
      ctx.strokeStyle = hexToRgba(compound.ringColor, 0.90);
      ctx.lineWidth = Math.max(1.4, tyreW * 0.018);
      ctx.beginPath();
      ctx.moveTo(innerX, -hh * 0.62);
      ctx.quadraticCurveTo(innerCX, 0, innerX, hh * 0.60);
      ctx.stroke();

      ctx.restore();
      ctx.restore();
    }

    // --- 2. Tapered Team-Painted Nosecone peeking forward inside the Halo opening ---
    const noseTopY = crestY + height * 0.018;
    const noseBotY = height * 0.87 + sy;
    const nTopHW = isNarrow ? width * 0.068 : Math.min(width * 0.056, height * 0.105);
    const nBotHW = isNarrow ? width * 0.165 : Math.min(width * 0.125, height * 0.228);

    ctx.beginPath();
    ctx.moveTo(cx - nBotHW, noseBotY);
    ctx.quadraticCurveTo(cx - nBotHW * 0.84, lerp(noseBotY, noseTopY, 0.65), cx - nTopHW, noseTopY + 12);
    ctx.quadraticCurveTo(cx, noseTopY - 4, cx + nTopHW, noseTopY + 12);
    ctx.quadraticCurveTo(cx + nBotHW * 0.84, lerp(noseBotY, noseTopY, 0.65), cx + nBotHW, noseBotY);
    ctx.closePath();

    const nGrad = ctx.createLinearGradient(cx - nBotHW, 0, cx + nBotHW, 0);
    nGrad.addColorStop(0.0, paintSecondary);
    nGrad.addColorStop(0.18, paintPrimary);
    nGrad.addColorStop(0.46, paintPrimary);
    nGrad.addColorStop(0.78, paintPrimary);
    nGrad.addColorStop(1.0, paintSecondary);
    ctx.fillStyle = nGrad;
    ctx.fill();

    // Specular sunlit crown reflection along nosecone center
    const nSheen = ctx.createLinearGradient(0, noseTopY, 0, noseBotY);
    nSheen.addColorStop(0.0, 'rgba(255,255,255,0.40)');
    nSheen.addColorStop(0.45, 'rgba(255,255,255,0.08)');
    nSheen.addColorStop(1.0, 'rgba(0,0,0,0.40)');
    ctx.fillStyle = nSheen;
    ctx.fill();

    // Subtle nosecone accent pinstripes + dark recessed seam
    ctx.strokeStyle = hexToRgba(paintAccent, 0.88);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx - nBotHW * 0.56, noseBotY);
    ctx.lineTo(cx - nTopHW * 0.62, noseTopY + 10);
    ctx.moveTo(cx + nBotHW * 0.56, noseBotY);
    ctx.lineTo(cx + nTopHW * 0.62, noseTopY + 10);
    ctx.stroke();

    // --- 3. Sculpted Team-Painted Cockpit Shoulders / Sidepod Engine Coaming (images_5.jpg!) ---
    const shTopY = height * 0.78 + sy;
    const deckY = height * 0.80 + sy;
    // Lower sweeping white/silver/team-colored bodywork filling bottom left & right flanks
    ctx.beginPath();
    ctx.moveTo(-16, shTopY - height * 0.015);
    ctx.quadraticCurveTo(width * 0.16, deckY - height * 0.032, cx - nBotHW * 0.96, deckY + height * 0.008);
    ctx.lineTo(cx + nBotHW * 0.96, deckY + height * 0.008);
    ctx.quadraticCurveTo(width * 0.84, deckY - height * 0.032, width + 16, shTopY - height * 0.015);
    ctx.lineTo(width + 16, height + 16);
    ctx.lineTo(-16, height + 16);
    ctx.closePath();

    const deckGrad = ctx.createLinearGradient(0, shTopY - 20, 0, height);
    deckGrad.addColorStop(0.0, paintPrimary);
    deckGrad.addColorStop(0.42, paintPrimary);
    deckGrad.addColorStop(1.0, paintSecondary);
    ctx.fillStyle = deckGrad;
    ctx.fill();

    // Specular sky highlight along top shoulder crease + teal/team accent piping
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-12, shTopY - height * 0.015);
    ctx.quadraticCurveTo(width * 0.16, deckY - height * 0.032, cx - nBotHW * 0.96, deckY + height * 0.008);
    ctx.moveTo(cx + nBotHW * 0.96, deckY + height * 0.008);
    ctx.quadraticCurveTo(width * 0.84, deckY - height * 0.032, width + 12, shTopY - height * 0.015);
    ctx.stroke();

    ctx.strokeStyle = paintAccent;
    ctx.lineWidth = Math.max(2.6, height * 0.006);
    ctx.beginPath();
    ctx.moveTo(-12, shTopY + height * 0.005);
    ctx.quadraticCurveTo(width * 0.16, deckY - height * 0.012, cx - haloHalfSpan * 0.72, deckY + height * 0.025);
    ctx.moveTo(cx + haloHalfSpan * 0.72, deckY + height * 0.025);
    ctx.quadraticCurveTo(width * 0.84, deckY - height * 0.012, width + 12, shTopY + height * 0.005);
    ctx.stroke();

    // Subtle carbon sidepod louvre cooling vents outboard on shoulders (matching images_5.jpg!)
    if (!isNarrow) {
      for (let side = -1; side <= 1; side += 2) {
        ctx.save();
        ctx.fillStyle = 'rgba(10,12,16,0.72)';
        for (let v = 0; v < 7; v++) {
          const frac = v / 6;
          const vx = cx + side * (haloHalfSpan * 0.62 + frac * width * 0.16);
          const vy = shTopY + height * 0.038 + frac * height * 0.095;
          ctx.beginPath();
          ctx.moveTo(vx, vy);
          ctx.lineTo(vx + side * 22, vy - 5);
          ctx.lineTo(vx + side * 20, vy + 1);
          ctx.lineTo(vx - side * 2, vy + 6);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
    }

    // --- 4. Dark Recessed Cockpit Opening + subtle Driver Shoulder & Mini Wheel Glimpse ---
    const wellHW = Math.min(width * 0.145, height * 0.255);
    const wellTopY = deckY - height * 0.028;
    ctx.beginPath();
    ctx.ellipse(cx, wellTopY + height * 0.115, wellHW, height * 0.128, 0, Math.PI, TWO_PI);
    ctx.lineTo(cx + wellHW, height + 10);
    ctx.lineTo(cx - wellHW, height + 10);
    ctx.closePath();
    ctx.fillStyle = '#07090d';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Subtle rotating miniature steering wheel OLED glow peeking deep inside cockpit well
    ctx.save();
    ctx.translate(cx, wellTopY + height * 0.068);
    ctx.rotate(steerWheelDeg * DEG2RAD * 0.35);
    const miniW = wellHW * 0.44;
    const miniH = height * 0.036;
    roundedRectPath(ctx, -miniW * 0.5, -miniH * 0.5, miniW, miniH, 4);
    ctx.fillStyle = '#11151d';
    ctx.fill();
    ctx.fillStyle = 'rgba(56,189,248,0.45)';
    ctx.fillRect(-miniW * 0.22, -miniH * 0.22, miniW * 0.44, miniH * 0.44);
    ctx.fillStyle = '#22c55e';
    ctx.fillRect(-miniW * 0.32, -miniH * 0.46, miniW * 0.22, 2);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-miniW * 0.10, -miniH * 0.46, miniW * 0.22, 2);
    ctx.fillStyle = '#3b82f6';
    ctx.fillRect(miniW * 0.12, -miniH * 0.46, miniW * 0.20, 2);
    ctx.restore();

    // Subtle race-suit shoulder bolsters behind helmet inside cockpit hole
    for (let side = -1; side <= 1; side += 2) {
      ctx.fillStyle = side < 0 ? '#181c23' : '#14171d';
      ctx.beginPath();
      ctx.ellipse(cx + side * wellHW * 0.52, height * 0.96, wellHW * 0.38, height * 0.085, side * -0.25, 0, TWO_PI);
      ctx.fill();
    }

    // --- 5. Sleek Outboard Carbon Wing Mirrors with LIVE renderer3d.renderMirror feeds ---
    const tmW = isNarrow ? clamp(width * 0.18, 54, 88) : clamp(width * 0.135, 118, 196);
    const tmH = tmW * 0.26;
    const tmY = (isNarrow ? 0.755 : 0.722) * height + sy;
    const speedKmh = speed * 3.6;
    const safetyAmberLit = speedKmh < 20;

    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const side = sIdx === 0 ? -1 : 1;
      const mirrorSide = sIdx === 0 ? 'left' : 'right';
      const innerEdgeX = cx + side * (haloHalfSpan * 0.58);
      const mx = sIdx === 0 ? innerEdgeX - tmW : innerEdgeX;

      ctx.save();
      // Horizontal carbon aero stay bracket linking mirror into shoulder flank
      ctx.fillStyle = '#12151a';
      ctx.fillRect(
        sIdx === 0 ? innerEdgeX - 8 : innerEdgeX - 6,
        tmY + tmH * 0.32,
        14,
        tmH * 0.42
      );
      ctx.strokeStyle = 'rgba(255,255,255,0.2)';
      ctx.lineWidth = 1;
      ctx.strokeRect(
        sIdx === 0 ? innerEdgeX - 8 : innerEdgeX - 6,
        tmY + tmH * 0.32,
        14,
        tmH * 0.42
      );

      // Outer carbon mirror body housing
      roundedRectPath(ctx, mx, tmY, tmW, tmH, 5);
      fillCarbon(ctx, '#12151a');
      ctx.strokeStyle = hexToRgba(paintAccent, 0.75);
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Team-painted top brow cap on mirror housing (matches teal cap on Mercedes images_5.jpg!)
      ctx.fillStyle = paintAccent;
      ctx.fillRect(mx + 4, tmY + 1, tmW - 8, 2.6);

      // Clipped inner reflective glass lens + live renderMirror feed
      const pad = Math.max(3, tmH * 0.12);
      const gx = mx + pad;
      const gy = tmY + pad + 1.5;
      const gw = Math.max(10, tmW - pad * 2);
      const gh = Math.max(8, tmH - pad * 2 - 1.5);
      ctx.save();
      roundedRectPath(ctx, gx, gy, gw, gh, 2.5);
      ctx.clip();

      const mBg = ctx.createLinearGradient(0, gy, 0, gy + gh);
      mBg.addColorStop(0.0, '#3a4a63');
      mBg.addColorStop(0.48, '#65788e');
      mBg.addColorStop(0.52, '#1d2128');
      mBg.addColorStop(1.0, '#0f1217');
      ctx.fillStyle = mBg;
      ctx.fillRect(gx, gy, gw, gh);

      if (renderer3d && typeof renderer3d.renderMirror === 'function') {
        renderer3d.renderMirror(ctx, gx, gy, gw, gh, mirrorSide, safeCar, cars, track, raceState);
      } else if (typeof renderer3d === 'function') {
        renderer3d(ctx, gx, gy, gw, gh, mirrorSide, safeCar, cars, track, raceState);
      }

      const glare = ctx.createLinearGradient(gx, gy, gx + gw, gy + gh);
      glare.addColorStop(0.0, 'rgba(255,255,255,0.20)');
      glare.addColorStop(0.32, 'rgba(255,255,255,0.02)');
      glare.addColorStop(1.0, 'rgba(0,0,0,0.26)');
      ctx.fillStyle = glare;
      ctx.fillRect(gx, gy, gw, gh);
      ctx.restore();

      // 2026 Lateral Safety Amber LED pip on inner housing when <20 km/h
      if (safetyAmberLit) {
        const ax = sIdx === 0 ? mx + tmW - 3.2 : mx + 3.2;
        const ay = tmY + tmH * 0.56;
        const flash = 0.65 + 0.35 * Math.sin(haloPulsePhase * 8.5);
        ctx.fillStyle = `rgba(251,191,36,${0.85 * flash})`;
        ctx.beginPath();
        ctx.arc(ax, ay, Math.max(2.2, tmH * 0.095), 0, TWO_PI);
        ctx.fill();
      }
      ctx.restore();
    }

    // --- 6. Iconic Sweeping 3D Curved Carbon/Team Halo Hoop (images_5.jpg!) ---
    let glowColor = null;
    const pulse = 0.5 + 0.5 * Math.sin(haloPulsePhase * 5.2);
    if (safeCar.pitLimiter || safeCar.inPitLane || raceState?.flag === 'YELLOW' || raceState?.flag === 'SC') {
      glowColor = BROADCAST_COLORS.cautionYellow;
    } else if (safeCar.boostActive || safeCar.overtakeActive) {
      glowColor = BROADCAST_COLORS.overtakeGreen;
    } else if (finiteOr(safeCar.aeroOpen, 0) > 0.25) {
      glowColor = BROADCAST_COLORS.straightPink;
    }

    const archOuterSpan = haloHalfSpan * 0.94;
    const archThickCrest = Math.max(18, height * 0.044);
    const archThickBase = Math.max(28, height * 0.072);

    ctx.save();
    // Soft ambient shadow cast onto shoulders beneath Halo legs
    ctx.strokeStyle = 'rgba(0,0,0,0.48)';
    ctx.lineWidth = archThickBase * 1.18;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - archOuterSpan, height + 24);
    ctx.bezierCurveTo(cx - archOuterSpan * 0.72, crestY + height * 0.03, cx - archOuterSpan * 0.34, crestY + 6, cx, crestY + 6);
    ctx.bezierCurveTo(cx + archOuterSpan * 0.34, crestY + 6, cx + archOuterSpan * 0.72, crestY + height * 0.03, cx + archOuterSpan, height + 24);
    ctx.stroke();

    // Central front Halo titanium mounting tab & aero pitot nib right behind crest
    ctx.fillStyle = '#0d1015';
    ctx.fillRect(cx - 5, crestY + archThickCrest * 0.35, 10, height * 0.045);

    // Outer thick tubular Halo hoop body
    ctx.beginPath();
    ctx.moveTo(cx - archOuterSpan - archThickBase * 0.55, height + 20);
    ctx.bezierCurveTo(
      cx - archOuterSpan * 0.76, crestY - archThickCrest * 0.35,
      cx - archOuterSpan * 0.36, crestY - archThickCrest * 0.55,
      cx, crestY - archThickCrest * 0.55
    );
    ctx.bezierCurveTo(
      cx + archOuterSpan * 0.36, crestY - archThickCrest * 0.55,
      cx + archOuterSpan * 0.76, crestY - archThickCrest * 0.35,
      cx + archOuterSpan + archThickBase * 0.55, height + 20
    );
    ctx.lineTo(cx + archOuterSpan - archThickBase * 0.45, height + 20);
    ctx.bezierCurveTo(
      cx + archOuterSpan * 0.66, crestY + archThickCrest * 0.55,
      cx + archOuterSpan * 0.32, crestY + archThickCrest * 0.48,
      cx, crestY + archThickCrest * 0.48
    );
    ctx.bezierCurveTo(
      cx - archOuterSpan * 0.32, crestY + archThickCrest * 0.48,
      cx - archOuterSpan * 0.66, crestY + archThickCrest * 0.55,
      cx - archOuterSpan + archThickBase * 0.45, height + 20
    );
    ctx.closePath();

    fillCarbon(ctx, '#0f1217');
    const hoopShade = ctx.createLinearGradient(0, crestY - archThickCrest, 0, height);
    hoopShade.addColorStop(0.0, 'rgba(255,255,255,0.22)');
    hoopShade.addColorStop(0.18, 'rgba(26,32,42,0.72)');
    hoopShade.addColorStop(0.55, 'rgba(10,12,17,0.88)');
    hoopShade.addColorStop(1.0, 'rgba(4,5,8,0.96)');
    ctx.fillStyle = hoopShade;
    ctx.fill();

    // Glossy cylindrical sky-reflection crest ridge sweeping cleanly across top edge of Halo!
    ctx.strokeStyle = glowColor ? hexToRgba(glowColor, 0.72 + pulse * 0.25) : hexToRgba(paintAccent, 0.68);
    ctx.lineWidth = glowColor ? 2.6 : 2.0;
    ctx.beginPath();
    ctx.moveTo(cx - archOuterSpan * 0.90, height + 6);
    ctx.bezierCurveTo(
      cx - archOuterSpan * 0.72, crestY - archThickCrest * 0.28,
      cx - archOuterSpan * 0.34, crestY - archThickCrest * 0.48,
      cx, crestY - archThickCrest * 0.48
    );
    ctx.bezierCurveTo(
      cx + archOuterSpan * 0.34, crestY - archThickCrest * 0.48,
      cx + archOuterSpan * 0.72, crestY - archThickCrest * 0.28,
      cx + archOuterSpan * 0.90, height + 6
    );
    ctx.stroke();

    // Secondary crisp white specular highlight along front upper crown
    ctx.strokeStyle = 'rgba(255,255,255,0.34)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx - archOuterSpan * 0.48, crestY + archThickCrest * 0.14);
    ctx.quadraticCurveTo(cx, crestY - archThickCrest * 0.36, cx + archOuterSpan * 0.48, crestY + archThickCrest * 0.14);
    ctx.stroke();
    ctx.restore();

    // --- 7. Bottom-Center Rounded Top Crown of Driver's Helmet (matching Antonelli #12 images_5.jpg!) ---
    const hBaseColor = driver?.helmetColor || team.helmet || paintPrimary;
    const hRx = isNarrow ? width * 0.19 : Math.min(width * 0.115, height * 0.198);
    const hRy = isNarrow ? height * 0.105 : height * 0.150;
    const hCy = height * 0.992 + sy * 0.55;

    ctx.save();
    ctx.beginPath();
    ctx.ellipse(cx, hCy, hRx, hRy, 0, Math.PI, TWO_PI);
    ctx.closePath();

    // Shadow grounding helmet into cockpit opening
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 16;
    ctx.fillStyle = '#0d1016';
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.save();
    ctx.clip();

    // Glossy metallic helmet base dome gradient
    const hGrad = ctx.createRadialGradient(
      cx - hRx * 0.22, hCy - hRy * 0.62, hRx * 0.08,
      cx, hCy - hRy * 0.22, hRx * 1.15
    );
    hGrad.addColorStop(0.0, '#f8fafc');
    hGrad.addColorStop(0.28, hBaseColor);
    hGrad.addColorStop(0.75, paintSecondary);
    hGrad.addColorStop(1.0, '#07090d');
    ctx.fillStyle = hGrad;
    ctx.fillRect(cx - hRx - 4, hCy - hRy - 4, hRx * 2 + 8, hRy + 12);

    // Racing chevron / team livery stripes curving dynamically over helmet crown
    ctx.strokeStyle = paintAccent;
    ctx.lineWidth = Math.max(4, hRx * 0.085);
    ctx.beginPath();
    ctx.moveTo(cx - hRx * 0.68, hCy - hRy * 0.12);
    ctx.quadraticCurveTo(cx - hRx * 0.24, hCy - hRy * 0.88, cx, hCy - hRy * 0.96);
    ctx.quadraticCurveTo(cx + hRx * 0.24, hCy - hRy * 0.88, cx + hRx * 0.68, hCy - hRy * 0.12);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = Math.max(1.5, hRx * 0.025);
    ctx.beginPath();
    ctx.moveTo(cx - hRx * 0.56, hCy - hRy * 0.08);
    ctx.quadraticCurveTo(cx - hRx * 0.18, hCy - hRy * 0.80, cx, hCy - hRy * 0.88);
    ctx.quadraticCurveTo(cx + hRx * 0.18, hCy - hRy * 0.80, cx + hRx * 0.56, hCy - hRy * 0.08);
    ctx.stroke();

    // Subtle dark rear aero helmet spoiler strip
    ctx.strokeStyle = 'rgba(255,255,255,0.32)';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(cx - hRx * 0.55, hCy - hRy * 0.28);
    ctx.quadraticCurveTo(cx, hCy - hRy * 0.48, cx + hRx * 0.55, hCy - hRy * 0.28);
    ctx.stroke();

    // Crisp stenciled driver racing number on top-right crown (just like #12 in images_5.jpg!)
    const numStr = String(driver?.number ?? 1);
    const numFs = clamp(hRx * 0.34, 16, 46);
    ctx.save();
    ctx.translate(cx + hRx * 0.26, hCy - hRy * 0.44);
    ctx.rotate(0.18);
    ctx.font = `900 italic ${numFs}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = Math.max(2.5, numFs * 0.14);
    ctx.strokeStyle = 'rgba(0,0,0,0.82)';
    ctx.strokeText(numStr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(numStr, 0, 0);
    ctx.restore();

    // Glossy clearcoat visor-top crescent highlight
    const hSpec = ctx.createRadialGradient(cx - hRx * 0.16, hCy - hRy * 0.72, 2, cx - hRx * 0.10, hCy - hRy * 0.65, hRx * 0.58);
    hSpec.addColorStop(0.0, 'rgba(255,255,255,0.52)');
    hSpec.addColorStop(0.45, 'rgba(255,255,255,0.12)');
    hSpec.addColorStop(1.0, 'rgba(255,255,255,0)');
    ctx.fillStyle = hSpec;
    ctx.fillRect(cx - hRx, hCy - hRy, hRx * 2, hRy);

    ctx.restore();

    // Crisp rim stroke defining helmet dome
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();

    ctx.restore();
    hasRenderedOnce = true;
  }

  function hitTest(px, py, width, height, car) {
    if (!Number.isFinite(px) || !Number.isFinite(py) || !(width > 0) || !(height > 0)) {
      return null;
    }
    if (layout.width !== width || layout.height !== height) {
      updateLayout(layout, width, height);
    }

    const rad = clamp(finiteOr(car?.steerWheelDeg, 0), -135, 135) * DEG2RAD;
    const dx = px - layout.wheelX;
    const dy = py - layout.wheelY;

    // Exact inverse rotation matrix into steering-wheel local wheelR units
    const cos = Math.cos(-rad);
    const sin = Math.sin(-rad);
    const invR = 1 / Math.max(1, layout.wheelR);
    const lx = (dx * cos - dy * sin) * invR;
    const ly = (dx * sin + dy * cos) * invR;

    const touchBoost = layout.isNarrow ? 1.12 : 1.0;

    for (let i = 0; i < WHEEL_CONTROLS.length; i++) {
      const c = WHEEL_CONTROLS[i];
      const ddx = lx - c.x;
      const ddy = ly - c.y;
      const hitR = c.r * c.hitPad * touchBoost;
      if (ddx * ddx + ddy * ddy <= hitR * hitR) {
        // Right TEAL BB rotary dial adjusts brake bias via input.js BB-/BB+ actions
        if (c.id === 'BB') {
          return lx < c.x ? 'BB-' : 'BB+';
        }
        return c.id;
      }
    }
    return null;
  }

  return { render, renderTCam, hitTest };
}
