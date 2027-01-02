import React, { useEffect, useMemo, useRef, useState } from 'react';
import tracksJson from './data/tracks2026_detailed.json';
import teamsJson from './data/teams2026.json';
import { CIRCUITS_2026 } from './hub/circuitPreviews2026';
import {
  SessionHub,
  type QualifyingGridSlot,
  type SessionLaunchConfig,
  type TeamIdentity,
} from './hub/SessionHub';
import { F1BroadcastHud } from './hud/F1BroadcastHud';
import { createHudBridge, type AiDifficulty, type CalmHudSnapshot, type PowerMode } from './hud/hudTypes';
import { F1GameEngine } from './engine/gameEngine';
import type { FullTeamEntry } from './ai/raceControl';
import type { TrackData2026 } from './track/trackRuntime2026';

const ALL_TRACKS = tracksJson.tracks as unknown as TrackData2026[];
const ALL_TEAMS = teamsJson.teams as unknown as FullTeamEntry[];
const TEAM_IDENTITIES = teamsJson.teams as unknown as TeamIdentity[];

interface FinishSummary {
  sessionMode: SessionLaunchConfig['sessionMode'];
  standings: Array<{
    pos: number;
    code: string;
    name: string;
    team: string;
    bestLap: number | null;
    penaltySec?: number;
    retired: boolean;
    isPlayer: boolean;
    qualiEliminatedIn?: 'Q1' | 'Q2' | null;
  }>;
  qualifyingGrid?: QualifyingGridSlot[];
  qualiPlayerEliminated?: boolean;
  pointsMultiplier: number;
}

export function App() {
  const isDebugCam = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('debugCam') === '1';
  }, []);

  const [activeSession, setActiveSession] = useState<SessionLaunchConfig | null>(() => {
    if (!isDebugCam) return null;
    return {
      sessionMode: 'PRACTICE',
      track: CIRCUITS_2026[2] ?? CIRCUITS_2026[0],
      team: TEAM_IDENTITIES[1] ?? TEAM_IDENTITIES[0],
      driver: (TEAM_IDENTITIES[1] ?? TEAM_IDENTITIES[0]).drivers[0],
      raceLength: 'QUICK',
      lapsToRun: 99,
      startingGridMode: 'CUSTOM',
      customGridPosition: 10,
      unit: 'KM/H',
      haloMode: 'hidden',
      powerMode: 'BALANCED',
      assistMode: 'BALANCED',
      tcAbsLevel: 'LOW',
      aiDifficulty: 'REAL',
      mouseSteering: false,
      engineerMuted: true,
    };
  });

  const [sessionNonce, setSessionNonce] = useState(0);
  const [lastPrefs, setLastPrefs] = useState<Pick<SessionLaunchConfig, 'sessionMode' | 'track' | 'team' | 'driver' | 'lapsToRun' | 'startingGridMode' | 'customGridPosition' | 'unit' | 'haloMode' | 'powerMode' | 'assistMode' | 'tcAbsLevel' | 'aiDifficulty' | 'mouseSteering' | 'engineerMuted'> | null>(null);
  const [qualifyingGridsByTrack, setQualifyingGridsByTrack] = useState<Record<string, QualifyingGridSlot[]>>({});
  const [finishSummary, setFinishSummary] = useState<FinishSummary | null>(null);

  if (!activeSession) {
    return (
      <SessionHub
        teams={TEAM_IDENTITIES}
        defaultSession={lastPrefs?.sessionMode}
        defaultTrackId={lastPrefs?.track.id}
        defaultTeamId={lastPrefs?.team.id}
        defaultDriverId={lastPrefs?.driver.id}
        defaultLaps={lastPrefs?.sessionMode === 'RACE' ? lastPrefs.lapsToRun : undefined}
        defaultStartingGridMode={lastPrefs?.startingGridMode}
        defaultCustomGridPos={lastPrefs?.customGridPosition}
        defaultUnit={lastPrefs?.unit}
        defaultHaloMode={lastPrefs?.haloMode}
        defaultPowerMode={lastPrefs?.powerMode}
        defaultAssistMode={lastPrefs?.assistMode ?? 'BALANCED'}
        defaultTcAbsLevel={lastPrefs?.tcAbsLevel}
        defaultAiDifficulty={lastPrefs?.aiDifficulty ?? 'REAL'}
        defaultMouseSteering={false}
        defaultMuted={lastPrefs?.engineerMuted}
        qualifyingGridsByTrack={qualifyingGridsByTrack}
        onStartSession={(cfg) => {
          setLastPrefs({
            sessionMode: cfg.sessionMode,
            track: cfg.track,
            team: cfg.team,
            driver: cfg.driver,
            lapsToRun: cfg.lapsToRun,
            startingGridMode: cfg.startingGridMode,
            customGridPosition: cfg.customGridPosition,
            unit: cfg.unit,
            haloMode: 'hidden',
            powerMode: cfg.powerMode,
            assistMode: cfg.assistMode,
            tcAbsLevel: cfg.tcAbsLevel,
            aiDifficulty: cfg.aiDifficulty,
            mouseSteering: false,
            engineerMuted: cfg.engineerMuted,
          });
          setFinishSummary(null);
          setSessionNonce((n) => n + 1);
          setActiveSession(cfg);
        }}
      />
    );
  }

  return (
    <GameViewport
      key={`${activeSession.track.id}-${activeSession.sessionMode}-${sessionNonce}`}
      config={activeSession}
      debugCam={isDebugCam}
      qualifyingGrid={qualifyingGridsByTrack[activeSession.track.id]}
      finishSummary={finishSummary}
      onRestartSession={() => {
        setFinishSummary(null);
        setSessionNonce((n) => n + 1);
      }}
      onSessionFinish={(summary) => {
        if (summary.qualifyingGrid && summary.qualifyingGrid.length > 0) {
          setQualifyingGridsByTrack((prev) => ({
            ...prev,
            [activeSession.track.id]: summary.qualifyingGrid!,
          }));
        }
        setFinishSummary(summary);
      }}
      onStartRaceFromQuali={() => {
        setFinishSummary(null);
        setSessionNonce((n) => n + 1);
        setActiveSession({
          ...activeSession,
          sessionMode: 'RACE',
          raceLength: 'QUICK',
          lapsToRun: lastPrefs?.sessionMode === 'RACE' ? lastPrefs.lapsToRun : 5,
          startingGridMode: 'QUALI',
        });
      }}
      onExitToHub={() => {
        setFinishSummary(null);
        setActiveSession(null);
      }}
    />
  );
}

