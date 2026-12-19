/**
 * FIA 2026-2027 Formula 1 Simulation — Shared Constants & Official 2026 Grid Data
 * Zero external dependencies. Safe for both browser ES modules and Node.js.
 *
 * Grid, chassis names, PU suppliers, driver numbers, real car traits, calendar rounds,
 * and broadcast styling calibrated against the concluded 2026 FIA F1 Championship
 * and 2027 Technical Regulations.
 */

export const REG_SPECS = {
  EARLY_2026: {
    id: 'EARLY_2026',
    label: '2026 Launch Spec',
    shortLabel: '26E',
    description: '50/50 ICE/MGU-K split, 8.5 MJ/lap harvest cap, 300ms active aero',
    iceMaxKW: 400,
    mgukMaxDeployKW: 350,
    mgukNormalZoneKW: 350,
    mgukMaxRegenKW: 350,
    superClipMaxKW: 250,
    batteryCapacityMJ: 4.0,
    maxHarvestPerLapMJ: 8.5,
    overtakeExtraHarvestMJ: 0.5,
    boostRaceExtraKW: 200,
    normalTaperStartKmh: 290,
    normalTaperEndKmh: 345,
    overtakeTaperStartKmh: 337,
    overtakeTaperEndKmh: 355,
    aeroTransitionSec: 0.30,
    minWeightKg: 768,
    baseDownforceScale: 1.00,
    baseDragScale: 1.00,
    raceDistanceScale: 1.00,
  },
  MIAMI_2026: {
    id: 'MIAMI_2026',
    label: '2026 Miami+ Spec',
    shortLabel: '26M',
    description: '7.0 MJ/lap cap, 350 kW super-clip, +150 kW race boost delta, 350/250 zones',
    iceMaxKW: 400,
    mgukMaxDeployKW: 350,
    mgukNormalZoneKW: 250,
    mgukMaxRegenKW: 350,
    superClipMaxKW: 350,
    batteryCapacityMJ: 4.0,
    maxHarvestPerLapMJ: 7.0,
    overtakeExtraHarvestMJ: 0.5,
    boostRaceExtraKW: 150,
    normalTaperStartKmh: 290,
    normalTaperEndKmh: 345,
    overtakeTaperStartKmh: 337,
    overtakeTaperEndKmh: 355,
    aeroTransitionSec: 0.30,
    minWeightKg: 768,
    baseDownforceScale: 0.99,
    baseDragScale: 0.98,
    raceDistanceScale: 1.00,
  },
  SPEC_2027: {
    id: 'SPEC_2027',
    label: '2027 Evo Spec',
    shortLabel: '27',
    description: '58/42 ICE/MGU-K split, higher peak regen, trimmed floor/wing, 400ms active aero',
    iceMaxKW: 435,
    mgukMaxDeployKW: 315,
    mgukNormalZoneKW: 245,
    mgukMaxRegenKW: 380,
    superClipMaxKW: 375,
    batteryCapacityMJ: 4.2,
    maxHarvestPerLapMJ: 7.5,
    overtakeExtraHarvestMJ: 0.5,
    boostRaceExtraKW: 145,
    normalTaperStartKmh: 295,
    normalTaperEndKmh: 348,
    overtakeTaperStartKmh: 339,
    overtakeTaperEndKmh: 358,
    aeroTransitionSec: 0.40,
    minWeightKg: 768,
    baseDownforceScale: 0.94,
    baseDragScale: 0.95,
    raceDistanceScale: 0.95,
  },
};

export const CAR_CONSTANTS = {
  wheelbaseM: 3.40,          // FIA 2026 max wheelbase (down from 3.60m)
  widthM: 1.90,              // FIA 2026 max width (down from 2.00m)
  lengthM: 5.45,
  cgHeightM: 0.31,
  frontWeightDist: 0.46,     // 46% front / 54% rear static
  trackFrontM: 1.56,
  trackRearM: 1.52,
  wheelRadiusFrontM: 0.352,  // 18-inch rim, 15mm smaller OD than 2025
  wheelRadiusRearM: 0.355,   // 18-inch rim, 10mm smaller OD than 2025
  tyreWidthFrontMm: 280,     // 25mm narrower than 2025
  tyreWidthRearMm: 375,      // 30mm narrower than 2025
  airDensity: 1.225,
  gravity: 9.81,
  frontalAreaM2: 1.48,
  maxFuelKg: 76,             // 100% sustainable fuel tank (covers full 305 km GP)
  fuelBurnPerKmKg: 0.24,     // ~1.4 kg per 5.8 km lap
  minBrakeBias: 0.50,
  maxBrakeBias: 0.65,
  defaultBrakeBias: 0.565,
  minDiffLock: 0.25,
  maxDiffLock: 0.90,
  defaultDiffLock: 0.60,
  minEngineBrake: 1,         // 1 = loose free-rolling entry, 5 = strong rear locking bite
  maxEngineBrake: 5,
  defaultEngineBrake: 3,
  pitSpeedLimitMs: 80 / 3.6, // 80 km/h (22.22 m/s)
  maxSteerAngleRad: 0.33,    // ~19 deg front lock
  straightLineStableRad: 0.04, // deadband/stability damping threshold near straight-ahead
  steerWheelMaxDeg: 118,     // legacy cockpit steering rotation clamp
  wheelMaxVisualDeg: 180,    // full lock-to-lock 360° visual steering wheel rotation
  gearRatios: [0, 3.05, 2.38, 1.92, 1.58, 1.33, 1.15, 1.01, 0.90], // N, 1..8 (ALL AUTO)
  finalDrive: 4.95,          // tuned so 345 km/h sits at ~11,500 RPM peak power plateau!
  iceMaxRpm: 15000,
  iceShiftRpm: 12450,        // FIA fuel-flow optimal shift ~12.4k rpm
  iceIdleRpm: 4200,
  rollingResistCoeff: 0.015,
  drsHardBrakeCloseThreshold: 0.35, // Only heavy braking (or manual close / zone exit) closes DRS/Aero
};

// Unified cross-module wetness thresholds (dry / inter / wet / aero safety)
export const WET_THRESHOLDS = {
  interOn: 0.18,
  wetRaceDeclared: 0.20,
  interOpt: 0.26,
  wetDeployCap: 0.35,
  wetOpt: 0.60,
  aeroWetLockout: 0.68,
};

