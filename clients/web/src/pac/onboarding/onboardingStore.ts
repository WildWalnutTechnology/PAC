/**
 * The guide's state per computer, shared by the gate that opens the guide and the guide itself, so
 * finishing it on one screen is seen by the other without another request.
 */
import {
  ONBOARDING,
  type OnboardingState,
  type OnboardingStateUpdate,
  type OnboardingStepId,
} from "@t3tools/pac-contracts";
import { msg } from "gt-react";
import { useEffect } from "react";
import { create } from "zustand";

import { m } from "~/i18n/messages";

import { isPacApiError, type PacApi } from "../api";
import { pacApiScope } from "../cache/pacCache";

export type OnboardingEntry =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly state: OnboardingState }
  /** The computer's runtime has no onboarding module (an older runtime). */
  | { readonly status: "missing" }
  | { readonly status: "error"; readonly message: string };

interface OnboardingStore {
  /** By computer, even when the tunnel reuses an old port. */
  readonly entries: Readonly<Record<string, OnboardingEntry>>;
  /** Computers whose guide was opened on purpose, with the step asked for (null: where it was left). */
  readonly opened: ReadonlyMap<string, OnboardingStepId | null>;
}

const useOnboardingStore = create<OnboardingStore>(() => ({
  entries: {},
  opened: new Map(),
}));

const keyOf = (api: PacApi) => JSON.stringify([pacApiScope(api), api.connection.baseUrl]);

function setEntry(api: PacApi, entry: OnboardingEntry) {
  useOnboardingStore.setState((store) => ({ entries: { ...store.entries, [keyOf(api)]: entry } }));
}

const inFlight = new Map<string, Promise<void>>();

/** A tunnel that accepts the request and never answers must not hold the gate on "Connecting…". */
const STATE_TIMEOUT_MS = 20_000;

export function loadOnboardingState(api: PacApi): Promise<void> {
  const key = keyOf(api);
  const running = inFlight.get(key);
  if (running) return running;
  if (useOnboardingStore.getState().entries[key] === undefined)
    setEntry(api, { status: "loading" });
  const timeout = AbortSignal.timeout(STATE_TIMEOUT_MS);
  const load = api
    .get<OnboardingState>(ONBOARDING.state, { signal: timeout })
    .then(
      (state) => setEntry(api, { status: "ready", state }),
      (error: unknown) =>
        setEntry(
          api,
          isPacApiError(error) && error.status === 404
            ? { status: "missing" }
            : {
                status: "error",
                message: timeout.aborted
                  ? m(msg("The computer did not answer."))
                  : error instanceof Error
                    ? error.message
                    : String(error),
              },
        ),
    )
    .finally(() => inFlight.delete(key));
  inFlight.set(key, load);
  return load;
}

/** Saves an update on the computer and keeps the answer as the current state. */
export async function updateOnboardingState(
  api: PacApi,
  update: OnboardingStateUpdate,
): Promise<OnboardingState> {
  const timeout = AbortSignal.timeout(STATE_TIMEOUT_MS);
  const state = await api
    .put<OnboardingState>(ONBOARDING.state, update, { signal: timeout })
    .catch((error: unknown) => {
      if (timeout.aborted)
        throw new Error(m(msg("The computer did not answer.")), { cause: error });
      throw error;
    });
  setEntry(api, { status: "ready", state });
  return state;
}

/** The guide state of the computer `api` talks to; loads it once. Null without a connection. */
export function useOnboardingEntry(api: PacApi | null): OnboardingEntry | null {
  const entry = useOnboardingStore((store) =>
    api === null ? undefined : store.entries[keyOf(api)],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the guide state from the computer's runtime, an external system
  useEffect(() => {
    if (api !== null && entry === undefined) void loadOnboardingState(api);
  }, [api, entry]);
  if (api === null) return null;
  return entry ?? { status: "loading" };
}

/** Forgets that the guide was opened on purpose; a finished guide then gives way to the App. */
export function closeOnboarding(environmentId: string): void {
  useOnboardingStore.setState((store) => {
    const opened = new Map(store.opened);
    opened.delete(environmentId);
    return { opened };
  });
}

/** Opens the guide over the App (`/pac/onboarding/<step>`), finished or not. */
export function openOnboarding(environmentId: string, step: OnboardingStepId | null): void {
  useOnboardingStore.setState((store) => ({
    opened: new Map(store.opened).set(environmentId, step),
  }));
}

/** undefined: not opened on purpose; null: opened at the saved step. */
export function useOnboardingOpened(
  environmentId: string | null,
): OnboardingStepId | null | undefined {
  return useOnboardingStore((store) =>
    environmentId === null || !store.opened.has(environmentId)
      ? undefined
      : (store.opened.get(environmentId) ?? null),
  );
}

const DONE_KEY = "pac:onboarding-done:v1";

/** Computers this device saw finish their guide, so a later start does not wait to ask again. */
export function readOnboardingKnownDone(environmentId: string): boolean {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(DONE_KEY) ?? "[]");
    return Array.isArray(stored) && stored.includes(environmentId);
  } catch {
    return false;
  }
}

export function rememberOnboardingDone(environmentId: string): void {
  if (readOnboardingKnownDone(environmentId)) return;
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(DONE_KEY) ?? "[]");
    const list = Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : [];
    window.localStorage.setItem(DONE_KEY, JSON.stringify([...list, environmentId].slice(-32)));
  } catch {
    // Without storage the App only waits a moment longer on the next start.
  }
}

// This account has used the workspace on this device, even if its computers later change.
function accountDoneKey(email: string): string {
  return "pac:onboarding-account:v1:" + email.trim().toLowerCase();
}

export function isReturningPacAccount(email: string): boolean {
  try {
    return window.localStorage.getItem(accountDoneKey(email)) === "1";
  } catch {
    return false;
  }
}

export function rememberReturningPacAccount(email: string): void {
  try {
    window.localStorage.setItem(accountDoneKey(email), "1");
  } catch {
    // The runtime still reports each computer's own progress.
  }
}

// Runtimes without firstRunDeferredAt cannot remember this choice. Keep it separate from
// completed setup, and scoped to this computer even when storage is unavailable.
const deferredHere = new Set<string>();
export function rememberLocalDeferral(environmentId: string): void {
  deferredHere.add(environmentId);
  try {
    window.localStorage.setItem("pac:setup-later:v1:" + environmentId, "1");
  } catch {
    // In-memory fallback until the App closes.
  }
}

export function locallyDeferred(environmentId: string): boolean {
  if (deferredHere.has(environmentId)) return true;
  try {
    return window.localStorage.getItem("pac:setup-later:v1:" + environmentId) === "1";
  } catch {
    return false;
  }
}
