import type { PacDeviceNode, PacGatewayLink, PacNodeLogEntry } from "@t3tools/pac-bridge";
import { useGT, useLocale } from "gt-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";

import { pacBridge } from "../account/pacAccountStore";
import { ConnectionLogDialog } from "./ConnectionLogDialog";
import { ConnectionProgressBar } from "./ConnectionProgress";
import type { ConnectionProgress } from "./connectionProgress.logic";
import { nodeLogScope, safeNodeLog } from "./recoveryLogText";

const LOG_REFRESH_MS = 5_000;

/** The node's own log, polled so a wait that is still progressing never looks stuck. */
export function useConnectionLog(enabled = true): ReadonlyArray<PacNodeLogEntry> {
  const [entries, setEntries] = useState<ReadonlyArray<PacNodeLogEntry>>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the main process for the log pac-node writes
  useEffect(() => {
    const getLog = pacBridge()?.getDeviceConnectionLog;
    if (!enabled || !getLog) return;
    let live = true;
    let reading = false;
    let timer: number | undefined;
    const read = () => {
      window.clearTimeout(timer);
      if (reading || document.hidden) return;
      reading = true;
      void getLog()
        .then(
          (next) => {
            if (live) setEntries(safeNodeLog(next));
          },
          () => undefined,
        )
        .finally(() => {
          reading = false;
          if (live && !document.hidden) timer = window.setTimeout(read, LOG_REFRESH_MS);
        });
    };
    document.addEventListener("visibilitychange", read);
    read();
    return () => {
      live = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [enabled]);
  return enabled ? entries : [];
}

/** This computer's channel still being set up, with the node's last attempt; null once it is up. */
export function pendingGatewayLink(
  node: PacDeviceNode,
  computerId: string | null,
): PacGatewayLink | null {
  if (computerId === null) return null;
  return node.gatewayLinks.find((link) => link.serverId === computerId && !link.connected) ?? null;
}

/** What the device node is doing right now: joining the network, opening gateway channels. */
export function ConnectionLogList({
  node,
  computerId,
  progress,
}: {
  readonly node: PacDeviceNode;
  readonly computerId: string | null;
  /** The connection's estimated progress while it is still being set up. */
  readonly progress?: ConnectionProgress | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const entries = useConnectionLog().filter(
    ({ text }) => nodeLogScope(text, computerId) !== "other",
  );
  if (node.state === "off" || entries.length === 0) return null;
  const pending = pendingGatewayLink(node, computerId);
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const formatTime = (value: string | null) => {
    if (value === null) return "";
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? value : clock.format(at);
  };

  return (
    <div data-pac-connection-log className="border-b border-foreground/6 py-3">
      <ConnectionLogDialog
        description={
          pending === null
            ? null
            : gt`Last try ${{ time: formatTime(pending.since) || gt`just now` }}`
        }
        progress={progress ? <ConnectionProgressBar progress={progress} detail /> : null}
      >
        <ul className="divide-y divide-border">
          {entries.map((entry, index) => (
            <li
              // oxlint-disable-next-line react/no-array-index-key -- pac-node writes identical lines within the same second
              key={`${index}:${entry.time ?? ""}:${entry.text}`}
              className="flex items-start gap-2.5 px-3 py-2 text-xs"
            >
              <span className="w-16 shrink-0 text-muted-foreground tabular-nums">
                {formatTime(entry.time)}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 font-mono text-xs wrap-anywhere whitespace-pre-wrap",
                  index === 0 && pending !== null ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {entry.text}
              </span>
            </li>
          ))}
        </ul>
      </ConnectionLogDialog>
    </div>
  );
}
