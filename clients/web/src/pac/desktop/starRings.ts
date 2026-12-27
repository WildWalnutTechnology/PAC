import { createStarRings as createRings } from "../../../../../shared/pac-artwork/starRings";

export function createStarRings(canvas: HTMLCanvasElement) {
  const rings = createRings(canvas);
  return {
    get frameInterval() {
      return rings.frameInterval;
    },
    // Extra wallpaper arguments are audio levels, not the website's layout anchor.
    draw(time: number, x: number, y: number, intensity: number, night: number) {
      return rings.draw(time, x, y, intensity, night);
    },
    dispose: rings.dispose,
  };
}
