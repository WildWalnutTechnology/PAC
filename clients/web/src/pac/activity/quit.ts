/**
 * Ends what runs, with the windows that show it: an app stops with its containers, an Agent 电脑
 * closes with its Chrome, a terminal with its shell. Asks first where that loses something.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import {
  appKindOf,
  COMPUTER,
  SYSTEM,
  type PacActivityItem,
  type PacActivityProgram,
  type PacActivityReport,
  type PacStopBrowserResult,
  type PacStopProcessesResult,
} from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { holdTerminalIdWhileClosing } from "~/components/terminal/closingTerminals";
import { closeOpenPopups } from "~/components/ui/open-popups";
import { toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { m } from "~/i18n/messages";
import { confirmTerminalClose } from "~/lib/terminalCloseConfirm";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { terminalEnvironment } from "~/state/terminal";
import { useTerminalUiStateStore } from "~/terminalUiStateStore";

import { isPacApiError, type PacApi } from "../api";
import { currentPacApi } from "../cache/pacCache";
import { closeAppAndDesktopWindow, openAppWindows, type AppView } from "../desktop/appWindows";
import { entryKindOf, type DesktopTab } from "../desktop/desktop.logic";
import {
  closeDesktopWindow,
  desktopCacheOf,
  desktopTabsOf,
  desktopWindowIdentity,
  discardClosedPages,
  setAppStopped,
} from "../desktop/desktopStore";
import { stopManagedApp } from "../desktop/stopManagedApp";
import { behindWindow, programKey } from "./activity.logic";
import { activityFeed } from "./activityFeed";

/** Time for a page to save what was just typed. It stays for a while after its window closes. */
const SAVE_MS = 2_500;

export interface ActivityComputer {
  readonly api: PacApi;
  readonly environmentId: EnvironmentId;
  /** Ends an AI session, where this device may. */
  readonly stopAgent?: ((threadId: ThreadId) => Promise<void>) | undefined;
}

async function ask(title: string, ...details: string[]): Promise<boolean> {
  closeOpenPopups(); // 正在运行 would cover the question.
  const message = [title, ...details].join("\n");
  return (await requestConfirmDialog(message, { variant: "destructive" })) ?? false;
}

function showError(api: PacApi, title: string, error: unknown): void {
  // The user has moved on to another computer or connection.
  if (currentPacApi(api) !== api) return;
  const description = error instanceof Error ? error.message : String(error);
  toastManager.add({ type: "error", title, description });
}

/** What runs now, for a decision that an older reading could get wrong. */
async function readItems(api: PacApi): Promise<readonly PacActivityItem[]> {
  const { items } = await api.get<PacActivityReport>(SYSTEM.activity, {
    query: { windows: 1 },
    signal: AbortSignal.timeout(8_000),
  });
  return items;
}

const mayLoseWork = () => m(msg("Running tasks will stop. Unsaved work may be lost."));

function confirmApp(environmentId: EnvironmentId, appId: string | undefined, name: string) {
  const app = desktopCacheOf(environmentId).apps?.find(({ id }) => id === appId);
  return appKindOf(app?.manifest) !== "linux" || ask(m(msg`Close ${{ name }}?`), mayLoseWork());
}

