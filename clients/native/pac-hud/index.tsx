// PAC: Agent HUD hover, procedural marks and sessions in a floating island.
// Apache-2.0. See vendor/LICENSE and vendor/NOTICE.md.
import { createRoot } from "react-dom/client";
import type { DesktopNotchAction, DesktopNotchState } from "@t3tools/pac-bridge";
import { Island } from "./Island";

export interface Page {
  state: DesktopNotchState;
  metrics: {
    zoom: number;
    barHeight: number;
    capsuleTop: number;
    hasNotch: boolean;
    cameraWidth: number;
    viewportWidth: number;
    viewportHeight: number;
  };
}

declare global {
  interface Window {
    notch: {
      onState(listener: (page: Page | null) => void): () => void;
      act(action: DesktopNotchAction): void;
      dropZone(width: number, top: number, height: number): void;
      hit(inside: boolean): void;
    };
  }
}

const root = createRoot(document.getElementById("hud")!);
window.notch.onState((page) => {
  if (!page) {
    root.render(null);
    return;
  }
  root.render(
    <Island
      key={[
        page.metrics.hasNotch,
        page.metrics.cameraWidth,
        page.metrics.zoom,
        page.state.live?.scope,
      ].join(":")}
      {...page}
    />,
  );
});
