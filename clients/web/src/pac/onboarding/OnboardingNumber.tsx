import { useLayoutEffect, useRef } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";

import { mount, text } from "../account/edgeAtmos.js";

export function OnboardingNumber({
  number,
  from,
}: {
  readonly number: string;
  readonly from?: string | undefined;
}) {
  const appearance = useRenderedAppearance();
  const ref = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the shared PAC VI animation in the DOM
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const options = {
      tone: appearance === "light" ? "light" : "brand",
      width: 448,
      height: 360,
      y: 33 / 360,
      w: 182.4 / 448,
      h: 114 / 360,
      bg: "transparent",
      autoplay: false,
    } as const;
    const current = document.createElement("div");
    current.className = "pac-number-incoming";
    node.append(current);
    const scene = mount(current, { ...options, form: text(number) });
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scene.settle();
    if (!reduce && from) {
      const previous = document.createElement("div");
      previous.className = "pac-number-outgoing absolute inset-0";
      node.append(previous);
      mount(previous, { ...options, form: text(from) }).settle();
      // Paper 25.2 uses one continuous wash beneath both number forms.
      previous.querySelector(".ea-wash")?.remove();
      previous.addEventListener("animationend", () => previous.remove(), { once: true });
    }
    return () => {
      node.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
      node.replaceChildren();
    };
  }, [appearance, number, from]);

  return (
    <div data-pac-onboarding-number="" aria-hidden>
      <div ref={ref} className="relative" />
    </div>
  );
}
