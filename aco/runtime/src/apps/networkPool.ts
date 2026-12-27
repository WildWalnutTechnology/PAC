// oxlint-disable effecttsgo/node-builtin-import -- Local Linux routing information for the Docker CLI.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";

import { hostPlatform } from "../util.ts";
import type { Exec, ExecResult } from "./docker.ts";

const exhausted =
  /all predefined address pools have been fully subnetted|could not find an available, non-overlapping IPv4 address pool among the defaults/i;
const overlap = /pool overlaps with other one on this address space/i;

function ipv4(address: string): number {
  return address.split(".").reduce((n, octet) => n * 256 + Number(octet), 0);
}

/**
 * Check the whole /28 including host routes and resolver addresses. A default route
 * doesn't own a subnet, but its gateway and preferred source still need protecting.
 * Never guess when the routing dump is missing, partial, or unintelligible.
 */
export function spareSubnets(routes: unknown, dns: string[], start: number): string[] {
  if (!Array.isArray(routes) || !routes.length) return [];
  const used: Array<{ first: number; last: number }> = [];
  function reserve(cidr: unknown) {
    if (typeof cidr !== "string") return false;
    const [host, prefix = "32", extra] = cidr.split("/");
    if (
      !host ||
      extra !== undefined ||
      !NodeNet.isIPv4(host) ||
      !/^([0-9]|[12][0-9]|3[0-2])$/.test(prefix)
    )
      return false;
    const size = 2 ** (32 - Number(prefix));
    const first = Math.floor(ipv4(host) / size) * size;
    used.push({ first, last: first + size - 1 });
    return true;
  }
  for (const route of routes) {
    if (!route || typeof route !== "object" || (route.dst !== "default" && !reserve(route.dst)))
      return [];
    for (const key of ["gateway", "prefsrc"]) {
      if (route[key] !== undefined && !reserve(route[key])) return [];
    }
    if (route.nexthops !== undefined) return [];
  }
  for (const address of dns) if (!reserve(address)) return [];

  const choices: string[] = [];
  // Probe different /16s in 10.0.0.0/8. Docker remains the final arbiter if another
  // install races us or a Docker network has no route in this namespace.
  for (let i = 0; i < 256 && choices.length < 4; i++) {
    const block = (start + i * 4099) % 0x100000;
    const first = 0x0a000000 + block * 16;
    if (used.some((r) => first <= r.last && first + 15 >= r.first)) continue;
    choices.push(`10.${(first >>> 16) & 255}.${(first >>> 8) & 255}.${first & 255}/28`);
  }
  return choices;
}

export async function localSubnets(docker: Exec, ip: Exec): Promise<string[]> {
  if (
    hostPlatform() !== "linux" ||
    process.env.PAC_DOCKER_BIN ||
    process.env.DOCKER_HOST ||
    !NodeFS.existsSync("/var/lib/pac-agent/service-runtime") ||
    NodeFS.existsSync("/.dockerenv")
  )
    return [];
  try {
    const context = await docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], {
      timeoutMs: 3000,
    });
    if (
      context.code !== 0 ||
      !/^unix:\/\/(?:\/var)?\/run\/docker\.sock$/.test(context.stdout.trim())
    )
      return [];
    const routes = await ip(["-j", "-4", "route", "show", "table", "all"], { timeoutMs: 3000 });
    if (routes.code !== 0 || routes.stderr.trim()) return [];
    const servers: string[] = [];
    for (const file of ["/etc/resolv.conf", "/run/systemd/resolve/resolv.conf"]) {
      if (file.startsWith("/run/") && !NodeFS.existsSync(file)) continue;
      const contents = NodeFS.readFileSync(file, "utf8");
      for (const match of contents.matchAll(/^\s*nameserver\s+(\S+)/gm)) {
        if (match[1] && NodeNet.isIPv4(match[1])) servers.push(match[1]);
      }
    }
    return spareSubnets(JSON.parse(routes.stdout), servers, NodeCrypto.randomInt(0x100000));
  } catch {
    return [];
  }
}

export async function createNetwork(
  docker: Exec,
  args: string[],
  candidates: () => Promise<string[]>,
): Promise<ExecResult> {
  const original = await docker(args);
  if (original.code === 0 || !exhausted.test(original.stderr)) return original;
  const name = args.at(-1);
  if (!name) return original;
  for (const subnet of await candidates()) {
    const result = await docker([...args.slice(0, -1), "--subnet", subnet, name]);
    if (result.code === 0 || !overlap.test(result.stderr)) return result;
  }
  return original;
}
