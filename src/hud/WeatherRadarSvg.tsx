import React from 'react';

export interface RadarCellProp {
  x: number;
  y: number;
  rx: number;
  ry: number;
  intensity: number;
}

interface WeatherRadarSvgProps {
  size?: number;
  windDeg?: number;
  windDir?: string;
  windKmh?: number;
  cells?: RadarCellProp[];
  compact?: boolean;
}

/**
 * Lightweight pure-SVG FIA pit-wall Doppler Weather Radar (zero Canvas/WebGL fan overhead).
 * Renders multi-band rain reflectivity (cyan -> emerald -> yellow -> red core), dashed storm drift track,
 * N/E/S/W compass rose, and live wind direction arrow.
 */
export const WeatherRadarSvg: React.FC<WeatherRadarSvgProps> = ({
  size = 108,
  windDeg = 0,
  windDir = 'N',
  windKmh = 12,
  cells = [],
  compact = false,
}) => {
  const c = 54; // viewBox center (0..108)
  const rOuter = 48;
  // Wind blows FROM windDeg -> storm cells drift TOWARD (windDeg + 180)°
  const driftDeg = (windDeg + 180) % 360;
  const driftRad = (driftDeg * Math.PI) / 180;
  const dx = Math.sin(driftRad);
  const dy = -Math.cos(driftRad);

  // Wind arrow on rim pointing along drift vector (direction wind blows toward)
  const ax0 = c - dx * 24;
  const ay0 = c - dy * 24;
  const ax1 = c + dx * 26;
  const ay1 = c + dy * 26;
  const headSize = 5.5;
  const px = -dy;
  const py = dx;

  const clipId = compact ? 'f1-radar-clip-sm' : 'f1-radar-clip-lg';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 108 108"
      className="f1-doppler-svg"
      aria-label={`Weather radar, wind ${windKmh} km/h from ${windDir}`}
    >
      <defs>
        <clipPath id={clipId}>
          <circle cx={c} cy={c} r={rOuter - 1} />
        </clipPath>
        <radialGradient id={`${clipId}-bg`} cx="50%" cy="50%" r="55%">
          <stop offset="0%" stopColor="#0e2238" />
          <stop offset="100%" stopColor="#071322" />
        </radialGradient>
        <linearGradient id={`${clipId}-sweep`} x1="54" y1="6" x2="87.94" y2="20.06" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="rgba(56,189,248,0.02)" />
          <stop offset="100%" stopColor="rgba(56,189,248,0.28)" />
        </linearGradient>
      </defs>

      {/* Dark meteorological Doppler background */}
      <circle cx={c} cy={c} r={rOuter} fill={`url(#${clipId}-bg)`} stroke="rgba(125,211,252,0.42)" strokeWidth="1.2" />

      <g clipPath={`url(#${clipId})`}>
        {/* Subtle regional map cross-grid */}
        {[24, 39, 54, 69, 84].map((p) => (
          <React.Fragment key={p}>
            <line x1={p} y1={6} x2={p} y2={102} stroke="rgba(148,163,184,0.12)" strokeWidth="0.6" />
            <line x1={6} y1={p} x2={102} y2={p} stroke="rgba(148,163,184,0.12)" strokeWidth="0.6" />
          </React.Fragment>
        ))}

        {/* Range rings */}
        <circle cx={c} cy={c} r={34} fill="none" stroke="rgba(148,163,184,0.22)" strokeWidth="0.8" strokeDasharray="3 3" />
        <circle cx={c} cy={c} r={18} fill="none" stroke="rgba(148,163,184,0.20)" strokeWidth="0.8" />

        {/* Multi-band Doppler rain reflectivity cells (cyan -> emerald -> yellow -> red core) */}
        {cells.map((cell, idx) => {
          const cx = c + cell.x * rOuter;
          const cy = c + cell.y * rOuter;
          const rx = cell.rx * rOuter;
          const ry = cell.ry * rOuter;
          return (
            <g key={idx}>
              <ellipse cx={cx} cy={cy} rx={rx * 1.15} ry={ry * 1.15} fill="rgba(14,165,233,0.42)" />
              <ellipse cx={cx} cy={cy} rx={rx * 0.85} ry={ry * 0.85} fill="rgba(34,197,94,0.58)" />
              {cell.intensity >= 0.55 && (
                <ellipse cx={cx} cy={cy} rx={rx * 0.54} ry={ry * 0.54} fill="rgba(250,204,21,0.78)" />
              )}
              {cell.intensity >= 0.78 && (
                <ellipse cx={cx} cy={cy} rx={rx * 0.28} ry={ry * 0.28} fill="rgba(239,68,68,0.88)" />
              )}
            </g>
          );
        })}

        {/* Red dashed storm movement track vector */}
        {cells.length > 0 && (
          <line
            x1={ax0}
            y1={ay0}
            x2={ax1}
            y2={ay1}
            stroke="rgba(248,113,113,0.85)"
            strokeWidth="1.2"
            strokeDasharray="3 2.5"
          />
        )}

        {/* Prominent wind direction arrow */}
        <line
          x1={c - dx * 12}
          y1={c - dy * 12}
          x2={c + dx * 20}
          y2={c + dy * 20}
          stroke="#f8fafc"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <polygon
          points={`${c + dx * 23},${c + dy * 23} ${c + dx * (20 - headSize) + px * 3.6},${c + dy * (20 - headSize) + py * 3.6} ${c + dx * (20 - headSize) - px * 3.6},${c + dy * (20 - headSize) - py * 3.6}`}
          fill="#38bdf8"
        />

        {/* Rotating radar sweep centered strictly on (54, 54) */}
        <g className="f1-radar-sweep">
          <path
            d={`M${c},${c} L${c},${c - rOuter} A${rOuter},${rOuter} 0 0,1 87.94,20.06 Z`}
            fill={`url(#${clipId}-sweep)`}
          />
          <line
            x1={c}
            y1={c}
            x2={87.94}
            y2={20.06}
            stroke="rgba(125,211,252,0.55)"
            strokeWidth="1.1"
            strokeLinecap="round"
          />
          <animateTransform
            attributeName="transform"
            type="rotate"
            from={`0 ${c} ${c}`}
            to={`360 ${c} ${c}`}
            dur="3.6s"
            repeatCount="indefinite"
          />
        </g>

        {/* Circuit center marker */}
        <circle cx={c} cy={c} r={2.8} fill="#facc15" stroke="#0f172a" strokeWidth="0.9" />
      </g>

      {/* Compass cardinal labels */}
      {!compact && (
        <>
          <text x={c} y={13} textAnchor="middle" fill="rgba(226,232,240,0.82)" fontSize="7" fontWeight="800">N</text>
          <text x={c} y={100} textAnchor="middle" fill="rgba(226,232,240,0.65)" fontSize="6.5" fontWeight="700">S</text>
          <text x={11} y={c + 2.5} textAnchor="middle" fill="rgba(226,232,240,0.65)" fontSize="6.5" fontWeight="700">W</text>
          <text x={97} y={c + 2.5} textAnchor="middle" fill="rgba(226,232,240,0.65)" fontSize="6.5" fontWeight="700">E</text>
        </>
      )}

      {/* Rim wind chip */}
      <g transform={`translate(${c}, ${compact ? 94 : 88})`}>
        <rect x="-22" y="-6.5" width="44" height="12" rx="4" fill="rgba(15,23,42,0.82)" stroke="rgba(56,189,248,0.45)" strokeWidth="0.7" />
        <text x="0" y="2.2" textAnchor="middle" fill="#e0f2fe" fontSize="6.6" fontWeight="800" letterSpacing="0.03em">
          {windDir} {windKmh}
        </text>
      </g>
    </svg>
  );
};