const DEBUG_LABELS = ['SIDE ORTHO', 'TOP ORTHO', 'FRONT ORTHO', 'T-CAM', 'COCKPIT CAM', 'FOLLOW CAM'];

const GameViewport: React.FC<{
  config: SessionLaunchConfig;
  debugCam: boolean;
  qualifyingGrid?: QualifyingGridSlot[];
  finishSummary: FinishSummary | null;
  onRestartSession: () => void;
  onSessionFinish: (s: FinishSummary) => void;
  onStartRaceFromQuali: () => void;
  onExitToHub: () => void;
}> = ({
  config,
  debugCam,
  qualifyingGrid,
  finishSummary,
  onRestartSession,
  onSessionFinish,
  onStartRaceFromQuali,
  onExitToHub,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<F1GameEngine | null>(null);
  const bridge = useMemo(() => createHudBridge(), []);
  const [initialSnap, setInitialSnap] = useState<CalmHudSnapshot | null>(null);
  const [paused, setPaused] = useState(false);
  const [powerMode, setPowerMode] = useState<PowerMode>(config.powerMode);
  const [assistMode, setAssistMode] = useState<'EASY' | 'BALANCED' | 'SIM'>(config.assistMode);
  const [tcAbsLevel, setTcAbsLevel] = useState<'OFF' | 'LOW' | 'HIGH'>(
    config.tcAbsLevel ?? (config.assistMode === 'SIM' ? 'OFF' : config.assistMode === 'EASY' ? 'HIGH' : 'LOW')
  );
  const [aiDifficulty, setAiDifficulty] = useState<AiDifficulty>(config.aiDifficulty ?? 'REAL');
  const [briefingOpen, setBriefingOpen] = useState<boolean>(
    !debugCam && (config.sessionMode === 'RACE' || config.sessionMode === 'QUALIFYING')
  );
  const [startingTyre, setStartingTyre] = useState<'SOFT' | 'MEDIUM' | 'HARD' | 'INTER' | 'WET'>(
    config.sessionMode === 'QUALIFYING' ? 'SOFT' : 'MEDIUM'
  );
  const [runFormationLap, setRunFormationLap] = useState<boolean>(config.sessionMode === 'RACE');

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;
    const trackData = ALL_TRACKS.find((t) => t.id === config.track.id) ?? ALL_TRACKS[0];

    const engine = new F1GameEngine({
      container: el,
      config,
      trackData,
      teams: ALL_TEAMS,
      qualifyingGrid,
      bridge,
      debugCam,
      callbacks: {
        onPauseChange: (p) => setPaused(p),
        onSessionFinish,
      },
    });
    engineRef.current = engine;
    setInitialSnap(engine.getInitialSnapshot());

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [config, debugCam, bridge]);

  const handlePowerMode = (pm: PowerMode) => {
    setPowerMode(pm);
    engineRef.current?.setPowerMode(pm);
  };
  const handleAssistMode = (am: 'EASY' | 'BALANCED' | 'SIM') => {
    setAssistMode(am);
    engineRef.current?.setAssistMode(am);
  };
  const handleTcAbsLevel = (lvl: 'OFF' | 'LOW' | 'HIGH') => {
    setTcAbsLevel(lvl);
    engineRef.current?.setTcAbsLevel(lvl);
  };
  const handleAiDifficulty = (diff: AiDifficulty) => {
    setAiDifficulty(diff);
    engineRef.current?.setAiDifficulty(diff);
  };

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: '#cbd5e1' }}>
      <div ref={mountRef} style={{ position: 'absolute', inset: 0 }} />

      {debugCam && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            pointerEvents: 'none',
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gridTemplateRows: 'repeat(2, 1fr)',
            zIndex: 25,
          }}
        >
          {DEBUG_LABELS.map((lbl) => (
            <div
              key={lbl}
              style={{
                border: '1px solid rgba(15,23,42,0.22)',
                padding: '6px 8px',
                font: '800 11px Inter, sans-serif',
                color: '#0f172a',
              }}
            >
              <span style={{ background: 'rgba(255,255,255,0.88)', padding: '2px 6px', borderRadius: 4 }}>
                {lbl}
              </span>
            </div>
          ))}
        </div>
      )}

      {!debugCam && initialSnap && (
        <F1BroadcastHud
          bridge={bridge}
          initialSnapshot={initialSnap}
          unit={config.unit}
          onRequestPit={() => engineRef.current?.requestPitToggle()}
          onToggleMute={() => engineRef.current?.toggleMute()}
          onCycleCamera={() => engineRef.current?.cycleCamera()}
          onCycleNextTyre={() => engineRef.current?.cycleNextTyre()}
          onSkipQualiStage={() => engineRef.current?.skipQualiStage()}
          onSkipFormationLap={() => engineRef.current?.skipFormationLap()}
        />
      )}

      {briefingOpen && !debugCam && initialSnap && (
        <div className="f1-briefing-overlay" role="dialog" aria-modal="true" aria-label="Pre-Session Briefing">
          <div className="f1-briefing-card">
            <div className="f1-briefing-header">
              <div>
                <div className="f1-briefing-kicker">
                  R{config.track.round} · {config.sessionMode === 'RACE' ? 'PRE-RACE GRID BRIEFING' : 'QUALIFYING BRIEFING'}
                </div>
                <h2>{config.track.name}</h2>
              </div>
              <div className="f1-briefing-wx">
                <span className={`f1-wx-badge wx-${(initialSnap.weather ?? 'DRY').toLowerCase()}`}>
                  {initialSnap.weather ?? 'DRY'}
                </span>
                <span>AIR {initialSnap.airTempC ?? 24}°C</span>
                <span>TRACK {initialSnap.trackTempC ?? 36}°C</span>
                <span>RAIN {initialSnap.rainChancePct ?? 0}%</span>
              </div>
            </div>

            <div className="f1-briefing-label">
              SELECT STARTING TYRE COMPOUND
            </div>
            <div className="f1-tyre-picker-row">
              {([
                { id: 'SOFT', letter: 'S', color: '#ef4444', grip: 'MAX GRIP', stint: 'SHORT STINT' },
                { id: 'MEDIUM', letter: 'M', color: '#facc15', grip: 'BALANCED', stint: 'MED STINT' },
                { id: 'HARD', letter: 'H', color: '#f8fafc', grip: 'DURABLE', stint: 'LONG STINT' },
                { id: 'INTER', letter: 'I', color: '#22c55e', grip: 'DAMP TRACK', stint: 'INTERMEDIATE' },
                { id: 'WET', letter: 'W', color: '#3b82f6', grip: 'HEAVY RAIN', stint: 'FULL WET' },
              ] as const).map((ty) => {
                const wx = initialSnap.weather ?? 'DRY';
                const isRec =
                  wx === 'WET'
                    ? ty.id === 'WET'
                    : wx === 'DAMP'
                      ? ty.id === 'INTER'
                      : config.sessionMode === 'QUALIFYING'
                        ? ty.id === 'SOFT'
                        : ty.id === 'MEDIUM';
                return (
                  <button
                    key={ty.id}
                    type="button"
                    className={`f1-tyre-choice ${startingTyre === ty.id ? 'active' : ''}`}
                    onClick={() => setStartingTyre(ty.id)}
                  >
                    {isRec && <span className="f1-tyre-rec">REC</span>}
                    <span className="f1-tyre-ring" style={{ borderColor: ty.color, color: ty.color }}>
                      {ty.letter}
                    </span>
                    <strong>{ty.id}</strong>
                    <small>{ty.grip}</small>
                    <small className="f1-tyre-stint">{ty.stint}</small>
                  </button>
                );
              })}
            </div>

            <div className="f1-briefing-actions">
              {config.sessionMode === 'RACE' && (
                <button
                  type="button"
                  className={`f1-btn ${runFormationLap ? 'f1-btn-toggle-on' : ''}`}
                  onClick={() => setRunFormationLap((v) => !v)}
                >
                  Formation Lap: {runFormationLap ? 'ON' : 'OFF'}
                </button>
              )}
              <button
                type="button"
                className="f1-btn f1-btn-primary"
                onClick={() => {
                  engineRef.current?.confirmPreGridBriefing({
                    startingCompound: startingTyre,
                    runFormationLap: config.sessionMode === 'RACE' && runFormationLap,
                  });
                  setBriefingOpen(false);
                }}
              >
                {config.sessionMode === 'RACE'
                  ? runFormationLap
                    ? 'Start Formation Lap →'
                    : 'Lights Out! Start Race →'
                  : 'Start Qualifying →'}
              </button>
            </div>
          </div>
        </div>
      )}

      {paused && !debugCam && (
        <div className="f1-pause-overlay" role="dialog" aria-modal="true" aria-label="Paused">
          <div className="f1-modal-card">
            <h2>Paused · MR Mega Racer</h2>
            <p className="f1-modal-sub">
              R{config.track.round} {config.track.name} · GPU rendering halted to keep fans quiet.
            </p>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
              <div>
                <span className="f1-label" style={{ display: 'block', marginBottom: 6 }}>
                  DRIVING FEEL (ZERO STEERING ASSIST)
                </span>
                <div className="hub-segmented">
                  {([
                    ['EASY', 'Smooth Grip'],
                    ['BALANCED', 'FIA Standard'],
                    ['SIM', 'Pro Sim'],
                  ] as const).map(([am, label]) => (
                    <button
                      key={am}
                      type="button"
                      className={assistMode === am ? 'active' : ''}
                      onClick={() => handleAssistMode(am)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="f1-label" style={{ display: 'block', marginBottom: 6 }}>
                  TC / ABS
                </span>
                <div className="hub-segmented">
                  {([
                    ['OFF', 'Off'],
                    ['LOW', 'Low'],
                    ['HIGH', 'High'],
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={tcAbsLevel === val ? 'active' : ''}
                      onClick={() => handleTcAbsLevel(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="f1-label" style={{ display: 'block', marginBottom: 6 }}>
                  AI PACE
                </span>
                <div className="hub-segmented">
                  {([
                    ['INTERMEDIATE', 'Intermediate'],
                    ['PRO', 'Pro'],
                    ['REAL', 'Real F1'],
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={aiDifficulty === val ? 'active' : ''}
                      onClick={() => handleAiDifficulty(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="f1-label" style={{ display: 'block', marginBottom: 6 }}>
                  POWER MODE
                </span>
                <div className="hub-segmented">
                  {(['SILENT', 'BALANCED', 'SHARP'] as const).map((pm) => (
                    <button
                      key={pm}
                      type="button"
                      className={powerMode === pm ? 'active' : ''}
                      onClick={() => handlePowerMode(pm)}
                    >
                      {pm === 'SILENT' ? 'Silent 45' : pm === 'SHARP' ? 'Sharp' : 'Balanced 60'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="f1-key-ref-grid">
              <span><strong>WASD / Arrows:</strong> Drive (<strong>Shift:</strong> Launch Clutch / 64% Throttle)</span>
              <span><strong>S / Down (from stop):</strong> Reverse Gear (R)</span>
              <span><strong>Space:</strong> ERS Overtake / Deploy Push</span>
              <span><strong>E:</strong> Cycle ERS Mode (Harvest / Balanced / Deploy)</span>
              <span><strong>1–9 / 0:</strong> Engine Strat Rotary (1–10)</span>
              <span><strong>F:</strong> Close Active Aero (auto-opens in SM zones)</span>
              <span><strong>M:</strong> Mute / Unmute Team Radio</span>
              <span><strong>N:</strong> Next Pit Tyre Compound</span>
              <span><strong>P:</strong> Request / Cancel Box</span>
              <span><strong>U:</strong> Toggle Autopilot</span>
              <span><strong>C:</strong> Cycle Camera (Follow / T-Cam / Cockpit)</span>
              <span><strong>L (hold):</strong> Look-Back</span>
              <span><strong>Tab:</strong> Toggle Standings</span>
              <span><strong>R / Esc:</strong> Reset / Pause</span>
            </div>

            <div className="f1-modal-actions">
              <button
                type="button"
                className="f1-btn f1-btn-primary"
                onClick={() => engineRef.current?.setPaused(false)}
              >
                Resume
              </button>
              <button
                type="button"
                className="f1-btn"
                onClick={() => {
                  engineRef.current?.resetCar();
                  engineRef.current?.setPaused(false);
                }}
              >
                Reset Car (R)
              </button>
              <button
                type="button"
                className="f1-btn"
                onClick={onRestartSession}
              >
                Restart {config.sessionMode === 'RACE' ? 'Race' : 'Session'}
              </button>
              {config.sessionMode === 'QUALIFYING' && (
                <button
                  type="button"
                  className="f1-btn"
                  onClick={() => engineRef.current?.skipQualiStage()}
                >
                  Skip Qualifying →
                </button>
              )}
              <button
                type="button"
                className="f1-btn"
                onClick={onExitToHub}
              >
                Return to Hub
              </button>
            </div>
          </div>
        </div>
      )}

      {finishSummary && (
        <div className="f1-results-overlay" role="dialog" aria-modal="true" aria-label="Session Results">
          <div className="f1-modal-card">
            <h2>
              {finishSummary.sessionMode === 'QUALIFYING'
                ? `Qualifying Classification — ${config.track.name}`
                : `Race Classification — ${config.track.name}`}
            </h2>
            <p className="f1-modal-sub">
              {finishSummary.sessionMode === 'QUALIFYING'
                ? `Grid locked for ${config.track.name}.`
                : `Points Multiplier: ${finishSummary.pointsMultiplier.toFixed(2)}×`}
            </p>
            <div className="f1-results-scroll">
              <table className="f1-results-table">
                <thead>
                  <tr>
                    <th>Pos</th>
                    <th>Driver</th>
                    <th>Team</th>
                    <th>Best Lap</th>
                  </tr>
                </thead>
                <tbody>
                  {(finishSummary.sessionMode === 'QUALIFYING'
                    ? finishSummary.standings
                    : finishSummary.standings.slice(0, 10)
                  ).map((row) => (
                    <tr key={row.code} className={row.isPlayer ? 'player-row' : ''}>
                      <td>P{row.pos}</td>
                      <td>
                        {row.name}
                        {row.penaltySec && row.penaltySec > 0 ? ` (+${row.penaltySec}s)` : ''}
                      </td>
                      <td>{row.team}</td>
                      <td>{row.retired ? 'RETIRED' : formatLap(row.bestLap)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="f1-modal-actions">
              {finishSummary.sessionMode === 'QUALIFYING' && (
                <button type="button" className="f1-btn f1-btn-primary" onClick={onStartRaceFromQuali}>
                  Start Race From Grid
                </button>
              )}
              <button
                type="button"
                className={`f1-btn ${finishSummary.sessionMode === 'QUALIFYING' ? '' : 'f1-btn-primary'}`}
                onClick={onRestartSession}
              >
                Restart {finishSummary.sessionMode === 'RACE' ? 'Race' : 'Session'}
              </button>
              <button
                type="button"
                className="f1-btn"
                onClick={onExitToHub}
              >
                Return to Hub
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

function formatLap(sec: number | null): string {
  if (sec === null) return '--:--.---';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(3).padStart(6, '0');
  return `${m}:${s}`;
}
