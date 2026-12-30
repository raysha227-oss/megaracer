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
  onRequestPit?: () => void;
  onToggleMute?: () => void;
  onCycleCamera?: () => void;
  onCycleNextTyre?: () => void;
  onSkipQualiStage?: () => void;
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
  onRequestPit,
  onToggleMute,
  onCycleCamera,
  onCycleNextTyre,
  onSkipQualiStage,
}) => {
  const [snap, setSnap] = useState<CalmHudSnapshot>(initialSnapshot);
  const [towerOpen, setTowerOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' && e.code !== 'Tab') return;
      if (e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      e.preventDefault();
      setTowerOpen((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const speedRef = useRef<HTMLSpanElement | null>(null);
  const gearRef = useRef<HTMLSpanElement | null>(null);
  const throttleBarRef = useRef<HTMLDivElement | null>(null);
  const throttlePctRef = useRef<HTMLSpanElement | null>(null);
  const brakeBarRef = useRef<HTMLDivElement | null>(null);
  const brakePctRef = useRef<HTMLSpanElement | null>(null);
  const ersBarRef = useRef<HTMLDivElement | null>(null);
  const ersPctRef = useRef<HTMLSpanElement | null>(null);
  const ersStateRef = useRef<HTMLSpanElement | null>(null);
  const overtakeBadgeRef = useRef<HTMLSpanElement | null>(null);
  const drsBadgeRef = useRef<HTMLSpanElement | null>(null);
  const offTrackBadgeRef = useRef<HTMLSpanElement | null>(null);
  const currLapRef = useRef<HTMLSpanElement | null>(null);
  const pitPodRef = useRef<HTMLDivElement | null>(null);
  const pitPodPhaseRef = useRef<HTMLSpanElement | null>(null);
  const pitPodTimerRef = useRef<HTMLSpanElement | null>(null);
  const pitPodPromptRef = useRef<HTMLSpanElement | null>(null);
  const pitPodBarRef = useRef<HTMLDivElement | null>(null);
  const pitPodLimitRef = useRef<HTMLSpanElement | null>(null);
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
      if (ersStateRef.current) {
        ersStateRef.current.textContent =
          f.ersActiveState === 'CHARGING' ? 'CHG' : f.ersActiveState === 'DEPLOYING' ? 'DEP' : 'BAL';
        ersStateRef.current.dataset.state = f.ersActiveState;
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
    });

    const unsubMirror = bridge.subscribeRearMirror((blips, count) => {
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
      const pad = 10;
      const iw = w - pad * 2;
      const ih = h - pad * 2;
      if (path && path.length > 4) {
        ctx.beginPath();
        for (let i = 0; i < path.length; i++) {
          const px = pad + path[i][0] * iw;
          const py = pad + path[i][1] * ih;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.34)';
        ctx.lineWidth = 6;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 3;
        ctx.stroke();

        // 2026 FIA Straight Mode (SM) zone overlays (red = DRY normal grip, blue = DAMP low grip)
        const mz = minimapZonesRef.current;
        const wx = weatherRef.current;
        if (mz && wx !== 'WET' && mz.sm.length > 0) {
          const nPts = path.length;
          ctx.strokeStyle = wx === 'DAMP' ? '#3b82f6' : '#ef4444';
          ctx.lineWidth = 3.2;
          ctx.lineCap = 'round';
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
              const zx = pad + path[idx][0] * iw;
              const zy = pad + path[idx][1] * ih;
              if (k === 0) ctx.moveTo(zx, zy);
              else ctx.lineTo(zx, zy);
            }
            ctx.stroke();
          }
          ctx.lineCap = 'butt';
        }

        // Start/finish tick at index 0
        const sx = pad + path[0][0] * iw;
        const sy = pad + path[0][1] * ih;
        const nx = pad + path[1][0] * iw;
        const ny = pad + path[1][1] * ih;
        const ddx = nx - sx;
        const ddy = ny - sy;
        const len = Math.max(1e-4, Math.hypot(ddx, ddy));
        const px = -ddy / len;
        const py = ddx / len;
        ctx.beginPath();
        ctx.moveTo(sx - px * 5, sy - py * 5);
        ctx.lineTo(sx + px * 5, sy + py * 5);
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2.2;
        ctx.stroke();

        // 2026 FIA Overtake Mode Detection (OT D) & Activation (OT A) green ticks
        if (mz) {
          const nPts = path.length;
          const drawOtTick = (otT: number | undefined) => {
            if (typeof otT !== 'number') return;
            const idx = Math.round(((otT % 1) + 1) % 1 * nPts) % nPts;
            const nIdx = (idx + 1) % nPts;
            const ax = pad + path[idx][0] * iw;
            const ay = pad + path[idx][1] * ih;
            const bx = pad + path[nIdx][0] * iw;
            const by = pad + path[nIdx][1] * ih;
            const tdx = bx - ax;
            const tdy = by - ay;
            const tl = Math.max(1e-4, Math.hypot(tdx, tdy));
            const tx = -tdy / tl;
            const ty = tdx / tl;
            ctx.beginPath();
            ctx.moveTo(ax - tx * 4, ay - ty * 4);
            ctx.lineTo(ax + tx * 4, ay + ty * 4);
            ctx.strokeStyle = '#10b981';
            ctx.lineWidth = 2.0;
            ctx.stroke();
          };
          drawOtTick(mz.otDetT);
          drawOtTick(mz.otActT);
        }

        for (let i = 0; i < count; i++) {
          const d = dots[i];
          const dx = pad + (d.x ?? 0.5) * iw;
          const dy = pad + (d.y ?? 0.5) * ih;
          ctx.beginPath();
          ctx.arc(dx, dy, d.isPlayer ? 4.2 : 2.5, 0, Math.PI * 2);
          ctx.fillStyle = d.isPlayer ? '#ef4444' : d.retired ? '#64748b' : d.colorHex;
          ctx.fill();
          if (d.isPlayer) {
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 1.4;
            ctx.stroke();
          }
        }
      } else {
        const cx = w * 0.5;
        const cy = h * 0.5;
        const r = Math.min(w, h) * 0.38;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.22)';
        ctx.lineWidth = 4;
        ctx.stroke();
        for (let i = 0; i < count; i++) {
          const d = dots[i];
          const ang = d.t * Math.PI * 2 - Math.PI * 0.5;
          const dx = cx + Math.cos(ang) * r;
          const dy = cy + Math.sin(ang) * r;
          ctx.beginPath();
          ctx.arc(dx, dy, d.isPlayer ? 4.2 : 2.5, 0, Math.PI * 2);
          ctx.fillStyle = d.isPlayer ? '#ef4444' : d.retired ? '#64748b' : d.colorHex;
          ctx.fill();
        }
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
  const showDamageDiagram =
    dmg.puncture ||
    Boolean(dmg.breakdownLabel) ||
    dmg.frontWingDamage >= 0.06 ||
    (dmg.frontWingDamageL ?? 0) >= 0.06 ||
    (dmg.frontWingDamageR ?? 0) >= 0.06 ||
    (dmg.rearWingDamage ?? 0) >= 0.06 ||
    (dmg.sidepodDamageL ?? 0) >= 0.06 ||
    (dmg.sidepodDamageR ?? 0) >= 0.06 ||
    (dmg.floorDamage ?? 0) >= 0.06 ||
    maxSusp >= 0.06 ||
    (dmg.tyreFlatSpot ?? 0) >= 0.25 ||
    dmg.overheatLevel >= 0.55;

  const pitBanner = buildPitBanner(snap);
  // Hide GREEN flag after launch transition (show only actionable flags / VSC / SC / Chequered)
  const showFlag = snap.flag !== 'NONE' && snap.flag !== 'GREEN';

  return (
    <>
      <canvas ref={tagsCanvasRef} className="f1-tags-canvas" aria-hidden="true" />

      <div className="f1-hud-root" aria-live="polite">
        {/* TOP LEFT: Compact Dark F1 Tower + Left-Side Flags & Inline Penalty Pill */}
        <div className="f1-hud-top-left">
          <div className="f1-left-row">
            <div className="f1-tower-shell">
              <div className="f1-tower-hdr">
                <span className="mr-brand-pill-sm" title="MR Mega Racer">MR</span>
                <span className="f1-tower-mode">
                  {snap.sessionMode === 'RACE'
                    ? 'RACE'
                    : snap.sessionMode === 'QUALIFYING'
                      ? (snap.qualiPhase ?? 'Q1')
                      : 'PRAC'}
                </span>
                <span className="f1-tower-lap">
                  L{snap.lap}/{snap.totalLaps}
                </span>
              </div>

              {snap.timingTower && snap.timingTower.length > 0 && (() => {
                const rows = snap.timingTower;
                const pIdx = Math.max(0, rows.findIndex((r) => r.isPlayer));
                const winStart = Math.max(0, Math.min(rows.length - 3, pIdx - 1));
                const miniRows = rows.slice(winStart, winStart + 3);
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
                    {miniRows.map((row) => (
                      <div
                        key={row.code}
                        className={`f1-mt-row ${row.isPlayer ? 'is-player' : ''} ${row.inDangerZone ? 'is-danger' : ''} ${row.eliminated ? 'is-eliminated' : ''}`}
                      >
                        <span className="f1-mt-pos">{row.pos}</span>
                        <i className="f1-mt-bar" style={{ background: row.teamHex }} />
                        <span className="f1-mt-code">{row.code}</span>
                        <span className="f1-mt-gap">{fmtRowVal(row)}</span>
                      </div>
                    ))}
                    <button
                      type="button"
                      className="f1-mt-toggle"
                      onClick={() => setTowerOpen((v) => !v)}
                      aria-expanded={towerOpen}
                      title="Toggle full standings (Tab)"
                    >
                      {towerOpen ? 'HIDE' : 'GRID'} <kbd>TAB</kbd>
                    </button>
                  </div>
                );
              })()}
            </div>

            {/* Compact Flag & Inline Penalty Badges tucked neatly beside the tower (zero top-center clutter!) */}
            <div className="f1-left-alerts">
              {showFlag && (
                <FlagBadge
                  flag={snap.flag}
                  incidentSector={snap.incidentSector}
                  scPhase={snap.scPhase}
                />
              )}
              {snap.greenClearActive && snap.flag === 'GREEN' && (
                <span className="f1-chip chip-green-clear">GREEN · TRACK CLEAR</span>
              )}
              {snap.sessionMode === 'QUALIFYING' && snap.qualiRunState === 'OUT_LAP' && (
                <span
                  className="f1-chip"
                  style={{ background: '#0ea5e9', color: '#ffffff' }}
                >
                  OUT LAP · RECHARGE
                </span>
              )}
              {snap.sessionMode === 'QUALIFYING' && snap.qualiRunState === 'FLYING' && (
                <span
                  className="f1-chip"
                  style={{ background: '#7c3aed', color: '#ffffff' }}
                >
                  FLYING LAP
                </span>
              )}
              {snap.lappingCarAheadCode && snap.flag === 'GREEN' && (
                <span className="f1-chip chip-blue-ahead">BLUE · LAPPING {snap.lappingCarAheadCode}</span>
              )}
              {snap.noOvertakeWarning && (
                <span
                  className={`f1-chip ${
                    snap.noOvertakeWarning.includes('GIVE BACK') || snap.noOvertakeWarning.startsWith('DO NOT')
                      ? 'chip-no-ot-crit'
                      : 'chip-no-ot'
                  }`}
                >
                  {snap.noOvertakeWarning}
                </span>
              )}
              {snap.timePenaltySec > 0 && (
                <span className="f1-pen-pill">+{snap.timePenaltySec}s</span>
              )}
              {snap.weather !== 'DRY' && (
                <span className={`f1-chip weather-${snap.weather.toLowerCase()}`}>{snap.weather}</span>
              )}
              <span ref={offTrackBadgeRef} className="f1-chip chip-offtrack" data-active="false">
                OFF TRACK
              </span>
              {snap.vscDeltaSec !== null && (
                <span className={`f1-chip ${snap.vscDeltaSec >= 0 ? 'chip-vsc-ok' : 'chip-penalty'}`}>
                  VSC {snap.vscDeltaSec >= 0 ? '+' : ''}{snap.vscDeltaSec.toFixed(1)}s
                </span>
              )}
              {snap.autopilotActive && <span className="f1-chip chip-autopilot">AUTO</span>}
              {snap.lapInvalidated && !snap.autopilotActive && <span className="f1-chip chip-invalid">DEL</span>}
              {snap.trackLimitWarnings > 0 && (
                <span className="f1-chip chip-limits">TL {snap.trackLimitWarnings}/3</span>
              )}
            </div>
          </div>

          {towerOpen && snap.timingTower && snap.timingTower.length > 0 && (
            <div className="f1-timing-drawer-dark" aria-label="Live timing standings">
              <div className="f1-tt-header-dark">
                <span>BEST {formatLapTime(snap.playerBestLapSec ?? null)}</span>
                <span>
                  {snap.sessionMode === 'QUALIFYING' ? `${snap.qualiPhase ?? 'Q1'} P1` : 'FL'}{' '}
                  {formatLapTime(snap.sessionMode === 'QUALIFYING' ? snap.fastestQualiSec : snap.fastestLapSec)}
                </span>
              </div>
              {snap.timingTower.map((row, i, arr) => {
                const cutPos = snap.sessionMode === 'QUALIFYING' ? snap.qualiCutPosition ?? null : null;
                const showCutLine =
                  cutPos !== null &&
                  row.pos > cutPos &&
                  (i === 0 || arr[i - 1].pos <= cutPos);
                return (
                  <React.Fragment key={row.code}>
                    {showCutLine && (
                      <div className="f1-tt-cut-line">
                        KNOCKOUT ZONE — TOP {cutPos}
                      </div>
                    )}
                    {!showCutLine && i > 0 && row.pos - arr[i - 1].pos > 1 && <div className="f1-tt-sep-dark" />}
                    <div
                      className={`f1-tt-row-dark ${row.isPlayer ? 'is-player' : ''} ${row.inDangerZone ? 'is-danger' : ''} ${row.eliminated ? 'is-eliminated' : ''}`}
                    >
                      <span className="f1-tt-pos">{row.pos}</span>
                      <i className="f1-tt-bar" style={{ background: row.teamHex }} />
                      <span className="f1-tt-code">{row.isPlayer ? `${row.code}*` : row.code}</span>
                      <span className="f1-tt-time">
                        {row.eliminated
                          ? 'OUT'
                          : row.retired
                            ? 'DNF'
                            : row.inPit
                              ? 'PIT'
                              : row.pos === 1 && row.bestLapSec !== null
                                ? formatLapTime(row.bestLapSec)
                                : row.gapSec !== null
                                  ? `+${row.gapSec.toFixed(1)}`
                                  : '--'}
                      </span>
                    </div>
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>

        {/* TOP CENTER: Completely Open Sky during normal driving (Start Lights / Pit Pod / Pit Banner only!) */}
        <div className="f1-hud-top-center">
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
          {snap.stewardNotice && (
            <div className={`f1-steward-notice tone-${snap.stewardNotice.tone}`} role="status">
              <span className="f1-steward-tag">FIA STEWARDS</span>
              <span>{snap.stewardNotice.text}</span>
            </div>
          )}
          {snap.rewards.lastRewardBanner && (
            <div className="f1-reward-toast">{snap.rewards.lastRewardBanner}</div>
          )}
          <SteerSensToast sens={snap.steerSensitivity} />
        </div>

        {/* Fixed-position proximity radar (auto-hides cleanly with zero layout jump!) */}
        <div ref={rearMirrorWrapRef} className="f1-rear-mirror-wrap" data-active="false" aria-label="Proximity radar">
          <canvas ref={rearCanvasRef} width={132} height={132} />
        </div>

        {/* TOP RIGHT: Minimal F1-Style Dark Timing Box (3 thin sector bars + Pos/Current + Best/Int + Delta) */}
        <div className="f1-hud-top-right">
          <div className="f1-timing-box-dark">
            <div className="f1-sector-bars-thin" aria-hidden="true">
              {([0, 1, 2] as const).map((idx) => (
                <i key={idx} className={`f1-sb-seg sb-${snap.sectorStatuses[idx].toLowerCase()}`} />
              ))}
            </div>
            <div className="f1-tb-row">
              <span className="f1-tb-pos">
                {snap.position}<small>/{snap.totalCars}</small>
              </span>
              <span ref={currLapRef} className="f1-tb-time">0:00.000</span>
            </div>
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
            {snap.sessionMode !== 'RACE' && snap.lapDeltaSec !== null && (
              <div className={`f1-tb-row f1-tb-delta ${snap.lapDeltaSec <= 0 ? 'good' : 'warn'}`}>
                <span>DELTA</span>
                <span>{formatSignedDelta(snap.lapDeltaSec)}</span>
              </div>
            )}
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
              title="Skip remaining laps in this Qualifying stage"
            >
              SKIP {snap.qualiPhase ?? 'Q1'} →
            </button>
          )}

          {showDamageDiagram && <F1DamagePanel dmg={dmg} />}
        </div>

        {/* BOTTOM LEFT: Compact Field Map + Radio Subtitle + Minimal BOX / RADIO Bar */}
        <div className="f1-hud-bottom-left">
          <div className="f1-field-map" title="Live 2D circuit map layout">
            <canvas ref={minimapCanvasRef} width={116} height={92} />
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

        {/* BOTTOM RIGHT: Compact Speed, Gear, 15-LED RPM, THR/BRK/ERS & 2026 SM/OT Pills */}
        <div className="f1-hud-bottom-right">
          <div className="f1-card f1-telemetry-cluster">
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

            <div className="f1-speed-gear-row">
              <div className="f1-speed-block">
                <span ref={speedRef} className="f1-speed-num">0</span>
                <span className="f1-speed-unit">{unit}</span>
              </div>
              <div className="f1-gear-block">
                <span className="f1-label">GEAR</span>
                <span ref={gearRef} className="f1-gear-num">N</span>
              </div>
            </div>

            <div className="f1-pedal-row">
              <span className="f1-bar-label">THR</span>
              <div className="f1-bar-track">
                <div ref={throttleBarRef} className="f1-bar-fill fill-throttle" />
              </div>
              <span ref={throttlePctRef} className="f1-bar-pct">0%</span>
            </div>

            <div className="f1-pedal-row">
              <span className="f1-bar-label">BRK</span>
              <div className="f1-bar-track">
                <div ref={brakeBarRef} className="f1-bar-fill fill-brake" />
              </div>
              <span ref={brakePctRef} className="f1-bar-pct">0%</span>
            </div>

            <div className="f1-pedal-row">
              <span className="f1-bar-label">ERS</span>
              <div className="f1-bar-track">
                <div ref={ersBarRef} className="f1-bar-fill fill-ers" data-state="BALANCED" />
              </div>
              <span ref={ersPctRef} className="f1-bar-pct">90%</span>
            </div>

            <div className="f1-cluster-footer">
              <span ref={ersStateRef} className="f1-ers-state-pill" data-state="BALANCED" title="Cycle ERS Mode (E)">
                BAL
              </span>
              <span className="f1-strat-pill" title="Engine Strategy Rotary (keys 1–9, 0)">
                STRAT {(snap.stratMode ?? 5) === 10 ? 0 : (snap.stratMode ?? 5)} · {snap.stratLabel ?? 'STD'}
              </span>
              <span ref={drsBadgeRef} className="f1-drs-pill" data-state="off" title="Close Active Aero (F) · Auto-opens in SM zones">
                CM
              </span>
              <span ref={overtakeBadgeRef} className="f1-overtake-pill" data-active="false" title="2026 Overtake / Deploy Push (Space)">
                OT
              </span>
              <span className="f1-tyre-fitted">
                <i className="f1-tyre-dot" style={{ background: TYRE_DOT[snap.currentTyre] }} />
                {snap.currentTyre[0]} {Math.round(100 - snap.tyreWearPct)}%
              </span>
            </div>
          </div>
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
  if (flag === 'VSC' || flag === 'SC') {
    const secTxt = incidentSector ? ` · S${incidentSector}` : '';
    const label =
      flag === 'VSC'
        ? `VSC${secTxt}`
        : scPhase === 'IN_THIS_LAP'
          ? 'SC IN THIS LAP'
          : `SC${secTxt}`;
    return <span className="f1-flag-pill f1-flag-sc">{label}</span>;
  }

  return (
    <span className="f1-flag-pill" role="img" aria-label={`${flag} flag`}>
      <svg width="36" height="22" viewBox="0 0 36 22" className="f1-flag-svg">
        {flag === 'YELLOW' && (
          <>
            <rect width="36" height="22" rx="2" fill="#facc15" />
            <text x="18" y="14" textAnchor="middle" fontSize="9" fontWeight="900" fill="#713f12">
              {incidentSector ? `YS${incidentSector}` : 'YEL'}
            </text>
          </>
        )}
        {flag === 'BLUE' && (
          <>
            <rect width="36" height="22" rx="2" fill="#2563eb" />
            <line x1="0" y1="22" x2="36" y2="0" stroke="#93c5fd" strokeWidth="3" />
            <text x="18" y="14" textAnchor="middle" fontSize="9" fontWeight="900" fill="#ffffff">BLU</text>
          </>
        )}
        {flag === 'RED' && (
          <>
            <rect width="36" height="22" rx="2" fill="#dc2626" />
            <text x="18" y="14" textAnchor="middle" fontSize="9" fontWeight="900" fill="#ffffff">RED</text>
          </>
        )}
        {flag === 'BLACK_WHITE' && (
          <>
            <polygon points="0,0 36,0 0,22" fill="#0f172a" />
            <polygon points="36,0 36,22 0,22" fill="#ffffff" />
            <rect width="36" height="22" rx="2" fill="none" stroke="#334155" strokeWidth="1" />
          </>
        )}
        {flag === 'CHEQUERED' && (
          <>
            <rect width="36" height="22" rx="2" fill="#ffffff" />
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

const F1DamagePanel: React.FC<{ dmg: CalmHudSnapshot['damage'] }> = ({ dmg }) => {
  const fwL = dmg.frontWingDamageL ?? dmg.frontWingDamage;
  const fwR = dmg.frontWingDamageR ?? dmg.frontWingDamage;
  const rw = dmg.rearWingDamage ?? 0;
  const spL = dmg.sidepodDamageL ?? 0;
  const spR = dmg.sidepodDamageR ?? 0;
  const floor = dmg.floorDamage ?? 0;
  const [sFL, sFR, sRL, sRR] = dmg.suspensionDamage ?? [0, 0, 0, 0];
  const flatSpot = dmg.tyreFlatSpot ?? 0;

  const lines: Array<{ text: string; crit: boolean }> = [];
  if (dmg.breakdownLabel) lines.push({ text: dmg.breakdownLabel, crit: true });
  if (dmg.puncture) lines.push({ text: 'PUNCTURE — BOX NOW', crit: true });
  if (Math.max(fwL, fwR) >= 0.25) lines.push({ text: `FRONT WING ${Math.round(Math.max(fwL, fwR) * 100)}%`, crit: Math.max(fwL, fwR) >= 0.65 });
  if (rw >= 0.2) lines.push({ text: `REAR WING ${Math.round(rw * 100)}%`, crit: rw >= 0.65 });
  if (Math.max(spL, spR) >= 0.2) lines.push({ text: `SIDEPOD ${Math.round(Math.max(spL, spR) * 100)}%`, crit: Math.max(spL, spR) >= 0.65 });
  if (floor >= 0.2) lines.push({ text: `FLOOR ${Math.round(floor * 100)}%`, crit: floor >= 0.65 });
  const maxS = Math.max(sFL, sFR, sRL, sRR);
  if (maxS >= 0.2) lines.push({ text: `SUSPENSION ${Math.round(maxS * 100)}%`, crit: maxS >= 0.7 });
  if (flatSpot >= 0.28) lines.push({ text: `FLAT SPOT ${Math.round(flatSpot * 100)}%`, crit: flatSpot >= 0.7 });
  if (dmg.overheatLevel >= 0.62) lines.push({ text: 'ENGINE OVERHEAT', crit: dmg.overheatLevel >= 0.85 });

  return (
    <div className="f1-card f1-damage-card">
      <svg width="58" height="96" viewBox="0 0 58 96" className="f1-damage-svg" aria-label="Car component damage diagram">
        {/* Floor / monocoque spine */}
        <path d="M24 16 L34 16 L36 74 L22 74 Z" fill={dmgColor(floor)} stroke="#0f172a" strokeWidth="1" />
        {/* Front wing L & R */}
        <rect x="7" y="8" width="21" height="7" rx="1.5" fill={dmgColor(fwL)} stroke="#0f172a" strokeWidth="1" />
        <rect x="30" y="8" width="21" height="7" rx="1.5" fill={dmgColor(fwR)} stroke="#0f172a" strokeWidth="1" />
        {/* Nose cone */}
        <path d="M26 10 L32 10 L33 28 L25 28 Z" fill="#cbd5e1" stroke="#0f172a" strokeWidth="1" />
        {/* Suspension wishbones */}
        <line x1="15" y1="24" x2="25" y2="26" stroke={dmgColor(sFL)} strokeWidth="2.6" />
        <line x1="43" y1="24" x2="33" y2="26" stroke={dmgColor(sFR)} strokeWidth="2.6" />
        <line x1="15" y1="70" x2="23" y2="69" stroke={dmgColor(sRL)} strokeWidth="2.8" />
        <line x1="43" y1="70" x2="35" y2="69" stroke={dmgColor(sRR)} strokeWidth="2.8" />
        {/* Wheels / tyres */}
        <rect x="7" y="18" width="8" height="14" rx="2" fill={dmgColor(Math.max(sFL, flatSpot * 0.8))} stroke="#0f172a" strokeWidth="1" />
        <rect x="43" y="18" width="8" height="14" rx="2" fill={dmgColor(Math.max(sFR, flatSpot * 0.8))} stroke="#0f172a" strokeWidth="1" />
        <rect x="6" y="62" width="10" height="16" rx="2" fill={dmgColor(sRL)} stroke="#0f172a" strokeWidth="1" />
        <rect x="42" y="62" width="10" height="16" rx="2" fill={dmgColor(sRR)} stroke="#0f172a" strokeWidth="1" />
        {/* Sidepods L & R */}
        <path d="M16 36 L24 34 L24 60 L18 58 Z" fill={dmgColor(spL)} stroke="#0f172a" strokeWidth="1" />
        <path d="M42 36 L34 34 L34 60 L40 58 Z" fill={dmgColor(spR)} stroke="#0f172a" strokeWidth="1" />
        {/* Rear wing */}
        <rect x="13" y="81" width="32" height="8" rx="1.5" fill={dmgColor(rw)} stroke="#0f172a" strokeWidth="1" />
      </svg>
      <div className="f1-damage-list">
        {lines.map((l, i) => (
          <div key={i} className={l.crit ? 'dmg-crit' : 'dmg-warn'}>
            {l.text}
          </div>
        ))}
        {typeof dmg.tyreTempC === 'number' && (
          <div className="dmg-temp">TYRE {Math.round(dmg.tyreTempC)}°C</div>
        )}
      </div>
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
  if (sec === null) return '--.--';
  const sign = sec > 0 ? '+' : '';
  return `${sign}${sec.toFixed(2)}s`;
}

function formatLapTime(sec: number | null): string {
  if (sec === null) return '--:--.---';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(3).padStart(6, '0');
  return `${m}:${s}`;
}
