import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { ChevronLeftIcon } from "lucide-react";
import { use, type ReactNode } from "react";

import { useConnectionReadout } from "../desktop/ConnectionReadout";
import type { ConnectionReadout } from "../desktop/desktop.logic";
import { useDesktopMinute } from "../desktop/useDesktopWidget";
import { pacPagePath } from "../pages.logic";
import { PhoneLibraryMenu } from "./PhoneLibraryMenu";
import { PhoneAccount } from "./PhoneAccount";
import { usePacComputer } from "../usePacApi";
import { ViewCapture } from "./ViewCapture";
import { PhoneDrawerContext, useTouchNavigation } from "./navigation";

export function PhoneLibraryBar({
  children,
  section,
}: {
  readonly children?: ReactNode;
  readonly section?: "assistants";
}) {
  const drawer = use(PhoneDrawerContext);
  if (drawer) return drawer.drafts;
  const page = section ?? (children ? "work" : "chats");
  return (
    <header
      data-pac-phone-library-bar={page}
      className="flex h-13 shrink-0 items-center gap-2.5 px-4.5"
    >
      <PhoneLibraryMenu section={page} />
      <span className="flex-1" />
      {children ?? <PhoneAccount />}
    </header>
  );
}

export function TouchStatusLine(props: {
  readonly name: string;
  readonly readout: ConnectionReadout;
  readonly home?: boolean;
  readonly onBack?: (() => void) | undefined;
  readonly onConnection: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const nav = useTouchNavigation();
  const locale = useLocale();
  const now = useDesktopMinute();
  const { tone, latencyMs } = props.readout;
  const status =
    tone === "online" ? gt`Connected` : tone === "connecting" ? gt`Connecting…` : gt`Offline`;
  return (
    <header
      data-pac-touch-status=""
      className="flex h-11 shrink-0 items-center justify-between gap-2 px-5 text-xs"
    >
      <button
        type="button"
        aria-label={
          props.onBack
            ? props.name
            : props.home
              ? gt`Computers`
              : gt({ context: "PAC phone tab: the app desktop" })`Desktop`
        }
        className="flex h-11 min-w-0 items-center gap-1 font-semibold"
        onClick={
          props.onBack ??
          (props.home ? () => void router.navigate({ to: pacPagePath("computers") }) : nav.home)
        }
      >
        {!props.home && <ChevronLeftIcon size={18} className="-ml-1.5 shrink-0" />}
        <span className="truncate text-pac-sm">{props.name}</span>
      </button>
      <div className="flex min-w-0 items-center">
        {(props.home || window.__pacFormFactor === "phone") && <ViewCapture />}
        <button
          type="button"
          onClick={props.onConnection}
          aria-label={gt`Network management` + " · " + status}
          className="flex h-11 min-w-0 shrink-0 items-center gap-2 whitespace-nowrap"
        >
          <span aria-hidden="true" className="size-1.5 rounded-full" data-connection={tone} />
          <span className="font-medium">{status}</span>
          {latencyMs !== null && <span className="tabular-nums opacity-75">{latencyMs} ms</span>}
          {window.__pacFormFactor !== "phone" && (
            <time className="ms-1 border-s border-current/20 ps-3 font-semibold tabular-nums">
              {now.toLocaleTimeString(locale, {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              })}
            </time>
          )}
        </button>
      </div>
    </header>
  );
}

export function TouchBackBar({
  back,
}: {
  readonly back?: { readonly label: string; readonly onClick: () => void };
}) {
  const gt = useGT();
  const router = useRouter();
  const { computer } = usePacComputer();
  const readout = useConnectionReadout(computer);
  return (
    <TouchStatusLine
      name={back?.label ?? computer?.label ?? gt`Computers`}
      onBack={back?.onClick}
      readout={readout}
      onConnection={() => void router.navigate({ to: pacPagePath("settings", "network") })}
    />
  );
}
