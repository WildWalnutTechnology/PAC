/**
 * The signed-in PAC account in the main process (ARCHITECTURE 01 · 1.4 steps 1–2). The
 * token never reaches the renderer. `PAC_ACCOUNT_TOKEN` at launch signs in for that run
 * only and is never written to disk.
 */
import {
  accountErrorKind,
  PacAccountClient,
  PacAccountError,
  type PacAccountErrorKind,
} from "@t3tools/pac-account/client";
import type { PacUser } from "@t3tools/pac-account/model";
import { createPkcePair } from "@t3tools/pac-account/pkce";
import type { PacAccountState } from "@t3tools/pac-bridge";
import { PAC_DEFAULT_CONTROL_PLANE_URL } from "./product.ts";

export interface PacTokenStore {
  readonly read: () => Promise<string | null>;
  readonly write: (token: string) => Promise<void>;
  readonly clear: () => Promise<void>;
}

export interface PacAccountSession {
  readonly status: PacAccountState["status"];
  readonly user: PacUser | null;
  readonly error: string | null;
  readonly errorKind?: PacAccountErrorKind;
}

export interface PacAccountOptions {
  readonly baseUrl: string;
  readonly fallbackBaseUrl?: string | undefined;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly tokens: PacTokenStore;
  readonly openExternal: (url: string) => Promise<boolean>;
  /** The link scheme the control plane sends the sign-in code back on. */
  readonly scheme: string;
  /** Shown in the account's list of signed-in devices. */
  readonly device: string;
  readonly launchToken: string | null;
  readonly onChange: () => void;
}

const SIGNED_OUT: PacAccountSession = { status: "signed-out", user: null, error: null };

/** Shown on the sign-in screen, which words the ones it knows in the person's language. */
export const STALE_SIGN_IN = "That sign-in was started earlier and is no longer waiting.";

const describe = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

/** The session with this failure as its error, and its kind when known. */
function failed(session: PacAccountSession, cause: unknown): PacAccountSession {
  const { errorKind: _previous, ...rest } = session;
  const kind = accountErrorKind(cause);
  return { ...rest, error: describe(cause), ...(kind ? { errorKind: kind } : {}) };
}

export class PacAccount {
  readonly api: PacAccountClient;
  readonly #options: PacAccountOptions;
  #token: string | null = null;
  #signInRequest: ReturnType<PacAccountClient["beginSignIn"]> | null = null;
  #signInExchange: ReturnType<PacAccountClient["beginSignIn"]> | null = null;
  #tokenStoreOperation = Promise.resolve();
  #session: PacAccountSession = SIGNED_OUT;

  constructor(options: PacAccountOptions) {
    this.#options = options;
    this.api = new PacAccountClient({
      baseUrl: options.baseUrl,
      fallbackBaseUrl: options.fallbackBaseUrl,
      fetch: options.fetch,
      token: () => this.#token,
    });
  }

  get session(): PacAccountSession {
    return this.#session;
  }

  /** Public website prices never need the account token or a configured account server. */
  async routerModels(): Promise<unknown> {
    const response = await this.#options.fetch(
      `${PAC_DEFAULT_CONTROL_PLANE_URL}/api/router/models`,
      {
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) throw new Error(`PAC model prices unavailable (HTTP ${response.status}).`);
    return response.json();
  }