async function confirmEnd(
  { environmentId }: ActivityComputer,
  items: readonly PacActivityItem[],
  name: string,
): Promise<boolean> {
  const [item] = items;
  switch (item?.kind) {
    case "desktop": {
      const windows = (item.windows ?? [])
        .filter(({ chrome }) => !chrome)
        .map(({ title, app }) => title || app);
      const details = [
        ...(item.busy
          ? [m(msg("An Agent is working there. Closing it interrupts the task."))]
          : []),
        ...(windows.length
          ? [m(msg`Unsaved work in these windows will be lost: ${{ windows: windows.join(", ") }}`)]
          : []),
      ];
      return !details.length || ask(m(msg`Close ${{ name }}?`), ...details);
    }
    case "app": {
      // Web apps save by themselves. A desktop program loses what is open in it.
      return confirmApp(environmentId, item.target, name);
    }
    case "agent":
      return (
        !item.busy ||
        ask(
          m(msg`End ${{ name }}?`),
          m(msg("The Agent is still working and will be interrupted. The conversation stays.")),
        )
      );
    case "terminal": {
      const [first, ...rest] = items.filter(({ busy }) => busy).map(({ title }) => title ?? name);
      return first === undefined || confirmTerminalClose([first, ...rest], window);
    }
    case "container":
      return ask(m(msg`Stop ${{ name }}?`), mayLoseWork());
    default:
      return true;
  }
}

/** A view of an app in this window. PAC Docs also has one that is no window of the desktop. */
const appView = (appId: string, state = "") =>
  document.querySelector(`[data-pac-app-window="${CSS.escape(appId)}"]${state}`);

const closingPages = new WeakMap<PacApi, Map<string, symbol>>();

async function endApp(
  { api, environmentId }: ActivityComputer,
  appId: string,
  wasOpen: boolean,
  onlyIfUnused = false,
) {
  const isOpen = () =>
    openAppWindows(environmentId, onlyIfUnused).some((view) =>
      behindWindow(view)?.({ id: `app:${appId}`, kind: "app" }),
    );
  if (wasOpen || appView(appId)) {
    // Close, reopen, close again: only the latest close owns the save interval.
    const pending = closingPages.get(api) ?? new Map<string, symbol>();
    closingPages.set(api, pending);
    const token = Symbol();
    pending.set(appId, token);
    await new Promise((done) => window.setTimeout(done, SAVE_MS));
    if (pending.get(appId) !== token) return;
    pending.delete(appId);
  }
  if (isOpen()) return; // Opened again.
  if (onlyIfUnused) {
    if (currentPacApi(api) !== api || appView(appId, ":not([hidden])")) return;
    discardClosedPages(environmentId, appId);
  }
  try {
    await stopManagedApp(api, appId, onlyIfUnused);
  } catch (error) {
    if (!isOpen()) throw error;
  }
  // A window opened later, also by an Agent, starts the app. One still on screen waits for its button.
  if (
    isOpen() ||
    (!onlyIfUnused && !appView(appId, ":not([hidden])")) ||
    (onlyIfUnused && !openAppWindows(environmentId).some((view) => view.appId === appId))
  )
    setAppStopped(api, environmentId, appId, false);
}

async function endTerminal(
  { environmentId }: ActivityComputer,
  { target: terminalId, threadId }: PacActivityItem,
) {
  if (!terminalId || !threadId) return;
  const thread = scopeThreadRef(environmentId, ThreadId.make(threadId));
  // Its tab goes first: one that is still open would start a new shell.
  const panels = useRightPanelStore.getState();
  const panel = selectThreadRightPanelState(panels.byThreadKey, thread).surfaces.find(
    (surface) => surface.kind === "terminal" && surface.terminalIds.includes(terminalId),
  );
  if (panel) panels.closeTerminal(thread, panel.id, terminalId);
  useTerminalUiStateStore.getState().closeTerminal(thread, terminalId);
  const result = await holdTerminalIdWhileClosing(thread, terminalId, () =>
    runAtomCommand(
      appAtomRegistry,
      terminalEnvironment.close,
      { environmentId, input: { threadId, terminalId, deleteHistory: true } },
      { reportFailure: false },
    ),
  );
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
    throw squashAtomCommandFailure(result);
}

async function endBrowser(api: PacApi) {
  const { inUse } = await api.post<PacStopBrowserResult>(SYSTEM.stopBrowser, undefined, {
    signal: AbortSignal.timeout(20_000),
  });
  if (inUse)
    toastManager.add({
      type: "info",
      title: m(msg("Chrome is still in use")),
      description: m(msg("A conversation has a page open in it.")),
    });
}

