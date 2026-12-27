// oxlint-disable effecttsgo/node-builtin-import -- Reads the host's network interfaces outside Effect.
/**
 * 出口 IP: the public IPv4 addresses on the computer's own network interfaces. Extra addresses
 * bought for the computer sit on its main interface next to the first one (ACO 更新服务).
 */
import * as NodeFS from "node:fs";
import type * as NodeOS from "node:os";

import { isPublicIpv4, type PacEgressAddress } from "@t3tools/pac-contracts";

export type NetworkInterfaces = NodeJS.Dict<NodeOS.NetworkInterfaceInfo[]>;

/** Virtual interfaces whose addresses are not the computer's own way out. */
const VIRTUAL_INTERFACE =
  /^(lo|docker|br-|veth|virbr|vnet|tailscale|tun|tap|wg|zt|aco-egress|cni|flannel|cali|lxc|lxd|vxlan|kube)/;

/** The interface of the IPv4 default route, from /proc/net/route (Linux). */
export function defaultRouteInterface(routeTable?: string): string | undefined {
  let table = routeTable;
  if (table === undefined) {
    try {
      table = NodeFS.readFileSync("/proc/net/route", "utf8");
    } catch {
      return undefined;
    }
  }
  for (const line of table.split("\n").slice(1)) {
    const [name, destination, , , , , , mask] = line.trim().split(/\s+/);
    if (name && destination === "00000000" && mask === "00000000") return name;
  }
  return undefined;
}

/**
 * Public IPv4 addresses on non-virtual interfaces, each once. The first address of the default
 * route's interface is the primary one (the kernel lists an interface's primary address first).
 */
export function publicIpv4Addresses(
  interfaces: NetworkInterfaces,
  defaultInterface?: string,
): PacEgressAddress[] {
  const found: Array<{ ip: string; iface: string }> = [];
  for (const [iface, entries] of Object.entries(interfaces)) {
    if (VIRTUAL_INTERFACE.test(iface)) continue;
    for (const entry of entries ?? []) {
      // Node 18.0-18.3 reported the family as a number.
      const family: unknown = entry.family;
      if (entry.internal || (family !== "IPv4" && family !== 4)) continue;
      if (!isPublicIpv4(entry.address) || found.some((item) => item.ip === entry.address)) continue;
      found.push({ ip: entry.address, iface });
    }
  }
  const primary = (found.find((item) => item.iface === defaultInterface) ?? found[0])?.ip;
  return found.map(({ ip }) => ({ ip, primary: ip === primary }));
}
