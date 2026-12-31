/**
 * What the PAC control plane tells the App about an account: who is signed in, which cloud
 * computers it bought, and how to reach each one (ARCHITECTURE 01 · 1.4 steps 1–4).
 * The parsers turn the control plane's JSON into these shapes and reject anything else,
 * so a malformed answer never becomes an ssh option.
 */
/** Stable wire values for Auto and Relay only. The actual connection path is reported separately. */
export const PAC_CONNECTION_MODES = ["direct", "gateway"] as const;
export type PacConnectionMode = (typeof PAC_CONNECTION_MODES)[number];

/** "ready" once the cloud computer confirmed the requested mode, "switching" before that. */
export type PacConnectionState = "ready" | "switching" | "unknown";

export const PAC_RUNTIME_MODES = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
] as const;
export type PacRuntimeMode = (typeof PAC_RUNTIME_MODES)[number];

export interface PacUser {
  readonly onboardingDone?: boolean;
  readonly email: string;
  readonly name: string | null;
  readonly avatar: string | null;
}

export interface PacComputer {
  /** The control plane offers a one-request relay connection setup. */
  readonly prepareRelay?: true;
  /** `server-<id>`, the control plane's id for a purchased computer. */
  readonly id: string;
  readonly label: string;
  /** Public address and SSH port; only the gateway hop dials them. */
  readonly address: string;
  readonly port: number;
  readonly connectionMode: PacConnectionMode;
  readonly connectionRevision?: number;
  readonly connectionApplied: PacConnectionMode | null;
  readonly connectionState: PacConnectionState;
  readonly maxRuntimeMode: PacRuntimeMode | null;
  /** Older control planes only include the heartbeat in the individual status response. */
  readonly lastSeen?: number | null;
}

export interface PacConnectionStatus {
  readonly id: string;
  readonly connectionMode: PacConnectionMode;
  readonly connectionRevision?: number;
  readonly connectionApplied: PacConnectionMode | null;
  readonly connectionState: PacConnectionState;
  /** Last heartbeat of the cloud computer, epoch milliseconds. */
  readonly lastSeen: number | null;
}

export type PacHop =
  | {
      readonly kind: "ssh";
      readonly host: string;
      readonly port: number;
      readonly username: string;
      readonly privateKey: string;
      readonly hostKeys: ReadonlyArray<string>;
    }
  | {
      readonly kind: "http";
      readonly host: string;
      readonly port: number;
      readonly username: string;
      readonly password: string;
    };

export type PacRoute =
  | {
      readonly mode: "direct";
      readonly controlUrl: string;
      readonly authKey: string;
      /** The cloud computer's name inside the account's private network. */
      readonly hostname: string;
      readonly port: number;
    }
  | {
      readonly mode: "gateway";
      /** Null on a relay-only gateway: the PAC relay is then the one way in. */
      readonly hop: PacHop | null;
      readonly hops?: ReadonlyArray<PacHop>;
    };

export interface PacComputerSecret {
  readonly privateKey: string;
  readonly hostKeys: ReadonlyArray<string>;
  readonly route: PacRoute;
  readonly connectionRevision?: number;
  readonly relay?: boolean;
}

// oxlint-disable-next-line effecttsgo/extends-native-error -- The promise-based account client reports parsing failures outside Effect.
export class PacAccountDataError extends Error {
  override readonly name = "PacAccountDataError";
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const record = (value: unknown, what: string): Json => {
  if (!isRecord(value)) throw new PacAccountDataError(`${what} is missing.`);
  return value;
};

const text = (value: unknown, what: string): string => {
  if (typeof value !== "string" || value.trim() === "") {
    throw new PacAccountDataError(`${what} is missing.`);
  }
  return value;
};

const optionalText = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

const HOST_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._:-]*[A-Za-z0-9])?$/u;

/** A host name or address that is safe to place in an ssh config or a proxy command. */
const host = (value: unknown, what: string): string => {
  const raw = text(value, what).trim();
  if (!HOST_PATTERN.test(raw)) throw new PacAccountDataError(`${what} is not a host name.`);
  return raw;
};

const port = (value: unknown, fallback: number): number => {
  const parsed = typeof value === "number" ? value : fallback;
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new PacAccountDataError("A port is out of range.");
  }
  return parsed;
};

const HOST_KEY_PATTERN = /^(?:ssh-|ecdsa-|sk-)[A-Za-z0-9@.-]+ [A-Za-z0-9+/=]+(?: [^\r\n]*)?$/u;

