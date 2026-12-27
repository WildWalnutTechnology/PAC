import type { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { readDesktopAppearance } from "./appearanceStore";
import { buildDesktopIcons, connectionReadout } from "./desktop.logic";
import { DesktopHome } from "./DesktopHome";
import { activeSpaceOf, desktopAppearanceKey, desktopCacheOf } from "./desktopStore";
import { DesktopWallpaper } from "./DesktopWallpaper";
import { readDesktopWidgets } from "./desktopPreview";
import { useDesktopTheme } from "./useDesktopTheme";
import "./pacDesktop.css";

interface DesktopMonitorPreviewProps {
  readonly thumbnail?: boolean;
  readonly desktopNumber?: number;
  readonly computerKey: EnvironmentId | null;
  readonly status: "online" | "offline" | "connecting";
}

export function DesktopMonitorPreview(props: DesktopMonitorPreviewProps) {
  const key = JSON.stringify([props.computerKey, props.desktopNumber]);
  return <DesktopSnapshot key={key} {...props} />;
}

function DesktopSnapshot(props: DesktopMonitorPreviewProps) {
  const [preview] = useState(() => {
    const key = props.computerKey;
    const cache = key === null ? null : desktopCacheOf(key);
    const appearance = readDesktopAppearance(
      key &&
        desktopAppearanceKey(
          key,
          props.desktopNumber ??
            (cache && activeSpaceOf(cache)?.number) ??
            cache?.desktops?.current,
        ),
    );
    return {
      appearance,
      apps: cache?.apps,
      entries: buildDesktopIcons({ icons: cache?.state?.icons, apps: cache?.apps }),
      widgets: readDesktopWidgets(key),
      readout: connectionReadout(props.status, null),
    };
  });
  const online = preview.readout.tone === "online";
  const desktopTheme = useDesktopTheme(preview.appearance);

  return (
    <div
      aria-hidden
      inert
      data-pac-picker-machine={props.thumbnail ? undefined : ""}
      className={props.thumbnail ? "w-full" : "w-36 shrink-0 sm:w-56"}
    >
      <div
        data-pac-monitor-screen=""
        className="relative aspect-video! overflow-hidden bg-background"
      >
        <div className="@container absolute inset-0">
          <div
            data-pac-monitor-desktop=""
            className="relative flex h-[720px] w-[1280px] origin-top-left flex-col overflow-hidden bg-background [transform:scale(calc(100cqw/1280px))]"
            {...desktopTheme.surfaceProps}
          >
            <DesktopWallpaper appearance={preview.appearance} />
            <DesktopHome
              api={null}
              snapshot
              preview={preview.widgets}
              computerOnline={online}
              appearance={preview.appearance}
              environmentId={props.computerKey}
              entries={preview.entries}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
