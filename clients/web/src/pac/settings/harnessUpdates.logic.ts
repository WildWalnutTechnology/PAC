import {
  type EnvironmentId,
  type ProviderDriverKind,
  type ServerProvider,
  type ServerSettings,
  isManagedDriverAllowed,
  type ManagedPolicySummary,
} from "@t3tools/contracts";
import {
  canOneClickUpdateProviderCandidate,
  collectProviderUpdateCandidates,
  isProviderUpdateActive,
  isProviderUpdateCandidate,
} from "~/components/ProviderUpdateLaunchNotification.logic";

import { isPacliProvider } from "../pacli.logic";
import { harnessState } from "./data.logic";

export type HarnessUpdateStatus =
  | "checking"
  | "running"
  | "queued"
  | "ready"
  | "manual"
  | "blocked"
  | "failed"
  | "restart"
  | "current"
  | "unknown"
  | "not-installed";

export interface HarnessUpdateRow {
  readonly provider: ServerProvider;
  readonly status: HarnessUpdateStatus;
  readonly canUpdate: boolean;
  readonly message: string | null;
  readonly shared: boolean;
  readonly binaryPath: string;
}

function updateStatus(provider: ServerProvider, automatic: boolean): HarnessUpdateStatus {
  const update = provider.updateState?.status;
  if (update === "running" || update === "queued") return update;
  if (harnessState(provider) === "checking") return "checking";
  if (provider.availability === "unavailable") return "unknown";
  if (!provider.installed) return "not-installed";
  if (
    update === "succeeded" &&
    provider.installedVersion &&
    provider.version &&
    provider.installedVersion !== provider.version
  )
    return "restart";
  const compatibility = provider.compatibilityAdvisory?.latestVersionStatus;
  if (compatibility === "broken" || compatibility === "unsupported") return "blocked";
  if (provider.versionAdvisory?.status === "current") return "current";
  if (update === "failed" || update === "unchanged") return "failed";
  if (automatic) return "ready";
  return isProviderUpdateCandidate(provider) ? "manual" : "unknown";
}

// Only pass providers from the selected computer. Accounts sharing one executable must not
// enqueue duplicate updates. Different installation commands require per-instance review.
function executablePath(provider: ServerProvider, instances?: ServerSettings["providerInstances"]) {
  const config = instances?.[provider.instanceId]?.config;
  return config &&
    typeof config === "object" &&
    "binaryPath" in config &&
    typeof config.binaryPath === "string"
    ? config.binaryPath.trim()
    : "";
}

