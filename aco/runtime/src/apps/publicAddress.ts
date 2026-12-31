// oxlint-disable effecttsgo/global-date -- plain TypeScript PAC module outside the Effect runtime.
/**
 * The computer's public web address (https://<name>.pac.computer), as the control plane knows it.
 * Apps put it in the links they share with people outside. The name is set on the website, so the
 * runtime only reads it: `current()` answers at once and refreshes in the background.
 */
import type { AppPublicAccess, AppPublicAccessState } from "@t3tools/pac-contracts";

import type { IngressConfig } from "../ingress/client.ts";
import { isRecord } from "../util.ts";

/** What the gateway tells an app, and the origin its links start with (null when there is none). */
export interface PublicAddress extends AppPublicAccess {
  origin: string | null;
}

/** A name that works rarely changes. One being set up is checked while the user waits for it. */
const READY_TTL_MS = 60_000;
const PENDING_TTL_MS = 10_000;
/** A control plane from before this endpoint: ask again now and then. */
const UNSUPPORTED_TTL_MS = 10 * 60_000;

const STATES: Record<string, AppPublicAccessState> = {
  none: "none",
  waiting: "pending",
  pending: "pending",
  starting: "pending",
  error: "error",
  ready: "ready",
};

function publicOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.port ? url.origin : null;
  } catch {
    return null;
  }
}

export class PublicAddressLookup {
  private value: PublicAddress | null = null;
  private expiresAt = 0;
  private pending: Promise<void> | undefined;
  private readonly config: IngressConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(config: IngressConfig, options: { fetch?: typeof fetch; now?: () => number } = {}) {
    this.config = config;
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? (() => Date.now());
  }

  /** The last known address, or null while it is unknown. Never waits for the network. */
  current(): PublicAddress | null {
    if (this.now() >= this.expiresAt) void this.refresh();
    return this.value;
  }

  refresh(): Promise<void> {
    this.pending ??= this.load().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async load(): Promise<void> {
    const { controlPlaneUrl, serverId, token } = this.config;
    try {
      const response = await this.fetchImpl(new URL("/api/runtime/web-address", controlPlaneUrl), {
        method: "POST",
        redirect: "error",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ serverId }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 404) {
        this.value = null;
        this.expiresAt = this.now() + UNSUPPORTED_TTL_MS;
        return;
      }
      if (!response.ok) throw new Error(`web address: ${response.status}`);
      const body: unknown = await response.json();
      const known =
        isRecord(body) && typeof body.state === "string" ? STATES[body.state] : undefined;
      if (!isRecord(body) || !known) throw new Error("web address: unexpected answer");
      const origin = known === "none" ? null : publicOrigin(body.url);
      const state = known === "ready" && !origin ? "error" : known;
      this.value = {
        state,
        origin,
        setupUrl: new URL(`/computers/${encodeURIComponent(serverId)}`, controlPlaneUrl).toString(),
      };
      this.expiresAt = this.now() + (state === "ready" ? READY_TTL_MS : PENDING_TTL_MS);
    } catch {
      // Keep the last answer: a link that worked a minute ago still does.
      this.expiresAt = this.now() + PENDING_TTL_MS;
    }
  }
}
