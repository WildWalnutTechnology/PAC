import type { EnvironmentId } from "@t3tools/contracts";
import type { PacComputer } from "@t3tools/pac-bridge";
import { useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import { useState } from "react";

import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useEnvironments } from "~/state/environments";
import { savedPacEnvironments } from "../account/PacAccountHost";
import { pacBridge, usePacSnapshot } from "../account/pacAccountStore";
import { useComputerRecovery } from "../connection/ComputerRecovery";
import { usePacConnection } from "../connection/computerActions";
import { canConnectUnasked } from "../connection/computerSync.logic";
import { bridgeComputerFor } from "../settings/data.logic";
import { PillButton } from "../settings/ui";

interface CloudTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function CloudComputerActions(props: CloudTarget) {
  const bridge = pacBridge();
  const snapshot = usePacSnapshot();
  if (
    !bridge?.getComputerStatus ||
    (!bridge.computerPower && !bridge.openComputerTerminal) ||
    snapshot?.account.status !== "signed-in" ||
    !snapshot.account.user?.email ||
    !snapshot.computersLoaded ||
    snapshot.computersError
  )
    return null;
  return (
    <RegisteredActions
      key={JSON.stringify([snapshot.account.user.email, props.environmentId])}
      {...props}
      computers={snapshot.computers}
    />
  );
}

function RegisteredActions(props: CloudTarget & { readonly computers: readonly PacComputer[] }) {
  const { environments, isReady } = useEnvironments("all");
  const acknowledged = usePacConnection((state) => state.acknowledged);
  const environment = environments.find((entry) => entry.environmentId === props.environmentId);
  if (
    !isReady ||
    environment?.entry.target._tag !== "SshConnectionTarget" ||
    environment.connection.phase !== "connected"
  )
    return null;
  const saved = savedPacEnvironments(environments);
  const computer = bridgeComputerFor(props.environmentId, saved, props.computers);
  // A display name is not a binding. Reject stale aliases and ambiguous registrations in both directions.
  if (
    !computer ||
    computer.target.alias !== "pac-" + computer.id ||
    saved.filter((item) => item.alias === computer.target.alias).length !== 1 ||
    props.computers.filter(
      (item) => item.id === computer.id || item.target.alias === computer.target.alias,
    ).length !== 1 ||
    !canConnectUnasked(computer, acknowledged)
  )
    return null;
  return <CloudActionButton key={computer.id} computer={computer} label={props.label} />;
}

function CloudActionButton(props: { readonly computer: PacComputer; readonly label: string }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const label = gt`Remote actions for ${{ device: props.label }}`;
  return (
    <>
      <PillButton
        tone="ghost"
        className="size-8 min-h-8 shrink-0 px-0 pointer-coarse:size-11"
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <EllipsisIcon />
      </PillButton>
      {open && <CloudActionDialog computer={props.computer} close={() => setOpen(false)} />}
    </>
  );
}

function CloudActionDialog({
  computer,
  close,
}: {
  readonly computer: PacComputer;
  readonly close: () => void;
}) {
  const gt = useGT();
  const label = gt`Cloud computer` + " · " + computer.label;
  const actions = useComputerRecovery({
    computerId: computer.id,
    connectionState: computer.connectionState,
    label: label + " · " + computer.id,
    remoteControl: { mode: computer.connectionMode },
    retry: undefined,
  });
  if (!actions) return null;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{label}</DialogTitle>
          <DialogDescription className="wrap-anywhere">{computer.id}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex min-w-0 flex-col gap-3">
            {actions.details}
            {actions.tools}
          </div>
        </DialogPanel>
        {actions.confirmation}
      </DialogPopup>
    </Dialog>
  );
}
