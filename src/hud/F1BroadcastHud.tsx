import React, { useEffect, useRef, useState } from 'react';
import type {
  CalmHudSnapshot,
  FastHudFrame,
  HudBridge,
  RaceFlag,
} from './hudTypes';
import type { TyreCompound } from '../car/carRig2026';
import { drawRearMirror2D } from './rearMirror2D';
import { drawDriverTags2D } from './driverTags2D';
import './f1BroadcastHud.css';

export interface F1BroadcastHudProps {
  bridge: HudBridge;
  initialSnapshot: CalmHudSnapshot;
  unit?: 'KM/H' | 'MPH';
  showCarRadar?: boolean;
  onRequestPit?: () => void;
  onToggleMute?: () => void;
  onCycleCamera?: () => void;
  onCycleNextTyre?: () => void;
  onSkipQualiStage?: () => void;
  onSkipFormationLap?: () => void;
  hidden?: boolean;
}

const TYRE_DOT: Record<TyreCompound, string> = {
  SOFT: '#dc2626',
  MEDIUM: '#eab308',
  HARD: '#f8fafc',
  INTER: '#16a34a',
  WET: '#2563eb',
};

export const F1BroadcastHud: React.FC<F1BroadcastHudProps> = ({
  bridge,
  initialSnapshot,
  unit = 'KM/H',
  showCarRadar = false,
  onRequestPit,
  onToggleMute,
  onCycleCamera,
  onCycleNextTyre,
  onSkipQualiStage,
  onSkipFormationLap,
  hidden = false,
}) => {
  const [snap, setSnap] = useState<CalmHudSnapshot>(initialSnapshot);
  const smoothedMapAngRef = useRef<number | null>(null);
  const showCarRadarRef = useRef<boolean>(showCarRadar);
  showCarRadarRef.current = showCarRadar;

  const speedRef = useRef<HTMLSpanElement | null>(null);
  const gearRef = useRef<HTMLSpanElement | null>(null);
  const throttleBarRef = useRef<HTMLDivElement | null>(null);
  const throttlePctRef = useRef<HTMLSpanElement | null>(null);
  const brakeBarRef = useRef<HTMLDivElement | null>(null);
  const brakePctRef = useRef<HTMLSpanElement | null>(null);
  const ersBarRef = useRef<HTMLDivElement | null>(null);
  const ersPctRef = useRef<HTMLSpanElement | null>(null);
  const ersStateRef = useRef<HTMLSpanElement | null>(null);
  const battRingRef = useRef<SVGCircleElement | null>(null);
  const rpmRingRef = useRef<SVGCircleElement | null>(null);
  const dialModeRef = useRef<HTMLSpanElement | null>(null);
  const smBadgeRef = useRef<HTMLSpanElement | null>(null);
  const overtakeBadgeRef = useRef<HTMLSpanElement | null>(null);
  const drsBadgeRef = useRef<HTMLSpanElement | null>(null);
  const offTrackBadgeRef = useRef<HTMLSpanElement | null>(null);
  const currLapRef = useRef<HTMLSpanElement | null>(null);
  const deltaRowRef = useRef<HTMLDivElement | null>(null);
  const deltaLabelRef = useRef<HTMLSpanElement | null>(null);
  const deltaValRef = useRef<HTMLSpanElement | null>(null);
  const pitPodRef = useRef<HTMLDivElement | null>(null);
  const pitPodPhaseRef = useRef<HTMLSpanElement | null>(null);
  const pitPodTimerRef = useRef<HTMLSpanElement | null>(null);
  const pitPodPromptRef = useRef<HTMLSpanElement | null>(null);
  const pitPodBarRef = useRef<HTMLDivElement | null>(null);
  const pitPodLimitRef = useRef<HTMLSpanElement | null>(null);
  const gridPodRef = useRef<HTMLDivElement | null>(null);
  const gridDistRef = useRef<HTMLSpanElement | null>(null);
  const gridAlignRef = useRef<HTMLSpanElement | null>(null);
  const gridBarRef = useRef<HTMLDivElement | null>(null);
  const launchRevWrapRef = useRef<HTMLDivElement | null>(null);
  const launchRevFillRef = useRef<HTMLDivElement | null>(null);
  const launchHintRef = useRef<HTMLSpanElement | null>(null);
  const rpmSegRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const rearMirrorWrapRef = useRef<HTMLDivElement | null>(null);
  const rearCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const tagsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapPathRef = useRef<Array<[number, number]>>(initialSnapshot.minimapPath ?? []);
  const minimapZonesRef = useRef(initialSnapshot.minimapZones);
  const weatherRef = useRef(initialSnapshot.weather);
  const playerTRef = useRef(0);

  useEffect(() => {
    const syncTagsSize = () => {
      const c = tagsCanvasRef.current;
      if (!c) return;
      c.width = window.innerWidth;
      c.height = window.innerHeight;
    };
    syncTagsSize();
    window.addEventListener('resize', syncTagsSize);

    const unsubCalm = bridge.subscribeCalm((next) => {
      if (next.minimapPath && next.minimapPath.length > 0) {
        minimapPathRef.current = next.minimapPath;
      }
      if (next.minimapZones) {
        minimapZonesRef.current = next.minimapZones;
      }
      weatherRef.current = next.weather;
      setSnap(next);
    });
    const unsubFast = bridge.subscribeFast((f: FastHudFrame) => {
      const displaySpeed = unit === 'MPH' ? f.speedKmh * 0.621371 : f.speedKmh;
      if (speedRef.current) speedRef.current.textContent = String(Math.round(displaySpeed));
      if (gearRef.current) {
        gearRef.current.textContent = f.inReverse || f.gear < 0 ? 'R' : f.gear === 0 ? 'N' : String(f.gear);
      }

      if (throttleBarRef.current) {
        throttleBarRef.current.style.transform = `scaleX(${clamp01(f.throttle)})`;
      }
      if (throttlePctRef.current) {
        throttlePctRef.current.textContent = `${Math.round(f.throttle * 100)}%`;
      }

      if (brakeBarRef.current) {
        brakeBarRef.current.style.transform = `scaleX(${clamp01(f.brake)})`;
      }
      if (brakePctRef.current) {
        brakePctRef.current.textContent = `${Math.round(f.brake * 100)}%`;
      }

      if (ersBarRef.current) {
        ersBarRef.current.style.transform = `scaleX(${clamp01(f.ersCharge / 100)})`;
        ersBarRef.current.dataset.state = f.ersActiveState;
      }
      if (ersPctRef.current) {
        ersPctRef.current.textContent = `${Math.round(f.ersCharge)}%`;
      }
      const dialCirc = 2 * Math.PI * 34; // 213.628
      const dialArc = dialCirc * 0.78;
      if (battRingRef.current) {
        const pct = clamp01(f.ersCharge / 100);
        battRingRef.current.style.strokeDashoffset = `${dialArc * (1 - pct)}`;
        battRingRef.current.dataset.state =
          f.overtakeActive ? 'overtake' : f.superClipping ? 'superclip' : f.ersActiveState;
      }
      if (rpmRingRef.current) {
        const rpmP = clamp01(f.rpmNorm);
        rpmRingRef.current.style.strokeDashoffset = `${dialArc * (1 - rpmP)}`;
        rpmRingRef.current.dataset.zone = rpmP > 0.88 ? 'red' : f.drsActive ? 'sm' : 'normal';
      }
      if (dialModeRef.current) {
        if (f.overtakeActive) {
          dialModeRef.current.textContent = 'OVERTAKE BOOST';
          dialModeRef.current.dataset.tone = 'cyan';
        } else if (f.superClipping) {
          dialModeRef.current.textContent = '⚡ SUPER CLIP';
          dialModeRef.current.dataset.tone = 'lime';
        } else if (f.ersActiveState === 'DEPLOYING') {
          dialModeRef.current.textContent = 'DEPLOY';
          dialModeRef.current.dataset.tone = 'cyan';
        } else if (f.ersActiveState === 'CHARGING') {
          dialModeRef.current.textContent = 'HARVESTING';
          dialModeRef.current.dataset.tone = 'lime';
        } else if (f.overtakeEligible) {
          dialModeRef.current.textContent = 'OT AVAILABLE';
          dialModeRef.current.dataset.tone = 'cyan-dim';
        } else {
          dialModeRef.current.textContent = 'BALANCED';
          dialModeRef.current.dataset.tone = 'amber';
        }
      }
      if (smBadgeRef.current) {
        const smState = f.drsActive ? 'open' : f.drsAvailable ? 'avail' : 'off';
        smBadgeRef.current.dataset.state = smState;
        smBadgeRef.current.textContent = smState === 'open' ? 'S MODE' : smState === 'avail' ? 'SM [F]' : 'CM';
      }
      if (ersStateRef.current) {
        ersStateRef.current.textContent =
          f.superClipping ? 'CLIP' : f.ersActiveState === 'CHARGING' ? 'CHG' : f.ersActiveState === 'DEPLOYING' ? 'DEP' : 'BAL';
        ersStateRef.current.dataset.state = f.superClipping ? 'CHARGING' : f.ersActiveState;
      }
      if (overtakeBadgeRef.current) {
        const otState = f.overtakeActive ? 'active' : f.overtakeEligible ? 'avail' : 'off';
        overtakeBadgeRef.current.dataset.active = f.overtakeActive ? 'true' : 'false';
        overtakeBadgeRef.current.dataset.state = otState;
        overtakeBadgeRef.current.textContent = f.overtakeActive ? 'OT ON' : f.overtakeEligible ? 'OT +0.5' : 'OT';
      }
      if (drsBadgeRef.current) {
        const state = f.drsActive ? 'open' : f.drsAvailable ? 'avail' : 'off';
        drsBadgeRef.current.dataset.state = state;
        drsBadgeRef.current.textContent = state === 'open' ? 'SM ON' : state === 'avail' ? 'SM [F]' : 'CM';
      }
      if (offTrackBadgeRef.current) {
        offTrackBadgeRef.current.dataset.active = f.offTrack ? 'true' : 'false';
      }
      if (currLapRef.current && f.currentLapSec !== undefined) {
        currLapRef.current.textContent = formatLapTime(f.currentLapSec);
      }
      if (deltaRowRef.current && deltaLabelRef.current && deltaValRef.current) {
        const vscD = f.vscDeltaSec;
        const lapD = f.lapDeltaSec;
        if (vscD !== null && vscD !== undefined) {
          deltaRowRef.current.className = `f1-tb-row f1-tb-delta ${vscD >= 0 ? 'good' : 'warn'}`;
          deltaLabelRef.current.textContent = '⏱ SC DELTA';
          deltaValRef.current.textContent = formatSignedDelta(vscD);
        } else if (lapD !== null && lapD !== undefined) {
          deltaRowRef.current.className = `f1-tb-row f1-tb-delta ${lapD <= 0 ? 'good' : 'warn'}`;
          deltaLabelRef.current.textContent = '⏱ DELTA';
          deltaValRef.current.textContent = formatSignedDelta(lapD);
        } else {
          deltaRowRef.current.className = 'f1-tb-row f1-tb-delta neutral';
          deltaLabelRef.current.textContent = '⏱ DELTA';
          deltaValRef.current.textContent = '--.---';
        }
      }

      // Live 60Hz F1 25 PIT LANE Broadcast Pod (zero React re-renders!)
      const ps = f.pitState;
      const showPitPod =
        ps === 'FAST_LANE' ||
        ps === 'BOX_TURN_IN' ||
        ps === 'SERVICING' ||
        ps === 'BOX_RELEASE' ||
        ps === 'PIT_EXIT_DRIVE';
      if (pitPodRef.current) {
        pitPodRef.current.dataset.active = showPitPod ? 'true' : 'false';
        if (showPitPod) {
          const limit = f.pitSpeedLimitKmh ?? 80;
          const boxSide = f.pitBoxSide ?? f.pitSide;
          const sideKey = boxSide === 'left' ? 'A' : 'D';
          const sideArrow = boxSide === 'left' ? '<<<' : '>>>';
          if (pitPodLimitRef.current) {
            pitPodLimitRef.current.textContent = f.pitSpeedingPenalty
              ? `SPEEDING +5s · LIMIT ${limit}`
              : `LIMITER ${limit} KM/H`;
          }
          if (ps === 'FAST_LANE') {
            if (f.pitDoubleStackWaiting) {
              pitPodRef.current.dataset.tone = 'amber';
              if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = 'DOUBLE STACK · HOLD';
              if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = 'WAIT';
              if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = 'TEAMMATE IN PIT BOX — QUEUING';
              if (pitPodBarRef.current) pitPodBarRef.current.style.transform = 'scaleX(1)';
            } else {
              const cd = f.pitTurnInCountdownSec ?? 3.0;
              const inPurple = cd <= 0.35 && cd >= -0.24;
              pitPodRef.current.dataset.tone = inPurple ? 'purple' : 'cyan';
              if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = inPurple ? 'TURN IN NOW!' : 'PIT BOX TURN-IN';
              if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = `${Math.max(0, cd).toFixed(2)}s`;
              if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = `PRESS [${sideKey}] OR [P] ${sideArrow}`;
              if (pitPodBarRef.current) {
                pitPodBarRef.current.style.transform = `scaleX(${clamp01(cd / 2.6)})`;
              }
            }
          } else if (ps === 'BOX_TURN_IN') {
            const q = f.pitTurnInQuality ?? 'OPTIMAL';
            const b = f.pitTurnInBonusSec ?? 0;
            pitPodRef.current.dataset.tone = q === 'OPTIMAL' ? 'green' : q === 'MISSED' ? 'red' : 'amber';
            if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = `${q} TURN-IN`;
            if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = `${b <= 0 ? '' : '+'}${b.toFixed(2)}s`;
            if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = 'ENTERING TEAM PIT BOX';
            if (pitPodBarRef.current) pitPodBarRef.current.style.transform = 'scaleX(1)';
          } else if (ps === 'SERVICING') {
            const penRem = f.pitPenaltyRemainingSec ?? 0;
            if (f.pitReleaseHold) {
              pitPodRef.current.dataset.tone = 'amber';
              if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = 'TRAFFIC · HOLD';
              if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = 'HOLD';
              if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = 'WAITING FOR SAFE RELEASE';
              if (pitPodBarRef.current) pitPodBarRef.current.style.transform = 'scaleX(1)';
            } else if (penRem > 0.05) {
              pitPodRef.current.dataset.tone = 'amber';
              if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = 'SERVING PENALTY';
              if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = `${penRem.toFixed(1)}s`;
              if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = 'FIA PENALTY WAIT — MECHANICS HANDS OFF';
              if (pitPodBarRef.current) pitPodBarRef.current.style.transform = `scaleX(${clamp01(penRem / 10.0)})`;
            } else {
              pitPodRef.current.dataset.tone = 'green';
              if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = 'SERVICING TYRES';
              if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = `${Math.max(0, f.pitTimerSec ?? 0).toFixed(1)}s`;
              if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = 'HOLD POSITION — CREW WORKING';
              if (pitPodBarRef.current) pitPodBarRef.current.style.transform = `scaleX(${clamp01((f.pitTimerSec ?? 0) / 3.0)})`;
            }
          } else if (ps === 'BOX_RELEASE') {
            pitPodRef.current.dataset.tone = 'cyan';
            if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = 'PIT EXIT LAUNCH';
            if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = `${Math.round(displaySpeed)}`;
            if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = 'ACCELERATE FULL PAST EXIT LINE';
            if (pitPodBarRef.current) pitPodBarRef.current.style.transform = `scaleX(${clamp01(f.speedKmh / Math.max(40, limit))})`;
          } else if (ps === 'PIT_EXIT_DRIVE') {
            pitPodRef.current.dataset.tone = 'cyan';
            if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = 'PIT LIMITER — DRIVE TO EXIT';
            if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = `${Math.round(displaySpeed)}`;
            if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = 'STEER DOWN FAST LANE TO EXIT LINE';
            if (pitPodBarRef.current) pitPodBarRef.current.style.transform = `scaleX(${clamp01(f.speedKmh / Math.max(40, limit))})`;
          }
        }
      }

      const lit = Math.round(clamp01(f.rpmNorm) * 15);
      for (let i = 0; i < 15; i++) {
        const seg = rpmSegRefs.current[i];
        if (!seg) continue;
        seg.dataset.lit = i < lit ? 'true' : 'false';
      }

      // Live 60Hz Clutch Launch Rev Bar (zero React re-renders!)
      const lPhase = f.launchPhase;
      const showLaunchBar = lPhase === 'COUNTDOWN' || lPhase === 'HOLD_CLUTCH';
      if (launchRevWrapRef.current) {
        launchRevWrapRef.current.style.display = showLaunchBar ? 'flex' : 'none';
      }
      if (showLaunchBar && launchRevFillRef.current) {
        const lRpm = clamp01(f.launchRpmNorm ?? f.rpmNorm);
        launchRevFillRef.current.style.transform = `scaleX(${lRpm})`;
        launchRevFillRef.current.dataset.zone = lRpm > 0.85 ? 'red' : lRpm >= 0.62 ? 'opt' : 'low';
      }
      if (showLaunchBar && launchHintRef.current) {
        launchHintRef.current.textContent =
          lPhase === 'HOLD_CLUTCH'
            ? 'RELEASE [SHIFT] + [W] NOW!'
            : f.launchClutchHeld
              ? 'CLUTCH HELD · RELEASE [SHIFT] + [W] ON GREEN'
              : 'HOLD [SHIFT] TO REV · [W] + RELEASE ON GREEN';
      }
      // Live 60Hz playerT for zoomed-in heading-up minimap
      if (typeof f.playerT === 'number') {
        playerTRef.current = f.playerT;
      }

      // Live 60Hz Grid Box Parking Pod during Formation Lap final approach
      const showGridPod = f.formationPhase === 'GRID_BOX_PARKING';
      if (gridPodRef.current) {
        gridPodRef.current.dataset.active = showGridPod ? 'true' : 'false';
      }
      if (showGridPod) {
        const d = f.gridBoxDistM ?? 0;
        const lat = f.gridBoxLatErrM ?? 0;
        const absD = Math.abs(d);
        if (gridDistRef.current) gridDistRef.current.textContent = `${d >= 0 ? d.toFixed(1) : d.toFixed(1)}m`;
        if (gridAlignRef.current) {
          gridAlignRef.current.textContent =
            absD <= 1.6 && Math.abs(lat) <= 0.8
              ? 'OPTIMAL — STOP!'
              : Math.abs(lat) > 0.85
                ? lat > 0 ? '← STEER LEFT' : 'STEER RIGHT →'
                : 'ALIGNED · BRAKE INTO BOX';
        }
        if (gridBarRef.current) {
          gridBarRef.current.style.transform = `scaleX(${clamp01(1 - Math.max(0, d) / 140)})`;
        }
        if (gridPodRef.current) {
          gridPodRef.current.dataset.tone = absD <= 1.6 ? 'green' : absD <= 8 ? 'amber' : 'magenta';
        }
      }
    });

    const unsubMirror = bridge.subscribeRearMirror((blips, count) => {
      if (!showCarRadarRef.current) return;
      const c = rearCanvasRef.current;
      if (!c) return;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      const visible = drawRearMirror2D(ctx, c.width, c.height, blips, count);
      if (rearMirrorWrapRef.current) {
        rearMirrorWrapRef.current.dataset.active = visible ? 'true' : 'false';
      }
    });

    const unsubTags = bridge.subscribeDriverTags((tags, count) => {
      const c = tagsCanvasRef.current;
      if (!c) return;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      drawDriverTags2D(ctx, c.width, c.height, tags, count);
    });

    const unsubMap = bridge.subscribeMinimap((dots, count) => {
      const c = minimapCanvasRef.current;
      if (!c) return;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      const w = c.width;
      const h = c.height;
      ctx.clearRect(0, 0, w, h);
      const path = minimapPathRef.current;
      if (path && path.length > 4) {
        const nPts = path.length;
        // Find player normalized dot position & forward tangent for heading-up zoomed local view (F1 25 style!)
        let pNormX = 0.5;
        let pNormY = 0.5;
        for (let i = 0; i < count; i++) {
          if (dots[i].isPlayer) {
            pNormX = dots[i].x ?? 0.5;
            pNormY = dots[i].y ?? 0.5;
            break;
          }
        }
        // Continuous fractional-index track tangent + exponential shortest-angle smoothing (zero stutter!)
        const fIdx = ((((playerTRef.current % 1) + 1) % 1) * nPts) % nPts;
        const samplePath = (idxFloat: number): [number, number] => {
          const wrapped = ((idxFloat % nPts) + nPts) % nPts;
          const i0 = Math.floor(wrapped);
          const i1 = (i0 + 1) % nPts;
          const frac = wrapped - i0;
          return [
            path[i0][0] + (path[i1][0] - path[i0][0]) * frac,
            path[i0][1] + (path[i1][1] - path[i0][1]) * frac,
          ];
        };
        const [bx, by] = samplePath(fIdx - 0.8);
        const [fx, fy] = samplePath(fIdx + 1.8);
        const rawAng = Math.atan2(fy - by, fx - bx);
        let forwardAng = rawAng;
        if (smoothedMapAngRef.current !== null) {
          const diff = Math.atan2(Math.sin(rawAng - smoothedMapAngRef.current), Math.cos(rawAng - smoothedMapAngRef.current));
          forwardAng = smoothedMapAngRef.current + diff * 0.22;
        }
        smoothedMapAngRef.current = forwardAng;
        // Rotate so forward track points straight UP (-PI/2)
        const rot = -Math.PI * 0.5 - forwardAng;
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);
        const zoom = 460;
        const anchorX = w * 0.5;
        const anchorY = h * 0.72;
        const toScreen = (nx: number, ny: number): [number, number] => {
          const rx = (nx - pNormX) * zoom;
          const ry = (ny - pNormY) * zoom;
          return [anchorX + rx * cosR - ry * sinR, anchorY + rx * sinR + ry * cosR];
        };

        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';

        const traceTrack = () => {
          ctx.beginPath();
          for (let i = 0; i < nPts; i++) {
            const [sx, sy] = toScreen(path[i][0], path[i][1]);
            if (i === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          }
          ctx.closePath();
        };

        // Dark outer shadow + crisp white border + dark asphalt core (high contrast over any sky/track!)
        traceTrack();
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.88)';
        ctx.lineWidth = 11.5;
        ctx.stroke();
        traceTrack();
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 8.0;
        ctx.stroke();
        traceTrack();
        ctx.strokeStyle = '#1e293b';
        ctx.lineWidth = 4.6;
        ctx.stroke();

        // 2026 FIA Straight Mode (SM) zone overlays (green/cyan = active zone readability)
        const mz = minimapZonesRef.current;
        const wx = weatherRef.current;
        if (mz && wx !== 'WET' && mz.sm.length > 0) {
          ctx.strokeStyle = wx === 'DAMP' ? '#3b82f6' : '#22c55e';
          ctx.lineWidth = 4.2;
          for (const z of mz.sm) {
            const effStart = wx === 'DAMP' ? z.lowGripStartT : z.startT;
            if (typeof effStart !== 'number') continue;
            const sIdx = Math.round(((effStart % 1) + 1) % 1 * nPts) % nPts;
            const eIdx = Math.round(((z.endT % 1) + 1) % 1 * nPts) % nPts;
            const span = (eIdx - sIdx + nPts) % nPts;
            if (span <= 0) continue;
            ctx.beginPath();
            for (let k = 0; k <= span; k++) {
              const idx = (sIdx + k) % nPts;
              const [zx, zy] = toScreen(path[idx][0], path[idx][1]);
              if (k === 0) ctx.moveTo(zx, zy);
              else ctx.lineTo(zx, zy);
            }
            ctx.stroke();
          }
        }

        // Start/Finish checkered tick
        const [sx0, sy0] = toScreen(path[0][0], path[0][1]);
        const [nx0, ny0] = toScreen(path[1][0], path[1][1]);
        const ddx = nx0 - sx0;
        const ddy = ny0 - sy0;
        const dLen = Math.max(1e-4, Math.hypot(ddx, ddy));
        const px = -ddy / dLen;
        const py = ddx / dLen;
        ctx.beginPath();
        ctx.moveTo(sx0 - px * 6, sy0 - py * 6);
        ctx.lineTo(sx0 + px * 6, sy0 + py * 6);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3.0;
        ctx.stroke();

        // Rival dots (filtered cleanly to visible canvas) + ringed F1 25 player dot
        for (let i = 0; i < count; i++) {
          const d = dots[i];
          if (d.isPlayer) continue;
          const [dx, dy] = toScreen(d.x ?? 0.5, d.y ?? 0.5);
          if (dx < -10 || dx > w + 10 || dy < -10 || dy > h + 10) continue;
          ctx.beginPath();
          ctx.arc(dx, dy, 3.6, 0, Math.PI * 2);
          ctx.fillStyle = d.retired ? '#64748b' : d.colorHex;
          ctx.fill();
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        // Player bright ringed target marker at local anchor
        ctx.beginPath();
        ctx.arc(anchorX, anchorY, 7.2, 0, Math.PI * 2);
        ctx.strokeStyle = '#22c55e';
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(anchorX, anchorY, 4.0, 0, Math.PI * 2);
        ctx.fillStyle = '#facc15';
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.restore();
      }
    });

    return () => {
      window.removeEventListener('resize', syncTagsSize);
      unsubCalm();
      unsubFast();
      unsubMirror();
      unsubTags();
      unsubMap();
    };
  }, [bridge, unit]);

  const dmg = snap.damage;
  const maxSusp = dmg.suspensionDamage ? Math.max(...dmg.suspensionDamage) : 0;
  const wheelWears = dmg.tyreWearWheels ?? [snap.tyreWearPct / 100, snap.tyreWearPct / 100, snap.tyreWearPct / 100, snap.tyreWearPct / 100];
  const maxTyreWear = Math.max(...wheelWears);
  const showDamageDiagram =
    snap.sessionMode === 'RACE' ||
    snap.sessionMode === 'QUALIFYING' ||
    snap.formationPhase === 'FORMATION_LAP' ||
    snap.formationPhase === 'GRID_BOX_PARKING' ||
    maxTyreWear >= 0.12 ||
    dmg.puncture ||
    Boolean(dmg.breakdownLabel) ||
    dmg.frontWingDamage >= 0.05 ||
    (dmg.frontWingDamageL ?? 0) >= 0.05 ||
    (dmg.frontWingDamageR ?? 0) >= 0.05 ||
    (dmg.rearWingDamage ?? 0) >= 0.05 ||
    (dmg.sidepodDamageL ?? 0) >= 0.05 ||
    (dmg.sidepodDamageR ?? 0) >= 0.05 ||
    (dmg.floorDamage ?? 0) >= 0.05 ||
    maxSusp >= 0.05 ||
    (dmg.tyreFlatSpot ?? 0) >= 0.25 ||
    dmg.overheatLevel >= 0.55;

  const pitBanner = buildPitBanner(snap);
  // Hide GREEN flag after launch transition (show only actionable flags / VSC / SC / Chequered)
  const showFlag = snap.flag !== 'NONE' && snap.flag !== 'GREEN';

  return (
    <>
      <canvas ref={tagsCanvasRef} className={`f1-tags-canvas${hidden ? ' is-hidden' : ''}`} aria-hidden="true" />

      <div className={`f1-hud-root${hidden ? ' is-hidden' : ''}`} aria-live="polite">
        {/* TOP LEFT: Minimal Dark F1 26 Tower with Integrated Top Flag Status Banner */}
        <div className="f1-hud-top-left">
          <div className="f1-tower-shell">
            {showFlag && (
              <div
                className={`f1-tower-flag-bar flag-${snap.flag.toLowerCase()}`}
                role="status"
                aria-label={`${snap.flag} flag`}
              >
                <span className="f1-tower-flag-label">
                  {snap.flag === 'SC'
                    ? snap.scPhase === 'IN_THIS_LAP'
                      ? 'SC IN THIS LAP'
                      : 'SAFETY CAR'
                    : snap.flag === 'VSC'
                      ? 'VIRTUAL SAFETY CAR'
                      : snap.flag === 'YELLOW'
                        ? snap.incidentSector
                          ? `CAUTION · SECTOR ${snap.incidentSector}`
                          : 'YELLOW FLAG'
                        : snap.flag === 'BLUE'
                          ? 'BLUE FLAG'
                          : snap.flag === 'RED'
                            ? 'RED FLAG'
                            : snap.flag === 'BLACK_WHITE'
                              ? 'BLACK & WHITE'
                              : snap.flag === 'CHEQUERED'
                                ? 'CHEQUERED FLAG'
                                : snap.flag}
                </span>
              </div>
            )}
            {!showFlag && snap.greenClearActive && snap.flag === 'GREEN' && (
              <div className="f1-tower-flag-bar flag-green" role="status">
                <span className="f1-tower-flag-label">GREEN · TRACK CLEAR</span>
              </div>
            )}
            <div className="f1-tower-hdr">
              <span className="mr-brand-pill-sm" title="MR Mega Racer">MR</span>
              <span className="f1-tower-mode">
                {snap.sessionMode === 'RACE'
                  ? 'RACE'
                  : snap.sessionMode === 'QUALIFYING'
                    ? 'QUALI'
                    : 'PRAC'}
              </span>
              <span className="f1-tower-lap">
                L{snap.lap}/{snap.totalLaps}
              </span>
            </div>

            {snap.timingTower && snap.timingTower.length > 0 && (() => {
              const rows = snap.timingTower;
              const pIdx = Math.max(0, rows.findIndex((r) => r.isPlayer));
              const winStart = Math.max(0, Math.min(rows.length - 5, pIdx - 2));
              const miniRows = rows.slice(winStart, winStart + 5);
              const fmtRowVal = (row: typeof rows[number]) =>
                row.eliminated
                  ? 'OUT'
                  : row.retired
                    ? 'DNF'
                    : row.inPit
                      ? 'PIT'
                      : row.outLap && snap.sessionMode !== 'RACE'
                        ? 'OUT'
                        : row.pos === 1 && row.bestLapSec !== null
                          ? formatLapTime(row.bestLapSec)
                          : row.gapSec !== null
                            ? `+${row.gapSec.toFixed(1)}`
                            : '--';
              return (
                <div className="f1-mini-tower" aria-label="Position tower">
                  {miniRows.map((row) => {
                    const comp = row.compound ?? 'MEDIUM';
                    return (
                      <div
                        key={row.code}
                        className={`f1-mt-row ${row.isPlayer ? 'is-player' : ''} ${row.inDangerZone ? 'is-danger' : ''} ${row.eliminated ? 'is-eliminated' : ''}`}
                      >
                        <span className="f1-mt-pos">{row.pos}</span>
                        <i className="f1-mt-bar" style={{ background: row.teamHex }} />
                        <span className="f1-mt-code">{row.code}</span>
                        <span
                          className="f1-mt-tyre"
                          style={{ borderColor: TYRE_DOT[comp], color: TYRE_DOT[comp] }}
                          title={comp}
                        >
                          {comp[0]}
                        </span>
                        <span className="f1-mt-gap">{fmtRowVal(row)}</span>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>

          <div className="f1-left-alerts">
            {snap.sessionMode === 'QUALIFYING' && snap.qualiRunState === 'OUT_LAP' && (
              <span className="f1-chip f1-chip-dark chip-sky">OUT LAP · RECHARGE</span>
            )}
            {snap.sessionMode === 'QUALIFYING' && snap.qualiRunState === 'FLYING' && (
              snap.qualiAbortPending ? (
                <span className="f1-chip f1-chip-dark chip-amber">PRESS TAB AGAIN TO ABORT</span>
              ) : (
                <span className="f1-chip f1-chip-dark chip-purple">FLYING LAP · TAB ABORT</span>
              )
            )}
            {snap.sessionMode === 'QUALIFYING' && snap.qualiRunState === 'COOL_LAP' && (
              <span className="f1-chip f1-chip-dark chip-amber">ABORTED · COOL LAP</span>
            )}
            {snap.lappingCarAheadCode && snap.flag === 'GREEN' && (
              <span className="f1-chip chip-blue-ahead">BLUE · LAPPING {snap.lappingCarAheadCode}</span>
            )}
            {snap.timePenaltySec > 0 && (
              <span className="f1-pen-pill">PENALTY +{snap.timePenaltySec}s</span>
            )}
            {snap.weather !== 'DRY' && (
              <span className={`f1-chip f1-chip-dark weather-${snap.weather.toLowerCase()}`}>
                {snap.weather} {snap.weatherForecast && snap.weatherForecast !== 'CLEAR SKIES' ? `· ${snap.weatherForecast}` : ''}
              </span>
            )}
            <span ref={offTrackBadgeRef} className="f1-chip chip-offtrack" data-active="false">
              OFF TRACK
            </span>
            {snap.vscDeltaSec !== null && (
              <span className={`f1-chip ${snap.vscDeltaSec >= 0 ? 'chip-vsc-ok' : 'chip-penalty'}`}>
                VSC {snap.vscDeltaSec >= 0 ? '+' : ''}{snap.vscDeltaSec.toFixed(1)}s
              </span>
            )}
            {snap.autopilotActive && <span className="f1-chip f1-chip-dark chip-autopilot">AUTO</span>}
            {snap.lapInvalidated && !snap.autopilotActive && <span className="f1-chip chip-invalid">LAP DEL</span>}
            {snap.trackLimitWarnings > 0 && (
              <span className="f1-chip f1-chip-dark chip-limits">TL {snap.trackLimitWarnings}/3</span>
            )}
          </div>
        </div>

        {/* TOP CENTER: Completely Open Sky during normal driving (Start Lights / Formation / Pit Pod / Pit Banner only!) */}
        <div className="f1-hud-top-center">
          {(snap.formationPhase === 'FORMATION_LAP' || snap.formationPhase === 'GRID_BOX_PARKING') && (
            <div className="f1-formation-banner" role="status">
              <span>
                {snap.formationPhase === 'GRID_BOX_PARKING'
                  ? 'FORMATION LAP · BOX INTO GRID SLOT'
                  : 'FORMATION LAP · WARM TYRES & BRAKES'}
              </span>
              {onSkipFormationLap && (
                <button
                  type="button"
                  className="f1-skip-inline-btn"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onSkipFormationLap();
                  }}
                >
                  SKIP →
                </button>
              )}
            </div>
          )}

          <div ref={gridPodRef} className="f1-pit-pod f1-grid-pod" data-active="false" data-tone="magenta" role="status">
            <div className="f1-pit-pod-header">
              <span>GRID BOX</span>
              <span ref={gridDistRef}>0.0m</span>
            </div>
            <div className="f1-pit-pod-main">
              <span ref={gridAlignRef} className="f1-pit-pod-phase">ALIGNED · BRAKE INTO BOX</span>
            </div>
            <div className="f1-pit-pod-track">
              <div ref={gridBarRef} className="f1-pit-pod-bar" />
            </div>
          </div>

          {snap.startLightsState.phase !== 'HIDDEN' && (
            <div
              className={`f1-start-lights-pod ${
                snap.startLightsState.phase === 'GO' || snap.startLightsState.phase === 'HOLD_CLUTCH' ? 'go' : ''
              }`}
            >
              <div className="f1-start-row">
                <span className="f1-start-bulbs" aria-hidden="true">
                  {[0, 1, 2, 3, 4].map((i) => {
                    const cls =
                      snap.startLightsState.phase === 'GO' || snap.startLightsState.phase === 'HOLD_CLUTCH'
                        ? 'green'
                        : i < snap.startLightsState.redLit
                          ? 'red'
                          : '';
                    return <i key={i} className={`f1-start-bulb ${cls}`} />;
                  })}
                </span>
                <span className="f1-start-text">
                  {snap.startLightsState.launchText
                    ? snap.startLightsState.launchText
                    : snap.startLightsState.phase === 'GO'
                      ? 'GREEN — GO!'
                      : `${snap.startLightsState.redLit} RED LIGHT${snap.startLightsState.redLit === 1 ? '' : 'S'}`}
                </span>
              </div>
              <div
                ref={launchRevWrapRef}
                className="f1-launch-rev-wrap"
                style={{
                  display:
                    snap.startLightsState.phase === 'COUNTDOWN' || snap.startLightsState.phase === 'HOLD_CLUTCH'
                      ? 'flex'
                      : 'none',
                }}
              >
                <div className="f1-launch-rev-track">
                  <span className="f1-launch-opt-zone" />
                  <span className="f1-launch-red-zone" />
                  <div ref={launchRevFillRef} className="f1-launch-rev-fill" data-zone="low" />
                </div>
                <span ref={launchHintRef} className="f1-launch-hint">
                  HOLD [SHIFT] TO REV · [W] + RELEASE ON GREEN
                </span>
              </div>
            </div>
          )}

          <div ref={pitPodRef} className="f1-pit-pod" data-active="false" data-tone="cyan" role="status">
            <div className="f1-pit-pod-header">
              <span>PIT LANE</span>
              <span ref={pitPodLimitRef}>LIMITER 80 KM/H</span>
            </div>
            <div className="f1-pit-pod-main">
              <span ref={pitPodPhaseRef} className="f1-pit-pod-phase">PIT BOX TURN-IN</span>
              <span ref={pitPodTimerRef} className="f1-pit-pod-timer">0.00s</span>
            </div>
            <div className="f1-pit-pod-track">
              <div ref={pitPodBarRef} className="f1-pit-pod-bar" />
            </div>
            <span ref={pitPodPromptRef} className="f1-pit-pod-prompt">PRESS [D] OR [P] &gt;&gt;&gt;</span>
          </div>

          {pitBanner && <div className={`f1-pit-banner ${pitBanner.tone}`}>{pitBanner.label}</div>}
          {snap.noOvertakeWarning && (
            <div
              className={`f1-rc-bar ${
                snap.noOvertakeWarning.includes('GIVE BACK') || snap.noOvertakeWarning.startsWith('DO NOT')
                  ? 'tone-pen'
                  : 'tone-warn'
              }`}
              role="status"
            >
              <span className="f1-rc-fia">FIA</span>
              <span className="f1-rc-sep" />
              <span className="f1-rc-tag">RACE CONTROL</span>
              <span className="f1-rc-sep" />
              <span className="f1-rc-msg">{snap.noOvertakeWarning}</span>
            </div>
          )}
          {snap.stewardNotice && (
            <div className={`f1-rc-bar tone-${snap.stewardNotice.tone}`} role="status">
              <span className="f1-rc-fia">FIA</span>
              <span className="f1-rc-sep" />
              <span className="f1-rc-tag">RACE CONTROL</span>
              <span className="f1-rc-sep" />
              <span className="f1-rc-msg">{snap.stewardNotice.text}</span>
            </div>
          )}
          {snap.rewards.lastRewardBanner && (
            <div className="f1-reward-toast">{snap.rewards.lastRewardBanner}</div>
          )}
          <SteerSensToast sens={snap.steerSensitivity} />
        </div>

        {/* Compact proximity radar — OFF by default, toggleable in Pause menu */}
        {showCarRadar && (
          <div
            ref={rearMirrorWrapRef}
            className="f1-rear-mirror-wrap"
            data-active="false"
            data-suppressed={
              snap.startLightsState.phase !== 'HIDDEN' ||
              (snap.formationPhase !== undefined && snap.formationPhase !== 'NONE')
                ? 'true'
                : 'false'
            }
            aria-label="Proximity radar"
          >
            <canvas ref={rearCanvasRef} width={92} height={92} />
          </div>
        )}

        {/* TOP RIGHT: F1 25/26 Dark Broadcast Timing Box (S1/S2/S3 + Pos/Current + Best/Int + Live Glowing Delta) */}
        <div className="f1-hud-top-right">
          <div className="f1-timing-box-dark">
            <div className="f1-sector-bars-thin" aria-label="Sector status">
              {([0, 1, 2] as const).map((idx) => (
                <i key={idx} className={`f1-sb-seg sb-${snap.sectorStatuses[idx].toLowerCase()}`}>
                  S{idx + 1}
                </i>
              ))}
            </div>
            <div className="f1-tb-row">
              <span className="f1-tb-pos">
                {snap.position}<small>/{snap.totalCars}</small>
              </span>
              <span ref={currLapRef} className="f1-tb-time">0:00.000</span>
            </div>
            <div className="f1-tb-accent" aria-hidden="true" />
            <div className="f1-tb-row f1-tb-sub">
              <span>{snap.sessionMode === 'RACE' && !snap.playerBestLapSec ? 'INT' : 'BEST'}</span>
              <span>
                {snap.sessionMode === 'RACE' && !snap.playerBestLapSec
                  ? snap.intervalAheadSec === null
                    ? snap.position === 1 ? 'LEAD' : '--'
                    : `+${snap.intervalAheadSec.toFixed(2)}s`
                  : formatLapTime(snap.playerBestLapSec ?? null)}
              </span>
            </div>
            <div
              ref={deltaRowRef}
              className={`f1-tb-row f1-tb-delta ${
                snap.vscDeltaSec !== null
                  ? snap.vscDeltaSec >= 0 ? 'good' : 'warn'
                  : snap.lapDeltaSec !== null
                    ? snap.lapDeltaSec <= 0 ? 'good' : 'warn'
                    : 'neutral'
              }`}
            >
              <span ref={deltaLabelRef}>{snap.vscDeltaSec !== null ? '⏱ SC DELTA' : '⏱ DELTA'}</span>
              <span ref={deltaValRef} className="f1-tb-delta-val">
                {snap.vscDeltaSec !== null
                  ? formatSignedDelta(snap.vscDeltaSec)
                  : formatSignedDelta(snap.lapDeltaSec)}
              </span>
            </div>
          </div>

          <button
            type="button"
            className="f1-perf-chip-dark"
            onClick={(e) => {
              e.currentTarget.blur();
              onCycleCamera?.();
            }}
            title="Click or press C to cycle camera"
          >
            {snap.cameraLabel} <kbd>C</kbd>
          </button>

          {snap.sessionMode === 'QUALIFYING' && onSkipQualiStage && (
            <button
              type="button"
              className="f1-perf-chip-dark"
              style={{ borderColor: 'rgba(14,165,233,0.65)', color: '#7dd3fc' }}
              onClick={(e) => {
                e.currentTarget.blur();
                onSkipQualiStage();
              }}
              title="Skip remaining laps in Qualifying"
            >
              SKIP QUALI →
            </button>
          )}
        </div>

        {/* BOTTOM LEFT: Zoomed Heading-Up Upcoming-Turns Map (F1 25 style) + Radio + Controls */}
        <div className="f1-hud-bottom-left">
          <div className="f1-field-map" title="Zoomed upcoming turns map">
            <canvas ref={minimapCanvasRef} width={184} height={126} />
          </div>
          {snap.radioMessage && (
            <div className={`f1-card f1-radio-card priority-${snap.radioMessage.priority}`}>
              <div className="f1-radio-header">
                <span className="f1-radio-tag">TEAM RADIO</span>
              </div>
              <p className="f1-radio-text">{snap.radioMessage.text}</p>
            </div>
          )}

          <div className="f1-card f1-controls-strip">
            <button
              type="button"
              className={`f1-box-btn ${snap.pitState === 'REQUESTED' ? 'active' : ''}`}
              onClick={(e) => {
                e.currentTarget.blur();
                onRequestPit?.();
              }}
            >
              <span className="f1-key">P</span>
              {snap.pitState === 'REQUESTED' ? (
                <>
                  <i className="f1-tyre-dot" style={{ background: TYRE_DOT[snap.nextTyre] }} />
                  BOX
                </>
              ) : (
                'BOX'
              )}
            </button>
            <button
              type="button"
              className="f1-box-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onCycleNextTyre?.();
              }}
              title="Next pit tyre compound (N)"
            >
              <span className="f1-key">N</span>
              <i className="f1-tyre-dot" style={{ background: TYRE_DOT[snap.nextTyre] }} />
              {snap.nextTyre[0]}
            </button>
            <button
              type="button"
              className="f1-box-btn"
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleMute?.();
              }}
              title="Toggle team radio voice (M)"
            >
              <span className="f1-key">M</span>
              {snap.engineerMuted ? 'OFF' : 'ON'}
            </button>
          </div>
        </div>

        {/* BOTTOM CENTER: Official F1 26 Minimal Dual-Dial Telemetry Pod */}
        <div className="f1-hud-bottom-center">
          <div className="f1-dial-pod">
            <div className="f1-dial-main-row">
              {/* LEFT DIAL: BATT circular gauge */}
              <div className="f1-dial-unit f1-dial-batt">
                <svg viewBox="0 0 84 84" className="f1-dial-svg" aria-hidden="true">
                  <circle
                    cx="42"
                    cy="42"
                    r="34"
                    className="f1-dial-track"
                    strokeDasharray="166.63 213.63"
                    transform="rotate(130 42 42)"
                  />
                  <circle
                    ref={battRingRef}
                    cx="42"
                    cy="42"
                    r="34"
                    className="f1-dial-arc f1-batt-arc"
                    data-state="BALANCED"
                    strokeDasharray="166.63 213.63"
                    strokeDashoffset="16.66"
                    transform="rotate(130 42 42)"
                  />
                </svg>
                <div className="f1-dial-center">
                  <span className="f1-dial-kicker">BATT</span>
                  <span ref={ersPctRef} className="f1-dial-num-sm">90%</span>
                  <span ref={ersStateRef} className="f1-dial-sub" data-state="BALANCED" title="Cycle ERS Mode (E)">
                    BAL
                  </span>
                </div>
              </div>

              {/* CENTER: 15 shift LEDs + Gear + Mode Text + Dual THR/BRK Micro-Bars */}
              <div className="f1-dial-mid">
                <div className="f1-rpm-strip" aria-hidden="true">
                  {Array.from({ length: 15 }, (_, i) => (
                    <span
                      key={i}
                      ref={(el) => {
                        rpmSegRefs.current[i] = el;
                      }}
                      className={`f1-rpm-led ${i < 5 ? 'led-green' : i < 10 ? 'led-red' : 'led-cyan'}`}
                      data-lit="false"
                    />
                  ))}
                </div>
                <span ref={gearRef} className="f1-dial-gear">N</span>
                <span ref={dialModeRef} className="f1-dial-mode" data-tone="amber">
                  BALANCED
                </span>
                <div className="f1-micro-pedals">
                  <div className="f1-micro-track" title="Throttle">
                    <div ref={throttleBarRef} className="f1-micro-fill fill-throttle" />
                  </div>
                  <div className="f1-micro-track" title="Brake">
                    <div ref={brakeBarRef} className="f1-micro-fill fill-brake" />
                  </div>
                </div>
                <div className="f1-mid-pills">
                  <span ref={overtakeBadgeRef} className="f1-overtake-pill" data-active="false" title="2026 Overtake / Deploy Push (Space)">
                    OT
                  </span>
                  <span ref={drsBadgeRef} className="f1-drs-pill" data-state="off" title="Close Active Aero (F) · Auto-opens in SM zones">
                    CM
                  </span>
                </div>
              </div>

              {/* RIGHT DIAL: SPEED + RPM circular gauge + magenta S MODE badge */}
              <div className="f1-dial-unit f1-dial-speed">
                <svg viewBox="0 0 84 84" className="f1-dial-svg" aria-hidden="true">
                  <circle
                    cx="42"
                    cy="42"
                    r="34"
                    className="f1-dial-track"
                    strokeDasharray="166.63 213.63"
                    transform="rotate(130 42 42)"
                  />
                  <circle
                    ref={rpmRingRef}
                    cx="42"
                    cy="42"
                    r="34"
                    className="f1-dial-arc f1-rpm-arc"
                    data-zone="normal"
                    strokeDasharray="166.63 213.63"
                    strokeDashoffset="166.63"
                    transform="rotate(130 42 42)"
                  />
                </svg>
                <div className="f1-dial-center">
                  <span ref={speedRef} className="f1-dial-speed-num">0</span>
                  <span className="f1-dial-unit-lbl">{unit}</span>
                </div>
                <span ref={smBadgeRef} className="f1-sm-badge" data-state="off">
                  CM
                </span>
              </div>
            </div>

            <div className="f1-dial-footer">
              <span className="f1-strat-pill" title="Engine Strategy Rotary (keys 1–9, 0)">
                STRAT {(snap.stratMode ?? 5) === 10 ? 0 : (snap.stratMode ?? 5)} · {snap.stratLabel ?? 'STD'}
              </span>
              <span className="f1-tyre-fitted">
                <i className="f1-tyre-dot" style={{ background: TYRE_DOT[snap.currentTyre] }} />
                {snap.currentTyre[0]} {Math.round(100 - snap.tyreWearPct)}%
                {typeof dmg.tyreTempC === 'number' && (() => {
                  const th = tyreTempColor(dmg.tyreTempC, snap.currentTyre);
                  return (
                    <span className="f1-tyre-temp-inline" style={{ color: th.color }}>
                      {Math.round(dmg.tyreTempC)}°
                    </span>
                  );
                })()}
              </span>
            </div>
          </div>
        </div>

        {/* BOTTOM RIGHT: Frosted Car Damage & 4-Corner Radial Tyre Wear MFD */}
        <div className="f1-hud-bottom-right">
          {showDamageDiagram && <F1DamagePanel dmg={dmg} compound={snap.currentTyre} />}
        </div>
      </div>
    </>
  );
};

const FlagBadge: React.FC<{
  flag: RaceFlag;
  incidentSector?: 1 | 2 | 3 | null;
  scPhase?: 'NONE' | 'DEPLOYED' | 'IN_THIS_LAP';
}> = ({ flag, incidentSector, scPhase }) => {
  if (flag === 'SC') {
    const label = scPhase === 'IN_THIS_LAP' ? 'SC IN THIS LAP' : 'SAFETY CAR';
    return (
      <span className="f1-flag-pill f1-flag-sc" role="status">
        <span className="f1-flag-icon">SC</span>
        <span>{label}</span>
      </span>
    );
  }
  if (flag === 'VSC') {
    return (
      <span className="f1-flag-pill f1-flag-vsc" role="status">
        <span className="f1-flag-icon">VSC</span>
        <span>VIRTUAL SAFETY CAR</span>
      </span>
    );
  }
  if (flag === 'YELLOW') {
    return (
      <span className="f1-flag-pill f1-flag-yellow" role="status">
        <span className="f1-flag-icon">{incidentSector ? `S${incidentSector}` : 'YEL'}</span>
        <span>{incidentSector ? `YELLOW · SECTOR ${incidentSector}` : 'YELLOW FLAG'}</span>
      </span>
    );
  }

  return (
    <span className="f1-flag-pill" role="img" aria-label={`${flag} flag`}>
      <svg width="42" height="24" viewBox="0 0 36 22" className="f1-flag-svg">
        {flag === 'BLUE' && (
          <>
            <rect width="36" height="22" rx="2" fill="#2563eb" stroke="#0f172a" strokeWidth="1.5" />
            <line x1="0" y1="22" x2="36" y2="0" stroke="#93c5fd" strokeWidth="3.5" />
            <text x="18" y="14" textAnchor="middle" fontSize="9" fontWeight="900" fill="#ffffff">BLU</text>
          </>
        )}
        {flag === 'RED' && (
          <>
            <rect width="36" height="22" rx="2" fill="#dc2626" stroke="#0f172a" strokeWidth="1.5" />
            <text x="18" y="14" textAnchor="middle" fontSize="9" fontWeight="900" fill="#ffffff">RED</text>
          </>
        )}
        {flag === 'BLACK_WHITE' && (
          <>
            <polygon points="0,0 36,0 0,22" fill="#0f172a" />
            <polygon points="36,0 36,22 0,22" fill="#ffffff" />
            <rect width="36" height="22" rx="2" fill="none" stroke="#0f172a" strokeWidth="1.6" />
          </>
        )}
        {flag === 'CHEQUERED' && (
          <>
            <rect width="36" height="22" rx="2" fill="#ffffff" stroke="#0f172a" strokeWidth="1.4" />
            {[0, 1, 2, 3, 4, 5].map((c) =>
              [0, 1, 2].map((r) =>
                (c + r) % 2 === 0 ? (
                  <rect key={`${c}-${r}`} x={c * 6} y={r * 7.33} width="6" height="7.33" fill="#0f172a" />
                ) : null
              )
            )}
          </>
        )}
      </svg>
    </span>
  );
};

function dmgColor(val: number): string {
  if (val >= 0.72) return '#dc2626';
  if (val >= 0.36) return '#f97316';
  if (val >= 0.12) return '#eab308';
  return '#22c55e';
}

function tyreTempColor(
  tempC: number,
  compound: CalmHudSnapshot['currentTyre']
): { color: string; label: 'COLD' | 'OPT' | 'WARM' | 'HOT' } {
  if (compound === 'WET') {
    if (tempC < 50) return { color: '#38bdf8', label: 'COLD' };
    if (tempC <= 82) return { color: '#22c55e', label: 'OPT' };
    if (tempC <= 95) return { color: '#f97316', label: 'WARM' };
    return { color: '#ef4444', label: 'HOT' };
  }
  if (compound === 'INTER') {
    if (tempC < 60) return { color: '#38bdf8', label: 'COLD' };
    if (tempC <= 92) return { color: '#22c55e', label: 'OPT' };
    if (tempC <= 105) return { color: '#f97316', label: 'WARM' };
    return { color: '#ef4444', label: 'HOT' };
  }
  if (tempC < 74) return { color: '#38bdf8', label: 'COLD' };
  if (tempC < 82) return { color: '#60a5fa', label: 'COLD' };
  if (tempC <= 106) return { color: '#22c55e', label: 'OPT' };
  if (tempC <= 116) return { color: '#f97316', label: 'WARM' };
  return { color: '#ef4444', label: 'HOT' };
}

const TyreWearRing: React.FC<{ wear: number; label: string }> = ({ wear, label }) => {
  const pct = Math.round(Math.max(0, Math.min(1, wear)) * 100);
  const r = 16;
  const circ = 2 * Math.PI * r;
  const dash = circ * Math.max(0, Math.min(1, 1 - wear));
  const color = dmgColor(wear);
  return (
    <div className="f1-tyre-ring-widget" aria-label={`${label} tyre wear ${pct}%`}>
      <svg width="42" height="42" viewBox="0 0 42 42">
        <circle cx="21" cy="21" r={r} fill="rgba(15,23,42,0.28)" stroke="rgba(255,255,255,0.22)" strokeWidth="3.2" />
        <circle
          cx="21"
          cy="21"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="3.2"
          strokeDasharray={`${dash} ${circ}`}
          strokeLinecap="round"
          transform="rotate(-90 21 21)"
        />
        <text x="21" y="24" textAnchor="middle" fontSize="10" fontWeight="700" fill="#f8fafc">
          {pct}%
        </text>
      </svg>
    </div>
  );
};

const F1DamagePanel: React.FC<{
  dmg: CalmHudSnapshot['damage'];
  compound: CalmHudSnapshot['currentTyre'];
}> = ({ dmg, compound }) => {
  const fwL = dmg.frontWingDamageL ?? dmg.frontWingDamage;
  const fwR = dmg.frontWingDamageR ?? dmg.frontWingDamage;
  const rw = dmg.rearWingDamage ?? 0;
  const spL = dmg.sidepodDamageL ?? 0;
  const spR = dmg.sidepodDamageR ?? 0;
  const floor = dmg.floorDamage ?? 0;
  const [sFL, sFR, sRL, sRR] = dmg.suspensionDamage ?? [0, 0, 0, 0];
  const [wFL, wFR, wRL, wRR] = dmg.tyreWearWheels ?? [0, 0, 0, 0];
  const flatSpot = dmg.tyreFlatSpot ?? 0;
  const thermal =
    typeof dmg.tyreTempC === 'number'
      ? tyreTempColor(dmg.tyreTempC, compound)
      : { color: '#22c55e', label: 'OPT' as const };
  const tyreFill = (s: number, w: number) =>
    dmg.puncture || Math.max(s, w, flatSpot * 0.8) >= 0.72 ? '#dc2626' : thermal.color;

  return (
    <div className="f1-card f1-damage-card-f125">
      <div className="f1-dmg-rings-col">
        <TyreWearRing wear={wFL} label="FL" />
        <TyreWearRing wear={wRL} label="RL" />
      </div>

      <svg width="68" height="114" viewBox="0 0 68 114" className="f1-damage-svg" aria-label="Car component damage diagram">
        {/* Flat stepped 2026 floor / underbody */}
        <path d="M22 30 L46 30 L48 82 L40 94 L28 94 L20 82 Z" fill="rgba(15,23,42,0.28)" stroke={dmgColor(floor)} strokeWidth="1.8" />
        {/* Sidepods L & R */}
        <path d="M16 38 L26 35 L26 70 L18 68 Z" fill={dmgColor(spL)} fillOpacity="0.80" stroke="rgba(255,255,255,0.28)" strokeWidth="0.9" />
        <path d="M52 38 L42 35 L42 70 L50 68 Z" fill={dmgColor(spR)} fillOpacity="0.80" stroke="rgba(255,255,255,0.28)" strokeWidth="0.9" />
        {/* Narrow 2026 nose & monocoque */}
        <path d="M31 12 L37 12 L39 42 L39 78 L29 78 L29 42 Z" fill={dmgColor(Math.max(floor * 0.6, dmg.overheatLevel * 0.5))} fillOpacity="0.65" stroke="rgba(248,250,252,0.75)" strokeWidth="1" />
        {/* Front wing L & R */}
        <path d="M6 10 L32 8 L32 16 L8 18 Z" fill={dmgColor(fwL)} stroke="rgba(15,23,42,0.55)" strokeWidth="0.8" />
        <path d="M62 10 L36 8 L36 16 L60 18 Z" fill={dmgColor(fwR)} stroke="rgba(15,23,42,0.55)" strokeWidth="0.8" />
        {/* Suspension wishbones */}
        <line x1="16" y1="25" x2="29" y2="28" stroke={dmgColor(sFL)} strokeWidth="2.6" />
        <line x1="52" y1="25" x2="39" y2="28" stroke={dmgColor(sFR)} strokeWidth="2.6" />
        <line x1="16" y1="84" x2="28" y2="82" stroke={dmgColor(sRL)} strokeWidth="2.6" />
        <line x1="52" y1="84" x2="40" y2="82" stroke={dmgColor(sRR)} strokeWidth="2.6" />
        {/* 2026 tyres colored by thermal window (cold=blue, opt=green, hot=red) */}
        <rect x="6" y="19" width="10" height="16" rx="2.5" fill={tyreFill(sFL, wFL)} stroke="rgba(255,255,255,0.45)" strokeWidth="0.9" />
        <rect x="52" y="19" width="10" height="16" rx="2.5" fill={tyreFill(sFR, wFR)} stroke="rgba(255,255,255,0.45)" strokeWidth="0.9" />
        <rect x="5" y="75" width="12" height="19" rx="2.5" fill={tyreFill(sRL, wRL)} stroke="rgba(255,255,255,0.45)" strokeWidth="0.9" />
        <rect x="51" y="75" width="12" height="19" rx="2.5" fill={tyreFill(sRR, wRR)} stroke="rgba(255,255,255,0.45)" strokeWidth="0.9" />
        {/* 3-element active rear wing */}
        <rect x="17" y="96" width="34" height="10" rx="2" fill={dmgColor(rw)} stroke="rgba(15,23,42,0.55)" strokeWidth="0.8" />
        <line x1="18" y1="101" x2="50" y2="101" stroke="rgba(15,23,42,0.45)" strokeWidth="1" />
      </svg>

      <div className="f1-dmg-rings-col">
        <TyreWearRing wear={wFR} label="FR" />
        <TyreWearRing wear={wRR} label="RR" />
      </div>

      {typeof dmg.tyreTempC === 'number' && (
        <div className="f1-dmg-temp-foot" style={{ color: dmg.puncture ? '#fca5a5' : thermal.color }}>
          <span className="f1-temp-dot" style={{ background: dmg.puncture ? '#ef4444' : thermal.color }} />
          {dmg.puncture ? 'PUNCTURE' : dmg.breakdownLabel ?? `TYRE ${Math.round(dmg.tyreTempC)}°C · ${thermal.label}`}
        </div>
      )}
    </div>
  );
};

function buildPitBanner(snap: CalmHudSnapshot): { label: string; tone: string } | null {
  if (snap.missedPitEntry && snap.pitState === 'ON_TRACK') {
    return { label: 'MISSED PIT ENTRY — STAY OUT', tone: 'tone-missed' };
  }
  if (snap.pitState === 'REQUESTED') {
    const d = snap.distanceToPitEntryM;
    const dist = d !== null ? ` · ${Math.round(d)}m` : '';
    const isUrgent = d !== null && d < 220;
    const turnLabel =
      snap.pitSide === 'right' ? 'KEEP RIGHT FOR PIT ROAD →' : '← KEEP LEFT FOR PIT ROAD';
    return {
      label: isUrgent ? `${turnLabel}${dist}` : `BOX THIS LAP — ${turnLabel}${dist}`,
      tone: isUrgent ? 'tone-urgent' : 'tone-amber',
    };
  }
  if (snap.pitState === 'ENTERING') {
    return {
      label: `PIT ENTRY ROAD — BRAKE TO ${snap.pitSpeedLimitKmh} KM/H BEFORE WHITE LINE`,
      tone: 'tone-amber',
    };
  }
  // FAST_LANE, BOX_TURN_IN, SERVICING, BOX_RELEASE render in the 60Hz F1 25 PIT LANE Broadcast Pod!
  return null;
}

const SteerSensToast: React.FC<{ sens?: number }> = ({ sens }) => {
  const prevRef = useRef<number | undefined>(sens);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (sens === undefined) return;
    if (prevRef.current !== undefined && prevRef.current !== sens) {
      setVisible(true);
      const id = window.setTimeout(() => setVisible(false), 1600);
      prevRef.current = sens;
      return () => window.clearTimeout(id);
    }
    prevRef.current = sens;
  }, [sens]);

  if (!visible || sens === undefined) return null;
  return (
    <div className="f1-chip" role="status">
      STEERING SENSITIVITY {sens} / 5
    </div>
  );
};

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function formatSignedDelta(sec: number | null): string {
  if (sec === null) return '--.---';
  const sign = sec > 0 ? '+' : '';
  return `${sign}${sec.toFixed(3)}`;
}

function formatLapTime(sec: number | null): string {
  if (sec === null) return '--:--.---';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(3).padStart(6, '0');
  return `${m}:${s}`;
}
