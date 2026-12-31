import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef } from "react";
import type { PacApi } from "../api";
import { DesktopMonitorPreview } from "../desktop/DesktopMonitorPreview";
import { activeSpaceOf, useDesktopCache, useDesktopSync } from "../desktop/desktopStore";

// The HUD is a separate, network-free renderer. Send only the selected desktop's
// read-only overview when neither a visible desktop nor an ACO frame is available.
export function NotchDesktopPreview({
  api,
  computerKey,
  publish,
}: {
  api: PacApi;
  computerKey: EnvironmentId;
  publish: (image: string) => void;
}) {
  const cache = useDesktopCache(computerKey);
  useDesktopSync(cache.state ? null : api, computerKey, { snapshot: true, stateOnly: true });
  const space = activeSpaceOf(cache);
  const key = JSON.stringify([computerKey, space?.spaceId, !!cache.state, !!cache.apps]);
  return <Snapshot key={key} computerKey={computerKey} publish={publish} />;
}

const loadSnapshotRenderer = () => import("html-to-image");

function Snapshot({
  computerKey,
  publish,
}: {
  computerKey: EnvironmentId;
  publish: (image: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rasterize the committed thumbnail once per desktop, cancelling on close or switch.
  useEffect(() => {
    let stopped = false;
    const render = async () => {
      const { toJpeg } = await loadSnapshotRenderer();
      const node = host.current?.querySelector<HTMLElement>("[data-pac-monitor-desktop]");
      if (stopped || !node) return;
      const image = await toJpeg(node, {
        canvasWidth: 480,
        canvasHeight: 270,
        pixelRatio: 1,
        skipFonts: true,
        quality: 0.82,
        style: { transform: "none" },
      });
      if (!stopped && image.startsWith("data:image/jpeg;base64,")) publish(image);
    };
    const timer = window.setTimeout(() => void render().catch(() => undefined), 160);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [publish]);

  return (
    <div
      ref={host}
      inert
      aria-hidden
      style={{
        position: "fixed",
        left: -1600,
        top: 0,
        width: 1280,
        height: 720,
        pointerEvents: "none",
      }}
    >
      <DesktopMonitorPreview computerKey={computerKey} status="online" thumbnail />
    </div>
  );
}