/** Host keys as `type base64`, the form a known_hosts line continues with. */
const hostKeys = (value: unknown, what: string): ReadonlyArray<string> => {
  if (!Array.isArray(value)) throw new PacAccountDataError(`${what} are missing.`);
  const keys = value.map((key) => {
    const line = typeof key === "string" ? key.trim() : "";
    if (!HOST_KEY_PATTERN.test(line)) throw new PacAccountDataError(`${what} are malformed.`);
    return line.split(" ").slice(0, 2).join(" ");
  });
  if (keys.length === 0) throw new PacAccountDataError(`${what} are missing.`);
  return keys;
};

const connectionMode = (value: unknown): PacConnectionMode =>
  value === "direct" ? "direct" : "gateway";

const appliedMode = (value: unknown): PacConnectionMode | null =>
  value === "direct" || value === "gateway" ? value : null;

const connectionState = (value: unknown): PacConnectionState =>
  value === "ready" || value === "switching" ? value : "unknown";

export const parseRuntimeMode = (value: unknown): PacRuntimeMode | null =>
  PAC_RUNTIME_MODES.find((mode) => mode === value) ?? null;

function revision(value: unknown) {
  if (value === undefined) return {};
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new PacAccountDataError("Invalid connection policy revision.");
  return { connectionRevision: value };
}

export function parseUser(value: unknown): PacUser {
  const user = record(record(value, "The account").user, "The account");
  return {
    email: text(user.email, "The account email"),
    name: optionalText(user.name),
    avatar: optionalText(user.avatar),
    ...(typeof user.onboardingDone === "boolean" ? { onboardingDone: user.onboardingDone } : {}),
  };
}

/** Only computers bought on the website are PAC computers (04 · 4.11). */
export function parseComputers(value: unknown): ReadonlyArray<PacComputer> {
  const { hosts, prepareRelay } = record(value, "The computer list");
  if (!Array.isArray(hosts)) throw new PacAccountDataError("The computer list is missing.");
  return hosts.flatMap((entry): ReadonlyArray<PacComputer> => {
    if (!isRecord(entry) || entry.source !== "purchased") return [];
    const id = text(entry.id, "A computer id");
    if (!/^server-[A-Za-z0-9-]+$/u.test(id)) return [];
    return [
      {
        id,
        ...(prepareRelay === true ? { prepareRelay: true as const } : {}),
        label: optionalText(entry.label) ?? id,
        address: host(entry.hostname, "A computer address"),
        port: port(entry.port, 22),
        ...revision(entry.connectionRevision),
        connectionMode: connectionMode(entry.connectionMode),
        connectionApplied: appliedMode(entry.connectionApplied),
        connectionState: connectionState(entry.connectionState),
        maxRuntimeMode: parseRuntimeMode(entry.maxRuntimeMode),
        ...(entry.lastSeen === null ||
        (typeof entry.lastSeen === "number" && Number.isSafeInteger(entry.lastSeen))
          ? { lastSeen: entry.lastSeen }
          : {}),
      },
    ];
  });
}

/** An order of the account that is not a usable computer yet. */
export interface PacPendingComputer {
  readonly id: string;
  readonly label: string;
  readonly state:
    | "payment"
    | "processing"
    | "setup"
    | "review"
    | "invoice"
    | "backup"
    | "restoring"
    | "backing_up";
  /** Only a verified archive has a deadline, in epoch milliseconds. */
  readonly backupExpiresAt?: number;
}

/** Absent on older control planes: the list is then simply empty. */
export function parsePendingComputers(value: unknown): ReadonlyArray<PacPendingComputer> {
  const pending = isRecord(value) ? value.pending : undefined;
  if (!Array.isArray(pending)) return [];
  return pending.flatMap((entry): ReadonlyArray<PacPendingComputer> => {
    if (!isRecord(entry) || typeof entry.id !== "string") return [];
    if (!/^server-[A-Za-z0-9-]+$/u.test(entry.id)) return [];
    const state =
      entry.state === "payment" && entry.invoiceRequired === true ? "invoice" : entry.state;
    if (
      state !== "payment" &&
      state !== "processing" &&
      state !== "setup" &&
      state !== "review" &&
      state !== "invoice" &&
      state !== "backup" &&
      state !== "restoring" &&
      state !== "backing_up"
    )
      return [];
    const expires = entry.backupExpiresAt;
    const backup =
      state === "backup" &&
      typeof expires === "number" &&
      Number.isSafeInteger(expires) &&
      expires > 0;
    return [
      {
        id: entry.id,
        label: optionalText(entry.label) ?? "",
        state,
        ...(backup && { backupExpiresAt: expires }),
      },
    ];
  });
}

