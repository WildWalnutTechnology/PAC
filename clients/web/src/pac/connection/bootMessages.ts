import type { PacUiLocale } from "@t3tools/pac-contracts";
import catalog from "./bootMessages.json" with { type: "json" };

// The recovery screen must work even when the main UI or its GT chunk failed to load.
export const bootMessages = catalog satisfies Record<PacUiLocale, typeof catalog.en>;
