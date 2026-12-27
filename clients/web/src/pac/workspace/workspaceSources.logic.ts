import {
  COMPUTER_LINK,
  type PacProjectDeviceConfig,
  type PacWorkspaceSource,
} from "@t3tools/pac-contracts";
import type { PacApi } from "../api";

export const sourceKey = (source: PacWorkspaceSource) =>
  JSON.stringify([
    source.deviceId ? "device" : "computer",
    source.deviceId ?? source.environmentId,
    source.path,
  ]);

export function toggleSource(list: PacWorkspaceSource[], item: PacWorkspaceSource) {
  const key = sourceKey(item);
  return list.some((entry) => sourceKey(entry) === key)
    ? list.filter((entry) => sourceKey(entry) !== key)
    : [...list, item];
}

export async function saveWorkspaceSources(
  api: PacApi,
  projectId: string,
  workspaceRoot: string,
  sources: PacWorkspaceSource[],
) {
  const url = COMPUTER_LINK.projectConfig.replace(":projectId", encodeURIComponent(projectId));
  const current = await api.get<PacProjectDeviceConfig | null>(url, { query: { workspaceRoot } });
  const saved = await api.put<PacProjectDeviceConfig>(url, {
    workspaceMode: "cloud-primary",
    targets: [],
    ...current,
    workspaceRoot,
    sources,
  });
  if (
    !Array.isArray(saved.sources) ||
    saved.sources.length !== sources.length ||
    saved.sources.some((entry, i) => sourceKey(entry) !== sourceKey(sources[i]!))
  )
    throw new Error("Workspace sources were not saved.");
}
