/** Old desktop layouts and Agent replies may still refer to unsupported remote tools. */
const remoteApps = new Set([
  "pac.computer",
  "pac.network",
  "pac.devices",
  "pac.egress",
  "@pac/device-control",
]);

export function isRemoteApp(appId: string): boolean {
  return remoteApps.has(appId);
}
