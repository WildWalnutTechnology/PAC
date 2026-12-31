/**
 * This device's one persistent node in the account's private network (ARCHITECTURE 01 · 1.5
 * 设备节点). It outlives the App (a LaunchAgent on macOS), every ssh to a direct cloud computer
 * goes through its SOCKS port, it offers a few loopback ports of this device to the account's
 * own devices, and its own SSH server lets the account's cloud computers work on this device.
 */

/** Ports the node offers on its private-network address; the control plane's rules match. */
export const DEVICE_NODE_PORTS = { t3: 3773, pair: 3779 } as const;

const str = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

export interface ExposeInput {
  /** The local server's loopback port, or null while it is stopped. */
  readonly t3Port: number | null;
  /** The App's loopback endpoint that mints pairing credentials for the account's devices. */
  readonly pair: { readonly url: string; readonly token: string } | null;
}

/** The body of the node's `--expose-file`. Port 22 is the node's own SSH server, not a forward. */
export function buildExposeConfig(input: ExposeInput) {
  const ports: Record<string, { readonly target: string; readonly allow: string }> = {};
  if (input.t3Port !== null) {
    ports[String(DEVICE_NODE_PORTS.t3)] = {
      target: `127.0.0.1:${input.t3Port}`,
      allow: "devices+cloud",
    };
  }
  return {
    ports,
    ...(input.pair === null ? {} : { pair: { port: DEVICE_NODE_PORTS.pair, ...input.pair } }),
  };
}

export interface DeviceNodeCommand {
  readonly pacNodePath: string;
  readonly stateDir: string;
  readonly controlUrl: string;
  readonly authKeyFile: string;
  readonly hostname: string;
  readonly socksPort: number;
  readonly statusPort: number;
  readonly exposeFile: string;
  readonly sshFile: string;
  readonly sshHostKeyFile: string;
  /**
   * The cloud computers behind the privacy gateway (the App writes them); the node connects to
   * them by itself with the channel key it keeps beside this file.
   */
  readonly gatewayFile?: string;
  /** Where the App opens its own channel for a computer the node has no route to. */
  readonly gatewayDir?: string;
  readonly sshLogFile: string;
}

export const deviceNodeArgs = (input: DeviceNodeCommand): ReadonlyArray<string> => [
  "up",
  "--state-dir",
  input.stateDir,
  "--control-url",
  input.controlUrl,
  "--authkey-file",
  input.authKeyFile,
  "--hostname",
  input.hostname,
  "--socks",
  `127.0.0.1:${input.socksPort}`,
  "--status",
  `127.0.0.1:${input.statusPort}`,
  "--expose-file",
  input.exposeFile,
  "--ssh-file",
  input.sshFile,
  "--ssh-host-key",
  input.sshHostKeyFile,
  "--ssh-log",
  input.sshLogFile,
  ...(input.gatewayFile ? ["--gateway-file", input.gatewayFile] : []),
  ...(input.gatewayDir ? ["--ssh-gateway-dir", input.gatewayDir] : []),
];

/** A cloud computer that may open SSH sessions on this device, as the control plane lists it. */
export interface CloudAccessKey {
  readonly via?: "gateway";
  /** The cloud computer's tag in the account network (`tag:cc-…`). */
  readonly tag: string;
  readonly publicKey: string;
  /** Its name in the account network. */
  readonly name: string;
}

export interface SshAccessConfig {
  readonly enabled: boolean;
  readonly authorized: ReadonlyArray<CloudAccessKey>;
}

/** The body of the node's `--ssh-file`: the switch and the cloud computers it lets in. */
export function buildSshConfig(input: SshAccessConfig): SshAccessConfig {
  return {
    enabled: input.enabled,
    authorized: input.authorized.map(({ tag, publicKey, name, via }) => ({
      tag,
      publicKey,
      name,
      ...(via ? { via } : {}),
    })),
  };
}