// Unified realistic surface grip & rolling drag (kerbs barely slow; grass slips; gravel bogs!)
export const SURFACE_PHYSICS = {
  ASPHALT: { grip: 1.00, rrMult: 1.00, wearMult: 1.00, heatMult: 1.00 },
  PIT:     { grip: 0.94, rrMult: 1.05, wearMult: 0.92, heatMult: 0.85 },
  KERB:    { grip: 0.91, rrMult: 1.12, wearMult: 1.15, heatMult: 1.08 },
  RUNOFF:  { grip: 0.84, rrMult: 1.18, wearMult: 1.25, heatMult: 1.05 },
  GRASS:   { grip: 0.44, rrMult: 3.20, wearMult: 0.85, heatMult: 0.72 },
  GRAVEL:  { grip: 0.28, rrMult: 5.80, wearMult: 2.80, heatMult: 1.05 },
};

// 3 Weekend Session Modes
export const SESSION_MODES = {
  PRACTICE: { id: 'PRACTICE', label: 'Practice', shortLabel: 'FP', description: 'Free run • Test ERS, tyres & setups • No mandatory pit penalty' },
  QUALI:    { id: 'QUALI',    label: 'Qualifying', shortLabel: 'Q',  description: 'Out-Lap → Hotlap • Sets starting grid for the Race' },
  RACE:     { id: 'RACE',     label: 'Grand Prix', shortLabel: 'GP', description: '22-car 5-light start • Mandatory 2-compound pit stop' },
};
export const SESSION_MODE_ORDER = ['PRACTICE', 'QUALI', 'RACE'];

// Graphics Optimization Presets (keeps cockpit, cars, kerbs, gravel & pit box sharp!)
export const QUALITY_PRESETS = {
  LITE:     { id: 'LITE',     label: 'Lite',     dprCap: 1.0,  maxDrawDistM: 760,  crowdDetail: false, particleScale: 0.45 },
  BALANCED: { id: 'BALANCED', label: 'Balanced', dprCap: 1.5,  maxDrawDistM: 980,  crowdDetail: true,  particleScale: 0.80 },
  HIGH:     { id: 'HIGH',     label: 'High',     dprCap: 1.75, maxDrawDistM: 1150, crowdDetail: true,  particleScale: 1.00 },
};
export const QUALITY_ORDER = ['LITE', 'BALANCED', 'HIGH'];

// 3-Mode ABS & Traction Control (Auto default = INTERMEDIATE)
export const ASSIST_MODES = {
  NOOB: {
    id: 'NOOB',
    label: 'Noob',
    shortLabel: 'NOOB',
    description: 'High ABS & TC — resists lockups and spin-outs',
    absStrength: 0.94,
    tcStrength: 0.94,
    spinAssist: 0.85,
    maxLockupSlip: 0.12,
    maxWheelspinRatio: 0.12,
  },
  INTERMEDIATE: {
    id: 'INTERMEDIATE',
    label: 'Intermediate',
    shortLabel: 'INT',
    description: 'Balanced ABS & TC — catchable slides, mild lockups (Default)',
    absStrength: 0.72,
    tcStrength: 0.72,
    spinAssist: 0.45,
    maxLockupSlip: 0.19,
    maxWheelspinRatio: 0.19,
  },
  PRO: {
    id: 'PRO',
    label: 'Pro (OFF)',
    shortLabel: 'PRO',
    description: 'ABS OFF, TC OFF — real F1 lockups, flat-spots & snap spin-outs',
    absStrength: 0.0,
    tcStrength: 0.0,
    spinAssist: 0.0,
    maxLockupSlip: 1.0,
    maxWheelspinRatio: 1.0,
  },
};
export const ASSIST_MODE_ORDER = ['NOOB', 'INTERMEDIATE', 'PRO'];

// DRS / Active Aero mode
export const AERO_MODES = {
  MANUAL: { id: 'MANUAL', label: 'Manual', shortLabel: 'MAN', description: 'Open/close manually; stays open until manual close, hard braking, or zone end' },
  AUTO: { id: 'AUTO', label: 'Auto', shortLabel: 'AUTO', description: 'Opens automatically in Straight Mode zones; closes on hard braking or zone end' },
};
export const AERO_MODE_ORDER = ['MANUAL', 'AUTO'];

// Separate MGU-K Deploy Mode (paired with ERS recharge map!)
export const DEPLOY_MODES = {
  LOW: { id: 'LOW', label: 'LOW', powerFrac: 0.45, taperOffsetKmh: -18, color: '#22c55e' },
  MED: { id: 'MED', label: 'MED', powerFrac: 0.72, taperOffsetKmh: -6, color: '#38bdf8' },
  HIGH: { id: 'HIGH', label: 'HIGH', powerFrac: 0.92, taperOffsetKmh: 0, color: '#f59e0b' },
  HOTLAP: { id: 'HOTLAP', label: 'HOT', powerFrac: 1.00, taperOffsetKmh: 8, color: '#ef4444' },
};
export const DEPLOY_MODE_ORDER = ['LOW', 'MED', 'HIGH', 'HOTLAP'];

export const ERS_MODES = {
  CHRG: {
    id: 'CHRG',
    label: 'CHRG',
    color: '#22c55e',
    deployScale: 0.35,
    harvestAggression: 1.0,
    superClipFactor: 1.0,
  },
  BAL: {
    id: 'BAL',
    label: 'BAL',
    color: '#38bdf8',
    deployScale: 0.78,
    harvestAggression: 0.72,
    superClipFactor: 0.65,
  },
  QUAL: {
    id: 'QUAL',
    label: 'QUAL',
    color: '#f59e0b',
    deployScale: 1.00,
    harvestAggression: 0.42,
    superClipFactor: 0.30,
  },
  OVTK: {
    id: 'OVTK',
    label: 'OVTK',
    color: '#ef4444',
    deployScale: 1.00,
    harvestAggression: 0.30,
    superClipFactor: 0.15,
  },
};
export const ERS_MODE_ORDER = ['CHRG', 'BAL', 'QUAL', 'OVTK'];

// 2026 F1 TV Broadcast Accent Palette
export const BROADCAST_COLORS = {
  f1Red: '#e10600',
  panelDark: 'rgba(17, 17, 22, 0.88)',
  panelSolid: '#111116',
  rowAlt: 'rgba(26, 26, 33, 0.86)',
  divider: 'rgba(255, 255, 255, 0.10)',
  sectorPurple: '#b832ff',
  sectorGreen: '#00d24b',
  sectorYellow: '#ffd600',
  straightPink: '#f43f8e',
  overtakeGreen: '#00e676',
  cautionYellow: '#ffd600',
};

