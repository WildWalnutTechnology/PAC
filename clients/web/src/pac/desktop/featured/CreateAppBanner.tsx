import { useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { useState, type PointerEvent } from "react";

import hammer from "./build-hammer.webp";
import "./createAppBanner.css";

function canAnimate() {
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Keep the contact point under the pointer without a React render on every move.
function aim({
  currentTarget: button,
  pointerType,
  clientX,
  clientY,
}: PointerEvent<HTMLButtonElement>) {
  if (pointerType === "touch" || button.disabled || !canAnimate()) return;
  const bounds = button.getBoundingClientRect();
  const x = clientX - bounds.left;
  const y = clientY - bounds.top;
  const reach = x / bounds.width;
  // Aim the handle away from the copy and turn it inward near the edges.
  const top = Math.min(1, Math.max(0, (y - 21) / 43));
  const bottom = Math.min(1, Math.max(0, (y - bounds.height + 56) / 36));
  const overCopy = Math.min(1, Math.max(0, (0.56 - reach) * 7));
  const angle = -33 + top * (33 + Math.max(overCopy * 102, bottom * 68));
  button.dataset.grip = pointerType;
  button.style.setProperty("--angle", `${angle}deg`);
  button.style.setProperty("--hit-x", `${x}px`);
  button.style.setProperty("--hit-y", `${y}px`);
  button.style.setProperty("--direction", x < 48 ? "-1" : "1");
  button.style.setProperty("--reach", String(reach));
  button.style.setProperty("--lift", String(y / bounds.height - 0.5));
}

function CreationArt() {
  return (
    <>
      <span data-create-art="" aria-hidden="true">
        <span data-build="window">
          <span data-build="tile">
            <svg viewBox="0 0 48 48" fill="currentColor">
              <path d="M24 3Q26 22 45 24Q26 26 24 45Q22 26 3 24Q22 22 24 3" />
            </svg>
          </span>
          <span data-build="lines" />
          <span data-build="bar" />
        </span>
        <i />
        <i />
        <i />
      </span>
      <span data-tool="" aria-hidden="true">
        <img src={hammer} alt="" draggable={false} />
      </span>
      <svg data-impact="" viewBox="-56 -56 112 112" fill="currentColor" aria-hidden="true">
        <path d="M0-37Q4-4 36 0Q4 4 0 37Q-4 4-36 0Q-4-4 0-37" />
        <path
          d="M-29 -29l-8 -8m65 9 9-9m-9 65 8 8m-65-7-9 9"
          stroke="currentColor"
          strokeWidth="4"
          strokeLinecap="round"
        />
      </svg>
    </>
  );
}

export function CreateAppBanner({ onCreate, opening }: { onCreate: () => void; opening: boolean }) {
  const gt = useGT();
  const [phase, setPhase] = useState<"strike" | "built">();
  return (
    <button
      type="button"
      data-pac-create-banner=""
      data-phase={phase}
      disabled={opening}
      aria-busy={opening}
      onPointerEnter={aim}
      onPointerMove={aim}
      onPointerDown={aim}
      onPointerLeave={({ currentTarget }) => {
        delete currentTarget.dataset.grip;
        if (phase === "built") setPhase(undefined);
      }}
      onClick={({ currentTarget, clientX, clientY, detail }) => {
        if (canAnimate()) {
          const { left, top } = currentTarget.getBoundingClientRect();
          currentTarget.style.setProperty(
            "--strike-x",
            detail ? `${clientX - left}px` : "var(--rest-x)",
          );
          currentTarget.style.setProperty(
            "--strike-y",
            detail ? `${clientY - top}px` : "var(--rest-y)",
          );
          setPhase("strike");
        }
        onCreate();
      }}
      onAnimationEnd={({ animationName, currentTarget }) => {
        if (animationName === "pac-create-strike") {
          setPhase(currentTarget.dataset.grip ? "built" : undefined);
        }
      }}
    >
      <span data-create-copy="">
        <strong>
          {gt`Create app`} <ArrowRightIcon size={20} />
        </strong>
        <span>{gt`Describe your idea and let your Agent build an app for you.`}</span>
      </span>
      <CreationArt />
    </button>
  );
}
