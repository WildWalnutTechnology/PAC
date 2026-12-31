import type { ServerProvider } from "@t3tools/contracts";

import type { welcomeAgentState } from "~/onboarding/welcomePage.logic";
import { compareDisplayNames } from "../../messages";

export type HarnessState = ReturnType<typeof welcomeAgentState>;

export interface HarnessRow {
  readonly provider: ServerProvider;
  readonly name: string;
  readonly state: HarnessState;
  /** Turned on, so it is offered when a session starts. */
  readonly selected: boolean;
  readonly signedIn: boolean;
  /** Who it is signed in as, when the agent says. */
  readonly account: string | null;
}

const ORDER: Record<HarnessState, number> = {
  ready: 0,
  signIn: 1,
  attention: 2,
  install: 3,
  checking: 4,
  disabled: 5,
};

/** Checked agents first, the usable ones on top; then the ones that are off, by name. */
export function harnessRows(
  providers: ReadonlyArray<ServerProvider>,
  stateOf: (provider: ServerProvider) => HarnessState,
  nameOf: (provider: ServerProvider) => string,
): HarnessRow[] {
  return providers
    .map((provider): HarnessRow => {
      const state = stateOf(provider);
      return {
        provider,
        name: nameOf(provider),
        state,
        selected: state !== "disabled",
        signedIn: provider.auth.status === "authenticated",
        account: provider.auth.email ?? provider.auth.label ?? null,
      };
    })
    .toSorted(
      (left, right) =>
        ORDER[left.state] - ORDER[right.state] || compareDisplayNames(left.name, right.name),
    );
}

/**
 * What a row that is turned off says. The server does not check a provider that is off, so it always
 * reports it as not installed; on a PAC computer every Harness CLI is installed at bake time, so
 * "not installed" would be wrong for most of them. Only detected CLIs are marked available.
 */
export const disabledHarnessLabel = (provider: Pick<ServerProvider, "installed">) =>
  provider.installed ? ("available" as const) : ("off" as const);