export const TYRE_COMPOUNDS = {
  SOFT: {
    id: 'SOFT',
    code: 'S',
    pirelliName: 'C5 Soft',
    color: '#ef4444',
    ringColor: '#ff2b2b',
    peakGrip: 1.48,
    optTempMin: 88,
    optTempMax: 108,
    startTemp: 86,
    heatRate: 1.32,
    coolRate: 1.00,
    wearRatePerKm: 0.020,   // ~55% across 5 laps on a 5.5 km circuit -> natural L2-L3 pit window
    cliffWear: 0.64,
    wetEfficiency: 0.18,
    stiffness: 1.18,
    rollingMult: 1.02,
    recommendedWeather: 'dry',
  },
  MEDIUM: {
    id: 'MEDIUM',
    code: 'M',
    pirelliName: 'C3 Medium',
    color: '#facc15',
    ringColor: '#ffd400',
    peakGrip: 1.39,
    optTempMin: 92,
    optTempMax: 114,
    startTemp: 88,
    heatRate: 1.02,
    coolRate: 0.96,
    wearRatePerKm: 0.0115,  // ~32-42% across 5 laps -> strategic 1-stop race tyre
    cliffWear: 0.72,
    wetEfficiency: 0.20,
    stiffness: 1.06,
    rollingMult: 1.00,
    recommendedWeather: 'dry',
  },
  HARD: {
    id: 'HARD',
    code: 'H',
    pirelliName: 'C1 Hard',
    color: '#f8fafc',
    ringColor: '#f1f5f9',
    peakGrip: 1.31,
    optTempMin: 98,
    optTempMax: 122,
    startTemp: 86,
    heatRate: 0.80,
    coolRate: 0.92,
    wearRatePerKm: 0.0085,
    cliffWear: 0.78,
    wetEfficiency: 0.22,
    stiffness: 0.96,
    rollingMult: 0.99,
    recommendedWeather: 'dry',
  },
  INTER: {
    id: 'INTER',
    code: 'I',
    pirelliName: 'Cinturato Inter',
    color: '#22c55e',
    ringColor: '#1ad65d',
    peakGrip: 1.22,
    optTempMin: 68,
    optTempMax: 92,
    startTemp: 76,
    heatRate: 1.48,
    coolRate: 1.08,
    wearRatePerKm: 0.0185,
    cliffWear: 0.68,
    wetEfficiency: 0.86,
    dryOverheatMult: 1.9,
    stiffness: 0.86,
    rollingMult: 1.04,
    recommendedWeather: 'damp',
  },
  WET: {
    id: 'WET',
    code: 'W',
    pirelliName: 'Cinturato Wet',
    color: '#3b82f6',
    ringColor: '#258bff',
    peakGrip: 1.13,
    optTempMin: 55,
    optTempMax: 80,
    startTemp: 62,
    heatRate: 1.75,
    coolRate: 1.15,
    wearRatePerKm: 0.024,
    cliffWear: 0.65,
    wetEfficiency: 1.00,
    dryOverheatMult: 2.8,
    stiffness: 0.76,
    rollingMult: 1.08,
    recommendedWeather: 'wet',
  },
};
export const TYRE_ORDER = ['SOFT', 'MEDIUM', 'HARD', 'INTER', 'WET'];

