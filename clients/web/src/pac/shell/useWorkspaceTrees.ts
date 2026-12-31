import { Option, Schema } from "effect";
import { useSyncExternalStore } from "react";
import { subscribeLocalStorageKey } from "~/hooks/useLocalStorage";
import { TreeLayout, initialLayout } from "../space/spaceTreeEdits";
import { pacProjectKey, type PacSidebarProject } from "./workspaceSidebar.logic";

export function workspaceTreeId(user: string, environment: string, project: string) {
  return JSON.stringify([user, environment, project]);
}
export function workspaceTreeKey(id: string) {
  return "pac:space-tree:" + id;
}
export function projectTreeKey(user: string, project: PacSidebarProject) {
  return workspaceTreeKey(workspaceTreeId(user, project.environmentId, project.id));
}

const decodeLayout = Schema.decodeUnknownOption(Schema.fromJsonString(TreeLayout));

// Subscribe before the sidebar paginates. This also covers collapsed cards and edits in other windows.
export function useWorkspaceTrees(user: string, projects: readonly PacSidebarProject[]) {
  const keys = projects.map(
    (project) => [pacProjectKey(project), projectTreeKey(user, project)] as const,
  );
  const subscribe = (notify: () => void) => {
    const stops = keys.map(([, key]) => subscribeLocalStorageKey(key, notify));
    return () => {
      for (const stop of stops) stop();
    };
  };
  const snapshot = () => {
    try {
      return JSON.stringify(keys.map(([, key]) => window.localStorage.getItem(key)));
    } catch {
      return "[]";
    }
  };
  const serialized = useSyncExternalStore(subscribe, snapshot, () => "[]");
  const values = JSON.parse(serialized) as (string | null)[];
  const layouts: Record<string, TreeLayout> = {};
  for (const [i, key] of keys.entries()) {
    const [project] = key;
    const raw = values[i];
    if (raw) layouts[project] = Option.getOrElse(decodeLayout(raw), () => initialLayout);
  }
  return layouts;
}
