import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { DEV_BROWSER_THREAD_ID } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { type RefObject, useEffect, useRef, useState } from "react";

import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { PreviewView } from "~/components/preview/PreviewView";
import { useThreadPreviewState } from "~/previewStateStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";


import { PacLoaderBlock } from "../cache/PacLoading";
import { usePacCompact } from "../shell/pacPhone";

import { usePacApiFor } from "../usePacApi";
import { usePacComputers } from "../workspace/useComputers";
import { WindowCover } from "./AppWindow";
import { BrowserVerificationHelp } from "./BrowserVerification";
import { ComputerWindow } from "./ComputerWindow";
import { DesktopGlyph } from "./glyphs";
import { ServerBrowserTabBar } from "./ServerBrowserTabBar";

/** The headless browser's tabs owned by the desktop Dev browser. */
const DESKTOP_BROWSER_THREAD = ThreadId.make(DEV_BROWSER_THREAD_ID);

/** The page the browser starts on when the computer has no tabs open. */
const REMOTE_BROWSER_HOME = "https://www.google.com/";

interface RemoteBrowserProps {
  readonly environmentId: EnvironmentId | null;
  readonly online: boolean;
  readonly observeOnly?: boolean;
  readonly visible: boolean;
  /** A tiled or covered window can be visible without being the keyboard target. */
  readonly active?: boolean;
  /** The launch belongs to the interactive desktop, never to a restored layout. */
  readonly onDesktopOpen?: (() => void) | null;
  readonly launch?: number | undefined;
  /** Optional thread id when this browser window belongs to an Agent Space. */
  readonly target?: string | undefined;
  /** The dev browser: only the headless browser, starting on the list of local servers. */
  readonly dev?: boolean;
}

export function RemoteBrowserWindow(props: RemoteBrowserProps) {
  // A Dock launch always returns to the supervised desktop Chrome window.
  const key = JSON.stringify([props.environmentId, props.target, props.launch]);
  return <RemoteBrowser key={key} {...props} />;
}

function RemoteBrowser(props: RemoteBrowserProps) {
  const gt = useGT();
  const [openChrome, setOpenChrome] = useState(props.onDesktopOpen === undefined);
  const launch =
    openChrome || props.onDesktopOpen
      ? () => {
          setOpenChrome(false);
          props.onDesktopOpen?.();
        }
      : null;
  const checkedHomeRef = useRef(false);
  const computer = usePacComputers().find((entry) => entry.environmentId === props.environmentId);
  const api = usePacApiFor(props.environmentId);
  // A Space's preview and its automation belong to that thread, never the personal desktop.
  const personal = !props.dev && !props.target && !computer?.isLocal;
  const graphical = personal && computer?.os === "linux";
  const compact = usePacCompact();
  return (
    <div
      data-pac-remote-browser=""
      className="relative flex min-h-0 flex-1 flex-col"
      hidden={!props.visible}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        {graphical && props.observeOnly ? (
          <div className="grid flex-1 place-items-center">
            <DesktopGlyph kind="browser" appId="pac.browser" size={48} />
          </div>
        ) : ((personal && !computer?.os ? (
          <PacLoaderBlock page className="flex-1 items-center" />
        ) : graphical ? (
          <ComputerWindow
            api={props.online ? api : null}
            environmentId={props.environmentId}
            visible={props.visible && props.active !== false}
            takeOverOnOpen={!!launch}
            onDesktopOpen={launch}
            compact
            browserMode
          />
        ) : (
          <ServerBrowser {...props} checkedHomeRef={checkedHomeRef} />
        )))}
        {props.online ? null : (
          <WindowCover
            title={gt`Offline`}
            detail={gt`The browser comes back when you reconnect.`}
          />
        )}
      </div>
    </div>
  );
}

/** Mount the preview store and its home page only when displaying the server browser. */
function ServerBrowser(
  props: RemoteBrowserProps & {
    readonly checkedHomeRef: RefObject<boolean>;
  },
) {
  const compact = usePacCompact();
  const threadId = props.target ? ThreadId.make(props.target) : DESKTOP_BROWSER_THREAD;
  const threadRef =
    props.environmentId !== null ? { environmentId: props.environmentId, threadId } : null;
  const previewState = useThreadPreviewState(threadRef);
  const open = useAtomCommand(previewEnvironment.open);
  const { checkedHomeRef } = props;
  // Only a local launch may open the home page.
  // Restoring an empty window must not create a headless Chrome process.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the home tab in the computer's browser (a server resource) once its tab list has loaded
  useEffect(() => {
    if (
      props.target ||
      props.dev ||
      props.observeOnly ||
      props.onDesktopOpen === null ||
      checkedHomeRef.current ||
      !props.visible ||
      !props.online ||
      threadRef === null
    )
      return;
    if (!previewState.listLoaded) return;
    checkedHomeRef.current = true;
    props.onDesktopOpen?.();
    if (Object.keys(previewState.sessions).length > 0) return;
    void openPreviewSession({ openPreview: open, threadRef, url: REMOTE_BROWSER_HOME });
  });

  if (threadRef === null) return null;
  const allSessions = Object.values(previewState.sessions);
  const revealed = allSessions.filter(
    (session) => !(session.runtime === "server" && session.reveal === false),
  );
  // With only background tabs open, list them: a page on screen always has its tab in the bar.
  const sessions = revealed.length > 0 ? revealed : allSessions;
  const activeTabId =
    previewState.activeTabId &&
    sessions.some((session) => session.tabId === previewState.activeTabId)
      ? previewState.activeTabId
      : (sessions.findLast((session) => !previewState.closingTabIds.has(session.tabId))?.tabId ??
        sessions.at(-1)?.tabId ??
        null);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!props.observeOnly && sessions.length > 0 ? (
        <ServerBrowserTabBar
          threadRef={threadRef}
          sessions={sessions}
          activeTabId={activeTabId}
          closingTabIds={previewState.closingTabIds}
          online={props.online}
          {...(props.dev ? { dev: true } : {})}
        />
      ) : null}
      <PreviewView
        threadRef={threadRef}
        // An observer has no tab bar and follows whichever tab the Agent is using.
        tabId={props.observeOnly ? null : activeTabId}
        visible={props.visible}
        renderServerActions={(url) =>
          props.online && !props.observeOnly ? (
            <BrowserVerificationHelp url={url} onComputer={null} />
          ) : null
        }
      />
    </div>
  );
}
