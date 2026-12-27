import { msg } from "gt-react";
import type { AnyRouter } from "@tanstack/react-router";
import type { EnvironmentId, PullRequestReviewGuideResult } from "@t3tools/contracts";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import { AsyncResult, type AtomRegistry } from "effect/reactivity";

import { observedPullRequestTitle, pullRequestEnvironment } from "~/state/pullRequests";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "~/threadNotifications";

import { toastManager } from "../../ui/toast";
import { readPullRequestListPreferences } from "../pullRequestListPreferences";
import { useGuideRunStore, type GuideRunWatch } from "./guideRunStore";
// PAC: guide polling and notifications belong to the current visit to a computer.
import { guideNotificationMode } from "~/pac/settings/notificationPrefs";
import { watchThreadWorkspace } from "~/pac/workspace/threadAlerts";
import { addWorkspaceToast, observeWorkspaceNotification } from "~/pac/workspace/workspaceToast";
import type { MessageResolver } from "~/i18n/messages";

const RUN_POLL_MS = 5_000;
const UNSEEN_RUN_MS = 60_000;

// The detail panel marks the guide tab it has on screen.
function isGuideShown(runKey: string): boolean {
  return document.querySelector(`[data-guide-shown="${CSS.escape(runKey)}"]`) !== null;
}

/** Polls every watched guide run and announces each one when it settles. App-lifetime. */
export function startGuideRunNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  m: MessageResolver,
): () => void {
  return watchThreadWorkspace(registry, (includes) =>
    watchGuideRuns(registry, router, includes, m),
  );
}

function watchGuideRuns(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  includes: (id: EnvironmentId) => boolean,
  m: MessageResolver,
): () => void {
  const running = new Map<string, () => void>();
  const sync = (watches: Readonly<Record<string, GuideRunWatch>>) => {
    for (const [key, stop] of running) {
      if (watches[key] !== undefined) continue;
      running.delete(key);
      stop();
    }
    for (const [key, watch] of Object.entries(watches)) {
      if (running.has(key) || !includes(watch.environmentId)) continue;
      const stop = watchGuideRun(
        registry,
        router,
        key,
        watch,
        () => includes(watch.environmentId),
        m,
      );
      // The first read can settle the run before it is recorded as running.
      if (useGuideRunStore.getState().watches[key] === watch) running.set(key, stop);
      else stop();
    }
  };
  sync(useGuideRunStore.getState().watches);
  const unsubscribe = useGuideRunStore.subscribe((state, previous) => {
    if (state.watches !== previous.watches) sync(state.watches);
  });
  return () => {
    unsubscribe();
    for (const stop of running.values()) stop();
    running.clear();
  };
}

function watchGuideRun(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  runKey: string,
  watch: GuideRunWatch,
  inWorkspace: () => boolean,
  m: MessageResolver,
): () => void {
  const atom = pullRequestEnvironment.reviewGuide({
    environmentId: watch.environmentId,
    input: watch.reference,
  });
  let sawRunning = watch.answeredRunning === true;
  let subscribing = true;
  let seen: PullRequestReviewGuideResult | null = null;
  const onGuide = (data: PullRequestReviewGuideResult) => {
    if (!inWorkspace()) return;
    if (data.run?._tag === "Running") {
      sawRunning = true;
      return;
    }
    const failure =
      data.run?._tag === "Failed" && data.run.failedAt !== watch.previousFailedAt
        ? data.run.detail
        : null;
    const written =
      failure === null && data.guide !== null && data.guide.generatedAt !== watch.previousGuideAt;
    if (failure === null && !written) {
      if (sawRunning || Date.now() - watch.since > UNSEEN_RUN_MS) {
        useGuideRunStore.getState().settle(runKey);
      }
      return;
    }
    const store = useGuideRunStore.getState();
    store.settle(runKey);
    const looking = document.visibilityState === "visible" && document.hasFocus();
    if (looking && isGuideShown(runKey)) return;

    const title = failure === null ? m(msg("Review guide ready")) : m(msg("Review guide failed"));
    const body =
      watch.title ??
      observedPullRequestTitle(registry, watch.environmentId, watch.reference) ??
      `${watch.reference.repository} #${watch.reference.number}`;
    const open = () => {
      if (!inWorkspace()) return;
      useGuideRunStore.getState().showPageDetailTab(runKey, "guide");
      void router.navigate({
        to: "/pull-requests",
        search: {
          ...readPullRequestListPreferences(),
          repository: watch.reference.repository,
          number: watch.reference.number,
          selectedProjectId: watch.reference.projectId,
          selectedEnvironmentId: watch.environmentId,
          ...(watch.reference.host === undefined ? {} : { selectedHost: watch.reference.host }),
        },
      });
    };
    const notificationMode = () => guideNotificationMode(watch.environmentId, failure !== null);
    const mode = notificationMode();
    if (hasNotificationSound(mode)) {
      void playNotificationSound(
        failure === null ? "completion" : "input",
        () => inWorkspace() && hasNotificationSound(notificationMode()),
      );
    }
    if (looking) {
      const toastId = addWorkspaceToast({
        type: failure === null ? "success" : "error",
        title,
        description: failure === null ? body : `${body}: ${failure}`,
        data: {
          hideCopyButton: true,
          leadingIcon:
            failure === null ? (
              <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />
            ) : (
              <CircleAlertIcon aria-hidden className="size-4 text-destructive-foreground" />
            ),
        },
        actionProps: {
          children: m(msg("Open guide")),
          onClick: () => {
            toastManager.close(toastId);
            open();
          },
        },
      });
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    try {
      const notification = new Notification(title, { body, tag: `guide:${runKey}`, silent: true });
      const isCurrent = observeWorkspaceNotification(notification);
      notification.addEventListener("click", () => {
        if (!isCurrent() || !inWorkspace()) return;
        notification.close();
        window.focus();
        open();
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };
  const unsubscribe = registry.subscribe(
    atom,
    (result) => {
      const data = AsyncResult.getOrElse(result, () => null);
      if (data === null || data === seen) return;
      seen = data;
      if (subscribing && watch.answeredRunning === true) return;
      onGuide(data);
    },
    { immediate: true },
  );
  subscribing = false;
  const timer = setInterval(() => {
    // Refreshing interrupts an in-flight read, so a read slower than the interval would never land.
    if (registry.get(atom).waiting) return;
    registry.refresh(atom);
  }, RUN_POLL_MS);
  return () => {
    clearInterval(timer);
    unsubscribe();
  };
}
