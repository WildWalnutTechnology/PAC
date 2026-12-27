import type { EnvironmentId } from "@t3tools/contracts";
import {
  isOnboardingStepId,
  type OnboardingState,
  type OnboardingStateUpdate,
  type OnboardingStepId,
  type OnboardingStepOutcome,
} from "@t3tools/pac-contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { type ComponentType, type ReactNode, useEffect, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";

import { PacPageMessage } from "../PacPageFrame";
import type { PacApi } from "../api";
import type { PacPageProps } from "../pages";
import { usePaperTouch } from "../shell/pacPhone";
import { usePacEnteredComputer } from "../usePacApi";
import type { PacComputer } from "../workspace/computers.logic";
import {
  configurationSteps,
  guideStep,
  finishOnboardingStep,
  type OnboardingConfiguration,
} from "./onboarding.logic";
import { OnboardingNumber } from "./OnboardingNumber";
import { GuideLayout, ONBOARDING_STEP_TITLES } from "./OnboardingFrame";
import {
  loadOnboardingState,
  type OnboardingEntry,
  openOnboarding,
  updateOnboardingState,
} from "./onboardingStore";
import { PacPillButton } from "./PacBackdrop";
import { DevicesStep } from "./steps/DevicesStep";
import { HarnessStep } from "./steps/HarnessStep";
import { LocalControlStep } from "./steps/LocalControlStep";
import type { OnboardingStepProps } from "./steps/types";
import { PacLoader } from "../cache/PacLoading";

const STEPS: Record<OnboardingConfiguration, ComponentType<OnboardingStepProps>> = {
  harness: HarnessStep,
  "local-control": LocalControlStep,
  devices: DevicesStep,
};

/**
 * `/pac/onboarding/<step>`: opens the guide again on purpose, over the App (it opens by itself the
 * first time, see PacAppGate), and leaves the workspace home underneath for when it closes.
 */
export function OnboardingPage({ subpath }: PacPageProps) {
  const navigate = useNavigate();
  const touch = usePaperTouch();
  const { computer } = usePacEnteredComputer();
  const environmentId = computer?.environmentId ?? null;
  const head = subpath.split("/")[0] ?? "";
  const step = isOnboardingStepId(head) ? head : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the request to the App-level gate, which draws the guide outside the routed page
  useEffect(() => {
    if (!touch) {
      if (environmentId === null) return;
      openOnboarding(environmentId, step);
    }
    void navigate({ to: "/", replace: true });
  }, [environmentId, navigate, step, touch]);
  return !touch && environmentId === null ? (
    <PacPageMessage title={<T>No computer yet</T>} />
  ) : null;
}

/**
 * 开机引导 over the whole App window: the computer's guide from `step`, else where it was left.
 * A first run may be deferred to enter the desktop. Reopened guides return to the workspace.
 */
export function OnboardingGuide(props: {
  readonly computer: PacComputer;
  readonly api: PacApi | null;
  readonly entry: OnboardingEntry | null;
  readonly step: OnboardingStepId | null;
  readonly onChooseComputer: () => void;
  readonly onFinished: () => void;
  readonly onDesktop: () => void;
  readonly close: (() => void) | null;
}) {
  const gt = useGT();
  const { computer, api, entry, close } = props;
  const back = close ? (
    <PacPillButton variant="outline" onClick={close}>
      <T>Back to the workspace</T>
    </PacPillButton>
  ) : null;

  if (api === null || entry === null || entry.status === "loading") {
    return (
      <GuideMessage busy title={gt`Connecting to ${{ name: computer.label }}…`} action={back} />
    );
  }
  if (entry.status === "missing") {
    return (
      <GuideMessage
        title={gt`${{ name: computer.label }} is updating its runtime`}
        detail={gt`Its setup guide can be opened again once the update is done.`}
        action={back}
      />
    );
  }
  if (entry.status === "error") {
    return (
      <GuideMessage
        title={gt`${{ name: computer.label }} did not answer`}
        detail={entry.message}
        action={
          <div className="flex gap-3">
            {back}
            <PacPillButton variant="primary" onClick={() => void loadOnboardingState(api)}>
              <T>Try again</T>
            </PacPillButton>
          </div>
        }
      />
    );
  }
  return (
    <Guide
      key={computer.environmentId}
      api={api}
      environmentId={computer.environmentId}
      computerLabel={computer.label}
      state={entry.state}
      initialStep={props.step ?? entry.state.currentStep}
      onChooseComputer={props.onChooseComputer}
      onFinished={props.onFinished}
      onDesktop={props.onDesktop}
      close={close}
    />
  );
}

