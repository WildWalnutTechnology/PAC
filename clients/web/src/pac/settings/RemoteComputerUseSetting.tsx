import { trackSubmission } from "../submissionAnalytics";
import {
  COMPUTER_LINK,
  type PacComputerUseState,
  type PacLinkedDevice,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { Switch } from "~/components/ui/switch";

import { usePacApi, usePacResource } from "../usePacApi";
import { isMobileConnection, pacDeviceBlocker } from "../workspace/computerLink.logic";
import { InlineError, SettingsLine } from "./ui";

// Registration and SSH reachability alone cannot confirm screen access. A missing
// screen report leaves the count unknown, including when other reports are present.
function availableScreens(devices: readonly PacLinkedDevice[] | null) {
  if (!devices) return null;
  let count = 0;
  for (const device of devices) {
    if (isMobileConnection(device) || pacDeviceBlocker(device)) continue;
    if (!device.screen) return null;
    if (device.screen.canSnapshot && device.screen.canInput) count++;
  }
  return count;
}

/**
 * 远控电脑: one switch for whether Agents may see and operate linked devices' screens (computer
 * use). It turns the pac_link screen, window and clipboard tools and the pac-remote-computer skill
 * on or off together; each device's own screen switch still applies.
 */
export function RemoteComputerUseSetting({
  devices,
}: {
  readonly devices: readonly PacLinkedDevice[] | null;
}) {
  const gt = useGT();
  const api = usePacApi();
  const state = usePacResource<PacComputerUseState>(COMPUTER_LINK.computerUse);
  const [pending, setPending] = useState<boolean | null>(null);
  // The PUT answer, shown until the reload lands, so the switch does not flick back meanwhile.
  const [saved, setSaved] = useState<{ value: PacComputerUseState; at: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const current = saved !== null && (state.updatedAt ?? 0) < saved.at ? saved.value : state.data;
  const enabled = pending ?? current?.enabled ?? false;
  const count = availableScreens(devices);
  const toggle = async (next: boolean) => {
    if (api === null) return;
    setPending(next);
    setError(null);
    try {
      const value = await trackSubmission(api, "remote_agent_control_change", () =>
        api.put<PacComputerUseState>(COMPUTER_LINK.computerUse, { enabled: next }),
      );
      setSaved({ value, at: Date.now() });
      state.reload();
    } catch (cause) {
      setError(cause);
    }
    setPending(null);
  };
  // Some tools were turned off one by one in 工具 (not all, and not by this switch).
  const partly =
    current !== undefined &&
    pending === null &&
    current.toolsEnabled.length > 0 &&
    current.toolsEnabled.length < current.tools.length;
  return (
    <div className="flex flex-col">
      <SettingsLine
        title={gt`Remote control by Agents`}
        description={
          <>
            {partly
              ? gt`Some screen tools are turned off in Tools. Turn this on to give Agents all of them again.`
              : gt`Allow Agents to view and control screens and use the clipboard.`}
            <span className="block">
              {count === 0 && (
                <span className="font-medium text-foreground">
                  {gt`No computers are available for remote control.`}{" "}
                </span>
              )}
              {count
                ? gt`Online devices with screen control · ${{ count }}`
                : gt`Keep the device online and allow cloud control and screen access on it.`}
            </span>
          </>
        }
        control={
          <Switch
            size="pac"
            checked={enabled}
            disabled={api === null || current === undefined || pending !== null}
            onCheckedChange={(checked) => void toggle(checked)}
            aria-label={gt`Remote control by Agents`}
          />
        }
      />
      <InlineError error={error ?? state.error} />
    </div>
  );
}
