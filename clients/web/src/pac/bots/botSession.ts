import type { EnvironmentId, ExecutionEnvironmentDescriptor } from "@t3tools/contracts";
import { botReloadBinding, isDesktopBotHome } from "@t3tools/pac-bridge/botReload";
import { APPS, COMPUTER_LINK, MAINTENANCE } from "@t3tools/pac-contracts";
import { readPacSnapshot } from "../account/pacAccountStore";
import { PacApi } from "../api";
import { bindPacApiScope } from "../cache/pacCache";
import { claimBotReload } from "./botReload";

export interface HomeSession {
  readonly path: string;
  readonly query?: string;
  readonly resumed?: boolean;
}

// The activity stream and BOTS warmup start together. Share both in-flight
// requests and recent valid sessions on this connection (server TTL is 12h).
// Never persist the session URL or share targeted links.
const SESSION_REUSE_MS = 5 * 60_000;
const opening = new WeakMap<PacApi, Promise<HomeSession>>();
const activeSessions = new WeakMap<
  PacApi,
  { readonly session: HomeSession; readonly at: number }
>();

export function invalidateBotSession(api: PacApi | null | undefined) {
  if (api) activeSessions.delete(api);
}

// Only a mounted desktop warmup may ask for a session during SSH preparation.
// The supervisor hands the same verified descriptor object to this attempt's
// prepared connection. A fresh descriptor, even on the same port, is a miss.
const waiting = new Set<EnvironmentId>();
const preparing = new WeakMap<
  ExecutionEnvironmentDescriptor,
  { api: PacApi; session: Promise<HomeSession | null> }
>();
const prepared = new WeakMap<PacApi, Promise<HomeSession | null>>();
// The Bot application uses its own HTTP session. It need not wait for a
// WebSocket ticket after this exact SSH descriptor and grant have passed.
let restoring: { api: PacApi; descriptor: ExecutionEnvironmentDescriptor; email: string } | null =
  null;

export function restoringBots(id: EnvironmentId) {
  const account = readPacSnapshot()?.account;
  return restoring?.descriptor.environmentId === id &&
    account?.status === "signed-in" &&
    account.user?.email === restoring.email
    ? restoring
    : null;
}

const backgroundChecks = new Set([
  MAINTENANCE.versions,
  APPS.catalog,
  COMPUTER_LINK.state,
  "/pac/omb/summary",
]);

export function awaitBotConnection(id: EnvironmentId) {
  waiting.add(id);
  return () => {
    waiting.delete(id);
  };
}

function requestSession(api: PacApi) {
  return api.post<HomeSession>("/pac/omb/session", {}, { signal: AbortSignal.timeout(30_000) });
}

async function reloadBinding(api: PacApi, id: string | null) {
  const account = readPacSnapshot()?.account;
  const authorization = api.connection.authorization;
  if (!id || account?.status !== "signed-in" || !account.user?.email || !authorization) return null;
  return botReloadBinding(account.user.email, id, authorization);
}

export async function watchBotReload(api: PacApi, id: string | null) {
  const watch = window.desktopBridge?.pac?.watchBotReload;
  if (!watch) return;
  const binding = await reloadBinding(api, id);
  if (binding) await watch({ binding, origin: new URL(api.connection.baseUrl).origin });
}

async function resumeBotSession(api: PacApi, id: EnvironmentId) {
  const binding = await reloadBinding(api, id);
  const saved = binding
    ? await claimBotReload(new URL(api.connection.baseUrl).origin, binding)
    : null;
  return saved ?? requestSession(api);
}

// A reload can finish checking the SSH host before the workspace mounts.
// Restrict that head start to the signed-in computer's ordinary BOTS view.
export function isBotReload(id: EnvironmentId, alias: string) {
  if (
    typeof window === "undefined" ||
    !window.desktopBridge?.pac?.takeBotReload ||
    !isDesktopBotHome(window.location.href)
  )
    return false;
  const snapshot = readPacSnapshot();
  if (
    snapshot?.account.status !== "signed-in" ||
    !snapshot.computersLoaded ||
    snapshot.computersError ||
    !snapshot.computers.some((computer) => computer.target.alias === alias)
  )
    return false;
  try {
    return localStorage.getItem("pac:entered-computer:v1") === id;
  } catch {
    return false;
  }
}

export function prepareBotSession(
  descriptor: ExecutionEnvironmentDescriptor,
  baseUrl: string,
  bearerToken: string,
  reload = false,
) {
  if (
    preparing.has(descriptor) ||
    (!reload && !waiting.has(descriptor.environmentId)) ||
    !/^http:\/\/127\.0\.0\.1:\d+\/?$/u.test(baseUrl)
  )
    return;
  const api = new PacApi({ baseUrl, authorization: `Bearer ${bearerToken}` });
  const session = (
    reload ? resumeBotSession(api, descriptor.environmentId) : requestSession(api)
  ).catch(() => null);
  const email = readPacSnapshot()?.account.user?.email;
  if (reload && email) {
    const active = { api, descriptor, email };
    bindPacApiScope(
      api,
      descriptor.environmentId,
      () => restoringBots(descriptor.environmentId)?.api ?? null,
    );
    prepared.set(api, session);
    restoring = active;
    window.setTimeout(() => {
      if (restoring === active) restoring = null;
    }, 5_000);
  }
  preparing.set(descriptor, { api, session });
  // An interrupted connection may never be published.
  window.setTimeout(() => preparing.delete(descriptor), 5_000);
}

export function adoptBotSession(api: PacApi, descriptor?: ExecutionEnvironmentDescriptor) {
  if (!descriptor) return;
  const candidate = preparing.get(descriptor);
  if (!candidate) return;
  preparing.delete(descriptor);
  if (
    api.connection.baseUrl !== candidate.api.connection.baseUrl ||
    api.connection.authorization !== candidate.api.connection.authorization
  )
    return;
  prepared.set(api, candidate.session);
  // Let the document and opening reads start before the rail's CORS
  // preflights fill the SSH forward. Don't wait for any network response.
  if (location.origin === "t3code://app") api.deferInitialReads(backgroundChecks, 40);
  window.setTimeout(() => prepared.delete(api), 5_000);
}

export function openBotSession(api: PacApi, signal: AbortSignal, botId?: string) {
  if (botId) return api.post<HomeSession>("/pac/omb/session", { botId }, { signal });
  const cached = activeSessions.get(api);
  if (cached && Date.now() - cached.at < SESSION_REUSE_MS) {
    return Promise.resolve(cached.session);
  }
  const pending = opening.get(api);
  if (pending) return pending;

  // Each caller checks its own signal before using the answer. Unmounting one
  // view must not abort a request another view still needs.
  const early = prepared.get(api);
  prepared.delete(api);
  const request = (
    early ? early.then((value) => value ?? requestSession(api)) : requestSession(api)
  ).then((session) => {
    if (session?.path && /^\/pac\/omb\/~s\/[\w-]+\/$/u.test(session.path)) {
      activeSessions.set(api, { session, at: Date.now() });
    }
    return session;
  });
  const session = request.finally(() => opening.delete(api));
  opening.set(api, session);
  return session;
}
