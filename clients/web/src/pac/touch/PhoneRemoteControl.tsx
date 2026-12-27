import { SYSTEM, type PacSystemInfo } from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { toastManager } from "~/components/ui/toast";
import { useConnectionReadout } from "../desktop/ConnectionReadout";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { openDesktopWindow } from "../desktop/desktopStore";
import { useEntryTitle } from "../desktop/glyphs";
import { useDesktopWidget } from "../desktop/useDesktopWidget";
import { pacPagePath } from "../pages.logic";
import { usePacApiFor } from "../usePacApi";
import type { PacComputer } from "../workspace/computers.logic";
import { DeviceStatus } from "./DeviceStatus";

export function PhoneRemoteControl({ computer }: { computer: PacComputer }) {
  const router = useRouter();
  const gt = useGT();
  const title = useEntryTitle();
  const key = computer.environmentId;
  const api = usePacApiFor(computer.status === "online" ? key : null);
  const readout = useConnectionReadout(computer);
  const system = useDesktopWidget<PacSystemInfo>(api, SYSTEM.info, 10_000);
  const open = (kind: "system" | "network" | "computer") => {
    const name = title(kind, null);
    void openDesktopWindow({ api, key, appId: PAC_APP_IDS[kind], title: name }).catch(
      (error: unknown) =>
        toastManager.add({
          type: "error",
          title: gt`Could not open ${{ name }}`,
          description: error instanceof Error ? error.message : String(error),
        }),
    );
    void router.navigate({ to: pacPagePath("desktop") });
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-(--pac-touch-sheet) px-5 pt-2 text-(--pac-touch-ink)">
      <DeviceStatus
        tab
        api={api}
        id={key}
        active
        label={computer.label}
        readout={readout}
        info={system.value}
        onCloud={() => open("computer")}
        onNetwork={() => open("network")}
        onSystem={() => open("system")}
      />
    </div>
  );
}
