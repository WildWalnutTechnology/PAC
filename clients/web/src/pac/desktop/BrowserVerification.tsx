import { PacMorphIcon } from "../PacMorphIcon";
import { Dialog } from "@base-ui/react/dialog";
import { isComputerSiteOrigin } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, MonitorIcon, ShieldQuestionMarkIcon, XIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { ensureLocalApi } from "~/localApi";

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
        <Dialog.Backdrop data-phone-site-dim="" className="fixed inset-0 z-50 bg-black/25" />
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
            <PacMorphIcon name={isCopied ? "check" : "copy"} size={20} />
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
