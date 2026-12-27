/**
 * 出口网卡 (设置 · 能力与工作流): the cloud computer's system egress tunnel (mihomo TUN,
 * aco-egress.service). Once on, every user and program on the computer leaves through the upstream
 * the config names. The runtime reaches it only through /opt/pac/bin/aco-egress-ctl.
 */

export const EGRESS = {
  /** GET ?check=1 -> PacEgressStatus; check=1 also looks up the current exit address. */
  status: "/pac/egress",
  /** GET -> PacEgressConfig; PUT { config } -> PacEgressApplyResult (checked by mihomo first). */
  config: "/pac/egress/config",
  /** POST -> PacEgressStatus: starts the tunnel on trial; `confirm` must follow within 90 s. */
  on: "/pac/egress/on",
  /** POST -> PacEgressStatus: keeps the trial tunnel and starts it at boot. */
  confirm: "/pac/egress/confirm",
  /** POST -> PacEgressStatus: stops the tunnel; the computer's own routes come back. */
  off: "/pac/egress/off",
  /** GET -> { lines: string } : the tunnel's last log lines. */
  logs: "/pac/egress/logs",
  /** GET -> PacEgressAddresses : the public IPv4 addresses a Bot can leave from (出口 IP). */
  addresses: "/pac/egress/addresses",
} as const;

/** The first runtime release (system version) that answers `EGRESS.status`. */
export const EGRESS_MIN_RUNTIME = "0.5.26";

/** Seconds a tunnel started from the App runs before it is switched off unless confirmed. */
export const EGRESS_TRIAL_SECONDS = 90;

export interface PacEgressExit {
  readonly ok: boolean;
  /** The public address the computer is seen from. */
  readonly ip?: string;
  /** Two-letter country code of that address, when known. */
  readonly country?: string;
  readonly error?: string;
}

export interface PacEgressStatus {
  /** mihomo and aco-egress-ctl are on the computer and the runtime may run the latter. */
  readonly installed: boolean;
  /** Why `installed` is false: the system files are older, or the sudo rule is not in place yet. */
  readonly reason?: "missing" | "no-permission";
  readonly configured: boolean;
  /** systemd's word for the unit: active, inactive, failed, activating, ... */
  readonly active: string;
  /** enabled when it starts at boot. */
  readonly enabled: string;
  /** Started from the App and waiting for `confirm`. */
  readonly trial: boolean;
  readonly exit?: PacEgressExit;
}

export interface PacEgressConfig {
  /** The saved YAML; empty when nothing is saved yet. */
  readonly config: string;
}

export interface PacEgressApplyResult {
  readonly ok: boolean;
  /** mihomo's complaint when the config was refused. */
  readonly error?: string;
  /** The tunnel was running and restarted with the new config (on trial again). */
  readonly restarted?: boolean;
}

/** One public IPv4 address on the computer's own network interfaces. */
export interface PacEgressAddress {
  readonly ip: string;
  /** The address the computer leaves from by default. */
  readonly primary: boolean;
}

export interface PacEgressAddresses {
  readonly addresses: readonly PacEgressAddress[];
  /** The system egress tunnel is on: it carries all traffic, so a Bot's own address does not apply. */
  readonly egressTunnel: boolean;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** [first address, prefix length] of the IPv4 ranges that never reach the public internet. */
const NON_PUBLIC_IPV4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT, also the private gateway network
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
];

const ipv4Number = (ip: string) =>
  ip.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);

/** A dotted IPv4 address that is routable on the public internet. */
export function isPublicIpv4(ip: string): boolean {
  if (!IPV4.test(ip)) return false;
  const value = ipv4Number(ip);
  return !NON_PUBLIC_IPV4.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    const start = ipv4Number(base);
    return value >= start && value < start + size;
  });
}

/**
 * `egressIp` of a Bot create / update body: null (or "") is the computer's default address; a
 * value that is not a public IPv4 address gives undefined.
 */
export function decodeEgressIp(value: unknown): string | null | undefined {
  if (value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const ip = value.trim();
  return isPublicIpv4(ip) ? ip : undefined;
}