async function end(
  computer: ActivityComputer,
  item: PacActivityItem,
  wasOpen: boolean,
): Promise<void> {
  const { api } = computer;
  const { kind, target = "" } = item;
  if (kind === "app") await endApp(computer, target, wasOpen);
  else if (kind === "terminal") await endTerminal(computer, item);
  else if (kind === "browser") await endBrowser(api);
  else if (kind === "agent") await computer.stopAgent?.(ThreadId.make(target));
  else if (kind === "desktop")
    await api.post(COMPUTER.stop, undefined, {
      query: { desktopId: target },
      signal: AbortSignal.timeout(45_000),
    });
  else if (kind === "container")
    await api.post(SYSTEM.stopContainer, { name: target }, { signal: AbortSignal.timeout(45_000) });
}

/** `live` is everything that runs, to tell which windows have nothing left to show. */
async function endItems(
  computer: ActivityComputer,
  items: readonly PacActivityItem[],
  live: readonly PacActivityItem[],
  name: string,
): Promise<void> {
  if (!(await confirmEnd(computer, items, name))) return;
  const { api, environmentId } = computer;
  const feed = activityFeed(api);
  const views = openAppWindows(environmentId).filter((view) => {
    const behind = behindWindow(view);
    const shown = behind ? live.filter(behind) : [];
    return shown.length > 0 && shown.every(({ id }) => items.some((item) => item.id === id));
  });
  const closed = Promise.allSettled(
    views.map((view) => closeAppAndDesktopWindow({ api, environmentId, ...view })),
  );
  await Promise.all(
    items.map((item) =>
      feed
        .end(item.id, async () => {
          await closed;
          await end(computer, item, views.length > 0);
        })
        .catch((error: unknown) => showError(api, m(msg`Could not stop ${{ name }}`), error)),
    ),
  );
}

/** Whether `endItem` can end this as a whole. Programs outside PAC end one by one. */
export const canEnd = ({ kind, target, threadId }: PacActivityItem, computer: ActivityComputer) =>
  kind === "browser" ||
  (target !== undefined &&
    (kind === "agent"
      ? computer.stopAgent !== undefined
      : kind !== "terminal" || threadId !== undefined));

export async function endItem(
  computer: ActivityComputer,
  item: PacActivityItem,
  name: string,
): Promise<void> {
  const { api } = computer;
  try {
    // Another desktop window or terminal may have opened since.
    const live =
      item.kind === "desktop" || item.kind === "terminal" ? await readItems(api) : [item];
    const current = live.find(({ id }) => id === item.id);
    if (current) await endItems(computer, [current], live, name);
    else await activityFeed(api).end(item.id, async () => {});
  } catch (error) {
    showError(api, m(msg`Could not stop ${{ name }}`), error);
  }
}

type WindowComputer = { readonly api: PacApi | null; readonly environmentId: EnvironmentId };

/** A layout change only removes a view. A user closing the last window also stops the app. */
export async function closeUserWindow(computer: WindowComputer, tab: DesktopTab): Promise<boolean> {
  return closeAppView(
    computer,
    { appId: tab.appId, target: tab.target, windowId: tab.id },
    tab.title,
  );
}

