/** The SSH launcher is the default. The native product build explicitly opts in. */
export const isCommunity = import.meta.env?.VITE_PAC_COMMUNITY !== "0";

/** Old desktop layouts and Agent replies may still refer to unsupported remote tools. */
const remoteApps = new Set([
  "pac.computer",
  "pac.network",
  "pac.devices",
  "pac.egress",
  "@pac/device-control",
]);

export function isRemoteApp(appId: string): boolean {
  return isCommunity && remoteApps.has(appId);
}
