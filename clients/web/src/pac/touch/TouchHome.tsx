import type { EnvironmentId } from "@t3tools/contracts";
import { SYSTEM, type InstalledApp, type PacSystemInfo } from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { PhoneHome } from "./PhoneHome";
import type { PacApi } from "../api";
import type { ConnectionReadout } from "../desktop/desktop.logic";
import { useDesktopWidget } from "../desktop/useDesktopWidget";
import { usePacBadgeCounts } from "../shell/PacNavigationBadges";
import { pacHaptic, usePacCompact } from "../shell/pacPhone";
import { DeviceStatus } from "./DeviceStatus";
import { HomeBots, HomeGreeting, HomeProfile, HomeProjects, HomeChats } from "./HomeCards";
import { TouchApps, type TouchAppsProps } from "./TouchApps";
import { TouchDock } from "./TouchDock";
import { TouchStatusLine } from "./TouchStatus";
import { useTouchBots } from "./useTouchBots";
import "./touchHome.css";

export type TouchHomeProps = TouchAppsProps & {
  readonly installedApps?: readonly InstalledApp[] | undefined;
  readonly onAppDetails: (appId: string) => void;
  readonly onOpenFile: (path: string, title: string) => void;
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly api: PacApi | null;
  readonly connectingApi?: PacApi | null;
  readonly readout: ConnectionReadout;
  readonly active: boolean;
  readonly tone: "light" | "dark";
  readonly onNetwork: () => void;
  readonly onCloud: () => void;
};
export function TouchHome(props: TouchHomeProps) {
  const gt = useGT();
  const compact = usePacCompact();
  const [pane, setPane] = useState<"devices" | "home">("home");
  const names = { devices: gt`Remote control`, home: gt`Home`, apps: gt`Apps` };
  // Reuse this reading when the same connection goes online. The status below
  // still hides it until then, and a new connection gets its own sample.
  const systemApi = props.api ?? (props.readout.tone === "connecting" ? props.connectingApi : null);
  const system = useDesktopWidget<PacSystemInfo>(systemApi ?? null, SYSTEM.info, 10_000);
  const bots = useTouchBots(props.active);
  const counts = usePacBadgeCounts(0);

  if (compact) {
    return (
      <PhoneHome
        key={props.environmentId}
        {...props}
        system={props.readout.tone === "online" ? system.value : null}
        counts={counts}
        bots={bots.data?.bots}
      />
    );
  }

  return (
    <div data-pac-touch-home={pane} inert={!props.active} data-wallpaper-tone={props.tone}>
      <TouchStatusLine
        name={props.name}
        readout={props.readout}
        home
        onConnection={() => {
          pacHaptic("selection");
          setPane(pane === "devices" ? "home" : "devices");
        }}
      />
      <div data-pac-touch-panes="">
        <section data-pac-touch-pane="" data-pane="devices" aria-label={names.devices}>
          <DeviceStatus
            api={props.api}
            id={props.environmentId}
            active={props.active}
            label={props.name}
            readout={props.readout}
            info={system.value}
            onCloud={props.onCloud}
            onNetwork={props.onNetwork}
            onSystem={props.onSystem}
          />
        </section>
        <section data-pac-touch-pane="" data-pane="home" aria-label={names.home}>
          <div data-pac-touch-overview="">
            <div className="flex items-center justify-between gap-4 px-1">
              <HomeGreeting />
              <HomeProfile />
            </div>
            <HomeProjects environmentId={props.environmentId} />
            <div data-pac-touch-tiles="">
              <HomeBots bots={bots.data?.bots} unread={counts.bots} failed={Boolean(bots.error)} />
              <HomeChats environmentId={props.environmentId} unread={counts.chats} />
            </div>
          </div>
        </section>
        <section data-pac-touch-pane="" data-pane="apps" aria-label={names.apps}>
          <TouchApps {...props} />
        </section>
      </div>
      <TouchDock counts={counts} />
    </div>
  );
}
