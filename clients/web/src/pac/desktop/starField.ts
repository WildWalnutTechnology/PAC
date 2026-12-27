// A small, deterministic constellation. The desktop owns timing, visibility and motion preferences.
export function createStarField(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  const stars = Array.from({ length: 360 }, (_, i) => ({
    u: (i * 0.7548776662) % 1,
    v: (i * 0.569840291) % 1,
    size: 0.55 + (i % 5) * 0.18,
    speed: 0.08 + (i % 13) * 0.045,
  }));
  return {
    frameInterval: 1000 / 24,
    draw(time: number, x: number, y: number, intensity: number, night: number) {
      if (!context) return false;
      const { width, height } = canvas;
      const backdrop = context.createLinearGradient(0, 0, width, height);
      backdrop.addColorStop(0, "#e3ecff");
      backdrop.addColorStop(1, "#b6c8ec");
      context.fillStyle = backdrop;
      context.fillRect(0, 0, width, height);
      context.globalAlpha = night;
      context.fillStyle = "#0d1020";
      context.fillRect(0, 0, width, height);
      context.fillStyle = night > 0.5 ? "#f0f5ff" : "#536ba0";
      for (const star of stars) {
        const phase = time * star.speed + star.u * 50;
        context.globalAlpha = 0.55 + 0.3 * Math.sin(phase);
        const left = star.u * width + (x - 0.5) * intensity * star.size * 14;
        const top = star.v * height + (y - 0.5) * intensity * star.size * 14;
        context.beginPath();
        context.arc(left, top, star.size, 0, 2 * Math.PI);
        context.fill();
      }
      context.globalAlpha = 1;
      return true;
    },
    dispose() {
      context?.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
}
