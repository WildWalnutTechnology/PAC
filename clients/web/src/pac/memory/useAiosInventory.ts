import {
  CLI_TOOLS,
  HARNESS_CAPABILITIES,
  MEMORY_API,
  TOOLKIT,
  type McpServerInfo,
  type PacCliToolsReport,
  type PacHarnessPluginsReport,
  type SkillListReport,
} from "@t3tools/pac-contracts";

import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { useHarnessEntries } from "../settings/useHarnessEntries";
import { usePacResource } from "../usePacApi";

export type AiosInventory = ReturnType<typeof useAiosInventory>;

export function useAiosInventory() {
  const skills = usePacResource<SkillListReport>(MEMORY_API.skills, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const servers = usePacResource<{ servers: McpServerInfo[] }>(TOOLKIT.servers, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const cli = usePacResource<PacCliToolsReport>(CLI_TOOLS.list, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const plugins = usePacResource<PacHarnessPluginsReport>(HARNESS_CAPABILITIES.plugins);
  const mcp = useHarnessEntries("mcp");
  const skill = useHarnessEntries("skill");
  return {
    skills,
    servers,
    cli,
    plugins,
    harnessSkills: skill.entries,
    harnessServers: mcp.entries,
    harness: { mcp, skill },
  };
}
