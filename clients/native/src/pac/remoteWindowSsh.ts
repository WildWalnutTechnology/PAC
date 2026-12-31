import type { DesktopBridge, DesktopSshEnvironmentTarget } from "@t3tools/contracts";
import type { DesktopPacBridge, PacSnapshot } from "@t3tools/pac-bridge";
import { botHandoffMs, botReloadBinding, isDesktopBotHome } from "@t3tools/pac-bridge/botReload";

type Target = DesktopSshEnvironmentTarget;
type Ensure = DesktopBridge["ensureSshEnvironment"];
type Snapshot = {
  readonly account: Pick<PacSnapshot["account"], "status">;
  readonly computersLoaded: boolean;
  readonly computers: ReadonlyArray<{ readonly target: Target }>;
};

function sameTarget(a: Target, b: Target) {
  return (
    a.alias === b.alias &&
    a.hostname === b.hostname &&
    a.username === b.username &&
    a.port === b.port
  );
}

function readCatalog(raw: string) {
  // The renderer still decodes the entire catalog and authenticates as usual. The preload
  // only recognizes the unambiguous saved SSH route, with no alternate route to race.
  return JSON.parse(raw) as {
    schemaVersion: number;
    disabledEnvironmentIds: string[];
    removedEnvironmentIds?: string[];
    targets: { _tag: string; environmentId: string; connectionId: string }[];
    profiles: { _tag: string; environmentId: string; connectionId: string; target: Target }[];
    credentials: { connectionId: string; credential: { _tag: string; token?: unknown } }[];
  };
}

function savedProfile(catalog: ReturnType<typeof readCatalog>, environmentId: string) {
  if (
    catalog.schemaVersion !== 1 ||
    catalog.disabledEnvironmentIds.includes(environmentId) ||
    catalog.removedEnvironmentIds?.includes(environmentId)
  )
    return;
  const routes = catalog.targets.filter((item) => item.environmentId === environmentId);
  const [route] = routes;
  if (routes.length !== 1 || route?._tag !== "SshConnectionTarget") return;
  const matches = (item: { connectionId: string }) => item.connectionId === route.connectionId;
  const profiles = catalog.profiles.filter(matches);
  const credentials = catalog.credentials.filter(matches);
  if (
    !route.connectionId ||
    catalog.targets.filter(matches).length !== 1 ||
    profiles.length !== 1 ||
    credentials.length !== 1
  )
    return;
  const credential = credentials[0]?.credential;
  if (
    credential?._tag !== "BearerConnectionCredential" ||
    typeof credential.token !== "string" ||
    !credential.token.trim()
  )
    return;
  const [profile] = profiles;
  if (profile?._tag !== "SshConnectionProfile" || profile.environmentId !== environmentId) return;
  return { profile, token: credential.token };
}

/** The OS link cannot supply or choose between saved environments for the same SSH alias. */
function uniqueEnvironment(raw: string, target: Target) {
  const catalog = readCatalog(raw);
  const matches = catalog.profiles.filter(
    (profile) =>
      profile._tag === "SshConnectionProfile" &&
      profile.target.alias.toLowerCase() === target.alias.toLowerCase(),
  );
  const [candidate] = matches;
  if (!candidate || matches.length !== 1 || !sameTarget(candidate.target, target)) return;
  const { environmentId, connectionId } = candidate;
  if (
    typeof connectionId !== "string" ||
    !connectionId.trim() ||
    typeof environmentId !== "string" ||
    !environmentId.trim() ||
    savedProfile(catalog, environmentId)?.profile !== candidate
  )
    return;
  return { environmentId, connectionId };
}

export function pairedRemoteEnvironment(raw: string | null, target: Target) {
  try {
    return raw ? uniqueEnvironment(raw, target) : undefined;
  } catch {
    // JSON parsing errors can include fragments of a credential. Never surface them in a dialog.
    return undefined;
  }
}