// Official 2026 FIA Formula One World Championship — All 11 Constructors, Real Chassis,
// 5 PU Suppliers, Real On-Track Strengths/Weaknesses (`traits`), 22 Drivers & Numbers
export const TEAMS_2026 = [
  {
    id: 'mercedes',
    name: 'Mercedes-AMG Petronas',
    short: 'MER',
    chassis: 'F1 W17',
    powerUnit: 'Mercedes',
    base: 'Brackley, GBR',
    points2026: 736,
    primary: '#c7d0d6',
    secondary: '#0b0f13',
    accent: '#00d2be',
    wing: '#0b0f13',
    helmet: '#22d3ee',
    liveryPattern: 'silver_chevron',
    basePace: 1.008,
    puEfficiency: 1.018,
    aeroEff: 1.009,
    traits: {
      iceMult: 1.022,
      harvestEff: 1.03,
      clipLossMult: 1.06,      // heavier clip loss on long straights vs RB22
      launchMult: 0.92,        // W17's real early-2026 race start weakness!
      downforceMult: 1.02,
      dragMult: 0.975,         // benchmark aero efficiency (~337 km/h)
      tyreWearMult: 1.09,      // rear tyre deg in high heat
      weightPenaltyKg: 0,
      brakeStability: 1.01,
      summary: 'Benchmark PU & aero efficiency • Weak launches • Higher rear deg',
    },
    drivers: [
      { code: 'ANT', name: 'Kimi Antonelli', number: 12, nat: 'ITA', pts2026: 442, skill: 1.010, aggression: 0.78, ersIQ: 0.94, consistency: 0.96, helmetColor: '#0ea5e9' },
      { code: 'RUS', name: 'George Russell', number: 63, nat: 'GBR', pts2026: 294, skill: 1.004, aggression: 0.74, ersIQ: 0.96, consistency: 0.96, helmetColor: '#22d3ee' },
    ],
  },
  {
    id: 'ferrari',
    name: 'Scuderia Ferrari HP',
    short: 'FER',
    chassis: 'SF-26',
    powerUnit: 'Ferrari',
    base: 'Maranello, ITA',
    points2026: 545,
    primary: '#dc0000',
    secondary: '#f4f5f7',
    accent: '#ffe01b',
    wing: '#141518',
    helmet: '#facc15',
    liveryPattern: 'stripe_mono',
    basePace: 1.004,
    puEfficiency: 1.011,
    aeroEff: 1.003,
    traits: {
      iceMult: 1.014,
      harvestEff: 1.01,
      clipLossMult: 1.00,
      launchMult: 1.12,        // SF-26 rocket starts off the grid!
      downforceMult: 1.025,
      dragMult: 1.00,
      tyreWearMult: 0.90,      // best sustained long-run tyre life
      weightPenaltyKg: 0,
      brakeStability: 0.96,    // lighter engine-brake feel into heavy stops
      summary: 'Rocket launches • Best long-run tyre life • Light engine braking',
    },
    drivers: [
      { code: 'HAM', name: 'Lewis Hamilton', number: 44, nat: 'GBR', pts2026: 283, skill: 1.003, aggression: 0.79, ersIQ: 0.96, consistency: 0.95, helmetColor: '#facc15' },
      { code: 'LEC', name: 'Charles Leclerc', number: 16, nat: 'MON', pts2026: 262, skill: 1.004, aggression: 0.84, ersIQ: 0.91, consistency: 0.93, helmetColor: '#ef4444' },
    ],
  },
  {
    id: 'redbull',
    name: 'Oracle Red Bull Racing',
    short: 'RBR',
    chassis: 'RB22',
    powerUnit: 'Red Bull Ford',
    base: 'Milton Keynes, GBR',
    points2026: 471,
    primary: '#1d3a78',
    secondary: '#dc2626',
    accent: '#fcd34d',
    wing: '#0f172a',
    helmet: '#fbbf24',
    liveryPattern: 'racing_bull',
    basePace: 1.002,
    puEfficiency: 1.004,
    aeroEff: 1.012,
    traits: {
      iceMult: 0.996,
      harvestEff: 1.045,
      clipLossMult: 0.78,      // lowest super-clip speed loss (-22 km/h vs -28!)
      launchMult: 1.02,
      downforceMult: 1.015,
      dragMult: 1.018,         // slightly draggier speed traps
      tyreWearMult: 1.06,
      weightPenaltyKg: 5,      // slightly heavier early chassis
      brakeStability: 1.02,
      summary: 'Best super-clip calibration • Sharp balance • Slightly heavier/draggy',
    },
    drivers: [
      { code: 'VER', name: 'Max Verstappen', number: 3, nat: 'NED', pts2026: 341, skill: 1.012, aggression: 0.91, ersIQ: 0.97, consistency: 0.97, helmetColor: '#f97316' },
      { code: 'HAD', name: 'Isack Hadjar', number: 6, nat: 'FRA', pts2026: 130, skill: 0.990, aggression: 0.81, ersIQ: 0.84, consistency: 0.89, helmetColor: '#e2e8f0' },
    ],
  },
  {
    id: 'mclaren',
    name: 'McLaren Mastercard F1',
    short: 'MCL',
    chassis: 'MCL40',
    powerUnit: 'Mercedes',
    base: 'Woking, GBR',
    points2026: 484,
    primary: '#ff8000',
    secondary: '#141416',
    accent: '#47c7fc',
    wing: '#141416',
    helmet: '#bef264',
    liveryPattern: 'papaya_wedge',
    basePace: 1.002,
    puEfficiency: 1.009,
    aeroEff: 1.009,
    traits: {
      iceMult: 1.015,
      harvestEff: 1.00,
      clipLossMult: 1.05,
      launchMult: 0.98,
      downforceMult: 1.00,
      dragMult: 0.955,         // highest 2026 speed traps (~338 km/h!)
      tyreWearMult: 1.08,      // lost 2025 rear-tyre dominance
      weightPenaltyKg: 0,
      brakeStability: 1.00,
      summary: 'Top speed trap leader (338 km/h) • Sweeper balance • Higher deg',
    },
    drivers: [
      { code: 'NOR', name: 'Lando Norris', number: 1, nat: 'GBR', pts2026: 284, skill: 1.004, aggression: 0.78, ersIQ: 0.92, consistency: 0.94, helmetColor: '#a3e635' },
      { code: 'PIA', name: 'Oscar Piastri', number: 81, nat: 'AUS', pts2026: 200, skill: 0.999, aggression: 0.75, ersIQ: 0.93, consistency: 0.95, helmetColor: '#38bdf8' },
    ],
  },
  {
    id: 'racingbulls',
    name: 'Visa Cash App Racing Bulls',
    short: 'VCB',
    chassis: 'VCARB 03',
    powerUnit: 'Red Bull Ford',
    base: 'Faenza, ITA',
    points2026: 129,
    primary: '#f1f5f9',
    secondary: '#1d4ed8',
    accent: '#e11d48',
    wing: '#111827',
    helmet: '#f8fafc',
    liveryPattern: 'white_cobalt',
    basePace: 0.991,
    puEfficiency: 0.999,
    aeroEff: 0.994,
    traits: {
      iceMult: 0.992,
      harvestEff: 1.02,
      clipLossMult: 0.88,
      launchMult: 1.00,
      downforceMult: 0.985,
      dragMult: 0.995,
      tyreWearMult: 0.96,      // strong on Medium compound!
      weightPenaltyKg: 3,
      brakeStability: 1.00,
      summary: 'Midfield surprise • Agile chassis • Loves Medium tyre',
    },
    drivers: [
      { code: 'LAW', name: 'Liam Lawson', number: 30, nat: 'NZL', pts2026: 91, skill: 0.992, aggression: 0.82, ersIQ: 0.86, consistency: 0.90, helmetColor: '#f43f5e' },
      { code: 'LIN', name: 'Arvid Lindblad', number: 41, nat: 'GBR', pts2026: 38, skill: 0.985, aggression: 0.82, ersIQ: 0.81, consistency: 0.87, helmetColor: '#60a5fa' },
    ],
  },
  {
    id: 'alpine',
    name: 'BWT Alpine F1 Team',
    short: 'ALP',
    chassis: 'A526',
    powerUnit: 'Mercedes',
    base: 'Enstone, GBR',
    points2026: 89,
    primary: '#0068d8',
    secondary: '#0f172a',
    accent: '#f472b6',
    wing: '#0f172a',
    helmet: '#f472b6',
    liveryPattern: 'alpine_pink',
    basePace: 0.989,
    puEfficiency: 1.004,
    aeroEff: 0.990,
    traits: {
      iceMult: 1.012,
      harvestEff: 0.995,
      clipLossMult: 1.04,
      launchMult: 0.95,
      downforceMult: 0.968,
      dragMult: 0.978,         // sleek Mercedes-powered straightline
      tyreWearMult: 1.02,
      weightPenaltyKg: 4,
      brakeStability: 0.99,
      summary: 'Mercedes PU straight-line boost • Slippery • Slight understeer',
    },
    drivers: [
      { code: 'GAS', name: 'Pierre Gasly', number: 10, nat: 'FRA', pts2026: 54, skill: 0.990, aggression: 0.77, ersIQ: 0.88, consistency: 0.92, helmetColor: '#38bdf8' },
      { code: 'COL', name: 'Franco Colapinto', number: 43, nat: 'ARG', pts2026: 35, skill: 0.985, aggression: 0.83, ersIQ: 0.82, consistency: 0.87, helmetColor: '#93c5fd' },
    ],
  },
  {
    id: 'haas',
    name: 'TGR Haas F1 Team',
    short: 'HAA',
    chassis: 'VF-26',
    powerUnit: 'Ferrari',
    base: 'Kannapolis, USA',
    points2026: 31,
    primary: '#e8eaed',
    secondary: '#1c1d21',
    accent: '#da291c',
    wing: '#161619',
    helmet: '#ef4444',
    liveryPattern: 'haas_split',
    basePace: 0.984,
    puEfficiency: 1.001,
    aeroEff: 0.986,
    traits: {
      iceMult: 1.006,
      harvestEff: 0.99,
      clipLossMult: 1.02,
      launchMult: 1.07,        // Ferrari launch trait!
      downforceMult: 0.962,
      dragMult: 1.005,
      tyreWearMult: 1.07,
      weightPenaltyKg: 4,
      brakeStability: 0.98,
      summary: 'Strong Ferrari launch • Solid traction • Chews soft tyres',
    },
    drivers: [
      { code: 'BEA', name: 'Oliver Bearman', number: 87, nat: 'GBR', pts2026: 24, skill: 0.987, aggression: 0.81, ersIQ: 0.83, consistency: 0.88, helmetColor: '#f87171' },
      { code: 'OCO', name: 'Esteban Ocon', number: 31, nat: 'FRA', pts2026: 7, skill: 0.984, aggression: 0.85, ersIQ: 0.86, consistency: 0.91, helmetColor: '#e5e7eb' },
    ],
  },
  {
    id: 'audi',
    name: 'Audi Revolut F1 Team',
    short: 'AUD',
    chassis: 'R26',
    powerUnit: 'Audi',
    base: 'Hinwil, SUI / Neuburg, GER',
    points2026: 29,
    primary: '#9ea6b0',
    secondary: '#111214',
    accent: '#f50537',
    wing: '#0b0b0c',
    helmet: '#f50537',
    liveryPattern: 'audi_blade',
    basePace: 0.983,
    puEfficiency: 0.994,
    aeroEff: 0.986,
    traits: {
      iceMult: 0.982,          // maturing Year-1 works PU
      harvestEff: 0.975,
      clipLossMult: 1.03,
      launchMult: 0.99,
      downforceMult: 0.970,
      dragMult: 1.002,
      tyreWearMult: 0.99,
      weightPenaltyKg: 5,
      brakeStability: 1.01,
      summary: 'Year-1 Audi works PU • Balanced chassis • Good tyre stability',
    },
    drivers: [
      { code: 'BOR', name: 'Gabriel Bortoleto', number: 5, nat: 'BRA', pts2026: 15, skill: 0.985, aggression: 0.78, ersIQ: 0.84, consistency: 0.90, helmetColor: '#22c55e' },
      { code: 'HUL', name: 'Nico Hulkenberg', number: 27, nat: 'GER', pts2026: 14, skill: 0.986, aggression: 0.74, ersIQ: 0.89, consistency: 0.93, helmetColor: '#facc15' },
    ],
  },
  {
    id: 'williams',
    name: 'Atlassian Williams Racing',
    short: 'WIL',
    chassis: 'FW48',
    powerUnit: 'Mercedes',
    base: 'Grove, GBR',
    points2026: 16,
    primary: '#1868db',
    secondary: '#041e42',
    accent: '#e2e8f0',
    wing: '#041e42',
    helmet: '#60a5fa',
    liveryPattern: 'williams_flow',
    basePace: 0.982,
    puEfficiency: 1.003,
    aeroEff: 0.984,
    traits: {
      iceMult: 1.010,
      harvestEff: 0.99,
      clipLossMult: 1.04,
      launchMult: 0.94,
      downforceMult: 0.948,
      dragMult: 0.962,         // slippery Williams Mercedes bullet
      tyreWearMult: 1.03,
      weightPenaltyKg: 10,     // overweight early-season struggle
      brakeStability: 0.95,    // brake temp sensitivity in traffic
      summary: 'Fast straight-line Merc PU • Overweight chassis • Hot brakes',
    },
    drivers: [
      { code: 'SAI', name: 'Carlos Sainz', number: 55, nat: 'ESP', pts2026: 11, skill: 0.992, aggression: 0.73, ersIQ: 0.92, consistency: 0.94, helmetColor: '#ef4444' },
      { code: 'ALB', name: 'Alexander Albon', number: 23, nat: 'THA', pts2026: 5, skill: 0.988, aggression: 0.73, ersIQ: 0.88, consistency: 0.92, helmetColor: '#93c5fd' },
    ],
  },
  {
    id: 'aston',
    name: 'Aston Martin Aramco',
    short: 'AST',
    chassis: 'AMR26',
    powerUnit: 'Honda',
    base: 'Silverstone, GBR',
    points2026: 7,
    primary: '#006f62',
    secondary: '#0c1312',
    accent: '#cedc00',
    wing: '#0b100f',
    helmet: '#a3e635',
    liveryPattern: 'aston_wing',
    basePace: 0.979,
    puEfficiency: 0.989,
    aeroEff: 0.991,
    traits: {
      iceMult: 0.935,          // Honda RA626H deficit (~6-7% down on Merc/Ferrari!)
      harvestEff: 0.955,       // heavy battery drain & vibration quirk
      clipLossMult: 1.12,
      launchMult: 0.95,
      downforceMult: 0.998,    // Newey extreme slim aero silhouette
      dragMult: 0.985,
      tyreWearMult: 1.04,
      weightPenaltyKg: 6,
      brakeStability: 0.97,
      summary: 'Newey slim aero • Honda PU deficit & heavy battery drain',
    },
    drivers: [
      { code: 'ALO', name: 'Fernando Alonso', number: 14, nat: 'ESP', pts2026: 7, skill: 0.996, aggression: 0.86, ersIQ: 0.98, consistency: 0.96, helmetColor: '#facc15' },
      { code: 'STR', name: 'Lance Stroll', number: 18, nat: 'CAN', pts2026: 0, skill: 0.975, aggression: 0.74, ersIQ: 0.79, consistency: 0.85, helmetColor: '#22c55e' },
    ],
  },
  {
    id: 'cadillac',
    name: 'Cadillac Formula 1 Team',
    short: 'CAD',
    chassis: 'MAC-26',
    powerUnit: 'Ferrari',
    base: 'Fishers, USA / Silverstone',
    points2026: 0,
    primary: '#141518',
    secondary: '#f1f5f9',
    accent: '#c9a227',
    wing: '#09090b',
    helmet: '#f8fafc',
    liveryPattern: 'cadillac_duo',
    basePace: 0.974,
    puEfficiency: 0.992,
    aeroEff: 0.979,
    traits: {
      iceMult: 1.000,          // solid Ferrari customer PU
      harvestEff: 0.97,
      clipLossMult: 1.05,
      launchMult: 1.03,
      downforceMult: 0.930,    // Year-1 expansion downforce gap
      dragMult: 1.015,
      tyreWearMult: 1.06,
      weightPenaltyKg: 11,
      brakeStability: 0.99,
      summary: 'Solid Ferrari PU • Forgiving handling • Year-1 aero/weight gap',
    },
    drivers: [
      { code: 'BOT', name: 'Valtteri Bottas', number: 77, nat: 'FIN', pts2026: 0, skill: 0.984, aggression: 0.69, ersIQ: 0.91, consistency: 0.93, helmetColor: '#38bdf8' },
      { code: 'PER', name: 'Sergio Perez', number: 11, nat: 'MEX', pts2026: 0, skill: 0.982, aggression: 0.72, ersIQ: 0.89, consistency: 0.90, helmetColor: '#22c55e' },
    ],
  },
];

