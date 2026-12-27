import type { EnvironmentPresentation } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";

/** The main App can use the same URL. Only the dedicated viewer owns a single workspace. */
function remoteWindowSearch(): URLSearchParams | null {
  if (typeof window === "undefined" || !window.desktopBridge?.pac?.remoteScreen?.standaloneWindow)
    return null;
  const hash = window.location.hash;
  if (!hash.startsWith("#/pac/remote/")) return null;
  const search = hash.indexOf("?");
  return search < 0 ? null : new URLSearchParams(hash.slice(search + 1));
}

export function pacRemoteWindowEnvironmentId(): string | null {
  return remoteWindowSearch()?.get("environmentId") || null;
}

// A dev server full reload tears down the screen socket and starts a second approval.
// Keep the viewer alive. Other windows, normal hot updates and manual reloads proceed.
export function keepRemoteWindowOnDevUpdate() {
  if (!pacRemoteWindowEnvironmentId()) return;
  window.navigation?.addEventListener(
    "navigate",
    (event) => {
      if (event.navigationType === "reload" && !event.userInitiated) event.preventDefault();
    },
    // Vite may target a different page, in which case this window will never reload.
    { once: true, signal: AbortSignal.timeout(500) },
  );
}

if (import.meta.hot) import.meta.hot.on("vite:beforeFullReload", keepRemoteWindowOnDevUpdate);

/** Called only after sign-in and catalog restoration. A reconnect or pending approval can
 * still succeed, while a blocked supervisor will never supply the viewer's API. */
export function remoteWindowFailure(
  environments: ReadonlyArray<{
    readonly environmentId: string;
    readonly entry: { readonly enabled: boolean };
    readonly connection: EnvironmentPresentation["connection"];
  }>,
) {
  const search = remoteWindowSearch();
  const id = search?.get("environmentId");
  const device = search?.get("name");
  if (!id || !device) return null;
  const target = environments.find((item) => item.environmentId === id);
  if (!target?.entry.enabled) return { device, connection: null };
  const { connection } = target;
  return connection.phase === "error" ||
    connection.phase === "unsupported" ||
    connection.phase === "offline"
    ? { device, connection }
    : null;
}

/** The connection registry reads this once. Never persist the viewer's temporary selection. */
export function pacDisabledAtStartup(document: {
  readonly targets: ReadonlyArray<{ readonly environmentId: EnvironmentId }>;
  readonly disabledEnvironmentIds: ReadonlyArray<EnvironmentId>;
}): ReadonlyArray<EnvironmentId> {
  const host = pacRemoteWindowEnvironmentId();
  if (host === null) return document.disabledEnvironmentIds;
  const disabled = new Set(document.disabledEnvironmentIds);
  for (const { environmentId } of document.targets) {
    if (environmentId !== host) disabled.add(environmentId);
  }
  return [...disabled];
}
