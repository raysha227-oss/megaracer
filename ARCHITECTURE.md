# F1 2026-27 Browser Simulator — Module Architecture & Contract

Zero-dependency pure ES modules under `/home/antigravity/f1-2026/src/`.
Must work identically in browser `<script type="module">` AND Node.js ESM tests (guard `window`/`document`/`AudioContext`).

## Coordinate Convention (Track-Curvilinear + 3D Camera)
- Track centerline is parameterized by arc-length `s` in `[0, track.length)`.
- Lateral offset `d` (meters): **`d < 0` is LEFT of track center**, **`d > 0` is RIGHT of track center**.
- World 2D position at `(s, d)` is `(x + nx * d, z + nz * d)` where `(dx, dz)` is unit forward tangent and `(nx, nz) = (dz, -dx)`? Wait — be consistent!
  Let's define right-hand screen/3D coords:
  - Forward along tangent: `T = (dx, 0, dz)`
  - Right perpendicular vector: `R = (dz, 0, -dx)` (Wait: if `dx=0, dz=1` (north/+z), then `R = (1, 0, 0)` (+x right)! So cross `(R, UP)` = forward! That means `heading` increasing right (clockwise looking down) is positive `yaw`!)
  - Let's double check: at `theta = 0`, `T = (sin(0), cos(0)) = (0, 1)`, `R = (cos(0), -sin(0)) = (1, 0)`. Increasing `theta` rotates `T` towards `+x` (RIGHT)!
  - Therefore: **`yawErr > 0` means car nose points RIGHT of track tangent**. **`steer > 0` means steering RIGHT**.
  - `curvature > 0` means **RIGHT-hand turn** (tangent rotates clockwise, `dtheta/ds = curvature > 0`). `curvature < 0` means **LEFT-hand turn**.
  - `elevation` `y` in meters (up is `+y`). `banking` in radians (positive = left side higher, sloping down to right).
- **Camera**: Locked strictly to driver's cockpit eye inside player car. Mouse movement NEVER changes camera look direction (`yaw`/`pitch` remain zero relative to car + subtle physics G-force bob only). Mouse controls **steering wheel angle and wheel buttons ONLY**.

