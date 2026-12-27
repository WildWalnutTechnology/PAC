import { sparkLimits } from "../shared/sparklines.js";
import type { SheetLayout } from "./layout";
import type { Sparkline } from "./types";

export function paintSparkline(
  ctx: CanvasRenderingContext2D, layout: SheetLayout, z: number,
  rect: { x: number; y: number; w: number; h: number }, sp: Sparkline,
) {
  const pad = 3 * z;
  const x0 = rect.x + pad, y0 = rect.y + pad;
  const w = rect.w - pad * 2 - 1, h = rect.h - pad * 2 - 1;
  if (w <= 0 || h <= 0) return;
  const data = layout.sparkData(sp, w * Math.max(1, Math.abs(ctx.getTransform().a)));
  if (!data || data.first < 0) return;
  const { low, high, first, last, positions, length: n } = data;
  const points: (number | null)[] = data.points;
  const { min, max } = sparkLimits(sp, data, layout.sparkScale(sp));
  const y = (v: number) => y0 + h - ((v - min) / (max - min)) * h;
  const index = (i: number) => positions ? positions[i] : i;
  const order = (i: number) => sp.reverse ? n - index(i) - 1 : index(i);
  const mk = sp.markers ?? {};
  const mark = (i: number, v: number) =>
    (v === high && mk.high) || (v === low && mk.low) || (index(i) === first && mk.first) ||
    (index(i) === last && mk.last) || (v < 0 && mk.negative);
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);
  ctx.clip();
  if (sp.axis && (sp.type === "winloss" || (min <= 0 && max >= 0))) {
    const pos = sp.type === "winloss" ? y0 + h / 2 : y(0);
    ctx.fillStyle = sp.axisColor ?? "#888888";
    ctx.fillRect(x0, Math.round(pos), w, z);
  }
  if (sp.type === "line") {
    const x = (i: number) => x0 + (n === 1 ? w / 2 : (order(i) / (n - 1)) * w);
    ctx.strokeStyle = sp.color;
    ctx.lineWidth = (sp.weight ?? 1.125) * 4 / 3 * z;
    ctx.lineJoin = "round";
    ctx.beginPath();
    let started = false;
    points.forEach((v, i) => {
      if (v === null) {
        if (sp.blanks === "gap") started = false;
        return;
      }
      if (!started) ctx.moveTo(x(i), y(v));
      else ctx.lineTo(x(i), y(v));
      started = true;
    });
    ctx.stroke();
    points.forEach((v, i) => {
      if (v == null) return;
      const color = mark(i, v) || mk.all || (first === last && sp.color);
      if (!color) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x(i), y(v), 2.5 * z, 0, Math.PI * 2);
      ctx.fill();
    });
  } else {
    const bw = w / n, mid = y0 + h / 2;
    const thickness = positions ? Math.max(0.75, bw * 0.7) : bw * 0.7;
    points.forEach((v, i) => {
      if (v == null || v === 0) return;
      ctx.fillStyle = mark(i, v) || (sp.type === "winloss" && v < 0 ? "#d83931" : sp.color);
      const x = x0 + (order(i) + 0.15) * bw;
      if (sp.type === "winloss") ctx.fillRect(x, v > 0 ? y0 + 1 : mid + 1, thickness, Math.max(1, h / 2 - 2));
      else {
        const top = Math.max(y0, y(Math.max(v, 0)));
        const bottom = Math.min(y0 + h, y(Math.min(v, 0)));
        if (bottom > top) ctx.fillRect(x, top, thickness, Math.max(1, bottom - top));
      }
    });
  }
  ctx.restore();
}