export function parseConnectionStatus(value: unknown): PacConnectionStatus {
  const status = record(value, "The connection status");
  return {
    id: text(status.id, "A computer id"),
    ...revision(status.connectionRevision),
    connectionMode: connectionMode(status.connectionMode),
    connectionApplied: appliedMode(status.connectionApplied),
    connectionState: connectionState(status.connectionState),
    lastSeen: typeof status.lastSeen === "number" ? status.lastSeen : null,
  };
}

function parseHop(value: unknown): PacHop {
  const hop = record(value, "The relay proxy");
  const base = {
    host: host(hop.host, "The relay proxy address"),
    username: text(hop.username, "The relay proxy user"),
  };
  if (hop.kind === "ssh") {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u.test(base.username))
      throw new PacAccountDataError("Invalid SSH proxy username.");
    return {
      kind: "ssh",
      ...base,
      port: port(hop.port, 22),
      privateKey: text(hop.privateKey, "The relay proxy key"),
      hostKeys: hostKeys(hop.hostKeys, "The relay proxy host keys"),
    };
  }
  return {
    kind: "http",
    ...base,
    port: port(hop.port, 3128),
    password: text(hop.password, "The relay proxy password"),
  };
}

/**
 * Relay-only mode requires a PAC relay or a legacy proxy. Never fall back to a direct route.
 */
export function parseComputerSecret(value: unknown): PacComputerSecret {
  const secret = record(value, "The connection details");
  const connection = record(secret.connection, "The connection route");
  const base = {
    ...revision(connection.connectionRevision),
    ...(connection.relay === true && connection.connectionRevision !== undefined
      ? { relay: true }
      : {}),
    privateKey: text(secret.privateKey ?? secret.secret, "The login key"),
    hostKeys: hostKeys(secret.hostKeys, "The computer's host keys"),
  };
  if (connection.mode === "direct") {
    const tailnet = record(connection.tailnet, "The direct route");
    const controlUrl = new URL(text(tailnet.controlUrl, "The direct route's coordinator"));
    if (controlUrl.protocol !== "https:" && controlUrl.protocol !== "http:") {
      throw new PacAccountDataError("The direct route's coordinator is not a web address.");
    }
    return {
      ...base,
      route: {
        mode: "direct",
        controlUrl: controlUrl.toString().replace(/\/$/u, ""),
        authKey:
          tailnet.authKey === undefined && connection.connectionRevision !== undefined
            ? ""
            : text(tailnet.authKey, "The direct route's join key"),
        hostname: host(tailnet.hostname, "The direct route's computer name"),
        port: port(tailnet.port, 22),
      },
    };
  }
  const rawHop = connection.hop ?? secret.hop;
  if (rawHop == null && connection.hops == null && base.relay === true)
    return { ...base, route: { mode: "gateway", hop: null } };
  const hop = parseHop(rawHop);
  if (connection.hops === undefined) return { ...base, route: { mode: "gateway", hop } };
  if (!Array.isArray(connection.hops) || connection.hops.length < 1 || connection.hops.length > 2)
    throw new PacAccountDataError("Invalid relay proxy list.");
  const hops = connection.hops.map(parseHop);
  if (hops.some((item) => item.kind !== "ssh") || JSON.stringify(hops[0]) !== JSON.stringify(hop))
    throw new PacAccountDataError("Invalid primary relay proxy.");
  return { ...base, route: { mode: "gateway", hop, hops } };
}

/** One way a device without a node in the account network (the iPad) reaches a computer. */
export type PacNodelessRoute =
  | { readonly path: "gateway"; readonly hop: PacHop }
  | { readonly path: "relay"; readonly connectionRevision: number };

/**
 * The routes such a device tries, in order: the gateway's hops, then the PAC relay. A direct
 * route is never among them, so a gateway computer without a hop is reached by the relay alone.
 */
