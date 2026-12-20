import type { RearMirrorBlip } from './hudTypes';

/**
 * Sleek zero-WebGL-cost F1 Proximity Radar (~126x56):
 * - Centered player car silhouette
 * - Concentric 5m / 12m / 25m radar arcs covering both alongside (wheel-to-wheel) & rear rivals
 * - Color-coded rival capsules: red = overlap alongside, amber = close (< 9m), team color = clear behind
 */
export function drawRearMirror2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  blips: RearMirrorBlip[],
  count: number
): void {
  ctx.clearRect(0, 0, width, height);

  // Soft translucent crisp radar card background
  ctx.fillStyle = 'rgba(248, 250, 252, 0.94)';
  ctx.fillRect(0, 0, width, height);

  const cx = width * 0.5;
  const cy = height * 0.36; // player sits forward-center so full rear + side-by-side zone shows clearly!

  // Concentric range arcs (5m, 14m, 30m)
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
  ctx.lineWidth = 1;
  for (const r of [14, 27, 42]) {
    ctx.beginPath();
    ctx.ellipse(cx, cy, r * 1.15, r * 0.85, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Crosshair lane guides
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.10)';
  ctx.beginPath();
  ctx.moveTo(cx, 3);
  ctx.lineTo(cx, height - 3);
  ctx.moveTo(8, cy);
  ctx.lineTo(width - 8, cy);
  ctx.stroke();

  ctx.fillStyle = '#475569';
  ctx.font = '800 7px Inter, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('RADAR', 5, 9);

  // Player F1 car silhouette at radar origin
  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.roundRect(cx - 2.6, cy - 5.5, 5.2, 11.0, 2);
  ctx.fill();
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(cx - 1.1, cy - 2.0, 2.2, 3.0);

  if (count === 0) return;

  // Draw farthest first so close wheel-to-wheel threats paint sharply on top
  for (let i = count - 1; i >= 0; i--) {
    const b = blips[i];
    // relLatM: +right, -left; radar maps right -> +X, behind (relDistM < 0) -> +Y!
    const rx = cx + Math.max(-1, Math.min(1, b.relLatM / 11.5)) * (width * 0.44);
    const ry = cy - Math.max(-14, Math.min(48, b.relDistM)) * ((height - 16) / 54);
    if (ry < 4 || ry > height - 4) continue;

    const absD = Math.abs(b.relDistM);
    const isAlongside = absD < 5.5 && Math.abs(b.relLatM) < 5.5;
    const isClose = absD < 11.5 && Math.abs(b.relLatM) < 4.8;
    const cw = isAlongside ? 6.6 : 5.4;
    const ch = isAlongside ? 12.0 : 9.4;

    if (isAlongside) {
      // High-visibility side-by-side proximity warning halo
      ctx.fillStyle = 'rgba(220, 38, 38, 0.24)';
      ctx.beginPath();
      ctx.arc(rx, ry, 10.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = isAlongside ? '#dc2626' : isClose ? '#f59e0b' : b.colorHex;
    ctx.beginPath();
    ctx.roundRect(rx - cw * 0.5, ry - ch * 0.5, cw, ch, 1.8);
    ctx.fill();
    ctx.lineWidth = isAlongside ? 1.4 : 0.9;
    ctx.strokeStyle = isAlongside ? '#ffffff' : b.closingMs > 4 ? '#dc2626' : 'rgba(15,23,42,0.55)';
    ctx.stroke();
  }
}
