import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { DEV_BROWSER_THREAD_ID } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { type RefObject, useEffect, useRef } from "react";

import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { PreviewView } from "~/components/preview/PreviewView";
import { useThreadPreviewState } from "~/previewStateStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { usePacCompact } from "../shell/pacPhone";
import { PhoneBrowserBar, PhoneBrowserHost } from "../touch/PhoneBrowser";
import { WindowCover } from "./AppWindow";
import { BrowserVerificationHelp } from "./BrowserVerification";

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
  const key = JSON.stringify([props.environmentId, props.target, props.launch]);
  return <RemoteBrowser key={key} {...props} />;
}

function RemoteBrowser(props: RemoteBrowserProps) {
  const gt = useGT();
  const checkedHomeRef = useRef(false);
  return (
    <div
      data-pac-remote-browser=""
      className="relative flex min-h-0 flex-1 flex-col"
      hidden={!props.visible}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        <ServerBrowser {...props} checkedHomeRef={checkedHomeRef} onComputer={null} />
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
