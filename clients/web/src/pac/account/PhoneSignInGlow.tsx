import { useEffect, useRef } from "react";

// Match the home page's DesktopGlow without importing the site into the client.
const { sin, cos } = Math;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function smooth(t: number) {
  t = Math.max(0, Math.min(1, t));
  return t * t * (3 - 2 * t);
}

// Sample one continuous color field. Its three contours never detach from
// the bottom edge. Their heights and the colors along them evolve separately.
function drawField(image: ImageData, t: number) {
  const { width, height, data } = image;
  for (let i = 0; i < width; i++) {
    const x = i / width;
    const u = x + 0.066 * sin(5 * x - 0.75 * t) + 0.034 * cos(9 * x + 0.58 * t);
    const right = smooth((u - 0.16) / 0.72);
    const crest = 0.32 + 0.35 * right + 0.085 * sin(8 * x - t) + 0.06 * sin(14 * u + 0.63 * t);
    const rim = crest * 0.76 + 0.045 * cos(15 * u - 0.7 * t);
    const core = rim * 0.68 + 0.04 * sin(23 * u + 0.9 * t);
    const violet = smooth(0.5 + 0.5 * sin(12 * u - 0.7 * t));
    const cyan = smooth(1 - 3 * u);
    const accent = smooth(0.56 + 0.36 * cos(19 * u - t) + 0.16 * sin(27 * x + 0.5 * t));

    for (let j = 0; j < height; j++) {
      const y = 1 - j / height;
      const glow = smooth((crest + 0.43 - y) / 0.7);
      const blue = smooth((crest + 0.12 - y) / 0.33);
      const edge = smooth((rim + 0.1 - y) / 0.21);
      const inner = smooth((core + 0.07 - y) / 0.18) * (0.48 + 0.42 * accent);
      const k = (j * width + i) * 4;
      data[k] = mix(
        mix(mix(57 + 46 * right, 21, blue), 64 + 68 * violet, edge),
        168 + 41 * violet,
        inner,
      );
      data[k + 1] = mix(
        mix(mix(47, 94 + 72 * cyan, blue), 169 - 68 * violet, edge),
        175 + 33 * cyan,
        inner,
      );
      data[k + 2] = 208 + 45 * blue;
      data[k + 3] = glow * (105 + 96 * blue + 38 * edge) * (0.6 + 0.4 * right);
    }
  }
}

export function PhoneSignInGlow() {
  const canvas = useRef<HTMLCanvasElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drive the canvas only while the sign-in view is visible.
  useEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext("2d");
    if (!node || !ctx) return;
    const pixels = ctx.createImageData(node.width, node.height);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = 0;
    let time = 0;
    const render = (now: number) => {
      if (!last || now - last >= 32) {
        if (last) time += Math.min(now - last, 80) / 1000;
        last = now;
        drawField(pixels, time);
        ctx.putImageData(pixels, 0, 0);
      }
      if (!reduced.matches) frame = requestAnimationFrame(render);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (!document.hidden) render(performance.now());
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    reduced.addEventListener("change", sync);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", sync);
      reduced.removeEventListener("change", sync);
    };
  }, []);
  return (
    <div data-pac-entry-glow="" aria-hidden="true">
      <div />
      <div />
      <div />
      <div />
      <canvas ref={canvas} width={160} height={112} />
    </div>
  );
}
