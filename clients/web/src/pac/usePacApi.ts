/**
 * How a PAC page reaches its computer: `usePacComputer()` says which computer that is,
 * `usePacApi()` gives the client bound to it, `usePacResource()` loads one route, and
 * `usePacSubscription()` follows an event stream.
 */
import { useAtomValue } from "@effect/atom-react";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { createContext, useContext, useEffect, useEffectEvent } from "react";
import { useBrowserWorkspace, useSelectedComputer } from "./workspaceScope";

import { readEnvironment } from "~/state/environments";
import { isPacComputerAlias } from "./connection/computerSync.logic";
import { environmentIdsKey } from "~/state/environmentAtomList";
import {
  preparedConnectionsAtom,
  readPreparedConnection,
  usePreparedConnection,
} from "~/state/session";

import { isPacWeb } from "./product";
import { adoptBotSession } from "./bots/botSession";
import { usePacComputers } from "./workspace/useComputers";
import type { PacComputer } from "./workspace/computers.logic";
import {
  PacApi,
  type PacApiError,
  pacConnectionFromPrepared,
  type PacQuery,
  type PacServerEvent,
} from "./api";
import { bindPacApiScope, usePacCachedRead } from "./cache/pacCache";
import { resolveEnteredComputer, resolvePacComputer } from "./pacComputer.logic";

export { enterPacComputer, leavePacComputer, selectPacComputer } from "./workspaceScope";

/** The cloud computer whose workspace is open in the App. */
export function usePacEnteredComputer(): { readonly computer: PacComputer | null } {
  const computers = usePacComputers();
  const enteredId = useSelectedComputer((state) => state.enteredId);
  return {
    computer: isPacWeb() ? (computers[0] ?? null) : resolveEnteredComputer(computers, enteredId),
  };
}

export interface PacComputerState {
  /** Null when the account has no computer this client knows. */
  readonly computer: PacComputer | null;
  readonly computers: ReadonlyArray<PacComputer>;
}

export const PacComputerScope = createContext<EnvironmentId | null>(null);

export function usePacComputer(): PacComputerState {
  const computers = usePacComputers();
  const selection = useSelectedComputer();
  const scope = useContext(PacComputerScope);
  const computer =
    scope !== null
      ? (computers.find((c) => c.environmentId === scope) ?? null)
      : isPacWeb()
        ? (computers[0] ?? null)
        : selection.enteredId !== null &&
            (typeof window === "undefined" || window.desktopBridge?.pac)
          ? resolveEnteredComputer(computers, selection.enteredId)
          : resolvePacComputer(computers, selection.enteredId ?? selection.selectedId);
  // A scoped preview or parked desktop must never publish its own target as the active computer.
  useBrowserWorkspace(selection, scope === null ? (computer?.environmentId ?? null) : undefined);
  return { computer, computers };
}

/** The client for the current computer; null while it is not connected. */
export function usePacApi(): PacApi | null {
  const { computer } = usePacComputer();
  return usePacApiFor(computer?.environmentId ?? null);
}

/** The client for one computer without subscribing; null while it is not connected. */
export function pacApiFor(environmentId: EnvironmentId): PacApi | null {
  return pacApiFromPrepared(readPreparedConnection(environmentId), environmentId);
}

// The supervisor keeps one prepared lease throughout a connection. A reconnect
// creates a new lease even when the SSH port and credentials are unchanged.
const apis = new WeakMap<PreparedConnection, PacApi>();

