import { trackSubmission } from "../../submissionAnalytics";
import { SPACE, type SupervisorConversation, type SupervisorStatus } from "@t3tools/pac-contracts";
import { useEffect, useRef, useState } from "react";
import type { PacApi } from "../../api";

// Retain the last verified status and conversation on this connection so re-opening
// a Bot workspace mounts OpenMausHome immediately without serial round-trips.
const statusCache = new WeakMap<PacApi, Map<string, SupervisorStatus>>();
const conversationCache = new WeakMap<PacApi, Map<string, SupervisorConversation>>();
const openingConversations = new WeakMap<
  PacApi,
  Map<string, Promise<SupervisorConversation | null>>
>();

function readCachedStatus(api: PacApi | null, path: string): SupervisorStatus | undefined {
  return api ? statusCache.get(api)?.get(path) : undefined;
}

function writeCachedStatus(api: PacApi, path: string, data: SupervisorStatus) {
  let byPath = statusCache.get(api);
  if (!byPath) {
    byPath = new Map();
    statusCache.set(api, byPath);
  }
  byPath.set(path, data);
}

export function readCachedSupervisorConversation(
  api: PacApi | null,
  projectId: string,
  botId: string,
): SupervisorConversation | undefined {
  return api ? conversationCache.get(api)?.get(`${projectId}:${botId}`) : undefined;
}

export function clearCachedSupervisorConversation(
  api: PacApi | null,
  projectId: string,
  botId: string,
) {
  if (!api) return;
  const key = `${projectId}:${botId}`;
  conversationCache.get(api)?.delete(key);
  openingConversations.get(api)?.delete(key);
}

export function openSupervisorConversation(
  api: PacApi,
  projectId: string,
  botId: string,
): Promise<SupervisorConversation | null> {
  const key = `${projectId}:${botId}`;
  const cached = conversationCache.get(api)?.get(key);
  if (cached) return Promise.resolve(cached);
  let pendingByKey = openingConversations.get(api);
  const existing = pendingByKey?.get(key);
  if (existing) return existing;
  if (!pendingByKey) {
    pendingByKey = new Map();
    openingConversations.set(api, pendingByKey);
  }
  const request = api
    .post<SupervisorConversation>(SPACE.collaboration(projectId), {
      kind: "open-supervisor",
      botId,
    })
    .then((value) => {
      if (pendingByKey.get(key) !== request) return null;
      const valid = value?.bot && value.thread ? value : null;
      if (valid) {
        let byKey = conversationCache.get(api);
        if (!byKey) {
          byKey = new Map();
          conversationCache.set(api, byKey);
        }
        byKey.set(key, valid);
      }
      return valid;
    })
    .catch(() => null)
    .finally(() => {
      if (pendingByKey.get(key) === request) pendingByKey.delete(key);
    });
  pendingByKey.set(key, request);
  return request;
}

export function useSupervisor(api: PacApi | null, projectId: string, botId: string | undefined) {
  const path = SPACE.collaboration(projectId);
  const [snapshot, setSnapshot] = useState<{ api: PacApi; path: string; data: SupervisorStatus }>();
  const retry = useRef<(() => void) | null>(null);
  const decision = useRef<((id: string, accept: boolean) => Promise<void>) | null>(null);
  const [request, setRequest] = useState<{
    api: PacApi;
    path: string;
    botId: string;
    status: "busy" | "failed" | "ready";
  }>();
  const status =
    request?.api === api && request.path === path && request.botId === botId
      ? request.status
      : undefined;
  const busy = status === "busy" || status === undefined;
  const failed = status === "failed";
  const data =
    snapshot?.api === api && snapshot.path === path ? snapshot.data : readCachedStatus(api, path);
  const plan = data?.leadId === botId ? data?.plan : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Watch server decisions while this workspace is visible, including approvals from another client.
  useEffect(() => {
    if (!api || !botId) return;
    let submitting = false;
    let pendingId: string | undefined;
    const report = (status: "busy" | "failed" | "ready") =>
      setRequest((old) =>
        old?.api === api && old.path === path && old.botId === botId && old.status === status
          ? old
          : { api, path, botId, status },
      );
    const receive = (next: SupervisorStatus) => {
      pendingId =
        next.leadId === botId && next.plan?.state === "pending" ? next.plan.id : undefined;
      const cached = readCachedSupervisorConversation(api, projectId, botId);
      if (
        next.leadId !== botId ||
        !next.workspaceConversation ||
        next.sandboxError ||
        (cached && next.thread && cached.thread !== next.thread)
      )
        clearCachedSupervisorConversation(api, projectId, botId);
      writeCachedStatus(api, path, next);
      setSnapshot((old) =>
        old?.api === api && old.path === path && JSON.stringify(old.data) === JSON.stringify(next)
          ? old
          : { api, path, data: next },
      );
      report("ready");
    };
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: number | undefined;
    let reading = false;
    let reread = false;
    const read = async () => {
      if (submitting || document.hidden || signal.aborted) return;
      if (reading) {
        reread = true;
        return;
      }
      window.clearTimeout(timer);
      reading = true;
      await refresh().finally(() => {
        reading = false;
        if (reread) {
          reread = false;
          void read();
        }
      });
    };
    let generation = 0;
    const refresh = async () => {
      const current = generation;
      try {
        const next = await api.get<SupervisorStatus>(path, { query: { supervisor: "1" }, signal });
        if (signal.aborted || current !== generation) return;
        receive(next);
        if (next.leadId === botId && next.workspaceConversation === true && !next.sandboxError) {
          void openSupervisorConversation(api, projectId, botId);
        }
        timer = window.setTimeout(
          read,
          next.plan?.state === "running" || next.calls?.some((c) => c.state === "running")
            ? 2000
            : 5000,
        );
      } catch {
        if (signal.aborted || current !== generation) return;
        pendingId = undefined;
        report("failed");
        timer = window.setTimeout(read, 10000);
      }
    };
    // Only a fresh read on this connection can authorize a decision. Ignore earlier
    // polls and replies arriving after a project or supervisor switch.
    decision.current = async (id, accept) => {
      if (signal.aborted || submitting || pendingId !== id) return;
      submitting = true;
      pendingId = undefined;
      generation = generation + 1;
      window.clearTimeout(timer);
      report("busy");
      try {
        const next = await trackSubmission(api, "space_supervisor_decision", () =>
          api.post<SupervisorStatus>(path, {
            kind: "supervisor-decision",
            botId,
            id,
            accept,
          }),
        );
        if (!signal.aborted) receive(next);
      } catch {
        if (!signal.aborted) report("failed");
      }
      submitting = false;
      if (!signal.aborted) timer = window.setTimeout(read, 500);
    };
    void read();
    const wake = () => void read();
    retry.current = wake;
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      decision.current = null;
      retry.current = null;
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [api, path, projectId, botId]);
  function decide(accept: boolean) {
    if (plan?.state === "pending" && status === "ready") void decision.current?.(plan.id, accept);
  }
  return { data, plan, busy, failed, decide, retry: () => retry.current?.() };
}
