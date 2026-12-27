import { useSyncExternalStore } from "react";
import type { PacSnapshot } from "@t3tools/pac-bridge";

import { readPacSnapshot, subscribePacSnapshot } from "./pacAccountState";

export { pacBridge, readPacSnapshot, subscribePacSnapshot } from "./pacAccountState";

/** Account and computers as the main process knows them; null until the first answer. */
export function usePacSnapshot(): PacSnapshot | null {
  return useSyncExternalStore(subscribePacSnapshot, readPacSnapshot, readPacSnapshot);
}
