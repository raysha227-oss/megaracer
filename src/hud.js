/**
 * FIA 2026-2027 Formula 1 TV World-Feed HUD & Pre-Race Garage Launcher
 * Zero external dependencies. Safe for both modern browsers and headless Node.js ESM tests.
 * Uses broadcast design system classes from styles.css with minimal scoped micro-styles.
 */

import {
  TEAMS_2026,
  TRACK_LIST,
  REG_SPECS,
  TYRE_COMPOUNDS,
  TYRE_ORDER,
  ASSIST_MODES,
  ASSIST_MODE_ORDER,
  AERO_MODES,
  AERO_MODE_ORDER,
  DIFFICULTY_PRESETS,
  DIFFICULTY_ORDER,
  WEATHER_PRESETS,
  SESSION_MODES,
  SESSION_MODE_ORDER,
  QUALITY_PRESETS,
  QUALITY_ORDER,
  BROADCAST_COLORS,
} from './constants.js';

function hasDOM() {
  return typeof document !== 'undefined' && typeof window !== 'undefined';
}

const MINIMAP_W = 176;
const MINIMAP_H = 136;
const MINIMAP_PAD = 12;
const TIMING_ROWS_MAX = 3;
const TIMING_TOP_LOCK = 0;
const RESULTS_ROWS_MAX = 22;
const DOM_THROTTLE_MS = 100;    // ~10 Hz gauges/dash updates
const TOWER_THROTTLE_MS = 1000; // calm 1.0 s timing tower gap refresh
const MINIMAP_THROTTLE_MS = 50; // ~20 Hz smooth car markers
const PIT_NOMINAL_SEC = 2.4;
const EXTRA_STYLE_ID = 'f1-hud-micro-styles';

const DEFAULT_CONFIG = {
  trackId: TRACK_LIST[0]?.id ?? 'monza',
  regSpecId: 'SPEC_2027',
  tyreCompound: 'SOFT',
  weatherId: 'REALISTIC',
  sessionMode: 'RACE',
  qualityId: 'BALANCED',
  laps: 5,
  difficultyId: 'INTERMEDIATE',
  assistMode: 'INTERMEDIATE',
  aeroMode: 'MANUAL',
  gearbox: 'AUTO',
  startGrid: 10,
  teamId: TEAMS_2026[0]?.id ?? 'mercedes',
  driverCode: TEAMS_2026[0]?.drivers?.[0]?.code ?? 'ANT',
};

const LAP_OPTIONS = [3, 5, 10, 20];
const GRID_OPTIONS = [1, 10, 22];

const BANNER_SEVERITY_CLASSES = ['yellow', 'green', 'purple', 'pink', 'red', 'amber', 'blue', 'chequered'];

const WEATHER_SHORT = {
  REALISTIC: 'Climate',
  DRY: 'Dry',
  DAMP: 'Damp',
  WET: 'Wet',
  VARIABLE: 'Storm',
};

const REG_SHORT_NAMES = {
  EARLY_2026: '2026 Launch',
  MIAMI_2026: '2026 Miami+',
  SPEC_2027: '2027 Evo',
};

const CIRCUIT_SHORT_NAMES = {
  melbourne: 'Melbourne',
  shanghai: 'Shanghai',
  suzuka: 'Suzuka',
  miami: 'Miami',
  montreal: 'Montreal',
  monaco: 'Monaco',
  barcelona: 'Barcelona',
  spielberg: 'Spielberg',
  silverstone: 'Silverstone',
  spa: 'Spa',
  budapest: 'Budapest',
  zandvoort: 'Zandvoort',
  monza: 'Monza',
  madrid: 'Madrid',
  baku: 'Baku',
  sepang: 'Sepang',
  singapore: 'Singapore',
  austin: 'Austin',
  mexico: 'Mexico',
  interlagos: 'Interlagos',
  lasvegas: 'Las Vegas',
  lusail: 'Lusail',
  abudhabi: 'Abu Dhabi',
};

// Minimal supplemental styles only for sub-elements not covered in styles.css
const MICRO_CSS = `
.tower-divider {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 13px;
  font-size: 9px;
  letter-spacing: 0.28em;
  color: rgba(226, 232, 240, 0.48);
  background: rgba(10, 11, 15, 0.88);
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}
.tower-badges {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
}
.tower-badge.is-live {
  background: #00e676;
  color: #06210f;
  border-color: #69f0ae;
}
.tower-gap.is-leader {
  color: #ffffff;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.04em;
}
.tower-gap.is-pit {
  color: #fbbf24;
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.04em;
}
.tower-mode {
  border: 1px solid rgba(255, 255, 255, 0.18);
  cursor: pointer;
}
.tower-mode:hover {
  border-color: #ffffff;
  color: #ffffff;
}
.rc-lights {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-right: 4px;
}
.rc-bulb {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #231618;
  border: 1px solid rgba(255, 255, 255, 0.24);
}
.rc-bulb.is-on {
  background: #ff1e1e;
  border-color: #ff9e9e;
  box-shadow: 0 0 8px rgba(255, 24, 24, 0.95), 0 0 16px rgba(225, 6, 0, 0.72);
}
.rc-bulb.is-go {
  background: #00e676;
  border-color: #b9f6ca;
  box-shadow: 0 0 8px rgba(0, 230, 118, 0.9);
}
.minimap-legend {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 8px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: rgba(226, 232, 240, 0.68);
}
.minimap-legend-aero {
  color: #f43f8e;
}
.status-actions {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 3px;
  padding: 4px !important;
}
.status-actions .pill-btn {
  padding: 3px 3px;
  font-size: 8.5px;
  min-width: 0;
  letter-spacing: 0.03em;
}
.status-actions .pill-btn.is-muted {
  background: rgba(225, 6, 0, 0.28);
  border-color: #e10600;
  color: #fca5a5;
}
.status-actions .pill-btn.is-warn {
  background: rgba(245, 158, 11, 0.26);
  border-color: #f59e0b;
  color: #fde68a;
}
.status-corner .is-ok {
  color: #69f0ae;
}
.status-pit-chip {
  font-size: 9.5px !important;
}
.status-gb-badge {
  font-size: 8.5px;
  font-weight: 800;
  padding: 1px 4px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.09);
  color: #cbd5e1;
  letter-spacing: 0.05em;
}
.round-badge {
  font-size: 8.5px;
  font-weight: 900;
  padding: 1px 4px;
  border-radius: 2px;
  background: rgba(225, 6, 0, 0.28);
  color: #fca5a5;
  letter-spacing: 0.04em;
}
.pill-btn.active .round-badge {
  background: #e10600;
  color: #ffffff;
}
.key-legend {
  flex-wrap: nowrap !important;
  max-width: calc(100vw - 12px) !important;
  gap: 6px !important;
  font-size: 8.5px !important;
  padding: 2px 8px !important;
  bottom: 2px !important;
}
.radio-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 3px;
}
.radio-tag {
  font-size: 9px;
  font-weight: 900;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--radio-accent, #00d2be);
}
.radio-wave {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 11px;
}
.radio-wave-bar {
  width: 2px;
  height: 4px;
  border-radius: 1px;
  background: var(--radio-accent, #00d2be);
  animation: hud-radio-wave 0.62s ease-in-out infinite alternate;
}
.radio-wave-bar:nth-child(2) { animation-delay: 0.11s; }
.radio-wave-bar:nth-child(3) { animation-delay: 0.24s; }
.radio-wave-bar:nth-child(4) { animation-delay: 0.07s; }
.radio-wave-bar:nth-child(5) { animation-delay: 0.29s; }
@keyframes hud-radio-wave {
  from { height: 3px; opacity: 0.55; }
  to { height: 11px; opacity: 1; }
}
.menu-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.menu-pill-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.menu-pill-sub {
  font-size: 9px;
  font-weight: 600;
  opacity: 0.72;
}
.menu-spec-desc {
  font-size: 9.5px;
  color: var(--text-muted, #848a99);
  margin-top: 2px;
  line-height: 1.25;
}
.menu-header-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.selected-driver-chip {
  display: flex;
  flex-direction: column;
  padding: 5px 10px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-left: 4px solid var(--team-color, #00d2be);
  border-radius: 2px;
}
.selected-driver-chip strong {
  font-size: 12px;
  color: #ffffff;
}
.selected-driver-chip span {
  font-size: 9.5px;
  color: #c4c8d3;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}
.team-card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
}
.team-card-badges {
  display: flex;
  flex-wrap: nowrap;
  gap: 3px;
  margin-top: 3px;
  overflow: hidden;
}
.team-card-badges > span {
  white-space: nowrap !important;
  font-size: 8.2px !important;
  padding: 2px 4px !important;
  letter-spacing: 0.02em !important;
}
.team-pts {
  font-size: 9px;
  font-weight: 800;
  color: #94a3b8;
  white-space: nowrap;
}
.driver-pill-btn {
  flex: 1 1 0;
  min-width: 0;
  justify-content: flex-start !important;
  gap: 4px !important;
  padding: 3px 4px !important;
  text-transform: none !important;
  letter-spacing: 0 !important;
  font-size: 9.2px !important;
}
.driver-helmet-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: 0 0 5px;
}
.driver-pill-num {
  font-weight: 900;
  font-size: 9px;
  opacity: 0.9;
}
.driver-pill-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pit-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pit-tyre-row {
  display: flex;
  gap: 6px;
}
.pit-tyre-btn.is-rec {
  box-shadow: inset 0 -2px 0 #00e676;
}
.pit-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pit-hint {
  font-size: 10px;
  font-weight: 800;
  color: #c4c8d3;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.pit-progress-meta {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  font-weight: 800;
  color: #fbbf24;
  letter-spacing: 0.06em;
  margin-bottom: 4px;
}
.results-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.14);
  background: linear-gradient(90deg, rgba(225, 6, 0, 0.22) 0%, rgba(16, 17, 23, 0.94) 55%);
  flex-wrap: wrap;
}
.results-chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.results-chip {
  padding: 4px 8px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 2px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.04em;
}
.results-chip.is-fl {
  border-color: rgba(184, 50, 255, 0.72);
  color: #e9d5ff;
}
.results-driver-cell {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.results-team-bar {
  width: 3px;
  height: 14px;
  border-radius: 1px;
  display: inline-block;
}
.results-foot {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 10px 16px;
  border-top: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(12, 13, 18, 0.94);
}
.pause-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pause-toggles {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}
@media (prefers-reduced-motion: reduce) {
  .radio-wave-bar { animation: none !important; }
}
`;

let _styleRefCount = 0;

function retainMicroStyles() {
  if (!hasDOM()) return;
  let el = document.getElementById(EXTRA_STYLE_ID);
  if (!el) {
    el = document.createElement('style');
    el.id = EXTRA_STYLE_ID;
    el.textContent = MICRO_CSS;
    const head = document.head || document.documentElement;
    if (head) head.appendChild(el);
  }
  _styleRefCount++;
}

