import { browserClientOs, type BrowserIdentity } from "~/connection/clientMetadata";

export function desktopPlatform(os: string | null | undefined) {
  switch (os) {
    case "darwin":
    case "macOS":
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Apple product name and artwork key.
      return "Mac";
    case "win32":
    case "windows":
    case "Windows":
      return "Windows";
    case "linux":
    case "Linux":
      return "Linux";
    default:
      return "unknown";
  }
}

/** Use the device identity even when a desktop window is as narrow as a phone. */
export function localPlatform(
  identity: BrowserIdentity,
  native: string | undefined,
  form: "phone" | "tablet" | undefined,
) {
  const desktop = desktopPlatform(native);
  if (desktop !== "unknown") return desktop;
  const os = browserClientOs(identity);
  if (os === "Android" || native === "android") return "Android";
  if (os === "iOS" || native === "ios" || form) {
    const tablet = form ? form === "tablet" : /ipad|macintosh/i.test(identity.userAgent);
    return tablet ? "iPad" : "iPhone";
  }
  return desktopPlatform(os);
}