// Fixed manufacturer reliability ratings (0..1, read-only tech spec — cannot be changed in UI)
const TEAM_RELIABILITY_2026 = {
  mercedes:    0.97, // Bulletproof benchmark Mercedes PU
  mclaren:     0.96, // Mercedes customer reliability
  ferrari:     0.94, // Proven Maranello PU, mild high-heat sensitivity
  alpine:      0.94, // Switched to Mercedes PU for 2026
  williams:    0.93, // Mercedes PU, minor cooling/weight packaging trade-off
  haas:        0.90, // Ferrari customer PU
  redbull:     0.89, // Year-1 Red Bull Ford works PU
  aston:       0.88, // Tightly packaged Honda RA626H
  racingbulls: 0.87, // Red Bull Ford junior chassis cooling
  cadillac:    0.86, // Year-1 expansion team (Ferrari PU)
  audi:        0.84, // Year-1 Audi works power unit
};
for (let i = 0; i < TEAMS_2026.length; i++) {
  const team = TEAMS_2026[i];
  if (team.traits) team.traits.reliability = TEAM_RELIABILITY_2026[team.id] ?? 0.90;
}

// Researched 2026 chassis cornering multipliers, kerb compliance, DHL/F1DataDesktop pit stops & strategy profiles
const TEAM_PROFILES_2026 = {
  mercedes: {
    traits: {
      cornerHighSpeed: 1.046, cornerMedSpeed: 1.048, cornerLowSpeed: 1.024,
      kerbHandling: 1.038, tractionMult: 1.015, rotationMult: 1.020, straightLineMult: 1.026,
      qualyPaceMult: 1.012, racePaceMult: 1.008,
    },
    pitStop: { pitStopMedianSec: 2.43, pitStopBestSec: 2.02, pitStopErrorChance: 0.04 },
    strategy: { bias: 'UNDERCUT', undercutAggression: 0.88, targetWearTrigger: 0.58, fakePitChance: 0.14, startLapFrac: 0.36 },
  },
  ferrari: {
    traits: {
      cornerHighSpeed: 1.018, cornerMedSpeed: 1.026, cornerLowSpeed: 1.042,
      kerbHandling: 1.016, tractionMult: 1.044, rotationMult: 1.024, straightLineMult: 0.992,
      qualyPaceMult: 1.004, racePaceMult: 1.010,
    },
    pitStop: { pitStopMedianSec: 2.58, pitStopBestSec: 2.05, pitStopErrorChance: 0.06 },
    strategy: { bias: 'OVERCUT', undercutAggression: 0.52, targetWearTrigger: 0.69, fakePitChance: 0.16, startLapFrac: 0.52 },
  },
  redbull: {
    traits: {
      cornerHighSpeed: 1.008, cornerMedSpeed: 1.022, cornerLowSpeed: 1.045,
      kerbHandling: 0.985, tractionMult: 1.022, rotationMult: 1.042, straightLineMult: 1.028,
      qualyPaceMult: 1.006, racePaceMult: 1.004,
    },
    pitStop: { pitStopMedianSec: 2.82, pitStopBestSec: 2.04, pitStopErrorChance: 0.06 },
    strategy: { bias: 'UNDERCUT', undercutAggression: 0.92, targetWearTrigger: 0.59, fakePitChance: 0.18, startLapFrac: 0.38 },
  },
  mclaren: {
    traits: {
      cornerHighSpeed: 1.040, cornerMedSpeed: 1.042, cornerLowSpeed: 1.014,
      kerbHandling: 1.048, tractionMult: 1.012, rotationMult: 1.018, straightLineMult: 1.032,
      qualyPaceMult: 1.005, racePaceMult: 1.003,
    },
    pitStop: { pitStopMedianSec: 2.95, pitStopBestSec: 2.10, pitStopErrorChance: 0.07 },
    strategy: { bias: 'UNDERCUT', undercutAggression: 0.78, targetWearTrigger: 0.60, fakePitChance: 0.12, startLapFrac: 0.40 },
  },
  racingbulls: {
    traits: {
      cornerHighSpeed: 0.998, cornerMedSpeed: 1.004, cornerLowSpeed: 1.008,
      kerbHandling: 1.006, tractionMult: 1.002, rotationMult: 1.008, straightLineMult: 0.996,
      qualyPaceMult: 1.000, racePaceMult: 1.002,
    },
    pitStop: { pitStopMedianSec: 2.66, pitStopBestSec: 1.91, pitStopErrorChance: 0.07 },
    strategy: { bias: 'BALANCED', undercutAggression: 0.72, targetWearTrigger: 0.64, fakePitChance: 0.10, startLapFrac: 0.46 },
  },
  alpine: {
    traits: {
      cornerHighSpeed: 1.002, cornerMedSpeed: 0.996, cornerLowSpeed: 0.984,
      kerbHandling: 0.986, tractionMult: 0.988, rotationMult: 0.985, straightLineMult: 1.014,
      qualyPaceMult: 1.009, racePaceMult: 0.996,
    },
    pitStop: { pitStopMedianSec: 3.00, pitStopBestSec: 2.24, pitStopErrorChance: 0.09 },
    strategy: { bias: 'BALANCED', undercutAggression: 0.62, targetWearTrigger: 0.62, fakePitChance: 0.09, startLapFrac: 0.44 },
  },
  haas: {
    traits: {
      cornerHighSpeed: 0.982, cornerMedSpeed: 0.988, cornerLowSpeed: 0.994,
      kerbHandling: 0.984, tractionMult: 1.010, rotationMult: 0.990, straightLineMult: 0.998,
      qualyPaceMult: 0.994, racePaceMult: 1.011,
    },
    pitStop: { pitStopMedianSec: 3.54, pitStopBestSec: 2.48, pitStopErrorChance: 0.12 },
    strategy: { bias: 'OVERCUT', undercutAggression: 0.44, targetWearTrigger: 0.68, fakePitChance: 0.07, startLapFrac: 0.54 },
  },
  audi: {
    traits: {
      cornerHighSpeed: 0.978, cornerMedSpeed: 0.982, cornerLowSpeed: 0.984,
      kerbHandling: 0.982, tractionMult: 0.984, rotationMult: 0.982, straightLineMult: 0.978,
      qualyPaceMult: 0.992, racePaceMult: 0.996,
    },
    pitStop: { pitStopMedianSec: 2.74, pitStopBestSec: 2.15, pitStopErrorChance: 0.08 },
    strategy: { bias: 'BALANCED', undercutAggression: 0.66, targetWearTrigger: 0.66, fakePitChance: 0.08, startLapFrac: 0.48 },
  },
  williams: {
    traits: {
      cornerHighSpeed: 0.968, cornerMedSpeed: 0.972, cornerLowSpeed: 0.964,
      kerbHandling: 0.972, tractionMult: 0.974, rotationMult: 0.968, straightLineMult: 1.020,
      qualyPaceMult: 0.995, racePaceMult: 0.990,
    },
    pitStop: { pitStopMedianSec: 3.30, pitStopBestSec: 2.38, pitStopErrorChance: 0.11 },
    strategy: { bias: 'OVERCUT', undercutAggression: 0.42, targetWearTrigger: 0.67, fakePitChance: 0.06, startLapFrac: 0.55 },
  },
  aston: {
    traits: {
      cornerHighSpeed: 0.988, cornerMedSpeed: 0.984, cornerLowSpeed: 0.974,
      kerbHandling: 0.978, tractionMult: 0.968, rotationMult: 0.980, straightLineMult: 0.952,
      qualyPaceMult: 0.991, racePaceMult: 0.990,
    },
    pitStop: { pitStopMedianSec: 3.13, pitStopBestSec: 2.31, pitStopErrorChance: 0.10 },
    strategy: { bias: 'BALANCED', undercutAggression: 0.56, targetWearTrigger: 0.63, fakePitChance: 0.11, startLapFrac: 0.47 },
  },
  cadillac: {
    traits: {
      cornerHighSpeed: 0.946, cornerMedSpeed: 0.952, cornerLowSpeed: 0.956,
      kerbHandling: 0.958, tractionMult: 0.966, rotationMult: 0.956, straightLineMult: 0.982,
      qualyPaceMult: 0.986, racePaceMult: 0.988,
    },
    pitStop: { pitStopMedianSec: 3.80, pitStopBestSec: 2.72, pitStopErrorChance: 0.14 },
    strategy: { bias: 'OVERCUT', undercutAggression: 0.35, targetWearTrigger: 0.72, fakePitChance: 0.05, startLapFrac: 0.58 },
  },
};