function pacApiFromPrepared(
  prepared: PreparedConnection | null,
  environmentId: EnvironmentId | null,
): PacApi | null {
  if (prepared === null || prepared.environmentId !== environmentId) return null;
  const existing = apis.get(prepared);
  if (existing) return existing;
  try {
    const connection = pacConnectionFromPrepared(prepared);
    const issue =
      typeof window === "undefined" ? undefined : window.desktopBridge?.pac?.issueSpaceGrant;
    const api = new PacApi(connection, {
      spaceIdentity: () => {
        if (!issue || prepared.target._tag !== "SshConnectionTarget") return null;
        // Wait for the exact saved SSH profile. Missing catalog data must
        // never turn a purchased computer into a session-only Space.
        const entry = readEnvironment(prepared.environmentId)?.entry;
        const profile = entry ? Option.getOrNull(entry.profile) : null;
        if (
          profile?._tag !== "SshConnectionProfile" ||
          profile.connectionId !== prepared.target.connectionId ||
          profile.environmentId !== prepared.environmentId
        )
          throw new Error("Space connection profile unavailable.");
        const alias = profile.target.alias;
        if (!isPacComputerAlias(alias)) return null;
        if (!connection.authorization) throw new Error("Space session unavailable.");
        return { computerId: alias.slice("pac-".length), issue };
      },
    });
    adoptBotSession(api, prepared.descriptor);
    bindPacApiScope(api, prepared.environmentId, () => pacApiFor(prepared.environmentId));
    apis.set(prepared, api);
    return api;
  } catch {
    return null;
  }
}

/** The client for one computer; null while it is not connected. */
export function usePacApiFor(environmentId: EnvironmentId | null): PacApi | null {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  return pacApiFromPrepared(prepared, environmentId);
}

/** Keep device probes bound to each host's current endpoint and credentials. */
export function usePacApisFor(ids: readonly EnvironmentId[]): ReadonlyMap<EnvironmentId, PacApi> {
  const prepared = useAtomValue(preparedConnectionsAtom(environmentIdsKey(ids)));
  return new Map(
    ids.flatMap((id, index) => {
      const api = pacApiFromPrepared(Option.getOrNull(prepared[index]!), id);
      return api ? [[id, api] as const] : [];
    }),
  );
}

export interface PacResource<T> {
  /**
   * The newest answer. The one saved from last time shows from the first render, also while the
   * computer is still connecting, and stays until the new one lands.
   */
  readonly data: T | undefined;
  readonly error: PacApiError | null;
  /** A load is running (the first one, or one over `data`). */
  readonly loading: boolean;
  /** A load is running over an answer that is already shown. */
  readonly refreshing: boolean;
  /** When the computer gave `data` (ms since the epoch); null without data. */
  readonly updatedAt: number | null;
  readonly reload: () => void;
}

/** Routes whose answers stay in memory and are never written to this device's storage. */
const MEMORY_ONLY = ["/pac/secrets"];

/**
 * Reads `GET path` from the current computer, again when the computer, path or query changes and
 * on `reload()`. A null path reads nothing. The answer is kept per computer (`cache/pacCache.ts`),
 * so the next visit shows it at once and replaces it when the computer answers.
 */
export function usePacResource<T>(
  path: string | null,
  options: {
    readonly query?: PacQuery;
    readonly persist?: boolean;
    readonly reportRefreshErrors?: boolean;
    readonly timeoutMs?: number;
    readonly reuseMs?: number;
    readonly revalidateOnReuse?: boolean;
  } = {},
): PacResource<T> {
  const { computer } = usePacComputer();
  const environmentId = computer?.environmentId ?? null;
  const read = usePacCachedRead<T>({
    api: usePacApiFor(environmentId),
    scope: environmentId,
    path,
    query: options.query,
    reportRefreshErrors: options.reportRefreshErrors,
    timeoutMs: options.timeoutMs,
    reuseMs: options.reuseMs,
    revalidateOnReuse: options.revalidateOnReuse,
    persist:
      options.persist ?? !MEMORY_ONLY.some((prefix) => path !== null && path.startsWith(prefix)),
  });
  return {
    data: read.data,
    error: read.error,
    loading: read.loading,
    refreshing: read.refreshing,
    updatedAt: read.updatedAt,
    reload: read.reload,
  };
}

/** Follows `path` as a server-sent event stream while mounted and the computer is connected. */
export function usePacSubscription(
  path: string | null,
  onEvent: (event: PacServerEvent) => void,
): void {
  const api = usePacApi();
  const handle = useEffectEvent(onEvent);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds an event stream to the computer's PAC runtime open
  useEffect(() => {
    if (api === null || path === null) return;
    return api.subscribe(path, { onEvent: (event) => handle(event) });
  }, [api, path]);
}
