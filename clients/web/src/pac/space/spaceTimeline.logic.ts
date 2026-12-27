import { fileKind } from "../files/files.logic";
import type { SpaceEvent, SpaceOverview } from "./spaceOverview.types";

export function outputKind(event: SpaceEvent) {
  return event.output && fileKind({ name: event.output.path, type: "file" });
}

/** Keep the full graph for search and the inspector, but don't turn a single
 * delivery into a session update, several checkpoints and a file notification. */
export function projectTimeline(overview: SpaceOverview, selectedId: string | null) {
  const sessions = new Set(overview.nodes.filter((n) => n.sessionRootId).map((n) => n.id));
  const roots = new Set(overview.nodes.filter((n) => n.sessionRootId === n.id).map((n) => n.id));
  const covered = new Set<string>();
  const delivered = new Set<string>();
  const registered = new Map<string, string>();
  const synced = new Set<string>();
  const rows: SpaceEvent[] = [];
  for (const event of overview.events) {
    if (selectedId && !event.nodeIds.includes(selectedId)) continue;
    if (
      event.id.startsWith("checkpoint:") ||
      (event.id.startsWith("issue:") && event.id.endsWith(":state"))
    )
      continue;
    if (event.id.startsWith("session:") && !selectedId) {
      if (!roots.has(event.id)) continue;
      // Provider failure notices can be persisted as assistant messages.
      // Keep them accessible in the session, out of the project highlights.
      if (/^⚠\uFE0F?\s*[A-Z][A-Z_0-9]+\s*\(code \d+\):/u.test(event.body ?? "")) continue;
    }
    if (event.id.startsWith("sync:")) {
      for (const id of event.nodeIds) if (id.startsWith("git:")) synced.add(id);
    }
    if (event.output?.versionId) {
      const { path, versionId } = event.output;
      // A file can return to an earlier version. Only collapse adjacent repeats.
      if (registered.get(path) === versionId) continue;
      registered.set(path, versionId);
    } else if (event.output) registered.delete(event.output.path);
    if (!event.id.startsWith("session:")) {
      const key = turnKey(event);
      if (key) delivered.add(key);
      for (const id of event.nodeIds) {
        if (sessions.has(id)) covered.add(id + new Date(event.date).toDateString());
      }
    }
    rows.push(event);
  }
  return rows.filter(
    (event) =>
      !synced.has(event.id) &&
      !(
        sessions.has(event.id) &&
        (event.runId
          ? delivered.has(turnKey(event)!)
          : covered.has(event.id + new Date(event.date).toDateString()))
      ),
  );
}

// A session may span many unrelated decisions. A fork also carries its
// parent's node ID, so only its own session can identify the source.
export function turnKey(event: SpaceEvent) {
  const session = event.nodeIds.find((id) => id.startsWith("session:"));
  const run = event.runId ?? event.output?.source?.runId;
  return session && run ? JSON.stringify([session, run]) : undefined;
}

/** Choose the newest result of each file or captured conversation at this point.
 * This is a read-only view of retained records, never a checkout or a file restore. */
export function boardAt(events: readonly SpaceEvent[], at: number | null) {
  const seen = new Set<string>();
  const rows: SpaceEvent[] = [];
  for (const event of events) {
    if (at !== null && Date.parse(event.date) > at) continue;
    const key = event.output
      ? "file:" + event.output.path
      : event.screenshot
        ? "screen:" + event.screenshot.threadId
        : event.id;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(event);
  }
  // In the present, keep actual deliverables above context. In a rewind the selected
  // event comes first so moving one stop always has a visible result.
  const rank = (event: SpaceEvent) => (event.output || event.screenshot ? 0 : 1);
  return at === null ? rows.sort((a, b) => rank(a) - rank(b)) : rows;
}

export function previewable(event: SpaceEvent, historical: boolean) {
  const file = event.output;
  return Boolean(file && (file.versionId || (!historical && file.exists !== false)));
}
