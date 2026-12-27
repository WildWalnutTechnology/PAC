import { CloudIcon, MonitorIcon } from "lucide-react";

import { AppleIcon, LinuxIcon, WindowsIcon } from "~/components/Icons";

/** "darwin" / "linux" / "windows", or a label such as "macOS"; null when not known yet. */
export type PacPlaceOs = string | null | undefined;

export function pacPlaceOsKind(os: PacPlaceOs): "darwin" | "linux" | "windows" | null {
  const value = os?.toLowerCase() ?? "";
  if (value === "darwin" || value === "macos" || value === "mac") return "darwin";
  if (value === "windows" || value === "win32") return "windows";
  if (value === "linux" || value.includes("ubuntu") || value.includes("debian")) return "linux";
  return null;
}

/** The operating system's own mark; a plain screen when the system is not known. */
export function PacOsIcon(props: {
  readonly os: PacPlaceOs;
  readonly className?: string | undefined;
}) {
  const kind = pacPlaceOsKind(props.os);
  const className = props.className;
  if (kind === "darwin") return <AppleIcon className={className} data-pac-os-icon="darwin" />;
  if (kind === "windows") return <WindowsIcon className={className} data-pac-os-icon="windows" />;
  if (kind === "linux") return <LinuxIcon className={className} data-pac-os-icon="linux" />;
  return <MonitorIcon className={className} aria-hidden="true" data-pac-os-icon="unknown" />;
}

/**
 * A place to work as one icon: a cloud computer is a cloud (its system as a small corner badge
 * when `badge` is on); a device, or the machine the App runs on, is its system's mark.
 */
export function PacPlaceIcon(props: {
  readonly kind: "cloud" | "device";
  readonly os: PacPlaceOs;
  readonly className?: string | undefined;
  /** Cloud computers only: show the system as a badge in the corner. */
  readonly badge?: boolean;
}) {
  if (props.kind === "device") return <PacOsIcon os={props.os} className={props.className} />;
  const hasBadge = props.badge === true && pacPlaceOsKind(props.os) !== null;
  return (
    <span className="relative inline-flex shrink-0" data-pac-place-icon="cloud">
      <CloudIcon className={props.className} aria-hidden="true" />
      {hasBadge ? (
        <span className="-right-1.5 -bottom-1 absolute flex size-3.5 items-center justify-center rounded-full bg-background ring-1 ring-border">
          <PacOsIcon os={props.os} className="size-2.5" />
        </span>
      ) : null}
    </span>
  );
}
