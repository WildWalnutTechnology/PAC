/**
 * 用户自己加的能力, read from the one capability catalog (GET /pac/harness-capabilities/catalog).
 * A computer whose ACO predates the catalog answers 404 there; its two per-kind lists are read
 * instead, so the settings pages show the same rows either way.
 */
import {
  HARNESS_CAPABILITIES,
  type PacCapabilityCatalog,
  type PacHarnessMcpReport,
  type PacHarnessSkillsReport,
} from "@t3tools/pac-contracts";

import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { isPacApiError } from "../api";
import { usePacResource } from "../usePacApi";
import {
  harnessEntriesOf,
  legacyHarnessEntries,
  type HarnessEntry,
} from "./harnessCapabilities.logic";

export function useHarnessEntries(kind: "mcp" | "skill"): {
  readonly entries: HarnessEntry[] | undefined;
  readonly error: unknown;
  readonly reload: () => void;
} {
  const catalog = usePacResource<PacCapabilityCatalog>(HARNESS_CAPABILITIES.catalog, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const older = isPacApiError(catalog.error) && catalog.error.status === 404;
  const servers = usePacResource<PacHarnessMcpReport>(
    older && kind === "mcp" ? HARNESS_CAPABILITIES.mcpServers : null,
    { reuseMs: PAC_NAVIGATION_REUSE_MS },
  );
  const skills = usePacResource<PacHarnessSkillsReport>(
    older && kind === "skill" ? HARNESS_CAPABILITIES.skills : null,
    { reuseMs: PAC_NAVIGATION_REUSE_MS },
  );
  if (!older)
    return {
      entries: harnessEntriesOf(catalog.data, kind),
      error: catalog.error,
      reload: catalog.reload,
    };
  return kind === "mcp"
    ? {
        entries: legacyHarnessEntries(servers.data?.servers),
        error: servers.error,
        reload: servers.reload,
      }
    : {
        entries: legacyHarnessEntries(skills.data?.skills),
        error: skills.error,
        reload: skills.reload,
      };
}
