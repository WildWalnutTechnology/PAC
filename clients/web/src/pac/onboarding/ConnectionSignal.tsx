import { useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";


import { useDocumentVisible } from "../useDocumentVisible";
import { desktopPlatform, localPlatform } from "./connectionDevices";
import android from "./devices/android.svg";
import genericDesktop from "./devices/generic-desktop.svg";
import genericLaptop from "./devices/generic-laptop.svg";
import ipad from "./devices/ipad.svg";
import iphone from "./devices/iphone.svg";
import linuxDesktop from "./devices/linux-desktop.svg";
import linuxLaptop from "./devices/linux-laptop.svg";
import macDesktop from "./devices/mac-desktop.svg";
import macLaptop from "./devices/mac-laptop.svg";
import pacDesktop from "./devices/pac-desktop.svg";
import windowsDesktop from "./devices/windows-desktop.svg";
import windowsLaptop from "./devices/windows-laptop.svg";
import "./connectionSignal.css";

const localArt = {
  Mac: macLaptop,
  Windows: windowsLaptop,
  Linux: linuxLaptop,
  Android: android,
  iPhone: iphone,
  iPad: ipad,
  unknown: genericLaptop,
};

const targetArt = {
  Mac: macDesktop,
  Windows: windowsDesktop,
  Linux: linuxDesktop,
  unknown: genericDesktop,
};

export function ConnectionSignal(props: {
  readonly targetOs: string | null | undefined;
  readonly destination?: "pac" | "device" | undefined;
  readonly paused?: boolean | undefined;
}) {
  const gt = useGT();
  const visible = useDocumentVisible();
  const local = localPlatform(
    navigator,
    window.desktopBridge?.getClientPlatform?.(),
    window.__pacFormFactor,
  );
  const target = desktopPlatform(props.targetOs);
  const handheld = local === "Android" || local === "iPhone" || local === "iPad";
  const targetSrc = props.destination === "pac" ? pacDesktop : targetArt[target];
  const targetLabel =
    props.destination === "pac" ? "PAC" : target === "unknown" ? gt`Computer` : target;


  return (
    <div
      data-pac-signal=""
      data-handheld={handheld}
      data-paused={!visible || !!props.paused}
      dir="ltr"
    >
      <div data-pac-signal-art="" aria-hidden>
        <img data-pac-signal-device="local" data-platform={local} src={localArt[local]} alt="" />
        <div data-pac-signal-lights="">
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
        <img data-pac-signal-device="cloud" data-platform={target} src={targetSrc} alt="" />
      </div>
      <div data-pac-signal-labels="">
        <span>{local === "unknown" ? gt`This device` : local}</span>
        <ArrowRightIcon aria-hidden size={18} strokeWidth={1.6} />
        <span>{targetLabel}</span>
      </div>
    </div>
  );
}
