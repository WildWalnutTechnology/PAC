// PAC: mobile routes use the route name as host (scheme://threads/… or scheme://new).
export const MOBILE_APP_BASES: ReadonlyArray<string> = [
  "t3code://",
  "t3code-dev://",
  "t3code-preview://",
  "t3nitro://",
  "t3nitro-dev://",
];

export function appRouteUrl(path: `/${string}`, origin: string): URL {
  return MOBILE_APP_BASES.includes(origin)
    ? new URL(origin + path.slice(1))
    : new URL(path, origin);
}

/** Schemes the browser engine loads itself; every other scheme names an app the OS opens. */
const BROWSER_PROTOCOLS = [
  "about:",
  "blob:",
  "chrome:",
  "data:",
  "devtools:",
  "file:",
  "filesystem:",
  "http:",
  "https:",
  "javascript:",
  "view-source:",
];

const browserProtocols: ReadonlySet<string> = new Set(BROWSER_PROTOCOLS);

/** The normalized URL when it is an app link, such as `obsidian:` or `mailto:`, otherwise null. */
export function appLinkUrl(rawUrl: string): string | null {
  const url = URL.parse(rawUrl);
  return url === null || browserProtocols.has(url.protocol) ? null : url.href;
}
