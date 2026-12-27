import {
  AuthPreviewOperateScope,
  type EnvironmentId,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";
import { isWebUrl } from "~/browser/webUrl";
import { closePreviewSession } from "~/components/preview/closePreviewSession";
import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { PreviewView } from "~/components/preview/PreviewView";
import { Button } from "~/components/ui/button";
import { Sheet, SheetPopup } from "~/components/ui/sheet";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { PacMorphIcon } from "~/pac/PacMorphIcon";
import { useEnvironmentSupportsServerBrowser } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { PacRightPanel, usePacRightPanelHost } from "../PacPageFrame";
import { pacBrowserLabel } from "../workspace/panelSurfaces";

/** Each sign-in panel owns its hidden preview tab so two panels never close each other's. */
let signInBrowserCount = 0;

function createSignInBrowserThread(): ThreadId {
  signInBrowserCount += 1;
  return ThreadId.make(`pac-signin-browser-${signInBrowserCount}`);
}

/** Whether this environment can show a sign-in page in the Pac browser. */
export function usePacBrowserSignInAvailable(environmentId: EnvironmentId): boolean {
  const supported = useEnvironmentSupportsServerBrowser(environmentId);
  const permitted = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  return supported && permitted;
}

/**
 * A provider sign-in page shown in the Pac browser on the computer, without leaving the page
 * that started the sign-in. On a PAC page it docks as the page's right sidebar; elsewhere it
 * falls back to a right sheet.
 */
export function SignInBrowserPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly url: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const messages = useMessages();
  const host = usePacRightPanelHost();
  if (!props.open) return null;
  const label = messages(pacBrowserLabel);
  const body = (
    <SignInBrowserBody
      environmentId={props.environmentId}
      url={props.url}
      onClose={() => props.onOpenChange(false)}
    />
  );
  if (host !== null) {
    return createPortal(
      <PacRightPanel
        ariaLabel={label}
        defaultWidth={520}
        minWidth={360}
        resizeKey="pac_signin_browser_width"
      >
        {body}
      </PacRightPanel>,
      host,
    );
  }
  return (
    <Sheet open onOpenChange={props.onOpenChange}>
      <SheetPopup
        aria-label={label}
        side="right"
        showCloseButton={false}
        className="w-[min(36rem,88vw)] max-w-none"
      >
        {body}
      </SheetPopup>
    </Sheet>
  );
}

function SignInBrowserBody(props: {
  readonly environmentId: EnvironmentId;
  readonly url: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "Provider sign-in link",
      unavailableMessage: msg("Clipboard API is unavailable while copying Provider sign-in link."),
      failureMessage: msg("Failed to copy Provider sign-in link to the clipboard."),
    },
  });
  return (
    <>
      <div className="flex items-start gap-2 border-b px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{messages(pacBrowserLabel)}</h2>
          <a
            href={props.url}
            target="_blank"
            rel="noreferrer"
            className="mt-1 block truncate font-mono text-xs text-muted-foreground underline"
          >
            {props.url}
          </a>
        </div>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={isCopied ? gt`Copied` : gt`Copy sign-in link`}
          onClick={() => copyToClipboard(props.url)}
        >
          <PacMorphIcon name={isCopied ? "check" : "copy"} />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt({ context: "button, closes the panel" })`Close`}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <SignInBrowser environmentId={props.environmentId} url={props.url} />
      </div>
    </>
  );
}

function SignInBrowser(props: { readonly environmentId: EnvironmentId; readonly url: string }) {
  const gt = useGT();
  const [threadId] = useState(createSignInBrowserThread);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const open = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const close = useAtomCommand(previewEnvironment.close, { reportFailure: false });
  const openPage = useEffectEvent((threadRef: ScopedThreadRef, url: string) =>
    openPreviewSession({ openPreview: open, threadRef, url, runtime: "server" }),
  );
  const closePage = useEffectEvent((threadRef: ScopedThreadRef, snapshot: PreviewSessionSnapshot) =>
    closePreviewSession({
      closePreview: close,
      snapshot,
      tabId: snapshot.tabId,
      threadRef,
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the sign-in page in the computer's Pac browser and closes that tab when the panel goes away
  useEffect(() => {
    if (!isWebUrl(props.url)) return;
    const ref = { environmentId: props.environmentId, threadId };
    let cancelled = false;
    let current: PreviewSessionSnapshot | null = null;
    void openPage(ref, props.url).then((result) => {
      if (result._tag !== "Success") {
        if (!cancelled) setFailedUrl(props.url);
        return;
      }
      if (cancelled) {
        void closePage(ref, result.value);
        return;
      }
      setFailedUrl(null);
      current = result.value;
    });
    return () => {
      cancelled = true;
      if (current !== null) void closePage(ref, current);
    };
  }, [props.url, props.environmentId, threadId]);

  if (failedUrl === props.url) {
    return (
      <p role="alert" className="px-4 py-3 text-xs text-destructive">
        {gt`Could not open the sign-in page. Copy the link and open it in your browser.`}
      </p>
    );
  }
  return <PreviewView threadRef={{ environmentId: props.environmentId, threadId }} visible />;
}