export async function closeAppView(
  { api, environmentId }: WindowComputer,
  view: AppView,
  name: string,
  fromDock = false,
): Promise<boolean> {
  const { appId, windowId } = view;
  const cache = desktopCacheOf(environmentId);
  const app = cache.apps?.find((item) => item.id === appId);
  const tab = desktopTabsOf(cache).find((item) => item.id === windowId);
  const space = cache.state?.spaces?.find((item) => item.spaceId === tab?.spaceId);
  const last =
    api &&
    app?.kind === "docker" &&
    !space?.agent &&
    !openAppWindows(environmentId, true).some((other) => {
      if (other.appId !== appId) return false;
      if (other.windowId) return other.windowId !== windowId;
      return !fromDock || desktopWindowIdentity(other) !== desktopWindowIdentity(view);
    });
  if (last && !(await confirmApp(environmentId, appId, name))) return false;
  if (windowId) {
    const current = desktopTabsOf(desktopCacheOf(environmentId)).find(
      (item) => item.id === windowId,
    );
    if (!current || desktopWindowIdentity(current) !== desktopWindowIdentity(view)) return false;
  }
  // The window disappears optimistically, before DELETE returns. Cancel any older save timer now.
  if (api) closingPages.get(api)?.delete(appId);
  if (fromDock) await closeAppAndDesktopWindow({ api, environmentId, ...view });
  else if (windowId) await closeDesktopWindow({ api, key: environmentId, windowId });
  if (last && api) {
    // The UI can go away while the editor finishes saving.
    void endApp({ api, environmentId }, appId, true, true).catch((error: unknown) =>
      showError(api, m(msg`Could not stop ${{ name }}`), error),
    );
  }
  return true;
}

/**
 * 关闭 in the Dock. The window closes, and what it shows ends too, unless another window still
 * shows it.
 */
export async function closeDockItem(
  { api, environmentId }: WindowComputer,
  view: AppView,
  name: string,
): Promise<void> {
  if (entryKindOf(view.appId) === "app") {
    const tab = desktopTabsOf(desktopCacheOf(environmentId)).find((item) =>
      view.windowId
        ? item.id === view.windowId
        : desktopWindowIdentity(item) === desktopWindowIdentity(view),
    );
    await closeAppView({ api, environmentId }, { ...view, windowId: tab?.id }, name, true);
    return;
  }
  const close = () => closeAppAndDesktopWindow({ api, environmentId, ...view });
  const behind = behindWindow(view);
  if (!api || !behind) return close();
  try {
    const live = await readItems(api);
    const items = live.filter(behind);
    const isElsewhere = openAppWindows(environmentId).some((other) => {
      const same =
        view.windowId && other.windowId
          ? view.windowId === other.windowId
          : desktopWindowIdentity(view) === desktopWindowIdentity(other);
      return !same && items.some((item) => behindWindow(other)?.(item));
    });
    if (items.length && !isElsewhere)
      return await endItems({ api, environmentId }, items, live, name);
  } catch (error) {
    // An older ACO cannot tell what runs. There, closing keeps to the window.
    if (!isPacApiError(error) || error.status !== 404)
      showError(api, m(msg`Could not stop ${{ name }}`), error);
  }
  await close();
}

/** Ends one program of an item. It is asked to quit first, and forced only on a second yes. */
export async function endProgram(
  { api }: ActivityComputer,
  item: PacActivityItem,
  program: PacActivityProgram,
): Promise<void> {
  const { name, stop } = program;
  if (!stop || !(await ask(m(msg`End ${{ name }}?`), mayLoseWork()))) return;
  const signal = async (pids: readonly number[], force: boolean) => {
    const { failed, remaining } = await api.post<PacStopProcessesResult>(
      SYSTEM.stopProcesses,
      { ...stop, pids, force },
      { signal: AbortSignal.timeout(30_000) },
    );
    if (failed.length) throw new Error([...new Set(failed.map(({ error }) => error))].join("\n"));
    return remaining;
  };
  await activityFeed(api)
    .end(programKey(item, program), async () => {
      const remaining = await signal(stop.pids, false);
      if (!remaining.length) return;
      const count = remaining.length;
      const stayed = m(msg`${{ count }} processes did not quit when asked.`);
      if (!(await ask(m(msg`Force end ${{ name }}?`), stayed, mayLoseWork()))) return;
      if ((await signal(remaining, true)).length)
        throw new Error(m(msg("The process is still running.")));
    })
    .catch((error: unknown) => showError(api, m(msg`Could not end ${{ name }}`), error));
}