function releaseMicroStyles() {
  if (!hasDOM()) return;
  _styleRefCount = Math.max(0, _styleRefCount - 1);
  if (_styleRefCount === 0) {
    const el = document.getElementById(EXTRA_STYLE_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }
}

// ---------------------------------------------------------------------------
// Pure Helpers (NaN-safe, zero allocations in hot paths)
// ---------------------------------------------------------------------------

function clamp(v, min, max) {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

function pad3(n) {
  return n < 10 ? `00${n}` : n < 100 ? `0${n}` : `${n}`;
}

function formatLapTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '--:--.---';
  const totalMs = Math.round(sec * 1000);
  const mins = Math.floor(totalMs / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${mins}:${pad2(secs)}.${pad3(ms)}`;
}

function formatLapTimeShort(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '--:--.-';
  const totalTenths = Math.round(sec * 10);
  const mins = Math.floor(totalTenths / 600);
  const secs = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${mins}:${pad2(secs)}.${tenths}`;
}

function formatRaceTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '--:--.---';
  const totalMs = Math.round(sec * 1000);
  const hrs = Math.floor(totalMs / 3600000);
  const mins = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  if (hrs > 0) return `${hrs}:${pad2(mins)}:${pad2(secs)}.${pad3(ms)}`;
  return `${mins}:${pad2(secs)}.${pad3(ms)}`;
}

function formatGap(sec, isLeader) {
  if (isLeader) return 'LEADER';
  if (!Number.isFinite(sec) || sec <= 0) return '+0.000';
  if (sec >= 60) {
    const mins = Math.floor(sec / 60);
    const rem = sec - mins * 60;
    return `+${mins}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`;
  }
  return `+${sec.toFixed(3)}`;
}

function hexLuminance(hex) {
  if (typeof hex !== 'string') return 0.5;
  let clean = hex.trim().replace('#', '');
  if (clean.length === 3) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  if (clean.length !== 6) return 0.5;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return 0.5;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function getTeamStripeColors(team) {
  const primary = team?.primary || '#94a3b8';
  const secondary = team?.secondary || primary;
  const accent = team?.accent || secondary;
  const lum = hexLuminance(primary);
  const readableMain = lum < 0.09 ? (hexLuminance(accent) > 0.14 ? accent : '#e2e8f0') : primary;
  return {
    main: readableMain,
    accent,
    gradient: `linear-gradient(90deg, ${primary} 0%, ${secondary} 62%, ${accent} 100%)`,
    dotFill: lum < 0.11 ? (hexLuminance(accent) > 0.16 ? accent : '#f1f5f9') : primary,
  };
}

function getCompoundInfo(compoundId) {
  const key = typeof compoundId === 'string' ? compoundId.toUpperCase() : 'MEDIUM';
  return TYRE_COMPOUNDS[key] ?? TYRE_COMPOUNDS.MEDIUM;
}

function getRecommendedCompound(wetness) {
  const w = clamp(Number(wetness) || 0, 0, 1);
  if (w >= 0.65) return 'WET';
  if (w >= 0.25) return 'INTER';
  return 'MEDIUM';
}

function computeNormalizedTrait(rawVal, min, max, fallbackNorm) {
  if (!Number.isFinite(rawVal)) return fallbackNorm;
  if (rawVal > 1.5 && rawVal <= 100) return clamp(rawVal / 100, 0.20, 0.98);
  if (rawVal >= 0 && rawVal <= 0.90) return clamp(rawVal, 0.20, 0.98);
  const denom = max - min;
  if (denom <= 1e-6) return fallbackNorm;
  return clamp(0.26 + ((rawVal - min) / denom) * 0.72, 0.20, 0.98);
}

function computeTeamRatings(team) {
  const drivers = Array.isArray(team?.drivers) ? team.drivers : [];
  let sumCons = 0;
  let sumErsIQ = 0;
  let count = 0;
  for (let i = 0; i < drivers.length; i++) {
    const d = drivers[i];
    if (!d) continue;
    sumCons += Number.isFinite(d.consistency) ? d.consistency : 0.90;
    sumErsIQ += Number.isFinite(d.ersIQ) ? d.ersIQ : 0.86;
    count++;
  }
  const avgCons = count > 0 ? sumCons / count : 0.90;
  const avgErsIQ = count > 0 ? sumErsIQ / count : 0.86;
  const traits = team?.traits && typeof team.traits === 'object' ? team.traits : null;

  const puBase = computeNormalizedTrait(team?.puEfficiency, 0.986, 1.020, 0.55);
  const aeroBase = computeNormalizedTrait(team?.aeroEff, 0.976, 1.014, 0.55);
  const paceBase = computeNormalizedTrait(team?.basePace, 0.971, 1.010, 0.55);
  const consBase = computeNormalizedTrait(avgCons, 0.86, 0.975, 0.55);
  const iqBase = computeNormalizedTrait(avgErsIQ, 0.80, 0.975, 0.55);

  // PU: prefer real traits.iceMult (0.935 Honda .. 1.022 Merc) when present
  const puNorm = traits && Number.isFinite(traits.iceMult)
    ? clamp(0.24 + ((traits.iceMult - 0.932) / (1.026 - 0.932)) * 0.72, 0.20, 0.98)
    : (traits && Number.isFinite(traits.pu)
      ? computeNormalizedTrait(traits.pu, 0, 1, puBase)
      : puBase);

  // AERO: blend downforceMult (higher = better) + inverse dragMult (lower = better)
  const aeroNorm = traits && (Number.isFinite(traits.downforceMult) || Number.isFinite(traits.dragMult))
    ? clamp(
        0.62 * (Number.isFinite(traits.downforceMult)
          ? clamp(0.24 + ((traits.downforceMult - 0.925) / (1.032 - 0.925)) * 0.72, 0.20, 0.98)
          : aeroBase) +
        0.38 * (Number.isFinite(traits.dragMult)
          ? clamp(0.24 + ((1.022 - traits.dragMult) / (1.022 - 0.958)) * 0.72, 0.20, 0.98)
          : aeroBase),
        0.20,
        0.98
      )
    : (traits && Number.isFinite(traits.aero)
      ? computeNormalizedTrait(traits.aero, 0, 1, aeroBase)
      : aeroBase);

  // TYRE: inverse tyreWearMult (0.90 Ferrari best .. 1.09 Merc highest deg)
  const tyreNorm = traits && Number.isFinite(traits.tyreWearMult)
    ? clamp(0.26 + ((1.105 - traits.tyreWearMult) / (1.105 - 0.890)) * 0.70, 0.20, 0.98)
    : (traits && Number.isFinite(traits.tyre)
      ? computeNormalizedTrait(traits.tyre, 0, 1, 0.65 * paceBase + 0.35 * consBase)
      : clamp(0.65 * paceBase + 0.35 * consBase, 0.20, 0.98));

  // ERS: blend harvestEff (higher = better) + inverse clipLossMult (lower = better)
  const ersNorm = traits && (Number.isFinite(traits.harvestEff) || Number.isFinite(traits.clipLossMult))
    ? clamp(
        0.55 * (Number.isFinite(traits.harvestEff)
          ? clamp(0.24 + ((traits.harvestEff - 0.950) / (1.050 - 0.950)) * 0.72, 0.20, 0.98)
          : iqBase) +
        0.45 * (Number.isFinite(traits.clipLossMult)
          ? clamp(0.24 + ((1.13 - traits.clipLossMult) / (1.13 - 0.76)) * 0.72, 0.20, 0.98)
          : puBase),
        0.20,
        0.98
      )
    : (traits && Number.isFinite(traits.ers)
      ? computeNormalizedTrait(traits.ers, 0, 1, 0.55 * puBase + 0.45 * iqBase)
      : clamp(0.55 * puBase + 0.45 * iqBase, 0.20, 0.98));

  return {
    pu: Math.round(puNorm * 100),
    aero: Math.round(aeroNorm * 100),
    tyre: Math.round(tyreNorm * 100),
    ers: Math.round(ersNorm * 100),
  };
}

function getTeamById(id) {
  for (let i = 0; i < TEAMS_2026.length; i++) {
    if (TEAMS_2026[i].id === id) return TEAMS_2026[i];
  }
  return TEAMS_2026[0];
}

function normalizeConfig(input, base = DEFAULT_CONFIG) {
  const src = input && typeof input === 'object' ? input : {};
  const next = { ...base };

  const rawTrack = src.trackId ?? src.track;
  if (typeof rawTrack === 'string' && TRACK_LIST.some((t) => t.id === rawTrack)) {
    next.trackId = rawTrack;
  }

  const rawReg = src.regSpecId ?? src.regSpec;
  const regKey = typeof rawReg === 'object' && rawReg !== null ? rawReg.id : rawReg;
  if (typeof regKey === 'string' && REG_SPECS[regKey]) {
    next.regSpecId = regKey;
  }

  const rawTyre = src.tyreCompound ?? src.startTyre ?? src.compound;
  if (typeof rawTyre === 'string') {
    const up = rawTyre.toUpperCase();
    if (TYRE_COMPOUNDS[up]) next.tyreCompound = up;
  }

  const rawWeather = src.weatherId ?? src.weather;
  const wKey = typeof rawWeather === 'object' && rawWeather !== null ? rawWeather.id : rawWeather;
  if (typeof wKey === 'string' && WEATHER_PRESETS[wKey]) {
    next.weatherId = wKey;
  }

  const rawSess = src.sessionMode ?? src.session;
  const sKey = typeof rawSess === 'object' && rawSess !== null ? rawSess.id : rawSess;
  if (typeof sKey === 'string' && SESSION_MODES[sKey.toUpperCase()]) {
    next.sessionMode = sKey.toUpperCase();
  }

  const rawQual = src.qualityId ?? src.quality;
  const qKey = typeof rawQual === 'object' && rawQual !== null ? rawQual.id : rawQual;
  if (typeof qKey === 'string' && QUALITY_PRESETS[qKey.toUpperCase()]) {
    next.qualityId = qKey.toUpperCase();
  }

  const rawLaps = src.laps ?? src.lapLimit;
  if (Number.isFinite(Number(rawLaps)) && Number(rawLaps) >= 1) {
    next.laps = clamp(Math.round(Number(rawLaps)), 1, 78);
  }

  const rawDiff = src.difficultyId ?? src.difficulty;
  const dKey = typeof rawDiff === 'object' && rawDiff !== null ? rawDiff.id : rawDiff;
  if (typeof dKey === 'string') {
    const up = dKey.toUpperCase();
    if (DIFFICULTY_PRESETS[up]) next.difficultyId = up;
  }

  const rawAssist = src.assistMode ?? src.assist;
  const aKey = typeof rawAssist === 'object' && rawAssist !== null ? rawAssist.id : rawAssist;
  if (typeof aKey === 'string') {
    const up = aKey.toUpperCase();
    if (ASSIST_MODES[up]) next.assistMode = up;
  }

  const rawAero = src.aeroMode ?? src.drsMode;
  const arKey = typeof rawAero === 'object' && rawAero !== null ? rawAero.id : rawAero;
  if (typeof arKey === 'string') {
    const up = arKey.toUpperCase();
    if (AERO_MODES[up]) next.aeroMode = up;
  }

  // Gearbox is permanently automatic under 2026-27 layout
  next.gearbox = 'AUTO';

  const rawGrid = src.startGrid ?? src.startPosition ?? src.startPos ?? src.gridPosition;
  if (Number.isFinite(Number(rawGrid))) {
    next.startGrid = clamp(Math.round(Number(rawGrid)), 1, 22);
  }

  const rawTeam = src.teamId ?? src.team;
  const tKey = typeof rawTeam === 'object' && rawTeam !== null ? rawTeam.id : rawTeam;
  if (typeof tKey === 'string' && TEAMS_2026.some((t) => t.id === tKey)) {
    next.teamId = tKey;
  }

  const team = getTeamById(next.teamId);
  const rawDriver = src.driverCode ?? src.driver;
  const drvCode = typeof rawDriver === 'object' && rawDriver !== null ? rawDriver.code : rawDriver;
  if (typeof drvCode === 'string' && team.drivers.some((d) => d.code === drvCode)) {
    next.driverCode = drvCode;
  } else if (Number.isInteger(src.driverIndex) && team.drivers[src.driverIndex]) {
    next.driverCode = team.drivers[src.driverIndex].code;
  } else if (!team.drivers.some((d) => d.code === next.driverCode)) {
    next.driverCode = team.drivers[0].code;
  }

  return next;
}

function clonePublicConfig(cfg) {
  const team = getTeamById(cfg.teamId);
  let driverIndex = 0;
  for (let i = 0; i < team.drivers.length; i++) {
    if (team.drivers[i].code === cfg.driverCode) {
      driverIndex = i;
      break;
    }
  }
  return {
    trackId: cfg.trackId,
    regSpecId: cfg.regSpecId,
    tyreCompound: cfg.tyreCompound,
    startTyre: cfg.tyreCompound,
    weatherId: cfg.weatherId,
    sessionMode: cfg.sessionMode || 'RACE',
    qualityId: cfg.qualityId || 'BALANCED',
    laps: cfg.laps,
    lapLimit: cfg.laps,
    difficultyId: cfg.difficultyId,
    assistMode: cfg.assistMode,
    aeroMode: cfg.aeroMode,
    gearbox: 'AUTO',
    manualGearbox: false,
    startGrid: cfg.startGrid,
    startPosition: cfg.startGrid,
    startPos: cfg.startGrid,
    teamId: cfg.teamId,
    driverCode: cfg.driverCode,
    driverIndex,
  };
}

function isSectorYellow(yellowSectors, sector1Based) {
  if (!yellowSectors) return false;
  if (Array.isArray(yellowSectors)) {
    if (yellowSectors.length === 3 && typeof yellowSectors[0] === 'boolean') {
      return Boolean(yellowSectors[sector1Based - 1]);
    }
    return yellowSectors.includes(sector1Based);
  }
  if (typeof yellowSectors.has === 'function') {
    return yellowSectors.has(sector1Based) || yellowSectors.has(sector1Based - 1);
  }
  if (typeof yellowSectors === 'object') {
    return Boolean(yellowSectors[sector1Based]);
  }
  return false;
}

function collectYellowSectorLabels(yellowSectors) {
  let out = '';
  for (let s = 1; s <= 3; s++) {
    if (isSectorYellow(yellowSectors, s)) {
      out = out ? `${out} • ${s}` : `${s}`;
    }
  }
  return out;
}

function getSectorRange(track, sector1Based) {
  const len = Number.isFinite(track?.length) && track.length > 0 ? track.length : 5000;
  const sectors = track?.sectors;
  if (Array.isArray(sectors) && sectors.length >= 2) {
    const first = sectors[0];
    if (typeof first === 'number' && Number.isFinite(first)) {
      if (sectors.length >= 3 && first < len * 0.02 && typeof sectors[2] === 'number') {
        // Start-distance array format from tracks.js: [0, s1End, s2End]
        const start = sectors[sector1Based - 1] ?? 0;
        const end = sector1Based < 3 ? (sectors[sector1Based] ?? len) : len;
        return [start, end];
      }
      // End-distance array format: [s1End, s2End, len]
      const start = sector1Based === 1 ? 0 : (sectors[sector1Based - 2] ?? 0);
      const end = sector1Based < 3 ? (sectors[sector1Based - 1] ?? len) : len;
      return [start, end];
    }
    const entry = sectors[sector1Based - 1];
    if (entry && typeof entry === 'object' && Number.isFinite(entry.startS) && Number.isFinite(entry.endS)) {
      return [entry.startS, entry.endS];
    }
  }
  return [((sector1Based - 1) * len) / 3, (sector1Based * len) / 3];
}

function sInZone(s, startS, endS, len) {
  if (!Number.isFinite(startS) || !Number.isFinite(endS)) return false;
  if (startS <= endS) return s >= startS && s <= endS;
  return (s >= startS && s <= len) || (s >= 0 && s <= endS);
}

function classifyBannerSeverity(text, explicitSeverity) {
  const norm = typeof explicitSeverity === 'string' ? explicitSeverity.toLowerCase() : '';
  if (BANNER_SEVERITY_CLASSES.includes(norm)) return norm;
  if (norm === 'penalty' || norm === 'error' || norm === 'critical' || norm === 'danger') return 'red';
  if (norm === 'warn') return 'amber';
  if (norm === 'info') return 'blue';
  if (norm === 'ok' || norm === 'overtake') return 'green';
  const up = String(text || '').toUpperCase();
  if (up.includes('CHEQUERED')) return 'chequered';
  if (up.includes('FASTEST') || up.includes('PURPLE')) return 'purple';
  if (up.includes('RED') || up.includes('JUMP') || up.includes('PENALTY') || up.includes('DNF') || up.includes('RETIRED')) return 'red';
  if (up.includes('YELLOW') || up.includes('LIMIT') || up.includes('CAUTION')) return 'yellow';
  if (up.includes('INTER') || up.includes('BOX')) return 'amber';
  if (up.includes('AERO') || up.includes('STRAIGHT')) return 'pink';
  if (up.includes('LIGHTS OUT') || up.includes('OVERTAKE') || up.includes('GREEN')) return 'green';
  return 'yellow';
}

function mapRadioSeverity(severity) {
  const s = typeof severity === 'string' ? severity.toLowerCase() : 'info';
  if (s === 'critical' || s === 'error' || s === 'red' || s === 'penalty') return { attr: 'error', color: '#e10600' };
  if (s === 'warn' || s === 'warning' || s === 'amber' || s === 'yellow') return { attr: 'warn', color: '#f59e0b' };
  if (s === 'ok' || s === 'green' || s === 'success' || s === 'overtake') return { attr: 'ok', color: '#00e676' };
  if (s === 'purple' || s === 'fastest') return { attr: 'purple', color: '#b832ff' };
  return { attr: 'info', color: '' };
}

function setText(el, val, cache, key) {
  if (!el || cache[key] === val) return;
  cache[key] = val;
  el.textContent = val;
}

function setAttr(el, attr, val, cache, key) {
  if (!el || cache[key] === val) return;
  cache[key] = val;
  el.setAttribute(attr, val);
}

function setStyleProp(el, prop, val, cache, key) {
  if (!el || cache[key] === val) return;
  cache[key] = val;
  el.style[prop] = val;
}

function setClassToggle(el, cls, active, cache, key) {
  if (!el || cache[key] === active) return;
  cache[key] = active;
  el.classList.toggle(cls, active);
}

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

// ---------------------------------------------------------------------------
// Headless Fallback for Node.js ESM tests
// ---------------------------------------------------------------------------

function createNoopHUD() {
  let config = { ...DEFAULT_CONFIG };
  return {
    update() {},
    showScreen() {},
    setHintsVisible() {},
    setConfig(cfg) {
      config = normalizeConfig(cfg, config);
      return clonePublicConfig(config);
    },
    getConfig() {
      return clonePublicConfig(config);
    },
    destroy() {},
  };
}

// ---------------------------------------------------------------------------
// Main Factory
// ---------------------------------------------------------------------------

export function createHUD(rootEl, callbacks = {}) {
  if (!hasDOM() || !rootEl) {
    return createNoopHUD();
  }

  retainMicroStyles();

  const cb = callbacks && typeof callbacks === 'object' ? callbacks : {};
  let config = { ...DEFAULT_CONFIG };
  let currentScreen = 'MENU';
  let gapMode = 'INT'; // 'INT' | 'GAP'
  let pitDrawerOpen = false;
  let pitDrawerAutoOpenedByStop = false;
  let selectedPitCompound = config.tyreCompound;
  let destroyed = false;

  // Throttle & edge-detection state
  let lastDomUpdateMs = -1e9;
  let lastTowerUpdateMs = -1e9;
  let lastPlayerPos = -1;
  let lastMinimapUpdateMs = -1e9;
  let lastPhase = '';
  let lastFlag = '';
  let lastPitState = '';
  let lastScreen = '';
  let racingStartMs = -1;
  let lightsOutUntilMs = -1;
  let eventBanner = null;
  let lastPlayerWarnings = 0;
  let lastPlayerPenalty = 0;
  let lastPlayerJumpStart = false;
  let lastOvertakeEligible = false;
  let lastOverallBestLap = Infinity;
  let lastWetAdvisoryTier = 0;
  let lastWetAdvisoryMs = -1e9;
  let lastMuted = false;
  let lastMouseSteer = false;
  let hintsVisible = true;
  let pitStopStartTimer = PIT_NOMINAL_SEC;

  // Reusable zero-GC buffers
  const _sortedCars = [];
  const _visibleEntries = [];
  const _uiCache = Object.create(null);
  const _listeners = [];

  function on(el, evt, fn, opts) {
    if (!el) return;
    el.addEventListener(evt, fn, opts);
    _listeners.push({ el, evt, fn, opts });
  }

  function resetRaceTracking() {
    eventBanner = null;
    lightsOutUntilMs = -1;
    racingStartMs = -1;
    lastPlayerWarnings = 0;
    lastPlayerPenalty = 0;
    lastPlayerJumpStart = false;
    lastOvertakeEligible = false;
    lastOverallBestLap = Infinity;
    lastWetAdvisoryTier = 0;
    lastWetAdvisoryMs = -1e9;
  }

  // Minimap cached geometry
  const mapCache = {
    trackId: null,
    sampleCount: -1,
    length: 0,
    scale: 1,
    px: null,
    py: null,
    isAero: null,
  };

  // Root container
  const raceHudEl = makeEl('div', 'hidden');
  raceHudEl.style.position = 'absolute';
  raceHudEl.style.inset = '0';
  raceHudEl.style.pointerEvents = 'none';
  rootEl.appendChild(raceHudEl);

  // =========================================================================
  // 1. TIMING TOWER (Left Edge — styles.css .timing-tower)
  // =========================================================================
  const towerEl = makeEl('aside', 'timing-tower');
  towerEl.setAttribute('aria-label', 'Live Race Timing Tower');

  const towerHeader = makeEl('div', 'tower-header');
  const towerLapWrap = makeEl('span', 'tower-lap');
  const towerLapLbl = makeEl('strong', '', 'LAP 1/5');
  towerLapWrap.appendChild(towerLapLbl);
  const towerFlagBadge = makeEl('span', 'tower-flag is-green', 'GRN');
  const gapToggleBtn = makeEl('button', 'tower-mode', 'INT');
  gapToggleBtn.type = 'button';
  gapToggleBtn.title = 'Toggle Interval / Gap to Leader';
  towerHeader.append(towerLapWrap, towerFlagBadge, gapToggleBtn);

  const towerRowsWrap = makeEl('div', 'tower-rows');
  towerEl.append(towerHeader, towerRowsWrap);

  on(gapToggleBtn, 'click', () => {
    gapMode = gapMode === 'INT' ? 'GAP' : 'INT';
    gapToggleBtn.textContent = gapMode;
    lastDomUpdateMs = -1e9;
  });

  // Pooled ellipsis divider + 10 timing rows (zero per-frame DOM creation)
  const dividerEl = makeEl('div', 'tower-divider hidden', '• • •');
  const rowPool = [];
  for (let i = 0; i < TIMING_ROWS_MAX; i++) {
    const el = makeEl('div', 'tower-row hidden');
    const posEl = makeEl('span', 'tower-pos', '');
    const barEl = makeEl('span', 'tower-bar');
    const codeEl = makeEl('span', 'tower-code', '');
    const badgesEl = makeEl('span', 'tower-badges');
    const flEl = makeEl('span', 'tower-badge fl hidden', 'FL');
    const pitEl = makeEl('span', 'tower-badge pit hidden', 'PIT');
    const otEl = makeEl('span', 'tower-badge ot hidden', 'OT');
    const smEl = makeEl('span', 'tower-badge sm hidden', 'SM');
    const chgEl = makeEl('span', 'tower-badge chg hidden', 'CHG');
    badgesEl.append(flEl, pitEl, otEl, smEl, chgEl);
    const gapEl = makeEl('span', 'tower-gap', '');
    const tyreEl = makeEl('span', 'tower-tyre', 'M');
    tyreEl.dataset.compound = 'MEDIUM';
    el.append(posEl, barEl, codeEl, badgesEl, gapEl, tyreEl);
    towerRowsWrap.appendChild(el);
    rowPool.push({
      el, posEl, barEl, codeEl, flEl, pitEl, otEl, smEl, chgEl, gapEl, tyreEl,
      cache: Object.create(null),
    });
  }
  towerRowsWrap.appendChild(dividerEl);
  raceHudEl.appendChild(towerEl);

  // =========================================================================
  // 2. TOP-CENTER RACE CONTROL BANNER (styles.css .race-control-banner)
  // =========================================================================
  const bannerEl = makeEl('div', 'race-control-banner hidden');
  bannerEl.setAttribute('role', 'status');
  bannerEl.setAttribute('aria-live', 'polite');

  const rcLights = makeEl('span', 'rc-lights hidden');
  const rcBulbs = [];
  for (let i = 0; i < 5; i++) {
    const bulb = makeEl('span', 'rc-bulb');
    rcLights.appendChild(bulb);
    rcBulbs.push(bulb);
  }
  const rcText = makeEl('span', 'rc-text', '');
  bannerEl.append(rcLights, rcText);
  raceHudEl.appendChild(bannerEl);

  // =========================================================================
  // 3. TOP-RIGHT LIVE MINIMAP (styles.css .minimap-wrap / #minimap-canvas)
  // =========================================================================
  const minimapWrap = makeEl('div', 'minimap-wrap');
  const minimapCanvas = document.createElement('canvas');
  minimapCanvas.id = 'minimap-canvas';
  minimapCanvas.width = MINIMAP_W;
  minimapCanvas.height = MINIMAP_H;
  const minimapCtx = minimapCanvas.getContext ? minimapCanvas.getContext('2d') : null;
  const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
  if (minimapCtx && dpr !== 1) {
    minimapCanvas.width = Math.round(MINIMAP_W * dpr);
    minimapCanvas.height = Math.round(MINIMAP_H * dpr);
    minimapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  const minimapLegend = makeEl('div', 'minimap-legend');
  minimapLegend.append(
    makeEl('span', 'minimap-legend-aero', '■ AERO'),
    makeEl('span', '', '22 CARS')
  );
  const mapCarsLabel = minimapLegend.lastChild;
  const elevCanvas = document.createElement('canvas');
  elevCanvas.id = 'elev-canvas';
  elevCanvas.width = MINIMAP_W;
  elevCanvas.height = 22;
  elevCanvas.style.cssText = 'width:100%;height:22px;display:block;border-top:1px solid rgba(255,255,255,0.08);margin-top:1px;';
  const elevCtx = elevCanvas.getContext ? elevCanvas.getContext('2d') : null;
  const elevLabel = makeEl('div', 'minimap-legend', '');
  elevLabel.style.fontSize = '8px';
  const elevTxt = makeEl('span', '', 'ELEV 0 m');
  const elevSlope = makeEl('span', '', '0%');
  elevLabel.append(elevTxt, elevSlope);
  minimapWrap.append(minimapCanvas, minimapLegend, elevCanvas, elevLabel);
  raceHudEl.appendChild(minimapWrap);

  // =========================================================================
  // 4. STATUS CORNER (Session Strip + Controls — styles.css .status-corner)
  // =========================================================================
  const statusCorner = makeEl('div', 'status-corner');

  const sessionChip = makeEl('div', 'status-chip');
  const sessionLap = makeEl('strong', '', 'LAP 1/5');
  const sessionRight = makeEl('span', '');
  sessionRight.style.display = 'inline-flex';
  sessionRight.style.alignItems = 'center';
  sessionRight.style.gap = '4px';
  const sessionGb = makeEl('span', 'status-gb-badge', 'AUTO');
  const sessionReg = makeEl('span', '', '26E');
  sessionRight.append(sessionGb, sessionReg);
  sessionChip.append(sessionLap, sessionRight);

  const weatherChip = makeEl('div', 'status-chip');
  const weatherVal = makeEl('span', '', 'DRY 0%');
  const flagVal = makeEl('strong', '', 'GREEN');
  weatherChip.append(weatherVal, flagVal);

  const pitStatusChip = makeEl('div', 'status-chip status-pit-chip is-warn');
  const pitStatusLbl = makeEl('span', '', 'MANDATORY');
  const pitStatusVal = makeEl('strong', '', 'PIT 0/1');
  pitStatusChip.append(pitStatusLbl, pitStatusVal);

  const damageChip = makeEl('div', 'status-chip status-dmg-chip hidden');
  const damageLbl = makeEl('span', '', 'WG 0%');
  const damageVal = makeEl('strong', '', 'PU OK');
  damageChip.append(damageLbl, damageVal);

  const actionsChip = makeEl('div', 'status-chip status-actions');
  const camBtn = makeEl('button', 'pill-btn', 'CHASE');
  camBtn.type = 'button';
  camBtn.title = 'Cycle Camera: Chase / T-Cam / Cockpit (Y)';
  const muteBtn = makeEl('button', 'pill-btn', 'SND');
  muteBtn.type = 'button';
  muteBtn.title = 'Toggle Mute (M)';
  const msBtn = makeEl('button', 'pill-btn', 'MS');
  msBtn.type = 'button';
  msBtn.title = 'Toggle Mouse Steering (T)';
  const assistBtn = makeEl('button', 'pill-btn', 'INT');
  assistBtn.type = 'button';
  assistBtn.title = 'Cycle ABS/TC Assist (N)';
  const aeroModeBtn = makeEl('button', 'pill-btn', 'DRS M');
  aeroModeBtn.type = 'button';
  aeroModeBtn.title = 'Toggle DRS / Active Aero Mode (F)';
  const pitBtn = makeEl('button', 'pill-btn', 'BOX');
  pitBtn.type = 'button';
  pitBtn.title = 'Pit Stop / Tyre Strategy (P)';
  const pauseBtn = makeEl('button', 'pill-btn', 'II');
  pauseBtn.type = 'button';
  pauseBtn.title = 'Pause (Esc)';
  actionsChip.append(camBtn, muteBtn, msBtn, assistBtn, aeroModeBtn, pitBtn, pauseBtn);

  // Sleek F1 25-style dual-dial telemetry pod (SOC arc | GEAR | KM/H + RPM arc)
  const RING_CIRC = 2 * Math.PI * 22;
  const makeDial = (idPrefix, initVal, unitLbl, initColor) => {
    const wrap = makeEl('div', 'dial-ring');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 52 52');
    const bg = document.createElementNS(ns, 'circle');
    bg.setAttribute('cx', '26'); bg.setAttribute('cy', '26'); bg.setAttribute('r', '22');
    bg.setAttribute('fill', 'none'); bg.setAttribute('stroke', 'rgba(255,255,255,0.14)'); bg.setAttribute('stroke-width', '4');
    const arc = document.createElementNS(ns, 'circle');
    arc.setAttribute('cx', '26'); arc.setAttribute('cy', '26'); arc.setAttribute('r', '22');
    arc.setAttribute('fill', 'none'); arc.setAttribute('stroke', initColor); arc.setAttribute('stroke-width', '4');
    arc.setAttribute('stroke-linecap', 'round');
    arc.setAttribute('stroke-dasharray', `${RING_CIRC.toFixed(1)}`);
    arc.setAttribute('stroke-dashoffset', `${(RING_CIRC * 0.25).toFixed(1)}`);
    svg.append(bg, arc);
    const valWrap = makeEl('div', 'dial-val-wrap');
    const numEl = makeEl('span', 'dial-num', initVal);
    const lblEl = makeEl('span', 'dial-lbl', unitLbl);
    valWrap.append(numEl, lblEl);
    wrap.append(svg, valWrap);
    return { wrap, arc, numEl };
  };
  const chaseSpeedoEl = makeEl('div', 'chase-speedo hidden');
  const socDial = makeDial('soc', '92%', 'BATT', '#a3e635');
  const spdDial = makeDial('spd', '0', 'KM/H', '#38bdf8');
  const dialCenter = makeEl('div', 'dial-center');
  const chaseGearEl = makeEl('span', 'chase-gear', '1');
  const chaseMetaEl = makeEl('span', 'chase-meta', 'BAL • DRS M');
  dialCenter.append(chaseGearEl, chaseMetaEl);
  chaseSpeedoEl.append(socDial.wrap, dialCenter, spdDial.wrap);
  raceHudEl.appendChild(chaseSpeedoEl);

  on(camBtn, 'click', () => {
    cb.onCycleCamera?.();
    lastDomUpdateMs = -1e9;
  });

  statusCorner.append(sessionChip, weatherChip, pitStatusChip, damageChip, actionsChip);
  raceHudEl.appendChild(statusCorner);

  function cycleAssistLocal() {
    const res = cb.onCycleAssist?.();
    if (typeof res === 'string' && ASSIST_MODES[res.toUpperCase()]) {
      config.assistMode = res.toUpperCase();
    } else {
      const idx = ASSIST_MODE_ORDER.indexOf(config.assistMode);
      config.assistMode = ASSIST_MODE_ORDER[(idx + 1) % ASSIST_MODE_ORDER.length];
    }
    refreshMenuUI();
    lastDomUpdateMs = -1e9;
  }

  function toggleAeroLocal() {
    const res = cb.onToggleAeroMode?.();
    if (typeof res === 'string' && AERO_MODES[res.toUpperCase()]) {
      config.aeroMode = res.toUpperCase();
    } else {
      config.aeroMode = config.aeroMode === 'MANUAL' ? 'AUTO' : 'MANUAL';
    }
    refreshMenuUI();
    lastDomUpdateMs = -1e9;
  }

  on(muteBtn, 'click', () => {
    cb.onToggleMute?.();
    lastDomUpdateMs = -1e9;
  });
  on(msBtn, 'click', () => {
    cb.onToggleMouseSteer?.();
    lastDomUpdateMs = -1e9;
  });
  on(assistBtn, 'click', cycleAssistLocal);
  on(aeroModeBtn, 'click', toggleAeroLocal);
  on(pitBtn, 'click', () => {
    pitDrawerOpen = !pitDrawerOpen;
    pitDrawerAutoOpenedByStop = false;
    pitPanelEl.classList.toggle('hidden', !pitDrawerOpen);
    lastDomUpdateMs = -1e9;
  });
  on(pauseBtn, 'click', () => {
    if (typeof cb.onPause === 'function') cb.onPause();
    else showScreen('PAUSED');
  });

  // =========================================================================
  // 5. TEAM RADIO TOAST (styles.css .radio-toast)
  // =========================================================================
  const radioEl = makeEl('div', 'radio-toast has-header hidden');
  const radioHead = makeEl('div', 'radio-head');
  const radioTag = makeEl('span', 'radio-tag', 'RACE ENGINEER • MER');
  const radioWave = makeEl('span', 'radio-wave');
  for (let i = 0; i < 5; i++) {
    radioWave.appendChild(makeEl('span', 'radio-wave-bar'));
  }
  radioHead.append(radioTag, radioWave);
  const radioMsg = makeEl('div', '', '');
  radioEl.append(radioHead, radioMsg);
  raceHudEl.appendChild(radioEl);

  // =========================================================================
  // 6. SUBTLE KEY LEGEND (styles.css .key-legend, fades after start)
  // =========================================================================
  const keyLegendEl = makeEl('div', 'key-legend is-bright');
  function buildKeyLegend() {
    keyLegendEl.textContent = '';
    const items = [
      ['WASD', 'Drive'],
      ['Shift', 'Boost'],
      ['Space', 'DRS'],
      ['F', 'M/A'],
      ['Q/E', 'ERS'],
      ['U/I', 'Dep'],
      ['Z/X', 'BB'],
      ['C/V', 'Diff'],
      ['J/K', 'EB'],
      ['N', 'ABS/TC'],
      ['P', 'Box'],
      ['L', 'Lim'],
      ['1-5', 'Tyre'],
      ['T', 'Mouse'],
      ['Y', 'Cam'],
      ['H', 'Hints'],
      ['M', 'Mute'],
      ['R', 'Reset'],
      ['Esc', 'Pause'],
    ];
    for (let i = 0; i < items.length; i++) {
      const span = document.createElement('span');
      const kbd = makeEl('kbd', '', items[i][0]);
      span.append(kbd, document.createTextNode(items[i][1]));
      keyLegendEl.appendChild(span);
    }
  }
  buildKeyLegend();
  raceHudEl.appendChild(keyLegendEl);

  // =========================================================================
  // 7. PIT STOP / TYRE STRATEGY DRAWER (styles.css .pit-panel)
  // =========================================================================
  const pitPanelEl = makeEl('div', 'pit-panel hidden');
  const pitHead = makeEl('div', 'pit-head');
  pitHead.appendChild(makeEl('h4', '', 'Pit Wall • Tyre Strategy'));
  const pitCloseBtn = makeEl('button', 'pill-btn', 'CLOSE');
  pitCloseBtn.type = 'button';
  pitHead.appendChild(pitCloseBtn);

  const pitTyreRow = makeEl('div', 'pit-tyre-row');
  const pitTyreBtns = {};
  for (let i = 0; i < TYRE_ORDER.length; i++) {
    const compId = TYRE_ORDER[i];
    const info = TYRE_COMPOUNDS[compId];
    const btn = makeEl('button', `pit-tyre-btn ${compId.toLowerCase()}`);
    btn.type = 'button';
    btn.dataset.compound = compId;
    const ring = makeEl('span', 'tower-tyre', info.code);
    ring.dataset.compound = compId;
    const lbl = makeEl('span', '', compId);
    btn.append(ring, lbl);
    on(btn, 'click', () => {
      selectedPitCompound = compId;
      refreshPitTyreSelection();
      cb.onSelectTyre?.(compId);
      lastDomUpdateMs = -1e9;
    });
    pitTyreRow.appendChild(btn);
    pitTyreBtns[compId] = btn;
  }

  const pitFoot = makeEl('div', 'pit-foot');
  const pitHint = makeEl('span', 'pit-hint', 'NEXT: MEDIUM');
  const pitGoBtn = makeEl('button', 'cta-btn', 'Box This Lap');
  pitGoBtn.type = 'button';
  pitGoBtn.style.minHeight = '32px';
  pitGoBtn.style.padding = '6px 14px';
  pitGoBtn.style.fontSize = '11px';
  pitFoot.append(pitHint, pitGoBtn);

  const pitProgressWrap = makeEl('div', 'hidden');
  const pitProgMeta = makeEl('div', 'pit-progress-meta');
  const pitProgLbl = makeEl('span', '', 'STATIONARY • WHEEL GUN');
  const pitProgSec = makeEl('span', '', '2.4s');
  pitProgMeta.append(pitProgLbl, pitProgSec);
  const pitProgTrack = makeEl('div', 'pit-progress');
  const pitProgFill = makeEl('div', 'pit-progress-fill');
  pitProgFill.style.width = '0%';
  pitProgTrack.appendChild(pitProgFill);
  pitProgressWrap.append(pitProgMeta, pitProgTrack);

  pitPanelEl.append(pitHead, pitTyreRow, pitFoot, pitProgressWrap);
  raceHudEl.appendChild(pitPanelEl);

  on(pitCloseBtn, 'click', () => {
    pitDrawerOpen = false;
    pitDrawerAutoOpenedByStop = false;
    pitPanelEl.classList.add('hidden');
  });
  on(pitGoBtn, 'click', () => {
    (cb.onRequestPit || cb.onPitRequest)?.(selectedPitCompound);
    pitDrawerOpen = false;
    pitDrawerAutoOpenedByStop = false;
    pitPanelEl.classList.add('hidden');
    lastDomUpdateMs = -1e9;
  });

  function refreshPitTyreSelection(recCompound) {
    for (let i = 0; i < TYRE_ORDER.length; i++) {
      const id = TYRE_ORDER[i];
      const btn = pitTyreBtns[id];
      btn.classList.toggle('selected', id === selectedPitCompound);
      if (recCompound) btn.classList.toggle('is-rec', id === recCompound);
    }
  }
  refreshPitTyreSelection('MEDIUM');

  // =========================================================================
  // 8. PRE-RACE GARAGE LAUNCHER (styles.css .overlay-backdrop / .menu-panel)
  // =========================================================================
  const menuBackdrop = makeEl('div', 'overlay-backdrop');
  menuBackdrop.setAttribute('aria-label', 'Pre-Race Garage Setup');
  const menuPanel = makeEl('section', 'menu-panel');

  const menuHeader = makeEl('header', 'menu-header');
  const menuBrand = makeEl('div');
  menuBrand.append(
    makeEl('h1', '', 'F1 2026–27 Grand Prix'),
    makeEl('p', 'subtitle', 'FIA Active Aero • 50/50 Hybrid MGU-K • Overtake Mode • 22 Cars')
  );
  const menuHeaderRight = makeEl('div', 'menu-header-right');
  const selChip = makeEl('div', 'selected-driver-chip');
  const selDriverEl = makeEl('strong', '', '#12 Kimi Antonelli');
  const selTeamEl = makeEl('span', '', 'F1 W17 • Mercedes');
  selChip.append(selDriverEl, selTeamEl);
  const startBtnTop = makeEl('button', 'cta-btn', 'Lights Out • Start');
  startBtnTop.type = 'button';
  menuHeaderRight.append(selChip, startBtnTop);
  menuHeader.append(menuBrand, menuHeaderRight);

  const menuGrid = makeEl('div', 'menu-grid');
  const settingsCol = makeEl('div');
  const teamsCol = makeEl('div');

  const trackBtns = {};
  const regBtns = {};
  const sessionBtns = {};
  const qualityBtns = {};
  const tyreBtns = {};
  const weatherBtns = {};
  const lapBtns = {};
  const diffBtns = {};
  const assistBtns = {};
  const aeroModeBtns = {};
  const gridBtns = {};

  function emitConfigChange() {
    refreshMenuUI();
    cb.onSelectConfig?.(clonePublicConfig(config));
  }

  function makeField(labelText) {
    const field = makeEl('div', 'menu-field');
    field.appendChild(makeEl('span', 'field-label', labelText));
    const row = makeEl('div', 'menu-pill-row');
    field.appendChild(row);
    return { field, row };
  }

  // Session Mode (Practice / Qualifying Out-Lap+Hotlap / Grand Prix)
  const sessF = makeField('Session Mode');
  const sessDescEl = makeEl('div', 'menu-spec-desc', '');
  for (let i = 0; i < SESSION_MODE_ORDER.length; i++) {
    const key = SESSION_MODE_ORDER[i];
    const mode = SESSION_MODES[key];
    const btn = makeEl('button', 'pill-btn', mode.label);
    btn.type = 'button';
    btn.title = mode.description;
    on(btn, 'click', () => {
      config.sessionMode = key;
      emitConfigChange();
    });
    sessF.row.appendChild(btn);
    sessionBtns[key] = btn;
  }
  sessF.field.appendChild(sessDescEl);
  settingsCol.appendChild(sessF.field);

  // Complete 23-Round Official 2026 Calendar (scrollable, compact, Sprint & Climate labels)
  const trackF = makeField('2026 Calendar Circuit (23 Rounds)');
  trackF.row.classList.add('calendar-scroll-grid');
  for (let i = 0; i < TRACK_LIST.length; i++) {
    const tr = TRACK_LIST[i];
    const btn = makeEl('button', 'pill-btn calendar-pill');
    btn.type = 'button';
    const roundLbl = Number.isFinite(tr.round) ? `R${pad2(tr.round)}` : '';
    const dateLbl = tr.date || '';
    const climLbl = tr.climate?.label || '';
    btn.title = `${roundLbl ? roundLbl + ' • ' : ''}${tr.name}${dateLbl ? ' (' + dateLbl + ')' : ''} — ${tr.style} • ${climLbl}`;
    const topMeta = makeEl('span', 'calendar-top-row');
    if (roundLbl) topMeta.appendChild(makeEl('span', 'round-badge', roundLbl));
    if (tr.sprint) topMeta.appendChild(makeEl('span', 'sprint-badge', 'SPRINT'));
    btn.appendChild(topMeta);
    btn.appendChild(makeEl('span', 'calendar-name', CIRCUIT_SHORT_NAMES[tr.id] ?? tr.name));
    btn.appendChild(makeEl('span', 'menu-pill-sub', climLbl || dateLbl || `${tr.lengthHintKm.toFixed(2)}km`));
    on(btn, 'click', () => {
      config.trackId = tr.id;
      emitConfigChange();
    });
    trackF.row.appendChild(btn);
    trackBtns[tr.id] = btn;
  }
  settingsCol.appendChild(trackF.field);

  // Regulation Spec
  const regF = makeField('Regulation Spec');
  const specDescEl = makeEl('div', 'menu-spec-desc', '');
  const regKeys = Object.keys(REG_SPECS);
  for (let i = 0; i < regKeys.length; i++) {
    const key = regKeys[i];
    const spec = REG_SPECS[key];
    const btn = makeEl('button', 'pill-btn', REG_SHORT_NAMES[key] ?? spec.label);
    btn.type = 'button';
    btn.title = spec.description || spec.label;
    on(btn, 'click', () => {
      config.regSpecId = key;
      emitConfigChange();
    });
    regF.row.appendChild(btn);
    regBtns[key] = btn;
  }
  regF.field.appendChild(specDescEl);
  settingsCol.appendChild(regF.field);

  // Starting Tyre
  const tyreF = makeField('Starting Tyre (Pirelli)');
  for (let i = 0; i < TYRE_ORDER.length; i++) {
    const compId = TYRE_ORDER[i];
    const info = TYRE_COMPOUNDS[compId];
    const btn = makeEl('button', 'pill-btn');
    btn.type = 'button';
    btn.title = info.pirelliName;
    const ring = makeEl('span', 'tower-tyre', info.code);
    ring.dataset.compound = compId;
    btn.append(ring, makeEl('span', '', info.code));
    on(btn, 'click', () => {
      config.tyreCompound = compId;
      selectedPitCompound = compId;
      refreshPitTyreSelection();
      emitConfigChange();
    });
    tyreF.row.appendChild(btn);
    tyreBtns[compId] = btn;
  }
  settingsCol.appendChild(tyreF.field);

  // Weather
  const weatherF = makeField('Weather Conditions');
  const wKeys = Object.keys(WEATHER_PRESETS);
  for (let i = 0; i < wKeys.length; i++) {
    const key = wKeys[i];
    const btn = makeEl('button', 'pill-btn', WEATHER_SHORT[key] ?? WEATHER_PRESETS[key].label);
    btn.type = 'button';
    btn.title = WEATHER_PRESETS[key].label;
    on(btn, 'click', () => {
      config.weatherId = key;
      emitConfigChange();
    });
    weatherF.row.appendChild(btn);
    weatherBtns[key] = btn;
  }
  settingsCol.appendChild(weatherF.field);

  // Laps (quick pills + custom input 1-78)
  const lapF = makeField('Distance (Laps • 1–78)');
  for (let i = 0; i < LAP_OPTIONS.length; i++) {
    const count = LAP_OPTIONS[i];
    const btn = makeEl('button', 'pill-btn', `${count}`);
    btn.type = 'button';
    on(btn, 'click', () => {
      config.laps = count;
      lapInputEl.value = String(count);
      emitConfigChange();
    });
    lapF.row.appendChild(btn);
    lapBtns[count] = btn;
  }
  const lapInputEl = document.createElement('input');
  lapInputEl.type = 'number';
  lapInputEl.min = '1';
  lapInputEl.max = '78';
  lapInputEl.value = String(config.laps);
  lapInputEl.className = 'lap-custom-input';
  lapInputEl.title = 'Custom lap count (1-78)';
  on(lapInputEl, 'change', () => {
    const v = clamp(Math.round(Number(lapInputEl.value) || config.laps), 1, 78);
    config.laps = v;
    lapInputEl.value = String(v);
    emitConfigChange();
  });
  lapF.row.appendChild(lapInputEl);
  settingsCol.appendChild(lapF.field);

  // Racecraft (Intermediate [default] / Pro / F1 Racers)
  const diffF = makeField('Racecraft');
  const diffDescEl = makeEl('div', 'menu-spec-desc', '');
  const dKeys = Array.isArray(DIFFICULTY_ORDER) ? DIFFICULTY_ORDER : Object.keys(DIFFICULTY_PRESETS);
  for (let i = 0; i < dKeys.length; i++) {
    const key = dKeys[i];
    const preset = DIFFICULTY_PRESETS[key];
    if (!preset) continue;
    const btn = makeEl('button', 'pill-btn', preset.label);
    btn.type = 'button';
    if (preset.description) btn.title = preset.description;
    on(btn, 'click', () => {
      config.difficultyId = key;
      emitConfigChange();
    });
    diffF.row.appendChild(btn);
    diffBtns[key] = btn;
  }
  diffF.field.appendChild(diffDescEl);
  settingsCol.appendChild(diffF.field);

  // ABS / TC Assist Mode (Noob / Intermediate [default] / Pro OFF)
  const assistF = makeField('ABS / TC Assist (Gearbox: Auto)');
  const assistDescEl = makeEl('div', 'menu-spec-desc', '');
  for (let i = 0; i < ASSIST_MODE_ORDER.length; i++) {
    const key = ASSIST_MODE_ORDER[i];
    const mode = ASSIST_MODES[key];
    const btn = makeEl('button', 'pill-btn', mode.label);
    btn.type = 'button';
    btn.title = mode.description;
    on(btn, 'click', () => {
      config.assistMode = key;
      emitConfigChange();
    });
    assistF.row.appendChild(btn);
    assistBtns[key] = btn;
  }
  assistF.field.appendChild(assistDescEl);
  settingsCol.appendChild(assistF.field);

  // DRS / Active Aero Mode (Manual / Auto)
  const aeroF = makeField('DRS / Active Aero Mode');
  const aeroDescEl = makeEl('div', 'menu-spec-desc', '');
  for (let i = 0; i < AERO_MODE_ORDER.length; i++) {
    const key = AERO_MODE_ORDER[i];
    const mode = AERO_MODES[key];
    const btn = makeEl('button', 'pill-btn', mode.label);
    btn.type = 'button';
    btn.title = mode.description;
    on(btn, 'click', () => {
      config.aeroMode = key;
      emitConfigChange();
    });
    aeroF.row.appendChild(btn);
    aeroModeBtns[key] = btn;
  }
  aeroF.field.appendChild(aeroDescEl);
  settingsCol.appendChild(aeroF.field);

  // Graphics Quality (Lite / Balanced / High)
  const qualF = makeField('Graphics Quality');
  for (let i = 0; i < QUALITY_ORDER.length; i++) {
    const key = QUALITY_ORDER[i];
    const qp = QUALITY_PRESETS[key];
    const btn = makeEl('button', 'pill-btn', qp.label);
    btn.type = 'button';
    on(btn, 'click', () => {
      config.qualityId = key;
      emitConfigChange();
    });
    qualF.row.appendChild(btn);
    qualityBtns[key] = btn;
  }
  settingsCol.appendChild(qualF.field);

  // Start Grid
  const gridF = makeField('Starting Grid Slot');
  for (let i = 0; i < GRID_OPTIONS.length; i++) {
    const pos = GRID_OPTIONS[i];
    const btn = makeEl('button', 'pill-btn', `P${pos}`);
    btn.type = 'button';
    on(btn, 'click', () => {
      config.startGrid = pos;
      emitConfigChange();
    });
    gridF.row.appendChild(btn);
    gridBtns[pos] = btn;
  }
  settingsCol.appendChild(gridF.field);

  // Right column: All 11 real 2026 Constructors (Tech specs & reliability are read-only)
  teamsCol.appendChild(makeEl('span', 'section-title', '2026 Constructors Grid • Fixed Real Tech Specs & Reliability'));
  const teamGridEl = makeEl('div', 'team-grid');
  const teamCards = {};
  const driverBtns = {};

  for (let i = 0; i < TEAMS_2026.length; i++) {
    const team = TEAMS_2026[i];
    const stripe = getTeamStripeColors(team);
    const ratings = computeTeamRatings(team);
    const relPct = Math.round((team.traits?.reliability ?? 0.90) * 100);

    const card = makeEl('article', 'team-card');
    card.style.setProperty('--team-color', stripe.main);
    if (team.traits?.summary) card.title = `${team.traits.summary} • Reliability ${relPct}%`;

    const livery = makeEl('div', 'livery-stripe');
    livery.style.background = stripe.gradient;

    const top = makeEl('div', 'team-card-top');
    const info = makeEl('div');
    info.style.minWidth = '0';
    info.appendChild(makeEl('div', 'team-name', team.name));
    const badges = makeEl('div', 'team-card-badges');
    badges.append(
      makeEl('span', 'chassis-code', team.chassis || team.short),
      makeEl('span', 'pu-badge', `PU: ${team.powerUnit || '—'}`),
      makeEl('span', 'pu-badge', `REL ${relPct}%`)
    );
    info.appendChild(badges);
    const pts = makeEl('span', 'team-pts', `${team.points2026 ?? 0} PTS`);
    top.append(info, pts);

    const stats = makeEl('div', 'team-stats');
    const barDefs = [
      ['PU', ratings.pu],
      ['AERO', ratings.aero],
      ['TYRE', ratings.tyre],
      ['REL', relPct],
    ];
    for (let b = 0; b < barDefs.length; b++) {
      const [lbl, val] = barDefs[b];
      const cell = makeEl('div');
      cell.appendChild(makeEl('span', '', lbl));
      const bar = makeEl('div', 'stat-bar');
      const fill = makeEl('span', 'stat-bar-fill');
      fill.style.width = `${val}%`;
      bar.appendChild(fill);
      cell.appendChild(bar);
      stats.appendChild(cell);
    }

    const driverPills = makeEl('div', 'driver-pills');
    for (let d = 0; d < team.drivers.length; d++) {
      const drv = team.drivers[d];
      const dBtn = makeEl('button', 'pill-btn driver-pill-btn');
      dBtn.type = 'button';
      dBtn.title = `#${drv.number} ${drv.name} (${drv.nat || ''})`;
      const hDot = makeEl('span', 'driver-helmet-dot');
      hDot.style.background = drv.helmetColor || stripe.accent;
      dBtn.append(
        hDot,
        makeEl('span', 'driver-pill-num', `#${drv.number}`),
        makeEl('span', 'driver-pill-name', drv.name)
      );
      on(dBtn, 'click', () => {
        config.teamId = team.id;
        config.driverCode = drv.code;
        emitConfigChange();
      });
      driverPills.appendChild(dBtn);
      driverBtns[`${team.id}:${drv.code}`] = dBtn;
    }

    card.append(livery, top, stats, driverPills);
    teamGridEl.appendChild(card);
    teamCards[team.id] = card;
  }
  teamsCol.appendChild(teamGridEl);

  menuGrid.append(settingsCol, teamsCol);

  const menuFooter = makeEl('footer', 'menu-footer');
  const footerSummary = makeEl('span', 'subtitle', 'Ready for formation lock');
  const startBtnFoot = makeEl('button', 'cta-btn', 'Start Session');
  startBtnFoot.type = 'button';
  menuFooter.append(footerSummary, startBtnFoot);

  const handleStartRace = () => cb.onStartRace?.(clonePublicConfig(config));
  on(startBtnTop, 'click', handleStartRace);
  on(startBtnFoot, 'click', handleStartRace);

  menuPanel.append(menuHeader, menuGrid, menuFooter);
  menuBackdrop.appendChild(menuPanel);
  rootEl.appendChild(menuBackdrop);

  function refreshMenuUI() {
    for (const id of Object.keys(sessionBtns)) sessionBtns[id].classList.toggle('active', config.sessionMode === id);
    for (const id of Object.keys(qualityBtns)) qualityBtns[id].classList.toggle('active', config.qualityId === id);
    for (const id of Object.keys(trackBtns)) trackBtns[id].classList.toggle('active', config.trackId === id);
    for (const id of Object.keys(regBtns)) regBtns[id].classList.toggle('active', config.regSpecId === id);
    for (const id of Object.keys(tyreBtns)) tyreBtns[id].classList.toggle('active', config.tyreCompound === id);
    for (const id of Object.keys(weatherBtns)) weatherBtns[id].classList.toggle('active', config.weatherId === id);
    for (const count of LAP_OPTIONS) lapBtns[count].classList.toggle('active', config.laps === count);
    lapInputEl.value = String(config.laps);
    for (const id of Object.keys(diffBtns)) diffBtns[id].classList.toggle('active', config.difficultyId === id);
    for (const id of Object.keys(assistBtns)) assistBtns[id].classList.toggle('active', config.assistMode === id);
    for (const id of Object.keys(aeroModeBtns)) aeroModeBtns[id].classList.toggle('active', config.aeroMode === id);
    for (const pos of GRID_OPTIONS) gridBtns[pos].classList.toggle('active', config.startGrid === pos);
    for (const id of Object.keys(teamCards)) teamCards[id].classList.toggle('selected', config.teamId === id);
    for (const key of Object.keys(driverBtns)) {
      driverBtns[key].classList.toggle('active', key === `${config.teamId}:${config.driverCode}`);
    }

    const selSess = SESSION_MODES[config.sessionMode];
    sessDescEl.textContent = selSess?.description || '';
    const selSpec = REG_SPECS[config.regSpecId];
    specDescEl.textContent = selSpec?.description || '';
    diffDescEl.textContent = DIFFICULTY_PRESETS[config.difficultyId]?.description || '';
    assistDescEl.textContent = ASSIST_MODES[config.assistMode]?.description || '';
    aeroDescEl.textContent = AERO_MODES[config.aeroMode]?.description || '';

    const selTeam = getTeamById(config.teamId);
    const selDriver = selTeam.drivers.find((d) => d.code === config.driverCode) ?? selTeam.drivers[0];
    const stripe = getTeamStripeColors(selTeam);
    selChip.style.setProperty('--team-color', stripe.main);
    selDriverEl.textContent = `#${selDriver.number} ${selDriver.name}`;
    selTeamEl.textContent = `${selTeam.chassis} • ${selTeam.powerUnit} • REL ${Math.round((selTeam.traits?.reliability ?? 0.90) * 100)}%`;
    const assistShort = ASSIST_MODES[config.assistMode]?.shortLabel ?? config.assistMode;
    const aeroShort = config.aeroMode === 'AUTO' ? 'DRS A' : 'DRS M';
    const sessShort = selSess?.shortLabel ?? 'GP';
    footerSummary.textContent = `${sessShort} • ${CIRCUIT_SHORT_NAMES[config.trackId] ?? config.trackId} • ${config.laps}L • ${WEATHER_SHORT[config.weatherId] ?? config.weatherId} • ${config.tyreCompound} • ${assistShort} • ${aeroShort} • ${QUALITY_PRESETS[config.qualityId]?.label ?? 'Balanced'}`;
  }
  refreshMenuUI();

  // =========================================================================
  // 9. PAUSE OVERLAY (styles.css .overlay-backdrop / .pause-panel)
  // =========================================================================
  const pauseBackdrop = makeEl('div', 'overlay-backdrop hidden');
  const pausePanel = makeEl('div', 'pause-panel');
  pausePanel.appendChild(makeEl('h2', '', 'Session Paused'));
  const pauseSub = makeEl('p', '', 'MONZA • LAP 1/5 • P10');

  const pauseActions = makeEl('div', 'pause-actions');
  const resumeBtn = makeEl('button', 'cta-btn', 'Resume Race');
  const restartBtn = makeEl('button', 'cta-btn secondary', 'Restart Race');
  const menuBtn = makeEl('button', 'cta-btn secondary', 'Garage / Menu');
  resumeBtn.type = restartBtn.type = menuBtn.type = 'button';
  pauseActions.append(resumeBtn, restartBtn, menuBtn);

  const pauseToggles = makeEl('div', 'pause-toggles');
  const pMuteBtn = makeEl('button', 'pill-btn', 'AUDIO');
  const pMsBtn = makeEl('button', 'pill-btn', 'MOUSE');
  const pAssistBtn = makeEl('button', 'pill-btn', 'INT');
  const pAeroBtn = makeEl('button', 'pill-btn', 'DRS M');
  pMuteBtn.type = pMsBtn.type = pAssistBtn.type = pAeroBtn.type = 'button';
  pauseToggles.style.gridTemplateColumns = 'repeat(4, 1fr)';
  pauseToggles.append(pMuteBtn, pMsBtn, pAssistBtn, pAeroBtn);

  pausePanel.append(pauseSub, pauseActions, pauseToggles);
  pauseBackdrop.appendChild(pausePanel);
  rootEl.appendChild(pauseBackdrop);

  on(resumeBtn, 'click', () => cb.onResume?.());
  on(restartBtn, 'click', () => cb.onRestart?.());
  on(menuBtn, 'click', () => cb.onReturnMenu?.());
  on(pMuteBtn, 'click', () => { cb.onToggleMute?.(); lastDomUpdateMs = -1e9; });
  on(pMsBtn, 'click', () => { cb.onToggleMouseSteer?.(); lastDomUpdateMs = -1e9; });
  on(pAssistBtn, 'click', cycleAssistLocal);
  on(pAeroBtn, 'click', toggleAeroLocal);

  // =========================================================================
  // 10. OFFICIAL 2026 CLASSIFICATION RESULTS CARD (styles.css .results-panel)
  // =========================================================================
  const resultsBackdrop = makeEl('div', 'overlay-backdrop hidden');
  const resultsPanel = makeEl('div', 'results-panel');

  const resHead = makeEl('div', 'results-head');
  const resTitleBox = makeEl('div');
  resTitleBox.appendChild(makeEl('h2', '', 'Official 2026 Race Classification'));
  const resSub = makeEl('div', 'subtitle', 'FIA Formula One World Championship');
  resTitleBox.appendChild(resSub);

  const resChips = makeEl('div', 'results-chips');
  const sumWinner = makeEl('span', 'results-chip', 'WIN: —');
  const sumPlayer = makeEl('span', 'results-chip', 'YOU: —');
  const sumFL = makeEl('span', 'results-chip is-fl', 'FL: —');
  resChips.append(sumWinner, sumPlayer, sumFL);
  resHead.append(resTitleBox, resChips);

  const resTableWrap = makeEl('div', 'results-table-wrap');
  const resTable = makeEl('table', 'results-table');
  const thead = document.createElement('thead');
  const hRow = document.createElement('tr');
  const colDefs = [
    ['POS', ''],
    ['NO', 'num'],
    ['DRIVER', ''],
    ['CHASSIS', ''],
    ['TYRE', ''],
    ['TIME / GAP', 'num'],
    ['BEST LAP', 'num'],
    ['ERS REGEN MJ', 'num'],
    ['PEN', 'num'],
  ];
  for (let i = 0; i < colDefs.length; i++) {
    const th = document.createElement('th');
    th.textContent = colDefs[i][0];
    if (colDefs[i][1]) th.className = colDefs[i][1];
    hRow.appendChild(th);
  }
  thead.appendChild(hRow);

  const tbody = document.createElement('tbody');
  const resRowPool = [];
  for (let i = 0; i < RESULTS_ROWS_MAX; i++) {
    const tr = document.createElement('tr');
    tr.className = 'hidden';
    const tdPos = document.createElement('td');
    const tdNo = makeEl('td', 'num');
    const tdDriver = document.createElement('td');
    const drvWrap = makeEl('span', 'results-driver-cell');
    const drvStripe = makeEl('span', 'results-team-bar');
    const drvName = document.createElement('span');
    drvWrap.append(drvStripe, drvName);
    tdDriver.appendChild(drvWrap);
    const tdChassis = document.createElement('td');
    const tdTyre = document.createElement('td');
    const tyreRing = makeEl('span', 'tower-tyre', 'M');
    tdTyre.appendChild(tyreRing);
    const tdTime = makeEl('td', 'num');
    const tdBest = makeEl('td', 'num');
    const tdErs = makeEl('td', 'num');
    const tdPen = makeEl('td', 'num');
    tr.append(tdPos, tdNo, tdDriver, tdChassis, tdTyre, tdTime, tdBest, tdErs, tdPen);
    tbody.appendChild(tr);
    resRowPool.push({
      tr, tdPos, tdNo, drvStripe, drvName, tdChassis, tyreRing, tdTime, tdBest, tdErs, tdPen,
    });
  }
  resTable.append(thead, tbody);
  resTableWrap.appendChild(resTable);

  const resFoot = makeEl('div', 'results-foot');
  const resMenuBtn = makeEl('button', 'cta-btn secondary', 'Garage / Menu');
  const resRestartBtn = makeEl('button', 'cta-btn secondary', 'Restart Session');
  const resStartGpBtn = makeEl('button', 'cta-btn hidden', 'Start Grand Prix');
  resMenuBtn.type = resRestartBtn.type = resStartGpBtn.type = 'button';
  on(resMenuBtn, 'click', () => cb.onReturnMenu?.());
  on(resRestartBtn, 'click', () => cb.onRestart?.());
  on(resStartGpBtn, 'click', () => cb.onStartRaceFromQuali?.());
  resFoot.append(resMenuBtn, resRestartBtn, resStartGpBtn);

  resultsPanel.append(resHead, resTableWrap, resFoot);
  resultsBackdrop.appendChild(resultsPanel);
  rootEl.appendChild(resultsBackdrop);

  // =========================================================================
  // Screen Management
  // =========================================================================
  function showScreen(name) {
    const up = typeof name === 'string' ? name.toUpperCase() : 'MENU';
    let target = up;
    if (up === 'LIGHTS' || up === 'RACE') target = 'RACING';
    if (up === 'FINISH' || up === 'RESULTS') target = 'FINISHED';
    if (up === 'PAUSE') target = 'PAUSED';
    if (up === 'GARAGE') target = 'MENU';
    currentScreen = target;

    const isMenu = target === 'MENU';
    const isPause = target === 'PAUSED';
    const isFin = target === 'FINISHED';
    const isRace = target === 'RACING' || isPause;

    menuBackdrop.classList.toggle('hidden', !isMenu);
    raceHudEl.classList.toggle('hidden', !isRace);
    pauseBackdrop.classList.toggle('hidden', !isPause);
    resultsBackdrop.classList.toggle('hidden', !isFin);

    if (rootEl.dataset) {
      rootEl.dataset.phase = target;
    }

    if (!isRace || isPause) {
      pitDrawerOpen = false;
      pitDrawerAutoOpenedByStop = false;
      pitPanelEl.classList.add('hidden');
    }
    if (isMenu) {
      resetRaceTracking();
      refreshMenuUI();
    }
    lastDomUpdateMs = -1e9;
    lastMinimapUpdateMs = -1e9;
  }

  // =========================================================================
  // Sorting & Fastest Lap Detection (zero per-frame allocations)
  // =========================================================================
  function sortCars(cars) {
    _sortedCars.length = 0;
    if (!Array.isArray(cars)) return _sortedCars;
    for (let i = 0; i < cars.length; i++) {
      if (cars[i]) _sortedCars.push(cars[i]);
    }
    _sortedCars.sort((a, b) => {
      const pa = Number.isFinite(a.position) && a.position > 0 ? a.position : 999;
      const pb = Number.isFinite(b.position) && b.position > 0 ? b.position : 999;
      if (pa !== pb) return pa - pb;
      if (a.finished && b.finished) {
        const ta = (a.finishTime || a.raceTime || 0) + (a.penaltySec || 0);
        const tb = (b.finishTime || b.raceTime || 0) + (b.penaltySec || 0);
        return ta - tb;
      }
      const da = Number.isFinite(a.totalDistance) ? a.totalDistance : 0;
      const db = Number.isFinite(b.totalDistance) ? b.totalDistance : 0;
      if (da !== db) return db - da;
      return (a.index ?? 0) - (b.index ?? 0);
    });
    return _sortedCars;
  }

  function findFastestLapCar(sorted, raceState) {
    if (raceState?.fastestLapCarId) {
      for (let i = 0; i < sorted.length; i++) {
        if (sorted[i]?.id === raceState.fastestLapCarId) return sorted[i];
      }
    }
    let bestTime = Infinity;
    let bestCar = null;
    for (let i = 0; i < sorted.length; i++) {
      const c = sorted[i];
      const bt = c?.bestLapTime;
      if (Number.isFinite(bt) && bt > 5 && bt < bestTime) {
        bestTime = bt;
        bestCar = c;
      }
    }
    return bestCar;
  }

  // =========================================================================
  // Minimap Geometry Cache & Drawing (176x136 HiDPI)
  // =========================================================================
  function ensureMinimapCache(track) {
    const samples = track?.samples;
    if (!Array.isArray(samples) || samples.length < 2) {
      mapCache.trackId = null;
      mapCache.sampleCount = 0;
      return false;
    }
    if (mapCache.trackId === track.id && mapCache.sampleCount === samples.length) {
      return true;
    }
    const n = samples.length;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const s = samples[i];
      if (!s) continue;
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.z < minZ) minZ = s.z;
      if (s.z > maxZ) maxZ = s.z;
    }
    const spanX = Math.max(10, maxX - minX);
    const spanZ = Math.max(10, maxZ - minZ);
    const scale = Math.min((MINIMAP_W - MINIMAP_PAD * 2) / spanX, (MINIMAP_H - MINIMAP_PAD * 2) / spanZ);
    const offX = (MINIMAP_W - spanX * scale) * 0.5;
    const offY = (MINIMAP_H - spanZ * scale) * 0.5;

    const px = new Float32Array(n);
    const py = new Float32Array(n);
    const isAero = new Uint8Array(n);
    const len = Number.isFinite(track.length) && track.length > 0 ? track.length : 1;
    const zones = Array.isArray(track.activeAeroZones) ? track.activeAeroZones : null;

    for (let i = 0; i < n; i++) {
      const sp = samples[i];
      px[i] = offX + (sp.x - minX) * scale;
      py[i] = MINIMAP_H - offY - (sp.z - minZ) * scale;
      let aeroFlag = sp.activeAeroZone ? 1 : 0;
      if (!aeroFlag && zones && Number.isFinite(sp.s)) {
        for (let z = 0; z < zones.length; z++) {
          const zn = zones[z];
          if (zn && sInZone(sp.s, zn.startS, zn.endS, len)) {
            aeroFlag = 1;
            break;
          }
        }
      }
      isAero[i] = aeroFlag;
    }

    mapCache.trackId = track.id;
    mapCache.sampleCount = n;
    mapCache.length = len;
    mapCache.scale = scale;
    mapCache.px = px;
    mapCache.py = py;
    mapCache.isAero = isAero;
    return true;
  }

  function drawCarDot(ctx, car, samples, n, len, isPlayer) {
    let rawS = Number.isFinite(car.s) ? car.s : 0;
    rawS = ((rawS % len) + len) % len;
    const idx = Math.floor((rawS / len) * n) % n;
    const sp = samples[idx];
    let cx = mapCache.px[idx];
    let cy = mapCache.py[idx];
    if (sp && Number.isFinite(car.d) && Number.isFinite(sp.nx) && Number.isFinite(sp.nz)) {
      const dOff = clamp(car.d, -12, 12);
      cx += sp.nx * dOff * mapCache.scale * 1.4;
      cy -= sp.nz * dOff * mapCache.scale * 1.4;
    }

    const stripe = getTeamStripeColors(car.team);
    if (isPlayer) {
      ctx.beginPath();
      ctx.arc(cx, cy, 7.4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(cx, cy, 4.8, 0, Math.PI * 2);
      ctx.fillStyle = stripe.dotFill;
      ctx.fill();
      ctx.lineWidth = 2.0;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(cx, cy, 3.0, 0, Math.PI * 2);
      ctx.fillStyle = stripe.dotFill;
      ctx.fill();
      ctx.lineWidth = 0.85;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.stroke();
    }
  }

  function renderMinimap(track, cars, raceState, tMs) {
    if (!minimapCtx) return;
    const ctx = minimapCtx;
    ctx.clearRect(0, 0, MINIMAP_W, MINIMAP_H);

    if (!ensureMinimapCache(track)) {
      ctx.fillStyle = 'rgba(148,163,184,0.6)';
      ctx.font = '700 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('NO TRACK', MINIMAP_W * 0.5, MINIMAP_H * 0.5 + 3);
      return;
    }

    const n = mapCache.sampleCount;
    const px = mapCache.px;
    const py = mapCache.py;
    const isAero = mapCache.isAero;
    const samples = track.samples;
    const len = mapCache.length;
    const step = n > 260 ? Math.floor(n / 200) : 1;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Track casing shadow
    ctx.beginPath();
    ctx.moveTo(px[0], py[0]);
    for (let i = step; i < n; i += step) ctx.lineTo(px[i], py[i]);
    ctx.closePath();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.lineWidth = 7.5;
    ctx.stroke();

    // Base tarmac outline
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.36)';
    ctx.lineWidth = 3.6;
    ctx.stroke();

    // Active Aero Straight Mode zones in subtle pink (#f43f8e)
    ctx.beginPath();
    let inSeg = false;
    for (let i = 0; i < n; i++) {
      if (isAero[i]) {
        if (!inSeg) {
          ctx.moveTo(px[i], py[i]);
          inSeg = true;
        } else {
          ctx.lineTo(px[i], py[i]);
        }
      } else {
        inSeg = false;
      }
    }
    ctx.strokeStyle = 'rgba(244, 63, 142, 0.80)';
    ctx.lineWidth = 3.6;
    ctx.stroke();

    // Yellow-flag sectors in amber (#ffd600)
    const yellowSectors = raceState?.yellowSectors;
    if (yellowSectors) {
      const pulseAlpha = 0.62 + 0.34 * Math.sin(tMs * 0.011);
      ctx.strokeStyle = `rgba(255, 214, 0, ${pulseAlpha.toFixed(2)})`;
      ctx.lineWidth = 4.6;
      for (let sec = 1; sec <= 3; sec++) {
        if (!isSectorYellow(yellowSectors, sec)) continue;
        const [startS, endS] = getSectorRange(track, sec);
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < n; i++) {
          const sv = samples[i]?.s ?? (i * len) / n;
          if (sInZone(sv, startS, endS, len)) {
            if (!started) {
              ctx.moveTo(px[i], py[i]);
              started = true;
            } else {
              ctx.lineTo(px[i], py[i]);
            }
          } else {
            started = false;
          }
        }
        ctx.stroke();
      }
    }

    // Start / Finish line perpendicular tick
    const p0x = px[0];
    const p0y = py[0];
    const p1x = px[Math.min(1, n - 1)];
    const p1y = py[Math.min(1, n - 1)];
    const tdx = p1x - p0x;
    const tdy = p1y - p0y;
    const tLen = Math.hypot(tdx, tdy) || 1;
    const nx = -tdy / tLen;
    const ny = tdx / tLen;
    ctx.beginPath();
    ctx.moveTo(p0x - nx * 5.5, p0y - ny * 5.5);
    ctx.lineTo(p0x + nx * 5.5, p0y + ny * 5.5);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Plot all 22 cars (player drawn last on top with larger white-stroked ring)
    let playerCar = null;
    if (Array.isArray(cars)) {
      for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        if (!c) continue;
        if (c.isPlayer) {
          playerCar = c;
          continue;
        }
        drawCarDot(ctx, c, samples, n, len, false);
      }
      if (playerCar) drawCarDot(ctx, playerCar, samples, n, len, true);
    }
  }

  // =========================================================================
  // Event Banner Helper
  // =========================================================================
  function triggerEventBanner(text, severity, durationMs, priority, tMs) {
    if (eventBanner && tMs < eventBanner.expiresMs && priority < eventBanner.priority) {
      return;
    }
    eventBanner = {
      text,
      severity: BANNER_SEVERITY_CLASSES.includes(severity) ? severity : 'yellow',
      expiresMs: tMs + durationMs,
      priority,
    };
  }

  // =========================================================================
  // Timing Tower Renderer (Pooled DOM, Top 6 + player's local pack, max 10)
  // =========================================================================
  function updateTimingTower(sorted, playerCar, flCar) {
    const n = sorted.length;
    _visibleEntries.length = 0;

    if (n <= TIMING_ROWS_MAX) {
      for (let i = 0; i < n; i++) _visibleEntries.push({ type: 'CAR', car: sorted[i] });
    } else {
      let pIdx = 0;
      for (let i = 0; i < n; i++) {
        if (sorted[i] === playerCar || sorted[i].isPlayer) {
          pIdx = i;
          break;
        }
      }
      let start = pIdx - 1;
      if (start < 0) start = 0;
      if (start + TIMING_ROWS_MAX > n) start = n - TIMING_ROWS_MAX;
      for (let i = start; i < start + TIMING_ROWS_MAX && i < n; i++) {
        _visibleEntries.push({ type: 'CAR', car: sorted[i] });
      }
    }

    let poolIdx = 0;
    let showDivAfter = -1;
    for (let i = 0; i < _visibleEntries.length; i++) {
      const entry = _visibleEntries[i];
      if (entry.type === 'DIV') {
        showDivAfter = poolIdx;
        continue;
      }
      if (poolIdx >= TIMING_ROWS_MAX) break;
      const row = rowPool[poolIdx];
      const car = entry.car;
      const c = row.cache;

      setClassToggle(row.el, 'hidden', false, c, 'hide');
      const isPlayer = Boolean(car.isPlayer || car === playerCar);
      const isFL = Boolean(flCar && car === flCar);
      const inPit = Boolean(car.inPitLane || car.pitState === 'STOPPING');
      const isDnf = Boolean(car.dnf);
      setClassToggle(row.el, 'is-player', isPlayer, c, 'pl');
      setClassToggle(row.el, 'is-pit', inPit && !isDnf, c, 'ip');
      setClassToggle(row.el, 'is-dnf', isDnf, c, 'dnf');
      setClassToggle(row.el, 'is-finished', Boolean(car.finished && !isDnf), c, 'fin');

      const posVal = Number.isFinite(car.position) && car.position > 0 ? car.position : poolIdx + 1;
      setText(row.posEl, isDnf ? 'OUT' : `${posVal}`, c, 'pos');

      const stripe = getTeamStripeColors(car.team);
      if (c.teamMain !== stripe.main) {
        c.teamMain = stripe.main;
        row.barEl.style.setProperty('--team-color', stripe.main);
        row.barEl.style.background = stripe.main;
      }

      setText(row.codeEl, car.driver?.code ?? 'DRV', c, 'code');

      const otEligible = Boolean(car.overtakeEligible || car.overtakeActive);
      const otLive = Boolean(car.overtakeActive || (car.boostActive && otEligible));
      const smOpen = Number.isFinite(car.aeroOpen) && car.aeroOpen > 0.35;
      const charging = Boolean(
        car.superClipping ||
        car.rearLightMode === 'HARVEST' ||
        car.rearLightMode === 'SUPERCLIP' ||
        (Number.isFinite(car.mgukKW) && car.mgukKW < -60)
      );

      setClassToggle(row.flEl, 'hidden', isDnf || !isFL, c, 'mFl');
      setClassToggle(row.pitEl, 'hidden', isDnf || !inPit, c, 'mPit');
      setClassToggle(row.otEl, 'hidden', isDnf || inPit || !otEligible, c, 'mOt');
      setClassToggle(row.otEl, 'is-live', otLive, c, 'mOtLive');
      setClassToggle(row.smEl, 'hidden', isDnf || inPit || !smOpen, c, 'mSm');
      setClassToggle(row.chgEl, 'hidden', !isPlayer || isDnf || inPit || !charging, c, 'mChg');

      let gapStr;
      let isLeader = false;
      let isPitText = false;
      if (isDnf) {
        gapStr = 'DNF';
      } else if (car.pitState === 'STOPPING') {
        gapStr = 'IN PIT';
        isPitText = true;
      } else if (posVal === 1) {
        gapStr = 'LEADER';
        isLeader = true;
      } else {
        const gVal = gapMode === 'GAP'
          ? car.gapToLeader
          : (Number.isFinite(car.intervalAhead) && car.intervalAhead > 0
            ? car.intervalAhead
            : (Number.isFinite(car.distAheadM) && Number.isFinite(car.speed) && car.speed > 12
              ? car.distAheadM / car.speed
              : car.gapToLeader));
        gapStr = formatGap(gVal, false);
      }
      setText(row.gapEl, gapStr, c, 'gap');
      setClassToggle(row.gapEl, 'is-leader', isLeader, c, 'gLead');
      setClassToggle(row.gapEl, 'is-pit', isPitText, c, 'gPit');
      setClassToggle(row.gapEl, 'is-dnf', isDnf, c, 'gDnf');

      const comp = getCompoundInfo(car.tyreCompound);
      setText(row.tyreEl, comp.code, c, 'tyre');
      setAttr(row.tyreEl, 'data-compound', comp.id, c, 'tyreId');

      poolIdx++;
    }

    for (let i = poolIdx; i < TIMING_ROWS_MAX; i++) {
      setClassToggle(rowPool[i].el, 'hidden', true, rowPool[i].cache, 'hide');
    }

    if (showDivAfter > 0 && showDivAfter < TIMING_ROWS_MAX) {
      if (dividerEl.nextSibling !== rowPool[showDivAfter].el) {
        towerRowsWrap.insertBefore(dividerEl, rowPool[showDivAfter].el);
      }
      setClassToggle(dividerEl, 'hidden', false, _uiCache, 'divHide');
    } else {
      setClassToggle(dividerEl, 'hidden', true, _uiCache, 'divHide');
    }
  }

  // =========================================================================
  // Results Classification Renderer (All 22 Cars)
  // =========================================================================
  function updateResultsTable(sorted, flCar, playerCar, track, raceState, regSpec) {
    const isQualiRes = raceState?.sessionMode === 'QUALI';
    const isPlayerDnf = Boolean(playerCar?.dnf);
    const winner = sorted[0];
    const lapLimit = raceState?.lapLimit ?? config.laps;
    setText(
      resSub,
      isQualiRes
        ? `QUALIFYING • ${track?.name ?? config.trackId.toUpperCase()} • ${regSpec?.label ?? ''}`
        : isPlayerDnf
          ? `RETIRED (${playerCar.dnfReason || 'DNF'}) • ${track?.name ?? config.trackId.toUpperCase()}`
          : `${track?.name ?? config.trackId.toUpperCase()} • ${lapLimit} LAPS • ${regSpec?.label ?? REG_SPECS[config.regSpecId]?.label ?? ''}`,
      _uiCache,
      'resSub'
    );
    setText(sumWinner, winner ? `${isQualiRes ? 'POLE' : 'WIN'}: ${winner.driver?.code ?? '—'} (${winner.team?.short ?? ''})` : 'WIN: —', _uiCache, 'sumWin');
    setText(sumPlayer, playerCar ? (isPlayerDnf ? `YOU: DNF (${playerCar.dnfReason || 'OUT'})` : `YOU: P${playerCar.position ?? '—'} ${playerCar.driver?.code ?? ''}`) : 'YOU: —', _uiCache, 'sumPl');
    setText(sumFL, flCar ? `FL: ${flCar.driver?.code ?? ''} ${formatLapTime(flCar.bestLapTime)}` : 'FL: —', _uiCache, 'sumFL');

    resStartGpBtn.classList.toggle('hidden', !isQualiRes);
    if (isQualiRes && playerCar) {
      setText(resStartGpBtn, `Start Grand Prix from P${playerCar.position ?? 10}`, _uiCache, 'startGpTxt');
    }

    const leaderTime = winner ? ((winner.finishTime || winner.raceTime || 0) + (winner.penaltySec || 0)) : 0;

    for (let i = 0; i < RESULTS_ROWS_MAX; i++) {
      const row = resRowPool[i];
      if (i >= sorted.length) {
        row.tr.classList.add('hidden');
        continue;
      }
      const car = sorted[i];
      const isPlayer = Boolean(car.isPlayer || car === playerCar);
      const isFL = Boolean(flCar && car === flCar);
      const isDnf = Boolean(car.dnf);
      const stripe = getTeamStripeColors(car.team);
      const comp = getCompoundInfo(car.tyreCompound);
      const totalTime = (car.finishTime || car.raceTime || 0) + (car.penaltySec || 0);

      row.tr.classList.remove('hidden');
      row.tr.classList.toggle('is-player', isPlayer);
      row.tr.classList.toggle('has-fl', isFL);

      row.tdPos.textContent = isDnf ? 'DNF' : `${car.position || i + 1}`;
      row.tdNo.textContent = `#${car.driver?.number ?? '—'}`;
      row.drvStripe.style.background = stripe.main;
      row.drvName.textContent = `${car.driver?.name ?? car.driver?.code ?? 'Driver'} (${car.team?.short ?? ''})`;
      row.tdChassis.textContent = car.team?.chassis ?? '—';
      row.tyreRing.textContent = comp.code;
      row.tyreRing.dataset.compound = comp.id;

      if (isDnf) {
        row.tdTime.textContent = car.dnfReason || 'RETIRED';
      } else if (isQualiRes) {
        row.tdTime.textContent = formatLapTime(car.qualiTime || car.bestLapTime);
      } else if (i === 0) {
        row.tdTime.textContent = formatRaceTime(totalTime);
      } else if (Number.isFinite(totalTime) && Number.isFinite(leaderTime) && totalTime > leaderTime) {
        row.tdTime.textContent = formatGap(totalTime - leaderTime, false);
      } else {
        row.tdTime.textContent = formatGap(car.gapToLeader, false);
      }

      row.tdBest.textContent = isFL ? `${formatLapTime(car.bestLapTime)} FL` : formatLapTime(car.bestLapTime);
      row.tdBest.className = isFL ? 'num is-purple' : 'num';

      const regenMJ = Number.isFinite(car.totalHarvestMJ) ? car.totalHarvestMJ : 0;
      row.tdErs.textContent = `${regenMJ.toFixed(2)} MJ`;

      const pen = Number.isFinite(car.penaltySec) ? car.penaltySec : 0;
      row.tdPen.textContent = pen > 0 ? `+${pen}s` : '—';
      row.tdPen.className = pen > 0 ? 'num is-penalty' : 'num';
    }
  }

  // =========================================================================
  // Main Update Entry (called every frame by main.js)
  // =========================================================================
  function update(gameState) {
    if (destroyed || !gameState) return;
    const tMs = nowMs();

    const raceState = gameState.raceState ?? {};
    const cars = Array.isArray(gameState.cars) ? gameState.cars : [];
    const track = gameState.track ?? null;
    const regSpec = gameState.regSpec ?? REG_SPECS[config.regSpecId];

    const phase = raceState.phase || (gameState.screen === 'MENU' ? 'MENU' : 'RACING');
    const desiredScreen = gameState.paused ? 'PAUSED'
      : (typeof gameState.screen === 'string' && gameState.screen
        ? (gameState.screen === 'LIGHTS' ? 'RACING' : gameState.screen)
        : (phase === 'MENU' ? 'MENU' : phase === 'FINISHED' ? 'FINISHED' : currentScreen === 'PAUSED' ? 'PAUSED' : 'RACING'));

    if (desiredScreen !== lastScreen && desiredScreen !== currentScreen) {
      showScreen(desiredScreen);
    }
    lastScreen = desiredScreen;

    if (currentScreen === 'MENU') return;

    let playerCar = gameState.playerCar || null;
    if (!playerCar) {
      for (let i = 0; i < cars.length; i++) {
        if (cars[i]?.isPlayer) {
          playerCar = cars[i];
          break;
        }
      }
      if (!playerCar) playerCar = cars[0] || null;
    }

    const curFlag = raceState.flag || (Array.isArray(raceState.yellowSectors) && raceState.yellowSectors.some(Boolean) ? 'YELLOW' : 'GREEN');
    const curPitState = playerCar?.pitState || 'NONE';
    const stateChanged = phase !== lastPhase || curFlag !== lastFlag || curPitState !== lastPitState;

    // Reset race edge trackers on fresh LIGHTS sequence
    if (phase === 'LIGHTS' && lastPhase !== 'LIGHTS') {
      resetRaceTracking();
    } else if (lastPhase === 'LIGHTS' && phase === 'RACING') {
      racingStartMs = tMs;
      lightsOutUntilMs = tMs + 2800;
      triggerEventBanner('LIGHTS OUT!', 'green', 2800, 90, tMs);
    } else if (phase === 'RACING' && racingStartMs < 0) {
      racingStartMs = tMs;
    }

    // Auto-open pit panel while physically stopping in pit box
    if (curPitState === 'STOPPING' && lastPitState !== 'STOPPING') {
      pitStopStartTimer = Math.max(PIT_NOMINAL_SEC, Number(playerCar?.pitTimer) || PIT_NOMINAL_SEC);
      pitDrawerOpen = true;
      pitDrawerAutoOpenedByStop = true;
      pitPanelEl.classList.remove('hidden');
    } else if (curPitState !== 'STOPPING' && lastPitState === 'STOPPING' && pitDrawerAutoOpenedByStop) {
      pitDrawerOpen = false;
      pitDrawerAutoOpenedByStop = false;
      pitPanelEl.classList.add('hidden');
    }

    if (typeof gameState.pitMenuOpen === 'boolean' && curPitState !== 'STOPPING') {
      pitDrawerOpen = gameState.pitMenuOpen;
      pitPanelEl.classList.toggle('hidden', !pitDrawerOpen);
    }

    lastPhase = phase;
    lastFlag = curFlag;
    lastPitState = curPitState;

    // Minimap update (~20 Hz)
    if (currentScreen !== 'FINISHED' && (stateChanged || tMs - lastMinimapUpdateMs >= MINIMAP_THROTTLE_MS)) {
      lastMinimapUpdateMs = tMs;
      renderMinimap(track, cars, raceState, tMs);
    }

    // DOM updates throttled (~10 Hz)
    if (!stateChanged && tMs - lastDomUpdateMs < DOM_THROTTLE_MS) {
      return;
    }
    lastDomUpdateMs = tMs;

    const sorted = sortCars(cars);
    const flCar = findFastestLapCar(sorted, raceState);

    if (currentScreen === 'FINISHED') {
      updateResultsTable(sorted, flCar, playerCar, track, raceState, regSpec);
      return;
    }

    // ---- Session & Header Strips ----
    const isQuali = raceState.sessionMode === 'QUALI';
    const isPractice = raceState.sessionMode === 'PRACTICE';
    const curLap = clamp(Math.floor(playerCar?.lap || raceState.leaderLap || sorted[0]?.lap || 1), 1, 999);
    const lapLimit = raceState.lapLimit ?? config.laps;
    const qualiBadge = playerCar?.qualiPhase === 'OUT_LAP'
      ? 'OUT LAP'
      : playerCar?.qualiPhase === 'HOT_LAP'
        ? 'HOT LAP'
        : 'QUALI';
    const lapStr = isQuali
      ? qualiBadge
      : isPractice
        ? `FP L${curLap}/${lapLimit}`
        : `LAP ${Math.min(curLap, lapLimit)}/${lapLimit}`;
    setText(towerLapLbl, lapStr, _uiCache, 'tLap');
    setText(sessionLap, lapStr, _uiCache, 'sLap');
    setText(sessionReg, regSpec?.shortLabel ?? '26E', _uiCache, 'sReg');

    const yellowLabels = collectYellowSectorLabels(raceState.yellowSectors);
    const isYellow = Boolean(yellowLabels || raceState.flag === 'YELLOW');
    if (phase === 'FINISHED' || raceState.chequeredActive) {
      setText(towerFlagBadge, 'FIN', _uiCache, 'tfTxt');
      setClassToggle(towerFlagBadge, 'is-yellow', false, _uiCache, 'tfY');
      setClassToggle(towerFlagBadge, 'is-green', false, _uiCache, 'tfG');
      setClassToggle(towerFlagBadge, 'is-red', false, _uiCache, 'tfR');
      setText(flagVal, 'FIN', _uiCache, 'sfTxt');
    } else if (phase === 'LIGHTS') {
      setText(towerFlagBadge, 'RED', _uiCache, 'tfTxt');
      setClassToggle(towerFlagBadge, 'is-yellow', false, _uiCache, 'tfY');
      setClassToggle(towerFlagBadge, 'is-green', false, _uiCache, 'tfG');
      setClassToggle(towerFlagBadge, 'is-red', true, _uiCache, 'tfR');
      setText(flagVal, 'LIGHTS', _uiCache, 'sfTxt');
    } else if (isYellow) {
      setText(towerFlagBadge, 'YEL', _uiCache, 'tfTxt');
      setClassToggle(towerFlagBadge, 'is-yellow', true, _uiCache, 'tfY');
      setClassToggle(towerFlagBadge, 'is-green', false, _uiCache, 'tfG');
      setClassToggle(towerFlagBadge, 'is-red', false, _uiCache, 'tfR');
      setText(flagVal, 'YELLOW', _uiCache, 'sfTxt');
    } else {
      setText(towerFlagBadge, 'GRN', _uiCache, 'tfTxt');
      setClassToggle(towerFlagBadge, 'is-yellow', false, _uiCache, 'tfY');
      setClassToggle(towerFlagBadge, 'is-green', true, _uiCache, 'tfG');
      setClassToggle(towerFlagBadge, 'is-red', false, _uiCache, 'tfR');
      setText(flagVal, 'GREEN', _uiCache, 'sfTxt');
    }

    const wet = clamp(Number(raceState.wetness) || 0, 0, 1);
    const wetPct = Math.round(wet * 100);
    const wetWord = wet >= 0.65 ? 'WET' : wet >= 0.22 ? 'DAMP' : 'DRY';
    setText(weatherVal, `${wetWord} ${wetPct}%`, _uiCache, 'wetVal');
    setClassToggle(weatherChip, 'is-wet', wet >= 0.22, _uiCache, 'wetCls');
    setText(mapCarsLabel, `${sorted.length || 22} CARS`, _uiCache, 'mapCars');
    // Live elevation profile sparkline (zero GC, ~10 Hz)
    if (elevCtx && track && Array.isArray(track.samples) && track.samples.length > 4 && playerCar) {
      const sp = track.samples;
      const sn = sp.length;
      if (_uiCache.elevTrackId !== track.id) {
        _uiCache.elevTrackId = track.id;
        let minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < sn; i += 4) {
          const yy = Number(sp[i].y) || 0;
          if (yy < minY) minY = yy;
          if (yy > maxY) maxY = yy;
        }
        _uiCache.elevMinY = minY;
        _uiCache.elevMaxY = Math.max(minY + 4, maxY);
      }
      const minY = _uiCache.elevMinY;
      const spanY = _uiCache.elevMaxY - minY;
      const wE = MINIMAP_W, hE = 22;
      elevCtx.clearRect(0, 0, wE, hE);
      elevCtx.beginPath();
      const step = Math.max(1, Math.floor(sn / 64));
      for (let i = 0; i < sn; i += step) {
        const px = (i / (sn - 1)) * wE;
        const py = hE - 3 - (((Number(sp[i].y) || 0) - minY) / spanY) * (hE - 6);
        if (i === 0) elevCtx.moveTo(px, py); else elevCtx.lineTo(px, py);
      }
      elevCtx.strokeStyle = 'rgba(226, 232, 240, 0.72)';
      elevCtx.lineWidth = 1.4;
      elevCtx.stroke();
      const pFrac = clamp((Number(playerCar.s) || 0) / Math.max(1, Number(track.length) || 5000), 0, 1);
      const pIdx = Math.min(sn - 1, Math.floor(pFrac * (sn - 1)));
      const pElev = Number(sp[pIdx]?.y) || 0;
      const pSlope = Math.round((Number(sp[pIdx]?.slope) || 0) * 100);
      const dx = pFrac * wE;
      const dy = hE - 3 - ((pElev - minY) / spanY) * (hE - 6);
      elevCtx.fillStyle = '#00e676';
      elevCtx.beginPath(); elevCtx.arc(dx, dy, 2.5, 0, Math.PI * 2); elevCtx.fill();
      setText(elevTxt, `ELEV ${Math.round(pElev)}m`, _uiCache, 'eTxt');
      setText(elevSlope, `${pSlope > 0 ? '▲' : pSlope < 0 ? '▼' : ''}${Math.abs(pSlope)}%`, _uiCache, 'eSlp');
    }

    const camMode = gameState.cameraMode || raceState.cameraMode || 'CHASE';
    setText(camBtn, camMode === 'TCAM' ? 'T-CAM' : camMode, _uiCache, 'camTxt');
    const showChaseHud = camMode !== 'COCKPIT' && !pitDrawerOpen;
    setClassToggle(chaseSpeedoEl, 'hidden', !showChaseHud, _uiCache, 'chHide');
    setClassToggle(chaseSpeedoEl, 'is-tcam', camMode === 'TCAM', _uiCache, 'chTcam');
    if (showChaseHud && playerCar) {
      const kph = Math.round((Number(playerCar.speed) || 0) * 3.6);
      const gearNum = Number(playerCar.gear) || 1;
      const socFrac = clamp((Number(playerCar.batteryMJ) || 0) / Math.max(0.5, Number(regSpec?.batteryCapacityMJ) || 4.0), 0, 1);
      const socPct = Math.round(socFrac * 100);
      const rpmFrac = clamp(((Number(playerCar.rpm) || 3500) - 3500) / 10000, 0, 1);
      const aeroTxt = (Number(playerCar.aeroOpen) || 0) > 0.25 ? 'DRS OPEN' : (playerCar.overtakeEligible ? 'OVT RDY' : `${playerCar.aeroMode === 'AUTO' ? 'DRS A' : 'DRS M'}`);
      setText(socDial.numEl, `${socPct}%`, _uiCache, 'chSoc');
      setText(spdDial.numEl, `${kph}`, _uiCache, 'chKmh');
      setText(chaseGearEl, `${playerCar.reversing ? 'R' : gearNum}`, _uiCache, 'chGear');
      setText(chaseMetaEl, `${playerCar.ersMode || 'BAL'} • ${aeroTxt}`, _uiCache, 'chMeta');
      const socCol = socPct > 55 ? '#a3e635' : socPct > 25 ? '#facc15' : '#ef4444';
      const rpmCol = rpmFrac > 0.85 ? '#ef4444' : rpmFrac > 0.62 ? '#f59e0b' : '#38bdf8';
      socDial.arc.setAttribute('stroke-dashoffset', `${(RING_CIRC * (1 - socFrac)).toFixed(1)}`);
      socDial.arc.setAttribute('stroke', socCol);
      spdDial.arc.setAttribute('stroke-dashoffset', `${(RING_CIRC * (1 - clamp(rpmFrac, 0.04, 1))).toFixed(1)}`);
      spdDial.arc.setAttribute('stroke', rpmCol);
      chaseMetaEl.style.color = (Number(playerCar.aeroOpen) || 0) > 0.25 ? '#f43f8e' : playerCar.overtakeEligible ? '#00e676' : '#cbd5e1';
    }

    const muted = Boolean(gameState.muted ?? gameState.isMuted ?? lastMuted);
    lastMuted = muted;
    setClassToggle(muteBtn, 'is-muted', muted, _uiCache, 'mCls');
    setText(muteBtn, muted ? 'OFF' : 'SND', _uiCache, 'mTxt');
    setClassToggle(pMuteBtn, 'active', muted, _uiCache, 'pmCls');
    setText(pMuteBtn, muted ? 'MUTED' : 'AUDIO', _uiCache, 'pmTxt');

    const msOn = Boolean(gameState.inputState?.mouseSteerEnabled ?? lastMouseSteer);
    lastMouseSteer = msOn;
    setClassToggle(msBtn, 'active', msOn, _uiCache, 'msCls');
    setClassToggle(pMsBtn, 'active', msOn, _uiCache, 'pmsCls');

    const rawAssist = gameState.assistMode ?? playerCar?.assistMode ?? config.assistMode;
    const assistKey = typeof rawAssist === 'string' && ASSIST_MODES[rawAssist.toUpperCase()]
      ? rawAssist.toUpperCase()
      : config.assistMode;
    const assistShort = ASSIST_MODES[assistKey]?.shortLabel ?? 'INT';
    setText(assistBtn, assistShort, _uiCache, 'asTxt');
    setClassToggle(assistBtn, 'active', assistKey === 'PRO', _uiCache, 'asCls');
    setText(pAssistBtn, assistShort, _uiCache, 'pasTxt');
    setClassToggle(pAssistBtn, 'active', assistKey === 'PRO', _uiCache, 'pasCls');

    const rawAero = gameState.aeroMode ?? playerCar?.aeroMode ?? config.aeroMode;
    const aeroKey = typeof rawAero === 'string' && AERO_MODES[rawAero.toUpperCase()]
      ? rawAero.toUpperCase()
      : config.aeroMode;
    const aeroLabel = aeroKey === 'AUTO' ? 'DRS A' : 'DRS M';
    setText(aeroModeBtn, aeroLabel, _uiCache, 'arTxt');
    setClassToggle(aeroModeBtn, 'active', aeroKey === 'AUTO', _uiCache, 'arCls');
    setText(pAeroBtn, aeroLabel, _uiCache, 'parTxt');
    setClassToggle(pAeroBtn, 'active', aeroKey === 'AUTO', _uiCache, 'parCls');

    // Mandatory pit stop status indicator (hidden in Practice, Quali, or declared wet races)
    const pitRequired = !isPractice && !isQuali && !raceState.wetRaceDeclared;
    setClassToggle(pitStatusChip, 'hidden', !pitRequired, _uiCache, 'mPitHide');
    if (pitRequired) {
      const mandDone = Boolean(playerCar?.mandatoryPitDone);
      setText(pitStatusVal, mandDone ? 'PIT 1/1 ✓' : 'PIT 0/1', _uiCache, 'mPitTxt');
      setClassToggle(pitStatusChip, 'is-ok', mandDone, _uiCache, 'mPitOk');
      setClassToggle(pitStatusChip, 'is-warn', !mandDone, _uiCache, 'mPitWarn');
    }

    // Live Wing Damage / PU Stress / Puncture indicator chip (hidden when car is clean)
    const wgPct = Math.round(clamp(Number(playerCar?.wingDamage) || 0, 0, 1) * 100);
    const puPct = Math.round(clamp(Number(playerCar?.engineStress) || 0, 0, 1) * 100);
    const hasPunc = Boolean(playerCar?.puncture);
    const showDmg = hasPunc || wgPct >= 8 || puPct >= 25;
    setClassToggle(damageChip, 'hidden', !showDmg, _uiCache, 'dmgHide');
    if (showDmg) {
      setText(damageLbl, hasPunc ? `FLAT ${playerCar.punctureCorner || 'TYRE'}` : `WG ${wgPct}%`, _uiCache, 'dmgLbl');
      setText(damageVal, puPct >= 25 ? `PU ${puPct}%` : (hasPunc ? 'BOX!' : (wgPct >= 25 ? 'BOX' : 'OK')), _uiCache, 'dmgVal');
      const danger = hasPunc || wgPct >= 50 || puPct >= 70;
      setClassToggle(damageChip, 'is-danger', danger, _uiCache, 'dmgDanger');
      setClassToggle(damageChip, 'is-warn', !danger, _uiCache, 'dmgWarn');
    }

    const pitArmed = Boolean(playerCar?.pitRequested || playerCar?.inPitLane || pitDrawerOpen);
    const pitSideLabel = String(track?.pitLane?.side || 'RIGHT').toUpperCase() === 'LEFT' ? 'LEFT' : 'RIGHT';
    const pitLimitKmhHud = Math.round(Number(track?.pitLane?.speedLimitKmh) || 80);
    setClassToggle(pitBtn, 'is-warn', pitArmed, _uiCache, 'pitCls');
    if (playerCar?.inPitLane && curPitState !== 'STOPPING') {
      setText(pitBtn, `PIT ${pitLimitKmhHud}`, _uiCache, 'pitTxt');
    } else if (playerCar?.pitRequested && playerCar?.nextPitCompound) {
      setText(pitBtn, `BX ${getCompoundInfo(playerCar.nextPitCompound).code} • ${pitSideLabel[0]}`, _uiCache, 'pitTxt');
    } else {
      setText(pitBtn, 'BOX', _uiCache, 'pitTxt');
    }

    if (currentScreen === 'PAUSED') {
      setText(
        pauseSub,
        `${(track?.id || config.trackId).toUpperCase()} • ${lapStr} • P${playerCar?.position ?? '—'}`,
        _uiCache,
        'pSub'
      );
    }

    // ---- Timing Tower (max 3 rows, calm 1.0s refresh unless position/phase changes) ----
    const curPlayerPos = Number(playerCar?.position) || -1;
    if (stateChanged || curPlayerPos !== lastPlayerPos || tMs - lastTowerUpdateMs >= TOWER_THROTTLE_MS) {
      lastTowerUpdateMs = tMs;
      lastPlayerPos = curPlayerPos;
      updateTimingTower(sorted, playerCar, flCar);
    }

    // ---- Race Control Event Edge Detection ----
    if (playerCar && phase === 'RACING') {
      if (playerCar.jumpStart && !lastPlayerJumpStart) {
        triggerEventBanner('JUMP START • +5s PENALTY', 'red', 4500, 95, tMs);
      }
      lastPlayerJumpStart = Boolean(playerCar.jumpStart);

      const warns = Number(playerCar.warnings) || 0;
      const penSec = Number(playerCar.penaltySec) || 0;
      if (penSec > lastPlayerPenalty) {
        triggerEventBanner(`TRACK LIMITS • +${penSec - lastPlayerPenalty}s PENALTY`, 'red', 4200, 88, tMs);
      } else if (warns > lastPlayerWarnings) {
        triggerEventBanner(`TRACK LIMITS ${warns}/3`, warns >= 2 ? 'yellow' : 'amber', 3200, 72, tMs);
      }
      lastPlayerWarnings = warns;
      lastPlayerPenalty = penSec;

      const otElig = Boolean(playerCar.overtakeEligible);
      if (otElig && !lastOvertakeEligible) {
        triggerEventBanner('OVERTAKE ENABLED', 'green', 2600, 60, tMs);
      }
      lastOvertakeEligible = otElig;

      // Weather tyre advisory (with cooldown)
      const compId = String(playerCar.tyreCompound || 'MEDIUM').toUpperCase();
      const onSlick = compId === 'SOFT' || compId === 'MEDIUM' || compId === 'HARD';
      if (tMs - lastWetAdvisoryMs > 25000) {
        if (wet >= 0.68 && compId !== 'WET') {
          lastWetAdvisoryTier = 2;
          lastWetAdvisoryMs = tMs;
          triggerEventBanner('BOX FOR FULL WETS', 'amber', 3600, 58, tMs);
        } else if (wet >= 0.28 && wet < 0.68 && onSlick && lastWetAdvisoryTier !== 1) {
          lastWetAdvisoryTier = 1;
          lastWetAdvisoryMs = tMs;
          triggerEventBanner('BOX FOR INTERS', 'yellow', 3600, 58, tMs);
        } else if (wet < 0.14 && !onSlick && lastWetAdvisoryTier !== 0) {
          lastWetAdvisoryTier = 0;
          lastWetAdvisoryMs = tMs;
          triggerEventBanner('TRACK DRYING • SLICKS', 'green', 3400, 52, tMs);
        }
      }
    }

    // Overall Fastest Lap detection
    if (flCar && Number.isFinite(flCar.bestLapTime) && flCar.bestLapTime < lastOverallBestLap - 0.005) {
      const code = flCar.driver?.code ?? 'DRV';
      const hadPrev = Number.isFinite(lastOverallBestLap);
      lastOverallBestLap = flCar.bestLapTime;
      if (hadPrev && phase === 'RACING') {
        triggerEventBanner(`FASTEST LAP • ${code} ${formatLapTimeShort(flCar.bestLapTime)}`, 'purple', 3800, 76, tMs);
      }
    }

    // ---- Top-Center Race Control Banner ----
    let showBanner = false;
    let bText = '';
    let bSev = 'yellow';
    let showLights = false;
    let lightsCount = 0;
    let lightsGo = false;

    if (phase === 'LIGHTS') {
      showBanner = true;
      showLights = true;
      lightsCount = clamp(Math.floor(Number(raceState.lightsCount) || 0), 0, 5);
      bText = lightsCount >= 5 ? '5 RED LIGHTS' : lightsCount > 0 ? `${lightsCount} RED LIGHT${lightsCount === 1 ? '' : 'S'}` : 'FORMATION LOCKED';
      bSev = 'red';
    } else if (tMs < lightsOutUntilMs) {
      showBanner = true;
      showLights = true;
      lightsGo = true;
      bText = 'LIGHTS OUT!';
      bSev = 'green';
    } else if (phase === 'FINISHED' || raceState.chequeredActive) {
      showBanner = true;
      const winCode = sorted[0]?.driver?.code ?? '';
      bText = winCode ? `CHEQUERED FLAG • ${winCode}` : 'CHEQUERED FLAG';
      bSev = 'chequered';
    } else if (eventBanner && tMs < eventBanner.expiresMs && eventBanner.priority >= 80) {
      showBanner = true;
      bText = eventBanner.text;
      bSev = eventBanner.severity;
    } else if (raceState.playerPenaltyToast) {
      const toast = raceState.playerPenaltyToast;
      const msg = typeof toast === 'string' ? toast : (toast.text || '');
      if (msg && (typeof toast.ttl !== 'number' || toast.ttl > 0)) {
        showBanner = true;
        bText = msg;
        bSev = classifyBannerSeverity(msg, toast.severity || 'red');
      }
    } else if (raceState.raceControlBanner || raceState.banner) {
      const rb = raceState.raceControlBanner || raceState.banner;
      const msg = typeof rb === 'string' ? rb : (rb.text || rb.message || '');
      if (msg) {
        showBanner = true;
        bText = msg;
        bSev = classifyBannerSeverity(msg, rb.severity || rb.color);
      }
    } else if (isYellow) {
      showBanner = true;
      bText = yellowLabels ? `YELLOW FLAG • SECTOR ${yellowLabels}` : 'YELLOW FLAG';
      bSev = 'yellow';
    } else if (eventBanner && tMs < eventBanner.expiresMs) {
      showBanner = true;
      bText = eventBanner.text;
      bSev = eventBanner.severity;
    }

    setClassToggle(bannerEl, 'hidden', !showBanner, _uiCache, 'bHide');
    if (showBanner) {
      setText(rcText, bText, _uiCache, 'bTxt');
      if (_uiCache.bSev !== bSev) {
        for (let i = 0; i < BANNER_SEVERITY_CLASSES.length; i++) {
          bannerEl.classList.remove(BANNER_SEVERITY_CLASSES[i]);
        }
        bannerEl.classList.add(bSev);
        bannerEl.dataset.severity = bSev;
        _uiCache.bSev = bSev;
      }
    }
    setClassToggle(rcLights, 'hidden', !showLights, _uiCache, 'rlHide');
    if (showLights) {
      for (let i = 0; i < 5; i++) {
        setClassToggle(rcBulbs[i], 'is-on', !lightsGo && i < lightsCount, _uiCache, `rbOn${i}`);
        setClassToggle(rcBulbs[i], 'is-go', lightsGo, _uiCache, `rbGo${i}`);
      }
    }

    // ---- Team Radio Toast ----
    let activeRadio = null;
    const rq = raceState.radioQueue;
    if (Array.isArray(rq) && rq.length > 0) {
      for (let i = rq.length - 1; i >= 0; i--) {
        const entry = rq[i];
        if (!entry) continue;
        if (typeof entry.ttl === 'number' && entry.ttl <= 0) continue;
        activeRadio = entry;
        break;
      }
    } else if (raceState.activeRadio) {
      activeRadio = raceState.activeRadio;
    }

    if (activeRadio) {
      const msgText = typeof activeRadio === 'string' ? activeRadio : (activeRadio.text || activeRadio.message || '');
      if (msgText) {
        const teamShort = playerCar?.team?.short ?? 'PIT';
        const teamAccent = playerCar?.team ? getTeamStripeColors(playerCar.team).accent : '#00d2be';
        const sev = mapRadioSeverity(activeRadio.severity);
        const accent = sev.color || teamAccent || (BROADCAST_COLORS?.f1Red ?? '#e10600');
        setClassToggle(radioEl, 'hidden', false, _uiCache, 'radHide');
        setAttr(radioEl, 'data-severity', sev.attr, _uiCache, 'radSev');
        if (_uiCache.radAcc !== accent) {
          _uiCache.radAcc = accent;
          radioEl.style.setProperty('--radio-accent', accent);
        }
        setText(radioTag, `RACE ENGINEER • ${teamShort}`, _uiCache, 'radTag');
        setText(radioMsg, `"${msgText}"`, _uiCache, 'radTxt');
      } else {
        setClassToggle(radioEl, 'hidden', true, _uiCache, 'radHide');
      }
    } else {
      setClassToggle(radioEl, 'hidden', true, _uiCache, 'radHide');
    }

    // ---- Subtle Key Legend visibility & fade (bright on LIGHTS / start, fades after 6.5s green) ----
    if (typeof gameState.hintsVisible === 'boolean' && gameState.hintsVisible !== hintsVisible) {
      hintsVisible = gameState.hintsVisible;
    }
    setClassToggle(keyLegendEl, 'hidden', !hintsVisible, _uiCache, 'klHide');
    const fadeLegend = phase === 'RACING' && racingStartMs > 0 && tMs - racingStartMs > 6500;
    setClassToggle(keyLegendEl, 'is-bright', hintsVisible && !fadeLegend, _uiCache, 'klBri');
    setClassToggle(keyLegendEl, 'is-dim', hintsVisible && fadeLegend, _uiCache, 'klDim');

    // ---- Pit Stop / Tyre Strategy Drawer ----
    if (pitDrawerOpen || curPitState === 'STOPPING') {
      const rec = getRecommendedCompound(wet);
      refreshPitTyreSelection(rec);
      const nextComp = playerCar?.nextPitCompound || selectedPitCompound;
      setText(
        pitHint,
        playerCar?.inPitLane
          ? `IN PIT LANE • LIMIT ${pitLimitKmhHud} KM/H`
          : playerCar?.pitRequested
            ? `ARMED: ${nextComp} • STAY ${pitSideLabel} FOR PIT ENTRY`
            : `REC: ${rec} (${wetPct}% WET) • ${pitSideLabel} ENTRY`,
        _uiCache,
        'pitHint'
      );
      const isStopping = curPitState === 'STOPPING';
      setClassToggle(pitProgressWrap, 'hidden', !isStopping, _uiCache, 'pitProgHide');
      if (isStopping) {
        const rem = clamp(Number(playerCar?.pitTimer) || 0, 0, pitStopStartTimer);
        const pct = clamp((1 - rem / Math.max(0.2, pitStopStartTimer)) * 100, 0, 100);
        setStyleProp(pitProgFill, 'width', `${pct.toFixed(1)}%`, _uiCache, 'pitFillW');
        setText(pitProgSec, `${rem.toFixed(1)}s`, _uiCache, 'pitSec');
        setText(
          pitProgLbl,
          pct > 82 ? 'GREEN LIGHT • RELEASE!' : pct > 35 ? 'FITTING TYRES • JACKS' : 'STATIONARY • WHEEL GUN',
          _uiCache,
          'pitLbl'
        );
      }
    }
  }

  // =========================================================================
  // Config API & Cleanup
  // =========================================================================
  function setConfig(cfg) {
    config = normalizeConfig(cfg, config);
    selectedPitCompound = config.tyreCompound;
    refreshPitTyreSelection();
    refreshMenuUI();
    lastDomUpdateMs = -1e9;
    return clonePublicConfig(config);
  }

  function getConfig() {
    return clonePublicConfig(config);
  }

  function setHintsVisible(visible) {
    hintsVisible = Boolean(visible);
    keyLegendEl.classList.toggle('hidden', !hintsVisible);
    if (hintsVisible) {
      keyLegendEl.classList.add('is-bright');
      keyLegendEl.classList.remove('is-dim');
    }
    _uiCache.klHide = !hintsVisible;
    lastDomUpdateMs = -1e9;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (let i = 0; i < _listeners.length; i++) {
      const item = _listeners[i];
      item.el.removeEventListener(item.evt, item.fn, item.opts);
    }
    _listeners.length = 0;
    if (raceHudEl.parentNode) raceHudEl.parentNode.removeChild(raceHudEl);
    if (menuBackdrop.parentNode) menuBackdrop.parentNode.removeChild(menuBackdrop);
    if (pauseBackdrop.parentNode) pauseBackdrop.parentNode.removeChild(pauseBackdrop);
    if (resultsBackdrop.parentNode) resultsBackdrop.parentNode.removeChild(resultsBackdrop);
    releaseMicroStyles();
  }

  function isPitOpen() {
    return Boolean(pitDrawerOpen);
  }
  function closePit() {
    pitDrawerOpen = false;
    pitDrawerAutoOpenedByStop = false;
    pitPanelEl.classList.add('hidden');
    lastDomUpdateMs = -1e9;
  }
  function confirmPit() {
    const fn = cb.onRequestPit || cb.onPitRequest;
    if (typeof fn === 'function') fn(selectedPitCompound);
    pitDrawerOpen = false;
    pitDrawerAutoOpenedByStop = false;
    pitPanelEl.classList.add('hidden');
    lastDomUpdateMs = -1e9;
  }

  showScreen('MENU');

  return {
    update,
    showScreen,
    setHintsVisible,
    setConfig,
    getConfig,
    isPitOpen,
    closePit,
    confirmPit,
    destroy,
  };
}