for (let i = 0; i < TEAMS_2026.length; i++) {
  const team = TEAMS_2026[i];
  const prof = TEAM_PROFILES_2026[team.id];
  if (!prof) continue;
  if (team.traits) {
    Object.assign(team.traits, prof.traits, prof.pitStop);
  }
  team.pitStop = {
    medianSec: prof.pitStop.pitStopMedianSec,
    bestSec: prof.pitStop.pitStopBestSec,
    errorChance: prof.pitStop.pitStopErrorChance,
    ...prof.pitStop,
  };
  team.strategy = { ...prof.strategy };
}

export const DIFFICULTY_PRESETS = {
  INTERMEDIATE: { id: 'INTERMEDIATE', label: 'Intermediate', description: 'Clean club-sim pace • Moderate defense • Forgiving braking', aiPaceMult: 0.91, racecraftIQ: 0.72, mistakeRate: 0.015 },
  PRO: { id: 'PRO', label: 'Pro', description: 'Sharp racing lines • Active ERS battles • Late braking', aiPaceMult: 0.975, racecraftIQ: 0.90, mistakeRate: 0.006 },
  F1_RACERS: { id: 'F1_RACERS', label: 'F1 Racers', description: 'Grand Prix elite • Aggressive overtaking • Optimal 2026-27 energy IQ', aiPaceMult: 1.022, racecraftIQ: 1.00, mistakeRate: 0.0018 },
};
export const DIFFICULTY_ORDER = ['INTERMEDIATE', 'PRO', 'F1_RACERS'];

