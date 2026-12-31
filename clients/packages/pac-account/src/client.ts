/**
 * Client for the PAC control plane's App API (`platform/control-plane/worker/routes/app.js`).
 * The caller supplies `fetch` and the current token. Retry state stays in memory.
 */
import { AccountEntry, trustError } from "./entry.ts";
import type { PkcePair } from "./pkce.ts";
import {
  PacAccountDataError,
  parseCloudAccess,
  parseCloudAccessKeys,
  parseComputerSecret,
  parseComputers,
  parsePendingComputers,
  parseConnectionStatus,
  parseDeviceInstallCommand,
  parseDeviceNodeGrant,
  parseDeviceNodes,
  parseNetworkNodes,
  parseRuntimeMode,
  parseUser,
  type PacCloudAccess,
  type PacCloudAccessKey,
  type PacComputer,
  type PacComputerSecret,
  type PacConnectionMode,
  type PacConnectionStatus,
  type PacDeviceInstallCommand,
  type PacDeviceNodeEntry,
  type PacDeviceNodeGrant,
  type PacNetworkNode,
  type PacRuntimeMode,
  type PacUser,
} from "./model.ts";
import {
  parseAccountDetails,
  parseComputerSnapshots,
  parseInvoices,
  parseSnapshotSchedule,
  type PacAccountComputer,
  type PacRuntimeChannel,
  type PacAccountDetails,
  type PacComputerSnapshots,
  type PacInvoices,
  type PacSnapshotSchedule,
  type PacSnapshotScheduleKind,
} from "./details.ts";
import {
  checkVpsChange,
  isIpv6Address,
  PAC_COMPUTER_POWER_ACTIONS,
  VPS_SERVICES,
  parseComputerCredentials,
  parseComputerPowerResult,
  parseComputerStatus,
  parseSoftRecovery,
  parseVpsMonitor,
  parseVpsOptions,
  parseVpsOverview,
  type PacVpsMonitor,
  type PacVpsOptions,
  type PacVpsOverview,
  type PacSoftAction,
  type PacSoftRecovery,
  type PacComputerCredentials,
  type PacComputerPowerAction,
  type PacComputerStatus,
} from "./status.ts";

// Stripe Checkout runs on its own host or on PAC's custom domain set in the Stripe dashboard.
const STRIPE_CHECKOUT_ORIGINS = new Set([
  "https://checkout.stripe.com",
  "https://pay.pac.computer",
]);

export type PacAccountFailure = "signed-out" | "unreachable" | "rejected";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Why signing in or reading the account failed, for hosts to tell the UI without English text. */
export type PacAccountErrorKind =
  | "browser"
  | "stale"
  | "expired"
  | "code"
  | "unreachable"
  | "intercepted"
  | "session";

export function accountErrorKind(cause: unknown): PacAccountErrorKind | undefined {
  if (!(cause instanceof PacAccountError)) return undefined;
  if (cause.failure === "signed-out") return "session";
  if (cause.code === "intercepted") return "intercepted";
  if (cause.code === "sign_in_expired") return "expired";
  if (cause.code === "sign_in_code") return "code";
  if (cause.failure === "unreachable" && cause.status === null) return "unreachable";
  return undefined;
}

// oxlint-disable-next-line effecttsgo/extends-native-error -- A promise-based client outside Effect.
export class PacAccountError extends Error {
  override readonly name = "PacAccountError";
  readonly failure: PacAccountFailure;
  readonly status: number | null;
  /** The control plane's machine-readable reason, where it names one ("device_held"). */
  readonly code: string | null;

  constructor(
    failure: PacAccountFailure,
    message: string,
    status: number | null = null,
    code: string | null = null,
  ) {
    super(message);
    this.failure = failure;
    this.status = status;
    this.code = code;
  }
}

export interface PacAccountClientOptions {
  readonly baseUrl: string;
  /** A second trusted HTTPS origin for the same account authority, set by the operator. */
  readonly fallbackBaseUrl?: string | undefined;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly token: () => string | null;
  readonly randomUUID?: () => string;
}

const REQUEST_TIMEOUT_MS = 20_000;
const ASSISTANCE_PATH = "/api/app/assistance";
const PRIVATE_VPS_PATH =
  /^\/api\/app\/hosts\/server-[a-zA-Z0-9-]+\/(?:space-identity$|credentials$|vps(?:\/|$))/u;
interface AccountRequestOptions {
  readonly tokenOverride?: string | undefined;
  readonly locale?: string | undefined;
}
type AssistanceSignal = Readonly<Record<string, string | true | Readonly<Record<string, string>>>>;

/** Local passcodes and saved-profile references must never reach the signaling service. */
function validAssistanceAccess(input: AssistanceSignal): boolean {
  if (Object.hasOwn(input, "passcode") || Object.hasOwn(input, "revision")) return false;
  const access = input.access;
  if (access === undefined) return true;
  if (input.action !== "create" && input.action !== "join") return false;
  if (typeof access !== "object" || !access || Object.keys(input).length !== 3) return false;
  const fields = Object.keys(access).length;
  if (access.type === "fixed") return fields === 2 && /^[a-f0-9]{64}$/u.test(access.verifier ?? "");
  if (access.type !== "contact") return false;
  return input.action === "create" ? fields === 2 && !!access.email : fields === 1;
}