export function nodelessRoutes(secret: PacComputerSecret): ReadonlyArray<PacNodelessRoute> {
  const routes: Array<PacNodelessRoute> = [];
  if (secret.route.mode === "gateway" && secret.route.hop !== null) {
    const { hop, hops } = secret.route;
    for (const item of hops && hops.length > 0 ? hops : [hop])
      routes.push({ path: "gateway", hop: item });
  }
  if (secret.relay === true && secret.connectionRevision !== undefined)
    routes.push({ path: "relay", connectionRevision: secret.connectionRevision });
  return routes;
}

/** This device's node in the account's private network (01 · 1.5 设备节点). */
export interface PacDeviceNodeGrant {
  readonly deviceId: string;
  /** The node's name in the private network, unique in the account. */
  readonly hostname: string;
  readonly controlUrl: string;
  /** One-time join key; only needed until the node has joined. */
  readonly authKey: string;
}

export interface PacDeviceNodeEntry {
  readonly id: string;
  readonly name: string;
  readonly os: string;
  readonly hostname: string;
  readonly headless?: true;
  /** Only reported with a usable SSH user and published host key. */
  readonly sshEnabled?: true;
  readonly sshGatewayEnabled?: true;
  /**
   * A device installed without the App that allows control in relay-only mode:
   * the public key it opens its channel to them with.
   */
  readonly gatewayKey?: string;
}

const DEVICE_KEY_PATTERN = /^ssh-ed25519 [A-Za-z0-9+/]{68}$/u;
const DEVICE_ID_PATTERN = /^tnd_[a-f0-9]{24}$/u;

function deviceEntry(value: unknown): PacDeviceNodeEntry {
  const device = record(value, "The device");
  const id = text(device.id, "The device id");
  if (!DEVICE_ID_PATTERN.test(id)) throw new PacAccountDataError("The device id is malformed.");
  const sshEnabled =
    device.sshEnabled === true &&
    typeof device.sshUser === "string" &&
    /^[A-Za-z0-9._-]{1,64}$/u.test(device.sshUser) &&
    typeof device.sshHostKey === "string" &&
    DEVICE_KEY_PATTERN.test(device.sshHostKey);
  const gateway = sshEnabled && device.sshGatewayEnabled === true;
  return {
    id,
    name: text(device.name, "The device name"),
    os: text(device.os, "The device system"),
    hostname: host(device.hostname, "The device's network name"),
    ...(device.headless === true ? { headless: true as const } : {}),
    ...(sshEnabled ? { sshEnabled: true as const } : {}),
    ...(gateway ? { sshGatewayEnabled: true as const } : {}),
    ...(gateway &&
    typeof device.gatewayKey === "string" &&
    DEVICE_KEY_PATTERN.test(device.gatewayKey)
      ? { gatewayKey: device.gatewayKey }
      : {}),
  };
}

export function parseDeviceNodeGrant(value: unknown): PacDeviceNodeGrant {
  const body = record(value, "The device registration");
  const device = deviceEntry(body.device);
  const tailnet = record(body.tailnet, "The device's network access");
  const controlUrl = new URL(text(tailnet.controlUrl, "The network coordinator"));
  if (controlUrl.protocol !== "https:" && controlUrl.protocol !== "http:") {
    throw new PacAccountDataError("The network coordinator is not a web address.");
  }
  return {
    deviceId: device.id,
    hostname: host(tailnet.hostname, "The device's network name"),
    controlUrl: controlUrl.toString().replace(/\/$/u, ""),
    authKey: text(tailnet.authKey, "The device's join key"),
  };
}

export function parseDeviceNodes(value: unknown): ReadonlyArray<PacDeviceNodeEntry> {
  const body = record(value, "The device list");
  if (!Array.isArray(body.devices)) throw new PacAccountDataError("The device list is missing.");
  return body.devices.map(deviceEntry);
}

/** A device's node as the account network has it, with the name it registered when it did. */
export interface PacNetworkNode {
  /** The network coordinator's id for the node; what a removal names. */
  readonly nodeId: string;
  /** The account registration shared with the cloud computer's linked-device list. */
  readonly deviceId?: string;
  readonly hostname: string;
  readonly address: string | null;
  readonly online: boolean;
  /** Older responses can omit the state. Do not treat that as proof a device is offline. */
  readonly onlineUnknown?: true;
  /** ISO time the network last saw it; null when it never reported. */
  readonly lastSeen: string | null;
  /** Null for a node no registration stands behind (a leftover). */
  readonly deviceName: string | null;
  readonly os?: string;
  /** The device was installed without the App (pac-node install). */
  readonly headless?: boolean;
  readonly enrollmentId?: string;
}

