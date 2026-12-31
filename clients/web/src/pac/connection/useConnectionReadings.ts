import { useGT } from "gt-react";
import { useNowSecond } from "~/hooks/useNowSecond";
import type { ComputerRecoveryParts } from "./ComputerRecovery";
import { computerPowerLabel } from "./ComputerStatusCard";
import { ago, STALE_READING_MS, usage } from "./disconnectDiagnosis.logic";

/** A missing, stale or stopped computer must never display a live percentage. */
export function useConnectionReadings(recovery: ComputerRecoveryParts | null) {
  const gt = useGT();
  const now = useNowSecond();
  const status = recovery?.status;
  const monitor = status?.monitor;
  const sample = monitor?.metricsAt;
  const recent = sample != null && Math.abs(now - sample) <= STALE_READING_MS;
  const metrics =
    recent && monitor?.state === "ok" && status?.power !== "stopped" ? monitor.metrics : null;
  const heartbeat = ago(monitor?.lastSeen ?? null, now);
  const power = status?.providerReachable ? status.power : "unknown";
  const heartbeatOnline =
    power === "unknown" &&
    monitor?.state === "ok" &&
    monitor.lastSeen != null &&
    Math.abs(now - monitor.lastSeen) <= STALE_READING_MS;
  const meters = [
    {
      kind: "cpu",
      label: gt`CPU`,
      value:
        metrics?.cpuPercent == null
          ? undefined
          : Math.min(100, Math.max(0, Math.round(metrics.cpuPercent))),
    },
    {
      kind: "memory",
      label: gt`Memory`,
      value: usage(metrics?.memUsedBytes ?? null, metrics?.memTotalBytes ?? null)?.percent,
    },
    {
      kind: "disk",
      label: gt`Storage`,
      value: usage(metrics?.diskUsedBytes ?? null, metrics?.diskTotalBytes ?? null)?.percent,
    },
  ];
  const powerLabel =
    !recovery || recovery.statusUnavailable
      ? gt`Unavailable`
      : heartbeatOnline
        ? gt({ context: "cloud computer status" })`Online`
        : status
          ? computerPowerLabel(gt, power)
          : gt`Checking status…`;
  return {
    meters,
    metrics,
    recent,
    sample,
    heartbeat,
    power: heartbeatOnline ? "online" : power,
    powerLabel,
  };
}
