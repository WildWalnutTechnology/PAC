// oxlint-disable effecttsgo/global-timers -- Bound the main-process handoff to the loopback broker.
/**
 * This device's route to each cloud computer (ARCHITECTURE 01 · 1.4 steps 3–6). A direct one
 * goes through the device node (01 · 1.5). A gateway computer's files never mention that node
 * and the account's network rules leave it out, so nothing falls back to direct (01 · 1.6).
 */
import * as Schema from "effect/Schema";
import type { SshTunnelLifecycle } from "@t3tools/ssh/command";
import type { RelayBroker } from "./relayBroker.ts";
import { PacAccountError, type PacPreparedSecret } from "@t3tools/pac-account/client";
import type { PacComputer } from "@t3tools/pac-account/model";
import {
  buildRouteFiles,
  CONFIG_FILE,
  GATEWAY_CONNECT_TIMEOUT_SECONDS,
  computerIdFromAlias,
  type FirstHop,
} from "@t3tools/pac-connection/routeFiles";

/** A route is asked for again after this long, so a mode change reaches the next connect. */
const ROUTE_FRESH_MS = 60_000;

// The live PAC session normally receives a frame at least every five seconds.
// Leave room for three missed replies on a silent forward before replacing it.
export const PAC_TUNNEL_KEEPALIVE_ARGS = [
  "-o",
  "ServerAliveInterval=6",
  "-o",
  "ServerAliveCountMax=3",
] as const;

export interface PreparedRoute {
  readonly computerId: string;
  readonly mode: "direct" | "gateway";
  readonly configFile: string;
  /** The computer's name in the private network; null on a gateway route. */
  readonly tailnetHost: string | null;
  readonly preparedAt: number;
  readonly relayEnabled?: boolean;
  readonly directOnly?: boolean;
  readonly revision?: number;
}

export interface PublishedRoute extends PreparedRoute {
  /** Verify the exact SSH command and companion files without retaining any keys or tickets. */
  readonly configText: string;
  readonly requiredFiles: ReadonlyArray<string>;
}

// OpenSSH counts the proxy handshake against the destination timeout. Managed options
// precede the shared SSH defaults because OpenSSH uses the first value for each option.
export function routeSshArgs(route: PreparedRoute): string[] {
  const args = ["-F", route.configFile];
  // A cold direct-only dial has no relay to fall back on while ICE negotiates.
  if (route.mode === "gateway" || route.relayEnabled || route.directOnly)
    args.push("-o", `ConnectTimeout=${GATEWAY_CONNECT_TIMEOUT_SECONDS}`);
  return args;
}

/** Electron IPC retains the message but drops the class and cause. */
export class LocalSshSetupError extends Schema.TaggedError<LocalSshSetupError>()(
  "LocalSshSetupError",
  { message: Schema.String, cause: Schema.Defect() },
) {}

const isLocalSshSetupError = Schema.is(LocalSshSetupError);

export interface PacRouteFiles {
  readonly join: (...parts: ReadonlyArray<string>) => string;
  readonly separator: string;
  readonly proxyCommandStyle?: () => Promise<"win32" | "posix">;
  /**
   * Limits access to this user (0700/0600 or Windows DACLs). `prune` then removes every
   * other file in it, so nothing from an earlier route stays behind.
   */
  readonly writeDirectory: (
    directory: string,
    files: ReadonlyArray<{ readonly name: string; readonly content: string }>,
    options: { readonly prune: boolean },
  ) => Promise<void>;
  /** Names directly inside a directory; empty when it does not exist. */
  readonly list: (directory: string) => Promise<ReadonlyArray<string>>;
  readonly remove: (path: string) => Promise<void>;
}

