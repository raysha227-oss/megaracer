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
}) => {
  const [snap, setSnap] = useState<CalmHudSnapshot>(initialSnapshot);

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
  const rpmSegRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const rearCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const tagsCanvasRef = useRef<HTMLCanvasElement | null>(null);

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
      if (gearRef.current) gearRef.current.textContent = f.gear === 0 ? 'N' : String(f.gear);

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
      drawRearMirror2D(ctx, c.width, c.height, blips, count);
    });

    const unsubTags = bridge.subscribeDriverTags((tags, count) => {
      const c = tagsCanvasRef.current;
      if (!c) return;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      drawDriverTags2D(ctx, c.width, c.height, tags, count);
    });

    return () => {
      window.removeEventListener('resize', syncTagsSize);
      unsubCalm();
      unsubFast();
      unsubMirror();
      unsubTags();
    };
  }, [bridge, unit]);

  const hasWarning =
    snap.damage.puncture ||
    Boolean(snap.damage.breakdownLabel) ||
    snap.damage.frontWingDamage >= 0.3 ||
    snap.damage.overheatLevel >= 0.78;

  const pitBanner = buildPitBanner(snap);
  // Hide GREEN flag after launch transition (show only actionable flags / VSC / SC / Chequered)
  const showFlag = snap.flag !== 'NONE' && snap.flag !== 'GREEN';

  return (
    <>
      <canvas ref={tagsCanvasRef} className="f1-tags-canvas" aria-hidden="true" />

      <div className="f1-hud-root" aria-live="polite">
        {/* TOP LEFT: Session, Position, Lap & Calm 2 Hz Timing */}
        <div className="f1-hud-top-left">
          <div className="f1-card f1-timing-strip">
            <div className="f1-stat">
              <span className="f1-label">{snap.sessionMode}</span>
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
              <span className="f1-label">INTERVAL</span>
              <span className="f1-value">
                {snap.intervalAheadSec === null ? 'LEADER' : `+${snap.intervalAheadSec.toFixed(2)}s`}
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
                <strong>FASTEST LAP</strong> {formatLapTime(snap.fastestLapSec)}
              </span>
              <span>
                <strong>QUALIFYING BEST</strong> {formatLapTime(snap.fastestQualiSec)}
              </span>
            </div>
          </div>
        </div>

        {/* TOP CENTER: Narrow 2D Rear Mirror + Start Lights Pod + Crisp Actionable Flag Badge */}
        <div className="f1-hud-top-center">
          <div className="f1-rear-mirror-wrap" aria-label="Proximity radar">
            <canvas ref={rearCanvasRef} width={148} height={64} />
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
            {snap.autopilotActive && (
              <span className="f1-chip chip-autopilot">AUTOPILOT — LAP NOT COUNTED</span>
            )}
            {snap.lapInvalidated && !snap.autopilotActive && (
              <span className="f1-chip chip-invalid">LAP INVALIDATED</span>
            )}
            {snap.timePenaltySec > 0 && (
              <span className="f1-chip chip-penalty">+{snap.timePenaltySec}s PENALTY</span>
            )}
            {snap.trackLimitWarnings > 0 && (
              <span className="f1-chip chip-limits">TRACK LIMITS {snap.trackLimitWarnings}/3</span>
            )}
          </div>

          {pitBanner && <div className={`f1-pit-banner ${pitBanner.tone}`}>{pitBanner.label}</div>}
          {snap.rewards.lastRewardBanner && (
            <div className="f1-reward-toast">{snap.rewards.lastRewardBanner}</div>
          )}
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

          <div className="f1-card f1-perf-chip">
            {snap.cameraLabel} · {snap.powerMode} · {snap.fpsDisplay} FPS ({snap.frameMsDisplay.toFixed(1)} ms)
          </div>

          {hasWarning && (
            <div className="f1-card f1-damage-card">
              {snap.damage.breakdownLabel && <div className="dmg-crit">{snap.damage.breakdownLabel}</div>}
              {snap.damage.puncture && <div className="dmg-crit">TYRE PUNCTURE — BOX NOW</div>}
              {snap.damage.frontWingDamage >= 0.3 && <div className="dmg-warn">FRONT WING DAMAGE</div>}
              {snap.damage.overheatLevel >= 0.78 && <div className="dmg-warn">ENGINE OVERHEATING</div>}
            </div>
          )}
        </div>

        {/* BOTTOM LEFT: Race Engineer Radio + Tight Single-Key Control Card */}
        <div className="f1-hud-bottom-left">
          {snap.radioMessage && (
            <div className={`f1-card f1-radio-card priority-${snap.radioMessage.priority}`}>
              <div className="f1-radio-header">
                <span className="f1-radio-tag">RACE ENGINEER</span>
                <button type="button" className="f1-icon-btn" onClick={onToggleMute}>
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
            <button
              type="button"
              className={`f1-box-btn ${snap.pitState === 'REQUESTED' ? 'active' : ''}`}
              onClick={onRequestPit}
            >
              <span className="f1-key">P</span>
              {snap.pitState === 'REQUESTED' ? 'BOX REQ' : 'BOX'}
            </button>
          </div>
        </div>

        {/* BOTTOM RIGHT: Speed, Gear, 15-LED RPM, Green Throttle, Red Brake & Live Battery */}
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

function buildPitBanner(snap: CalmHudSnapshot): { label: string; tone: string } | null {
  if (snap.pitState === 'REQUESTED') {
    const dist =
      snap.distanceToPitEntryM !== null ? ` · ${Math.round(snap.distanceToPitEntryM)}m` : '';
    const turnDir = snap.pitSide === 'right' ? 'RIGHT' : 'LEFT';
    return { label: `BOX THIS LAP — TURN ${turnDir}${dist}`, tone: 'tone-amber' };
  }
  if (snap.pitState === 'ENTERING') {
    return { label: 'ENTERING PIT LANE — BRAKE FOR LIMIT LINE', tone: 'tone-amber' };
  }
  if (snap.pitState === 'AUTO_DRIVE_IN') {
    return { label: `AUTO-LIMITER ${snap.pitSpeedLimitKmh} KM/H — DRIVING TO BOX`, tone: 'tone-blue' };
  }
  if (snap.pitState === 'SERVICING') {
    return { label: `PIT STOP ${Math.max(0, snap.pitTimerSec).toFixed(1)}s`, tone: 'tone-green' };
  }
  if (snap.pitState === 'AUTO_DRIVE_OUT') {
    return { label: `PIT EXIT AUTO-LIMITER ${snap.pitSpeedLimitKmh} KM/H`, tone: 'tone-blue' };
  }
  return null;
}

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
