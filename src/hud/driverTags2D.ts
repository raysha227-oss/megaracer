export interface ProjectedDriverTag {
  code: string;
  teamHex: string;
  x: number;
  y: number;
  distM: number;
}

/**
 * Lightweight 2D floating driver tags (`GAS`, `HAD`, `NOR`, `LAW`) matching the earlier visual baseline.
 * Drawn directly onto a single transparent 2D canvas overlay — zero WebGL draw calls, zero React state.
 */
export function drawDriverTags2D(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  tags: ProjectedDriverTag[],
  count: number
): void {
  ctx.clearRect(0, 0, width, height);
  if (count === 0) return;

  ctx.font = '800 10px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const placed: Array<{ x: number; y: number }> = [];

  for (let i = 0; i < count; i++) {
    const t = tags[i];
    if (t.x < 30 || t.x > width - 30 || t.y < 36 || t.y > height - 46) continue;
    const w = 34;
    const h = 15;
    const bx = Math.round(t.x - w * 0.5);
    let by = Math.round(t.y - h - 4);

    // Vertical stagger so close grid packs (e.g. HAD/PIA/NOR) never overlap
    for (let attempt = 0; attempt < 6; attempt++) {
      const collides = placed.some(
        (p) => Math.abs(p.x - bx) < w + 2 && Math.abs(p.y - by) < h + 2
      );
      if (!collides) break;
      by -= h + 3;
    }
    placed.push({ x: bx, y: by });

    const alpha = t.distM > 70 ? Math.max(0.38, 1 - (t.distM - 70) / 110) : 1;
    ctx.globalAlpha = alpha;

    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.beginPath();
    ctx.roundRect(bx, by, w, h, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.20)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = t.teamHex;
    ctx.fillRect(bx, by + 2, 3, h - 4);

    ctx.fillStyle = '#0f172a';
    ctx.fillText(t.code, t.x + 1.5, by + h * 0.5 + 0.5);
  }
  ctx.globalAlpha = 1;
}
