import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { DEV_BROWSER_THREAD_ID } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";

import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { PreviewView } from "~/components/preview/PreviewView";
import { Button } from "~/components/ui/button";
import { useThreadPreviewState } from "~/previewStateStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { PacLoaderBlock } from "../cache/PacLoading";
import { usePacCompact } from "../shell/pacPhone";
import { PhoneBrowserBar, PhoneBrowserHost } from "../touch/PhoneBrowser";
import { usePacApiFor } from "../usePacApi";
import { usePacComputers } from "../workspace/useComputers";
import { WindowCover } from "./AppWindow";
import { BrowserVerificationHelp } from "./BrowserVerification";
import { ComputerWindow } from "./ComputerWindow";
import { DesktopGlyph } from "./glyphs";

/** The headless browser's tabs, shared by the dev browser and this window's headless mode. */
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
  readonly freshLaunch?: boolean;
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
  type Mode = "chrome" | "headless" | { origin: string };
  const [mode, setMode] = useState<Mode>();
  const [openedByUser] = useState(props.freshLaunch ?? true);
  const checkedHomeRef = useRef(false);
  const computer = usePacComputers().find((entry) => entry.environmentId === props.environmentId);
  const api = usePacApiFor(props.environmentId);
  // A Space's preview and its automation belong to that thread, never the personal desktop.
  const personal = !props.dev && !props.target && !computer?.isLocal;
  const graphical = personal && computer?.os === "linux";
  const compact = usePacCompact();
  const showChrome = graphical && (compact || mode !== "headless");
  const picker =
    graphical && !compact && !props.observeOnly ? (
      <div
        data-pac-browser-modes=""
        role="group"
        aria-label={gt`Remote browser`}
        className="flex shrink-0 gap-0.5 rounded-lg bg-pac-fg/5 p-0.5"
      >
        <Button
          size="xs"
          variant={mode === "headless" ? "ghost-muted" : "outline"}
          aria-pressed={mode !== "headless"}
          onClick={() => setMode("chrome")}
        >
          Chrome
        </Button>
        <Button
          size="xs"
          variant={mode === "headless" ? "outline" : "ghost-muted"}
          aria-pressed={mode === "headless"}
          onClick={() => setMode("headless")}
        >
          {gt`Dev browser`}
        </Button>
      </div>
    ) : null;
  return (
    <div
      data-pac-remote-browser=""
      className="relative flex min-h-0 flex-1 flex-col"
      hidden={!props.visible}
    >
      {picker ? (
        <div
          data-pac-browser-picker=""
          className="flex min-h-11 shrink-0 items-center gap-3 border-b border-pac-fg/8 bg-pac-card px-3"
        >
          {typeof mode === "object" ? (
            <Button size="sm" variant="ghost" onClick={() => setMode("headless")}>
              <ArrowLeftIcon />
              <T>Back to remote browser</T>
            </Button>
          ) : (
            picker
          )}
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {graphical && props.observeOnly ? (
          <div className="grid flex-1 place-items-center">
            <DesktopGlyph kind="browser" appId="pac.browser" size={48} />
          </div>
        ) : personal && !computer?.os ? (
          <PacLoaderBlock className="flex-1 items-center" />
        ) : showChrome ? (
          <ComputerWindow
            api={props.online ? api : null}
            environmentId={props.environmentId}
            visible={props.visible && props.active !== false}
            takeOverOnOpen={openedByUser || mode !== undefined}
            compact
            browserMode
            {...(typeof mode === "object" ? { siteOrigin: mode.origin } : {})}
          />
        ) : (
          <ServerBrowser
            {...props}
            checkedHomeRef={checkedHomeRef}
            onComputer={graphical && api ? (origin) => setMode({ origin }) : null}
          />
        )}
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
    readonly onComputer: ((origin: string) => void) | null;
  },
) {
  const compact = usePacCompact();
  const threadId = props.target ? ThreadId.make(props.target) : DESKTOP_BROWSER_THREAD;
  const threadRef =
    props.environmentId !== null ? { environmentId: props.environmentId, threadId } : null;
  const previewState = useThreadPreviewState(threadRef);
  const open = useAtomCommand(previewEnvironment.open);
  const { checkedHomeRef } = props;
  // Once per window, after the computer's tab list arrives: no tabs means start on the home
  // page rather than the blank start screen. Closing the last tab later keeps the blank screen.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the home tab in the computer's browser (a server resource) once its tab list has loaded
  useEffect(() => {
    if (
      props.target ||
      props.dev ||
      props.observeOnly ||
      checkedHomeRef.current ||
      !props.visible ||
      !props.online ||
      threadRef === null
    )
      return;
    if (!previewState.listLoaded) return;
    checkedHomeRef.current = true;
    if (Object.keys(previewState.sessions).length > 0) return;
    void openPreviewSession({ openPreview: open, threadRef, url: REMOTE_BROWSER_HOME });
  });
  if (compact && threadRef && !props.observeOnly) {
    return (
      <PhoneBrowserHost.Provider
        value={{
          thread: threadRef,
          home: REMOTE_BROWSER_HOME,
          visible: props.visible,
          online: props.online,
          onComputer: props.onComputer,
        }}
      >
        <PreviewView threadRef={threadRef} visible={props.visible} ChromeRow={PhoneBrowserBar} />
      </PhoneBrowserHost.Provider>
    );
  }
  return threadRef !== null ? (
    <PreviewView
      threadRef={threadRef}
      visible={props.visible}
      renderServerActions={(url) =>
        props.online && !props.observeOnly ? (
          <BrowserVerificationHelp url={url} onComputer={props.onComputer} />
        ) : null
      }
    />
  ) : null;
}