## Car State Object Schema (`createCarState`)
Every car (player = index 0 or marked `isPlayer: true`, bots = 21 AI cars) shares this exact state object:
```js
{
  id, index, isPlayer,
  team, driver,              // from TEAMS_2026
  // Curvilinear Kinematics
  s, prevS, d, yawErr,       // m, m, m, rad
  vx, vy, yawRate,           // m/s (forward car frame), m/s (rightward slip car frame), rad/s
  speed,                     // m/s magnitude (= hypot(vx, vy))
  ax, ay,                    // m/s^2 longitudinal/lateral accel (G-forces)
  roll, pitch, heave,        // rad, rad, m (suspension visual attitude)
  elevation,                 // m
  steerInput, steerAngle,    // [-1..1], rad
  steerWheelDeg,             // visual cockpit wheel angle [-118..118]
  throttle, brake,           // [0..1]
  // Power Unit & 2026-27 ERS
  gear, rpm, shiftTimer,     // 1..8 (0=N), rpm, sec
  fuelKg,                    // kg
  ersMode,                   // 'CHRG' | 'BAL' | 'QUAL' | 'OVTK'
  boostActive,               // bool (Shift / Boost button)
  overtakeEligible,          // bool (<1.0s at detection line)
  overtakeActive,            // bool (currently deploying Overtake taper 337+ km/h)
  batteryMJ,                 // [0..capacity]
  lapHarvestMJ,              // harvested so far this lap
  lapDeployMJ,               // deployed so far this lap
  totalHarvestMJ,            // race total
  totalDeployMJ,             // race total
  iceKW, mgukKW,             // mgukKW > 0 deploy, < 0 regen/harvest
  turboSpool,                // [0..1]
  superClipping,             // bool (full throttle regen)
  brakingRegen,              // bool
  liftRegen,                 // bool
  isDerating,                // bool (clipping / taper reducing power)
  lowPowerStart,             // bool (start safety system)
  rearLightMode,             // 'OFF' | 'HARVEST' | 'SUPERCLIP' | 'LOW_START' | 'WET'
  // Active Aero
  aeroRequested,             // bool (driver wants Straight Mode)
  aeroOpen,                  // [0..1] (0 = Corner/Z-mode, 1 = Straight/X-mode)
  inAeroZone,                // bool
  aeroForceCloseReason,      // '' | 'BRAKE' | 'LIFT' | 'ZONE_END' | 'WET'
  slipstreamFactor,          // [0..1] (drag reduction ahead tow)
  dirtyAirFactor,            // [0..1] (front downforce loss)
  downforceN, dragN,
  // Tyres (4-corner + compound)
  tyreCompound,              // 'SOFT'|'MEDIUM'|'HARD'|'INTER'|'WET'
  tyres: {
    fl: { temp, surfTemp, wear, flatSpot, slip, lockup, load },
    fr: { temp, surfTemp, wear, flatSpot, slip, lockup, load },
    rl: { temp, surfTemp, wear, flatSpot, slip, load },
    rr: { temp, surfTemp, wear, flatSpot, slip, load },
  },
  avgTyreTemp, avgTyreWear, tyreCliff,
  brakeTempF, brakeTempR,    // °C
  brakeBias, diffLock,       // [0.50..0.65], [0.25..0.90]
  // Surface & Track Status
  surface,                   // 'ASPHALT'|'KERB'|'RUNOFF'|'GRAVEL'|'GRASS'|'PIT'
  offTrackWheels,            // 0..4
  hitWall, kerbRumble,       // bool, [0..1]
  inPitLane, pitLimiter, pitRequested, nextPitCompound,
  pitState, pitTimer,        // 'NONE'|'STOPPING'|'DONE', sec
  // Timing & FIA Sporting
  lap, maxLapReached, totalDistance,
  raceTime, lapStartTime, lastLapTime, bestLapTime,
  sectorTimes, currentSector, sectorStartTimes,
  position, gapToLeader, intervalAhead, distAheadM,
  warnings, penaltySec, blueFlag, jumpStart, finished, finishTime,
  // AI State
  ai: { targetLane, laneTimer, overtakeCooldown, pitLap, aggressionSeed, cornerBrakeBias, errorTimer, errorOffset },
  // Visual VFX
  sparkTimer, smokeLevel, sprayLevel,
}
```

## Exact Module Interfaces

### 1. `src/tracks.js`
- `buildTrack(trackId)` -> track object:
  `{ id, name, city, length, sampleSpacing, samples, activeAeroZones, overtakeDetectionS, sectors, pitLane, startGridSpacing, sunAngle, skyPreset, groundColor, kerbPrimary, kerbSecondary, scenerySeed, totalCorners }`
  Each sample in `samples`: `{ s, x, z, y, dx, dz, nx, nz, curvature, slope, banking, roadWidth, runoffLeft, runoffRight, kerbLeft, kerbRight, surfaceLeft, surfaceRight, activeAeroZone, isOvertakeZone, isPitEntry, isPitExit, isPitBox, brakingBoard, fenceLeft, fenceRight, grandstandLeft, grandstandRight, treesLeft, treesRight, isTunnel }`
  (`nx, nz` = `(dz, -dx)` unit RIGHT vector!)
- `sampleTrack(track, s)` -> interpolated sample at wrapped `s`.
- `getWorldPos(track, s, d)` -> `{ x, y, z, sample }`.
- `getGapDistance(track, sAhead, sBehind)` -> positive distance along track (m) wrapping properly across `track.length`.
- `getActiveAeroZone(track, s)` -> zone object `{ id, startS, endS, isAccelZone }` or `null`.

