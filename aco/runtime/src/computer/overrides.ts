// oxlint-disable effecttsgo/node-builtin-import -- Finds the installed Google Chrome on disk.
/**
 * Mount point for T3's server desktop (src/preview/ServerDesktop.ts): the PAC
 * settings that change how the Agent 电脑 starts (7.9 分辨率, 7.7 用哪个 Chrome).
 * The computer module sets them; ServerDesktop reads them each time it starts
 * the desktop. Without PAC the defaults below are T3's own.
 */
import * as NodeFS from "node:fs";

export interface DesktopOverrides {
  /** Xvfb screen, e.g. 1920x1080. */
  width: number;
  height: number;
  /** Absolute path of the Chrome binary to use instead of Chrome for Testing. */
  chromeExecutable?: string | undefined;
  /** Chrome's first page. */
  homePage?: string | undefined;
  /** Absolute folder Chrome saves downloads to. */
  downloadDir?: string | undefined;
}

let current: DesktopOverrides | undefined;

export function setDesktopOverrides(next: DesktopOverrides | undefined) {
  current = next;
}

export function getDesktopOverrides(): DesktopOverrides | undefined {
  return current;
}

/** Xvfb's -screen argument. */
export const screenArgument = (fallback: string): string =>
  current ? `${current.width}x${current.height}x24` : fallback;

/**
 * Chrome's first window: left/top margins as in T3's 1600x900 layout, leaving
 * room for the dock at the bottom.
 */
export function chromeWindowFlags(fallback: { position: string; size: string }): {
  position: string;
  size: string;
} {
  if (!current) return fallback;
  const width = Math.max(640, current.width - 160);
  const height = Math.max(400, current.height - 220);
  return { position: "--window-position=80,110", size: `--window-size=${width},${height}` };
}

export const STABLE_CHROME_PATHS = [
  "/opt/google/chrome/chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
];

export function findStableChrome(
  exists: (path: string) => boolean = NodeFS.existsSync,
): string | undefined {
  return STABLE_CHROME_PATHS.find((path) => exists(path));
}

/** An http(s) address or about:blank; anything else is refused. */
export function parseHomePage(value: string): string | undefined {
  const text = value.trim();
  if (text === "about:blank") return text;
  if (text.length > 2000) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/iu.test(text) ? text : `https://${text}`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** A folder inside the home folder, kept relative; "" is the home folder itself. */
export function parseDownloadDir(value: string): string | undefined {
  const parts = value
    .trim()
    .replace(/^~\/?/u, "")
    .split("/")
    .filter((part) => part !== "" && part !== ".");
  if (parts.some((part) => part === ".." || part.length > 120) || parts.length > 8)
    return undefined;
  return parts.join("/");
}

/**
 * Chrome reads its download folder from the profile's Preferences at start. Other keys in the
 * file are kept; a file Chrome left unreadable is replaced.
 */
export function writeChromeDownloadDir(profileDir: string, downloadDir: string) {
  const file = `${profileDir}/Default/Preferences`;
  let prefs: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(NodeFS.readFileSync(file, "utf8")) as unknown;
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      prefs = raw as Record<string, unknown>;
    }
  } catch {
    // first start
  }
  const section = (key: string) => {
    const value = prefs[key];
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  };
  prefs.download = {
    ...section("download"),
    default_directory: downloadDir,
    prompt_for_download: false,
  };
  prefs.savefile = { ...section("savefile"), default_directory: downloadDir };
  NodeFS.mkdirSync(downloadDir, { recursive: true });
  NodeFS.mkdirSync(`${profileDir}/Default`, { recursive: true });
  NodeFS.writeFileSync(file, JSON.stringify(prefs));
}

export function parseResolution(value: string): { width: number; height: number } | undefined {
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(value.trim());
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 800 || height < 600 || width > 3840 || height > 2160) return undefined;
  return { width, height };
}
