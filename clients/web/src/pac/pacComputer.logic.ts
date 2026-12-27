import type { EnvironmentId } from "@t3tools/contracts";

/**
 * The computer PAC pages are about: the one picked in the workspace footer or the settings picker
 * while it is still known, else the first online one, else the first one. Null with none.
 */
export function resolvePacComputer<
  C extends { readonly environmentId: EnvironmentId; readonly status: string },
>(computers: ReadonlyArray<C>, selectedId: string | null): C | null {
  if (selectedId !== null) {
    const chosen = computers.find((computer) => computer.environmentId === selectedId);
    if (chosen) return chosen;
  }
  return computers.find((computer) => computer.status === "online") ?? computers[0] ?? null;
}

/**
 * The cloud computer this device entered from the computer list or the settings picker.
 * Null until one is chosen, or once it is no longer one of the account's computers.
 */
export function resolveEnteredComputer<
  C extends { readonly environmentId: EnvironmentId; readonly isLocal: boolean },
>(computers: ReadonlyArray<C>, enteredId: string | null): C | null {
  if (enteredId === null) return null;
  return (
    computers.find((computer) => computer.environmentId === enteredId && !computer.isLocal) ?? null
  );
}
