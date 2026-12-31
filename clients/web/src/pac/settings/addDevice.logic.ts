import type { PacDeviceInstall } from "@t3tools/pac-bridge";

export type AddDeviceSystem = "mac" | "windows" | "linux";
/** What the dialog offers for the chosen system: an App download, or the server command. */
export type AddDeviceTarget = "mac" | "windows" | "linux" | "server";

export function addDeviceTarget(
  system: AddDeviceSystem,
  linux: "desktop" | "server",
): AddDeviceTarget {
  return system === "linux" && linux === "server" ? "server" : system;
}

/**
 * The control plane's origin, as the install command names it (the App makes the command with
 * the control plane it signed in to); `fallback` until a command was made.
 */
export function controlPlaneOrigin(
  install: Pick<PacDeviceInstall, "unix"> | null,
  fallback: string,
): string {
  const match = install?.unix.match(/https?:\/\/[a-zA-Z0-9.-]+(?::[0-9]+)?(?=\/)/u);
  return match ? match[0] : fallback;
}

export function appDownloadUrl(origin: string, platform: Exclude<AddDeviceTarget, "server">) {
  return `${origin.replace(/\/+$/u, "")}/download/${platform}`;
}
