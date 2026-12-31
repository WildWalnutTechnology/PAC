/**
 * The files that make ssh reach one PAC cloud computer (ARCHITECTURE 01 · 1.4 steps 5–6).
 * `ProxyCommand` uses the account network or an authorized relay in Auto mode, and only
 * the relay or a legacy proxy in relay-only mode. ssh always runs with `-F <config>`,
 * so the user's own ssh config, agent and known_hosts play no part.
 */
import type { PacComputerSecret, PacHop } from "@t3tools/pac-account/model";

const ALIAS_PREFIX = "pac-";
const HOP_ALIAS = "pac-hop";

export const CONFIG_FILE = "ssh_config";
export const GATEWAY_CONNECT_TIMEOUT_SECONDS = 30;

export interface RouteFile {
  readonly name: string;
  readonly content: string;
}

export type FirstHop =
  | {
      readonly kind: "direct";
      readonly pacNodePath: string;
      /** Loopback SOCKS5 address. Null while the broker waits for startup, empty on failure. */
      readonly socksAddress: string | null;
    }
  | { readonly kind: "gateway"; readonly pacNodePath: string; readonly sshPath: string };

export interface RouteFilesInput {
  readonly computerId: string;
  /** Absolute directory the files are written to. */
  readonly directory: string;
  /** `/` on POSIX. */
  readonly separator: string;
  readonly proxyCommandStyle?: "win32" | "posix";
  /** Public address and SSH port of the computer; only the gateway hop dials them. */
  readonly address: string;
  readonly port: number;
  readonly secret: PacComputerSecret;
  readonly firstHop: FirstHop;
  readonly broker?: { readonly brokerPort: number; readonly capability: string };
  /** Only a peer-to-peer path may carry this connection. A device preference within Auto. */
  readonly directOnly?: boolean;
}

/** The ssh host alias the App uses for a computer; it never resolves through DNS. */
export const sshAliasFor = (computerId: string): string => `${ALIAS_PREFIX}${computerId}`;

export function computerIdFromAlias(alias: string): string | null {
  const id = alias.startsWith(ALIAS_PREFIX) ? alias.slice(ALIAS_PREFIX.length) : "";
  return /^server-[A-Za-z0-9-]+$/u.test(id) ? id : null;
}

/** ssh expands `%` tokens in these values. */
const escapePercent = (value: string): string => value.replaceAll("%", "%%");

