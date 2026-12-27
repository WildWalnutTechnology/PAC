export const retreatMs = 1620;
const spreadMs = 1950;

// Render the soft light at low resolution. The text stays on its own
// device-resolution canvas, sharing only the advancing alpha mask.
export function createWorkGlow(host: HTMLElement, sourceX: number, sourceY: number) {
  const canvas = host.querySelector<HTMLCanvasElement>("[data-work-halo]")!;
  const ctx = canvas.getContext("2d");
  const box = canvas.getBoundingClientRect();
  if (!ctx || !box.width || !box.height) return;
  const dark = !!host.closest(".dark");
  const scale = Math.min(0.24, 144 / Math.max(box.width, box.height));
  const w = Math.max(1, Math.round(box.width * scale));
  const h = Math.max(1, Math.round(box.height * scale));
  canvas.width = w;
  canvas.height = h;
  const light = ctx.createImageData(w, h);
  const mask = document.createElement("canvas");
  mask.width = w;
  mask.height = h;
  const alpha = mask.getContext("2d");
  if (!alpha) return;
  const matte = alpha.createImageData(w, h);
  const ox = sourceX / box.width;
  const oy = sourceY / box.height;
  const sin = Math.sin;
  let travel = 0;
  let time = 0;
  const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

  const draw = (dt: number, running: boolean, sweep: boolean) => {
    if (!running && !travel && !sweep) return;
    time += dt / 1000;
    travel = Math.min(1, Math.max(0, travel + dt / (running ? spreadMs : -retreatMs)));
    const front = 1.52 * smooth(travel) - 0.17;
    const moving = travel < 1;
    // Displace the diagonal flow in two directions at different speeds.
    // Anchor the displacement at the portrait, so even a reversal starts
    // from the same spot. The trailing color has no periodic wave fronts.
    const t = time;
    for (let j = 0, k = 0; j < h; j++) {
      const y = (j + 0.5) / h - oy;
      for (let i = 0; i < w; i++, k += 4) {
        const x = (i + 0.5) / w - ox;
        const along = 0.53 * Math.abs(x) + 0.47 * Math.abs(y);
        const across = y - x;
        const curl = sin(4.6 * x + 2.7 * y - 0.81 * t) + 0.56 * sin(6.2 * y - 2.4 * x + 0.69 * t);
        const bend = sin(5.4 * across + curl * 1.85 + 0.38 * t);
        const fold = sin(8.2 * x + 4.3 * y - 0.98 * t + 1.35 * bend);
        const distance = along + Math.min(0.16, along * 0.68) * (0.71 * bend + 0.29 * fold);
        const delta = front - distance;
        const reveal = smooth((delta + 0.09) / 0.18);
        if (sweep && moving) matte.data[k + 3] = 255 * reveal;
        const edge = smooth(1 - Math.abs(delta) / 0.17);
        const strand = smooth(1 - Math.abs(0.82 * curl + 0.36 * bend + 0.16 * fold - 0.35));
        const glow = 0.5 + 0.5 * sin(3.7 * across + curl + 0.56 * t);
        const blue = smooth(0.52 + 0.35 * bend + 0.32 * fold + 0.2 * curl);
        const intensity =
          reveal * (0.025 + strand * (0.07 + 0.16 * glow) + 0.065 * glow) +
          edge * (0.17 + 0.23 * glow);
        light.data[k] = 88 - 75 * blue;
        light.data[k + 1] = 48 + 110 * blue;
        light.data[k + 2] = 255;
        light.data[k + 3] = (dark ? 230 : 128) * intensity;
      }
    }
    ctx.putImageData(light, 0, 0);
    if (sweep && moving) {
      alpha.putImageData(matte, 0, 0);
      return mask;
    }
    return;
  };
  return {
    draw,
    release(present: ((mask: HTMLCanvasElement) => void) | undefined, finish: () => void) {
      // Manual stop can interrupt a wave. Finish its retreat unless the
      // view went away or a new transition has already taken over this canvas.
      let last = performance.now();
      function retract(now: number) {
        if (!host.isConnected || host.hasAttribute("data-moving")) return;
        const matte = draw(Math.max(0, Math.min(50, now - last)), false, !!present);
        if (matte) present?.(matte);
        last = now;
        if (travel) requestAnimationFrame(retract);
        else finish();
      }
      if (travel) requestAnimationFrame(retract);
      else finish();
    },
  };
}
