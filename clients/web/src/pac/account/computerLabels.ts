import { useNowAfterDeadlines } from "~/hooks/useDeadline";
import type { PacPendingComputer } from "@t3tools/pac-bridge";
import { type Msg, msg, useGT, useLocale, useMessages } from "gt-react";
import type { PacComputerListStatus } from "./chooseComputer.logic";

export const LIST_STATUS = {
  connecting: msg("Connecting…"),
  gateway: msg("Waiting for PAC Channel to take effect…"),
  failed: msg("Could not connect"),
  online: msg({ context: "cloud computer status" })`Online`,
  asleep: msg({ context: "cloud computer status: no recent sign of life" })`Offline`,
  unknown: msg({ context: "cloud computer status: never reported in" })`Not online yet`,
} as const satisfies Record<PacComputerListStatus, string | Msg>;

/** Orders that are not computers yet (the website's order page has the details). */
export const PENDING_STATUS = {
  invoice: msg("Payment needs your attention"),
  backup: msg("Backup ready"),
  restoring: msg("Restoring backup"),
  backing_up: msg("Preparing backup"),
  payment: msg({ context: "cloud computer order status" })`Waiting for payment`,
  processing: msg({ context: "cloud computer order status" })`Confirming payment`,
  setup: msg({ context: "cloud computer order status" })`Setting up`,
  review: msg({ context: "cloud computer order status" })`Being checked by PAC`,
} as const satisfies Record<PacPendingComputer["state"], string | Msg>;

export const PENDING_DETAIL = {
  invoice: msg("Open the original order to resolve the payment. Do not order again."),
  backup: msg("Open billing to check download and restore options."),
  restoring: msg("Check progress on the original order."),
  backing_up: msg("Check progress on the original order."),
  payment: msg("Check your payment on the website. If you already paid, wait for confirmation."),
  processing: msg("Your payment is being confirmed. Setup starts by itself once it clears."),
  setup: msg("Usually ready within a few minutes. It appears here by itself."),
  review: msg("Open the order for details or contact support. Do not pay again."),
} as const satisfies Record<PacPendingComputer["state"], string>;

export function orderPath(order: PacPendingComputer) {
  const billing = order.state === "backup" || order.state === "backing_up";
  return (
    "/computers/" +
    encodeURIComponent(order.id.replace(/^server-/u, "")) +
    (billing ? "?vps=billing" : "")
  );
}

export function useOrderMessages(orders: readonly PacPendingComputer[]) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const now = useNowAfterDeadlines(orders.map((order) => order.backupExpiresAt ?? 0));
  return (order: PacPendingComputer) => {
    const deadline = order.state === "backup" ? order.backupExpiresAt : undefined;
    const verified = deadline && deadline > now && deadline <= 8.64e15;
    const status = m(
      PENDING_STATUS[order.state === "backup" && !verified ? "review" : order.state],
    );
    const detail = verified
      ? gt`Download the backup before ${{ date: new Date(deadline).toLocaleString(locale) }}.`
      : m(PENDING_DETAIL[order.state]);
    return { status, detail };
  };
}
