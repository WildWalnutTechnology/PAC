import type { PacUpdates } from "./updates.logic";

const memory = new Map<string, string>();

// Store one version per component, so installing one of several updates doesn't
// announce the remaining ones again. Never mark a suppressed notice as shown.
export function announceUpdates(
  computer: string,
  updates: Pick<PacUpdates, "system" | "apps">,
  send: (names: string[]) => boolean,
) {
  const offers = [
    ...(updates.system ? [{ id: "aco", title: "ACO", to: updates.system.to }] : []),
    ...updates.apps,
  ];
  const pending = offers.filter(({ id, to }) => {
    const key = "pac:update:" + JSON.stringify([computer, id]);
    try {
      return (window.localStorage.getItem(key) ?? memory.get(key)) !== to;
    } catch {
      return memory.get(key) !== to;
    }
  });
  if (!pending.length || !send(pending.map(({ title, to }) => title + " " + to))) return;
  for (const { id, to } of pending) {
    const key = "pac:update:" + JSON.stringify([computer, id]);
    memory.set(key, to);
    try {
      window.localStorage.setItem(key, to);
    } catch {
      // Keep deduplication for this session when storage is disabled.
    }
  }
}
