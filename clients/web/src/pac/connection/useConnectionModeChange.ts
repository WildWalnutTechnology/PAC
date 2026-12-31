import { useGT } from "gt-react";
import { useState } from "react";

import { mainProcessErrorText, type PacConnectionChoice } from "./computerSync.logic";

/** The iOS host can connect directly. This policy also applies to the user's other devices. */
export function useRelayDeviceNotice() {
  const gt = useGT();
  return typeof window !== "undefined" && window.desktopBridge?.getClientPlatform?.() === "ios"
    ? gt`In Auto, attempting a direct connection may reveal your public IP to this cloud computer. PAC Channel disables direct connections on all devices.`
    : null;
}

type Change = { readonly from: PacConnectionChoice; readonly to: PacConnectionChoice } & (
  | { readonly phase: "confirming" | "submitting" }
  | { readonly phase: "failed"; readonly message: string }
);

/** The settings dialog and the account menu require the same consent before leaving PAC Channel. */
export function useConnectionModeChange(
  mode: PacConnectionChoice | "switching" | null,
  onSetMode: ((next: PacConnectionChoice) => Promise<void>) | null,
) {
  const gt = useGT();
  const deviceNotice = useRelayDeviceNotice();
  const [change, setChange] = useState<Change | null>(null);
  // A policy change from another device invalidates the open confirmation and any old error.
  if (change && (mode !== change.from || !onSetMode)) setChange(null);
  const submitting = change?.phase === "submitting";
  const submit = async (next: PacConnectionChoice) => {
    if (!onSetMode || !mode || mode === "switching" || mode === next || submitting) return;
    const request = { from: mode, to: next, phase: "submitting" } as const;
    setChange(request);
    let failure: Change | null = null;
    try {
      await onSetMode(next);
    } catch (cause) {
      failure = {
        from: mode,
        to: next,
        phase: "failed",
        message:
          mainProcessErrorText(cause) ?? gt`Could not change the connection. It stays as it was.`,
      };
    }
    setChange((current) => (current === request ? failure : current));
  };
  const choose = (next: PacConnectionChoice) => {
    if (submitting || change?.phase === "confirming") return;
    if (mode === "gateway" && next !== "gateway")
      setChange({ from: mode, to: next, phase: "confirming" });
    else void submit(next);
  };
  const toDirectOnly = change?.to === "direct-only";
  return {
    deviceNotice,
    confirmTitle: toDirectOnly ? gt`Switch to Direct?` : gt`Switch to Auto?`,
    confirmLabel: toDirectOnly ? gt`Use Direct` : gt`Use Auto`,
    confirmWarning:
      deviceNotice ??
      (toDirectOnly
        ? gt`A direct connection can reveal your public IP to the cloud computer.`
        : gt`Trying a direct connection can reveal your public IP to the cloud computer, even if the connection ends up using PAC Channel.`),
    submitting,
    confirming: mode === "gateway" && (change?.phase === "confirming" || submitting),
    error: change?.phase === "failed" ? change.message : null,
    onChange: onSetMode ? choose : null,
    confirm: () => {
      if (change?.phase === "confirming") void submit(change.to);
    },
    cancel: () => {
      if (!submitting) setChange(null);
    },
  };
}
