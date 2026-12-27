import type { ProviderInstallState } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";

import { formatFixed } from "~/lib/formatBytes";
import { isInstallRunning } from "~/onboarding/welcomeSetup.logic";
import { ProgressBar } from "../updates/UpdateProgress";

function progressLabel(
  gt: ReturnType<typeof useGT>,
  name: string,
  installation: ProviderInstallState | null,
) {
  if (installation?.phase === "extracting") return gt`Extracting ${{ name }}.`;
  if (installation?.phase === "verifying") return gt`Checking ${{ name }}.`;
  if (installation?.phase !== "downloading") return gt`Starting installation`;

  const { downloadedBytes, totalBytes } = installation;
  if (!downloadedBytes) return totalBytes ? gt`Starting download…` : gt`Installing…`;
  const downloaded = formatFixed(downloadedBytes / 1_000_000, 1);
  return totalBytes
    ? gt`Downloading ${{ downloaded }} MB of ${{ total: formatFixed(totalBytes / 1_000_000, 1) }} MB.`
    : gt`Downloading ${{ downloaded }} MB.`;
}

export function InstallationProgress({
  name,
  installation,
  starting,
  cancelling,
  waiting,
}: {
  readonly name: string;
  readonly installation: ProviderInstallState | null;
  readonly starting?: boolean;
  readonly cancelling?: boolean;
  readonly waiting?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  if (waiting) return <span role="status">{messages(msg("Waiting for installer"))}</span>;
  if (!starting && !cancelling && !isInstallRunning(installation)) return null;

  const percent =
    installation?.phase === "downloading" && installation.totalBytes
      ? Math.min(100, (installation.downloadedBytes / installation.totalBytes) * 100)
      : null;
  const status = cancelling ? gt`Cancelling installation` : progressLabel(gt, name, installation);

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5 text-xs tabular-nums">
      <div role="status" className="flex items-baseline justify-between gap-2 text-start">
        <span className="min-w-0 text-balance">{status}</span>
        {percent !== null && (
          <span className="shrink-0 font-mono text-muted-foreground">{Math.floor(percent)}%</span>
        )}
      </div>
      <ProgressBar
        label={installation?.phase === "downloading" ? gt`${{ name }} download` : status}
        percent={percent}
        className="h-1"
      />
    </div>
  );
}
