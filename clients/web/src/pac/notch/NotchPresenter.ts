// Adapted from pingdotgg/t3code#46101 (MIT, see t3/LICENSE).
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import type {
  HudAgent,
  DesktopNotchAction,
  DesktopNotchState,
  DesktopNotchThread,
} from "@t3tools/pac-bridge";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import type { AtomRegistry } from "effect/reactivity";
import { msg } from "gt-react";

import { notchNotice } from "./notchNotices";
import { m, getActiveLocale } from "~/i18n/messages";
import { subscribeI18n } from "~/i18n/runtime";
import { environmentProjects } from "~/state/projects";
import { environmentPresentations } from "~/state/presentation";
import { environmentSession, sessionHasScope } from "~/state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "~/state/threads";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useUiStateStore } from "~/uiStateStore";
import { isPacliProvider, PACLI_INSTANCE_ID } from "../pacli.logic";
import {
  agentKey,
  artwork,
  hudUsage,
  buildNotchThreads,
  notchApproval,
} from "./NotchPresenter.logic";
import { resolveThreadLastVisitedAt } from "~/components/Sidebar.logic";
import { isBotThread } from "../bots/botProjects.logic";

// Thread shells change several times a second while a run streams; the notch only needs
// to catch status changes.
const PUBLISH_DELAY_MS = 150;

export type Live = NonNullable<DesktopNotchState["live"]>;
export type Source = {
  live?: Live;
  completed?: ReadonlyMap<string, string | undefined>;
  act?: (action: DesktopNotchAction) => void;
  publish?: () => void;
};

