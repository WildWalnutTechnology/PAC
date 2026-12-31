import { useState, useSyncExternalStore } from "react";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import type { EnvironmentId } from "@t3tools/contracts";
import { SPACE } from "@t3tools/pac-contracts";
import { isPacApiError, type PacApi } from "../api";
import { usePacApiFor } from "../usePacApi";
import type { FactoryTask } from "./FactoryBoard";

type Snapshot = { tasks: FactoryTask[]; loading: boolean; error: string };
type Action = "save" | "approve" | "return" | "retry" | "delete";
type Result = { tasks: FactoryTask[]; version?: number };
type ReadResult = Result | { unchanged: true; version: number };
export type FactoryFeed = Snapshot & {
  refresh(): void;
  submit(action: Action, task: FactoryTask, model?: string): Promise<void>;
};

function validFactoryTasks(tasks: unknown): tasks is FactoryTask[] {
  return (
    Array.isArray(tasks) &&
    tasks.every(
      (t) =>
        t &&
        Number.isSafeInteger(t.id) &&
        t.id > 0 &&
        typeof t.title === "string" &&
        typeof t.owner === "string" &&
        typeof t.description === "string" &&
        typeof t.feedback === "string" &&
        Array.isArray(t.files) &&
        [0, 1, 2, 3].includes(t.state) &&
        (!t.run ||
          (typeof t.run.id === "string" &&
            ["cli", "bot"].includes(t.run.kind) &&
            ["queued", "starting", "running", "waiting", "failed", "done"].includes(t.run.phase))),
    )
  );
}

function reason(error: unknown) {
  if (isPacApiError(error)) {
    if (error.status === 403) return m(msg("没有访问此看板的权限，请核对账号和项目权限"));
    if (error.status === 404 || error.status === 503)
      return m(msg("当前电脑的 Factory 服务不可用"));
    if (error.status === 409) return m(msg("任务已在其他窗口更新，请关闭后重新打开再修改"));
    if (error.status && error.status < 500) return error.message;
  }
  return m(msg("无法连接 Factory 服务，请检查当前电脑的连接后重试"));
}

// A board that opens again shows what its connection read last until the fresh read arrives.
const lastRead = new WeakMap<PacApi, FactoryTask[]>();

// One feed per mounted account and environment. Only the server creates runs.
function factoryFeed(api: PacApi | null, pending: Map<string, string>) {
  let state: Snapshot = {
    tasks: (api && lastRead.get(api)) ?? [],
    loading: !!api,
    error: api ? "" : m(msg("当前电脑未连接")),
  };
  let version: number | undefined;
  let reading: AbortController | undefined;
  let writing = false;
  let generation = 0;
  const listeners = new Set<() => void>();
  function publish(next: Snapshot) {
    state = next;
    if (api) lastRead.set(api, next.tasks);
    for (const notify of listeners) notify();
  }
  function receive(result: Result) {
    if (!validFactoryTasks(result.tasks)) throw new Error(m(msg("无效的任务列表")));
    // Versions identify visible snapshots. A newer snapshot can have a smaller hash.
    version = result.version;
    publish({ tasks: result.tasks, loading: false, error: "" });
  }
  function unavailable(error: unknown) {
    version = undefined;
    const forbidden = isPacApiError(error) && error.status === 403;
    publish({ tasks: forbidden ? [] : state.tasks, loading: false, error: reason(error) });
  }
  async function read() {
    if (!api || writing || reading || !listeners.size) return;
    const request = ++generation;
    const controller = new AbortController();
    reading = controller;
    try {
      const result = await api.get<ReadResult>(SPACE.factory, {
        cache: "no-store",
        ...(version !== undefined && { query: { since: version } }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      if (controller.signal.aborted || request !== generation) return;
      if ("unchanged" in result) {
        if (result.unchanged !== true || result.version !== version)
          throw new Error(m(msg("无效的看板版本")));
      } else receive(result);
    } catch (error) {
      if (!controller.signal.aborted && request === generation) unavailable(error);
    } finally {
      if (reading === controller) reading = undefined;
    }
  }
  function cancelRead() {
    generation++;
    reading?.abort();
    reading = undefined;
  }
  function refresh() {
    cancelRead();
    void read();
  }
  function visible() {
    if (document.visibilityState !== "hidden") refresh();
  }
  function subscribe(notify: () => void) {
    listeners.add(notify);
    void read();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void read();
    }, 2_000);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", refresh);
    window.addEventListener("focus", visible);
    return () => {
      listeners.delete(notify);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", visible);
      if (!listeners.size) cancelRead();
    };
  }
  const submit: FactoryFeed["submit"] = async (action, task, model) => {
    if (!api || !listeners.size || state.loading || state.error)
      throw new Error(state.error || m(msg("看板连接已变更，请重新打开")));
    if (writing) throw new Error(m(msg("正在保存，请稍候")));
    const {
      id,
      revision,
      owner,
      state: column,
      priority,
      projectId,
      title,
      description,
      feedback,
      session,
      files,
    } = task;
    if (id && revision === undefined) throw new Error(m(msg("任务缺少版本号，请刷新看板")));
    const fields = {
      id,
      ...(id ? { revision } : {}),
      owner,
      state: column,
      priority,
      projectId: projectId ?? null,
      title,
      description,
      feedback,
      session,
      files,
    };
    const command = { action, task: fields, ...(model && { model }) };
    const body = JSON.stringify(command);
    // A lost POST response must not create a second task when the user retries.
    const requestId = pending.get(body) ?? randomUUID();
    // Keep at most one failed operation, including across a temporary API reconnect.
    pending.clear();
    pending.set(body, requestId);
    writing = true;
    cancelRead();
    try {
      const result = await api.post<Result>(
        SPACE.factory,
        {
          ...command,
          requestId,
        },
        { signal: AbortSignal.timeout(30_000) },
      );
      receive(result);
      if (pending.get(body) === requestId) pending.delete(body);
    } catch (error) {
      if (isPacApiError(error) && error.status === 409) {
        version = undefined;
        writing = false;
        refresh();
      } else if (isPacApiError(error) && [403, 404, 503].includes(error.status ?? 0)) {
        unavailable(error);
      }
      const stale = action === "delete" && isPacApiError(error) && error.status === 409;
      throw new Error(stale ? m(msg("任务状态刚刚有变化，请核对后再删除")) : reason(error), {
        cause: error,
      });
    } finally {
      writing = false;
    }
  };
  return { api, subscribe, snapshot: () => state, refresh, submit };
}

export function useFactoryTasks(environmentId: EnvironmentId): FactoryFeed {
  const api = usePacApiFor(environmentId);
  const [pending] = useState(() => new Map<string, string>());
  // Subscription identity is part of the external store contract. Replace it only
  // when the prepared connection changes, retaining the in-flight mutation key.
  const [feed, setFeed] = useState(() => factoryFeed(api, pending));
  if (feed.api !== api) setFeed(factoryFeed(api, pending));
  const state = useSyncExternalStore(feed.subscribe, feed.snapshot);
  return { ...state, refresh: feed.refresh, submit: feed.submit };
}
