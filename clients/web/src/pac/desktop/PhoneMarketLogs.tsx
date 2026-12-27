import type { InstalledApp } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ArrowDownIcon, CheckIcon, ChevronLeftIcon, CopyIcon, RefreshCwIcon } from "lucide-react";
import { useRef } from "react";

import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { DesktopGlyph } from "./glyphs";
import type { ApiGet } from "./useApiGet";

export function PhoneMarketLogs({
  app,
  status,
  logs,
  onClose,
}: {
  readonly app: InstalledApp;
  readonly status: string;
  readonly logs: ApiGet<{ lines: string[] }>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const panel = useRef<HTMLPreElement>(null);
  const content = logs.data?.lines.join("\n") ?? "";
  const { isCopied, copyToClipboard } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: gt`Could not copy logs` }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup variant="fullscreen" showCloseButton={false} data-pac-market-logs="">
        <header data-pac-market-head="">
          <button type="button" aria-label={gt`Back`} data-pac-phone-circle="" onClick={onClose}>
            <ChevronLeftIcon size={21} />
          </button>
          <DialogTitle>{gt`Container logs`}</DialogTitle>
          <button
            type="button"
            aria-label={gt`Copy logs`}
            disabled={!content}
            data-pac-phone-circle=""
            onClick={() => copyToClipboard(content, undefined)}
          >
            {isCopied ? <CheckIcon size={20} /> : <CopyIcon size={20} />}
          </button>
        </header>
        <div data-pac-market-process="">
          <DesktopGlyph kind="app" appId={app.id} icon={app.icon} size={58} />
          <div className="min-w-0 flex-1">
            <strong className="block truncate">{app.title}</strong>
            <small className="flex items-center gap-2">
              <span
                aria-hidden
                className={
                  app.state === "running"
                    ? "size-2 rounded-full bg-pac-ok"
                    : "size-2 rounded-full bg-muted-foreground"
                }
              />
              <span className="truncate">{status}</span>
            </small>
          </div>
          <button
            type="button"
            data-pac-phone-circle=""
            aria-label={gt`Refresh`}
            onClick={logs.reload}
            disabled={logs.refreshing}
          >
            <RefreshCwIcon size={20} className={logs.refreshing ? "animate-spin" : undefined} />
          </button>
        </div>
        {logs.error && (
          <p role="alert" className="px-6 text-sm text-destructive">
            {logs.error.message}
          </p>
        )}
        <pre ref={panel}>
          {content || (logs.data ? gt`No log lines yet.` : !logs.error && <Spinner />)}
        </pre>
        <button
          type="button"
          data-pac-phone-capsule=""
          disabled={!content}
          onClick={() => panel.current?.scrollTo({ top: panel.current.scrollHeight })}
        >
          <ArrowDownIcon size={16} />
          {gt`Jump to latest`}
        </button>
      </DialogPopup>
    </Dialog>
  );
}
