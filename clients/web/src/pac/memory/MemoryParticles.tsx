import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { useMediaQuery } from "~/hooks/useMediaQuery";

interface Position {
  x: number;
  y: number;
}
interface Cloud extends Position {
  color: string;
  semantic: boolean;
  active: boolean;
  muted: boolean;
}

function particles(count: number, seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
  return Array.from({ length: count }, () => ({
    phase: next(),
    angle: next() * Math.PI * 2,
    drift: next() - 0.5,
    speed: 0.8 + next() * 0.4,
    radius: 0.08 + next() ** 2 * 1.14 + (next() < 0.14 ? next() * 1.5 : 0),
  }));
}

const dust = particles(1800, 7919);
const stream = particles(1200, 15401);

function drawCloud(
  ctx: CanvasRenderingContext2D,
  cloud: Cloud,
  index: number,
  time: number,
  compact: boolean,
  cursor: Position | null,
) {
  const { x, y, color, active, muted, semantic } = cloud;
  const distance = Math.hypot(x, y);
  const center = index === 0;
  const radius = (center ? 63 : 32) * (compact ? 0.75 : 1);
  const opacity = muted ? 0.25 : active ? 1.25 : 1;
  ctx.fillStyle = color;
  const point = (px: number, py: number, size: number) => {
    if (cursor) {
      const dx = px - cursor.x;
      const dy = py - cursor.y;
      const falloff = 1 - (dx * dx + dy * dy) / 6400;
      if (falloff > 0) {
        const force = falloff * falloff;
        px += (dx - dy * 0.55) * force;
        py += (dy + dx * 0.55) * force;
        size *= 1 + 0.7 * force;
      }
    }
    ctx.fillRect(px - size / 2, py - size / 2, size, size);
  };
  const count = center ? dust.length : 460;
  for (let i = 0; i < count; i++) {
    const { angle, radius: r, drift, speed } = dust[i]!;
    const a = angle + index + time * (drift * 0.18 + 0.28) * speed;
    const length = radius * r * (1 + 0.14 * Math.sin(a * 3 + index + r * 4 - time * 0.65));
    const bright = i % 7 === 0 && r < 1;
    ctx.globalAlpha = (bright ? 0.7 : r > 1 ? 0.21 : 0.4) * opacity;
    point(x + length * Math.cos(a), y + length * 0.8 * Math.sin(a), bright ? 1.9 : 1.2);
  }
  if (!semantic || !distance) return;
  const n = Math.min(stream.length, Math.ceil(distance * 2.6));
  for (let i = 0; i < n; i++) {
    const { phase, speed, drift, angle } = stream[i]!;
    const t = (phase + index * 0.153 + (time * speed * 78) / Math.max(160, distance)) % 1;
    const spread = Math.sin(t * Math.PI);
    const offset = drift ** 3 * 205 + Math.sin(t * 10 - time * 1.6 + index) * Math.cos(angle) * 10;
    const along = t * (0.94 + 0.06 * t);
    const across = 0.32 * t * (1 - t) + (spread * offset) / distance;
    const bright = i % 13 === 0;
    ctx.globalAlpha = (bright ? 0.78 : 0.31) * opacity;
    point(x * along - y * across, y * along + x * across, bright ? 2.1 : 1.1);
  }
}

export function MemoryParticles({
  clouds,
  compact,
  pointer,
}: {
  clouds: readonly Cloud[];
  compact: boolean;
  pointer: RefObject<Position | null>;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const width = 2 * Math.ceil(Math.max(...clouds.map((c) => Math.abs(c.x)), 50) + 130);
  const height = 2 * Math.ceil(Math.max(...clouds.map((c) => Math.abs(c.y)), 50) + 110);
  const renderFrame = useEffectEvent((ctx: CanvasRenderingContext2D, time: number) => {
    ctx.clearRect(-width / 2, -height / 2, width, height);
    clouds.forEach((cloud, i) =>
      drawCloud(ctx, cloud, i, time, compact, reduced ? null : pointer.current),
    );
  });
  const scene = clouds
    .map((c) => [c.x, c.y, c.color, c.semantic, c.active, c.muted].join())
    .join("|");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- redraw the static frame when reduced motion is enabled
  useEffect(() => {
    if (!reduced || !scene) return;
    const ctx = ref.current?.getContext("2d");
    if (ctx) renderFrame(ctx, 0);
  }, [reduced, scene]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- animate only while the graph canvas is visible
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const ratio = Math.min(2, window.devicePixelRatio);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, canvas.width / 2, canvas.height / 2);
    renderFrame(ctx, 0);
    if (reduced) return;
    let frame = 0;
    let previous = 0;
    let elapsed = 0;
    let visible = false;
    const tick = (now: number) => {
      if (now - previous >= 32) {
        elapsed += Math.min(64, now - previous) / 1000;
        previous = now;
        renderFrame(ctx, elapsed);
      }
      frame = requestAnimationFrame(tick);
    };
    const update = () => {
      cancelAnimationFrame(frame);
      if (visible && !document.hidden) frame = requestAnimationFrame(tick);
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting === true;
      update();
    });
    observer.observe(canvas);
    document.addEventListener("visibilitychange", update);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [width, height, reduced]);
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute -translate-1/2"
      style={{ width, height }}
    />
  );
}