/** Reads an `--ssh-file` back; null when it is missing or broken. */
export function parseSshConfig(text: string | null): SshAccessConfig | null {
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as { enabled?: unknown; authorized?: unknown };
    const authorized = (Array.isArray(value.authorized) ? value.authorized : []).flatMap(
      (raw): CloudAccessKey[] => {
        const entry = (typeof raw === "object" && raw !== null ? raw : {}) as Record<
          string,
          unknown
        >;
        const tag = str(entry.tag);
        const publicKey = str(entry.publicKey);
        return tag === null ||
          publicKey === null ||
          (entry.via !== undefined && entry.via !== "gateway" && entry.via !== "tailnet")
          ? []
          : [
              {
                tag,
                publicKey,
                name: str(entry.name) ?? tag,
                ...(entry.via === "gateway" ? { via: "gateway" as const } : {}),
              },
            ];
      },
    );
    return { enabled: value.enabled === true, authorized };
  } catch {
    return null;
  }
}

/** The first two fields of an authorized_keys line: key type and key, without the comment. */
export function parseSshPublicKey(text: string | null): string | null {
  const [type, key] = (text ?? "").trim().split(/\s+/u);
  return type === "ssh-ed25519" && key !== undefined && /^[A-Za-z0-9+/=]+$/u.test(key)
    ? `${type} ${key}`
    : null;
}

export interface SshSession {
  readonly session: string;
  /** The cloud computer's name in the account network. */
  readonly peer: string;
  readonly started: string;
  readonly kind: "shell" | "exec" | "sftp" | "session";
  /** The command of an exec session; null otherwise. */
  readonly command: string | null;
}

export interface SshServerStatus {
  readonly listening: boolean;
  readonly enabled: boolean;
  readonly hostKey: string | null;
  readonly sessions: ReadonlyArray<SshSession>;
}

const SESSION_KINDS = ["shell", "exec", "sftp", "session"] as const;
const sessionKind = (value: unknown): SshSession["kind"] =>
  SESSION_KINDS.find((kind) => kind === value) ?? "session";

/** The body of the node's `GET /ssh`. */
export function parseSshStatus(body: unknown): SshServerStatus {
  const value = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const sessions = (Array.isArray(value.sessions) ? value.sessions : []).flatMap(
    (raw): SshSession[] => {
      const entry = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
      const session = str(entry.session);
      if (session === null) return [];
      return [
        {
          session,
          peer: str(entry.peer) ?? str(entry.tag) ?? "",
          started: str(entry.started) ?? "",
          kind: sessionKind(entry.kind),
          command: str(entry.command),
        },
      ];
    },
  );
  return {
    listening: value.listening === true,
    enabled: value.enabled === true,
    hostKey: parseSshPublicKey(str(value.hostKey)),
    sessions,
  };
}

/** The body of `screen.json` beside the `--ssh-file`: 「允许云电脑查看屏幕并操作键鼠」. */
export const buildScreenConfig = (enabled: boolean): { readonly enabled: boolean } => ({ enabled });

export interface ScreenStatus {
  /** False where the node cannot capture the screen or post input. */
  readonly supported: boolean;
  readonly screenRecording: boolean;
  readonly accessibility: boolean;
  /** The program the operating system lists for the two permissions. */
  readonly binary: string | null;
}

/** The body of the node's `/screen` (what `pac-node screen info` prints); null when it is not that. */
export function parseScreenStatus(body: unknown): ScreenStatus | null {
  const value = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (value.ok !== true || typeof value.supported !== "boolean") return null;
  const permissions = (
    typeof value.permissions === "object" && value.permissions !== null ? value.permissions : {}
  ) as Record<string, unknown>;
  return {
    supported: value.supported,
    screenRecording: permissions.screenRecording === true,
    accessibility: permissions.accessibility === true,
    binary: str(value.binary),
  };
}

export interface SshActivity {
  readonly time: string;
  readonly event: "refused" | "session" | "exec" | "shell" | "sftp" | "end" | "screen";
  readonly session: string | null;
  readonly peer: string | null;
  readonly command: string | null;
  readonly reason: string | null;
  readonly exit: number | null;
}

