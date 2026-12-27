import type { EnvironmentId } from "@t3tools/contracts";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { pacBridge } from "../account/pacAccountStore";
import { PacLoaderBlock } from "../cache/PacLoading";
import { PacComputerScope } from "../usePacApi";
import type { PacComputerStatus } from "../workspace/computers.logic";
import { DesktopMonitorPreview } from "./DesktopMonitorPreview";
import { useLiveDesktops } from "./liveDesktopSource";

const Desktop = lazy(() => import("./index").then(({ DesktopPage }) => ({ default: DesktopPage })));

function visibleArea(node: HTMLElement) {
  const rect = node.getBoundingClientRect();
  const x = Math.ceil(rect.left);
  const y = Math.ceil(rect.top);
  const width = Math.floor(rect.right) - x;
  const height = Math.floor(rect.bottom) - y;
  if (
    !node.isConnected ||
    width < 1 ||
    height < 1 ||
    x < 0 ||
    y < 0 ||
    rect.right > innerWidth + 1 ||
    rect.bottom > innerHeight + 1
  )
    return null;
  return { x, y, width, height };
}

export function LiveDesktopThumbnail({
  computerKey,
  status,
}: {
  readonly computerKey: EnvironmentId;
  readonly status: PacComputerStatus;
}) {
  const host = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(false);
  const sources = useLiveDesktops((s) => s.nodes);
  let source: HTMLElement | undefined;
  let inPanel = false;
  for (const [node, desktop] of sources) {
    if (desktop.computerKey !== computerKey) continue;
    source = node;
    inPanel = desktop.embedded;
    if (inPanel) break;
  }
  const capture = pacBridge()?.captureAppDesktopFrame;
  const [frameState, setFrameState] = useState<"waiting" | "live" | "fallback">("waiting");
  const mirroring = !!source && !!capture && frameState === "live";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only visible cards consume frames.
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    let intersects = false;
    const update = () => setVisible(intersects && !document.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      intersects = entry?.isIntersecting === true;
      update();
    });
    observer.observe(node);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the actual compositor surface, including iframe and canvas content.
  useEffect(() => {
    if (!visible || !source || !capture) return;
    let stopped = false;
    let timer: number;
    const read = async () => {
      const bounds = visibleArea(source);
      const frame = bounds && (await capture(bounds).catch(() => null));
      if (stopped) return;
      const current = visibleArea(source);
      const valid =
        frame &&
        bounds &&
        current &&
        bounds.x === current.x &&
        bounds.y === current.y &&
        bounds.width === current.width &&
        bounds.height === current.height;
      if (valid && img.current) img.current.src = frame;
      setFrameState(valid ? "live" : "fallback");
      timer = window.setTimeout(() => void read(), 125);
    };
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
      setFrameState("waiting");
      img.current?.removeAttribute("src");
    };
  }, [source, capture, visible]);
  return (
    <div
      ref={host}
      inert
      aria-hidden
      data-pac-desktop-preview-panel={inPanel || undefined}
      className="relative aspect-video w-full overflow-hidden bg-background"
    >
      <img
        ref={img}
        hidden={!mirroring}
        alt=""
        className="absolute inset-0 size-full object-contain"
      />
      {inPanel && !mirroring && (
        <DesktopMonitorPreview thumbnail computerKey={computerKey} status={status} />
      )}
      {visible && !inPanel && !mirroring && (!source || !capture || frameState === "fallback") && (
        <div className="@container absolute inset-0">
          <div className="flex h-[720px] w-[1280px] origin-top-left flex-col [transform:scale(calc(100cqw/1280px))]">
            <PacComputerScope value={computerKey}>
              <Suspense fallback={<PacLoaderBlock />}>
                <Desktop subpath="" embedded miniature />
              </Suspense>
            </PacComputerScope>
          </div>
        </div>
      )}
      {visible && !inPanel && source && capture && frameState === "waiting" && <PacLoaderBlock />}
    </div>
  );
}
