import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import type { SystemUpdatePhase } from "../settings/systemUpdate";
import { useSystemUpdate } from "../settings/useSystemUpdate";


import { ThemeLogo } from "../shell/ThemeLogo";
import { usePacComputer } from "../usePacApi";
import { RESTART_STEPS, type RestartStep, updateRestartView } from "./updateRestart.logic";
import "../shell/pacLogo.css";
import "../cache/pacLoading.css";
import "./updateRestart.css";

/** How long the result stays up once the new release answers. */
const DONE_MS = 1_800;

type Display =
  | { readonly kind: "restarting"; readonly target: string | null; readonly step: number }
  | { readonly kind: "rollingBack"; readonly target: string | null }
  | { readonly kind: "done"; readonly version: string | null };

/**
 * Dims the whole App while the ACO Update Service restarts the active computer's ACO service,
 * so the dropped connection reads as an update instead of a failure.
 */
export function UpdateRestartOverlay() {
  const { computer } = usePacComputer();
  const { phase } = useSystemUpdate();
  if (computer === null || computer.isLocal) return null;
  return (
    <UpdateRestartNotice
      key={computer.environmentId}
      phase={phase}
      online={computer.status === "online"}
    />
  );
}

/** The notice for one cloud computer, from its update phase and connection. */
export function UpdateRestartNotice({
  phase,
  online,
}: {
  readonly phase: SystemUpdatePhase;
  readonly online: boolean;
}) {
  const gt = useGT();
  const view = updateRestartView(phase, online);
  const target = view?.target ?? null;

  // Steps only move forward for one release, even when a reconnect reports `starting` again.
  const [peak, setPeak] = useState<{ readonly target: string | null; readonly step: number }>({
    target: null,
    step: -1,
  });
  const step =
    view?.kind === "restarting" ? Math.max(view.step, peak.target === target ? peak.step : -1) : -1;
  if (view?.kind === "restarting" && (peak.target !== target || peak.step !== step)) {
    setPeak({ target, step });
  }

  // Hiding applies to one release only; the next update shows again.
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const hidden = view !== null && hiddenFor === (target ?? "");

  const [wasActive, setWasActive] = useState(false);
  const [done, setDone] = useState<{ readonly version: string | null } | null>(null);
  if (wasActive !== (view !== null)) {
    setWasActive(view !== null);
    // A notice hidden for this release does not come back just to say it finished.
    if (view === null && phase.kind === "done" && hiddenFor !== (peak.target ?? ""))
      setDone({ version: phase.version });
  }
  if (view !== null && done !== null) setDone(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the result fades out on its own after a short confirmation
  useEffect(() => {
    if (done === null) return;
    const timer = window.setTimeout(() => setDone(null), DONE_MS);
    return () => window.clearTimeout(timer);
  }, [done]);

  const display: Display | null = hidden
    ? null
    : view?.kind === "restarting"
      ? { ...view, step }
      : view?.kind === "rollingBack"
        ? view
        : done
          ? { kind: "done", version: done.version }
          : null;
  // Keep the last content while the dialog animates out.
  const [shown, setShown] = useState<Display | null>(null);
  if (display !== null && !sameDisplay(display, shown)) setShown(display);
  const content = display ?? shown;

  const labels: Record<RestartStep, string> = {
    save: gt({ context: "ACO update restart step" })`Save data`,
    restart: gt({ context: "ACO update restart step" })`Restart ACO`,
    start: gt({ context: "ACO update restart step" })`Start new version`,
    reconnect: gt({ context: "ACO update restart step" })`Reconnect`,
  };

  // Focus the notice itself: an outlined "Hide" button would read as the main action.
  const body = useRef<HTMLDivElement>(null);

  return (
    <AlertDialog open={display !== null}>
      <AlertDialogPopup
        initialFocus={body}
        bottomStickOnMobile={false}
        className="max-w-[400px]"
        data-pac-update-restart={content?.kind ?? ""}
      >
        {content ? (
          <div
            ref={body}
            tabIndex={-1}
            className="flex flex-col items-center gap-5 px-6 pt-8 pb-6 text-center outline-none"
          >
            {((
              <span data-pac-update-restart-mark="" aria-hidden>
                <ThemeLogo data-pac-loader="" width={84}>
                  <span data-pac-loader-light="" />
                </ThemeLogo>
              </span>
            ))}
            <div
              className={
                ("flex flex-col gap-1.5")
              }
              aria-live="polite"
            >
              <AlertDialogTitle>
                {content.kind === "done"
                  ? content.version
                    ? gt`Updated to ACO ${{ version: content.version }}`
                    : gt`ACO is updated`
                  : content.kind === "rollingBack"
                    ? gt`Restoring the previous ACO version`
                    : gt`PAC is restarting to update`}
              </AlertDialogTitle>

              <AlertDialogDescription>
                {content.kind === "done"
                  ? gt`The cloud computer is connected again.`
                  : content.kind === "rollingBack"
                    ? gt`The new version did not start. The cloud computer is going back to the previous version and reconnects on its own.`
                    : content.target
                      ? gt`The cloud computer is switching to ACO ${{ version: content.target }}. The connection drops for a moment and comes back on its own. Conversations and files are kept.`
                      : gt`The cloud computer is installing an ACO update. The connection drops for a moment and comes back on its own. Conversations and files are kept.`}
              </AlertDialogDescription>
            </div>
            {content.kind !== "rollingBack" && (
              <ol data-pac-update-restart-steps="" className="grid w-full grid-cols-4">
                {RESTART_STEPS.map((key, index) => {
                  const at = content.kind === "done" ? RESTART_STEPS.length : content.step;
                  const state = index < at ? "done" : index === at ? "current" : "next";
                  return (
                    <li
                      key={key}
                      data-state={state}
                      aria-current={state === "current" ? "step" : undefined}
                      className={cn(
                        "flex flex-col items-center gap-2 text-xs",
                        state === "next" ? "text-muted-foreground/70" : "text-foreground",
                      )}
                    >
                      <span data-pac-update-restart-dot="" />
                      {labels[key]}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        ) : null}
        {content && content.kind !== "done" ? (
          <div
            className="flex justify-center px-6 pb-5"
            data-phone-dialog-actions={(undefined)}
          >
            <Button
              variant="ghost-muted"
              size="sm"
              onClick={() => setHiddenFor(content.target ?? "")}
            >
              {gt({ context: "hide the ACO update restart notice" })`Hide`}
            </Button>
          </div>
        ) : null}
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function sameDisplay(a: Display, b: Display | null): boolean {
  if (b === null || a.kind !== b.kind) return false;
  if (a.kind === "done") return a.version === (b as typeof a).version;
  if (a.kind === "rollingBack") return a.target === (b as typeof a).target;
  const other = b as typeof a;
  return a.target === other.target && a.step === other.step;
}
