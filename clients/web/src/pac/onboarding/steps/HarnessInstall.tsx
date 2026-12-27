import { AuthProvidersManageScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { Button } from "~/components/ui/button";
import { readEnvironmentScope } from "~/state/session";
import { InstallationProgress } from "../../harness/InstallationProgress";
import { useProviderInstallation } from "../../harness/useProviderInstallation";
import { PacPillButton } from "../PacBackdrop";
import type { HarnessRow } from "./harness.logic";

export function HarnessInstall({
  environmentId,
  row,
}: {
  readonly environmentId: EnvironmentId;
  readonly row: HarnessRow;
}) {
  const gt = useGT();
  const { name, provider } = row;
  const {
    query,
    installation,
    installActive,
    canCancel,
    waiting,
    pending,
    error,
    run,
    confirmed,
    recheck,
  } = useProviderInstallation(environmentId, provider.instanceId, provider);
  const phase = installation?.phase;
  const retry = phase === "failed" || phase === "cancelled";
  const request = (action: "start" | "cancel") => {
    if (readEnvironmentScope(environmentId, AuthProvidersManageScope)) void run(action);
  };
  const failure =
    query.error ??
    error ??
    (phase === "failed" ? installation?.message || gt`Install failed.` : null);
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-3 gap-y-1.5 text-xs">
      {query.error ? (
        <PacPillButton variant="outline" onClick={query.refresh}>
          <T>Retry setup status</T>
        </PacPillButton>
      ) : installActive ? (
        <>
          <div className="min-w-0 basis-full sm:flex-1">
            <InstallationProgress
              name={name}
              installation={installation}
              starting={pending === "start"}
              cancelling={pending === "cancel"}
              waiting={waiting}
            />
          </div>
          {/* The second click of a double-click on Install can land on Cancel. */}
          {canCancel && (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={!!pending}
              onClick={(event) => {
                if (event.detail < 2) request("cancel");
              }}
            >
              <T>Cancel installation</T>
            </Button>
          )}
        </>
      ) : confirmed ? (
        <>
          <span role="status">{gt`Installed.`}</span>
          <PacPillButton variant="outline" onClick={recheck}>{gt`Check again`}</PacPillButton>
        </>
      ) : !installation || row.state === "checking" ? (
        <span role="status">{gt`Checking…`}</span>
      ) : (
        <>
          {!failure && (
            <span role="status" className="text-pac-muted">
              {phase === "cancelled" ? gt`Cancelled` : gt`Not installed`}
            </span>
          )}
          <PacPillButton variant="outline" onClick={() => request("start")}>
            {retry ? gt`Retry installation` : gt`Install`}
            <span className="sr-only"> {name}</span>
          </PacPillButton>
        </>
      )}
      {failure && !pending && (
        <span role="alert" className="w-full text-end text-pac-warn-text [overflow-wrap:anywhere]">
          {failure}
        </span>
      )}
    </div>
  );
}
