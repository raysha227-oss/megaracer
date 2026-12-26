import React, { useEffect, useRef, useState } from 'react';
import type {
  CalmHudSnapshot,
  FastHudFrame,
  HudBridge,
  RaceFlag,
  SectorStatus,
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
}

const TYRE_DOT: Record<TyreCompound, string> = {
  SOFT: '#dc2626',
  MEDIUM: '#eab308',
  HARD: '#f8fafc',
  INTER: '#16a34a',
  WET: '#2563eb',
};

const SECTOR_CLASS: Record<SectorStatus, string> = {
  NONE: 'sector-none',
  SLOWER: 'sector-slower',
  PERSONAL_BEST: 'sector-pb',
  OVERALL_BEST: 'sector-ob',
};

export const F1BroadcastHud: React.FC<F1BroadcastHudProps> = ({
  bridge,
  initialSnapshot,
  unit = 'KM/H',
  onRequestPit,
  onToggleMute,
  onCycleCamera,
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
  const cornerCueRef = useRef<HTMLDivElement | null>(null);
  const cornerCueArrowRef = useRef<HTMLSpanElement | null>(null);
  const cornerCueTextRef = useRef<HTMLSpanElement | null>(null);
  const pitPodRef = useRef<HTMLDivElement | null>(null);
  const pitPodPhaseRef = useRef<HTMLSpanElement | null>(null);
  const pitPodTimerRef = useRef<HTMLSpanElement | null>(null);
  const pitPodPromptRef = useRef<HTMLSpanElement | null>(null);
  const pitPodBarRef = useRef<HTMLDivElement | null>(null);
  const pitPodLimitRef = useRef<HTMLSpanElement | null>(null);
  const rpmSegRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const rearMirrorWrapRef = useRef<HTMLDivElement | null>(null);
  const rearCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const tagsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const syncTagsSize = () => {
      const c = tagsCanvasRef.current;
      if (!c) return;
      c.width = window.innerWidth;
      c.height = window.innerHeight;
    };
    syncTagsSize();
    window.addEventListener('resize', syncTagsSize);

    const unsubCalm = bridge.subscribeCalm(setSnap);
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
        ersStateRef.current.textContent = f.ersActiveState;
        ersStateRef.current.dataset.state = f.ersActiveState;
      }
      if (overtakeBadgeRef.current) {
        overtakeBadgeRef.current.dataset.active = f.overtakeActive ? 'true' : 'false';
      }
      if (drsBadgeRef.current) {
        const state = f.drsActive ? 'open' : f.drsAvailable ? 'avail' : 'off';
        drsBadgeRef.current.dataset.state = state;
        drsBadgeRef.current.textContent = state === 'open' ? 'DRS OPEN' : state === 'avail' ? 'DRS [F]' : 'DRS';
      }
      if (offTrackBadgeRef.current) {
        offTrackBadgeRef.current.dataset.active = f.offTrack ? 'true' : 'false';
      }
      if (currLapRef.current && f.currentLapSec !== undefined) {
        currLapRef.current.textContent = formatLapTime(f.currentLapSec);
      }

      // Live 60Hz Corner Turn-In Visual Cue (hidden inside pit lane!)
      const cue = f.upcomingCorner;
      const inPit = f.pitState === 'FAST_LANE' || f.pitState === 'BOX_TURN_IN' || f.pitState === 'SERVICING' || f.pitState === 'BOX_RELEASE';
      if (cornerCueRef.current) {
        const active = Boolean(cue && cue.active && !inPit);
        cornerCueRef.current.dataset.active = active ? 'true' : 'false';
        if (active && cue) {
          cornerCueRef.current.dataset.stage = cue.stage;
          if (cornerCueArrowRef.current) {
            cornerCueArrowRef.current.textContent = cue.direction === 'LEFT' ? '◀' : '▶';
          }
          if (cornerCueTextRef.current) {
            cornerCueTextRef.current.textContent =
              cue.stage === 'TURN_IN'
                ? `TURN ${cue.direction} NOW`
                : cue.stage === 'BRAKE'
                  ? `BRAKE · ${cue.direction} ${cue.distanceM}m`
                  : `${cue.direction} IN ${cue.distanceM}m`;
          }
        }
      }

      // Live 60Hz F1 25 PIT LANE Broadcast Pod (zero React re-renders!)
      const ps = f.pitState;
      const showPitPod = ps === 'FAST_LANE' || ps === 'BOX_TURN_IN' || ps === 'SERVICING' || ps === 'BOX_RELEASE';
      if (pitPodRef.current) {
        pitPodRef.current.dataset.active = showPitPod ? 'true' : 'false';
        if (showPitPod) {
          const limit = f.pitSpeedLimitKmh ?? 80;
          const sideKey = f.pitSide === 'left' ? 'A' : 'D';
          const sideArrow = f.pitSide === 'left' ? '<<<' : '>>>';
          if (pitPodLimitRef.current) {
            pitPodLimitRef.current.textContent = f.pitSpeedingPenalty
              ? `SPEEDING +5s · LIMIT ${limit}`
              : `LIMITER ${limit} KM/H`;
          }
          if (ps === 'FAST_LANE') {
            const cd = f.pitTurnInCountdownSec ?? 3.0;
            const inPurple = cd <= 0.35 && cd >= -0.24;
            pitPodRef.current.dataset.tone = inPurple ? 'purple' : 'cyan';
            if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = inPurple ? 'TURN IN NOW!' : 'PIT BOX TURN-IN';
            if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = `${Math.max(0, cd).toFixed(2)}s`;
            if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = `PRESS [${sideKey}] OR [P] ${sideArrow}`;
            if (pitPodBarRef.current) {
              pitPodBarRef.current.style.transform = `scaleX(${clamp01(cd / 2.6)})`;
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
            pitPodRef.current.dataset.tone = 'green';
            if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = 'SERVICING TYRES';
            if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = `${Math.max(0, f.pitTimerSec ?? 0).toFixed(1)}s`;
            if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = 'HOLD POSITION — CREW WORKING';
            if (pitPodBarRef.current) pitPodBarRef.current.style.transform = `scaleX(${clamp01((f.pitTimerSec ?? 0) / 3.0)})`;
          } else if (ps === 'BOX_RELEASE') {
            pitPodRef.current.dataset.tone = 'cyan';
            if (pitPodPhaseRef.current) pitPodPhaseRef.current.textContent = 'PIT EXIT LAUNCH';
            if (pitPodTimerRef.current) pitPodTimerRef.current.textContent = `${Math.round(displaySpeed)}`;
            if (pitPodPromptRef.current) pitPodPromptRef.current.textContent = 'ACCELERATE FULL PAST EXIT LINE';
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
      // Clean circular track-progress radar showing exact staggered field distribution!
      const cx = w * 0.5;
      const cy = h * 0.5;
      const r = Math.min(w, h) * 0.40;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.32)';
      ctx.lineWidth = 4;
      ctx.stroke();
      // Start/finish tick at top
      ctx.beginPath();
      ctx.moveTo(cx, cy - r - 5);
      ctx.lineTo(cx, cy - r + 5);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
      for (let i = 0; i < count; i++) {
        const d = dots[i];
        const ang = d.t * Math.PI * 2 - Math.PI * 0.5;
        const dx = cx + Math.cos(ang) * r;
        const dy = cy + Math.sin(ang) * r;
        ctx.beginPath();
        ctx.arc(dx, dy, d.isPlayer ? 4.2 : 2.6, 0, Math.PI * 2);
        ctx.fillStyle = d.isPlayer ? '#ef4444' : d.retired ? '#64748b' : d.colorHex;
        ctx.fill();
        if (d.isPlayer) {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.stroke();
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
        {/* TOP LEFT: MR Emblem, Session, Position, Lap & Calm 2 Hz Timing */}
        <div className="f1-hud-top-left">
          <div className="f1-card f1-timing-strip">
            <span className="mr-brand-pill" title="MR Mega Racer">MR</span>
            <div className="f1-divider" />
            <div className="f1-stat">
              <span className="f1-label">
                {snap.sessionMode === 'RACE' ? 'RACE' : `PROV ${snap.sessionMode === 'QUALIFYING' ? 'QUALI' : 'PRAC'}`}
              </span>
              <span className="f1-value f1-pos">
                P{snap.position}
                <small>/{snap.totalCars}</small>
              </span>
            </div>
            <div className="f1-divider" />
            <div className="f1-stat">
              <span className="f1-label">LAP</span>
              <span className="f1-value">
                {snap.lap}
                <small>/{snap.totalLaps}</small>
              </span>
            </div>
            <div className="f1-divider" />
            <div className="f1-stat">
              <span className="f1-label">CURRENT</span>
              <span ref={currLapRef} className="f1-value">0:00.000</span>
            </div>
            <div className="f1-divider" />
            <div className="f1-stat">
              <span className="f1-label">{snap.sessionMode === 'RACE' ? 'INTERVAL' : 'GAP P1'}</span>
              <span className="f1-value">
                {snap.intervalAheadSec === null
                  ? snap.position === 1 ? 'LEADER' : '--'
                  : `+${snap.intervalAheadSec.toFixed(2)}s`}
              </span>
            </div>
            <div className="f1-divider" />
            <div className="f1-stat">
              <span className="f1-label">DELTA</span>
              <span
                className={`f1-value ${
                  snap.lapDeltaSec === null
                    ? ''
                    : snap.lapDeltaSec <= 0
                      ? 'text-good'
                      : 'text-warn'
                }`}
              >
                {formatSignedDelta(snap.lapDeltaSec)}
              </span>
            </div>
          </div>

          <div className="f1-card f1-sectors-card">
            <div className="f1-sectors-row">
              {([0, 1, 2] as const).map((idx) => (
                <div key={idx} className={`f1-sector-pill ${SECTOR_CLASS[snap.sectorStatuses[idx]]}`}>
                  <span className="f1-sector-name">SECTOR {idx + 1}</span>
                  <span className="f1-sector-time">
                    {snap.sectorTimesSec[idx] === null ? '--.---' : snap.sectorTimesSec[idx]!.toFixed(3)}
                  </span>
                </div>
              ))}
            </div>
            <div className="f1-bests-row">
              <span>
                <strong>BEST</strong> {formatLapTime(snap.playerBestLapSec ?? null)}
              </span>
              <span>
                <strong>{snap.sessionMode === 'QUALIFYING' ? 'P1 QUALI' : 'FASTEST'}</strong>{' '}
                {formatLapTime(snap.sessionMode === 'QUALIFYING' ? snap.fastestQualiSec : snap.fastestLapSec)}
              </span>
            </div>
          </div>

          {snap.timingTower && snap.timingTower.length > 0 && (() => {
            const rows = snap.timingTower;
            const pIdx = Math.max(0, rows.findIndex((r) => r.isPlayer));
            const winStart = Math.max(0, Math.min(rows.length - 3, pIdx - 1));
            const battleRows = rows.slice(winStart, winStart + 3);
            const fmtRowVal = (row: typeof rows[number]) =>
              row.retired
                ? 'DNF'
                : row.inPit
                  ? 'PIT'
                  : row.outLap
                    ? 'OUT'
                    : row.pos === 1 && row.bestLapSec !== null
                      ? formatLapTime(row.bestLapSec)
                      : row.gapSec !== null
                        ? `+${row.gapSec.toFixed(3)}`
                        : '--';
            return (
              <>
                <div className="f1-card f1-battle-bar" aria-label="Battle bar">
                  {battleRows.map((row) => (
                    <span
                      key={row.code}
                      className={`f1-battle-item ${row.isPlayer ? 'is-player' : ''}`}
                    >
                      <span className="f1-battle-pos">P{row.pos}</span>
                      <i className="f1-battle-dot" style={{ background: row.teamHex }} />
                      <span className="f1-battle-code">{row.code}</span>
                      {row.retired || row.inPit || row.outLap ? (
                        <span className="f1-battle-gap">{fmtRowVal(row)}</span>
                      ) : row.gapSec !== null && row.pos > 1 ? (
                        <span className="f1-battle-gap">+{row.gapSec.toFixed(1)}</span>
                      ) : row.pos === 1 && row.bestLapSec !== null ? (
                        <span className="f1-battle-gap">{formatLapTime(row.bestLapSec)}</span>
                      ) : null}
                    </span>
                  ))}
                  <button
                    type="button"
                    className="f1-battle-toggle"
                    onClick={() => setTowerOpen((v) => !v)}
                    aria-expanded={towerOpen}
                    title="Toggle standings (Tab)"
                  >
                    {towerOpen ? 'HIDE' : 'GRID'} <kbd>TAB</kbd>
                  </button>
                </div>

                {towerOpen && (
                  <div className="f1-card f1-timing-drawer" aria-label="Live timing standings">
                    {rows.map((row, i) => (
                      <React.Fragment key={row.code}>
                        {i > 0 && row.pos - rows[i - 1].pos > 1 && <div className="f1-tt-sep" />}
                        <div className={`f1-tt-row ${row.isPlayer ? 'is-player' : ''}`}>
                          <span className="f1-tt-pos">{row.pos}</span>
                          <i className="f1-tt-bar" style={{ background: row.teamHex }} />
                          <span className="f1-tt-code">{row.isPlayer ? `${row.code}*` : row.code}</span>
                          <span className="f1-tt-time">{fmtRowVal(row)}</span>
                        </div>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </>
            );
          })()}
        </div>

        {/* TOP CENTER: ACC-Style Proximity Radar + Corner Turn-In Visual Cue + Start Lights + Flag */}
        <div className="f1-hud-top-center">
          <div ref={rearMirrorWrapRef} className="f1-rear-mirror-wrap" data-active="false" aria-label="Proximity radar">
            <canvas ref={rearCanvasRef} width={136} height={136} />
          </div>

          <div ref={cornerCueRef} className="f1-corner-cue" data-active="false" data-stage="APPROACH" role="status">
            <span ref={cornerCueArrowRef} className="f1-corner-cue-arrow">▶</span>
            <span ref={cornerCueTextRef} className="f1-corner-cue-text">RIGHT IN 120m</span>
          </div>

          {snap.startLightsState.phase !== 'HIDDEN' && (
            <div className={`f1-start-lights-pod ${snap.startLightsState.phase === 'GO' ? 'go' : ''}`}>
              <span className="f1-start-bulbs" aria-hidden="true">
                {[0, 1, 2, 3, 4].map((i) => {
                  const cls =
                    snap.startLightsState.phase === 'GO'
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
          )}

          <div className="f1-badges-row">
            {showFlag && <FlagBadge flag={snap.flag} />}
            <span className={`f1-chip weather-${snap.weather.toLowerCase()}`}>{snap.weather}</span>
            <span ref={offTrackBadgeRef} className="f1-chip chip-offtrack" data-active="false">
              OFF TRACK
            </span>
            {snap.vscDeltaSec !== null && (
              <span className={`f1-chip ${snap.vscDeltaSec >= 0 ? 'chip-vsc-ok' : 'chip-penalty'}`}>
                VSC DELTA {snap.vscDeltaSec >= 0 ? '+' : ''}{snap.vscDeltaSec.toFixed(2)}s
              </span>
            )}
            {snap.autopilotActive && (
              <span className="f1-chip chip-autopilot">AUTOPILOT — LAP NOT COUNTED</span>
            )}
            {snap.lapInvalidated && !snap.autopilotActive && (
              <span className="f1-chip chip-invalid">LAP DELETED — TRACK LIMITS</span>
            )}
            {snap.timePenaltySec > 0 && (
              <span className="f1-chip chip-penalty">+{snap.timePenaltySec}s PENALTY</span>
            )}
            {snap.trackLimitWarnings > 0 && (
              <span className="f1-chip chip-limits">TRACK LIMITS {snap.trackLimitWarnings}/3</span>
            )}
          </div>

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
          {snap.rewards.lastRewardBanner && (
            <div className="f1-reward-toast">{snap.rewards.lastRewardBanner}</div>
          )}
          <SteerSensToast sens={snap.steerSensitivity} />
        </div>

        {/* TOP RIGHT: Targets, Perf Chip & Damage */}
        <div className="f1-hud-top-right">
          <div className="f1-card f1-targets-card">
            <div className="f1-target-line">
              <span className="f1-label">TARGET POSITION</span>
              <span className={`f1-target-val ${snap.targets.positionTargetMet ? 'text-good' : ''}`}>
                P{snap.targets.targetPosition}
              </span>
            </div>
            <div className="f1-target-line">
              <span className="f1-label">TARGET LAP</span>
              <span className={`f1-target-val ${snap.targets.lapTargetMet ? 'text-good' : ''}`}>
                {formatLapTime(snap.targets.targetLapTimeSec)}
              </span>
            </div>
            {snap.rewards.pitStopBonusSec < 0 && (
              <div className="f1-target-bonus">
                PIT CREW BONUS {snap.rewards.pitStopBonusSec.toFixed(2)}s
              </div>
            )}
          </div>

          <button
            type="button"
            className="f1-card f1-perf-chip"
            onClick={(e) => {
              e.currentTarget.blur();
              onCycleCamera?.();
            }}
            title="Click or press C to cycle camera (Follow / T-Cam / Cockpit)"
            style={{ pointerEvents: 'auto', cursor: 'pointer' }}
          >
            {snap.cameraLabel} · {snap.powerMode} · {snap.fpsDisplay} FPS ({snap.frameMsDisplay.toFixed(1)} ms)
          </button>

          {showDamageDiagram && <F1DamagePanel dmg={dmg} />}
        </div>

        {/* BOTTOM LEFT: Compact Field Map + Race Engineer Radio + Tight Single-Key Control Card */}
        <div className="f1-hud-bottom-left">
          <div className="f1-field-map" title="Live field distribution around circuit">
            <canvas ref={minimapCanvasRef} width={86} height={86} />
          </div>
          {snap.radioMessage && (
            <div className={`f1-card f1-radio-card priority-${snap.radioMessage.priority}`}>
              <div className="f1-radio-header">
                <span className="f1-radio-tag">RACE ENGINEER</span>
                <button
                  type="button"
                  className="f1-icon-btn"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onToggleMute?.();
                  }}
                >
                  {snap.engineerMuted ? 'SOUND OFF' : 'SOUND ON'}
                </button>
              </div>
              <p className="f1-radio-text">{snap.radioMessage.text}</p>
            </div>
          )}

          <div className="f1-card f1-controls-strip">
            <div className="f1-ctrl-item">
              <span className="f1-key">N</span>
              <span className="f1-ctrl-label">TYRE</span>
              <span className="f1-ctrl-value">
                <i className="f1-tyre-dot" style={{ background: TYRE_DOT[snap.nextTyre] }} />
                {snap.nextTyre}
              </span>
            </div>
            <div className="f1-ctrl-item">
              <span className="f1-key">-/=</span>
              <span className="f1-ctrl-label">BATTERY</span>
              <span className="f1-ctrl-value">{snap.ersMode}</span>
            </div>
            <div className="f1-ctrl-item">
              <span className="f1-key">B</span>
              <span className="f1-ctrl-label">BIAS</span>
              <span className="f1-ctrl-value">{snap.brakeBiasPct}%</span>
            </div>
            <div className="f1-ctrl-item">
              <span className="f1-key">T</span>
              <span className="f1-ctrl-label">TC/ABS</span>
              <span className="f1-ctrl-value">{snap.tcAbsLevel}</span>
            </div>
            <div className="f1-ctrl-item">
              <span className="f1-key">F</span>
              <span className="f1-ctrl-label">DRS</span>
              <span className="f1-ctrl-value">{snap.drsActive ? 'OPEN' : snap.drsAvailable ? 'RDY' : 'OFF'}</span>
            </div>
            <button
              type="button"
              className={`f1-box-btn ${snap.pitState === 'REQUESTED' ? 'active' : ''}`}
              onClick={(e) => {
                e.currentTarget.blur();
                onRequestPit?.();
              }}
            >
              <span className="f1-key">P</span>
              {snap.pitState === 'REQUESTED' ? 'BOX REQ' : 'BOX'}
            </button>
          </div>
        </div>

        {/* BOTTOM RIGHT: Speed, Gear, 15-LED RPM, Green Throttle, Red Brake, DRS & Live Battery */}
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
              <span className="f1-bar-label">THROTTLE</span>
              <div className="f1-bar-track">
                <div ref={throttleBarRef} className="f1-bar-fill fill-throttle" />
              </div>
              <span ref={throttlePctRef} className="f1-bar-pct">0%</span>
            </div>

            <div className="f1-pedal-row">
              <span className="f1-bar-label">BRAKE</span>
              <div className="f1-bar-track">
                <div ref={brakeBarRef} className="f1-bar-fill fill-brake" />
              </div>
              <span ref={brakePctRef} className="f1-bar-pct">0%</span>
            </div>

            <div className="f1-pedal-row">
              <span className="f1-bar-label">BATTERY</span>
              <div className="f1-bar-track">
                <div ref={ersBarRef} className="f1-bar-fill fill-ers" data-state="BALANCED" />
              </div>
              <span ref={ersPctRef} className="f1-bar-pct">90%</span>
            </div>

            <div className="f1-cluster-footer">
              <span ref={ersStateRef} className="f1-ers-state-pill" data-state="BALANCED">
                BALANCED
              </span>
              <span ref={drsBadgeRef} className="f1-drs-pill" data-state="off">
                DRS
              </span>
              <span ref={overtakeBadgeRef} className="f1-overtake-pill" data-active="false">
                OVERTAKE
              </span>
              <span className="f1-tyre-fitted">
                <i className="f1-tyre-dot" style={{ background: TYRE_DOT[snap.currentTyre] }} />
                {snap.currentTyre} · {Math.round(100 - snap.tyreWearPct)}%
              </span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

const FlagBadge: React.FC<{ flag: RaceFlag }> = ({ flag }) => {
  if (flag === 'VSC' || flag === 'SC') {
    return <span className="f1-flag-pill f1-flag-sc">{flag === 'VSC' ? 'VSC' : 'SC'}</span>;
  }

  return (
    <span className="f1-flag-pill" role="img" aria-label={`${flag} flag`}>
      <svg width="36" height="22" viewBox="0 0 36 22" className="f1-flag-svg">
        {flag === 'YELLOW' && (
          <>
            <rect width="36" height="22" rx="2" fill="#facc15" />
            <text x="18" y="14" textAnchor="middle" fontSize="9" fontWeight="900" fill="#713f12">YEL</text>
          </>
        )}
        {flag === 'BLUE' && (
          <>
            <rect width="36" height="22" rx="2" fill="#2563eb" />
            <line x1="0" y1="22" x2="36" y2="0" stroke="#93c5fd" strokeWidth="3" />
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
