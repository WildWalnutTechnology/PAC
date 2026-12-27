import { PAC_UPLOADS_DIR, safeWebReturn } from "@t3tools/pac-contracts";
import { getPairingTokenFromUrl } from "@t3tools/shared/remote";
import { defaultParseSearch } from "@tanstack/react-router";
import { parentPath } from "../files/files.logic";
import { pacPagePath, WORK_TASKS_SUBPATH } from "../pages.logic";

export const webDesktop = pacPagePath("desktop");

/** Short addresses are document entry points. In-app navigation to / still opens a new chat. */
export function webEntryPath(pathname: string): string {
  switch (pathname.replace(/\/$/, "")) {
    case "":
      return webDesktop;
    case "/chat":
      return "/";
    case "/files":
      return pacPagePath("files");
    case "/bots":
      return pacPagePath("bots", "chats");
    case "/tasks":
      return pacPagePath("bots", WORK_TASKS_SUBPATH);
    case "/apps":
      return pacPagePath("create");
    default:
      return pathname;
  }
}

let initialAddress: string | null = null;

export function prepareWebEntry() {
  const { pathname, search, hash } = window.location;
  // Preserve the shortcut through reauthentication, before /chat becomes the internal /.
  initialAddress = pathname + search;
  const path = webEntryPath(pathname);
  if (pathname !== path)
    window.history.replaceState(window.history.state, "", path + search + hash);
}

export function requestedWebHome() {
  return initialAddress === "/";
}

/** A reload of the rewritten URL would turn /chat into a home visit and skip setup on /. */
export function webReconnectPath() {
  return safeWebReturn(initialAddress);
}

/** A new /pair link in the failed sign-in tab can be a fragment-only navigation.
 * Re-enter the normal one-time credential flow, including its URL cleanup and return checks. */
export function watchWebPairingRetry() {
  const onHashChange = () => {
    const url = new URL(window.location.href);
    if (url.pathname !== "/pair" || url.search || !getPairingTokenFromUrl(url)) return;
    window.removeEventListener("hashchange", onHashChange);
    window.location.reload();
  };
  window.addEventListener("hashchange", onHashChange);
  return () => window.removeEventListener("hashchange", onHashChange);
}

/** Only remember the working surface and, for file views, its validated folder. */
export function resumableWebPath(address: string | null, environmentId: string): string | null {
  // TanStack exposes a decoded pathname for folders with spaces or non-ASCII names.
  const safe = safeWebReturn(address);
  if (safe === "/") return null;
  const { pathname, search, searchParams } = new URL(safe, "https://pac.invalid");
  if (pathname.startsWith("/pac/files/")) {
    // The router encodes the colon in :computer and :pac on in-app navigation.
    const [kind, owner, ...rest] = decodeURIComponent(pathname.slice("/pac/files/".length))
      .split("/")
      .filter(Boolean);
    if (kind === ":computer" && (owner !== environmentId || rest.length > 1)) return null;
    if (!search) return pathname;
    const params = defaultParseSearch(search);
    const target = "target" in params ? params.target : null;
    if (
      searchParams.size !== 1 ||
      typeof target !== "string" ||
      !target ||
      /[?#]|\/\/|^[a-z][\w+.-]*:|(?:^|\/)\.{1,2}(?:\/|$)/i.test(target)
    )
      return null;
    if (kind === ":computer") return safe;
    if (kind !== ":pac" || rest.length) return null;
    const root =
      owner === "documents"
        ? parentPath(PAC_UPLOADS_DIR)
        : owner === "uploads"
          ? PAC_UPLOADS_DIR
          : null;
    return root && (target === root || target.startsWith(root + "/")) ? safe : null;
  }
  if (search) return null;
  if (/^\/pac\/(?:desktop$|files$|(?:bots|memory)(?:\/|$))/.test(pathname)) return pathname;
  return pathname.startsWith("/" + environmentId + "/") ? pathname : null;
}

export function webPairDestination(hash: string) {
  return safeWebReturn(new URLSearchParams(hash.slice(1)).get("return"));
}
