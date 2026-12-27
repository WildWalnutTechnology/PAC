import { useEffect, useRef, type ReactNode } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { observeResize } from "~/lib/observeResize";

import { PAC_LOGO_PATHS, PAC_LOGO_VIEW_BOX } from "../shell/logoMask";
import { mount, stroke } from "./edgeAtmos.js";

function reflectionImage(bounds: DOMRect, logo: DOMRect) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 192;
  const context = canvas.getContext("2d");
  if (!context) return "none";

  const { width, height } = canvas;
  const image = context.createImageData(width, height);
  const start = (logo.top - bounds.top + logo.height * 0.36) / bounds.height;
  const leftOrigin = (logo.left - bounds.left + logo.width * 0.035) / bounds.width;
  const rightOrigin = (logo.right - bounds.left - logo.width * 0.035) / bounds.width;

  for (let row = Math.ceil(start * height); row < height; row++) {
    const depth = (row / height - start) / (1 - start);
    const spread = depth * (1.28 - 0.28 * depth);
    const leftCenter = leftOrigin + (0.095 - leftOrigin) * spread;
    const rightCenter = rightOrigin + (0.92 - rightOrigin) * spread;
    const radius = (logo.width / bounds.width) * 0.21 + 0.16 * spread;
    const falloff = (1 - Math.exp(-42 * depth ** 2)) * (1 - 0.85 * depth);

    for (let column = 0; column < width; column++) {
      const x = column / (width - 1);
      const blue = Math.exp(-0.5 * ((x - leftCenter) / radius) ** 2);
      const red = 0.85 * Math.exp(-0.5 * ((x - rightCenter) / radius) ** 2);
      const weight = blue + red;
      const warm = red / weight;
      const pixel = (row * width + column) * 4;
      image.data[pixel] = 35 + 194 * warm;
      image.data[pixel + 1] = 55 + 4 * warm;
      image.data[pixel + 2] = 224 - 173 * warm;
      image.data[pixel + 3] = 255 * falloff * Math.min(1, weight);
    }
  }

  context.putImageData(image, 0, 0);
  return `url("${canvas.toDataURL()}")`;
}

export function PacSignInTexture({
  status,
  scope = "button",
}: {
  readonly status: string;
  readonly scope?: "button" | "field";
}) {
  const trace = `desktopBridge.pac.signIn()    account.status = ${status}    `;
  const rows = Array.from({ length: scope === "field" ? 48 : 12 }, (_, index) => {
    const offset = (index * 17) % trace.length;
    return `${trace.slice(offset)}${trace.repeat(scope === "field" ? 5 : 2)}${trace.slice(0, offset)}`;
  }).join("\n");

  return (
    <div data-pac-sign-in-code={scope} aria-hidden>
      <div>
        <pre>{rows}</pre>
        <pre>{rows}</pre>
      </div>
    </div>
  );
}