export interface PacRoutesOptions {
  /** `<state dir>/pac`. */
  readonly rootDirectory: string;
  readonly pacNodePath: string;
  readonly sshPath: string;
  readonly files: PacRouteFiles;
  readonly computer: (computerId: string) => Promise<PacComputer>;
  readonly secret: (computerId: string, prepareRevision?: number) => Promise<PacPreparedSecret>;
  readonly authorizeDirect?: (computer: PacComputer) => Promise<void>;
  /** This device refuses relays for the computer, even though its account mode allows them. */
  readonly directOnly?: (computerId: string) => boolean;
  readonly prepareSsh?: (hostname: string) => Promise<void>;
  readonly sshRecoveryMs?: (hostname: string) => Promise<number>;
  readonly broker?: Pick<RelayBroker, "grant" | "revoke">;
  /** The SOCKS address of this device's node, once it has joined the account network. */
  readonly deviceNodeSocks: () => Promise<string>;
  readonly pageProxy: {
    readonly use: (computerId: string, port: number) => void;
    readonly release: (computerId: string) => void;
  };
  readonly freePort: () => Promise<number>;
  readonly now: () => number;
}

interface SessionClaim {
  readonly stillAllowed: () => boolean;
  readonly recoveryMs: () => Promise<number>;
  origin?: string;
  relay: boolean | undefined;
}

export class PacRoutes {
  readonly #options: PacRoutesOptions;
  readonly #routes = new Map<string, PublishedRoute>();
  readonly #versions = new Map<string, number>();
  readonly #writes = new Map<string, Promise<void>>();
  readonly #active = new Map<string, SessionClaim>();
  readonly #sessions = new Map<string, () => void>();

  confirmSession(httpBaseUrl: string) {
    this.#sessions.get(new URL(httpBaseUrl).origin)?.();
  }
  readonly #pending = new Map<string, Promise<PreparedRoute>>();

  constructor(options: PacRoutesOptions) {
    this.#options = options;
  }

  current(computerId: string): PublishedRoute | null {
    return this.#routes.get(computerId) ?? null;
  }

  /** A normal route refresh keeps this session. Disconnect and rejoin always start a new one. */
  sessionFor(computerId: string) {
    const generation = this.#versions.get(computerId);
    return {
      configFile: this.#options.files.join(this.#routeDirectory(computerId), CONFIG_FILE),
      isCurrent: () => generation === this.#versions.get(computerId),
    };
  }

  /** A background SSH command may have changed the last route on disk. */
  sessionUsesRelay(computerId: string): boolean | undefined {
    return this.#active.get(computerId)?.relay;
  }