### 2. `src/powerunit.js`
- `initPowerUnitState(car, regSpec)` -> mutates initial PU/ERS fields cleanly.
- `cycleErsMode(car, dir = 1)` -> returns new mode string.
- `resetLapEnergy(car, regSpec)` -> called when crossing S/F line; resets `lapHarvestMJ`, `lapDeployMJ`, keeps battery SoC!
- `stepPowerUnit(car, dt, regSpec, { throttle, brake, inWet, isAccelZone, speed, brakeTorqueDemandN })`
  Returns `{ wheelForceN, engineBrakeN, regenBrakeForceN, hydraulicBrakeFraction, upshifted, downshifted, shiftPop }`.
  Updates `iceKW, mgukKW, batteryMJ, lapHarvestMJ, lapDeployMJ, totalHarvestMJ, totalDeployMJ, turboSpool, superClipping, brakingRegen, liftRegen, isDerating, overtakeActive, rearLightMode, gear, rpm`.
- `getRearLightState(car, wetness)` -> `{ mode, flashOn, color }`.

### 3. `src/tyres.js`
- `createTyreSet(compoundId)` -> `{ fl, fr, rl, rr }`.
- `fitTyreCompound(car, compoundId)` -> swaps compound cleanly.
- `computeCornerGrip(corner, compound, loadN, slipRatio, slipAngleRad, wetness, surface)` -> `{ fxN, fyN, mu, slipMag, lockup, overheated, cold }`.
- `stepTyres(car, dt, wetness, surface, vx, vy, brakeNorm, throttleNorm, distanceDeltaM)` -> updates all 4 tyre temps, surfTemps, wear, flatSpots, lockups, `avgTyreTemp`, `avgTyreWear`, `tyreCliff`.
- `getRecommendedTyre(wetness)` -> `'SOFT'|'MEDIUM'|'HARD'|'INTER'|'WET'`.

### 4. `src/aero.js`
- `stepActiveAero(car, dt, regSpec, trackSample, wetness)` -> updates `aeroOpen, aeroRequested, inAeroZone, aeroForceCloseReason, downforceN, dragN, frontDownforceN, rearDownforceN`.
- `computeTrafficAero(car, allCars, track)` -> updates `slipstreamFactor` (0..1 drag reduction) and `dirtyAirFactor` (0..1 front DF washout).
- `getAeroForces(car, regSpec, speedMs)` -> `{ dragN, downforceN, frontDF, rearDF, copFrontFrac }`.

### 5. `src/physics.js`
- `createCarState(config)` -> creates full car object matching schema above.
- `stepCarPhysics(car, dt, track, regSpec, allCars, wetness, controls)` where `controls = { throttle, brake, steer, boost, toggleAero, requestAero, shiftUp, shiftDown, pitLimiter, manualGear }`.
  Updates kinematics, weight transfer, tyres, PU, aero, track limits, surface, collisions (simple sphere/OBB separation via `resolveCarCollisions(cars, track)`).
- `resolveCarCollisions(cars, track, dt)` -> cleanly separates overlapping cars with momentum impulse & spark triggers.

### 6. `src/ai.js`
- `createAIProfile(team, driver, difficultyPreset, index)` -> profile object.
- `computeAIControls(car, allCars, track, regSpec, raceState, dt)` -> `{ throttle, brake, steer, boost, requestAero, ersMode, wantPit, pitCompound, pitLimiter }`.
  Must handle: lookahead braking, apex racing line, overtakes & defense, blue-flag yielding, active aero open/close, 2026-27 ERS regen/super-clip/boost/overtake tactics, weather/wear pit decisions, race start reaction delay!

