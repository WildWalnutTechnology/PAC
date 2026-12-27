import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { tickTextContent } from "~/lib/tickTextContent";

export function PacRetryCountdown({
  retryAt,
  environmentId,
}: {
  retryAt: number;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  return (
    <span
      className="shrink-0 text-xs tabular-nums text-pac-warn-text"
      ref={tickTextContent((now) => {
        const seconds = Math.ceil((retryAt - toServerClock(environmentId, now)) / 1000);
        return seconds > 0 ? gt`retrying in ${{ seconds }}s` : gt`retrying`;
      }, true)}
    />
  );
}