const FIRST_ROUTE_TIMEOUT_MS = 4_000;
const INVENTORY_READ = /^\/api\/app\/(?:me|hosts(?:\?[^#]*)?|hosts\/[^/?]+\/connection)$/u;
const SECRET_READ = /^\/api\/app\/hosts\/[^/?]+\/secret\?deviceNode=1$/u;

function isConnectionRead(method: string, path: string): boolean {
  return method === "GET" && (INVENTORY_READ.test(path) || SECRET_READ.test(path));
}

function alternateOrigin(options: PacAccountClientOptions): string | null {
  if (!options.fallbackBaseUrl) return null;
  const url = new URL(options.fallbackBaseUrl);
  if (url.protocol !== "https:" || url.href !== `${url.origin}/`) {
    throw new Error("The PAC account fallback must be an HTTPS origin.");
  }
  return url.origin === new URL(options.baseUrl).origin ? null : url.origin;
}

interface RelayOffer {
  readonly url: string;
  readonly ticket: string;
  readonly expiresAt: number;
  readonly connectionRevision: number;
}

export interface PacRelayTicket extends RelayOffer {
  readonly regional?: RelayOffer;
}

export interface PacPreparedSecret extends PacComputerSecret {
  readonly relayTicket?: PacRelayTicket;
}

// Copy only fields allowed across the loopback broker boundary. Never pass the
// surrounding secret response or unrecognized properties to the SSH helper.
function parseRelayTicket(value: unknown, revision: number, now: number): PacRelayTicket | null {
  function read(input: unknown): RelayOffer | null {
    if (typeof input !== "object" || input === null) return null;
    const t = input as Record<string, unknown>;
    if (
      typeof t.url !== "string" ||
      typeof t.ticket !== "string" ||
      !t.ticket ||
      t.ticket.length > 2048 ||
      t.connectionRevision !== revision ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      typeof t.expiresAt !== "number" ||
      !Number.isSafeInteger(t.expiresAt) ||
      t.expiresAt <= now
    )
      return null;
    try {
      const url = new URL(t.url);
      if (url.protocol !== "wss:" || url.href !== `wss://${url.host}/relay`) return null;
      return {
        url: url.href,
        ticket: t.ticket,
        connectionRevision: revision,
        expiresAt: t.expiresAt,
      };
    } catch {
      return null;
    }
  }
  const primary = read(value);
  if (!primary) return null;
  const regional = read((value as Record<string, unknown>).regional);
  return regional && regional.ticket !== primary.ticket && regional.url !== primary.url
    ? { ...primary, regional }
    : primary;
}

/** Native SSH clients try one route at a time, with a separate one-use ticket for each. */
export function relayCandidates(
  value: unknown,
  revision: number,
  now: number,
  preferPrimary = false,
) {
  const primary = parseRelayTicket(value, revision, now);
  if (!primary) return [];
  const offers = primary.regional ? [primary.regional, primary] : [primary];
  if (preferPrimary) offers.reverse();
  return offers.map(({ url, ticket }, index) => ({
    url,
    ticket,
    timeoutMs: offers.length === 2 && index === 0 ? 6_000 : 30_000,
  }));
}

/** The App ticks every 3s. An offline computer must not keep every account read at that rate. */
export class PacComputerPoll {
  #next = 0;
  #fastUntil = 0;
  #retryDelay = 0;

  due(computers: ReadonlyArray<PacComputer>, now: number): boolean {
    return (
      now >= this.#next ||
      (this.#retryDelay === 0 &&
        now < this.#fastUntil &&
        computers.some((host) => host.connectionState !== "ready"))
    );
  }

  started(now: number): void {
    this.#next = now + 30_000;
  }

  succeeded(): void {
    this.#retryDelay = 0;
  }

  failed(now: number, cause: unknown): void {
    // Back off immediately for explicit server refusals. Give a transient outage a quick retry.
    this.#retryDelay =
      cause instanceof PacAccountError &&
      cause.failure === "unreachable" &&
      cause.status !== 429 &&
      cause.code !== "connection_busy"
        ? Math.min(30_000, this.#retryDelay * 2 || 3_000)
        : 30_000;
    this.#next = now + this.#retryDelay;
  }

  policyChanged(now: number): void {
    this.#fastUntil = now + 60_000;
    this.#next = 0;
  }
}

export class PacAccountClient {
  readonly #options: PacAccountClientOptions;
  readonly #alternate: string | null;
  readonly #entry: AccountEntry;
  readonly #reads = new Map<string, { token: string; pending: Promise<unknown> }>();
  #topUp: { token: string; id: string } | undefined;
  #preferred: string;

  constructor(options: PacAccountClientOptions) {
    this.#options = options;
    this.#entry = new AccountEntry(options.fetch);
    this.#alternate = alternateOrigin(options);
    this.#preferred = options.baseUrl;
  }

  /** The page the system browser opens to sign in; it ends on `<scheme>://app/account/callback`. */
  authorizeUrl(challenge: string, scheme: string): string {
    return this.#authorizeUrl(this.#options.baseUrl, challenge, scheme);
  }

  #authorizeUrl(base: string, challenge: string, scheme: string): string {
    const url = new URL("/api/app/authorize", base);
    url.searchParams.set("challenge", challenge);
    url.searchParams.set("scheme", scheme);
    return url.toString();
  }

  /**
   * The browser, copied link and single-use exchange stay on the same trusted origin. A host with
   * a field for it sets `codeEntry`: the page then also shows a short code `exchange` accepts.
   */
  async beginSignIn(
    pair: Promise<PkcePair>,
    scheme: string,
    method?: "google" | "other",
    codeEntry = false,
  ) {
    // Only the primary site has a Google callback. The alternate advertises email login.
    const [{ challenge, verifier }, base] = await Promise.all([
      pair,
      method === "google"
        ? this.#options.baseUrl
        : this.#entry.login(this.#options.baseUrl, this.#alternate),
    ]);
    const authorize = new URL(this.#authorizeUrl(base, challenge, scheme));
    if (codeEntry) authorize.searchParams.set("entry", "code");
    let url = authorize;
    if (method && base === this.#options.baseUrl) {
      url = new URL(method === "google" ? "/api/auth/google/start" : "/login?switch=1", base);
      url.searchParams.set("return", authorize.pathname + authorize.search);
    }
    return {
      url: url.href,
      exchange: (code: string, device: string) => this.#exchange(base, { code, verifier, device }),
    };
  }

  exchangeCode(input: {
    readonly code: string;
    readonly verifier: string;
    readonly device: string;
  }): Promise<{ readonly token: string; readonly user: PacUser }> {
    return this.#exchange(this.#options.baseUrl, input);
  }

  async #exchange(base: string, input: { code: string; verifier: string; device: string }) {
    const body = await this.#send(
      base,
      REQUEST_TIMEOUT_MS,
      "POST",
      "/api/app/token",
      null,
      input,
    ).catch((cause: unknown) => {
      // The control plane refuses a code that is too old, already used or from another attempt.
      // It names a refused short code itself, because the person can type that one again.
      if (cause instanceof PacAccountError && cause.failure === "rejected" && cause.status === 400)
        throw new PacAccountError("rejected", cause.message, 400, cause.code ?? "sign_in_expired");
      throw cause;
    });
    const token =
      typeof body === "object" && body !== null ? (body as { token?: unknown }).token : undefined;
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/u.test(token)) {
      throw new PacAccountError("rejected", "The sign-in answer has no token.");
    }
    const user = parseUser(body);
    if (this.#options.token() === null) this.#preferred = base;
    return { token, user };
  }

  async me(token?: string): Promise<PacUser> {
    return parseUser(
      await this.#request("GET", "/api/app/me", undefined, { tokenOverride: token }),
    );
  }

  async markOnboardingComplete(email: string): Promise<void> {
    await this.#request("POST", "/api/app/onboarding/complete", { email });
  }

  async computers(): Promise<ReadonlyArray<PacComputer>> {
    return parseComputers(await this.#request("GET", "/api/app/hosts"));
  }

  /** The App's list, including the profile at launch and device nodes for nodeless clients. */
  async computerList(options: { user?: boolean; nodes?: boolean; legacyStatus?: boolean } = {}) {
    const token = this.#options.token();
    const query = new URLSearchParams("status=1");
    if (options.user) query.set("user", "1");
    if (options.nodes) query.set("nodes", "1");
    const path = `/api/app/hosts?${query.toString()}`;
    const body = await this.#request("GET", path);
    const hosts = parseComputers(body);
    if (token !== this.#options.token())
      throw new PacAccountError("rejected", "The account changed.");
    // Older servers return only hosts. Run their fallback reads in parallel, preserving 401.
    const optional = (cause: unknown) => {
      if (cause instanceof PacAccountError && cause.failure === "signed-out") throw cause;
      return null;
    };
    const readNodes = async () => {
      if (!options.nodes) return null;
      if (typeof body === "object" && body !== null && "nodes" in body)
        return body.nodes === null ? null : parseNetworkNodes(body);
      return this.networkNodes();
    };
    const readUser = async () => {
      if (!options.user) return null;
      if (typeof body === "object" && body !== null && "user" in body) return parseUser(body);
      return this.me();
    };
    const [computers, nodes, user] = await Promise.all([
      Promise.all(
        hosts.map(async (computer) => {
          if (computer.lastSeen !== undefined || options.legacyStatus === false) return computer;
          const status = await this.connectionStatus(computer.id).catch(optional);
          if (
            !status ||
            status.id !== computer.id ||
            (status.connectionRevision ?? 0) < (computer.connectionRevision ?? 0)
          )
            return computer;
          return { ...computer, ...status };
        }),
      ),
      readNodes().catch(optional),
      readUser().catch(optional),
    ]);
    if (token !== this.#options.token())
      throw new PacAccountError("rejected", "The account changed.");
    return { computers, nodes, user, pending: parsePendingComputers(body) };
  }

  async secret(computerId: string, prepareRevision?: number): Promise<PacPreparedSecret> {
    const base = `/api/app/hosts/${encodeURIComponent(computerId)}`;
    // A ticket POST can't be replayed on another origin. Preserve read failover when
    // an operator configured two account endpoints, and use GET for legacy servers.
    if (prepareRevision === undefined || this.#alternate) {
      return parseComputerSecret(await this.#request("GET", `${base}/secret?deviceNode=1`));
    }
    const token = this.#options.token();
    const body = await this.#request("POST", `${base}/prepare`, {
      connectionRevision: prepareRevision,
    });
    if (token !== this.#options.token())
      throw new PacAccountError("rejected", "The account changed.");
    const secret = parseComputerSecret(body);
    if (secret.connectionRevision !== prepareRevision)
      throw new PacAccountError("rejected", "Connection policy changed.", 409);
    if (
      !secret.relay ||
      (secret.route.mode === "gateway" && secret.route.hop) ||
      typeof body !== "object" ||
      body === null ||
      !("relayTicket" in body)
    )
      return secret;
    const relayTicket = parseRelayTicket(body.relayTicket, prepareRevision, 0);
    if (!relayTicket) throw new PacAccountError("rejected", "Invalid relay ticket.");
    return { ...secret, relayTicket };
  }

  async relayTicket(
    computerId: string,
    connectionRevision: number,
    recovery?: { readonly canResume: () => boolean },
  ): Promise<unknown> {
    if (recovery && this.#alternate) {
      // The network may have changed since login. Select an authorized
      // endpoint with the existing failover-safe read, never by racing POSTs.
      const token = this.#options.token();
      const status = await this.connectionStatus(computerId);
      if (
        status.id !== computerId ||
        status.connectionRevision !== connectionRevision ||
        this.#options.token() !== token ||
        !recovery.canResume()
      ) {
        throw new PacAccountError("rejected", "The relay connection changed.", 409);
      }
    }
    return this.#request("POST", `/api/app/hosts/${encodeURIComponent(computerId)}/relay-ticket`, {
      connectionRevision,
    });
  }

  async connectionStatus(computerId: string): Promise<PacConnectionStatus> {
    return parseConnectionStatus(
      await this.#request("GET", `/api/app/hosts/${encodeURIComponent(computerId)}/connection`),
    );
  }

  async setConnectionMode(
    computerId: string,
    mode: PacConnectionMode,
    expectedRevision?: number,
  ): Promise<PacConnectionStatus> {
    return parseConnectionStatus(
      await this.#request("POST", `/api/app/hosts/${encodeURIComponent(computerId)}/connection`, {
        mode,
        expectedRevision,
      }),
    );
  }

  /** `null` removes the ceiling. */
  async setMaxRuntimeMode(
    computerId: string,
    maxRuntimeMode: PacRuntimeMode | null,
  ): Promise<PacRuntimeMode | null> {
    const body = await this.#request(
      "POST",
      `/api/app/hosts/${encodeURIComponent(computerId)}/policy`,
      { maxRuntimeMode },
    );
    return parseRuntimeMode((body as { maxRuntimeMode?: unknown }).maxRuntimeMode);
  }

  /** Subscriptions and computers with plan, spec and region; which services are configured. */
  async profile(input: {
    readonly action: string;
    readonly target?: string | undefined;
    readonly value?: string | boolean | undefined;
  }) {
    return input.action === "read"
      ? this.#request("GET", "/api/app/profile")
      : this.#request("POST", "/api/app/profile", input);
  }

  async details(): Promise<PacAccountDetails> {
    return parseAccountDetails(await this.#request("GET", "/api/app/account"));
  }

  async apiUsage(days: 1 | 7 | 30) {
    return this.#request("GET", "/api/app/router/usage?days=" + days);
  }

  async apiBalance() {
    const value = await this.#request("GET", "/api/app/memory");
    const credit = value as Record<string, unknown> | null;
    const { state, limitUsd, spentUsd, remainingUsd, priceCents, creditCents, canBuy } =
      credit ?? {};
    const amount = (n: unknown): n is number =>
      typeof n === "number" && Number.isFinite(n) && n >= 0;
    if (
      (state !== "active" && state !== "exhausted") ||
      !amount(limitUsd) ||
      !amount(spentUsd) ||
      !amount(remainingUsd) ||
      remainingUsd > limitUsd ||
      typeof canBuy !== "boolean" ||
      !amount(creditCents) ||
      !Number.isSafeInteger(creditCents) ||
      creditCents === 0 ||
      !amount(priceCents) ||
      !Number.isSafeInteger(priceCents) ||
      priceCents < creditCents
    ) {
      throw new PacAccountError("rejected", "Invalid API balance.");
    }
    return { state, limitUsd, spentUsd, remainingUsd, priceCents, canBuy } as const;
  }

  async apiCheckout(locale?: string): Promise<string> {
    const token = this.#options.token();
    if (!token) throw new PacAccountError("signed-out", "Sign in to PAC first.", 401);
    // A lost response may already have created a Checkout session. Keep the same
    // intent across manual retries until the URL is delivered or the session ends.
    if (this.#topUp?.token !== token) {
      this.#topUp = {
        token,
        // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- This shared native client runs without an Effect runtime.
        id: (this.#options.randomUUID?.() ?? crypto.randomUUID()).toLowerCase(),
      };
    }
    const intent = this.#topUp;
    const finish = () => {
      if (this.#topUp === intent) this.#topUp = undefined;
    };
    let result: unknown;
    try {
      result = await this.#request(
        "POST",
        "/api/app/memory/checkout",
        {
          checkoutIntentId: intent.id,
        },
        { locale },
      );
    } catch (error) {
      if (
        error instanceof PacAccountError &&
        (error.failure === "signed-out" ||
          error.code === "router_intent_closed" ||
          error.code === "router_intent_conflict")
      )
        finish();
      throw error;
    }
    if (result && typeof result === "object" && "sessionId" in result) {
      finish();
      throw new PacAccountError("rejected", "Check your previous top-up before paying again.");
    }
    if (
      result &&
      typeof result === "object" &&
      "url" in result &&
      typeof result.url === "string" &&
      STRIPE_CHECKOUT_ORIGINS.has(new URL(result.url).origin)
    ) {
      finish();
      return result.url;
    }
    throw new PacAccountError("rejected", "Invalid checkout URL.");
  }

  async invoices(): Promise<PacInvoices> {
    return parseInvoices(await this.#request("GET", "/api/app/invoices"));
  }

  async renameComputer(computerId: string, label: string): Promise<PacAccountComputer> {
    return this.#changeComputer(computerId, "label", { label });
  }

  /** Whether this computer also installs ACO development builds. */
  async setRuntimeChannel(
    computerId: string,
    channel: PacRuntimeChannel,
  ): Promise<PacAccountComputer> {
    return this.#changeComputer(computerId, "runtime-channel", { channel });
  }

  async #changeComputer(
    computerId: string,
    setting: string,
    input: Record<string, unknown>,
  ): Promise<PacAccountComputer> {
    const body = await this.#request("POST", `${this.#computerPath(computerId)}/${setting}`, input);
    const parsed = parseAccountDetails({
      computers: [body],
      billing: { available: false },
      email: { available: false },
    }).computers[0];
    if (!parsed) throw new PacAccountError("rejected", "The changed computer is missing.");
    return parsed;
  }

  /** 同账号云电脑互联: whether `sourceId` may connect to `targetId`. The control plane checks both owners. */
  async setComputerLink(sourceId: string, targetId: string, linked: boolean): Promise<void> {
    if (![sourceId, targetId].every((id) => /^server-[A-Za-z0-9-]+$/u.test(id)))
      throw new PacAccountDataError("A purchased computer is required.");
    await this.#request(
      linked ? "POST" : "DELETE",
      `${this.#computerPath(sourceId)}/links/${encodeURIComponent(targetId)}`,
      {},
    );
  }

  #vpsPath(computerId: string): string {
    if (!/^server-[A-Za-z0-9-]+$/u.test(computerId))
      throw new PacAccountDataError("A purchased computer is required.");
    return `${this.#computerPath(computerId)}/vps`;
  }

  /** Shared Electron and iPad boundary. The renderer never chooses an origin or a provider URL. */
  async vpsRequest(input: unknown): Promise<unknown> {
    const invalid = () => new PacAccountDataError("Invalid VPS request.");
    if (!isRecord(input)) throw invalid();
    const { computerId, path, method, body } = input;
    if (typeof computerId !== "string" || typeof path !== "string") throw invalid();
    const base = this.#vpsPath(computerId);
    const service = VPS_SERVICES.some((name) => path === "/" + name);
    if (method === "GET" && body === undefined) {
      if (path === "") return this.vpsOverview(computerId);
      if (path === "/options") return this.vpsOptions(computerId);
      if (path === "/monitor") return this.vpsMonitor(computerId);
      if (path === "/snapshots")
        return parseComputerSnapshots(await this.#request("GET", base + path));
      if (service) return this.#request("GET", base + path);
    }
    if (body !== undefined && !isRecord(body)) throw invalid();
    const snapshot = /^\/snapshots\/([a-zA-Z0-9_-]{1,80})$/u.exec(path)?.[1];
    if (method === "PATCH" && snapshot && typeof body?.name === "string")
      return this.renameVpsSnapshot(computerId, snapshot, body.name);
    if (method === "DELETE") {
      if (snapshot) return parseComputerSnapshots(await this.#request("DELETE", base + path, {}));
      if (path !== "/ptr" || typeof body?.ip !== "string") throw invalid();
      await this.deleteVpsIpv6Ptr(computerId, body.ip);
      return { ok: true };
    }
    if (method !== "POST") throw invalid();
    if (service) {
      const locale =
        path === "/changes" && body?.action === "checkout" && typeof input.locale === "string"
          ? input.locale
          : undefined;
      return this.#request("POST", base + path, body ?? {}, { locale });
    }
    if (path === "/snapshots" || /^\/snapshots\/[a-zA-Z0-9_-]{1,80}\/restore$/u.test(path))
      return parseComputerSnapshots(await this.#request("POST", base + path, body ?? {}));
    if (path === "/snapshot-schedule" && body)
      return parseSnapshotSchedule(await this.#request("POST", base + path, body));
    if (PAC_COMPUTER_POWER_ACTIONS.some((action) => path === "/" + action)) {
      const result = await this.#request("POST", base + path, { operationId: body?.operationId });
      checkVpsChange(result);
      return { ok: true, status: parseComputerPowerResult(result, computerId) };
    }
    if (path === "/monitor" && typeof body?.email === "boolean")
      return this.setVpsMonitorEmail(computerId, body.email);
    if (path === "/display-name" && typeof body?.displayName === "string")
      await this.setVpsDisplayName(computerId, body.displayName);
    else if (path === "/reset-password")
      await this.resetVpsPassword(
        computerId,
        typeof body?.password === "string" ? body.password : undefined,
      );
    else if (path === "/ptr" && typeof body?.ip === "string" && typeof body.ptr === "string")
      await this.setVpsPtr(computerId, body.ip, body.ptr);
    else throw invalid();
    return { ok: true };
  }

  async vpsOverview(computerId: string): Promise<PacVpsOverview> {
    return parseVpsOverview(await this.#request("GET", this.#vpsPath(computerId)), computerId);
  }

  async vpsOptions(computerId: string): Promise<PacVpsOptions> {
    return parseVpsOptions(await this.#request("GET", `${this.#vpsPath(computerId)}/options`));
  }

  /** Updates both the provider display name and the PAC label. */
  async setVpsDisplayName(computerId: string, displayName: string): Promise<void> {
    checkVpsChange(
      await this.#request("POST", `${this.#vpsPath(computerId)}/display-name`, { displayName }),
    );
  }

  async resetVpsPassword(computerId: string, password?: string): Promise<void> {
    try {
      checkVpsChange(
        await this.#request("POST", `${this.#vpsPath(computerId)}/reset-password`, { password }),
      );
    } catch (cause) {
      // Preserve control-plane refusal messages, but never relay reflected secrets to IPC or logs.
      if (password && cause instanceof PacAccountError)
        throw new PacAccountError(
          cause.failure,
          cause.message.replaceAll(password, "[redacted]"),
          cause.status,
        );
      throw cause;
    }
  }

  async setVpsPtr(computerId: string, ip: string, ptr: string): Promise<void> {
    checkVpsChange(await this.#request("POST", `${this.#vpsPath(computerId)}/ptr`, { ip, ptr }));
  }

  async deleteVpsIpv6Ptr(computerId: string, ip: string): Promise<void> {
    if (!isIpv6Address(ip)) throw new PacAccountDataError("An IPv6 address is required.");
    checkVpsChange(await this.#request("DELETE", `${this.#vpsPath(computerId)}/ptr`, { ip }));
  }

  async renameVpsSnapshot(
    computerId: string,
    snapshotId: string,
    name: string,
  ): Promise<PacComputerSnapshots> {
    if (!/^[A-Za-z0-9_-]{1,80}$/u.test(snapshotId))
      throw new PacAccountDataError("Invalid snapshot ID.");
    return parseComputerSnapshots(
      await this.#request("PATCH", `${this.#vpsPath(computerId)}/snapshots/${snapshotId}`, {
        name,
      }),
    );
  }

  async vpsMonitor(computerId: string): Promise<PacVpsMonitor> {
    return parseVpsMonitor(await this.#request("GET", `${this.#vpsPath(computerId)}/monitor`));
  }

  async setVpsMonitorEmail(computerId: string, email: boolean): Promise<PacVpsMonitor> {
    return parseVpsMonitor(
      await this.#request("POST", `${this.#vpsPath(computerId)}/monitor`, { email }),
      email,
    );
  }

  async snapshots(computerId: string): Promise<PacComputerSnapshots> {
    return parseComputerSnapshots(
      await this.#request("GET", `${this.#computerPath(computerId)}/snapshots`),
    );
  }

  async createSnapshot(computerId: string, name: string | null): Promise<PacComputerSnapshots> {
    return parseComputerSnapshots(
      await this.#request(
        "POST",
        `${this.#computerPath(computerId)}/snapshots`,
        name === null ? {} : { name },
      ),
    );
  }

  async restoreSnapshot(computerId: string, snapshotId: string): Promise<PacComputerSnapshots> {
    return parseComputerSnapshots(
      await this.#request(
        "POST",
        `${this.#computerPath(computerId)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
        {},
      ),
    );
  }

  async deleteSnapshot(computerId: string, snapshotId: string): Promise<PacComputerSnapshots> {
    return parseComputerSnapshots(
      await this.#request(
        "DELETE",
        `${this.#computerPath(computerId)}/snapshots/${encodeURIComponent(snapshotId)}`,
        {},
      ),
    );
  }

  async setSnapshotSchedule(
    computerId: string,
    schedule: PacSnapshotScheduleKind,
    minuteUtc: number,
  ): Promise<PacSnapshotSchedule> {
    return parseSnapshotSchedule(
      await this.#request("POST", `${this.#computerPath(computerId)}/snapshot-schedule`, {
        schedule,
        minuteUtc,
      }),
    );
  }

  // Memory only. ACO still checks revocation with the account service on every use.
  readonly #spaceGrants = new Map<
    string,
    { login: string; until: number; grant: Promise<string> }
  >();

  async issueSpaceGrant(computerId: string, challenge: string): Promise<string> {
    if (!/^server-[A-Za-z0-9-]+$/.test(computerId) || !/^[a-f0-9]{64}$/.test(challenge))
      throw new PacAccountDataError("Invalid Space challenge.");
    const login = this.#options.token();
    if (!login) throw new PacAccountError("signed-out", "Sign in to PAC first.", 401);
    // oxlint-disable-next-line effecttsgo/global-date -- Grant deadlines include device sleep.
    const now = Date.now();
    const key = computerId + ":" + challenge;
    const existing = this.#spaceGrants.get(key);
    if (existing?.login === login && existing.until > now) return existing.grant;
    if (this.#spaceGrants.size >= 32) this.#spaceGrants.clear();
    const grant = this.#request("POST", this.#computerPath(computerId) + "/space-identity", {
      challenge,
    }).then((body) => {
      if (!isRecord(body) || typeof body.grant !== "string" || !/^[a-f0-9]{64}$/.test(body.grant))
        throw new PacAccountDataError("Invalid Space grant.");
      return body.grant;
    });
    this.#spaceGrants.set(key, { login, until: now + 240_000, grant });
    try {
      return await grant;
    } catch (error) {
      if (this.#spaceGrants.get(key)?.grant === grant) this.#spaceGrants.delete(key);
      throw error;
    }
  }

  /** The provider's power state, the last heartbeat with its readings, and what may be done now. */
  async computerStatus(computerId: string): Promise<PacComputerStatus> {
    return parseComputerStatus(
      await this.#request("GET", `${this.#computerPath(computerId)}/status`),
      computerId,
    );
  }

  /** Starts, shuts down, powers off, restarts or boots the rescue system; answers the new status. */
  async computerPower(
    computerId: string,
    action: PacComputerPowerAction,
    operationId?: string,
  ): Promise<PacComputerStatus> {
    return parseComputerPowerResult(
      await this.#request("POST", `${this.#computerPath(computerId)}/power`, {
        action,
        operationId,
      }),
      computerId,
    );
  }

  async recoverComputer(
    computerId: string,
    action: PacSoftAction,
    operationId: string,
  ): Promise<PacSoftRecovery> {
    const result = parseSoftRecovery(
      await this.#request("POST", `${this.#computerPath(computerId)}/recovery`, {
        action,
        operationId,
      }),
    );
    if (result.operation?.id !== operationId || result.operation.action !== action)
      throw new PacAccountDataError("Mismatched recovery result.");
    return result;
  }

  /** The root login of the computer, for its rescue system. */
  async computerCredentials(computerId: string): Promise<PacComputerCredentials> {
    return parseComputerCredentials(
      await this.#request("GET", `${this.#computerPath(computerId)}/credentials`),
    );
  }

  #computerPath(computerId: string): string {
    return `/api/app/hosts/${encodeURIComponent(computerId)}`;
  }

  /**
   * Registers this install's device node and gets a one-time key to join the account network.
   * With `machineId`, an install on a machine the account already knows takes that device's
   * record over instead of adding one; `takeover: false` is refused ("device_held") then.
   */
  async registerDeviceNode(input: {
    readonly installId: string;
    readonly name: string;
    readonly os: "darwin" | "linux" | "windows";
    readonly machineId?: string | null;
    readonly takeover?: boolean;
    /** The node joins as a new one: the network drops what it still holds under its name. */
    readonly fresh?: boolean;
    /** This App rejoins by itself when the account's network changes (`PacCloudAccess.network`). */
    readonly followsNetwork?: boolean;
  }): Promise<PacDeviceNodeGrant> {
    return parseDeviceNodeGrant(await this.#request("POST", "/api/app/tailnet/device", input));
  }

  async deviceNodes(): Promise<ReadonlyArray<PacDeviceNodeEntry>> {
    return parseDeviceNodes(await this.#request("GET", "/api/app/tailnet/devices"));
  }

  /** Unlike account inventory, a signal is short-lived, never retried or shared across logins. */
  async assistance(input: AssistanceSignal, signal?: AbortSignal): Promise<unknown> {
    const token = this.#options.token();
    if (!token) throw new PacAccountError("signed-out", "Sign in to PAC first.", 401);
    try {
      signal?.throwIfAborted();
      if (!validAssistanceAccess(input)) throw new Error("Invalid assistance request.");
      const result = await this.#send(
        this.#preferred,
        REQUEST_TIMEOUT_MS,
        "POST",
        ASSISTANCE_PATH,
        token,
        input,
        { signal },
      );
      if (
        signal?.aborted ||
        this.#options.token() !== token ||
        JSON.stringify(result).includes(token)
      )
        throw new PacAccountError("rejected", "Invalid assistance response.");
      return result;
    } catch (cause) {
      // Server error text and transport details may include bearer or signaling credentials.
      const error =
        cause instanceof PacAccountError && this.#options.token() === token && !signal?.aborted
          ? cause
          : null;
      throw new PacAccountError(
        error?.failure ?? "rejected",
        "Assistance unavailable.",
        error?.status,
      );
    }
  }

  /** With `installId`, only while that install still holds the device's record. */
  async removeDeviceNode(deviceId: string, installId?: string): Promise<void> {
    const query = installId === undefined ? "" : `?install=${encodeURIComponent(installId)}`;
    // An empty JSON body: the control plane answers 415 to a write without one.
    await this.#request(
      "DELETE",
      `/api/app/tailnet/devices/${encodeURIComponent(deviceId)}${query}`,
      {},
    );
  }

  /** The account's device nodes as the network has them: online, last seen, leftovers included. */
  async networkNodes(): Promise<ReadonlyArray<PacNetworkNode>> {
    return parseNetworkNodes(await this.#request("GET", "/api/app/tailnet/nodes"));
  }

  /** A one-time command that registers a computer without the App as a device of the account. */
  async deviceInstallCommand(): Promise<PacDeviceInstallCommand> {
    return parseDeviceInstallCommand(await this.#request("POST", "/api/app/tailnet/enroll", {}));
  }

  /** Removes an offline device's node from the account network, and its registration with it. */
  async removeNetworkNode(nodeId: string): Promise<void> {
    await this.#request("DELETE", `/api/app/tailnet/nodes/${encodeURIComponent(nodeId)}`, {});
  }

  /** The account's cloud computers that may open SSH sessions on this device, with their keys. */
  async cloudAccessKeys(deviceId: string): Promise<ReadonlyArray<PacCloudAccessKey>> {
    return parseCloudAccessKeys(
      await this.#request(
        "GET",
        `/api/app/tailnet/devices/${encodeURIComponent(deviceId)}/cloud-keys`,
      ),
    );
  }

  /**
   * The cloud computers that may come into this device, and the way to each one behind the privacy
   * gateway (with the hop credentials) once the device sent its channel key and opted in.
   */
  async cloudAccess(deviceId: string): Promise<PacCloudAccess> {
    return parseCloudAccess(
      await this.#request(
        "GET",
        `/api/app/tailnet/devices/${encodeURIComponent(deviceId)}/cloud-keys`,
      ),
    );
  }

  /** Tells the account how its cloud computers reach this device over SSH, and whether they may. */
  async publishDeviceSsh(
    deviceId: string,
    input: {
      readonly installId: string;
      readonly gatewayEnabled?: boolean;
      /** The node's own channel key: with it the node keeps the privacy-gateway channel itself. */
      readonly gatewayKey?: string;
      readonly hostKey: string;
      readonly user: string;
      readonly enabled: boolean;
      /** This App rejoins by itself when the account's network changes. */
      readonly followsNetwork?: boolean;
    },
  ): Promise<void> {
    await this.#request(
      "PUT",
      `/api/app/tailnet/devices/${encodeURIComponent(deviceId)}/ssh`,
      input,
    );
  }

  /** Phone push (control plane worker/push.js): one token per App sign-in and platform. */
  async registerPushDevice(input: {
    platform: "ios" | "android";
    token: string;
    environment?: "sandbox" | "production";
    bundleId?: string;
  }): Promise<void> {
    await this.#request("POST", "/api/app/push-device", input);
  }

  async unregisterPushDevice(): Promise<void> {
    await this.#request("DELETE", "/api/app/push-device", {});
  }

  async signOut(): Promise<void> {
    this.#topUp = undefined;
    this.#spaceGrants.clear();
    const logout = this.#request("POST", "/api/app/logout", {});
    // A delayed reply must not reset the route of the next sign-in.
    this.#preferred = this.#options.baseUrl;
    await logout;
  }

  async #request(
    method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
    path: string,
    body?: unknown,
    options: AccountRequestOptions = {},
  ): Promise<unknown> {
    const { tokenOverride } = options;
    const token = tokenOverride ?? this.#options.token();
    if (token === null) {
      throw new PacAccountError("signed-out", "Sign in to PAC first.", 401);
    }
    // A foreground refresh can overlap the background poll. Join only identical,
    // still-running reads, never secrets or tickets. Writes fence both sides of a read.
    const share = method === "GET" && tokenOverride === undefined && INVENTORY_READ.test(path);
    if (method !== "GET") this.#reads.clear();
    const prior = share ? this.#reads.get(path) : undefined;
    const pending =
      prior?.token === token
        ? prior.pending
        : this.#requestOrigin(method, path, token, body, options);
    if (share && pending !== prior?.pending) this.#reads.set(path, { token, pending });
    const stale = () => tokenOverride === undefined && token !== this.#options.token();
    try {
      const payload = await pending;
      if (stale()) throw new PacAccountError("rejected", "The account changed.");
      return payload;
    } catch (error) {
      // A late 401 for the previous login must not clear the new account.
      if (error instanceof PacAccountError && error.failure === "signed-out" && stale())
        throw new PacAccountError("rejected", "The account changed.");
      throw error;
    } finally {
      if (method !== "GET") this.#reads.clear();
      else if (share && this.#reads.get(path)?.pending === pending) this.#reads.delete(path);
    }
  }

  async #requestOrigin(
    method: string,
    path: string,
    token: string,
    body: unknown,
    { tokenOverride, locale }: AccountRequestOptions,
  ): Promise<unknown> {
    const first = this.#preferred;
    const second =
      isConnectionRead(method, path) && this.#alternate
        ? first === this.#alternate
          ? this.#options.baseUrl
          : this.#alternate
        : null;
    const start = performance.now();
    try {
      return await this.#send(
        first,
        second ? FIRST_ROUTE_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
        method,
        path,
        token,
        body,
        { alternate: second, locale },
      );
    } catch (error) {
      // Never repeat a mutation, a refusal, a rate limit, or a request from a previous login.
      const left = REQUEST_TIMEOUT_MS - Math.ceil(performance.now() - start);
      if (
        !second ||
        left <= 0 ||
        !(error instanceof PacAccountError) ||
        error.failure !== "unreachable" ||
        error.status === 429 ||
        error.code === "connection_busy" ||
        error.code === "transport_policy" ||
        trustError(error) ||
        (tokenOverride === undefined && token !== this.#options.token())
      )
        throw error;
      const payload = await this.#send(second, left, method, path, token, body, { locale });
      if (this.#preferred === first && token === this.#options.token()) this.#preferred = second;
      return payload;
    }
  }

  async #send(
    base: string,
    timeout: number,
    method: string,
    path: string,
    token: string | null,
    body: unknown,
    {
      alternate,
      signal,
      locale,
    }: {
      alternate?: string | null;
      signal?: AbortSignal | undefined;
      locale?: string | undefined;
    } = {},
  ): Promise<unknown> {
    let response: Response;
    let text: string;
    try {
      const url = new URL(path, base).toString();
      const init: RequestInit & { signal: AbortSignal } = {
        method,
        redirect: "error",
        headers: {
          Accept: "application/json",
          // Only forward a single UI tag from the native bridge, never arbitrary headers.
          ...(locale && /^[a-z]{2}(?:-[A-Z]{2})?$/u.test(locale)
            ? { "Accept-Language": locale }
            : {}),
          ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(path === ASSISTANCE_PATH || PRIVATE_VPS_PATH.test(path)
          ? { cache: "no-store", credentials: "omit" }
          : {}),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
          : AbortSignal.timeout(timeout),
      };
      ({ response, text } = await this.#entry.read(url, init, alternate));
      if (
        (path === ASSISTANCE_PATH || path.endsWith("/space-identity")) &&
        (response.redirected || (response.url && response.url !== url))
      ) {
        throw new Error("The account endpoint changed.");
      }
    } catch (cause) {
      throw new PacAccountError(
        "unreachable",
        `PAC could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`,
        null,
        trustError(cause) ? "transport_policy" : null,
      );
    }
    let payload: unknown = null;
    try {
      payload = text === "" ? null : JSON.parse(text);
    } catch {
      if (response.ok) {
        // A network gateway that intercepts the request answers with its own page, not JSON.
        throw new PacAccountError(
          "unreachable",
          `${new URL(base).host} answered with a page instead of data. A network gateway may be intercepting it.`,
          response.status,
          "intercepted",
        );
      }
    }
    // Every failover-eligible GET requires a JSON object; a blank 200 cannot satisfy it.
    if (response.ok && payload === null && this.#alternate && isConnectionRead(method, path)) {
      throw new PacAccountError(
        "unreachable",
        "The account response was empty.",
        response.status,
        response.headers.has("retry-after") ? "connection_busy" : null,
      );
    }
    if (response.ok) return payload;
    // Workers can fail before the API returns JSON. Keep the edge code and request ID for diagnosis.
    const ray = response.headers.get("cf-ray");
    const edgeCode = ray && /^error code: (\d{4})$/i.exec(text.trim())?.[1];
    const detail =
      typeof payload === "object" && payload !== null && "error" in payload
        ? String(payload.error)
        : edgeCode
          ? `PAC answered ${response.status} (Cloudflare ${edgeCode}, Ray ID ${ray}).`
          : `PAC answered ${response.status}.`;
    if (response.status === 401) throw new PacAccountError("signed-out", detail, 401);
    // Gateway errors and rate limits pass; the route in hand may still be good.
    const failure = response.status >= 500 || response.status === 429 ? "unreachable" : "rejected";
    const code =
      typeof payload === "object" &&
      payload !== null &&
      "code" in payload &&
      typeof payload.code === "string"
        ? payload.code
        : null;
    throw new PacAccountError(
      failure,
      detail,
      response.status,
      response.status >= 500 && response.headers.has("retry-after") ? "connection_busy" : code,
    );
  }
}