/** Keeps the macOS notch in step with the threads the sidebar would flag, and answers its clicks. */
export function startNotchPresenter(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  source: Source = {},
) {
  const bridge = window.desktopBridge;
  const notch = bridge?.pac?.notch;
  if (!bridge || !notch) return () => {};
  let shown = new Map<string, DesktopNotchThread>();
  const watches = new Map<string, () => void>();
  const decisions = new Map<string, "sending" | "failed">();
  let disposed = false;
  const canOperate = (ref: ScopedThreadRef) =>
    sessionHasScope(
      registry.get(environmentSession.sessionStateAtom(ref.environmentId)),
      AuthOrchestrationOperateScope,
    );
  let previous: Parameters<typeof notchNotice>[0];
  let notice: string | undefined;
  let expiryNotice: ReturnType<typeof setTimeout> | undefined;
  let lastSent: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const send = (state: DesktopNotchState | null) => {
    const serialized = JSON.stringify(state);
    if (serialized === lastSent) return;
    lastSent = serialized;
    // Forget a failed send so the same state is sent again on the next publish.
    void notch.setState(state).catch(() => {
      if (lastSent === serialized) lastSent = null;
    });
  };

  const publish = () => {
    timer = undefined;
    const delegatedUnderParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);
    const projectTitles = new Map(
      registry
        .get(environmentProjects.projectsAtom)
        .map((project) => [`${project.environmentId}:${project.id}`, project.title]),
    );
    const providers = registry.get(environmentPresentations.providersByEnvironmentAtom);
    const localVisits = useUiStateStore.getState().threadLastVisitedAtById;
    const shells = registry.get(environmentThreadShells.quietThreadShellsAtom);
    const { threads: ranked, moreCount } = buildNotchThreads(
      filterVisibleThreadListThreads(shells, {
        delegatedUnderParent,
      })
        .filter((thread) => !isBotThread(thread))
        .map((thread) => ({
          thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localVisits[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
          ),
          project: projectTitles.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
        })),
      (label) => m(label),
      (environmentId, instanceId) => {
        const entry = providers
          .get(environmentId)
          ?.find((candidate) => candidate.instanceId === instanceId);
        if (entry && isPacliProvider(entry)) return PACLI_INSTANCE_ID;
        return entry?.driver;
      },
      true,
    );
    // Only subscribe to the details of visible requests. A running thread may stream
    // thousands of changes without requiring a new panel snapshot.
    const active = new Set<string>();
    const pending = new Set<string>();
    const threads = ranked.map((thread): DesktopNotchThread => {
      if (thread.tone !== "approval" && thread.tone !== "input") return thread;
      const ref = scopeThreadRef(thread.environmentId, thread.threadId);
      const key = scopedThreadKey(ref);
      const atom = environmentThreadDetails.pendingRequestsAtom(ref);
      active.add(key);
      if (!watches.has(key)) {
        const unwatch = registry.subscribe(atom, schedule);
        const unwatchGrant = registry.subscribe(
          environmentSession.sessionStateAtom(ref.environmentId),
          schedule,
        );
        watches.set(key, () => {
          unwatch();
          unwatchGrant();
        });
      }
      const requests = registry.get(atom);
      if (thread.tone === "input") {
        const question = requests?.userInputs[0]?.questions[0]?.question;
        return question ? { ...thread, question: question.slice(0, 300) } : thread;
      }
      const approval = notchApproval(requests?.approvals[0], canOperate(ref));
      if (!approval) return thread;
      const id = JSON.stringify([key, approval.requestId]);
      pending.add(id);
      return { ...thread, approval: { ...approval, status: decisions.get(id) ?? "ready" } };
    });
    for (const [key, stop] of watches) {
      if (!active.has(key)) {
        stop();
        watches.delete(key);
      }
    }
    for (const id of decisions.keys()) if (!pending.has(id)) decisions.delete(id);
    const lastShown = shown;
    shown = new Map(
      threads.map((thread) => [
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.threadId)),
        thread,
      ]),
    );
    const agents = new Map<string, HudAgent>();
    const now = Date.now();
    const presentations = registry.get(environmentPresentations.presentationsWithProvidersAtom);
    for (const [environment, presentation] of presentations) {
      if (presentation.connection.phase !== "connected") continue;
      for (const provider of presentation.serverConfig?.providers ?? []) {
        if (!provider.enabled) continue;
        const key = agentKey(environment, provider.instanceId);
        agents.set(key, {
          key,
          provider: isPacliProvider(provider) ? PACLI_INSTANCE_ID : artwork(provider.driver),
          name: provider.displayName || provider.instanceId,
          computer: presentation.entry.target.label,
          ...hudUsage(provider.usageLimits, now),
        });
      }
    }
    for (const thread of threads) {
      const key = thread.agentKey;
      if (key && !agents.has(key))
        agents.set(key, {
          key,
          provider: thread.provider,
          name: thread.provider,
          computer: presentations.get(thread.environmentId)?.entry.target.label ?? "",
          windows: [],
        });
    }
    const live = source.live;
    if (live) {
      const next = { live, agents, completed: source.completed ?? new Map<string, string>() };
      let message = notchNotice(previous, next);
      if (!message && previous) {
        for (const [key, thread] of lastShown) {
          if (shown.has(key) || thread.tone !== "working") continue;
          const shell = shells.find(
            (item) => item.environmentId === thread.environmentId && item.id === thread.threadId,
          );
          if (
            shell?.latestRun?.status === "completed" &&
            shell.archivedAt === null &&
            shell.connectionPhase !== "offline"
          ) {
            message = m(msg`Completed · ${{ title: thread.title }}`);
            break;
          }
        }
      }
      previous = next;
      if (message) {
        notice = message;
        clearTimeout(expiryNotice);
        expiryNotice = setTimeout(() => {
          notice = undefined;
          schedule();
        }, 4000);
      }
    } else {
      previous = undefined;
      notice = undefined;
    }
    send({
      ...(live ? { live: notice ? { ...live, notice } : live } : {}),
      locale: getActiveLocale(),
      terms: {
        empty: m(msg("No active sessions or usage data")),
        unavailable: m(msg("Usage unavailable")),
        balance: m(msg("Balance")),
        used: m(msg("Used")),
        resets: m(msg("Resets")),
      },
      agents: [...agents.values()],
      threads,
      moreCount,
      labels: {
        sessions: m(msg("Sessions")),
        approve: m(msg({ context: "verb, response to an approval request" })`Approve`),
        decline: m(msg({ context: "verb, response to an approval request" })`Decline`),
        failure: m(msg("Failed to submit approval decision.")),
        open: m(msg("Open thread")),
        dismiss: m(msg("Dismiss")),
      },
    });
  };

  const schedule = () => {
    if (!disposed && timer === undefined) timer = setTimeout(publish, PUBLISH_DELAY_MS);
  };

  const onAction = (action: DesktopNotchAction) => {
    if (!("threadId" in action)) {
      source.act?.(action);
      return;
    }
    // A click can land after the row left the notch; act only on what is still shown.
    const ref = scopeThreadRef(action.environmentId, action.threadId);
    const key = scopedThreadKey(ref);
    const visible = shown.get(key);
    if (!visible) return;
    const { tone } = visible;
    if (action.type === "approval") {
      const id = JSON.stringify([key, action.requestId]);
      if (
        tone !== "approval" ||
        visible.approval?.requestId !== action.requestId ||
        decisions.has(id)
      )
        return;
      const current = notchApproval(
        registry.get(environmentThreadDetails.pendingRequestsAtom(ref))?.approvals[0],
        canOperate(ref),
      );
      if (current?.requestId !== action.requestId || current.detail !== visible.approval.detail) {
        schedule();
        return;
      }
      decisions.set(id, "sending");
      schedule();
      void runAtomCommand(
        registry,
        threadEnvironment.respondToApproval,
        {
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, requestId: action.requestId, decision: action.decision },
        },
        { reportFailure: false },
      ).then((result) => {
        if (disposed || !decisions.has(id)) return;
        // A lost reply can mean the command already ran. Never retry it automatically.
        if (result._tag === "Failure") decisions.set(id, "failed");
        schedule();
      });
      return;
    }
    if (action.type === "open") {
      void bridge.revealWindow().catch(() => undefined);
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
      });
      return;
    }
    // Resolve against the same visible shell list that supplied the row, including its computer.
    const thread = registry
      .get(environmentThreadShells.quietThreadShellsAtom)
      .find((item) => item.environmentId === ref.environmentId && item.id === ref.threadId);
    if (!thread || (tone !== "done" && tone !== "failed")) return;
    const run = thread.latestRun;
    if (!run || run.status !== (tone === "done" ? "completed" : "failed")) return;
    const visitedAt = run.completedAt ?? run.startedAt ?? run.requestedAt ?? thread.updatedAt;
    useUiStateStore.getState().markThreadVisited(scopedThreadKey(ref), visitedAt);
    void runAtomCommand(
      registry,
      threadEnvironment.visit,
      { environmentId: action.environmentId, input: { threadId: action.threadId, visitedAt } },
      { reportFailure: false },
    );
  };

  source.publish = schedule;
  // A reset can pass without another server event.
  const expiry = setInterval(schedule, 30_000);
  const unsubscribers = [
    () => clearInterval(expiry),
    registry.subscribe(environmentPresentations.presentationsWithProvidersAtom, schedule),
    registry.subscribe(environmentThreadShells.quietThreadShellsAtom, schedule),
    registry.subscribe(environmentThreadShells.delegatedUnderParentAtom, schedule),
    registry.subscribe(environmentProjects.projectsAtom, schedule),
    registry.subscribe(environmentPresentations.providersByEnvironmentAtom, schedule),
    subscribeI18n(schedule),
    useUiStateStore.subscribe((state, previous) => {
      if (state.threadLastVisitedAtById !== previous.threadLastVisitedAtById) schedule();
    }),
    notch.onAction(onAction),
  ];
  schedule();
  return () => {
    disposed = true;
    clearTimeout(expiryNotice);
    delete source.publish;
    for (const stop of watches.values()) stop();
    for (const unsubscribe of unsubscribers) unsubscribe();
    clearTimeout(timer);
    timer = undefined;
    shown.clear();
    send(null);
  };
}
