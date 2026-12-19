import type { RearMirrorBlip } from './hudTypes';

/**
 * Narrow, crisp zero-WebGL-cost 2D rear-awareness strip (~132x42):
 * 3 subtle lane lines, player bottom chevron, and distance-scaled separated opponent dots.
 */
export function drawRearMirror2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  blips: RearMirrorBlip[],
  count: number
): void {
  ctx.clearRect(0, 0, width, height);

  ctx.fillStyle = 'rgba(248, 250, 252, 0.96)';
  ctx.fillRect(0, 0, width, height);

  // 3 subtle vertical lane lines
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
  ctx.lineWidth = 1;
  for (const frac of [0.25, 0.5, 0.75]) {
    ctx.beginPath();
    ctx.moveTo(Math.round(width * frac) + 0.5, 4);
    ctx.lineTo(Math.round(width * frac) + 0.5, height - 4);
    ctx.stroke();
  }

  ctx.fillStyle = '#475569';
  ctx.font = '800 7.5px Inter, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('REAR', 5, 10);

  // Player reference chevron at bottom center
  const px = width * 0.5;
  const py = height - 4;
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.moveTo(px, py - 5);
  ctx.lineTo(px - 4, py);
  ctx.lineTo(px + 4, py);
  ctx.closePath();
  ctx.fill();

  if (count === 0) return;

  // Draw farthest first so closer cars read cleanly on top
  for (let i = count - 1; i >= 0; i--) {
    const b = blips[i];
    const nx = Math.max(-1, Math.min(1, -b.relLatM / 8.0));
    const cx = width * 0.5 + nx * (width * 0.40);
    const closeness = Math.max(0, Math.min(1, 1 + b.relDistM / 80));
    const cy = 9 + closeness * (height - 20);
    const r = 2.4 + closeness * 2.8;

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = b.colorHex;
    ctx.fill();
    ctx.lineWidth = b.closingMs > 4 ? 1.8 : 1;
    ctx.strokeStyle = b.closingMs > 4 ? '#dc2626' : '#ffffff';
    ctx.stroke();
  }
}