const ACTIVITY_EVENTS = ["refused", "session", "exec", "shell", "sftp", "end", "screen"] as const;

/** The newest `limit` lines of the node's `--ssh-log`, newest first; broken lines are skipped. */
export function parseSshLog(text: string, limit: number): SshActivity[] {
  const entries: SshActivity[] = [];
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0 && entries.length < limit; index -= 1) {
    const line = lines[index]?.trim() ?? "";
    if (line === "") continue;
    let value: Record<string, unknown>;
    try {
      value = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const event = ACTIVITY_EVENTS.find((name) => name === value?.event);
    const time = str(value?.time);
    if (event === undefined || time === null) continue;
    entries.push({
      time,
      event,
      session: str(value.session),
      peer: str(value.peer) ?? str(value.tag),
      command: str(value.command),
      reason: str(value.reason),
      exit: typeof value.exit === "number" ? value.exit : null,
    });
  }
  return entries;
}

/** One privacy-gateway channel the node keeps to a cloud computer (`GET /gateway`). */
export interface GatewayLink {
  readonly serverId: string;
  readonly hostname: string;
  readonly connected: boolean;
  /** Why the last attempt failed; null once the channel is up. */
  readonly error: string | null;
  /** When the channel came up, or when the node last tried. */
  readonly since: string | null;
}

/** The body of the node's `GET /gateway`; links without a server id are skipped. */
export function parseGatewayLinks(body: unknown): GatewayLink[] {
  const value = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const links = Array.isArray(value.links) ? value.links : [];
  return links.flatMap((raw): GatewayLink[] => {
    const entry = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const serverId = str(entry.serverId);
    if (serverId === null) return [];
    return [
      {
        serverId,
        hostname: str(entry.hostname) ?? serverId,
        connected: entry.connected === true,
        error: str(entry.error),
        since: str(entry.since),
      },
    ];
  });
}

/** One line of the node's own log (`node.log`). */
export interface NodeLogEntry {
  /** The line's stamp as local `YYYY-MM-DDTHH:MM:SS`; null for a line without one. */
  readonly time: string | null;
  readonly text: string;
}

// pac-node writes `2026/11/23 14:27:00`; the stamp is normalized so `new Date` reads it as local time.
const NODE_LOG_LINE = /^(\d{4})[-/](\d{2})[-/](\d{2}) (\d{2}:\d{2}:\d{2}) (.+)$/u;