  /** Reads the stored session at launch. A control plane that cannot be reached keeps it. */
  async restore(loadComputers?: () => Promise<void>): Promise<void> {
    const restoring: PacAccountSession = { ...SIGNED_OUT, status: "restoring" };
    this.#set(restoring);
    const launchToken = this.#options.launchToken;
    const token = launchToken ?? (await this.#options.tokens.read().catch(() => null));
    if (this.#session !== restoring) return;
    if (token === null) {
      this.#set(SIGNED_OUT);
      return;
    }
    this.#token = token;
    this.#set({ status: "signed-in", user: null, error: null });
    if (loadComputers) await loadComputers();
    else await this.refreshUser();
  }

  /** Restore the profile with the computer list, without another round trip to /me. */
  async computerList(legacyStatus: boolean) {
    const token = this.#token;
    const { computers, user, pending } = await this.api.computerList({
      user: this.#session.user === null,
      legacyStatus,
    });
    if (user && token && token === this.#token)
      this.#set({ status: "signed-in", user, error: null });
    return { computers, pending };
  }

  async refreshUser(): Promise<void> {
    const token = this.#token;
    if (token === null) return;
    try {
      const user = await this.api.me();
      if (this.#token !== token) return;
      this.#set({ status: "signed-in", user, error: null });
    } catch (cause) {
      if (this.#token !== token) return;
      if (!this.handleFailure(cause)) {
        this.#set(failed(this.#session, cause));
      }
    }
  }

  async signIn(): Promise<void> {
    if (this.#session.status !== "signed-out" && this.#signInRequest === null) return;
    const request = (this.#signInRequest ??= this.api.beginSignIn(
      createPkcePair(),
      // The account service supports the development login and its short code.
      // A trial keeps its own OS link handler so it never takes over Pac Preview.
      this.#options.scheme === "pac-trial" ? "pac-dev" : this.#options.scheme,
      undefined,
      true,
    ));
    const { url } = await request;
    if (this.#signInRequest !== request) return;
    this.#set({ status: "signing-in", user: null, error: null });
    const opened = await this.#options.openExternal(url);
    if (!opened && this.#signInRequest === request) {
      this.#set({
        ...this.#session,
        error: "The browser could not be opened.",
        errorKind: "browser",
      });
    }
  }

  async pendingSignInUrl(): Promise<string> {
    const request = this.#signInRequest;
    if (request === null) throw new Error("There is no pending sign-in link.");
    const { url } = await request;
    if (this.#signInRequest !== request) throw new Error("There is no pending sign-in link.");
    return url;
  }

  /**
   * The browser came back with a code, or the person typed the short one its page shows for when
   * it cannot open the App. A code nobody asked for is dropped.
   */
  async completeSignIn(code: string, typed = false): Promise<boolean> {
    const request = this.#signInRequest;
    if (request === null || this.#session.status !== "signing-in") {
      // The browser finished a sign-in this run no longer waits for (cancelled, or started
      // before the App restarted). Say so: the page told the person to return to the App.
      if (this.#session.status === "signed-out" && this.#session.error === null)
        this.#set({ ...SIGNED_OUT, error: STALE_SIGN_IN, errorKind: "stale" });
      return false;
    }
    this.#signInRequest = null;
    this.#signInExchange = request;
    try {
      const login = await request;
      if (this.#signInExchange !== request) return false;
      const { token, user } = await login.exchange(code, this.#options.device);
      if (this.#signInExchange !== request) return false;
      const write = this.#tokenStoreOperation.then(() => {
        if (this.#signInExchange === request) return this.#options.tokens.write(token);
      });
      this.#tokenStoreOperation = write.catch(() => undefined);
      await write;
      if (this.#signInExchange !== request) return false;
      this.#signInExchange = null;
      this.#token = token;
      this.#set({ status: "signed-in", user, error: null });
      return true;
    } catch (cause) {
      if (this.#signInExchange !== request) return false;
      this.#signInExchange = null;
      if (typed) {
        // A mistyped code or a lost connection must not end the sign-in: the page is still open.
        this.#signInRequest = request;
        this.#set(failed({ status: "signing-in", user: null, error: null }, cause));
      } else {
        this.#set(failed(SIGNED_OUT, cause));
      }
      return false;
    }
  }

  async signOut(): Promise<void> {
    const revoke = this.#token === null ? undefined : this.api.signOut().catch(() => undefined);
    await Promise.all([this.#drop(null), revoke]);
  }

  /** True when the failure ended the session (the control plane no longer accepts the token). */
  handleFailure(cause: unknown): boolean {
    if (!(cause instanceof PacAccountError) || cause.failure !== "signed-out") return false;
    if (this.#token !== null) void this.#drop(cause.message, "session");
    return true;
  }

  async #drop(error: string | null, errorKind?: PacAccountErrorKind): Promise<void> {
    this.#token = null;
    this.#signInRequest = null;
    this.#signInExchange = null;
    this.#tokenStoreOperation = this.#tokenStoreOperation
      .then(() => this.#options.tokens.clear())
      .catch(() => undefined);
    this.#set({ ...SIGNED_OUT, error, ...(errorKind ? { errorKind } : {}) });
    await this.#tokenStoreOperation;
  }

  #set(session: PacAccountSession): void {
    this.#session = session;
    this.#options.onChange();
  }
}
