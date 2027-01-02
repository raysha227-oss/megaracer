import React, { useMemo, useState } from 'react';
import type { AiDifficulty, PowerMode, SessionMode } from '../hud/hudTypes';
import type { HaloMode } from '../car/carRig2026';
import {
  CIRCUITS_2026,
  type CircuitPreview2026,
  type CircuitRegion,
} from './circuitPreviews2026';
import './sessionHub.css';

export type RaceLengthMode = 'QUICK' | 'HALF' | 'FULL';

export interface DriverIdentity {
  id: string;
  name: string;
  code: string;
  number: number;
}

export interface TeamIdentity {
  id: string;
  name: string;
  shortName: string;
  chassis: string;
  powerUnit: string;
  handlingSummary?: string;
  livery: { primary: string; secondary: string; accent: string };
  drivers: DriverIdentity[];
}

export interface QualifyingGridSlot {
  position: number;
  driverId: string;
  driverCode: string;
  teamShortName: string;
  bestLapSec: number;
}

export interface SessionLaunchConfig {
  sessionMode: SessionMode;
  track: CircuitPreview2026;
  team: TeamIdentity;
  driver: DriverIdentity;
  raceLength: RaceLengthMode;
  lapsToRun: number;
  startingGridMode: 'CUSTOM' | 'QUALI';
  customGridPosition: number;
  unit: 'KM/H' | 'MPH';
  haloMode: HaloMode;
  powerMode: PowerMode;
  assistMode: 'EASY' | 'BALANCED' | 'SIM';
  tcAbsLevel?: 'OFF' | 'LOW' | 'HIGH';
  aiDifficulty: AiDifficulty;
  mouseSteering: boolean;
  engineerMuted: boolean;
}

export interface SessionHubProps {
  teams: TeamIdentity[];
  circuits?: CircuitPreview2026[];
  defaultSession?: SessionMode;
  defaultTrackId?: string;
  defaultTeamId?: string;
  defaultDriverId?: string;
  defaultLaps?: number;
  defaultStartingGridMode?: 'CUSTOM' | 'QUALI';
  defaultCustomGridPos?: number;
  defaultUnit?: 'KM/H' | 'MPH';
  defaultHaloMode?: HaloMode;
  defaultPowerMode?: PowerMode;
  defaultAssistMode?: 'EASY' | 'BALANCED' | 'SIM';
  defaultTcAbsLevel?: 'OFF' | 'LOW' | 'HIGH';
  defaultAiDifficulty?: AiDifficulty;
  defaultMouseSteering?: boolean;
  defaultMuted?: boolean;
  qualifyingGrid?: QualifyingGridSlot[];
  qualifyingGridsByTrack?: Record<string, QualifyingGridSlot[]>;
  onStartSession: (config: SessionLaunchConfig) => void;
}

const SESSION_CARDS: Array<{
  mode: SessionMode;
  step: string;
  title: string;
  subtitle: string;
}> = [
  {
    mode: 'PRACTICE',
    step: '1',
    title: 'Practice',
    subtitle: 'Staggered field running, tyre feel, and pit turn-in timing.',
  },
  {
    mode: 'QUALIFYING',
    step: '2',
    title: 'Qualifying',
    subtitle: '3-lap shootout (Lap 1 out-lap recharge + 2 flying laps). Saves grid for this circuit.',
  },
  {
    mode: 'RACE',
    step: '3',
    title: 'Race',
    subtitle: '22-car grid, formation lap, weather briefing, VSC & Safety Car.',
  },
];

const REGION_FILTERS: Array<{ id: 'ALL' | CircuitRegion; label: string }> = [
  { id: 'ALL', label: 'All 23' },
  { id: 'ASIA_PACIFIC', label: 'Asia-Pacific' },
  { id: 'MIDDLE_EAST', label: 'Middle East' },
  { id: 'EUROPE', label: 'Europe' },
  { id: 'AMERICAS', label: 'Americas' },
];

