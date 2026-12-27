import type { RearMirrorBlip } from './hudTypes';

/**
 * Assetto Corsa Competizione (ACC) Style Proximity Radar:
 * - Auto-hides (returns false) when track around player is clear (zero HUD clutter!)
 * - Illuminates smoothly when ANY rival enters threat range:
 *   < 16 m behind, < 13 m ahead, or < 7 m lateral overlap
 * - Draws 1:1 scaled top-down F1 silhouettes + amber/red proximity warning arcs!
 */
export function drawRearMirror2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  blips: RearMirrorBlip[],
  count: number
): boolean {
  ctx.clearRect(0, 0, width, height);

  // Filter strictly to ACC close-proximity threat zone
  let dangerCount = 0;
  let warnLeft = 0;  // 0 none, 1 amber close, 2 red overlap
  let warnRight = 0;
  let warnRear = 0;

  for (let i = 0; i < count; i++) {
    const b = blips[i];
    if (b.relDistM < -16.5 || b.relDistM > 13.0) continue;
    if (Math.abs(b.relLatM) > 7.5) continue;
    dangerCount++;
    const absD = Math.abs(b.relDistM);
    const absL = Math.abs(b.relLatM);
    const overlap = absD < 5.6 && absL < 4.5;
    const close = absD < 11.5 && absL < 5.8;
    const sev = overlap ? 2 : close ? 1 : 0;
    if (b.relLatM < -0.8) warnLeft = Math.max(warnLeft, sev);
    if (b.relLatM > 0.8) warnRight = Math.max(warnRight, sev);
    if (b.relDistM < -2.0 && absL < 3.2) warnRear = Math.max(warnRear, sev);
  }

  if (dangerCount === 0) return false;

  const cx = width * 0.5;
  const cy = height * 0.50;
  const rxMax = Math.min(width, height) * 0.45;

  // Light circular radar reticle matching unified HUD
  ctx.fillStyle = 'rgba(252, 253, 255, 0.90)';
  ctx.beginPath();
  ctx.arc(cx, cy, rxMax + 2, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(15, 23, 42, 0.20)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, rxMax + 2, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
  for (const r of [rxMax * 0.48, rxMax]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Subtle crosshairs
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
  ctx.beginPath();
  ctx.moveTo(cx, cy - rxMax);
  ctx.lineTo(cx, cy + rxMax);
  ctx.moveTo(cx - rxMax, cy);
  ctx.lineTo(cx + rxMax, cy);
  ctx.stroke();

  // ACC Directional Proximity Arcs (amber close / red wheel-to-wheel overlap!)
  const drawArc = (startA: number, endA: number, sev: number) => {
    if (sev === 0) return;
    ctx.strokeStyle = sev === 2 ? '#ef4444' : '#f59e0b';
    ctx.lineWidth = sev === 2 ? 4.0 : 2.6;
    ctx.beginPath();
    ctx.arc(cx, cy, rxMax, startA, endA);
    ctx.stroke();
  };
  drawArc(Math.PI * 0.72, Math.PI * 1.28, warnLeft);   // Left side arc
  drawArc(-Math.PI * 0.28, Math.PI * 0.28, warnRight); // Right side arc
  drawArc(Math.PI * 0.30, Math.PI * 0.70, warnRear);   // Rear closing arc

  // Scale: 1 meter -> px (1:1 aspect ratio so cars read identically to real track width!)
  const pxPerM = rxMax / 15.0;

  const drawF1Car = (x: number, y: number, fill: string, stroke: string) => {
    const cw = 2.0 * pxPerM;
    const ch = 5.2 * pxPerM;
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.roundRect(x - cw * 0.5, y - ch * 0.5, cw, ch, 1.5);
    ctx.fill();
    ctx.stroke();
    // Subtle front wing bar
    ctx.fillRect(x - cw * 0.58, y - ch * 0.5, cw * 1.16, 1.8);
  };

  // Player car (crisp dark center silhouette on light radar)
  drawF1Car(cx, cy, '#0f172a', '#ffffff');

  // Nearby rivals colored by overlap threat
  for (let i = 0; i < count; i++) {
    const b = blips[i];
    if (b.relDistM < -16.5 || b.relDistM > 13.0 || Math.abs(b.relLatM) > 7.5) continue;
    const ox = cx + b.relLatM * pxPerM;
    const oy = cy - b.relDistM * pxPerM;
    const absD = Math.abs(b.relDistM);
    const absL = Math.abs(b.relLatM);
    const isOverlap = absD < 5.6 && absL < 4.5;
    const isClose = absD < 11.5 && absL < 5.8;
    drawF1Car(
      ox,
      oy,
      isOverlap ? '#ef4444' : isClose ? '#f59e0b' : b.colorHex,
      isOverlap ? '#991b1b' : 'rgba(15, 23, 42, 0.45)'
    );
  }
  return true;
}