function Guide(props: {
  readonly api: PacApi;
  readonly environmentId: EnvironmentId;
  readonly computerLabel: string;
  readonly state: OnboardingState;
  readonly initialStep: OnboardingStepId;
  readonly onChooseComputer: () => void;
  readonly onFinished: () => void;
  readonly onDesktop: () => void;
  readonly close: (() => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const [saving, setSaving] = useState<"step" | "desktop" | null>(null);
  const busy = saving !== null;
  const [step, setStep] = useState<OnboardingConfiguration>(guideStep(props.initialStep));
  const [waveFrom, setWaveFrom] = useState(props.initialStep === "welcome" ? 1 : undefined);
  const needsLocalControl =
    props.state.firstRunCompletedAt === null &&
    props.state.steps["local-control"]?.outcome !== "done";
  const configuration = step === "devices" && needsLocalControl ? "local-control" : step;
  const frame = useRef<HTMLDivElement>(null);
  const changing = useRef(false);
  const [leaving, setLeaving] = useState(false);

  // Finish painting the outgoing step before replacing its controls. Keep the
  // number and footer mounted for the shared morph between interior steps.
  const leave = async (wholeGuide: boolean, change: () => void | Promise<void>) => {
    const root = frame.current;
    if (!root || changing.current) return;
    changing.current = true;
    setLeaving(true);
    const exit =
      wholeGuide && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? root.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: 180,
            easing: "ease-in",
            fill: "forwards",
          })
        : undefined;
    const run = async () => {
      await exit?.finished;
      if (root.isConnected) await change();
    };
    await run().finally(() => {
      exit?.cancel();
      changing.current = false;
      setLeaving(false);
    });
  };
  const advance = (next: OnboardingConfiguration) => {
    setWaveFrom(configurationSteps.indexOf(configuration) + 2);
    setStep(next);
  };
  const show = (next: OnboardingConfiguration) =>
    void leave(false, async () => {
      if (
        next === "local-control" &&
        props.state.firstRunCompletedAt === null &&
        props.state.currentStep !== next &&
        !(await save({ currentStep: next }))
      )
        return;
      advance(next);
    });
  const { api } = props;

  const save = async (update: OnboardingStateUpdate): Promise<OnboardingState | null> => {
    setSaving(update.deferSetup ? "desktop" : "step");
    let saved: OnboardingState | null = null;
    try {
      saved = await updateOnboardingState(api, update);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not save setup progress`,
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
    setSaving(null);
    return saved;
  };

  const complete = async (outcome: OnboardingStepOutcome) => {
    const update = finishOnboardingStep(configuration, outcome, props.state.steps);
    if (changing.current) return;
    if (update.firstRunCompleted) {
      await leave(true, async () => {
        if (await save(update)) props.onFinished();
      });
    } else {
      const saved = await save(update);
      if (saved) await leave(false, () => advance(update.currentStep));
    }
  };

  const exitGuide = async () => {
    if (busy || changing.current) return;
    if (props.close || props.state.firstRunDeferredAt !== null) {
      await leave(true, props.close ?? props.onDesktop);
      return;
    }
    // Keep the step visible until the computer acknowledges the choice. Saving already
    // switches the gate to the workspace, so there is no outgoing frame left to animate.
    if (await save({ deferSetup: true })) props.onDesktop();
  };
  const Step = STEPS[configuration];
  const index = configurationSteps.indexOf(configuration);
  const previous = configurationSteps[index - 1];
  const back =
    busy || leaving
      ? null
      : previous
        ? () => show(previous)
        : () => void leave(true, props.onChooseComputer);
  const number = String(index + 2).padStart(2, "0");
  const hasPrevious = waveFrom !== undefined && waveFrom !== index + 2;
  return (
    <GuideLayout.Provider
      value={{
        step: index + 2,
        waveFrom,
        header: (
          <header
            data-pac-guide-hero=""
            className="relative isolate flex flex-col items-center pb-6 text-center"
          >
            <div data-pac-picker-number="" className="pointer-events-none">
              <OnboardingNumber
                number={number}
                from={hasPrevious ? String(waveFrom).padStart(2, "0") : undefined}
              />
            </div>
            <p
              data-pac-guide-caption=""
              className="relative text-sm text-pac-muted"
              aria-live="polite"
            >
              {m(ONBOARDING_STEP_TITLES[configuration])}
            </p>
          </header>
        ),
        close: (
          <PacPillButton
            variant="outline"
            className="mb-4 ml-auto flex"
            disabled={busy}
            onClick={() => void exitGuide()}
          >
            {saving === "desktop" && (
              <span
                aria-hidden
                className="size-3 animate-spin rounded-full border border-current border-t-transparent motion-reduce:animate-none"
              />
            )}
            {props.close ? gt`Back to the workspace` : gt`Open desktop`}
          </PacPillButton>
        ),
      }}
    >
      <div ref={frame} className="flex min-h-0 flex-1 flex-col" inert={leaving}>
        <Step
          key={configuration}
          api={api}
          environmentId={props.environmentId}
          computerLabel={props.computerLabel}
          busy={busy || leaving}
          complete={complete}
          back={back}
        />
      </div>
    </GuideLayout.Provider>
  );
}

function GuideMessage(props: {
  readonly title: string;
  readonly detail?: string;
  readonly busy?: boolean;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-4 text-center">
      {props.busy ? <PacLoader size="lg" /> : null}
      <p className="text-base font-medium">{props.title}</p>
      {props.detail ? <p className="max-w-md text-sm text-pac-muted">{props.detail}</p> : null}
      {props.action}
    </div>
  );
}
