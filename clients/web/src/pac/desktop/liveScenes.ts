import type { LiveWallpaperId } from "./appearance.logic";
import { createCloudscape } from "./cloudscape";
import { createMagneticWave } from "./magneticWave";
import { createMusicFluid } from "./musicFluid";
import { createStarRings } from "./starRings";
import { createOcean } from "./ocean";
import { createStarField } from "./starField";

type LiveScene = {
  readonly frameInterval: number;
  draw(
    time: number,
    x: number,
    y: number,
    intensity: number,
    night: number,
    bass?: number,
    treble?: number,
  ): boolean | "pending" | void;
  setCenterX?(centerX: number): void;
  ripple?(x: number, y: number, time: number): void;
  dispose(): void;
};

export function createLiveScene(
  canvas: HTMLCanvasElement,
  id: LiveWallpaperId,
  centerX = 0.5,
): LiveScene {
  if (id === "tide") return createCloudscape(canvas);
  if (id === "embers") return createOcean(canvas);
  if (id === "rings") return createStarRings(canvas);
  if (id === "ferro") return createMagneticWave(canvas, centerX);
  if (id === "fluid") return createMusicFluid(canvas);
  return createStarField(canvas);
}