/** A one-time install command for a computer without the App, as the account made it. */
export interface PacDeviceInstallCommand {
  readonly code?: string;
  readonly enrollmentId?: string;
  readonly expiresAt: string;
  readonly unix: string;
  readonly windows: string;
}

function enrollmentRef(id: unknown): { enrollmentId?: string } {
  return typeof id === "string" && /^[a-f0-9]{32}$/u.test(id) ? { enrollmentId: id } : {};
}

export function parseDeviceInstallCommand(value: unknown): PacDeviceInstallCommand {
  const body = record(value, "The install command");
  const commands = record(body.commands, "The install command");
  const expiresAt = text(body.expiresAt, "The install command's expiry");
  if (Number.isNaN(Date.parse(expiresAt))) {
    throw new PacAccountDataError("The install command's expiry is malformed.");
  }
  return {
    expiresAt,
    ...enrollmentRef(body.enrollmentId),
    ...(typeof body.code === "string" && /^pe_[a-f0-9]{40}$/u.test(body.code)
      ? { code: body.code }
      : {}),
    unix: text(commands.unix, "The install command"),
    windows: text(commands.windows, "The Windows install command"),
  };
}

const NODE_ID_PATTERN = /^\d{1,20}$/u;

export function parseNetworkNodes(value: unknown): ReadonlyArray<PacNetworkNode> {
  const body = record(value, "The network's device list");
  if (!Array.isArray(body.nodes)) {
    throw new PacAccountDataError("The network's device list is missing.");
  }
  return body.nodes.map((entry): PacNetworkNode => {
    const node = record(entry, "The network device");
    const nodeId = text(node.nodeId, "The network device id");
    if (!NODE_ID_PATTERN.test(nodeId)) {
      throw new PacAccountDataError("The network device id is malformed.");
    }
    const device =
      typeof node.device === "object" && node.device !== null
        ? (node.device as Record<string, unknown>)
        : null;
    return {
      nodeId,
      ...(typeof device?.id === "string" && DEVICE_ID_PATTERN.test(device.id)
        ? { deviceId: device.id }
        : {}),
      hostname: text(node.hostname, "The network device name"),
      address: typeof node.address === "string" && node.address !== "" ? node.address : null,
      online: node.online === true,
      ...(typeof node.online !== "boolean" ? { onlineUnknown: true } : {}),
      lastSeen:
        typeof node.lastSeen === "string" && !Number.isNaN(Date.parse(node.lastSeen))
          ? node.lastSeen
          : null,
      deviceName: typeof device?.name === "string" && device.name !== "" ? device.name : null,
      ...(typeof device?.os === "string" ? { os: device.os } : {}),
      ...enrollmentRef(device?.enrollmentId),
      ...(typeof device?.headless === "boolean" ? { headless: device.headless } : {}),
    };
  });
}

/** A cloud computer's device-access key: what a device needs to let that computer in over SSH. */
export interface PacCloudAccessKey {
  readonly via?: "gateway" | "tailnet";
  readonly serverId: string;
  readonly label: string;
  /** The cloud computer's name in the account network. */
  readonly hostname: string;
  /** Its tag in the account network (`tag:cc-…`). */
  readonly tag: string;
  /** `ssh-ed25519 AAAA…`, no comment. */
  readonly publicKey: string;
}

const CLOUD_TAG_PATTERN = /^tag:cc-[a-z0-9-]+$/u;
const ED25519_KEY_PATTERN = /^ssh-ed25519 [A-Za-z0-9+/=]+$/u;

export function parseCloudAccessKeys(value: unknown): ReadonlyArray<PacCloudAccessKey> {
  const body = record(value, "The cloud computers' keys");
  if (!Array.isArray(body.keys))
    throw new PacAccountDataError("The cloud computers' keys are missing.");
  return body.keys.map((raw) => {
    const entry = record(raw, "The cloud computer's key");
    const tag = text(entry.tag, "The cloud computer's network tag");
    const publicKey = text(entry.publicKey, "The cloud computer's key");
    if (entry.via !== undefined && entry.via !== "tailnet" && entry.via !== "gateway")
      throw new PacAccountDataError("Unknown device access route.");
    if (!CLOUD_TAG_PATTERN.test(tag)) {
      throw new PacAccountDataError("The cloud computer's network tag is malformed.");
    }
    if (!ED25519_KEY_PATTERN.test(publicKey)) {
      throw new PacAccountDataError("The cloud computer's key is malformed.");
    }
    const hostname = host(entry.hostname, "The cloud computer's network name");
    return {
      serverId: text(entry.serverId, "The cloud computer's id"),
      ...(entry.via === "gateway" ? { via: "gateway" as const } : {}),
      label: optionalText(entry.label) ?? hostname,
      hostname,
      tag,
      publicKey,
    };
  });
}

