# MR Mega Racer

Ultra-lightweight FIA Formula browser simulator built with **React + TypeScript + Three.js + Vite**.

## Key Features
- **True World-Space 2-DOF Dynamic Bicycle Physics (~133+ Hz substeps)** — Pure Euclidean `(worldX, worldZ, worldYaw)` integration with zero spline auto-turning, front/rear Pacejka axle forces, dynamic longitudinal weight transfer, trail-braking & power-oversteer traction circles, induced cornering tire scrub (rewarding wide out-in-out racing lines over pinched inside entries), reverse gear (`R`), and real barrier impact reflection.
- **Natural Two-Stage Keyboard Steering (`[ / ]` Live Sensitivity 1–5)** — Crisp micro-tap nose placement, progressive sustained corner lock, instant chicane counter-steer, physics-anchored speed-sensitive steering lock, and `Shift` `64%` corner-exit partial throttle modulation with zero steering assist.
- **Follow Cam & Onboard Cameras (`C`)** — Velocity-vector + yaw-spring Follow Cam (default) showing slip angle, front wheel lock, and white-line placement, plus T-Cam, Offset T-Cam, and Cockpit POV (no top-down or map cam).
- **23 Authentic 2026 `bacinger/f1-circuits` GeoJSON Circuits** — Built directly from `bacinger/f1-circuits` (`championships/f1-locations-2026.json`) with Taubin clothoid corner-entry/exit fairing, smooth FIA elevation (`<= 16%` grades), authentic banking on Zandvoort & Madring only, outside corner-entry + inside apex + outside exit kerbs, `200/150/100/50 m` braking boards, organic asphalt rubbering & off-line marbles, dynamic tyre skidmarks, FIA DRS detection/activation lines & signs, and digital FIA marshal panels.
- **11 Distinct 2026 Chassis** — Individual wheelbase, ground-effect aero downforce, aero drag, front/rear aero balance, mechanical grip, low-gear PU torque, and MGU-K efficiency profiles.
- **Authentic F1 25 Two-Lane Pit Complex & FIA Rules** — Full widening Pit Entry deceleration road, dividing pit wall, Fast Lane (`80/60 km/h` limiter), painted FIA transition stripe, Working Apron + 11 team garages, **3D translucent holographic turn-in box** + live 60 Hz **`PIT LANE` countdown pod** (turn in at `0.0s` with `D`/`A` or `P` for `-0.35s` optimal stop bonus), real 1st-gear launch & full manual acceleration out the 115 m Pit Exit merge road, plus 5-red-light start & jump-start `+5s` penalty, 1.00s FIA DRS (`F`), 4-wheels-off track limits (`OFF TRACK`), live VSC delta, Safety Car, and component damage.

## Controls
- **`WASD` / Arrows**: Drive (`Shift` = `64%` precision throttle, `S` from stop = Reverse `R`)
- **`[ / ]`**: Live steering sensitivity (`1`–`5`)
- **`F`**: FIA DRS flap toggle inside DRS zones
- **`Space` / `E`**: ERS Overtake push · **`-` / `=`**: Battery mode
- **`N` / `B` / `T`**: Next tyre / Brake bias / TC & ABS (`OFF`, `LOW`, `HIGH`)
- **`P`**: Request / cancel box (and pit-box turn-in trigger at `0.0s` inside pit lane) · **`C`**: Cycle camera (`FOLLOW` / `TCAM` / `TCAM OFFSET` / `COCKPIT`) · **`H`**: Halo mode · **`L`**: Look-back · **`R`**: Reset · **`Esc`**: Pause
