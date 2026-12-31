import type { PacAccountComputer, PacAccountDetails, PacSnapshot } from "@t3tools/pac-bridge";
import { useSyncExternalStore } from "react";

import { pacCache } from "../cache/pacCache";
import { meetsAppRequirement, requiredAppVersion } from "../settings/systemVersion.logic";
import { pacBridge, readPacSnapshot, subscribePacSnapshot } from "./pacAccountStore";

export interface AccountDetailsState {
  /** Null outside the PAC App, while signed out, and until the first answer. */
  readonly details: PacAccountDetails | null;
  readonly error: unknown;
}

const EMPTY: AccountDetailsState = { details: null, error: null };
let state: AccountDetailsState = EMPTY;
let lastKey: string | null = null;
let started = false;
const listeners = new Set<() => void>();

/** The last answer, saved so plan and allowance show at once on the next start. */
let generation = 0;
let lastRefresh = 0;
let refreshing: "background" | "update" | null = null;
let updateBatch: Promise<PacAccountDetails | null> | undefined;

function set(next: AccountDetailsState) {
  state = next;
  for (const listener of listeners) listener();
}

/** Reads plan, spec, region and renewal of the account's computers again. */
export function refreshAccountDetails(): void {
  if (refreshing !== "update") void loadAccountDetails("background");
}

/** The same read, awaited: a changed setting shows its saved value once this resolves. */
export async function readAccountDetailsAgain(): Promise<void> {
  await loadAccountDetails("background");
}

async function loadAccountDetails(
  mode: "background" | "update",
): Promise<PacAccountDetails | null> {
  const bridge = pacBridge();
  if (bridge === null || lastKey === null) return null;
  const request = ++generation;
  lastRefresh = Date.now();
  refreshing = mode;
  const savedKey = "account|details|" + lastKey;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = bridge.getAccountDetails();
    const details =
      mode === "update"
        ? await Promise.race([
            read,
            new Promise<null>((resolve) => {
              timeout = setTimeout(() => resolve(null), 15_000);
            }),
          ])
        : await read;
    if (!details || request !== generation) return null;
    pacCache.write(savedKey, details);
    set({ details, error: null });
    return details;
  } catch (error) {
    if (request === generation) set({ details: state.details, error });
    return null;
  } finally {
    clearTimeout(timeout);
    if (request === generation) refreshing = null;
  }
}

/** Share one new read across this restart's computers, never a poll or an earlier restart. */
export async function refreshUpdateAccount(
  computerId: string,
  runtime: string,
  app: string,
): Promise<boolean> {
  if (!updateBatch) {
    updateBatch = loadAccountDetails("update");
    queueMicrotask(() => {
      updateBatch = undefined;
    });
  }
  const details = await updateBatch;
  // A cached App can fall below the ACO minimum while another computer is still updating.
  return (
    details !== null &&
    details === state.details &&
    accountComputerById(details, computerId) !== null &&
    meetsAppRequirement(app, requiredAppVersion(runtime, details.runtime))
  );
}

// Signing in or out, a rename and a new purchase change the computer list: read again then.
const keyOf = (snapshot: PacSnapshot | null): string | null =>
  snapshot?.account.status === "signed-in" && snapshot.account.user
    ? snapshot.account.user.email +
      "|" +
      snapshot.computers.map((computer) => `${computer.id}:${computer.label}`).join(",")
    : null;

function sync() {
  const key = keyOf(readPacSnapshot());
  if (key === lastKey) return;
  generation++;
  refreshing = null;
  updateBatch = undefined;
  lastKey = key;
  if (key === null) {
    set(EMPTY);
    return;
  }
  {
    const saved = pacCache.read("account|details|" + key)?.data as PacAccountDetails | undefined;
    set({ details: saved ?? null, error: null });
  }
  refreshAccountDetails();
}

function start() {
  if (!started) {
    started = true;
    subscribePacSnapshot(sync);
    sync();
  }
}

export function subscribeAccountDetails(listener: () => void) {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => state;

/** The control plane's view of the account's computers, through the desktop bridge. */
export function useAccountDetails(): AccountDetailsState {
  return useSyncExternalStore(subscribeAccountDetails, read, read);
}

export const accountComputerById = (
  details: PacAccountDetails | null,
  computerId: string | null | undefined,
): PacAccountComputer | null =>
  computerId ? (details?.computers.find((computer) => computer.id === computerId) ?? null) : null;

/** One refresh for every open surface, including while SSH is unavailable. */
export function readAccountUpdate(computerId: string, mode: "active" | "idle" | "cached") {
  if (mode !== "cached") start();
  const age = Date.now() - lastRefresh;
  if (
    mode !== "cached" &&
    age >= (mode === "active" ? 5_000 : 30_000) &&
    (!refreshing || age >= 30_000)
  ) {
    refreshAccountDetails();
  }
  return accountComputerById(state.details, computerId)?.runtimeUpdate ?? null;
}