export const WEATHER_PRESETS = {
  REALISTIC: { id: 'REALISTIC', label: 'Venue Climate', startWetness: 0.0, dynamic: true, useClimate: true },
  DRY:       { id: 'DRY',       label: 'Dry Clear',     startWetness: 0.0, dynamic: false },
  DAMP:      { id: 'DAMP',      label: 'Damp / Inter',  startWetness: 0.42, dynamic: false },
  WET:       { id: 'WET',       label: 'Heavy Rain',    startWetness: 0.85, dynamic: false },
  VARIABLE:  { id: 'VARIABLE',  label: 'Dynamic Storm', startWetness: 0.05, dynamic: true },
};

// Complete 23-Round Official 2026 FIA Formula One World Championship Calendar
export const TRACK_LIST = [
  { id: 'melbourne',  round: 1,  date: 'Mar 06–08', name: 'Albert Park Circuit',           city: 'Melbourne, AUS',   lengthHintKm: 5.28, corners: 14, sprint: false, pitSpeedLimitKmh: 60, style: 'R01 • Fast Parkland Opener',        climate: { rainChance: 0.25, trackTempC: 31, label: 'Mild Breeze' } },
  { id: 'shanghai',   round: 2,  date: 'Mar 13–15', name: 'Shanghai Intl Circuit',         city: 'Shanghai, CHN',    lengthHintKm: 5.45, corners: 16, sprint: true,  style: 'R02 • Sprint • Long Back Straight', climate: { rainChance: 0.34, trackTempC: 24, label: 'Cool Overcast' } },
  { id: 'suzuka',     round: 3,  date: 'Mar 27–29', name: 'Suzuka Circuit',                city: 'Suzuka, JPN',      lengthHintKm: 5.81, corners: 18, sprint: false, style: 'R03 • Esses • High Aero',           climate: { rainChance: 0.42, trackTempC: 23, label: 'Coastal Showers' } },
  { id: 'miami',      round: 4,  date: 'May 01–03', name: 'Miami Intl Autodrome',          city: 'Miami, USA',       lengthHintKm: 5.41, corners: 19, sprint: true,  style: 'R04 • Sprint • 3 SM Zones',         climate: { rainChance: 0.28, trackTempC: 44, label: 'Humid Tropical' } },
  { id: 'montreal',   round: 5,  date: 'May 22–24', name: 'Circuit Gilles-Villeneuve',     city: 'Montreal, CAN',    lengthHintKm: 4.36, corners: 14, sprint: true,  style: 'R05 • Sprint • Heavy Braking',      climate: { rainChance: 0.38, trackTempC: 28, label: 'Variable Spring' } },
  { id: 'monaco',     round: 6,  date: 'Jun 05–07', name: 'Circuit de Monaco',             city: 'Monte Carlo, MCO', lengthHintKm: 3.34, corners: 19, sprint: false, pitSpeedLimitKmh: 60, style: 'R06 • Street • No SM (OT Only)',    climate: { rainChance: 0.16, trackTempC: 35, label: 'Mediterranean' } },
  { id: 'barcelona',  round: 7,  date: 'Jun 12–14', name: 'Barcelona-Catalunya',           city: 'Barcelona, ESP',   lengthHintKm: 4.66, corners: 14, sprint: false, style: 'R07 • High-Speed Sweepers',         climate: { rainChance: 0.15, trackTempC: 42, label: 'Warm Iberian' } },
  { id: 'spielberg',  round: 8,  date: 'Jun 26–28', name: 'Red Bull Ring',                 city: 'Spielberg, AUT',   lengthHintKm: 4.32, corners: 10, sprint: false, style: 'R08 • Alpine • Short Blast',        climate: { rainChance: 0.44, trackTempC: 33, label: 'Alpine Storms' } },
  { id: 'silverstone',round: 9,  date: 'Jul 03–05', name: 'Silverstone Circuit',           city: 'Silverstone, GBR', lengthHintKm: 5.89, corners: 18, sprint: true,  style: 'R09 • Sprint • 4 SM Zones',         climate: { rainChance: 0.50, trackTempC: 27, label: 'British Summer' } },
  { id: 'spa',        round: 10, date: 'Jul 17–19', name: 'Spa-Francorchamps',             city: 'Spa, BEL',         lengthHintKm: 7.00, corners: 19, sprint: false, style: 'R10 • Ardennes • Elevation',        climate: { rainChance: 0.62, trackTempC: 24, label: 'Ardennes Rain' } },
  { id: 'budapest',   round: 11, date: 'Jul 24–26', name: 'Hungaroring',                   city: 'Budapest, HUN',    lengthHintKm: 4.38, corners: 14, sprint: false, style: 'R11 • High Downforce Twisty',       climate: { rainChance: 0.22, trackTempC: 46, label: 'Hot Summer' } },
  { id: 'zandvoort',  round: 12, date: 'Aug 21–23', name: 'Circuit Zandvoort',             city: 'Zandvoort, NED',   lengthHintKm: 4.26, corners: 14, sprint: true,  style: 'R12 • Sprint • Banked Dunes',       climate: { rainChance: 0.46, trackTempC: 25, label: 'North Sea Wind' } },
  { id: 'monza',      round: 13, date: 'Sep 04–06', name: 'Autodromo Nazionale',           city: 'Monza, ITA',       lengthHintKm: 5.79, corners: 11, sprint: false, style: 'R13 • High-Speed • Clipping',       climate: { rainChance: 0.14, trackTempC: 43, label: 'Hot Late Summer' } },
  { id: 'madrid',     round: 14, date: 'Sep 11–13', name: 'Madring IFEMA Circuit',         city: 'Madrid, ESP',      lengthHintKm: 5.47, corners: 22, sprint: false, style: 'R14 • 2026 Debut • Banked Turn',    climate: { rainChance: 0.12, trackTempC: 39, label: 'Dry Plateau' } },
  { id: 'baku',       round: 15, date: 'Sep 24–26', name: 'Baku City Circuit',             city: 'Baku, AZE',        lengthHintKm: 6.00, corners: 20, sprint: false, style: 'R15 • Street • 2.2 km Blast',       climate: { rainChance: 0.10, trackTempC: 32, label: 'Caspian Breeze' } },
  { id: 'sepang',     round: 16, date: 'Oct 02–04', name: 'Sepang Intl Circuit',           city: 'Kuala Lumpur, MYS',lengthHintKm: 5.54, corners: 15, sprint: false, style: 'R16 • Wide Flow • Monsoon',         climate: { rainChance: 0.65, trackTempC: 47, label: 'Tropical Monsoon' } },
  { id: 'singapore',  round: 17, date: 'Oct 09–11', name: 'Marina Bay Street Circuit',     city: 'Singapore, SGP',   lengthHintKm: 4.94, corners: 19, sprint: true,  style: 'R17 • Sprint • Night Street',       climate: { rainChance: 0.36, trackTempC: 36, label: 'Night Humid' } },
  { id: 'austin',     round: 18, date: 'Oct 23–25', name: 'Circuit of The Americas',       city: 'Austin, USA',      lengthHintKm: 5.51, corners: 20, sprint: false, style: 'R18 • Steep T1 • Technical',        climate: { rainChance: 0.20, trackTempC: 37, label: 'Warm Texas' } },
  { id: 'mexico',     round: 19, date: 'Oct 30–01', name: 'Hermanos Rodríguez',            city: 'Mexico City, MEX', lengthHintKm: 4.30, corners: 17, sprint: false, style: 'R19 • High Altitude • Stadium',     climate: { rainChance: 0.24, trackTempC: 34, label: 'Thin Air 2200m' } },
  { id: 'interlagos', round: 20, date: 'Nov 06–08', name: 'Autódromo José Carlos Pace',    city: 'São Paulo, BRA',   lengthHintKm: 4.31, corners: 15, sprint: false, style: 'R20 • CCW Roller-Coaster',          climate: { rainChance: 0.55, trackTempC: 30, label: 'Sudden Downpours' } },
  { id: 'lasvegas',   round: 21, date: 'Nov 19–21', name: 'Las Vegas Strip Circuit',       city: 'Las Vegas, USA',   lengthHintKm: 6.20, corners: 17, sprint: false, style: 'R21 • Cold Night • Strip Blast',    climate: { rainChance: 0.04, trackTempC: 17, label: 'Desert Night' } },
  { id: 'lusail',     round: 22, date: 'Nov 27–29', name: 'Lusail Intl Circuit',           city: 'Lusail, QAT',      lengthHintKm: 5.42, corners: 16, sprint: false, style: 'R22 • Night • High-Speed Flow',     climate: { rainChance: 0.02, trackTempC: 26, label: 'Arid Night' } },
  { id: 'abudhabi',   round: 23, date: 'Dec 04–06', name: 'Yas Marina Circuit',            city: 'Abu Dhabi, UAE',   lengthHintKm: 5.28, corners: 16, sprint: false, style: 'R23 • Twilight Finale',             climate: { rainChance: 0.02, trackTempC: 31, label: 'Arid Twilight' } },
];