export function harnessUpdateRows(
  providers: readonly ServerProvider[],
  instances?: ServerSettings["providerInstances"],
): HarnessUpdateRow[] {
  // Pacli ships inside ACO and updates with it: no row, and no Pi update offered for it.
  const enabled = providers.filter(
    (provider) =>
      provider.enabled &&
      provider.status !== "disabled" &&
      !isPacliProvider({ ...provider, driverKind: provider.driver }),
  );
  const candidates = new Map(
    collectProviderUpdateCandidates(enabled.filter((provider) => provider.installed)).map(
      (item) => [item.driver, item],
    ),
  );
  const grouped = new Map<ProviderDriverKind, ServerProvider[]>();
  for (const provider of enabled) {
    const group = grouped.get(provider.driver) ?? [];
    group.push(provider);
    grouped.set(provider.driver, group);
  }
  const rows: HarnessUpdateRow[] = [];
  for (const [driver, group] of grouped) {
    const candidate = candidates.get(driver);
    const active = group.find(isProviderUpdateActive);
    const ready = group.filter(
      (provider) => provider.installed && isProviderUpdateCandidate(provider),
    );
    const paths = group.map((provider) => executablePath(provider, instances));
    const distinct = new Set(paths).size > 1;
    // Equal versions alone are not evidence of one install. Only fold idle rows with a
    // matching absolute executable and agreement on the complete version information.
    const samePath =
      !distinct &&
      (driver === "codex" || driver === "claudeAgent") &&
      /^(?:\/|[a-z]:[\\/])/i.test(paths[0] ?? "");
    const canUpdate =
      !distinct &&
      !!candidate?.installed &&
      !active &&
      ready.every((provider) => provider.availability !== "unavailable") &&
      canOneClickUpdateProviderCandidate(candidate, ready) &&
      ready.every(
        (provider) =>
          provider.versionAdvisory?.latestVersion === candidate.versionAdvisory.latestVersion &&
          provider.versionAdvisory?.currentVersion === candidate.versionAdvisory.currentVersion,
      );
    // An update may be mirrored to every account on an installation. Never hide a
    // separate installation, a blocked release or an account that needs attention.
    const idle =
      samePath &&
      group.every(
        (provider) =>
          provider.availability !== "unavailable" &&
          !!provider.version &&
          (updateStatus(provider, false) === "unknown" ||
            updateStatus(provider, false) === "current"),
      );
    const primary = active ?? candidate ?? (idle ? group[0] : undefined);
    const shared =
      group.length > 1 &&
      !!primary &&
      !distinct &&
      (canUpdate || !!active || idle) &&
      group.every(
        (provider) =>
          provider.installed &&
          updateStatus(provider, canUpdate && isProviderUpdateCandidate(provider)) ===
            updateStatus(primary, canUpdate) &&
          provider.versionAdvisory?.updateCommand === primary.versionAdvisory?.updateCommand &&
          provider.versionAdvisory?.latestVersion === primary.versionAdvisory?.latestVersion &&
          provider.version === primary.version &&
          provider.installedVersion === primary.installedVersion,
      );
    for (const provider of shared ? [primary] : group) {
      const automatic =
        canUpdate && (shared || ready.length === 1) && isProviderUpdateCandidate(provider);
      const status = updateStatus(provider, automatic);
      const message =
        status === "blocked"
          ? provider.compatibilityAdvisory?.message
          : status === "restart" || status === "failed"
            ? provider.updateState?.message
            : null;
      rows.push({
        provider,
        status,
        shared,
        binaryPath: executablePath(provider, instances),
        canUpdate: automatic && (status === "ready" || status === "failed"),
        message: message ?? null,
      });
    }
  }
  return rows;
}

export function hasHarnessUpdate(row: HarnessUpdateRow): boolean {
  return row.status === "ready" || row.status === "failed" || row.status === "manual";
}

export function showHarnessUpdate(row: HarnessUpdateRow): boolean {
  return (
    hasHarnessUpdate(row) ||
    row.status === "queued" ||
    row.status === "running" ||
    row.status === "restart"
  );
}

// Recheck the selected environment's live state before dispatching a request from a rendered row.
export function harnessUpdateRequest(
  environmentId: EnvironmentId,
  shown: ServerProvider,
  current: readonly ServerProvider[],
  policy: ManagedPolicySummary | undefined,
  instances?: ServerSettings["providerInstances"],
  expectedBinary = "",
) {
  if (executablePath(shown, instances) !== expectedBinary) return null;
  if (!isManagedDriverAllowed(policy, shown.driver) || !isProviderUpdateCandidate(shown))
    return null;
  const sameTarget = harnessUpdateRows(current, instances).some(
    ({ canUpdate, provider }) =>
      canUpdate &&
      provider.instanceId === shown.instanceId &&
      provider.driver === shown.driver &&
      provider.installedVersion === shown.installedVersion &&
      provider.version === shown.version &&
      provider.versionAdvisory?.latestVersion === shown.versionAdvisory.latestVersion &&
      provider.versionAdvisory.currentVersion === shown.versionAdvisory.currentVersion &&
      provider.versionAdvisory.updateCommand === shown.versionAdvisory.updateCommand,
  );
  return sameTarget
    ? { environmentId, input: { provider: shown.driver, instanceId: shown.instanceId } }
    : null;
}
