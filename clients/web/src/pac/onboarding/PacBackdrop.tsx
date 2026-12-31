/**
 * The sign-in and first-run screens share terminal-style type, pill buttons and key hints.
 */
import { useEffect, useEffectEvent, type ReactNode } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import LetterGlitch from "./letter-glitch/LetterGlitch.jsx";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";

import { pacPillStyles } from "./pacPillStyles";
import { PacBootAscii } from "./PacBootAscii";
import "./pacBackdrop.css";

export const PAC_MONO = "font-pac-mono";

export function PickerGlitchField({
  mode,
}: {
  readonly mode: "connecting" | "scrolling" | "static";
}) {
  const active = mode === "connecting";
  const appearance = useRenderedAppearance();
  return (
    <LetterGlitch
      lightMode={appearance === "light"}
      speed={active ? 1 : 0}
      scrollSpeed={mode === "scrolling" ? 10 : 0}
      baseOpacity={active ? 0.16 : 0.32}
      interactive={active}
      clickEffect={active ? "tear" : "none"}
      intro={active}
    />
  );
}

export function PacBackdrop(props: {
  readonly connecting?: boolean;
  readonly variant: "boot" | "sign-in" | "setup";
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      data-pac-backdrop={props.variant}
      data-pac-touch-setup={typeof window !== "undefined" ? window.__pacFormFactor : undefined}
      className={cn(
        "relative isolate flex h-dvh min-h-0 w-full flex-col overflow-hidden bg-pac-base text-pac-fg",
        props.className,
      )}
    >
      {props.variant === "boot" ? (
        <PacBootAscii />
      ) : props.variant === "setup" ? (
        <div
          aria-hidden
          data-pac-picker-glitch=""
          className="pointer-events-none absolute inset-0 -z-10"
        >
          <PickerGlitchField
            mode={
              props.connecting === undefined
                ? "static"
                : props.connecting
                  ? "connecting"
                  : "scrolling"
            }
          />
        </div>
      ) : null}
      {/* The desktop window moves only where CSS opts in; this strip sits above the content. */}
      {isElectron ? <div aria-hidden className="drag-region absolute inset-x-0 top-0 h-7" /> : null}
      {props.children}
    </div>
  );
}

export function PacPillButton(props: {
  readonly variant: "primary" | "outline";
  readonly onClick?: () => void;
  readonly disabled?: boolean;
  /** Shown faint after the label, e.g. ↵. */
  readonly keyHint?: string;
  readonly children: ReactNode;
  readonly type?: "button" | "submit";
  readonly className?: string;
}) {
  return (
    <button
      type={props.type ?? "button"}
      disabled={props.disabled}
      onClick={props.onClick}
      className={cn(pacPillStyles(props.variant), props.className)}
    >
      {props.children}
      {props.keyHint ? (
        <span
          aria-hidden
          className={cn(
            PAC_MONO,
            "text-xs",
            props.variant === "primary" ? "text-pac-ink/60" : "text-pac-fg/60",
          )}
        >
          {props.keyHint}
        </span>
      ) : null}
    </button>
  );
}

export interface PacKeyBinding {
  /** `KeyboardEvent.key`, e.g. "Enter", "ArrowLeft", "s". Letters match either case. */
  readonly key: string;
  readonly run: () => void;
  readonly disabled?: boolean;
}

const isTextField = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest(
      "input, textarea, select, [role='combobox'], [role='listbox'], [role='menu'], [role='dialog']",
    ) !== null);

/** Keyboard for a full-screen step; typing in a field and modified keys are left alone. */
export function usePacKeys(bindings: ReadonlyArray<PacKeyBinding>): void {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTextField(event.target)) return;
    if (event.key === "Enter" && event.target instanceof HTMLButtonElement) return;
    const binding = bindings.find(
      (candidate) =>
        !candidate.disabled &&
        (candidate.key.length === 1
          ? candidate.key.toLowerCase() === event.key.toLowerCase()
          : candidate.key === event.key),
    );
    if (!binding) return;
    event.preventDefault();
    binding.run();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the window keyboard while a full-screen step is shown
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}
