import {
  HARNESS_CAPABILITIES,
  MEMORY_API,
  TOOLKIT,
  type McpServerInfo,
  type PacCapability,
  type PacCapabilityCatalog,
  type PacHarnessMcpReport,
  type PacHarnessSkillsReport,
  type SkillListReport,
} from "@t3tools/pac-contracts";

import { PAC_NAVIGATION_REUSE_MS, usePacCachedRead, type CachedReadInput } from "../cache/pacCache";

/** Stay on the thread's computer, including when a different computer is selected in Settings. */
export function useSlashCatalog(
  input: Pick<CachedReadInput, "api" | "scope"> & { active: boolean },
) {
  const options = {
    api: input.api,
    scope: input.scope,
    reuseMs: PAC_NAVIGATION_REUSE_MS,
    persist: false,
  };
  const catalog = usePacCachedRead<PacCapabilityCatalog>({
    ...options,
    path: input.active ? HARNESS_CAPABILITIES.catalog : null,
  });
  // Older ACOs have the same per-kind lists the Skills and Connectors settings use.
  const legacy = catalog.error?.status === 404;
  const skills = usePacCachedRead<SkillListReport>({
    ...options,
    path: legacy ? MEMORY_API.skills : null,
  });
  const servers = usePacCachedRead<{ servers: McpServerInfo[] }>({
    ...options,
    path: legacy ? TOOLKIT.servers : null,
  });
  const harnessSkills = usePacCachedRead<PacHarnessSkillsReport>({
    ...options,
    path: legacy ? HARNESS_CAPABILITIES.skills : null,
  });
  const harnessServers = usePacCachedRead<PacHarnessMcpReport>({
    ...options,
    path: legacy ? HARNESS_CAPABILITIES.mcpServers : null,
  });
  if (!legacy) return { capabilities: catalog.data?.capabilities ?? [], loading: catalog.loading };

  const capabilities: PacCapability[] = [];
  for (const { name, description, shared, enabled } of skills.data?.skills ?? []) {
    capabilities.push({
      name,
      kind: "skill",
      key: `${shared ? "shared" : "user"}:${name}`,
      managedBy: "aco",
      enabled: enabled !== false,
      ...(description ? { description } : {}),
    });
  }
  for (const { name, disabled } of servers.data?.servers ?? []) {
    capabilities.push({
      name,
      kind: "mcp",
      key: `aco:${name}`,
      managedBy: "aco",
      enabled: !disabled,
    });
  }
  for (const { name, description, origins } of harnessSkills.data?.skills ?? []) {
    capabilities.push({
      name,
      kind: "skill",
      key: `harness:${name}`,
      managedBy: "harness",
      origins,
      enabled: true,
      ...(description ? { description } : {}),
    });
  }
  for (const { name, origins } of harnessServers.data?.servers ?? []) {
    capabilities.push({
      name,
      kind: "mcp",
      key: `harness:${name}`,
      managedBy: "harness",
      origins,
      enabled: true,
    });
  }
  return {
    capabilities,
    loading: skills.loading || servers.loading || harnessSkills.loading || harnessServers.loading,
  };
}
