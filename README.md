# MegaRacer 2026

Ultra-lightweight 2026 Formula 1 browser simulator built with **React + TypeScript + Three.js + Vite**.
Live URL: **https://raysha227-oss.github.io/MegaRacer2026/**

## Highlights
- **23 Real 1:1 GPS 2026 Circuits** with elevation, banking, corner-only kerbs, braking boards, start gantry with 5 lights, red/white pit wall, multi-story white/glass pit building with colored team garage awnings, tiered grandstands, mowed grass, daylight asphalt, and blue cloudy sky.
- **Multi-Color 2026 F1 Grid** — 11 teams, 22 drivers: sculpted player car with 2-tone procedural livery, slim Halo (`solid` / `translucent` / `hidden`), thin wishbones, active X/Z aero flaps, 24-seg rounded tyres, butterfly steering wheel (`±180°`, 15 shift LEDs, live LCD, 4 rotary knobs, zero hands), plus multi-layer instanced AI batch (primary livery + secondary accent + dark carbon + Pirelli compound rings + oval shadows + floating driver tags).
- **Silent iGPU Performance Budget** — `powerPreference: 'low-power'`, DPR `1.0` with `antialias: true`, zero real-time shadow maps, zero post-processing, zero `backdrop-filter: blur`, `MeshLambertMaterial`/`MeshBasicMaterial` only, full sleep on Pause / `document.hidden`, and `Silent 45` / `Balanced 60` / `Sharp` power modes.
- **Physics, Strict 6-Stage Pit Lane & Race Control** — Dead-straight stability, corner-only slip scaled by team traits, gravel quadratic drag, slipstream, ERS harvest/deploy & Overtake boost, weather shifts (`DRY -> DAMP -> WET`), damage/failures, manual turn-in pit lane with auto limiter, 5-state AI, track limits, VSC/SC, and Race Engineer radio.
- **Bright Broadcast UI & Session Hub** — `1. Practice` / `2. Qualifying` / `3. Race` (Qualifying locks Race grid), single-active SVG circuit previews, zero RPG stat bars, no mini-map, calm `2 Hz` timing, narrow `REAR` proximity mirror, and streamlined single-key controls (`WASD`/Arrows + Mouse L/R + X).

*(Previous Canvas-2D build is preserved on branch `backup-canvas2d-v8`.)*
