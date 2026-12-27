import type { ConnectionCatalogDocument } from "@t3tools/client-runtime/platform";
import type { PacSnapshot } from "@t3tools/pac-bridge";

import {
  readPacSnapshot,
  startPacSnapshot,
  subscribePacSnapshot,
} from "../account/pacAccountState";
import { canConnectUnasked, isPacComputerAlias } from "./computerSync.logic";
import { readAcknowledged } from "./connectionConsent";

const enteredKey = "pac:entered-computer:v1";
const tabKey = (id: string) => "pac:phone-tab:v1:" + id;
const dockTabs = new Set([
  "/pac/desktop/chats",
  "/pac/desktop/assistants",
  "/pac/desktop/work",
  "/pac/desktop/devices",
  "/pac/files/:recent",
]);

/** A WebKit process exit skips effect cleanup but preserves this WebView's session
 * storage. Never persist thread IDs, file locations, searches or arbitrary links. */
export function rememberPhoneTab(workspace: string | null, pathname: string) {
  if (!workspace || window.__pacFormFactor !== "phone" || !dockTabs.has(pathname)) return;
  const key = tabKey(workspace);
  try {
    window.sessionStorage.setItem(key, pathname);
  } catch {
    return;
  }
  return () => {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // Storage may have become inaccessible as the document closed.
    }
  };
}

function restorePhoneTab(workspace: string) {
  try {
    const key = tabKey(workspace);
    const path = window.sessionStorage.getItem(key);
    if (!path) return;
    window.sessionStorage.removeItem(key);
    if (dockTabs.has(path)) window.history.replaceState(window.history.state, "", "#" + path);
  } catch {
    // The normal home route and SSH setup are independent of session storage.
  }
}

/** Only recognize a single already paired SSH route. The renderer still decodes
 * the complete catalog, checks host identity and authenticates on the live forward. */
function savedComputer(raw: string, entered: string, account: PacSnapshot) {
  const catalog = JSON.parse(raw) as ConnectionCatalogDocument;
  if (
    catalog.schemaVersion !== 1 ||
    !Array.isArray(catalog.disabledEnvironmentIds) ||
    catalog.disabledEnvironmentIds.some((id) => id === entered) ||
    catalog.removedEnvironmentIds?.some((id) => id === entered)
  )
    return;
  const routes = catalog.targets.filter((item) => item.environmentId === entered);
  const [route] = routes;
  if (routes.length !== 1 || route?._tag !== "SshConnectionTarget" || !route.connectionId) return;
  const matches = (entry: { readonly connectionId: string }) =>
    entry.connectionId === route.connectionId;
  const profiles = catalog.profiles.filter(matches);
  const credentials = catalog.credentials.filter(matches);
  const [profile] = profiles;
  const grant = credentials[0]?.credential;
  if (
    catalog.targets.filter((item) => "connectionId" in item && matches(item)).length !== 1 ||
    profiles.length !== 1 ||
    profile?._tag !== "SshConnectionProfile" ||
    profile.environmentId !== entered ||
    !isPacComputerAlias(profile.target.alias) ||
    credentials.length !== 1 ||
    grant?._tag !== "BearerConnectionCredential" ||
    typeof grant.token !== "string" ||
    !grant.token.trim()
  )
    return;
  const saved = profile.target;
  // The native host resolves the computer ID from the alias. A duplicated
  // alias or a different ID must never borrow another computer's consent.
  const matchesAlias = account.computers.filter(({ target }) => saved.alias === target.alias);
  const [computer] = matchesAlias;
  if (
    matchesAlias.length !== 1 ||
    !computer ||
    saved.alias !== `pac-${computer.id}` ||
    saved.hostname !== computer.target.hostname ||
    saved.port !== computer.target.port ||
    saved.username !== computer.target.username
  )
    return;
  return computer;
}

function restoring(account: PacSnapshot | null) {
  return (
    account &&
    !account.computersError &&
    (account.account.status === "restoring" ||
      (account.account.status === "signed-in" && !account.computersLoaded))
  );
}

/** The first bridge read can precede Keychain or the computer list. Listen only
 * for that initial restore, never for a future sign-in or a retry after an error. */
function onRestored(ready: () => void) {
  const unsubscribe = subscribePacSnapshot(() => {
    const snapshot = readPacSnapshot();
    if (restoring(snapshot)) return;
    stop();
    if (
      snapshot?.account.status === "signed-in" &&
      snapshot.computersLoaded &&
      !snapshot.computersError
    )
      ready();
  });
  const expiry = setTimeout(stop, 5_000);
  document.addEventListener("visibilitychange", stop);
  window.addEventListener("hashchange", stop);
  window.addEventListener("pagehide", stop);
  function stop() {
    unsubscribe();
    clearTimeout(expiry);
    document.removeEventListener("visibilitychange", stop);
    window.removeEventListener("hashchange", stop);
    window.removeEventListener("pagehide", stop);
  }
}

/** The native host coalesces this with the renderer's request for the same tunnel.
 * Do not hold a resolved forward across a sign-out, disconnection or policy change. */
export async function startPhoneConnection() {
  try {
    const bridge = window.desktopBridge;
    if (
      window.__pacFormFactor !== "phone" ||
      !bridge?.pac ||
      window.location.hash !== "#/pac/desktop"
    )
      return;
    const entered = window.localStorage.getItem(enteredKey);
    if (!entered) return;
    restorePhoneTab(entered);
    if (document.visibilityState !== "visible") return;
    const initialHash = window.location.hash;
    const current = () =>
      window.desktopBridge === bridge &&
      window.location.hash === initialHash &&
      document.visibilityState === "visible" &&
      window.localStorage.getItem(enteredKey) === entered;
    const connect = async () => {
      if (!current()) return;
      // Read the current catalog only after restore. A saved route or grant may
      // have been removed while the inventory was in flight.
      const raw = await bridge.getConnectionCatalog();
      const account = readPacSnapshot();
      if (
        !raw ||
        !account?.computersLoaded ||
        account.account.status !== "signed-in" ||
        account.computersError ||
        !current()
      )
        return;
      const computer = savedComputer(raw, entered, account);
      if (!computer || !canConnectUnasked(computer, readAcknowledged())) return;
      await bridge.ensureSshEnvironment(computer.target, { issuePairingToken: false });
    };
    await startPacSnapshot();
    if (!current()) return;
    if (restoring(readPacSnapshot())) {
      onRestored(() => void connect().catch(() => undefined));
      return;
    }
    await connect();
  } catch {
    // Startup is speculative. Never log catalog fragments or retry here.
  }
}