/** Only the signed-in account supplies an SSH destination. Never dial a hostname from the URL. */
function savedTarget(raw: string | null, snapshot: Snapshot, environmentId: string) {
  if (!raw || snapshot.account.status !== "signed-in" || !snapshot.computersLoaded) return;
  const saved = savedProfile(readCatalog(raw), environmentId);
  if (!saved) return;
  const target = snapshot.computers.find((item) =>
    sameTarget(item.target, saved.profile.target),
  )?.target;
  return target && { target, token: saved.token };
}

/** Start just the tunnel while the dedicated viewer loads its scripts. Pairing, credentials
 * and host identity verification stay in the normal connection flow. */
export function prepareRemoteWindowSsh(
  hash: string,
  bridge: Pick<DesktopBridge, "getConnectionCatalog" | "ensureSshEnvironment">,
  getSnapshot: () => Promise<Snapshot>,
): { readonly ensure: Ensure; readonly settled: Promise<void> } {
  const environmentId = hash.startsWith("#/pac/remote/")
    ? new URLSearchParams(hash.split("?")[1]).get("environmentId")
    : null;
  const ensure = bridge.ensureSshEnvironment;
  if (!environmentId) return { ensure, settled: Promise.resolve() };
  const saved = Promise.all([bridge.getConnectionCatalog(), getSnapshot()]).then(
    ([raw, snapshot]) => savedTarget(raw, snapshot, environmentId),
  );
  return prepareSavedSsh(ensure, saved);
}

/** On a desktop BOTS reload the selected workspace is known before React starts.
 * Only the account's saved target may be dialed. No key or host comes from the route. */
export function prepareBotsWindowSsh(
  bridge: Pick<DesktopBridge, "getConnectionCatalog" | "ensureSshEnvironment">,
  pac: DesktopPacBridge,
  take: (binding: string) => Promise<string | null>,
): Ensure {
  if (!isDesktopBotHome(window.location.href)) return bridge.ensureSshEnvironment;
  try {
    const environmentId = window.localStorage.getItem("pac:entered-computer:v1");
    if (!environmentId) return bridge.ensureSshEnvironment;
    // Both the early descriptor check and the session handoff use the same
    // signed-in snapshot and the same unambiguous saved connection.
    const saved = Promise.all([bridge.getConnectionCatalog(), pac.getSnapshot()]).then(
      ([raw, snapshot]) => {
        const match = savedTarget(raw, snapshot, environmentId);
        if (!match || snapshot.computersError) return;
        return { ...match, email: snapshot.account.user?.email };
      },
    );
    const resume = saved
      .then(async (match) => {
        if (!match?.email) return null;
        const binding = await botReloadBinding(match.email, environmentId, "Bearer " + match.token);
        const url = await take(binding);
        return url ? { url, binding, environmentId } : null;
      })
      .catch(() => null);
    let handoff: typeof resume | null = resume;
    pac.takeBotReload = () => {
      const current = handoff;
      handoff = null;
      return current ?? Promise.resolve(null);
    };
    window.setTimeout(() => {
      handoff = null;
    }, botHandoffMs);
    return prepareSavedSsh(bridge.ensureSshEnvironment, saved).ensure;
  } catch {
    return bridge.ensureSshEnvironment;
  }
}

function prepareSavedSsh(ensure: Ensure, saved: Promise<ReturnType<typeof savedTarget>>) {
  let requested = false;
  let opening: { target: Target; promise: ReturnType<Ensure> } | undefined;
  const started = performance.now();
  const fresh = () => performance.now() - started < 8_000;
  const settled = saved
    .then(async (match) => {
      if (!match || requested || !fresh()) return;
      const { target } = match;
      const promise = ensure(target, { issuePairingToken: false, readInitialDescriptor: true });
      opening = { target, promise };
      await promise;
    })
    .catch(() => {
      opening = undefined;
    });

  const take: Ensure = (target, options) => {
    requested = true;
    const candidate = opening;
    if (candidate && !sameTarget(target, candidate.target)) return ensure(target, options);
    opening = undefined;
    if (candidate && options?.issuePairingToken === false && !options.claimTunnel && fresh())
      return candidate.promise;
    return ensure(target, options);
  };
  return { ensure: take, settled };
}