/** The newest `limit` lines of the node's log, newest first; empty lines are skipped. */
export function parseNodeLog(text: string, limit: number): NodeLogEntry[] {
  const entries: NodeLogEntry[] = [];
  const lines = text.split("\n");
  for (let index = lines.length - 1; index >= 0 && entries.length < limit; index -= 1) {
    const line = lines[index]?.trim() ?? "";
    if (line === "") continue;
    const match = NODE_LOG_LINE.exec(line);
    entries.push({
      time: match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}` : null,
      text: match?.[5] ?? line,
    });
  }
  return entries;
}

/** One label per install, so a development build and the installed App never share a node. */
export const launchAgentLabel = (installId: string): string =>
  `com.personalagentcomputer.pac-node.${installId.slice(0, 12)}`;

const xml = (value: string): string =>
  value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;");

/**
 * A per-user LaunchAgent: started at login, restarted when it exits, no root. Proxy variables
 * are left out on purpose: the node's control and relay connections must not use a proxy.
 * ProcessType must not be Background or Adaptive: remote commands are the node's children and
 * inherit that priority, which makes their CPU work several times slower.
 */
export function launchAgentPlist(input: {
  readonly label: string;
  readonly program: string;
  readonly args: ReadonlyArray<string>;
  readonly logFile: string;
  readonly home: string;
  readonly associatedBundleIdentifier?: string | undefined;
}): string {
  const strings = [input.program, ...input.args]
    .map((arg) => `    <string>${xml(arg)}</string>`)
    .join("\n");
  const associatedBundle =
    input.associatedBundleIdentifier === undefined
      ? ""
      : `  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>${xml(input.associatedBundleIdentifier)}</string>
  </array>
`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(input.label)}</string>
${associatedBundle}  <key>ProgramArguments</key>
  <array>
${strings}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xml(input.home)}</string>
    <key>PATH</key>
    <string>/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>3</integer>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>StandardOutPath</key>
  <string>${xml(input.logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(input.logFile)}</string>
</dict>
</plist>
`;
}

export interface DeviceNodePeer {
  readonly hostname: string;
  readonly address: string | null;
  readonly online: boolean;
  readonly os: string | null;
}

export interface DeviceNodeStatus {
  readonly running: boolean;
  readonly hostname: string | null;
  readonly address: string | null;
  /** The account's other devices; cloud computers and anything else are left out. */
  readonly devices: ReadonlyArray<DeviceNodePeer>;
}

/** The body of the node's `GET /status`. */
export function parseDeviceNodeStatus(body: unknown): DeviceNodeStatus {
  const value = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const ips = Array.isArray(value.ips) ? value.ips.filter((ip) => typeof ip === "string") : [];
  const peers = Array.isArray(value.peers) ? value.peers : [];
  const devices = peers.flatMap((raw): DeviceNodePeer[] => {
    const peer = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const hostname = str(peer.host);
    const tagged = Array.isArray(peer.tags) && peer.tags.length > 0;
    if (hostname === null || peer.mine !== true || tagged) return [];
    return [{ hostname, address: str(peer.ip), online: peer.online === true, os: str(peer.os) }];
  });
  return {
    running: value.backend_state === "Running",
    hostname: str(value.hostname),
    address: ips.find((ip) => ip.includes(".")) ?? ips[0] ?? null,
    devices: devices.toSorted((a, b) => a.hostname.localeCompare(b.hostname)),
  };
}

/** What marks a line of a cloud computer's `authorized_keys` as a device's gateway channel key. */
const GATEWAY_KEY_MARK = "pac-device-gateway:";

/**
 * The `authorized_keys` lines that let devices installed without the App open their reverse
 * socket on a cloud computer behind the privacy gateway, and nothing else: no command, no
 * terminal, no connection to a port or socket of the computer.
 */
export function deviceGatewayKeyLines(
  devices: ReadonlyArray<{ readonly id: string; readonly gatewayKey?: string }>,
): string {
  return devices
    .flatMap((device) =>
      device.gatewayKey !== undefined &&
      /^tnd_[a-f0-9]{24}$/u.test(device.id) &&
      /^ssh-ed25519 [A-Za-z0-9+/]{68}$/u.test(device.gatewayKey)
        ? [
            `restrict,port-forwarding,permitopen="127.0.0.1:1",command="/bin/false" ${device.gatewayKey} ${GATEWAY_KEY_MARK}${device.id}`,
          ]
        : [],
    )
    .toSorted()
    .join("\n");
}

/**
 * A script for the cloud computer's shell (`sh -s`): replaces the gateway channel lines of its
 * `authorized_keys` with `lines`, leaves every other line alone, and swaps the file in one rename.
 */
export function deviceGatewayKeyScript(lines: string): string {
  return [
    "set -eu",
    "umask 077",
    'f="$HOME/.ssh/authorized_keys"',
    '[ -f "$f" ] || exit 0',
    't="$f.pac-gateway.$$"',
    `{ grep -v ' ${GATEWAY_KEY_MARK}tnd_[a-f0-9]*$' "$f" || true`,
    "cat <<'PAC_DEVICE_GATEWAY_KEYS'",
    ...(lines === "" ? [] : [lines]),
    "PAC_DEVICE_GATEWAY_KEYS",
    '} > "$t"',
    'if cmp -s "$t" "$f"; then rm -f "$t"; else chmod 600 "$t"; mv -f "$t" "$f"; fi',
    "",
  ].join("\n");
}