const POWER_MODES: Array<{ id: PowerMode; label: string }> = [
  { id: 'SILENT', label: 'Silent 45' },
  { id: 'BALANCED', label: 'Balanced 60' },
  { id: 'SHARP', label: 'Sharp' },
];

export const SessionHub: React.FC<SessionHubProps> = ({
  teams,
  circuits = CIRCUITS_2026,
  defaultSession = 'RACE',
  defaultTrackId = 'suzuka',
  defaultTeamId,
  defaultDriverId,
  defaultLaps,
  defaultStartingGridMode,
  defaultCustomGridPos = 10,
  defaultUnit = 'KM/H',
  defaultHaloMode = 'hidden',
  defaultPowerMode = 'BALANCED',
  defaultAssistMode = 'BALANCED',
  defaultTcAbsLevel,
  defaultAiDifficulty = 'REAL',
  defaultMouseSteering = false,
  defaultMuted = true,
  qualifyingGrid,
  qualifyingGridsByTrack,
  onStartSession,
}) => {
  void defaultHaloMode;
  void defaultMouseSteering;
  const [sessionMode, setSessionMode] = useState<SessionMode>(defaultSession);
  const [region, setRegion] = useState<'ALL' | CircuitRegion>('ALL');
  const [trackId, setTrackId] = useState<string>(defaultTrackId);
  const [hoveredTrackId, setHoveredTrackId] = useState<string | null>(null);

  const initialTeam = teams.find((t) => t.id === defaultTeamId) ?? teams[0];
  const [teamId, setTeamId] = useState<string>(initialTeam?.id ?? '');
  const [driverId, setDriverId] = useState<string>(
    initialTeam?.drivers.find((d) => d.id === defaultDriverId)?.id ??
      initialTeam?.drivers[0]?.id ??
      ''
  );

  const selectedTrack = useMemo(
    () => circuits.find((c) => c.id === trackId) ?? circuits[0],
    [circuits, trackId]
  );

  const activeQualiGrid = qualifyingGridsByTrack?.[selectedTrack.id] ?? qualifyingGrid;
  const hasQualiGrid = Boolean(activeQualiGrid && activeQualiGrid.length > 0);
  const [raceLength, setRaceLength] = useState<RaceLengthMode>('QUICK');
  const [customLaps, setCustomLaps] = useState<number>(defaultLaps ?? 5);
  const [startingGridMode, setStartingGridMode] = useState<'CUSTOM' | 'QUALI'>(
    defaultStartingGridMode ?? (hasQualiGrid ? 'QUALI' : 'CUSTOM')
  );
  const [customGridPosition, setCustomGridPosition] = useState<number>(
    Math.max(1, Math.min(22, Math.round(defaultCustomGridPos)))
  );
  const [unit, setUnit] = useState<'KM/H' | 'MPH'>(defaultUnit);
  const [powerMode, setPowerMode] = useState<PowerMode>(defaultPowerMode);
  const [assistMode, setAssistMode] = useState<'EASY' | 'BALANCED' | 'SIM'>(defaultAssistMode);
  const [tcAbsLevel, setTcAbsLevel] = useState<'OFF' | 'LOW' | 'HIGH'>(
    defaultTcAbsLevel ?? (defaultAssistMode === 'SIM' ? 'OFF' : defaultAssistMode === 'EASY' ? 'HIGH' : 'LOW')
  );
  const [aiDifficulty, setAiDifficulty] = useState<AiDifficulty>(defaultAiDifficulty);
  const [engineerMuted, setEngineerMuted] = useState<boolean>(defaultMuted);

  const filteredCircuits = useMemo(
    () => (region === 'ALL' ? circuits : circuits.filter((c) => c.region === region)),
    [circuits, region]
  );

  const selectedTeam = useMemo(
    () => teams.find((t) => t.id === teamId) ?? teams[0],
    [teams, teamId]
  );

  const selectedDriver = useMemo(
    () =>
      selectedTeam?.drivers.find((d) => d.id === driverId) ?? selectedTeam?.drivers[0],
    [selectedTeam, driverId]
  );

  const lapsToRun = useMemo(() => {
    if (sessionMode === 'PRACTICE') return 99;
    if (sessionMode === 'QUALIFYING') return 3;
    return Math.max(1, Math.min(selectedTrack.laps, Math.round(customLaps || 5)));
  }, [sessionMode, customLaps, selectedTrack]);

  const playerGridSlot = useMemo(
    () => activeQualiGrid?.find((slot) => slot.driverId === selectedDriver?.id) ?? null,
    [activeQualiGrid, selectedDriver]
  );

  const effectiveGridMode: 'CUSTOM' | 'QUALI' =
    startingGridMode === 'QUALI' && hasQualiGrid ? 'QUALI' : 'CUSTOM';

  const handleSelectPresetLaps = (preset: RaceLengthMode, count: number) => {
    setRaceLength(preset);
    setCustomLaps(Math.max(1, Math.min(selectedTrack.laps, count)));
  };

  const handleSelectDriver = (team: TeamIdentity, driver: DriverIdentity) => {
    setTeamId(team.id);
    setDriverId(driver.id);
  };

  const handleLaunch = () => {
    if (!selectedTeam || !selectedDriver) return;
    onStartSession({
      sessionMode,
      track: selectedTrack,
      team: selectedTeam,
      driver: selectedDriver,
      raceLength,
      lapsToRun,
      startingGridMode: effectiveGridMode,
      customGridPosition,
      unit,
      haloMode: 'hidden',
      powerMode,
      assistMode,
      tcAbsLevel,
      aiDifficulty,
      mouseSteering: false,
      engineerMuted,
    });
  };

  return (
    <div className="hub-shell">
      <header className="hub-header">
        <div className="hub-brand">
          <svg
            width="40"
            height="40"
            viewBox="0 0 36 36"
            aria-label="MR Mega Racer emblem"
            style={{ flexShrink: 0, borderRadius: 8, boxShadow: '0 2px 8px rgba(15, 23, 42, 0.16)' }}
          >
            <rect width="36" height="36" rx="8" fill="#0f172a" />
            <path d="M0 29 L36 22 L36 36 L0 36 Z" fill="#e11d48" opacity="0.92" />
            <text
              x="18"
              y="22"
              fontFamily="Inter, system-ui, sans-serif"
              fontSize="14.5"
              fontWeight="900"
              letterSpacing="-0.5"
              fill="#ffffff"
              textAnchor="middle"
            >
              MR
            </text>
          </svg>
          <div>
            <h1>MR Mega Racer</h1>
            <p className="hub-subtitle">Lightweight FIA Formula Simulator · 23 GPS Circuits · 11 Teams</p>
          </div>
        </div>

        <div className="hub-prefs">
          <div
            className="hub-segmented"
            role="group"
            aria-label="Driving feel (zero steering assist in all modes)"
            title="True world-space 2-DOF tire physics with ZERO steering assist in all modes. Smooth Grip is extra planted; Pro Sim unlocks raw tire slip."
          >
            {([
              ['EASY', 'Smooth Grip'],
              ['BALANCED', 'FIA Standard'],
              ['SIM', 'Pro Sim'],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={assistMode === val ? 'active' : ''}
                onClick={() => setAssistMode(val)}
              >
                {label}
              </button>
            ))}
          </div>

          <div
            className="hub-segmented"
            role="group"
            aria-label="AI pace level"
            title="Intermediate: relaxed (~91%) · Pro: 100% equal physics · Real F1: authentic real-world F1 lap times"
          >
            {([
              ['INTERMEDIATE', 'AI: Intermediate'],
              ['PRO', 'AI: Pro'],
              ['REAL', 'AI: Real F1'],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={aiDifficulty === val ? 'active' : ''}
                onClick={() => setAiDifficulty(val)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="hub-segmented" role="group" aria-label="Power mode">
            {POWER_MODES.map((pm) => (
              <button
                key={pm.id}
                type="button"
                className={powerMode === pm.id ? 'active' : ''}
                onClick={() => setPowerMode(pm.id)}
              >
                {pm.label}
              </button>
            ))}
          </div>

          <div
            className="hub-segmented"
            role="group"
            aria-label="TC and ABS assist level"
            title="Traction Control & ABS (only configurable before session or in Pause menu)"
          >
            {([
              ['OFF', 'TC/ABS: Off'],
              ['LOW', 'Low'],
              ['HIGH', 'High'],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={tcAbsLevel === val ? 'active' : ''}
                onClick={() => setTcAbsLevel(val)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="hub-segmented" role="group" aria-label="Speed units">
            {(['KM/H', 'MPH'] as const).map((u) => (
              <button
                key={u}
                type="button"
                className={unit === u ? 'active' : ''}
                onClick={() => setUnit(u)}
              >
                {u}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`hub-toggle-btn ${engineerMuted ? '' : 'on'}`}
            onClick={() => setEngineerMuted((m) => !m)}
          >
            Radio {engineerMuted ? 'Muted' : 'On'}
          </button>
        </div>
      </header>

      <main className="hub-content">
        {/* 1. Large 3-Stage Session Selector */}
        <section aria-labelledby="session-heading" className="hub-section">
          <div className="hub-section-head">
            <h2 id="session-heading">Session Stage</h2>
            {sessionMode === 'RACE' && (
              <div className="hub-race-controls">
                <div className="hub-segmented" role="group" aria-label="Race distance presets">
                  {(
                    [
                      ['QUICK', 3, '3L'],
                      ['QUICK', 5, '5L'],
                      ['QUICK', 10, '10L'],
                      ['HALF', Math.max(8, Math.round(selectedTrack.laps * 0.5)), `Half (${Math.max(8, Math.round(selectedTrack.laps * 0.5))})`],
                      ['FULL', selectedTrack.laps, `Full (${selectedTrack.laps})`],
                    ] as const
                  ).map(([preset, count, label]) => (
                    <button
                      key={label}
                      type="button"
                      className={lapsToRun === count ? 'active' : ''}
                      onClick={() => handleSelectPresetLaps(preset, count)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="hub-stepper" aria-label="Custom race laps">
                  <span className="hub-stepper-label">LAPS</span>
                  <button
                    type="button"
                    aria-label="Decrease laps"
                    onClick={() => setCustomLaps((v) => Math.max(1, v - 1))}
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={selectedTrack.laps}
                    value={lapsToRun}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      if (!Number.isNaN(val)) {
                        setCustomLaps(Math.max(1, Math.min(selectedTrack.laps, val)));
                      }
                    }}
                    aria-label="Race lap count"
                  />
                  <button
                    type="button"
                    aria-label="Increase laps"
                    onClick={() => setCustomLaps((v) => Math.min(selectedTrack.laps, v + 1))}
                  >
                    +
                  </button>
                </div>

                <div className="hub-segmented" role="group" aria-label="Starting grid source">
                  <button
                    type="button"
                    className={effectiveGridMode === 'CUSTOM' ? 'active' : ''}
                    onClick={() => setStartingGridMode('CUSTOM')}
                  >
                    Custom Grid
                  </button>
                  <button
                    type="button"
                    className={effectiveGridMode === 'QUALI' ? 'active' : ''}
                    disabled={!hasQualiGrid}
                    title={hasQualiGrid ? 'Start from your Qualifying classification' : 'Run Qualifying first to set grid'}
                    onClick={() => setStartingGridMode('QUALI')}
                  >
                    {playerGridSlot
                      ? `From Quali (P${playerGridSlot.position} · ${formatLap(playerGridSlot.bestLapSec)})`
                      : 'From Quali'}
                  </button>
                </div>

                {effectiveGridMode === 'CUSTOM' && (
                  <div className="hub-stepper" aria-label="Custom starting grid position">
                    <span className="hub-stepper-label">GRID P</span>
                    <button
                      type="button"
                      aria-label="Move forward on grid"
                      onClick={() => setCustomGridPosition((p) => Math.max(1, p - 1))}
                    >
                      −
                    </button>
                    <input
                      type="number"
                      min={1}
                      max={22}
                      value={customGridPosition}
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        if (!Number.isNaN(val)) {
                          setCustomGridPosition(Math.max(1, Math.min(22, val)));
                        }
                      }}
                      aria-label="Starting grid position"
                    />
                    <button
                      type="button"
                      aria-label="Move back on grid"
                      onClick={() => setCustomGridPosition((p) => Math.min(22, p + 1))}
                    >
                      +
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="hub-session-grid">
            {SESSION_CARDS.map((card) => {
              const active = sessionMode === card.mode;
              return (
                <button
                  key={card.mode}
                  type="button"
                  className={`hub-session-card ${active ? 'active' : ''}`}
                  onClick={() => setSessionMode(card.mode)}
                  aria-pressed={active}
                >
                  <span className="hub-session-num">{card.step}</span>
                  <div className="hub-session-copy">
                    <span className="hub-session-title">
                      {card.step}. {card.title}
                    </span>
                    <span className="hub-session-desc">{card.subtitle}</span>
                    {card.mode === 'RACE' && playerGridSlot && (
                      <span className="hub-grid-badge">
                        Qualified P{playerGridSlot.position} ({selectedTrack.name}) · {formatLap(playerGridSlot.bestLapSec)}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* 2. 2026 Calendar Browser (single active SVG animation to keep iGPU cool) */}
        <section aria-labelledby="circuit-heading" className="hub-section">
          <div className="hub-section-head">
            <div>
              <h2 id="circuit-heading">2026 Calendar</h2>
              <span className="hub-section-note">
                Real 1:1 GPS layouts · Only the selected or hovered preview animates
              </span>
            </div>

            <div className="hub-segmented" role="group" aria-label="Filter circuits by region">
              {REGION_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={region === f.id ? 'active' : ''}
                  onClick={() => setRegion(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="hub-track-spotlight">
            <div
              className="hub-spotlight-sky"
              style={{
                background: `linear-gradient(180deg, ${selectedTrack.sky[0]} 0%, ${selectedTrack.sky[1]} 58%, ${selectedTrack.sky[2]} 100%)`,
              }}
            >
              <TrackSvgPreview
                track={selectedTrack}
                isHighlighted
                showDot
                strokeWidth={5.2}
                className="hub-spotlight-svg"
              />
            </div>

            <div className="hub-spotlight-meta">
              <div className="hub-spotlight-title-row">
                <span className="hub-round-pill">Round {selectedTrack.round}</span>
                <h3>{selectedTrack.name}</h3>
                <span className="hub-country">{selectedTrack.country}</span>
              </div>

              <div className="hub-meta-chips">
                <span>{selectedTrack.lengthKm.toFixed(3)} km</span>
                <span>{selectedTrack.laps} laps</span>
                <span>{selectedTrack.direction === 'FIGURE_8' ? 'Figure-8' : selectedTrack.direction}</span>
                <span>
                  Pit {selectedTrack.pitSide.toUpperCase()} · {selectedTrack.pitSpeedLimitKmh} km/h
                </span>
                <span>{selectedTrack.lightingLabel}</span>
              </div>

              <div className="hub-spotlight-footer">
                <div className="hub-kerb-strip" aria-label="Circuit kerb colors">
                  <span className="hub-mini-label">Kerbs</span>
                  {selectedTrack.kerbs.map((hex, i) => (
                    <i key={i} style={{ background: hex }} />
                  ))}
                </div>
                <div className="hub-landmarks">
                  {selectedTrack.landmarks.map((lm) => (
                    <span key={lm} className="hub-landmark-tag">
                      {lm}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="hub-tracks-grid">
            {filteredCircuits.map((track) => {
              const selected = track.id === selectedTrack.id;
              const hovered = track.id === hoveredTrackId;
              const isDarkSky =
                track.id === 'singapore' || track.id === 'lasvegas' || track.id === 'lusail';

              return (
                <button
                  key={track.id}
                  type="button"
                  className={`hub-track-card ${selected ? 'selected' : ''}`}
                  onClick={() => setTrackId(track.id)}
                  onMouseEnter={() => setHoveredTrackId(track.id)}
                  onMouseLeave={() => setHoveredTrackId(null)}
                  aria-pressed={selected}
                >
                  <div
                    className={`hub-track-thumb ${isDarkSky ? 'night' : 'day'}`}
                    style={{
                      background: `linear-gradient(180deg, ${track.sky[0]} 0%, ${track.sky[1]} 100%)`,
                    }}
                  >
                    <TrackSvgPreview
                      track={track}
                      isHighlighted={hovered}
                      showDot={false}
                      strokeWidth={4.5}
                    />
                    <span className="hub-card-round">R{track.round}</span>
                    <span className="hub-card-dir">
                      {track.direction === 'FIGURE_8' ? 'FIG-8' : track.direction}
                    </span>
                  </div>

                  <div className="hub-track-card-body">
                    <div className="hub-track-card-title">{track.name}</div>
                    <div className="hub-track-card-sub">
                      <span>{track.country}</span>
                      <span>{track.lengthKm.toFixed(2)} km</span>
                    </div>
                    {(() => {
                      const trackGrid = qualifyingGridsByTrack?.[track.id];
                      const slot = trackGrid?.find((s) => s.driverId === selectedDriver?.id);
                      if (!slot) return null;
                      return (
                        <div className="hub-grid-badge" style={{ marginTop: 4, fontSize: 10 }}>
                          P{slot.position} · {formatLap(slot.bestLapSec)}
                        </div>
                      );
                    })()}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* 3. Team & Driver Picker (Zero RPG Performance Bars) */}
        <section aria-labelledby="grid-heading" className="hub-section">
          <div className="hub-section-head">
            <div>
              <h2 id="grid-heading">Team &amp; Driver</h2>
              <span className="hub-section-note">
                Select any 2026 entry — real chassis specs apply silently on track
              </span>
            </div>
          </div>

          <div className="hub-teams-grid">
            {teams.map((team) => {
              const teamSelected = team.id === selectedTeam?.id;
              return (
                <div
                  key={team.id}
                  className={`hub-team-card ${teamSelected ? 'selected' : ''}`}
                >
                  <div className="hub-team-stripe">
                    <span style={{ background: team.livery.primary, flex: 3 }} />
                    <span style={{ background: team.livery.secondary, flex: 1.2 }} />
                    <span style={{ background: team.livery.accent, flex: 0.8 }} />
                  </div>

                  <div className="hub-team-meta">
                    <div className="hub-team-name">{team.shortName}</div>
                    <div className="hub-team-chassis">
                      {team.chassis} · {team.powerUnit}
                    </div>
                    {team.handlingSummary && (
                      <div
                        className="hub-team-chassis"
                        style={{ color: '#334155', fontWeight: 600, marginTop: 2 }}
                      >
                        {team.handlingSummary}
                      </div>
                    )}
                  </div>

                  <div className="hub-driver-pair">
                    {team.drivers.map((driver) => {
                      const active =
                        teamSelected && driver.id === selectedDriver?.id;
                      return (
                        <button
                          key={driver.id}
                          type="button"
                          className={`hub-driver-btn ${active ? 'active' : ''}`}
                          onClick={() => handleSelectDriver(team, driver)}
                          aria-pressed={active}
                        >
                          <span
                            className="hub-driver-num"
                            style={{ borderColor: team.livery.primary }}
                          >
                            {driver.number}
                          </span>
                          <span className="hub-driver-info">
                            <span className="hub-driver-code">{driver.code}</span>
                            <span className="hub-driver-name">{driver.name}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </main>

      <footer className="hub-launch-bar">
        <div className="hub-launch-summary">
          <div className="hub-summary-chip">
            <span className="hub-mini-label">Stage</span>
            <strong>
              {sessionMode === 'PRACTICE'
                ? '1. Practice'
                : sessionMode === 'QUALIFYING'
                  ? '2. Qualifying'
                  : `3. Race · ${lapsToRun} Laps · ${
                      effectiveGridMode === 'QUALI' && playerGridSlot
                        ? `Quali P${playerGridSlot.position}`
                        : `Grid P${customGridPosition}`
                    }`}
            </strong>
          </div>
          <div className="hub-summary-divider" />
          <div className="hub-summary-chip">
            <span className="hub-mini-label">Circuit</span>
            <strong>
              R{selectedTrack.round} {selectedTrack.name}
            </strong>
          </div>
          <div className="hub-summary-divider" />
          <div className="hub-summary-chip">
            <span className="hub-mini-label">Entry</span>
            <strong>
              #{selectedDriver?.number} {selectedDriver?.name} ({selectedTeam?.shortName})
            </strong>
          </div>
          <div className="hub-summary-divider" />
          <div className="hub-summary-chip">
            <span className="hub-mini-label">Power</span>
            <strong>{powerMode === 'SILENT' ? 'Silent 45 FPS' : powerMode === 'SHARP' ? 'Sharp 60 FPS' : 'Balanced 60 FPS'}</strong>
          </div>
        </div>

        <button type="button" className="hub-start-btn" onClick={handleLaunch}>
          Start {sessionMode[0] + sessionMode.slice(1).toLowerCase()}
        </button>
      </footer>
    </div>
  );
};

interface TrackSvgPreviewProps {
  track: CircuitPreview2026;
  isHighlighted: boolean;
  showDot: boolean;
  strokeWidth?: number;
  className?: string;
}

const TrackSvgPreview: React.FC<TrackSvgPreviewProps> = ({
  track,
  isHighlighted,
  showDot,
  strokeWidth = 4.5,
  className = '',
}) => {
  const accentStroke = track.kerbs[0] === '#1C1C1C' ? '#0ea5e9' : track.kerbs[0];

  return (
    <svg
      viewBox="-8 -10 196 140"
      className={`track-svg ${className}`}
      role="img"
      aria-label={`${track.name} layout preview`}
    >
      <path
        d={track.pitPath}
        fill="none"
        stroke="rgba(255,255,255,0.82)"
        strokeWidth={2}
        strokeDasharray="3 3"
        strokeLinecap="round"
      />
      <path
        d={track.svgPath}
        fill="none"
        stroke="rgba(15, 23, 42, 0.58)"
        strokeWidth={strokeWidth + 4}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <path
        d={track.svgPath}
        fill="none"
        stroke={isHighlighted ? '#ffffff' : 'rgba(255,255,255,0.88)'}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <path
        d={track.svgPath}
        pathLength={100}
        fill="none"
        stroke={accentStroke}
        strokeWidth={isHighlighted ? strokeWidth - 0.8 : strokeWidth - 1.4}
        strokeLinejoin="round"
        strokeLinecap="round"
        className={`track-pulse ${isHighlighted ? 'active-anim' : ''}`}
      />
      <circle
        cx={track.startXY[0]}
        cy={track.startXY[1]}
        r={3.2}
        fill="#0f172a"
        stroke="#ffffff"
        strokeWidth={1.4}
      />
      <circle
        cx={track.landmarkPin[0]}
        cy={track.landmarkPin[1]}
        r={2.4}
        fill="#facc15"
        stroke="rgba(15,23,42,0.6)"
        strokeWidth={0.9}
      />
      {showDot && (
        <circle r={3.6} fill="#0284c7" stroke="#ffffff" strokeWidth={1.4}>
          <animateMotion dur="4.8s" repeatCount="indefinite" path={track.svgPath} />
        </circle>
      )}
    </svg>
  );
};

function formatLap(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(3).padStart(6, '0');
  return `${m}:${s}`;
}
