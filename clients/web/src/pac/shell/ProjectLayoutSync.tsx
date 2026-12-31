import type { EnvironmentId } from "@t3tools/contracts";
import { isProjectLayoutSnapshot, type ProjectLayout } from "@t3tools/pac-contracts";
import { useEffect } from "react";
import {
  getLocalStorageItem,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";
import { isPacApiError, type PacApi } from "../api";
import { usePacApiFor, pacApiFor } from "../usePacApi";
import { openProjectLayout } from "./projectLayoutStorage";
import { readPacAccount } from "./accountBridge";
import { layoutStorageKeys, syncWorkspaceLayout } from "./workspaceLayoutSync";
import {
  applyLayout,
  Categories,
  ProjectOrder,
  layoutForComputer,
  reconcileLayout,
  sameLayout,
} from "./projectLayout.logic";

function content({ groups, order }: ProjectLayout): ProjectLayout {
  return { groups, order };
}

// Opening the phone index can happen after the desktop publishes its first
// groups, while this connection is still waiting for its next periodic read.
const opened = (host: string) => "pac:project-layout:open:" + host;
export function useRefreshProjectLayout(host: string | undefined) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notify the existing computer lease when its project list mounts.
  useEffect(() => {
    if (host) window.dispatchEvent(new Event(opened(host)));
  }, [host]);
}

export function syncLayout(
  api: Pick<PacApi, "get" | "put" | "post" | "request">,
  host: string,
  account: string,
  current: () => boolean,
) {
  const groupsKey = "pac:work-categories:" + account;
  const orderKey = "pac:work-order:" + account;
  const legacyKey = "pac:project-order:" + account;
  const scope = JSON.stringify([account, host]);
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let changed = false;
  let applying = false;
  let retryWorkspaceAt = 0;
  const active = () => !signal.aborted && current();
  function local() {
    const groups = getLocalStorageItem(groupsKey, Categories) ?? [];
    const order = [
      ...new Set([
        ...(getLocalStorageItem(orderKey, ProjectOrder) ?? []),
        ...(getLocalStorageItem(legacyKey, ProjectOrder) ?? []),
      ]),
    ];
    return { groups, order, layout: layoutForComputer(host, groups, order) };
  }
  function schedule(delay: number) {
    if (!active()) return;
    clearTimeout(timer);
    timer = setTimeout(() => void refresh(), delay);
  }
  function edited() {
    if (applying) return;
    if (running) changed = true;
    else schedule(350);
  }
  async function refresh() {
    if (!active() || running) return;
    running = true;
    changed = false;
    let delay = 60000;
    try {
      if (Date.now() >= retryWorkspaceAt) {
        const result = await syncWorkspaceLayout(api, account, host, { signal, active });
        if (!active()) return;
        if (result !== "unsupported") {
          delay = 20000;
          return;
        }
        // Keep existing ACO installations usable, and detect an in-place upgrade.
        retryWorkspaceAt = Date.now() + 300000;
      }
      const remote = await openProjectLayout(api, account, signal, active);
      let snapshot = remote.snapshot;
      const baselineKey =
        (remote.storage === "file" ? "pac:project-layout:file:v1:" : "pac:project-layout:v1:") +
        scope;
      if (!active() || !isProjectLayoutSnapshot(snapshot)) return;
      let saved: unknown;
      try {
        saved = JSON.parse(localStorage.getItem(baselineKey) ?? "null");
      } catch {
        // An unreadable sync cursor must not prevent a first-time merge.
        saved = null;
      }
      const base =
        isProjectLayoutSnapshot(saved) && saved.revision <= snapshot.revision
          ? content(saved)
          : null;
      const source = local().layout;
      const proposed = reconcileLayout(base, source, content(snapshot));
      if (!sameLayout(proposed, content(snapshot))) {
        snapshot = await remote.save(proposed);
        if (!active() || !isProjectLayoutSnapshot(snapshot)) return;
      }
      // Local edits (including a move during the POST) win for those projects
      // only. The next pass publishes them against the accepted revision.
      const now = local();
      const result = reconcileLayout(source, now.layout, content(snapshot));
      if (!sameLayout(now.layout, result)) {
        applying = true;
        const next = applyLayout(host, now.groups, now.order, result);
        if (!sameLayout(next.groups, now.groups))
          writeLocalStorageValue(groupsKey, next.groups, [], Categories);
        if (!sameLayout(next.order, now.order))
          writeLocalStorageValue(orderKey, next.order, [], ProjectOrder);
        if (!sameLayout(local().layout, result)) return;
      }
      if (!sameLayout(saved, snapshot)) localStorage.setItem(baselineKey, JSON.stringify(snapshot));
    } catch (error) {
      // Keep the last local view offline. Old ACO versions may not provide this endpoint.
      if (isPacApiError(error))
        delay = error.status === 409 ? 500 : error.status === 404 ? 300000 : 60000;
    } finally {
      applying = false;
      running = false;
      if (changed || document.visibilityState === "visible") schedule(changed ? 350 : delay);
    }
  }
  const wake = () => {
    if (document.visibilityState === "visible" && !running) schedule(100);
  };
  const subscriptions = [...layoutStorageKeys(account), legacyKey].map((key) =>
    subscribeLocalStorageKey(key, edited),
  );
  window.addEventListener(opened(host), wake, { signal });
  window.addEventListener("online", wake, { signal });
  window.addEventListener("focus", wake, { signal });
  document.addEventListener("visibilitychange", wake, { signal });
  void refresh();
  return () => {
    controller.abort();
    clearTimeout(timer);
    subscriptions.forEach((stop) => stop());
  };
}

// One synchronizer per connected, owned ACO. Only the main PAC window mounts it.
export function ProjectLayoutSync({ host, account }: { host: EnvironmentId; account: string }) {
  const api = usePacApiFor(host);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind the account's local preferences to this exact authenticated computer lease.
  useEffect(() => {
    if (api)
      return syncLayout(
        api,
        host,
        account,
        () => pacApiFor(host) === api && readPacAccount()?.id === account,
      );
  }, [host, api, account]);
  return null;
}