### 7. `src/rules.js`
- `createRaceState(config, track, regSpec)` -> race controller state (`phase`: `'MENU'|'LIGHTS'|'RACING'|'FINISHED'`, `lightsCount`, `lightsTimer`, `wetness`, `weatherTarget`, `rainRate`, `flag`, `yellowSectors`, `radioQueue`, `lapLimit`, `time`, `playerPenaltyToast`, etc.).
- `startRaceLights(raceState, cars)` -> places all 22 cars staggered on starting grid behind S/F line (player starts P12 or configurable!).
- `stepRaceDirector(raceState, cars, track, regSpec, dt)` -> handles 5-light sequence, jump-starts, lap/sector crossings, Overtake Mode detection (<1.0s), track-limit warnings (3 → +5s penalty), pit-stop animation timer & compound change, weather evolution, blue/yellow/chequered flags, live race classification/gaps/intervals!
- `pushRadio(raceState, text, severity, ttl)` -> adds concise race engineer message.
- `requestPitStop(car, raceState, compoundId)` -> arms pit stop & target tyre.
- `triggerQuickPitService(car, raceState, compoundId)` -> allows pressing `P` or clicking `BOX` button when on pit straight / entering pit (or instant drive-through box service in arcade-sim convenience with realistic 2.4s pit stop animation!).

### 8. `src/input.js`
- `createInputController(canvas, cockpitHitTestFn, callbacks)` -> returns controller object with:
  - `poll(car, gameState)` -> `{ throttle, brake, steer, boost, requestAero, toggleAero, shiftUp, shiftDown, pitLimiter }`
  - `setMouseSteerEnabled(enabled)`
  - `getState()` -> `{ mouseSteerActive, mouseSteerEnabled, mouseXNorm, hoveredControl, activeControl }`
  - `destroy()`
  **CRITICAL**: Moving the mouse NEVER pans or rotates camera! It ONLY steers the wheel (smoothly centered, deadzone, yields to A/D keyboard) and hovers/clicks cockpit steering wheel controls!

### 9. `src/renderer3d.js`
- `createRenderer3D(canvas)` -> `{ render(ctx, width, height, cameraCar, cars, track, raceState, regSpec, dt) }`
  Renders sky, distant hills, rain/sun lighting, 3D perspective ribbon track (curbs, rubber racing line, wet sheen, active aero chevrons, braking boards, grandstands, trees, tunnel, start gantry + 5 red lights, pit garages, walls), depth-sorted 3D articulated F1 cars (team liveries, active front/rear wings, compound Pirelli wheels, glowing rear harvest LEDs, brake glow, sparks, smoke, rain spray), AND dual live **rear-view mirror** helper `renderMirror(ctx, x, y, w, h, side, cameraCar, cars, track, raceState)`.

### 10. `src/cockpit.js`
- `createCockpit()` -> `{ render(ctx, width, height, car, raceState, regSpec, inputState, mirrorRenderer, track, cars, dt), hitTest(px, py, width, height, car) }`
  Renders carbon monocoque, visible nosecone + active front wing flaps, turning front wheels & wishbones, central thin 2026 Halo + dual live rear-view mirrors, AND the ultra-crisp rotating interactive F1 steering wheel with gloved hands, shift LED bar, OLED live telemetry, and 7 clickable physical controls (`BST`, `AERO`, `ERS`, `BB-`, `BB+`, `BOX`, `MS`).

### 11. `src/audio.js`
- `createAudioEngine()` -> `{ unlock(), update(car, raceState, dt, events), playBeep(freq, dur, gain), playClick(), playShift(), playWheelGun(), setMuted(m), isMuted() }`

### 12. `src/hud.js`
- `createHUD(rootEl, callbacks)` -> manages pre-race garage setup screen, compact race timing tower, live SVG/Canvas track minimap (22 dots), radio messages, subtle key legend (fades on start), pit-stop tyre picker overlay, pause overlay, finish results classification table!
  Exports `update(gameState)`, `showScreen(name)`, `setConfig(cfg)`, `destroy()`.

### 13. `src/main.js`
- Entry point tying everything together with fixed 120 Hz accumulator, DPR canvas scaling, clean state transitions, and read-only `window.__F1_STATE__` telemetry getter for testing.
