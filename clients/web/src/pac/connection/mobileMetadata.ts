import type { AuthClientPresentationMetadata } from "@t3tools/contracts";

declare global {
  interface Window {
    __pacMobileModel?: string;
  }
}

export function mobileClientMetadata(
  platform: string,
  appVersion: string,
): AuthClientPresentationMetadata | undefined {
  if (platform !== "ios" && platform !== "android") return;
  const tablet = window.__pacFormFactor === "tablet";
  const model = window.__pacMobileModel?.trim();
  return {
    label: model || (platform === "android" ? "Android" : tablet ? "iPad" : "iPhone"),
    deviceType: tablet ? "tablet" : "mobile",
    os: platform === "android" ? "Android" : "iOS",
    ...(model ? { deviceModel: model } : {}),
    surface: "mobile",
    ...(appVersion === "0.0.0" ? {} : { appVersion }),
  };
}
