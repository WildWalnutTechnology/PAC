// oxlint-disable effecttsgo/global-date -- Reads the host's network interfaces outside Effect.
/**
 * 出口 IP: one loopback proxy per chosen address, kept for the runtime's life so its port stays.
 * Chrome gets `--proxy-server` (computer/desktop.ts), the CLI HTTP(S)_PROXY (harness/sessionContext.ts).
 * Fails closed: a Bot whose address is missing or not proxied yet never leaves from the default
 * address. `ready` waits for it (pac-network re-adds extra addresses after a reboot) or throws.
 */
import * as NodeOS from "node:os";

import type { PacEgressAddress, PacEgressAddresses } from "@t3tools/pac-contracts";

import type { PacLogger } from "../module.ts";
import { defaultRouteInterface, publicIpv4Addresses, type NetworkInterfaces } from "./addresses.ts";
import { sleep } from "../util.ts";
import { startBindProxy, type BindProxy } from "./bindProxy.ts";

export interface BotEgressOptions {
  interfaces?: () => NetworkInterfaces;
  defaultInterface?: () => string | undefined;
  /** Whether the system egress tunnel (出口网卡) runs; it then carries all traffic. */
  tunnelActive?: () => Promise<boolean>;
  startProxy?: (localAddress: string) => Promise<BindProxy>;
  log?: PacLogger;
  /** How long `ready` waits for an address to appear on the computer (default 90 s). */
  readyTimeoutMs?: number;
  /** Poll interval of that wait (default 1 s). */
  readyPollMs?: number;
}

/** No proxy listens here: a Harness whose proxy is not ready gets refused instead of leaking. */
const CLOSED_PROXY_PORT = 9;

/** Loopback names that must not go through the proxy (the local server, local previews). */
const NO_PROXY = "localhost,127.0.0.1,::1,.localhost";

/** Proxy variables for a command-line program, upper and lower case (tools read either). */
export function proxyEnvironment(port: number): Record<string, string> {
  const url = `http://127.0.0.1:${port}`;
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    ALL_PROXY: url,
    NO_PROXY,
    http_proxy: url,
    https_proxy: url,
    all_proxy: url,
    no_proxy: NO_PROXY,
  };
}

export class BotEgress {
  private readonly options: BotEgressOptions;
  private readonly pending = new Map<string, Promise<BindProxy>>();
  private readonly running = new Map<string, BindProxy>();
  private closed = false;

  constructor(options: BotEgressOptions = {}) {
    this.options = options;
  }

  addresses(): PacEgressAddress[] {
    return publicIpv4Addresses(
      this.options.interfaces?.() ?? NodeOS.networkInterfaces(),
      (this.options.defaultInterface ?? defaultRouteInterface)(),
    );
  }

  /** Whether `ip` is one of the computer's public addresses right now. */
  has(ip: string): boolean {
    return this.addresses().some((address) => address.ip === ip);
  }

  async list(): Promise<PacEgressAddresses> {
    const egressTunnel = await (this.options.tunnelActive?.() ?? Promise.resolve(false)).catch(
      () => false,
    );
    return { addresses: this.addresses(), egressTunnel };
  }

  /** The proxy for `ip`, started on first use; undefined for the default address or a missing one. */
  async proxyFor(ip: string | null | undefined): Promise<BindProxy | undefined> {
    if (!ip || this.closed || !this.has(ip)) return undefined;
    let proxy = this.pending.get(ip);
    if (!proxy) {
      proxy = (this.options.startProxy ?? ((localAddress) => startBindProxy({ localAddress })))(
        ip,
      ).then((started) => {
        if (this.closed) {
          void started.close();
          throw new Error("bot egress closed");
        }
        this.running.set(ip, started);
        this.options.log?.info("pac.egress: bot address proxy listening", {
          ip,
          port: started.port,
        });
        return started;
      });
      proxy.catch(() => this.pending.delete(ip));
      this.pending.set(ip, proxy);
    }
    return proxy;
  }

  /**
   * The listening proxy for `ip`, waiting for the address to come up (after a reboot pac-network
   * adds it back some seconds after the runtime starts). Throws when it never does.
   */
  async ready(ip: string): Promise<BindProxy> {
    const deadline = Date.now() + (this.options.readyTimeoutMs ?? 90_000);
    while (!this.has(ip)) {
      if (this.closed) throw new Error("bot egress closed");
      if (Date.now() >= deadline)
        throw new Error(`出口 IP ${ip} 不在这台电脑上。请在 Bot 设置里换一个出口 IP。`);
      await sleep(this.options.readyPollMs ?? 1_000);
    }
    const proxy = await this.proxyFor(ip);
    if (!proxy) throw new Error(`出口 IP ${ip} 的代理没有启动。`);
    return proxy;
  }

  /**
   * Proxy variables for a Harness of a Bot that leaves from `ip` (synchronous: read at spawn).
   * A proxy that is not listening yet is started for the next run; this one gets a closed port,
   * so its traffic fails instead of leaving from the default address.
   */
  environmentFor(ip: string | null | undefined): Record<string, string> {
    if (!ip) return {};
    const proxy = this.running.get(ip);
    if (proxy && this.has(ip)) return proxyEnvironment(proxy.port);
    this.options.log?.warn("pac.egress: bot address proxy not ready; blocking its traffic", { ip });
    if (this.has(ip)) void this.proxyFor(ip).catch(() => undefined);
    return proxyEnvironment(CLOSED_PROXY_PORT);
  }

  async close(): Promise<void> {
    this.closed = true;
    const proxies = [...this.running.values()];
    this.pending.clear();
    this.running.clear();
    await Promise.all(proxies.map((proxy) => proxy.close()));
  }
}
