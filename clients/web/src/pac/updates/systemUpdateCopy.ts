import type { PacRuntimeUpdateError } from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

export function systemUpdateFailureText(
  error: PacRuntimeUpdateError,
  target: string,
  resolve: MessageResolver = m,
): string {
  switch (error) {
    case "not_published":
      return resolve(
        msg`ACO ${{ version: target }} is not available for download yet. Try again later.`,
      );
    case "rollout_paused":
      return resolve(msg`The rollout of ACO ${{ version: target }} is paused. Check again later.`);
    case "retry_later":
      return resolve(
        msg`ACO ${{ version: target }} failed to start last time. Try again in a few hours.`,
      );
    case "control_unavailable":
      return resolve(msg("The cloud computer could not check for updates. Try again later."));
    case "disk_full":
      return resolve(msg("Free up disk space on the cloud computer, then try again."));
    case "download_failed":
      return resolve(
        msg`The cloud computer could not download ACO ${{ version: target }}. Try again later.`,
      );
    case "verification_failed":
      return resolve(
        msg`ACO ${{ version: target }} failed verification. The installation stopped.`,
      );
    case "preparation_failed":
      return resolve(
        msg`The cloud computer could not prepare for ACO ${{ version: target }}. Try again later.`,
      );
    case "start_failed":
      return resolve(
        msg`ACO ${{ version: target }} did not start. The previous version is running again.`,
      );
    case "rollback_failed":
      return resolve(
        msg`ACO ${{ version: target }} did not start. The previous version could not be restored. Contact support.`,
      );
    case "install_failed":
      return resolve(
        msg`The cloud computer could not install ACO ${{ version: target }}. Try again later.`,
      );
  }
}

export function systemUpdateReconnectText(resolve: MessageResolver = m): string {
  return resolve(msg("Reconnecting to the cloud computer… Showing the last reported progress."));
}

export function systemUpdateTimeoutText(resolve: MessageResolver = m): string {
  return resolve(msg("Could not confirm the update yet. Check again later."));
}

export function systemUpdateConfirmedText(resolve: MessageResolver = m): string {
  return resolve(msg("ACO finished updating. Reconnecting to the cloud computer…"));
}

export function systemUpdatePendingText(resolve: MessageResolver = m): string {
  return resolve(msg("Update not yet confirmed"));
}