/**
 * A cloud computer in relay-only mode, as the device node reaches it by itself: its
 * address and host keys, and the hop in front of it, or the control plane that issues relay
 * tickets when the gateway has no hop. The node logs in with its own channel key, which the
 * cloud computer only lets open the device's reverse socket.
 */
export interface PacGatewayRoute {
  readonly serverId: string;
  readonly hostname: string;
  readonly tag: string;
  readonly cloud: {
    readonly host: string;
    readonly port: number;
    readonly user: string;
    readonly hostKeys: ReadonlyArray<string>;
  };
  readonly hop?: PacHop;
  readonly relay?: { readonly control: string };
}

/** What the account says about who may come into a device, and how the node reaches the rest. */
export interface PacCloudAccess {
  readonly keys: ReadonlyArray<PacCloudAccessKey>;
  readonly gateways: ReadonlyArray<PacGatewayRoute>;
  /**
   * The network the account's nodes log in to now (Headscale or the control plane's `/api/net`).
   * A node that joined another one rejoins. Null from a control plane that does not say.
   */
  readonly network: { readonly controlUrl: string } | null;
}

const SERVER_ID_PATTERN = /^server-[A-Za-z0-9-]{1,64}$/u;
const USER_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/u;

/** The node asks this origin for relay tickets; it is written to the gateway file as sent. */
function relayControl(value: unknown): { readonly control: string } {
  const control = text(record(value, "The PAC relay").control, "The relay's origin");
  if (!URL.canParse(control) || new URL(control).protocol !== "https:")
    throw new PacAccountDataError("The relay's origin is not a secure web address.");
  return { control };
}

/** An answer without gateways (an older control plane) has none. */
export function parseGatewayRoutes(value: unknown): ReadonlyArray<PacGatewayRoute> {
  const body = record(value, "The cloud computers' keys");
  if (body.gateways === undefined) return [];
  if (!Array.isArray(body.gateways))
    throw new PacAccountDataError("The relay routes are malformed.");
  return body.gateways.map((raw) => {
    const entry = record(raw, "The relay route");
    const serverId = text(entry.serverId, "The cloud computer's id");
    const tag = text(entry.tag, "The cloud computer's network tag");
    if (!SERVER_ID_PATTERN.test(serverId) || !CLOUD_TAG_PATTERN.test(tag))
      throw new PacAccountDataError("The relay route is malformed.");
    const cloud = record(entry.cloud, "The cloud computer's address");
    const user = optionalText(cloud.user) ?? "pac";
    if (!USER_PATTERN.test(user))
      throw new PacAccountDataError("The cloud computer's user is malformed.");
    const relay = entry.relay == null ? null : relayControl(entry.relay);
    if (entry.hop == null && relay === null)
      throw new PacAccountDataError("The relay route has no way in.");
    return {
      serverId,
      hostname: host(entry.hostname, "The cloud computer's network name"),
      tag,
      cloud: {
        host: host(cloud.host, "The cloud computer's address"),
        port: port(cloud.port, 22),
        user,
        hostKeys: hostKeys(cloud.hostKeys, "The cloud computer's host keys"),
      },
      ...(entry.hop == null ? {} : { hop: parseHop(entry.hop) }),
      ...(relay === null ? {} : { relay }),
    };
  });
}

/** An answer without a network (an older control plane) leaves the node where it is. */
function parseNetwork(value: unknown): PacCloudAccess["network"] {
  const body = record(value, "The cloud computers' keys");
  if (body.network === undefined) return null;
  const controlUrl = record(body.network, "The account network").controlUrl;
  // Not a web address: the node stays where it is rather than leaving the network it has.
  if (typeof controlUrl !== "string" || !URL.canParse(controlUrl)) return null;
  if (!["https:", "http:"].includes(new URL(controlUrl).protocol)) return null;
  return { controlUrl };
}

export function parseCloudAccess(value: unknown): PacCloudAccess {
  return {
    keys: parseCloudAccessKeys(value),
    gateways: parseGatewayRoutes(value),
    network: parseNetwork(value),
  };
}
