import { type ComponentType, Suspense } from "react";

import type { PacApi } from "../api";
import { PacLoaderBlock } from "../cache/PacLoading";
import { pageModule, PageSlot } from "../pageModule";
import { PacCardSkeleton } from "../PacSkeletons";
import type { ConnectionReadout, DesktopEntryKind } from "./desktop.logic";

// Keep the desktop, including its other open windows, interactive during a cold
// load. An icon hover and the eventual open share the same pending import.
function windowModule<Props extends object>(
  load: () => Promise<{ default: ComponentType<Props> }>,
) {
  const page = pageModule(load);
  function NativeWindow(props: Props) {
    const fallback = <PacCardSkeleton compact />;
    return (
      <Suspense fallback={fallback}>
        <PageSlot page={page} props={props} fallback={fallback} />
      </Suspense>
    );
  }
  return Object.assign(NativeWindow, { preload: page.preload });
}

export const ComputerWindow = windowModule(async () => ({
  default: (await import("./ComputerWindow")).ComputerWindow,
}));
export const RemoteBrowserWindow = windowModule(async () => ({
  default: (await import("./RemoteBrowserWindow")).RemoteBrowserWindow,
}));
export const TerminalWindow = windowModule(async () => ({
  default: (await import("./TerminalWindow")).TerminalWindow,
}));
export const DesktopFilesWindow = windowModule(async () => ({
  default: (await import("../files/DesktopFilesWindow")).DesktopFilesWindow,
}));
export const CreateAppWindow = windowModule(async () => ({
  default: (await import("./CreateAppWindow")).CreateAppWindow,
}));
export const SystemInfoWindow = windowModule(async () => ({
  default: (await import("./SystemInfoWindow")).SystemInfoWindow,
}));
export const MailWindow = windowModule(async () => ({
  default: (await import("./mail/MailWindow")).MailWindow,
}));
export const ActivityWindow = windowModule(async () => ({
  default: (await import("../activity/ActivityWindow")).ActivityWindow,
}));
const network = pageModule(() => import("../settings/NetworkPage"));

const preload: Partial<Record<DesktopEntryKind, () => Promise<void>>> = {
  computer: ComputerWindow.preload,
  browser: RemoteBrowserWindow.preload,
  "dev-browser": RemoteBrowserWindow.preload,
  terminal: TerminalWindow.preload,
  files: DesktopFilesWindow.preload,
  "create-app": CreateAppWindow.preload,
  network: network.preload,
  system: SystemInfoWindow.preload,
  activity: ActivityWindow.preload,
  mail: MailWindow.preload,
};

export function warmNativeWindow(kind: DesktopEntryKind) {
  void preload[kind]?.();
}

export function NetworkWindow(props: {
  readonly api: PacApi | null;
  readonly readout: ConnectionReadout;
  readonly visible: boolean;
}) {
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      hidden={!props.visible}
      data-pac-native-window="network"
    >
      <PageSlot
        page={network}
        props={{ ...props, standalone: true }}
        fallback={<PacLoaderBlock page size="sm" />}
      />
    </div>
  );
}
