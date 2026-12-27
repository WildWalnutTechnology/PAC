import { useState } from "react";

import type { PacApi, PacApiError, PacQuery } from "../api";
import { pacApiScope, usePacCachedRead } from "../cache/pacCache";

export interface ApiGet<T> {
  readonly data: T | undefined;
  readonly error: PacApiError | null;
  /** A load is running over an answer that is already shown. */
  readonly refreshing: boolean;
  readonly reload: () => void;
}

/**
 * `GET path` through the desktop's client (passed in, so tests hand it a fake). The last value
 * stays while a reload or a reconnect runs, and the answer saved for this computer shows before
 * the first one. A null client or path loads nothing.
 */
export function useApiGet<T>(
  api: PacApi | null,
  path: string | null,
  query?: PacQuery,
  options: {
    readonly timeoutMs?: number;
    readonly reuseMs?: number;
    readonly reportRefreshErrors?: boolean;
  } = {},
): ApiGet<T> {
  // The computer the client talked to is remembered across a reconnect, when the client is null.
  const scope = pacApiScope(api);
  const [lastScope, setLastScope] = useState(scope);
  if (scope !== null && scope !== lastScope) setLastScope(scope);
  const read = usePacCachedRead<T>({ api, scope: scope ?? lastScope, path, query, ...options });
  return {
    data: read.data,
    error: options.reportRefreshErrors ? read.error : read.lastError,
    refreshing: read.refreshing,
    reload: read.reload,
  };
}