  /** Match a verified loopback forward. Never request the supplied URL. */
  async sshRecoveryMs(httpBaseUrl: string): Promise<number> {
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/u.test(httpBaseUrl)) return 0;
    const origin = httpBaseUrl.replace(/\/$/u, "");
    for (const claim of this.#active.values()) {
      if (claim.origin === origin) return claim.recoveryMs();
    }
    return 0;
  }

  /** An outage may prevent a new login while a confirmed connection still works. */
  preserveSessionOnFailure(alias: string, cause: unknown): boolean {
    const id = computerIdFromAlias(alias);
    if (!id || !(cause instanceof PacAccountError) || cause.failure !== "unreachable") return false;
    if (cause.status !== null && (cause.status < 500 || cause.status >= 600)) return false;
    const route = this.current(id);
    return (
      route?.revision !== undefined &&
      Number.isFinite(route.preparedAt) &&
      this.#active.get(id)?.stillAllowed() === true
    );
  }

  #serialize(id: string, task: () => Promise<void>) {
    const last = this.#writes.get(id) ?? Promise.resolve();
    const next = last.then(task, task).finally(() => {
      if (this.#writes.get(id) === next) this.#writes.delete(id);
    });
    this.#writes.set(id, next);
    return next;
  }

  /** The route for a computer; `fresh` asks the control plane even when one is in hand. */
  prepare(computerId: string, options: { readonly fresh?: boolean } = {}): Promise<PreparedRoute> {
    const pending = this.#pending.get(computerId);
    if (pending) return pending;
    const attempt = this.#prepare(computerId, options.fresh === true).finally(() => {
      if (this.#pending.get(computerId) === attempt) this.#pending.delete(computerId);
    });
    this.#pending.set(computerId, attempt);
    return attempt;
  }

  /**
   * The ssh arguments for one spawn. A tunnel also carries a dynamic forward on a new
   * loopback port, which the App's pages then use as their proxy (01 · 1.8).
   */
  async sshArgs(
    alias: string,
    purpose: "command" | "tunnel",
    lifecycle?: SshTunnelLifecycle,
  ): Promise<ReadonlyArray<string>> {
    const computerId = computerIdFromAlias(alias);
    if (computerId === null) return [];
    const route = await this.prepare(computerId);
    const args = routeSshArgs(route);
    if (purpose !== "tunnel") return args;
    const port = await this.#options.freePort();
    const generation = this.#versions.get(computerId);
    const stillAllowed = () => {
      const current = this.current(computerId);
      return (
        current?.mode === route.mode &&
        Number.isFinite(current.preparedAt) &&
        current.revision === route.revision &&
        generation === this.#versions.get(computerId)
      );
    };
    const currentClaim = () => this.#active.get(computerId) === claim && stillAllowed();
    let relayDeadline = 0;
    const claim: SessionClaim = {
      stillAllowed: lifecycle ? stillAllowed : () => false,
      relay: undefined,
      recoveryMs: async () => {
        if (!currentClaim()) return 0;
        if (claim.relay === true) {
          const left = relayDeadline - this.#options.now();
          return left > 0 && left <= 15_000 ? left : 0;
        }
        if (
          route.mode !== "direct" ||
          !route.tailnetHost ||
          (route.relayEnabled && claim.relay !== false)
        )
          return 0;
        const remaining = (await this.#options.sshRecoveryMs?.(route.tailnetHost)) ?? 0;
        return currentClaim() ? remaining : 0;
      },
    };
    const activate = () => {
      if (!stillAllowed()) return false;
      this.#active.set(computerId, claim);
      this.#options.pageProxy.use(computerId, port);
      return true;
    };
    if (this.current(computerId) !== route) throw new Error("Connection policy changed.");
    if (lifecycle) {
      lifecycle.onReuse?.(stillAllowed, claim.recoveryMs);
      if (route.relayEnabled) {
        lifecycle.onDiagnostic?.((tail) => {
          // Only this confirmed ProxyCommand can ask for extra time. An
          // absolute deadline cannot be renewed by re-reading the same tail.
          // This is never an authorization decision or a successful probe.
          if (claim.relay !== true || !currentClaim()) return;
          const last = tail.lastIndexOf("PAC relay recovery: ");
          if (last < 0 || (last > 0 && tail[last - 1] !== "\n")) return;
          const line = /^PAC relay recovery: (0|\d{13})\r?\n/u.exec(tail.slice(last));
          if (!line) return;
          const deadline = Number(line[1]);
          const now = this.#options.now();
          relayDeadline = deadline > now && deadline <= now + 15_000 ? deadline : 0;
        });
      }
      const confirm = () => {
        const origin = claim.origin;
        if (origin && this.#sessions.get(origin) === confirm) {
          this.#sessions.delete(origin);
          activate();
        }
      };
      lifecycle.onReady((url, stderrTail) => {
        if (!stillAllowed()) return false;
        if (route.relayEnabled && stderrTail) {
          // Keep neither SSH output nor credentials in the claim.
          const kind = /^PAC route connected: (tailnet|gateway|relay) candidate [1-3]\r?$/mu.exec(
            stderrTail,
          )?.[1];
          if (kind === "relay") claim.relay = true;
          if (kind === (route.mode === "gateway" ? "gateway" : "tailnet")) claim.relay = false;
        }
        claim.origin = new URL(url).origin;
        this.#sessions.set(claim.origin, confirm);
        return true;
      });
      lifecycle.onClose(() => {
        const origin = claim.origin;
        if (origin && this.#sessions.get(origin) === confirm) this.#sessions.delete(origin);
        if (this.#active.get(computerId) !== claim) return;
        this.#active.delete(computerId);
        this.#options.pageProxy.release(computerId);
      });
    } else activate();
    return [...args, ...PAC_TUNNEL_KEEPALIVE_ARGS, "-D", `127.0.0.1:${port}`];
  }

  /** The next connect asks the control plane for the route again. */
  invalidate(computerId: string): void {
    const route = this.#routes.get(computerId);
    if (route) this.#routes.set(computerId, { ...route, preparedAt: Number.NEGATIVE_INFINITY });
  }

  /** Disconnect: delete the key files. */
  async release(computerId: string): Promise<void> {
    this.#versions.set(computerId, (this.#versions.get(computerId) ?? 0) + 1);
    this.#pending.delete(computerId);
    this.#active.delete(computerId);
    this.#options.broker?.revoke(computerId);
    this.#routes.delete(computerId);
    this.#options.pageProxy.release(computerId);
    await this.#serialize(computerId, () =>
      this.#options.files.remove(this.#routeDirectory(computerId)),
    );
  }

  /** Removes what earlier runs left for computers that are no longer in the account. */
  async prune(computerIds: ReadonlyArray<string>): Promise<void> {
    const { files, rootDirectory } = this.#options;
    for (const name of await files.list(files.join(rootDirectory, "routes"))) {
      if (!computerIds.includes(name))
        await files.remove(files.join(rootDirectory, "routes", name));
    }
    // Earlier versions ran one node per computer; the device node replaced them.
    await files.remove(files.join(rootDirectory, "tsnet"));
    for (const computerId of new Set([...this.#routes.keys(), ...this.#pending.keys()])) {
      if (!computerIds.includes(computerId)) await this.release(computerId);
    }
  }

  /** Sign-out and quit. */
  async releaseAll(): Promise<void> {
    const computerIds = [...new Set([...this.#routes.keys(), ...this.#pending.keys()])];
    await Promise.all(computerIds.map((computerId) => this.release(computerId)));
    await this.#options.files.remove(
      this.#options.files.join(this.#options.rootDirectory, "routes"),
    );
  }

  #routeDirectory(computerId: string): string {
    return this.#options.files.join(this.#options.rootDirectory, "routes", computerId);
  }

  async #prepare(computerId: string, fresh: boolean): Promise<PreparedRoute> {
    const version = this.#versions.get(computerId);
    const check = () => {
      if (this.#versions.get(computerId) !== version) throw new Error("Connection policy changed.");
    };
    const held = this.#routes.get(computerId);
    if (held && !fresh && this.#options.now() - held.preparedAt < ROUTE_FRESH_MS) return held;

    let computer: PacComputer;
    let secret: PacPreparedSecret;
    try {
      computer = await this.#options.computer(computerId);
      check();
      secret = await this.#options.secret(
        computerId,
        computer.prepareRelay && computer.connectionMode === "gateway" && this.#options.broker
          ? computer.connectionRevision
          : undefined,
      );
      check();
    } catch (cause) {
      // The control plane being down must not cut a route this device already holds.
      check();
      if (
        held &&
        held.revision === undefined &&
        held.mode === "gateway" &&
        Number.isFinite(held.preparedAt) &&
        cause instanceof PacAccountError &&
        cause.failure === "unreachable"
      )
        return held;
      throw cause;
    }

    if (
      (secret.connectionRevision !== undefined || computer.connectionRevision !== undefined) &&
      (secret.connectionRevision !== computer.connectionRevision ||
        secret.route.mode !== computer.connectionMode)
    ) {
      this.invalidate(computerId);
      this.#options.broker?.revoke(computerId);
      throw new Error("Connection policy changed. Refreshing the computer.");
    }
    const directOnly =
      secret.route.mode === "direct" && this.#options.directOnly?.(computerId) === true;
    if (directOnly) {
      // Without the relay fields no broker capability is granted or written.
      const { relay: _relay, relayTicket: _ticket, ...rest } = secret;
      secret = rest;
    }
    const samePolicy =
      held?.mode === secret.route.mode && held.revision === secret.connectionRevision;
    const retainGrant =
      samePolicy && held.relayEnabled && secret.relay && held.revision !== undefined;
    if (!samePolicy || (held.relayEnabled && !retainGrant)) this.invalidate(computerId);
    if (!retainGrant) {
      this.#options.broker?.revoke(computerId);
    }
    if (secret.route.mode === "direct") {
      await this.#options.authorizeDirect?.(computer);
      check();
      // Overlap only the first authorized dial with writing the route and
      // starting OpenSSH. A policy refresh must not override route cooldowns.
      if (
        !held &&
        this.#options.authorizeDirect &&
        secret.connectionRevision !== undefined &&
        computer.connectionState === "ready"
      ) {
        void this.#options.prepareSsh?.(secret.route.hostname).catch(() => undefined);
      }
    }
    try {
      return await this.#publishRoute(computerId, computer, secret, directOnly, check);
    } catch (cause) {
      // The capability may already be in a partially written route file.
      // Retain a live grant on transient failures. Never reuse an unsafe local route
      // or revoke a newer generation's grant.
      if (this.#versions.get(computerId) === version) {
        // A failed access check must not let a cached path bypass the next repair.
        const unsafe = isLocalSshSetupError(cause);
        if (unsafe) this.#routes.delete(computerId);
        if (!retainGrant || unsafe) this.#options.broker?.revoke(computerId);
      }
      throw cause;
    }
  }

  async #publishRoute(
    computerId: string,
    computer: PacComputer,
    secret: PacPreparedSecret,
    directOnly: boolean,
    check: () => void,
  ): Promise<PreparedRoute> {
    const { files } = this.#options;
    // Let the private candidate wait for a starting node in parallel with
    // route selection. A gateway must never start or discover the local node.
    const node =
      secret.route.mode === "direct" &&
      secret.relay &&
      secret.connectionRevision !== undefined &&
      this.#options.broker
        ? startDeviceNode(this.#options.deviceNodeSocks)
        : undefined;
    const broker =
      secret.relay && secret.connectionRevision !== undefined
        ? await this.#options.broker?.grant(
            computerId,
            secret.connectionRevision,
            secret.relayTicket,
            node,
          )
        : undefined;
    check();
    const directory = this.#routeDirectory(computerId);
    const file = (name: string) => files.join(directory, name);
    let firstHop: FirstHop;
    if (secret.route.mode === "direct") {
      const socksAddress = node ? node.address() : await this.#options.deviceNodeSocks();
      check();
      firstHop = { kind: "direct", pacNodePath: this.#options.pacNodePath, socksAddress };
    } else {
      firstHop = {
        kind: "gateway",
        pacNodePath: this.#options.pacNodePath,
        sshPath: this.#options.sshPath,
      };
    }

    const routeFiles = buildRouteFiles({
      computerId,
      directory,
      separator: files.separator,
      ...(files.proxyCommandStyle ? { proxyCommandStyle: await files.proxyCommandStyle() } : {}),
      address: computer.address,
      port: computer.port,
      secret,
      firstHop,
      ...(broker ? { broker } : {}),
      ...(directOnly ? { directOnly } : {}),
    });
    // A delayed gateway-only spawn must never pick up a direct route.
    const config = routeFiles.find((entry) => entry.name === CONFIG_FILE);
    if (!config) throw new Error("Missing PAC SSH configuration.");
    await this.#serialize(computerId, async () => {
      check();
      await files.writeDirectory(
        directory,
        firstHop.kind === "gateway"
          ? [...routeFiles, { ...config, name: "gateway_config" }]
          : routeFiles,
        { prune: true },
      );
    });
    check();
    const route: PublishedRoute = {
      computerId,
      mode: secret.route.mode,
      configFile: file(CONFIG_FILE),
      configText: config.content,
      requiredFiles: routeFiles.map((entry) => file(entry.name)),
      tailnetHost: secret.route.mode === "direct" ? secret.route.hostname : null,
      preparedAt: this.#options.now(),
      ...(broker ? { relayEnabled: true } : {}),
      ...(directOnly ? { directOnly } : {}),
      ...(secret.connectionRevision !== undefined ? { revision: secret.connectionRevision } : {}),
    };
    this.#routes.set(computerId, route);
    return route;
  }
}

function startDeviceNode(socks: () => Promise<string>) {
  let address: string | null = null;
  const ready = new Promise<string>((resolve) => {
    let expired = false;
    const finish = (value: string) => {
      clearTimeout(timer);
      address = value;
      if (!expired) resolve(value);
    };
    const timer = setTimeout(() => {
      expired = true;
      resolve("");
    }, 5000);
    timer.unref?.();
    try {
      void socks().then(finish, () => finish(""));
    } catch {
      finish("");
    }
  });
  return {
    // Bound the first wait, not the lifetime of this authorized startup.
    // A later dial may find the node ready without restarting or rejoining it.
    get ready() {
      return address === null ? ready : Promise.resolve(address);
    },
    address: () => address,
  };
}
