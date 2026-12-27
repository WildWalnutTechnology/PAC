import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";
import { useRenderedAppearance } from "~/hooks/useTheme";
import type { ParticleDevice, ParticleStep } from "../connection/particleDevices";
import { localPlatform } from "./connectionDevices";
import type { OnboardingWaitProps } from "./OnboardingWait";
import { ConnectionSignal } from "./ConnectionSignal";
import "./connectionParticles.css";

const GrainMass = lazy(async () => {
  try {
    return await import("../connection/GrainMass");
  } catch {
    return { default: ({ fallback }: { readonly fallback?: ReactNode }) => <>{fallback}</> };
  }
});
const motionQuery = "(prefers-reduced-motion: reduce)";
function watchMotion(change: () => void) {
  const query = window.matchMedia(motionQuery);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}
function reducedMotion() {
  return window.matchMedia(motionQuery).matches;
}

interface Scene {
  readonly host: HTMLDivElement;
  readonly device: ParticleDevice;
  readonly step: ParticleStep;
  readonly targetOs: string | null | undefined;
  readonly exitBounds: DOMRect | null;
}
const Stage = createContext<Dispatch<SetStateAction<Scene | null>> | null>(null);

function Artwork({ device, step, targetOs }: Pick<Scene, "device" | "step" | "targetOs">) {
  const appearance = useRenderedAppearance();
  const fallback = (
    <ConnectionSignal destination="pac" targetOs={targetOs} paused={step === "interrupted"} />
  );
  const portable = device === "iPhone" || device === "Android" || device === "iPad";
  return (
    <Suspense fallback={null}>
      <GrainMass
        device={device}
        step={step}
        appearance={appearance}
        background="var(--entry-page, var(--color-pac-base))"
        style={{ display: "grid", placeItems: "center" }}
        scale={90}
        density={portable ? 2 : 4}
        fallback={fallback}
      />
    </Suspense>
  );
}

// The canvas lives in a portal. On a successful connection the same GPU
// simulation finishes over the mounted workspace, without retaining its controls.
export function ConnectionFlight({
  ready,
  children,
}: {
  readonly ready: boolean;
  readonly children: ReactNode;
}) {
  const [scene, setScene] = useState<Scene | null>(null);
  const bounds = scene?.exitBounds;
  const exiting = !!bounds && ready;
  if (bounds && !ready) setScene(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the detached canvas even if the window is hidden mid-transition
  useLayoutEffect(() => {
    if (!exiting || !scene) return;
    const release = () => setScene((current) => (current === scene ? null : current));
    const canvas = scene.host.querySelector("canvas");
    if (document.hidden || reducedMotion() || !canvas || canvas.style.opacity === "0") {
      release();
      return;
    }
    const timer = window.setTimeout(release, 650);
    document.addEventListener("visibilitychange", release);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", release);
    };
  }, [exiting, scene]);
  return (
    <Stage value={setScene}>
      {children}
      {scene &&
        createPortal(
          <Artwork
            device={scene.device}
            targetOs={scene.targetOs}
            step={exiting ? "ready" : scene.step}
          />,
          scene.host,
        )}
      {exiting && (
        <div
          aria-hidden="true"
          data-pac-flight=""
          ref={(node) => {
            if (!node || scene.host.parentElement === node) return;
            // Keep the first frame aligned even in a split-screen pane.
            node.style.setProperty("--flight-x", `${bounds.left + bounds.width / 2}px`);
            node.style.setProperty("--flight-y", `${bounds.top + bounds.height / 2}px`);
            node.style.setProperty("--flight-width", `${bounds.width}px`);
            node.style.setProperty("--flight-height", `${bounds.height}px`);
            node.appendChild(scene.host);
          }}
        />
      )}
    </Stage>
  );
}

export function ConnectionParticles({
  step,
  targetOs,
  paused = false,
}: {
  readonly step: ParticleStep;
  readonly targetOs: string | null | undefined;
  readonly paused?: boolean;
}) {
  const device = localPlatform(
    navigator,
    window.desktopBridge?.getClientPlatform?.(),
    window.__pacFormFactor,
  );
  const reduced = useSyncExternalStore(watchMotion, reducedMotion);
  const register = useContext(Stage);
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.className = "grid size-full place-items-center";
    return element;
  });
  const phase = paused ? "interrupted" : step;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep one WebGL host across React's gate-to-workspace DOM replacement
  useLayoutEffect(() => {
    if (!register || reduced) return;
    register({ host, device, step: phase, targetOs, exitBounds: null });
    return () => {
      const exitBounds = host.getBoundingClientRect();
      register((current) => (current?.host === host ? { ...current, exitBounds } : current));
    };
  }, [register, host, device, phase, targetOs, reduced]);
  return (
    <div
      data-pac-particles=""
      data-device={device}
      data-phase={phase}
      data-paused={paused}
      aria-hidden="true"
    >
      {reduced ? (
        <ConnectionSignal targetOs={targetOs} destination="pac" paused />
      ) : register ? (
        <div
          className="size-full"
          ref={(node) => {
            if (node && host.parentElement !== node) {
              node.appendChild(host);
            }
          }}
        />
      ) : (
        <Artwork device={device} targetOs={targetOs} step={phase} />
      )}
    </div>
  );
}

export function particleStep(stage: OnboardingWaitProps["connectionStage"]) {
  if (stage === "sync") return "sync";
  if (stage === "ssh" || stage === "runtime") return "secure";
  return "network";
}
