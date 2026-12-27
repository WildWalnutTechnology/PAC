import type { PacPendingComputer } from "@t3tools/pac-bridge";
import { type Msg, msg } from "gt-react";
import type { PacComputerListStatus } from "./chooseComputer.logic";

export const LIST_STATUS = {
  connecting: msg("Connecting…"),
  gateway: msg("Waiting for relay-only mode…"),
  failed: msg("Could not connect"),
  online: msg({ context: "cloud computer status" })`Online`,
  asleep: msg({ context: "cloud computer status: no recent sign of life" })`Offline`,
  unknown: msg({ context: "cloud computer status: never reported in" })`Not online yet`,
} as const satisfies Record<PacComputerListStatus, string | Msg>;

/** Orders that are not computers yet (the website's order page has the details). */
export const PENDING_STATUS = {
  payment: msg({ context: "cloud computer order status" })`Waiting for payment`,
  processing: msg({ context: "cloud computer order status" })`Confirming payment`,
  setup: msg({ context: "cloud computer order status" })`Setting up`,
  review: msg({ context: "cloud computer order status" })`Being checked by PAC`,
} as const satisfies Record<PacPendingComputer["state"], string | Msg>;

export const PENDING_DETAIL = {
  payment: msg("Check your payment on the website. If you already paid, wait for confirmation."),
  processing: msg("Your payment is being confirmed. Setup starts by itself once it clears."),
  setup: msg("Usually ready within a few minutes. It appears here by itself."),
  review: msg("We are looking into it. There is nothing you need to do."),
} as const satisfies Record<PacPendingComputer["state"], string>;
