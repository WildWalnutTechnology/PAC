import type { Spirit } from "../appearance.ts";

export type PortraitState =
  | "idle"
  | "thinking"
  | "running"
  | "searching"
  | "computerRunning"
  | "controllingComputer"
  | "needYou"
  | "done"
  | "error"
  | "offline";
export class Buddy {
  constructor(
    svg: SVGSVGElement,
    persona: object,
    options: {
      botId?: string;
      spirit?: Spirit | undefined;
      compact: boolean;
      size?: number;
      state: PortraitState;
      syncKey?: string;
      interactive: boolean;
      still: boolean;
      follow?: boolean;
      idleTricks?: boolean;
    },
  );
  setState(state: PortraitState): void;
  setSpirit(spirit: Spirit): void;
  poke(): void;
  setIdleTricks(enabled: boolean): void;
  step(seconds: number, frame: number): void;
  dispose(): void;
}