export function PacSignInVisual({
  status,
  field,
}: {
  readonly status: string;
  readonly field?: ReactNode;
}) {
  const appearance = useRenderedAppearance();
  const visualRef = useRef<HTMLDivElement>(null);
  const markRef = useRef<SVGSVGElement>(null);
  const lightRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mount and resize the Paper lighting scene outside React.
  useEffect(() => {
    const visual = visualRef.current;
    const mark = markRef.current;
    const light = lightRef.current;
    if (!visual || !mark || !light) return;

    const root = light.closest("#root");
    const form = stroke(PAC_LOGO_PATHS.join(" "), 42, { bounds: [30, 47, 1147, 471] });
    let controller: ReturnType<typeof mount> | undefined;
    let started = false;
    let entering = false;
    let frame = 0;
    let resizeTimer: number | undefined;
    let lastSize = "";
    let rendered: DOMRect | undefined;
    const backdrop = light.closest("[data-pac-backdrop]");
    const syncMotion = () => {
      const { visible, focused } = getDocumentActivity();
      const active = visible && focused;
      backdrop?.toggleAttribute("data-pac-sign-in-resting", !active);
      if (!controller || !started || entering || root?.hasAttribute("inert")) return;
      if (active) controller.live();
      else controller.pause();
    };

    const play = () => {
      const scene = controller;
      if (!scene) return;
      if (root?.hasAttribute("inert")) {
        if (!started && root.hasAttribute("data-pac-sign-in-reveal")) {
          started = true;
          scene.settle();
        }
        return;
      }
      revealObserver.disconnect();
      if (started) {
        syncMotion();
        return;
      }
      started = true;
      entering = true;
      void Promise.allSettled([scene.enter()]).then(() => {
        if (controller !== scene) return;
        entering = false;
        syncMotion();
      });
    };
    const revealObserver = new MutationObserver(play);
    if (root)
      revealObserver.observe(root, {
        attributes: true,
        attributeFilter: ["inert", "data-pac-sign-in-reveal"],
      });

    const renderScene = () => {
      frame = 0;
      const bounds = light.getBoundingClientRect();
      const logo = mark.getBoundingClientRect();
      if (!bounds.width || !bounds.height || !logo.width) return;
      const size = `${bounds.width}:${bounds.height}:${logo.width}:${logo.top - bounds.top}`;
      if (lastSize === size) {
        controller?.node.style.removeProperty("transform");
        return;
      }
      rendered = bounds;
      lastSize = size;

      controller?.stop();
      light.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
      visual.style.setProperty("--pac-sign-in-reflection", reflectionImage(bounds, logo));
      const resolution = Math.min(1, 1000 / bounds.width);
      controller = mount(light, {
        form,
        tone: appearance === "light" ? "light" : "brand",
        width: bounds.width * resolution,
        height: bounds.height * resolution,
        size: bounds.width,
        x: 0.5,
        y: (logo.top - bounds.top) / bounds.height,
        w: logo.width / bounds.width,
        h: logo.height / bounds.height,
        soft: 0.2,
        spread: "wide",
        bg: "transparent",
        autoplay: false,
      });
      mark.style.opacity = "0";
      if (started) {
        entering = false;
        controller.settle();
        syncMotion();
      } else {
        play();
      }
    };

    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(renderScene);
    };
    const resize = () => {
      if (!controller || !rendered) return schedule();
      // Stretch the current lighting during a drag. Rebuild the SVG mask and the
      // reflection just once at the final dimensions, outside the resize observer.
      const { width, height } = light.getBoundingClientRect();
      if (!width || !height) return;
      controller.node.style.transformOrigin = "0 0";
      controller.node.style.transform = `scale(${width / rendered.width}, ${height / rendered.height})`;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(schedule, 120);
    };
    const stopObserving = observeResize([light, mark], resize);
    const unsubscribe = subscribeDocumentActivity(syncMotion);
    syncMotion();
    schedule();
    return () => {
      window.clearTimeout(resizeTimer);
      window.cancelAnimationFrame(frame);
      stopObserving();
      revealObserver.disconnect();
      unsubscribe();
      backdrop?.removeAttribute("data-pac-sign-in-resting");
      const scene = controller;
      controller = undefined;
      scene?.stop();
      light.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
      light.replaceChildren();
      visual.style.removeProperty("--pac-sign-in-reflection");
      mark.style.removeProperty("opacity");
    };
  }, [appearance]);

  return (
    <div
      ref={visualRef}
      className="pointer-events-none absolute inset-0 overflow-hidden"
      aria-hidden
    >
      <div ref={lightRef} data-pac-sign-in-fall="" />
      <div data-pac-sign-in-ambient="">
        {field ?? <PacSignInTexture status={status} scope="field" />}
      </div>
      <svg ref={markRef} data-pac-sign-in-mark="" viewBox={PAC_LOGO_VIEW_BOX}>
        <g fill="none" stroke="currentColor" strokeWidth="42" strokeLinecap="round">
          {PAC_LOGO_PATHS.map((path) => (
            <path key={path} d={path} />
          ))}
        </g>
      </svg>
    </div>
  );
}
