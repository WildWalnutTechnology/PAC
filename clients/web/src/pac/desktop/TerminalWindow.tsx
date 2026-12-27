import { useAtomValue } from "@effect/atom-react";
import {
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { getTerminalLabel, terminalNumber } from "@t3tools/shared/terminalLabels";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { PlusIcon, TerminalIcon, XIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";

import { usePacCompact, usePaperTouch } from "../shell/pacPhone";
import { usePhoneWindowNavigation } from "../touch/PhoneWindowNavigation";
import {
  PhoneTerminalBar,
  PhoneTerminalEnded,
  PhoneTerminalOffline,
  TerminalKeyboardButton,
  TerminalKeys,
} from "../touch/TerminalKeys";
import { usePacComputer } from "../usePacApi";
import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "~/appearanceFonts";
import { TerminalViewport } from "~/components/ThreadTerminalDrawer";
import {
  closingTerminalIds,
  holdTerminalIdWhileClosing,
} from "~/components/terminal/closingTerminals";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import {
  isTerminalCloseShortcut,
  isTerminalNewShortcut,
  shortcutLabelForCommand,
} from "~/keybindings";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { confirmTerminalClose } from "~/lib/terminalCloseConfirm";
import { focusTerminal } from "~/lib/terminalFocus";
import { cn, randomUUID } from "~/lib/utils";
import { applyPreviewServerSnapshot, readThreadPreviewState } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { terminalEnvironment } from "~/state/terminal";
import { useTerminalDrawerSessions } from "~/state/terminalSessions";
import { useAtomCommand } from "~/state/use-atom-command";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "~/terminalUiStateStore";

import { WindowCover } from "./AppWindow";
import { PacLoaderBlock } from "../cache/PacLoading";
import {
  allocateDesktopTerminalId,
  DESKTOP_DEV_BROWSER_THREAD,
  DESKTOP_TERMINAL_THREAD,
  desktopTerminalDevPreview,
  resolveDesktopActiveTerminalId,
  resolveDesktopTerminalTabLabel,
  shouldBootstrapDesktopTerminal,
} from "./terminalWindow.logic";

function PhoneDesktopTerminalBar({
  environmentId,
  hostname,
  ...controls
}: Omit<
  ComponentProps<typeof PhoneTerminalBar>,
  "computer" | "onBack" | "onClose" | "closeLabel"
> & {
  readonly environmentId: EnvironmentId | null;
  readonly hostname?: string | undefined;
}) {
  const gt = useGT();
  const { computer, computers } = usePacComputer();
  const { back, close } = usePhoneWindowNavigation();
  const target =
    environmentId === null ? computer : computers.find((c) => c.environmentId === environmentId);
  return (
    <PhoneTerminalBar
      {...controls}
      computer={target?.label || hostname || gt`Computer`}
      onBack={back}
      onClose={close}
      closeLabel={gt`Close window`}
    />
  );
}

/**
 * 终端 (native window): multi-tab shells on the computer. Sessions keep running when the window
 * closes or the App quits, so reopening it (here or on another device) restores every open tab.
 */
export function TerminalWindow(props: {
  readonly observeOnly?: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly online: boolean;
  readonly visible: boolean;
  readonly hostThread?: ScopedThreadRef | undefined;
  readonly showDevBrowser: () => void | Promise<void>;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const root = useRef<HTMLDivElement>(null);
  if (props.environmentId === null) {
    return (
      <div
        ref={root}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background"
        hidden={!props.visible}
        data-pac-native-window="terminal"
        data-pac-phone-terminal={phone ? "" : undefined}
        data-thread-terminal-drawer
      >
        {phone ? (
          <PhoneDesktopTerminalBar
            root={root}
            environmentId={null}
            tabs={[]}
            activeId={null}
            keyboard={false}
            onSelect={() => {}}
            onAdd={null}
            newLabel={gt`New Terminal`}
            onCloseTab={null}
          />
        ) : (
          <div className="flex h-10 shrink-0 items-center border-b border-foreground/8 bg-background px-2" />
        )}
        <div className="relative min-h-0 flex-1 bg-(--terminal-background) px-2 pt-1.5" />
        {props.online ? null : phone ? (
          <PhoneTerminalOffline />
        ) : (
          <WindowCover
            title={gt`Offline`}
            detail={gt`The terminal comes back when you reconnect.`}
          />
        )}
      </div>
    );
  }
  return (
    <ConnectedTerminalWindow
      key={props.environmentId}
      hostThread={props.hostThread}
      showDevBrowser={props.showDevBrowser}
      observeOnly={props.observeOnly === true}
      environmentId={props.environmentId}
      online={props.online}
      visible={props.visible}
    />
  );
}

function ConnectedTerminalWindow(props: {
  readonly observeOnly: boolean;
  readonly environmentId: EnvironmentId;
  readonly online: boolean;
  readonly visible: boolean;
  readonly hostThread?: ScopedThreadRef | undefined;
  readonly showDevBrowser: () => void | Promise<void>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const view = useOwnerWindow();
  const touch = usePaperTouch();
  const phone = usePacCompact();
  const { environmentId } = props;
  const threadRef = scopeThreadRef(environmentId, DESKTOP_TERMINAL_THREAD);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canRead = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const canPreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const showDevBrowser = useStableCallback(async () => {
    try {
      await props.showDevBrowser();
    } catch {
      toastManager.add({ type: "error", title: gt`Unable to open link.` });
    }
  });
  // $BROWSER opens on the server. Only follow live reveal events, never a restored
  // session list or a clicked link, which already brings the browser forward.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to shell-initiated preview opens while this terminal is visible
  useEffect(() => {
    if (!props.visible || !props.online || props.observeOnly || !canOperate || !canPreview) return;
    const devRef = scopeThreadRef(environmentId, DESKTOP_DEV_BROWSER_THREAD);
    const events = previewEnvironment.events({ environmentId, input: {} });
    const initial = appAtomRegistry.get(events);
    let last = AsyncResult.isSuccess(initial) ? initial.value : null;
    return appAtomRegistry.subscribe(events, (result) => {
      if (!AsyncResult.isSuccess(result)) return;
      const event = result.value;
      if (last?.serverEpoch === event.serverEpoch && last.revision >= event.revision) return;
      last = event;
      if (
        event.type !== "opened" ||
        event.threadId !== devRef.threadId ||
        !event.snapshot.pacDevBrowser ||
        event.snapshot.reveal !== true
      )
        return;
      applyPreviewServerSnapshot(devRef, event.snapshot);
      if (readThreadPreviewState(devRef).activeTabId === event.tabId) void showDevBrowser();
    });
  }, [
    canOperate,
    canPreview,
    environmentId,
    props.observeOnly,
    props.online,
    props.visible,
    showDevBrowser,
  ]);
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const metadata = useTerminalDrawerSessions(environmentId, DESKTOP_TERMINAL_THREAD);
  const terminalUiState = useTerminalUiStateStore((state) =>
    selectThreadTerminalUiState(state.terminalUiStateByThreadKey, threadRef),
  );
  const storeNewTerminal = useTerminalUiStateStore((state) => state.newTerminal);
  const storeSetActiveTerminal = useTerminalUiStateStore((state) => state.setActiveTerminal);
  const storeCloseTerminal = useTerminalUiStateStore((state) => state.closeTerminal);
  const reconcileTerminalIds = useTerminalUiStateStore((state) => state.reconcileTerminalIds);

  const openTerminalCommand = useAtomCommand(terminalEnvironment.open, "terminal open");
  const closeTerminalCommand = useAtomCommand(terminalEnvironment.close, "terminal close");
  const writeTerminalCommand = useAtomCommand(terminalEnvironment.write, "terminal write");

  const [userClosedAll, setUserClosedAll] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const serverSessions = metadata?.sessions ?? [];
  const snapshotId = metadata?.snapshotId;
  const serverTerminalIds = serverSessions.map((session) => session.target.terminalId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the computer's live desktop terminal list into the terminal UI store
  useEffect(() => {
    if (snapshotId === undefined) return;
    reconcileTerminalIds(threadRef, serverTerminalIds, snapshotId);
  }, [reconcileTerminalIds, serverTerminalIds, snapshotId, threadRef]);

  const sessionsById = new Map(
    serverSessions.map((session) => [session.target.terminalId, session] as const),
  );
  const terminalIds = canOperate ? terminalUiState.terminalIds : serverTerminalIds;
  const activeTerminalId = resolveDesktopActiveTerminalId(
    terminalIds,
    terminalUiState.activeTerminalId,
  );

  const fallbackTerminalLabel = gt({ context: "desktop app: a shell on the computer" })`Terminal`;
  const labelsById = new Map(
    terminalIds.map((id) => [
      id,
      resolveDesktopTerminalTabLabel(
        id,
        sessionsById.get(id)?.state.summary,
        messages,
        fallbackTerminalLabel,
      ),
    ]),
  );

  const openNewTab = useStableCallback(() => {
    if (props.observeOnly || !props.online || !canOperate || serverConfig === null) return;
    const currentLocalIds = selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      threadRef,
    ).terminalIds;
    const terminalId = allocateDesktopTerminalId({
      knownIds: serverTerminalIds,
      localIds: currentLocalIds,
      closingIds: closingTerminalIds(threadRef),
      canReuse: metadata !== null && canRead,
      uniqueSuffix: randomUUID(),
    });
    setUserClosedAll(false);
    storeNewTerminal(threadRef, terminalId);
    void openTerminalCommand({
      environmentId,
      input: {
        threadId: DESKTOP_TERMINAL_THREAD,
        terminalId,
        cwd: serverConfig.cwd,
      },
    });
    if (props.visible && (!touch || document.documentElement.hasAttribute("data-pac-keyboard")))
      focusTerminal(threadRef, terminalId);
  });

  const shouldBootstrap = shouldBootstrapDesktopTerminal({
    visible: props.visible,
    online: props.online,
    canOperate,
    hasServerConfig: serverConfig !== null,
    canRead,
    metadataLoaded: metadata !== null,
    localTerminalCount: terminalUiState.terminalIds.length,
    serverTerminalCount: serverTerminalIds.length,
    userClosedAll,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts an initial shell on the computer when the terminal window opens with no existing desktop sessions
  useEffect(() => {
    if (props.observeOnly || !shouldBootstrap) return;
    openNewTab();
  }, [openNewTab, shouldBootstrap, props.observeOnly]);

  const closeTabImmediate = useStableCallback((terminalId: string) => {
    if (props.observeOnly || !readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
    const currentIds = selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      threadRef,
    ).terminalIds;
    if (currentIds.filter((id) => id !== terminalId).length === 0) {
      setUserClosedAll(true);
    }
    storeCloseTerminal(threadRef, terminalId);
    void holdTerminalIdWhileClosing(threadRef, terminalId, async () => {
      const closeResult = await closeTerminalCommand({
        environmentId,
        input: {
          threadId: DESKTOP_TERMINAL_THREAD,
          terminalId,
          deleteHistory: true,
        },
      });
      if (
        closeResult._tag === "Failure" &&
        !isAtomCommandInterrupted(closeResult) &&
        readEnvironmentScope(environmentId, AuthTerminalOperateScope)
      ) {
        await writeTerminalCommand({
          environmentId,
          input: {
            threadId: DESKTOP_TERMINAL_THREAD,
            terminalId,
            data: "exit\n",
          },
        });
      }
    });
    if (props.visible && (!touch || document.documentElement.hasAttribute("data-pac-keyboard"))) {
      const nextActive = selectThreadTerminalUiState(
        useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
        threadRef,
      ).activeTerminalId;
      if (nextActive) focusTerminal(threadRef, nextActive);
    }
  });

  const requestCloseTab = useStableCallback((terminalId: string) => {
    if (props.observeOnly || !canOperate) return;
    const summary = sessionsById.get(terminalId)?.state.summary;
    if (!summary?.hasRunningSubprocess) {
      closeTabImmediate(terminalId);
      return;
    }
    const label = labelsById.get(terminalId) ?? fallbackTerminalLabel;
    void confirmTerminalClose([label], view).then((confirmed) => {
      if (confirmed) closeTabImmediate(terminalId);
    });
  });

  const selectTab = (terminalId: string) => {
    storeSetActiveTerminal(threadRef, terminalId);
    if (props.visible && (!touch || document.documentElement.hasAttribute("data-pac-keyboard")))
      focusTerminal(threadRef, terminalId);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds new/close terminal shortcuts while focus is inside the desktop terminal window
  useEffect(() => {
    if (
      props.observeOnly ||
      !props.visible ||
      !props.online ||
      !canOperate ||
      serverConfig === null
    )
      return;
    const onKeyDown = (event: KeyboardEvent) => {
      const root = containerRef.current;
      if (!root || !root.contains(view.document.activeElement)) return;
      const options = { context: { terminalFocus: true } };
      if (isTerminalNewShortcut(event, serverConfig.keybindings, options)) {
        event.preventDefault();
        event.stopPropagation();
        openNewTab();
        return;
      }
      if (
        activeTerminalId !== null &&
        isTerminalCloseShortcut(event, serverConfig.keybindings, options)
      ) {
        event.preventDefault();
        event.stopPropagation();
        requestCloseTab(activeTerminalId);
      }
    };
    view.addEventListener("keydown", onKeyDown);
    return () => view.removeEventListener("keydown", onKeyDown);
  }, [
    activeTerminalId,
    canOperate,
    openNewTab,
    props.observeOnly,
    props.online,
    props.visible,
    requestCloseTab,
    serverConfig,
    view,
  ]);

  const newShortcutLabel = serverConfig
    ? shortcutLabelForCommand(serverConfig.keybindings, "terminal.new", {
        context: { terminalFocus: true },
      })
    : undefined;
  const newTerminalLabel = newShortcutLabel
    ? gt`New Terminal (${{ shortcut: newShortcutLabel }})`
    : gt`New Terminal`;

  const activeSummary =
    activeTerminalId === null ? null : (sessionsById.get(activeTerminalId)?.state.summary ?? null);
  const activeCwd = activeSummary?.cwd ?? serverConfig?.cwd ?? "";
  const activeTerminalLabel =
    activeTerminalId === null
      ? fallbackTerminalLabel
      : (labelsById.get(activeTerminalId) ?? fallbackTerminalLabel);
  const touchKeys =
    touch &&
    props.visible &&
    props.online &&
    !props.observeOnly &&
    canRead &&
    canOperate &&
    activeTerminalId !== null;
  const waitingForInitialSessions =
    activeTerminalId === null && canRead && metadata === null && !userClosedAll;

  return (
    <div
      ref={containerRef}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      hidden={!props.visible}
      data-pac-native-window="terminal"
      data-pac-phone-terminal={phone ? "" : undefined}
      data-thread-terminal-drawer
    >
      {phone ? (
        <PhoneDesktopTerminalBar
          root={containerRef}
          environmentId={environmentId}
          hostname={serverConfig?.hostname}
          tabs={terminalIds.map((id, i) => {
            const summary = sessionsById.get(id)?.state.summary;
            const process = summary?.label.trim();
            return {
              id,
              number: terminalNumber(id) ?? String(i + 1),
              label: labelsById.get(id) ?? fallbackTerminalLabel,
              process: process !== getTerminalLabel(id) ? process : undefined,
              running: summary?.hasRunningSubprocess,
            };
          })}
          activeId={activeTerminalId}
          keyboard={touchKeys}
          onSelect={selectTab}
          onAdd={
            props.online && !props.observeOnly && canOperate && serverConfig ? openNewTab : null
          }
          newLabel={newTerminalLabel}
          onCloseTab={props.online && !props.observeOnly && canOperate ? requestCloseTab : null}
        />
      ) : (
        <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-foreground/8 bg-background px-2">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <div
              role="tablist"
              aria-label={fallbackTerminalLabel}
              className={cn("flex min-w-0 items-center gap-1 overflow-x-auto", touch && "flex-1")}
            >
              {terminalIds.map((id) => {
                const label = labelsById.get(id) ?? fallbackTerminalLabel;
                const running = sessionsById.get(id)?.state.summary?.hasRunningSubprocess === true;
                return (
                  <TerminalTab
                    key={id}
                    selected={id === activeTerminalId}
                    reveal={touch && props.visible && id === activeTerminalId}
                    label={label}
                    running={running}
                    canClose={props.online && canOperate && !props.observeOnly}
                    onSelect={() => selectTab(id)}
                    onClose={() => requestCloseTab(id)}
                  />
                );
              })}
            </div>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={newTerminalLabel}
                    data-pac-terminal-new=""
                    disabled={
                      props.observeOnly || !props.online || !canOperate || serverConfig === null
                    }
                    onClick={openNewTab}
                    className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                  />
                }
              >
                <PlusIcon className="size-3.5" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{newTerminalLabel}</TooltipPopup>
            </Tooltip>
          </div>
          {touchKeys && <TerminalKeyboardButton root={containerRef} />}
          {!touch && activeCwd ? (
            <span className="hidden min-w-0 max-w-[35%] shrink truncate font-mono text-xs text-muted-foreground sm:block">
              {activeCwd}
            </span>
          ) : null}
        </div>
      )}
      <div
        className="relative min-h-0 flex-1 bg-(--terminal-background) px-2 pt-1.5"
        data-pac-shell-viewport=""
      >
        {!props.online ? null : serverConfig === null || waitingForInitialSessions ? (
          <PacLoaderBlock size="sm" />
        ) : !canOperate ? (
          <p className="p-4 text-sm text-muted-foreground">
            {gt`This connection cannot control terminals.`}
          </p>
        ) : phone && activeTerminalId === null ? (
          <PhoneTerminalEnded onOpen={props.observeOnly ? null : openNewTab} />
        ) : activeTerminalId === null ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
            <T>The shell has ended.</T>
            <Button size="sm" variant="outline" onClick={openNewTab}>
              <PlusIcon className="size-3.5" />
              <T>Open a new shell</T>
            </Button>
          </div>
        ) : (
          <TerminalViewport
            threadRef={threadRef}
            threadId={DESKTOP_TERMINAL_THREAD}
            devPreview={desktopTerminalDevPreview(
              environmentId,
              props.hostThread,
              props.showDevBrowser,
            )}
            terminalId={activeTerminalId}
            terminalLabel={activeTerminalLabel}
            cwd={activeCwd}
            advancedTypography={advancedTypography}
            onSessionExited={() => {
              if (!props.observeOnly) closeTabImmediate(activeTerminalId);
            }}
            autoFocus={!props.observeOnly && !touch}
            visible={props.visible}
            keybindings={serverConfig.keybindings}
          />
        )}
      </div>
      {touchKeys && <TerminalKeys key={activeTerminalId} root={containerRef} />}
      {props.online ? null : phone ? (
        <PhoneTerminalOffline />
      ) : (
        <WindowCover title={gt`Offline`} detail={gt`The terminal comes back when you reconnect.`} />
      )}
    </div>
  );
}

function TerminalTab(props: {
  readonly selected: boolean;
  readonly reveal: boolean;
  readonly label: string;
  readonly running: boolean;
  readonly canClose: boolean;
  readonly onSelect: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const tab = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep both the selected label and its close button in the scrolling tab strip on rotation.
  useEffect(() => {
    const node = tab.current;
    const list = node?.parentElement;
    if (!props.reveal || !node || !list) return;
    return observeResize([node, list], () => {
      node.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }, [props.reveal]);
  return (
    <div
      ref={tab}
      className={cn(
        "group relative flex h-7 max-w-[180px] shrink-0 items-center gap-1.5 rounded-md border pr-1 pl-2.5 text-xs transition-colors",
        props.selected
          ? "border-foreground/12 bg-card text-foreground shadow-2xs dark:border-foreground/8 dark:shadow-none"
          : "border-transparent text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={props.selected}
        onClick={props.onSelect}
        onAuxClick={(event) => {
          if (event.button === 1 && props.canClose) props.onClose();
        }}
        className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch outline-none"
      >
        <TerminalIcon className="size-3 shrink-0 opacity-75" aria-hidden />
        <span className={cn("truncate", props.selected && "font-medium")}>{props.label}</span>
        {props.running ? (
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-info" />
        ) : null}
      </button>
      {props.canClose ? (
        <button
          type="button"
          aria-label={gt`Close ${{ name: props.label }}`}
          onClick={props.onClose}
          className="flex size-4.5 shrink-0 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-foreground/8 hover:text-foreground"
        >
          <XIcon className="size-3" />
        </button>
      ) : null}
    </div>
  );
}