const configPath = (value: string): string => {
  if (/["\r\n\0]/u.test(value)) throw new Error("Invalid SSH route path.");
  return `"${escapePercent(value)}"`;
};

// Win32-OpenSSH calls CreateProcessW directly. POSIX OpenSSH (including Git for
// Windows) passes the command to a shell. Both expand % tokens before launch.
function proxyArgument(input: RouteFilesInput, value: string): string {
  if (/[\r\n\0]/u.test(value)) throw new Error("Invalid SSH proxy argument.");
  if (
    input.proxyCommandStyle === "win32" ||
    (input.proxyCommandStyle === undefined && input.separator === "\\")
  ) {
    // All quoted values are filenames or endpoints, never directories or shell fragments.
    if (value.endsWith("\\")) throw new Error("Invalid SSH proxy argument.");
    return configPath(value);
  }
  return `'${escapePercent(value).replaceAll("'", "'\\''")}'`;
}

const hostPort = (host: string, port: number): string =>
  host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;

const knownHosts = (alias: string, keys: ReadonlyArray<string>): string =>
  `${keys.map((key) => `${alias} ${key}`).join("\n")}\n`;

const withTrailingNewline = (value: string): string =>
  value.endsWith("\n") ? value : `${value}\n`;

function pinnedHost(input: {
  readonly alias: string;
  readonly user: string;
  readonly identityFile: string;
  readonly knownHostsFile: string;
}): ReadonlyArray<string> {
  return [
    `Host ${input.alias}`,
    `  User ${input.user}`,
    `  HostKeyAlias ${input.alias}`,
    `  IdentityFile ${configPath(input.identityFile)}`,
    "  IdentitiesOnly yes",
    "  IdentityAgent none",
    `  UserKnownHostsFile ${configPath(input.knownHostsFile)}`,
    "  GlobalKnownHostsFile /dev/null",
    "  StrictHostKeyChecking yes",
    "  UpdateHostKeys no",
    "  PasswordAuthentication no",
    "  KbdInteractiveAuthentication no",
    "  PreferredAuthentications publickey",
    "  ForwardAgent no",
    "  ControlMaster no",
    "  ControlPath none",
  ];
}

function hopFiles(
  input: RouteFilesInput,
  hop: PacHop,
  file: (name: string) => string,
  prefix = "",
): { readonly files: ReadonlyArray<RouteFile>; readonly proxyCommand: string } {
  if (input.firstHop.kind !== "gateway") {
    throw new Error("Relay-only mode cannot use a direct first hop.");
  }
  const destination = hostPort(input.address, input.port);
  const path = (name: string) => file(prefix + name);
  if (hop.kind === "ssh") {
    const hopConfig = [
      ...pinnedHost({
        alias: HOP_ALIAS,
        user: hop.username,
        identityFile: path("hop_key"),
        knownHostsFile: path("hop_known_hosts"),
      }),
      `  HostName ${hop.host}`,
      `  Port ${hop.port}`,
      "  BatchMode yes",
      "  ConnectTimeout 15",
      "  ServerAliveInterval 15",
      "  ServerAliveCountMax 3",
      "  ClearAllForwardings yes",
      "  RequestTTY no",
      "  LogLevel ERROR",
      "",
    ].join("\n");
    return {
      files: [
        { name: prefix + "hop_key", content: withTrailingNewline(hop.privateKey) },
        { name: prefix + "hop_known_hosts", content: knownHosts(HOP_ALIAS, hop.hostKeys) },
        { name: prefix + "hop_config", content: hopConfig },
      ],
      proxyCommand: [
        proxyArgument(input, input.firstHop.sshPath),
        "-F",
        proxyArgument(input, path("hop_config")),
        "-W",
        proxyArgument(input, destination),
        HOP_ALIAS,
      ].join(" "),
    };
  }
  return {
    files: [{ name: prefix + "hop_auth", content: `${hop.username}:${hop.password}\n` }],
    proxyCommand: [
      proxyArgument(input, input.firstHop.pacNodePath),
      "proxy",
      "--http-proxy",
      proxyArgument(input, hostPort(hop.host, hop.port)),
      "--http-proxy-auth-file",
      proxyArgument(input, path("hop_auth")),
      proxyArgument(input, input.address),
      String(input.port),
    ].join(" "),
  };
}

export function buildRouteFiles(input: RouteFilesInput): ReadonlyArray<RouteFile> {
  const alias = sshAliasFor(input.computerId);
  const file = (name: string) => `${input.directory}${input.separator}${name}`;
  const { route } = input.secret;
  let proxyCommand: string;
  let extraFiles: ReadonlyArray<RouteFile> = [];
  if (input.directOnly && (route.mode !== "direct" || input.broker)) {
    throw new Error("A direct-only route cannot use a relay.");
  }
  if (route.mode === "direct") {
    if (input.firstHop.kind !== "direct") {
      throw new Error("Auto mode cannot use a fixed proxy as its first hop.");
    }
    if (!input.firstHop.socksAddress && !input.broker) {
      throw new Error("Auto mode needs a local device node or an authorized relay.");
    }
    proxyCommand = [
      proxyArgument(input, input.firstHop.pacNodePath),
      "proxy",
      "--socks",
      input.firstHop.socksAddress,
      // pac-node resolves this name itself and refuses any relayed path. A node
      // that does not know it cannot connect, so an old one fails closed.
      input.directOnly ? `_direct.${route.hostname}.pac` : route.hostname,
      String(route.port),
    ].join(" ");
  } else if (route.hop === null) {
    // Relay-only gateway: the relay is the one candidate. Without it there is no route at all.
    if (input.firstHop.kind !== "gateway") {
      throw new Error("Relay-only mode cannot use a direct first hop.");
    }
    if (!input.broker)
      throw new Error("Relay-only mode needs the PAC relay when no proxy is available.");
    proxyCommand = "";
  } else {
    const hop = hopFiles(input, route.hop, file);
    proxyCommand = hop.proxyCommand;
    extraFiles = hop.files;
  }
  // Only the outer pinned SSH client runs commands on the winning byte stream.
  const backup = route.mode === "gateway" ? route.hops?.[1] : undefined;
  if (
    backup ||
    (input.broker && (route.mode === "direct" || route.hop === null || route.hop.kind === "ssh"))
  ) {
    const routes: Array<Record<string, string | number>> = [];
    if (route.mode === "gateway") {
      const destination = hostPort(input.address, input.port);
      if (route.hop !== null) routes.push({ kind: "gateway", config: "hop_config", destination });
      if (backup) {
        const other = hopFiles(input, backup, file, "backup_");
        extraFiles = [...extraFiles, ...other.files];
        routes.push({ kind: "gateway", config: "backup_hop_config", destination });
      }
    } else if (input.firstHop.kind === "direct" && input.firstHop.socksAddress !== "") {
      routes.push({
        kind: "tailnet",
        // While the node is starting, route-proxy resolves the address using
        // the relay capability already in this plan.
        socks: input.firstHop.socksAddress ?? "",
        host: route.hostname,
        port: route.port,
      });
    }
    if (input.broker) routes.push({ kind: "relay", ...input.broker });
    extraFiles = [
      ...extraFiles,
      { name: "routes.json", content: JSON.stringify({ mode: route.mode, routes }) },
    ];
    proxyCommand = [
      proxyArgument(input, input.firstHop.pacNodePath),
      "route-proxy",
      "--config",
      proxyArgument(input, file("routes.json")),
    ].join(" ");
  }
  const config = [
    ...pinnedHost({
      alias,
      user: "pac",
      identityFile: file("id_key"),
      knownHostsFile: file("known_hosts"),
    }),
    ...(route.mode === "gateway" || input.broker
      ? [`  ConnectTimeout ${GATEWAY_CONNECT_TIMEOUT_SECONDS}`]
      : []),
    `  ProxyCommand ${proxyCommand}`,
    "",
  ].join("\n");
  return [
    { name: "id_key", content: withTrailingNewline(input.secret.privateKey) },
    { name: "known_hosts", content: knownHosts(alias, input.secret.hostKeys) },
    ...extraFiles,
    { name: CONFIG_FILE, content: config },
  ];
}
