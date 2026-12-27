import { Dialog } from "@base-ui/react/dialog";
import {
  COMPUTER,
  isComputerSiteOrigin,
  type ComputerFocusBrowserRequest,
  type ComputerOpenSiteRequest,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  MonitorIcon,
  ShieldQuestionMarkIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { ensureLocalApi } from "~/localApi";

import type { PacApi } from "../api";

// Neither destination needs the remote tab's sign-in redirect or challenge parameters.
function siteOrigin(url: string) {
  try {
    const { protocol, username, password, origin } = new URL(url);
    if (protocol !== "https:" || username || password) return null;
    return isComputerSiteOrigin(origin) ? origin : null;
  } catch {
    return null;
  }
}

export function BrowserVerificationHelp(props: {
  readonly url: string;
  readonly phone?: boolean;
  readonly onComputer: ((origin: string) => void) | null;
}) {
  const gt = useGT();
  const origin = siteOrigin(props.url);
  if (!origin) return null;
  if (props.phone)
    return <VerificationSheet key={origin} origin={origin} onComputer={props.onComputer} />;
  return (
    <div className="ms-auto shrink-0">
      <Popover key={origin}>
        <PopoverTrigger render={<Button size="xs" variant="ghost-muted" />}>
          <ShieldQuestionMarkIcon />
          <T>Verification stuck?</T>
        </PopoverTrigger>
        <PopoverPopup side="top" align="end" width="md" touchBackdrop>
          <PopoverTitle className="break-all">{origin}</PopoverTitle>
          <p className="my-3 text-xs leading-relaxed text-muted-foreground">
            <T>
              Some sites keep asking for verification in a remote browser. Open the home page and
              continue there. Sign-ins stay in each browser.
            </T>
          </p>
          <div className="grid gap-2">
            {props.onComputer ? (
              <Button size="sm" onClick={() => props.onComputer?.(origin)}>
                <MonitorIcon />
                <T>Open Agent computer</T>
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void ensureLocalApi()
                  .shell.openExternal(origin)
                  .catch(() => {
                    toastManager.add({ type: "error", title: gt`Unable to open link.` });
                  });
              }}
            >
              <ExternalLinkIcon />
              <T>Open in system browser</T>
            </Button>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

function VerificationSheet({
  origin,
  onComputer,
}: {
  origin: string;
  onComputer: ((origin: string) => void) | null;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (error) => toastManager.add({ type: "error", title: error.message }),
  });
  return (
    <Dialog.Root>
      <Dialog.Trigger aria-label={gt`Verification stuck?`} data-phone-site-help="">
        <ShieldQuestionMarkIcon size={20} />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/25" />
        <Dialog.Popup data-phone-site-sheet="">
          <header>
            <Dialog.Close aria-label={gt`Close`}>
              <XIcon size={20} />
            </Dialog.Close>
            <Dialog.Title>{gt`Verification stuck?`}</Dialog.Title>
          </header>
          <Dialog.Description>{gt`Some sites keep asking for verification in a remote browser. Open the home page and continue there. Sign-ins stay in each browser.`}</Dialog.Description>
          <button
            type="button"
            aria-label={isCopied ? gt`Copied` : gt`Copy address`}
            onClick={() => copyToClipboard(origin)}
          >
            <span className="truncate">{origin}</span>
            {isCopied ? <CheckIcon size={19} /> : <CopyIcon size={19} />}
          </button>
          {onComputer && (
            <Dialog.Close onClick={() => onComputer(origin)}>
              <MonitorIcon size={20} />
              {gt`Open Agent computer`}
            </Dialog.Close>
          )}
          <Dialog.Close
            onClick={() =>
              void ensureLocalApi()
                .shell.openExternal(origin)
                .catch(() => {
                  toastManager.add({ type: "error", title: gt`Unable to open link.` });
                })
            }
          >
            <ExternalLinkIcon size={19} />
            {gt`Open in system browser`}
          </Dialog.Close>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ComputerSiteBar(props: {
  readonly origin: string;
  readonly api: PacApi;
  readonly lease: ComputerFocusBrowserRequest | null;
}) {
  const gt = useGT();
  const [state, setState] = useState<"ready" | "opening" | "opened" | "failed">("ready");
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (error) => toastManager.add({ type: "error", title: error.message }),
  });
  const { origin, lease } = props;
  if (state === "opened" || !isComputerSiteOrigin(origin)) return null;
  const openSite = async () => {
    if (!lease || state === "opening") return;
    setState("opening");
    try {
      const result = await props.api.post<{ ok: boolean }>(COMPUTER.openSite, {
        origin,
        ...lease,
      } satisfies ComputerOpenSiteRequest);
      setState(result.ok ? "opened" : "failed");
    } catch {
      setState("failed");
    }
  };
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-pac-fg/8 bg-pac-card px-3 py-2 text-xs">
      <span className="select-text break-all font-pac-mono">{origin}</span>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={isCopied ? gt`Copied` : gt`Copy address`}
        onClick={() => copyToClipboard(origin)}
      >
        {isCopied ? <CheckIcon /> : <CopyIcon />}
      </Button>
      <span role="status" className="ms-auto text-pac-muted">
        {state === "failed" ? (
          <T>Could not open the site. Copy the address and paste it into Chrome.</T>
        ) : null}
      </span>
      {lease ? (
        <Button size="sm" disabled={state === "opening"} onClick={() => void openSite()}>
          <T>Open in Chrome</T>
        </Button>
      ) : null}
    </div>
  );
}
