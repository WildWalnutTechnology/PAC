import type { PacConnectionMode } from "@t3tools/pac-bridge";
import { useGT } from "gt-react";
import { useState } from "react";

import { mainProcessErrorText } from "./computerSync.logic";

/** The iOS host can connect directly. This policy also applies to the user's other devices. */
export function useRelayDeviceNotice() {
  const gt = useGT();
  return typeof window !== "undefined" && window.desktopBridge?.getClientPlatform?.() === "ios"
    ? gt`In Auto, attempting a direct connection may reveal your public IP to this cloud computer. Relay only disables direct connections on all devices.`
    : null;
}

type Change =
  | {
      readonly from: PacConnectionMode;
      readonly phase: "confirming" | "submitting";
    }
  | {
      readonly from: PacConnectionMode;
      readonly phase: "failed";
      readonly message: string;
    };

/** The settings dialog and the account menu require the same consent before enabling Auto. */
export function useConnectionModeChange(
  mode: PacConnectionMode | "switching" | null,
  onSetMode: ((next: PacConnectionMode) => Promise<void>) | null,
) {
  const gt = useGT();
  const deviceNotice = useRelayDeviceNotice();
  const [change, setChange] = useState<Change | null>(null);
  // A policy change from another device invalidates the open confirmation and any old error.
  if (change && (mode !== change.from || !onSetMode)) setChange(null);
  const submitting = change?.phase === "submitting";
  const submit = async (next: PacConnectionMode) => {
    if (!onSetMode || !mode || mode === "switching" || mode === next || submitting) return;
    const request = { from: mode, phase: "submitting" } as const;
    setChange(request);
    let failure: Change | null = null;
    try {
      await onSetMode(next);
    } catch (cause) {
      failure = {
        from: mode,
        phase: "failed",
        message:
          mainProcessErrorText(cause) ?? gt`Could not change the connection. It stays as it was.`,
      };
    }
    setChange((current) => (current === request ? failure : current));
  };
  const choose = (next: PacConnectionMode) => {
    if (submitting || change?.phase === "confirming") return;
    if (next === "gateway") void submit(next);
    else if (mode === "gateway") setChange({ from: mode, phase: "confirming" });
  };
  return {
    deviceNotice,
    autoWarning:
      deviceNotice ??
      gt`Trying a direct connection can reveal your public IP to the cloud computer, even if the connection ends up using a relay.`,
    submitting,
    confirming: mode === "gateway" && (change?.phase === "confirming" || submitting),
    error: change?.phase === "failed" ? change.message : null,
    onChange: onSetMode ? choose : null,
    confirm: () => {
      if (change?.phase === "confirming") void submit("direct");
    },
    cancel: () => {
      if (!submitting) setChange(null);
    },
  };
}
