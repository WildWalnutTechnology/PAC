import type { DesktopSection } from "@pac/analytics";
import type { EnvironmentId } from "@t3tools/contracts";
import { useLocation } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { toastManager } from "~/components/ui/toast";
import {
  readEnvironment,
  useEnvironment,
  type EnvironmentPresentation,
} from "~/state/environments";
import { appAnalytics, appUsage, bindAnalytics, hasAppAnalytics } from "./analytics";
import { isBotWorkPath, pacPageOfPath, WORK_TASKS_SUBPATH } from "./pages.logic";
import { pacSettingsMemoryView, resolvePacSettingsLocation } from "./settings/nav.logic";
import { resolveMemoryView } from "./memory/memoryNav.logic";
import { matchesPacWorkspace } from "./workspaceScope";
import { pacComputerStatus } from "./workspace/computers.logic";
import { recordConnection, type ConnectionHistory } from "./connection/analytics.logic";

// Both gates can be on screen for the entire first handshake, before the workspace exists.
export function useConnectionAnalytics(
  target: string | null,
  environment: EnvironmentPresentation | undefined,
  attempt?: "connecting" | "waiting-for-gateway" | "failed",
) {
  const gt = useGT();
  const grant = useSyncExternalStore(appAnalytics.subscribe, appAnalytics.grant);
  const history = useRef<ConnectionHistory | null>(null);
  const id = environment?.environmentId;
  const config = environment?.serverConfig;
  const policy = config ? config.managedPolicy?.limits?.telemetry !== false : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wait for the authenticated workspace policy before saving a first-run preference.
  useEffect(() => {
    if (!target || !id || !hasAppAnalytics() || !appAnalytics.initializeDefault(policy === true))
      return;
    const notice = toastManager.add({
      type: "info",
      timeout: 20_000,
      title: gt`PostHog analytics are on by default`,
      description: gt`PAC sends usage events and a random ID to PostHog in the US, excluding chat and file contents. Change this in Settings → Data & privacy.`,
      data: { fullDescription: true, actionLayout: "stacked-end" },
      actionProps: {
        children: gt`Turn off analytics`,
        onClick: () => {
          const saved = appAnalytics.enable(false);
          toastManager.close(notice);
          if (!saved) {
            toastManager.add({
              type: "error",
              title: gt`Could not save your choice. Check local storage permissions.`,
            });
          }
        },
      },
    });
  }, [gt, id, policy, target]);
  const status = attempt
    ? attempt === "failed"
      ? "offline"
      : "connecting"
    : pacComputerStatus(environment?.connection.phase ?? "");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- capture committed gate changes even when the account picker replaces the workspace.
  useEffect(() => {
    if (!target || !grant || !hasAppAnalytics() || policy === false) {
      history.current = null;
      return;
    }
    const previous = history.current;
    const state: ConnectionHistory =
      previous?.target === target && previous.grant === grant
        ? previous
        : { target, grant, status: null, pending: [] };
    history.current = state;
    const events = recordConnection(state, status, policy === true);
    if (!id || !events.length) return;
    const usage = appAnalytics.scoped(() => {
      const live = readEnvironment(id)?.serverConfig;
      return history.current === state && !!live && live.managedPolicy?.limits?.telemetry !== false;
    });
    for (const event of events) usage.action(event);
  }, [grant, target, id, status, policy]);
}

function category(path: string) {
  const page = pacPageOfPath(path);
  if (!page) return "workspace";
  if (page.id === "settings" && pacSettingsMemoryView(page.subpath)) return "memory";
  if (page.id === "bots" && page.subpath === WORK_TASKS_SUBPATH) return "tasks";
  if (page.id === "bots" && !isBotWorkPath(page.subpath)) return "assistants";
  return page.id;
}

export function desktopSection(path: string): DesktopSection | null {
  const page = pacPageOfPath(path);
  if (page?.id === "settings") {
    const legacy = pacSettingsMemoryView(page.subpath);
    return legacy
      ? `aios_${resolveMemoryView(legacy)}`
      : `settings_${resolvePacSettingsLocation(page.subpath).section}`;
  }
  if (page?.id === "memory") return `aios_${resolveMemoryView(page.subpath)}`;
  if (page) return null;
  const [, head, tail] = path.split("/");
  if (head === "issues" || head === "pull-requests" || head === "workflows" || head === "usage")
    return head;
  if (head === "draft" || head === "new") return "draft";
  return head && tail && head !== "settings" && head !== "pac" ? "conversation" : null;
}

type WorkspaceMode = "workspace" | "viewer" | "redirect";

export function WorkspaceAnalytics({
  environmentId,
  mode,
}: {
  environmentId: EnvironmentId;
  mode: WorkspaceMode;
}) {
  const grant = useSyncExternalStore(appAnalytics.subscribe, appAnalytics.grant);
  return grant && hasAppAnalytics() ? (
    <ActiveWorkspace key={environmentId + grant} id={environmentId} mode={mode} />
  ) : null;
}

function ActiveWorkspace({ id, mode }: { id: EnvironmentId; mode: WorkspaceMode }) {
  const environment = useEnvironment(id);
  const config = environment?.serverConfig;
  const allowed = !!config && config.managedPolicy?.limits?.telemetry !== false;
  const page = useLocation({ select: (location) => category(location.pathname) });
  const section = useLocation({ select: (location) => desktopSection(location.pathname) });
  const last = useRef<{ page: string; section: DesktopSection | null } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind non-React operations to the mounted workspace before input.
  useLayoutEffect(() => {
    if (!allowed || mode === "redirect") return;
    const grant = appAnalytics.grant();
    return bindAnalytics(id, () => {
      const live = readEnvironment(id)?.serverConfig;
      return (
        !!grant &&
        appAnalytics.grant() === grant &&
        matchesPacWorkspace(id) &&
        !!live &&
        live.managedPolicy?.limits?.telemetry !== false
      );
    });
  }, [id, allowed, mode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- send committed transitions only, not renders or URL changes inside a page.
  useEffect(() => {
    // Rejecting a foreign history entry neither opens a workspace nor visits the rejected page.
    if (mode === "redirect") return;
    if (!allowed || mode === "viewer") {
      last.current = null;
      return;
    }
    const usage = appUsage(id);
    if (!last.current) usage.action("workspace_opened");
    if (last.current?.page !== page) usage.page(page);
    if (section && last.current?.section !== section) usage.section(section);
    last.current = { page, section };
  }, [id, allowed, page, section, mode]);
  return null;
}
