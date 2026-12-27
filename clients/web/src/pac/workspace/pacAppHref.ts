const PAC_APP_SCHEME = "pac-app:";
const APP_ID = /^[a-z0-9][a-z0-9._-]*$/;

/** A `pac-app:` href's app and optional target, or null for anything that only looks like one. */
export function parsePacAppHref(href: string): { appId: string; target?: string } | null {
  if (!href.startsWith(PAC_APP_SCHEME)) return null;
  const rest = href.slice(PAC_APP_SCHEME.length);
  const queryStart = rest.indexOf("?");
  const appId = queryStart === -1 ? rest : rest.slice(0, queryStart);
  if (!APP_ID.test(appId)) return null;
  if (queryStart === -1) return { appId };
  const params = new URLSearchParams(rest.slice(queryStart + 1));
  for (const key of params.keys()) {
    if (key !== "target") return null;
  }
  const target = params.get("target");
  return target === null ? { appId } : { appId, target };
}
