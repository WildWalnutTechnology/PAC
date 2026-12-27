import { appUsage } from "../analytics";
import {
  SYSTEM,
  type PacOptimization,
  type PacOptimizationReport,
  type PacOptimizationRequest,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { AlertCircleIcon, CheckCircle2Icon, RefreshCwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { formatBytes } from "~/lib/formatBytes";
import { randomUUID } from "~/lib/utils";
import { isPacApiError, type PacApi } from "../api";
import {
  currentPacApi,
  invalidatePacRead,
  pacApiScope,
  pacCache,
  pacCacheKey,
  PAC_NAVIGATION_REUSE_MS,
  usePacCachedRead,
} from "../cache/pacCache";
import { reloadDesktopApps } from "./desktopStore";
import type { CleanupMode } from "./SystemCleanup";

function forgetPending(key: string | null, requestId: string) {
  if (!key) return;
  const pending = pacCache.read(key)?.data as PacOptimizationRequest | undefined;
  if (pending?.requestId === requestId) pacCache.write(key, null, { persist: false });
}

export function useSystemOptimization(props: {
  readonly api: PacApi | null;
  readonly active: boolean;
  readonly disabled: boolean;
  readonly onChanged: (mode: CleanupMode) => void;
}) {
  const gt = useGT();
  const { api, active } = props;
  const scope = pacApiScope(api);
  const pendingKey = scope ? pacCacheKey(scope, "optimization:pending") : null;
  const [sending, setSending] = useState<CleanupMode | null>(null);
  // A closed window can miss the entire job. Keep its receipt only until a view sees the result.
  const [request, setRequest] = useState<PacOptimizationRequest | null>(() =>
    pendingKey
      ? ((pacCache.read(pendingKey)?.data as PacOptimizationRequest | undefined) ?? null)
      : null,
  );
  const [rejected, setRejected] = useState<string | null>(null);
  const posting = useRef(false);
  const notified = useRef<string | null>(null);
  const read = usePacCachedRead<PacOptimizationReport>({
    api: active ? api : null,
    scope: request ? null : scope,
    path: SYSTEM.optimize,
    query: request ? { requestId: request.requestId } : undefined,
    persist: false,
    reportRefreshErrors: true,
    timeoutMs: 15_000,
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const latest = read.data?.operation;
  // Resume work that continued with the window closed, without replaying old successes.
  if (
    active &&
    !request &&
    !sending &&
    !read.error &&
    !read.loading &&
    latest?.status === "running"
  ) {
    setRejected(null);
    setRequest({ mode: latest.mode, requestId: latest.requestId });
  }
  const operation =
    request && latest?.requestId === request.requestId && latest.mode === request.mode
      ? latest
      : null;
  const reload = useEffectEvent(read.reload);
  const changed = useEffectEvent(props.onChanged);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow the server job only while this computer is visible. Polls and retries never reissue the write.
  useEffect(() => {
    if (!active || !api || currentPacApi(api) !== api || read.error || read.loading || !operation)
      return;
    if (operation.status === "running") {
      const timer = window.setTimeout(() => reload(), 1000);
      return () => window.clearTimeout(timer);
    }
    if (notified.current === operation.requestId) return;
    notified.current = operation.requestId;
    forgetPending(pendingKey, operation.requestId);
    invalidatePacRead(api, SYSTEM.optimize);
    if (!operation.released && !operation.failed) return;
    if (scope && operation.mode === "performance") void reloadDesktopApps(api, scope);
    changed(operation.mode);
  }, [active, api, pendingKey, scope, read.error, read.loading, operation]);

  const old = read.error?.status === 404 || rejected === "not_found";
  const unknown = request && !operation && !read.loading && !read.error;
  const running =
    sending ??
    (!read.error && (operation?.status === "running" || (!operation && read.loading))
      ? request?.mode
      : undefined);
  const disabled =
    props.disabled || !active || !!running || read.loading || !!read.error || !!unknown || old;
  const start = async (mode: CleanupMode) => {
    if (disabled || !api || posting.current || currentPacApi(api) !== api) return;
    const body = { mode, requestId: randomUUID() } satisfies PacOptimizationRequest;
    posting.current = true;
    if (pendingKey) pacCache.write(pendingKey, body, { persist: false });
    setSending(mode);
    setRejected(null);
    appUsage(scope).action("desktop_optimization_requested");
    const error = await api
      .post<PacOptimization>(SYSTEM.optimize, body, {
        signal: AbortSignal.timeout(30_000),
      })
      .then(
        () => null,
        (cause: unknown) => (isPacApiError(cause) ? cause : null),
      );
    posting.current = false;
    if (currentPacApi(api) !== api) return;
    invalidatePacRead(api, SYSTEM.optimize);
    setSending(null);
    if (error?.status && error.status >= 400 && error.status < 500 && error.status !== 408) {
      forgetPending(pendingKey, body.requestId);
      setRequest(null);
      setRejected(error.status === 404 ? "not_found" : error.code);
      read.reload();
      return;
    }
    // If the POST response was lost, check this exact id. A previous result cannot confirm this request.
    setRequest(body);
  };

  const problem = old
    ? gt`Update ACO to enable one-click optimization and cleanup.`
    : read.error || unknown
      ? gt`Could not confirm the result. Check the status before trying again.`
      : rejected === "update_in_progress"
        ? gt`Wait for the ACO update to finish and try again.`
        : rejected === "optimization_busy" || rejected === "software_busy"
          ? gt`Another operation is in progress. Try again when it finishes.`
          : rejected
            ? gt`Could not start. Check your permissions and try again.`
            : null;
  const phases = {
    checking: gt`Checking…`,
    sessions: gt`Releasing idle sessions…`,
    apps: gt`Stopping idle apps…`,
    desktops: gt`Closing idle desktops…`,
    cleaning: gt`Cleaning up…`,
    measuring: gt`Measuring…`,
  };
  return {
    start,
    disabled,
    running,
    phase: phases[operation?.status === "running" ? operation.phase : "checking"],
    old,
    notice:
      problem && !running ? (
        <div
          role={old ? "status" : "alert"}
          className="col-span-full flex flex-wrap items-center gap-2 text-pac-sm text-pac-warn-text"
        >
          {problem}
          {!old && (read.error || unknown) && (
            <Button size="sm" variant="outline" disabled={read.loading} onClick={read.reload}>
              <RefreshCwIcon />
              {gt`Check again`}
            </Button>
          )}
          {unknown && (
            <Button
              size="sm"
              variant="ghost-muted"
              onClick={() => {
                forgetPending(pendingKey, request.requestId);
                setRequest(null);
                read.reload();
              }}
            >{gt`Dismiss`}</Button>
          )}
        </div>
      ) : null,
    result: running || problem ? null : operation,
  };
}

export function OptimizationResult({ operation }: { readonly operation: PacOptimization }) {
  const gt = useGT();
  const performance = operation.mode === "performance";
  const delta = performance ? operation.memoryDeltaBytes : operation.diskDeltaBytes;
  const warning = operation.status === "failed" || operation.failed > 0;
  const summary = operation.released
    ? (performance ? gt`Stopped` : gt`Cleaned`) + " " + operation.released
    : warning
      ? gt`Cleanup failed`
      : performance
        ? gt`No idle tasks to stop.`
        : gt`Nothing to clean right now.`;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-foreground/8 pt-3 text-pac-sm tabular-nums"
    >
      <span className="inline-flex items-center gap-1.5 font-medium">
        {warning ? (
          <AlertCircleIcon className="size-4 text-pac-warn-text" />
        ) : (
          <CheckCircle2Icon className="size-4 text-pac-ok-text" />
        )}
        {summary}
      </span>
      {operation.skipped > 0 && (
        <span className="text-muted-foreground">
          {gt`Skipped`} {operation.skipped}
        </span>
      )}
      {operation.failed > 0 && (
        <span className="text-pac-warn-text">
          {gt`Failed`} {operation.failed}
        </span>
      )}
      {operation.released > 0 && delta !== undefined && Number.isFinite(delta) && (
        <span className="text-muted-foreground">
          {performance ? gt`Available memory` : gt`Free disk space`}{" "}
          {delta > 0 ? "+" : delta < 0 ? "−" : ""}
          {formatBytes(Math.abs(delta))}
        </span>
      )}
      {operation.skipped > 0 && operation.sharedInUse && (
        <span className="basis-full text-muted-foreground">
          {gt`Kept shared resources that may still be in use.`}
        </span>
      )}
    </div>
  );
}
