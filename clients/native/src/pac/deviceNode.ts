/**
 * This device's one node in the account network (ARCHITECTURE 01 · 1.5 设备节点): registered
 * at sign-in, run by the App unless startup service is enabled, removed at sign-out. ssh to direct
 * cloud computers uses its SOCKS port; its own SSH server lets the account's cloud computers
 * work on this device while 「允许云电脑控制这台设备」 is on.
 */
import type {
  PacAccountDevice,
  PacCloudControl,
  PacCloudControlActivity,
  PacDeviceNode,
  PacDevicePairing,
  PacGatewayLink,
  PacNodeLogEntry,
  PacScreenPermission,
} from "@t3tools/pac-bridge";
import { redactConnectionLog } from "@t3tools/pac-bridge/logRedaction";
import {
  isScreenTargetId,
  normalizeWakeMac,
  type PacScreenRoute,
  type PacWakeHelperAction,
  type PacWakeHelperState,
} from "@t3tools/pac-contracts";
import type {
  PacCloudAccess,
  PacDeviceNodeGrant,
  PacGatewayRoute,
  PacNetworkNode,
} from "@t3tools/pac-account/model";
import {
  buildExposeConfig,
  buildScreenConfig,
  buildSshConfig,
  DEVICE_NODE_PORTS,
  deviceNodeArgs,
  launchAgentLabel,
  parseDeviceNodeStatus,
  parseGatewayLinks,
  parseNodeLog,
  parseScreenStatus,
  parseSshConfig,
  parseSshLog,
  parseSshPublicKey,
  parseSshStatus,
  type DeviceNodeStatus,
} from "@t3tools/pac-connection/deviceNode";
import { parsePeerPath, restartDelayMs, type PacNodePath } from "@t3tools/pac-connection/pacNode";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

import type { PacServiceCommand, PacServiceState } from "./bootOnline.ts";
import { WINDOWS_RTC_FILES } from "./nodeExecutable.ts";

/** What `node.json` keeps between runs. */
interface NodeRecord {
  readonly registrationChecked: boolean;
  readonly installId: string;
  readonly socksPort: number;
  readonly statusPort: number;
  readonly deviceId: string | null;
  readonly hostname: string | null;
  readonly controlUrl: string | null;
  /** 「允许云电脑控制这台设备」; null until the person answered once, which counts as off. */
  readonly cloudControl: boolean | null;
  readonly gatewayControl: boolean;
  /** 「允许云电脑查看屏幕并操作键鼠」; off until the person turns it on. */
  readonly screenControl: boolean;
  /** Loopback port each paired device's workspace is reached on, so saved addresses stay valid. */
  readonly forwards: Readonly<Record<string, number>>;
  /** True while a one-time authkey is waiting for a system-service restart to consume it. */
  readonly authKeyPendingRestart?: boolean;
}

export interface LocalWorkspace {
  /** The local server's loopback port, or null while it is stopped. */
  readonly port: () => Promise<number | null>;
  /** A one-time pairing credential for the local server. */
  readonly mintPairing: (label: string) => Promise<{ readonly credential: string }>;
}

export interface DeviceNodeDeps {
  readonly directory: string;
  /**
   * A file every Pac App of this system user reads and writes: where this machine's running
   * node keeps its files, so a second App uses that node instead of taking its place.
   */
  readonly sharedFile: string;
  readonly join: (...parts: ReadonlyArray<string>) => string;
  readonly platform: NodeJS.Platform;
  /** Ask via the screen host serving the active node, which may belong to another PAC install. */
  readonly askMacPermission?:
    | ((permission: PacScreenPermission, config: string) => Promise<number>)
    | undefined;
  readonly pacNodePath: string;
  readonly screenRtcDir?: string;
  readonly home: string;
  /** The name the device shows in the account: the computer name. */
  readonly deviceName: () => Promise<string>;
  readonly readText: (path: string) => Promise<string | null>;
  /** The last `maxBytes` of a file, dropping a partial first line; null when it does not exist. */
  readonly readTail: (path: string, maxBytes: number) => Promise<string | null>;
  /** Writes a file 0600, creating its directory 0700. */
  readonly writeText: (path: string, content: string) => Promise<void>;
  readonly exists: (path: string) => Promise<boolean>;
  /**
   * Copies the executable when the copy differs (0700) or `force` is set; resolves whether it
   * changed. The copy is always the pac-node this App ships: the App's node updates with the App
   * and nothing else.
   */
  readonly copyExecutable: (
    source: string,
    target: string,
    options?: { readonly force?: boolean },
  ) => Promise<boolean>;
  readonly remove: (path: string) => Promise<void>;
  readonly randomHex: (bytes: number) => string;
  readonly freePort: () => Promise<number>;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  readonly random?: () => number;
  /**
   * A stable, hashed id of this machine and system user, so a new data directory (reinstall,
   * dev next to packaged) takes over this device's record instead of adding a device.
   */
  readonly machineId: () => Promise<string | null>;
  readonly register: (input: {
    readonly installId: string;
    readonly name: string;
    readonly os: "darwin" | "linux" | "windows";
    readonly machineId: string | null;
    /** After displacement only an explicit retry can take the record back. */
    readonly takeover: boolean;
    /** The node has no saved key and joins as a new one: what the network holds for it is stale. */
    readonly fresh: boolean;
    /** This App rejoins by itself when the account's network changes. */
    readonly followsNetwork: true;
  }) => Promise<PacDeviceNodeGrant>;
  /** Drops the record only while this install still holds it. */
  readonly unregister: (deviceId: string, installId: string) => Promise<void>;
  /** The account's device nodes as the network has them. */
  readonly networkNodes: () => Promise<ReadonlyArray<PacNetworkNode>>;
  readonly removeNetworkNode: (nodeId: string) => Promise<void>;
  /** `launchctl` with these arguments; resolves its exit code. macOS only. */
  readonly launchctl: (args: ReadonlyArray<string>) => Promise<number>;
  readonly uid: number;
  /** A separate Mac profile must use the signed App's launch daemon, even during an outage. */
  readonly sharedMacService?: {
    readonly directory: string;
    readonly installed: () => Promise<boolean>;
    readonly ownsDevice: (deviceId: string) => Promise<boolean>;
  };
  /**
   * Startup and watchdog retries must never prompt for administrator access. A stopped
   * system service gets a child fallback until it recovers or the user repairs it in Settings.
   */
  readonly systemService?: {
    readonly state: () => Promise<PacServiceState>;
    /** Removes it, for signing out; false when it is still installed. */
    readonly remove: () => Promise<boolean>;
  };
  /** Runs the node as the App's child unless a startup service owns it. */
  readonly child: {
    readonly run: (program: string, args: ReadonlyArray<string>, logFile: string) => void;
    readonly stop: () => void | Promise<void>;
    readonly markHealthy: () => void;
  };
  /** The login name commands of a cloud computer run as on this device. */
  readonly userName: () => string;
  /** Who may come in, and the way to each cloud computer behind the privacy gateway. */
  readonly cloudKeys: (deviceId: string) => Promise<PacCloudAccess>;
  readonly publishSsh: (
    deviceId: string,
    input: {
      readonly installId: string;
      readonly gatewayEnabled?: boolean;
      readonly gatewayKey?: string;
      readonly hostKey: string;
      readonly user: string;
      readonly enabled: boolean;
      readonly followsNetwork?: true;
    },
  ) => Promise<void>;
  /** Starts the loopback endpoint the node relays pairing requests to; returns its URL. */
  readonly servePairHook: (
    token: string,
    handle: (peer: string) => Promise<{ readonly credential: string }>,
  ) => Promise<string>;
  readonly onChange: () => void;
}

const READY_TIMEOUT_MS = 90_000;
const SERVICE_START_TIMEOUT_MS = 10_000;
const WINDOWS_SERVICE_RESTART_TIMEOUT_MS = 90_000;
const SERVICE_EXIT_TIMEOUT_MS = 15_000;
const CLOUD_KEYS_MAX_AGE_MS = 180_000;
const PUBLISH_RETRY_MS = 180_000;
const NETWORK_NODES_MAX_AGE_MS = 180_000;
const ACTIVITY_LIMIT = 100;
const NODE_LOG_LIMIT = 60;

const OS_NAMES = { darwin: "darwin", linux: "linux", win32: "windows" } as const;

const OFF: PacDeviceNode = {
  state: "off",
  hostname: null,
  address: null,
  error: null,
  offersWorkspace: false,
  cloudControl: {
    enabled: false,
    chosen: false,
    listening: false,
    authorizedComputers: [],
    sessions: [],
  },
  screenControl: {
    supported: false,
    enabled: false,
    screenRecording: null,
    accessibility: null,
    binary: null,
  },
  devices: [],
  gatewayLinks: [],
};

interface AuthorizedComputer {
  readonly via?: "gateway";
  readonly serverId?: string;
  readonly tag: string;
  readonly publicKey: string;
  readonly name: string;
  readonly label: string;
}

const describe = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export class DeviceNode {
  readonly #deps: DeviceNodeDeps;
  #record: NodeRecord | null = null;
  readonly #off: PacDeviceNode;
  #view: PacDeviceNode;
  #starting: Promise<void> | null = null;
  #leaving: Promise<void> | null = null;
  #ready: Promise<string> | null = null;
  readonly #refreshes = new Set<Promise<void>>();
  #local: LocalWorkspace | null = null;
  #pairToken: string | null = null;
  #pairUrl: string | null = null;
  #exposeText: string | null = null;
  #authorized: ReadonlyArray<AuthorizedComputer> | null = null;
  #authorizedAt: number | null = null;
  #sshText: string | null = null;
  #screenText: string | null = null;
  #screenRefresh = 0;
  #cloudSync: Promise<void> = Promise.resolve();
  #published: string | null = null;
  #publishAfter = 0;
  #claimed = false;
  /** The account named another network than the one the node joined: rejoin on the next tick. */
  #networkMoved = false;
  #nodes: ReadonlyArray<PacNetworkNode> = [];
  #nodesAt: number | null = null;
  /** Addresses of devices removed here, hidden until the node's peer list drops them. */
  #removed: ReadonlySet<string> = new Set();
  /** Where the node's files are: this App's own directory, or the one of the node it shares. */
  #directory: string;
  #changingWakeGrant = false;
  /** Another App on this machine runs the node; this App only uses it. */
  #shared = false;
  /** The account's last list of cloud computers behind the privacy gateway; null until it answers. */
  #gateways: ReadonlyArray<PacGatewayRoute> | null = null;
  #gatewayText: string | null = null;
  /**
   * Whether the running node keeps the privacy-gateway channels itself (it answers `/gateway`).
   * Only a node from before that (false) needs the App to open them; null while unknown.
   */
  #nodeGateway: boolean | null = null;
  #watchdogFailures = 0;
  #watchdogNextAt = 0;
  /** Installing or removing the system service is under way: neither side may start a node. */
  #handingOver = 0;
  /** This App started the node as its child (Linux, Windows). */
  #childStarted = false;
  /** The App's own child runs because an installed system service is not running. */
  #serviceFallback = false;

  constructor(deps: DeviceNodeDeps) {
    this.#deps = deps;
    this.#off =
      deps.askMacPermission || deps.platform === "win32"
        ? {
            ...OFF,
            screenControl: {
              ...OFF.screenControl,
              supported: true,
              ...(deps.platform === "win32" ? { windowsDesktop: true } : {}),
            },
          }
        : OFF;
    this.#view = this.#off;
    this.#directory = deps.directory;
  }

  get view(): PacDeviceNode {
    return this.#view;
  }

  // The desktop folder picker needs the registration even when the network service
  // is unavailable. Never use this fallback for service access or remote control.
  #offlineRegistration: string | null = null;

  get snapshot(): PacDeviceNode {
    if (this.#view.state !== "offline" || this.#view.deviceId || !this.#offlineRegistration)
      return this.#view;
    return { ...this.#view, deviceId: this.#offlineRegistration };
  }

  async #localRegistration(): Promise<string | null> {
    if (this.#record?.registrationChecked && this.#record.deviceId) return this.#record.deviceId;
    // The Mac service check can fail before loadRecord reads this installation's own
    // registration. Do not touch the service, its directory or a shared pointer here.
    const service = this.#deps.sharedMacService;
    if (!service) return null;
    const own = await this.#readRecordIn(this.#deps.directory);
    if (!own?.registrationChecked || !own.deviceId) return null;
    return (await service.ownsDevice(own.deviceId)) ? own.deviceId : null;
  }

  #file(name: string): string {
    return this.#deps.join(this.#directory, name);
  }

  #set(next: Partial<PacDeviceNode>): void {
    const view = { ...this.#view, ...next };
    if (JSON.stringify(view) === JSON.stringify(this.#view)) return;
    this.#view = view;
    this.#deps.onChange();
  }

  /** Advertise the local server on the account network when it starts or changes port. */
  attachLocalWorkspace(local: LocalWorkspace): void {
    this.#local = local;
    if (this.#record !== null) void this.#writeExpose().catch(() => undefined);
  }

  /** Signed in: make sure the node is installed and running. Safe to call repeatedly. */
  start(): Promise<void> {
    return this.#ensureStarted(false);
  }

  /** User action only. Don't let polls or wakeups take a displaced registration back. */
  retry(): Promise<void> {
    if (this.#starting) return this.#starting;
    if (this.#view.state !== "offline" || this.#handingOver > 0) return Promise.resolve();
    return this.#ensureStarted(true);
  }

  #ensureStarted(retry: boolean): Promise<void> {
    if (this.#leaving) return this.#leaving;
    if (this.#ready !== null && this.#view.state === "connected") return Promise.resolve();
    this.#starting ??= this.#start(retry).finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  /**
   * Watchdog tick while signed in: refreshes the node when it is running, and brings it up again
   * (with exponential backoff on repeated failure, never downgrading an updated binary) whenever
   * it stopped, was unloaded, or never finished starting.
   */
  async supervise(options: { readonly immediate?: boolean } = {}): Promise<void> {
    if (this.#leaving || this.#handingOver > 0) return;
    if (options.immediate) this.#watchdogNextAt = 0;
    if (this.#starting) {
      await this.#starting;
      return;
    }
    if (this.#serviceFallback && this.#record !== null && this.#deps.systemService !== undefined) {
      const service = this.#deps.systemService;
      const record = this.#record;
      const state = await service.state().catch(() => "unknown" as const);
      if (state === "running") {
        // The system service reports a ready node: stop the App's fallback so they never fight,
        // then hand back. If it does not actually answer once the fallback yields, put the
        // fallback back instead of leaving the device offline.
        await this.#stopOwn(record);
        const healthy = await this.#waitServiceHealthy(record, service, SERVICE_START_TIMEOUT_MS);
        if (healthy) {
          this.#childStarted = false;
          this.#serviceFallback = false;
          this.#ready = null;
          this.#set({ state: "connecting", error: null });
          await this.start();
        } else if (!this.#leaving) {
          await this.#startOwn(record, false, true);
        }
        return;
      }
      if (state === "none") this.#serviceFallback = false;
    }
    if (this.#record !== null && this.#view.state !== "off") {
      await this.refresh();
    }
    if (this.#networkMoved && !this.#leaving && this.#handingOver === 0) {
      await this.#followNetwork();
      return;
    }
    if (this.#leaving || this.#view.state === "connected") {
      this.#watchdogFailures = 0;
      this.#watchdogNextAt = 0;
      return;
    }
    if (this.#deps.now() < this.#watchdogNextAt) return;
    await this.start();
    const state: PacDeviceNode["state"] = this.view.state;
    if (state === "connected") {
      this.#watchdogFailures = 0;
      this.#watchdogNextAt = 0;
    } else if (!this.#leaving) {
      this.#watchdogFailures += 1;
      const jitter = this.#deps.random ? this.#deps.random() : 0.5;
      this.#watchdogNextAt = this.#deps.now() + restartDelayMs(this.#watchdogFailures, jitter);
    }
  }

  /** The SOCKS address ssh to a direct cloud computer goes through. */
  async socks(): Promise<string> {
    await this.start();
    const ready = this.#ready;
    if (ready === null) throw new Error(m(msg("This device is not in the account network yet.")));
    return ready;
  }

  /**
   * Installs or removes the system service (`change`) with this App's own node stopped, so one
   * state directory never has two nodes; afterwards whichever should run is brought up.
   */
  async handOver<T>(change: () => Promise<T>): Promise<T> {
    this.#handingOver += 1;
    try {
      await this.#starting?.catch(() => undefined);
      const record = this.#record;
      if (record !== null && !this.#shared) await this.#stopOwn(record);
      return await change();
    } finally {
      this.#handingOver -= 1;
      void this.supervise({ immediate: true }).catch(() => undefined);
    }
  }

  /** Another App on this computer runs the node this App uses. */
  get sharesNode(): boolean {
    return this.#shared;
  }

  /**
   * Remote screen sessions active on this device now: prefers `/status.screenSessions` (which
   * already totals direct and SSH `screen share` sessions on current nodes), falls back to `/ssh`
   * when an older node omits that field, and returns null whenever a configured node cannot be
   * queried (even if the cached view already switched to offline).
   */
  async incomingScreenShares(): Promise<number | null> {
    const record = this.#record;
    if (record === null) return 0;
    const status = await this.#rawScreenSessions(record);
    if (status === null) return null;
    if (status.known) return status.count;
    const ssh = await this.#sshStatus(record);
    if (ssh === null) return null;
    return ssh.sessions.filter((session) => /\bscreen\s+share\b/u.test(session.command ?? ""))
      .length;
  }

  /**
   * Reads `screenSessions` straight from `/status` JSON: returns `{ known: true, count }` when
   * present, `{ known: false }` when an older node omits it, or null when the node does not answer.
   */
  async #rawScreenSessions(
    record: NodeRecord,
  ): Promise<{ readonly known: true; readonly count: number } | { readonly known: false } | null> {
    try {
      const response = await this.#deps.fetch(`http://127.0.0.1:${record.statusPort}/status`, {
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) return null;
      const body: unknown = await response.json();
      if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
      const raw = body as Record<string, unknown>;
      if (!Object.hasOwn(raw, "screenSessions") || raw.screenSessions === undefined) {
        return { known: false };
      }
      const count = raw.screenSessions;
      if (typeof count === "number" && Number.isInteger(count) && count >= 0) {
        return { known: true, count };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * The Mac service runs inside Pac.app. Windows needs an updatable copy outside the installer.
   */
  async serviceCommand(
    options: { readonly ensureProgram?: boolean } = {},
  ): Promise<PacServiceCommand | null> {
    const record = this.#record;
    if (record === null || record.deviceId === null || this.#shared) return null;
    const program = this.#serviceProgram();
    if (this.#deps.platform === "win32" && options.ensureProgram !== false) {
      await this.#syncWindowsService();
    }
    return { program, args: this.#command(record), logFile: this.#file("node.log") };
  }

  async #start(retry = false): Promise<void> {
    this.#set({ state: "connecting", error: null });
    const ready = this.#loadRecord(retry).then((record) => this.#bringUp(record, retry));
    this.#ready = ready;
    ready.catch(() => undefined);
    await ready.then(
      () => undefined,
      async (cause: unknown) => {
        this.#ready = null;
        if (!this.#view.deviceId && !this.#leaving) {
          this.#offlineRegistration = await this.#localRegistration().catch(() => null);
        }
        this.#set({ state: "offline", error: describe(cause) });
      },
    );
  }

  /**
   * Two Apps on one machine (an installed one and a development one, say) share one node: the
   * App that finds a running node of the same account uses it as it is, and drops its own.
   */
  async #useSharedNode(retry: boolean): Promise<NodeRecord | null> {
    const own = this.#deps.directory;
    const service = this.#deps.sharedMacService;
    if (service && (await service.installed())) {
      // Only the native helper can attest to the daemon's directory. Never send a join key
      // to a path from the user-writable shared pointer.
      const record = await this.#readRecordIn(service.directory);
      if (!record?.deviceId || !(await service.ownsDevice(record.deviceId)) || this.#leaving) {
        throw new Error(m(msg("PAC could not verify this device for this account.")));
      }
      if (!this.#shared) {
        const mine = await this.#readRecordIn(own);
        if (mine) await this.#uninstall(mine);
      }
      this.#directory = service.directory;
      this.#shared = true;
      this.#childStarted = false;
      this.#serviceFallback = false;
      this.#forgetFiles();
      this.#record = record;
      if (!(await this.#status(record))?.running) {
        const daemon = this.#deps.systemService;
        if (!retry || !daemon) throw new Error(m(msg("The PAC device service is offline.")));
        const registered = await this.#registerOnce(record, false, true);
        await this.#deps.writeText(this.#file("service-restart"), this.#deps.randomHex(16));
        const exited = await this.#waitServiceExit(daemon);
        await this.#waitRunning(registered);
        // The owner may have signed out or changed control permissions during the restart.
        const current = await this.#readRecord();
        if (
          current?.installId !== registered.installId ||
          current.deviceId !== registered.deviceId
        ) {
          throw new Error(m(msg("The PAC device changed during registration.")));
        }
        this.#record = current;
        if (exited) await this.#clearJoinKey(current);
        return this.#record;
      }
      return record;
    }
    let directory: string | null = null;
    try {
      const pointer = JSON.parse((await this.#deps.readText(this.#deps.sharedFile)) ?? "null") as {
        directory?: unknown;
      } | null;
      if (typeof pointer?.directory === "string" && pointer.directory !== own) {
        directory = pointer.directory;
      }
    } catch {
      directory = null;
    }
    const mine = this.#shared ? null : await this.#readRecordIn(own);
    if (directory !== null) {
      const record = await this.#readRecordIn(directory);
      const status =
        record === null || record.deviceId === null ? null : await this.#status(record);
      if (record !== null && status?.running === true) {
        // The same device record, or a node the account's network lists: the same account.
        const sameAccount =
          this.#shared ||
          mine?.deviceId === record.deviceId ||
          (status.address !== null &&
            ((await this.#deps.networkNodes().catch(() => null))?.some(
              (node) => node.address === status.address,
            ) ??
              false));
        if (sameAccount) {
          if (mine !== null) await this.#uninstall(mine);
          if (!this.#shared) await this.#deps.remove(own);
          this.#directory = directory;
          this.#shared = true;
          this.#childStarted = false;
          this.#serviceFallback = false;
          this.#forgetFiles();
          this.#record = record;
          return record;
        }
      }
    }
    if (this.#shared) {
      // The node this App used is gone: it runs its own from here on.
      this.#directory = own;
      this.#shared = false;
      this.#childStarted = false;
      this.#serviceFallback = false;
      this.#forgetFiles();
      this.#record = null;
    }
    return null;
  }

  /** What this App last wrote or published says nothing about another directory's files. */
  #forgetFiles(): void {
    this.#exposeText = null;
    this.#authorized = null;
    this.#authorizedAt = null;
    this.#sshText = null;
    this.#screenText = null;
    this.#published = null;
    this.#publishAfter = 0;
    this.#gateways = null;
    this.#gatewayText = null;
    this.#nodeGateway = null;
  }

  async #uninstall(record: NodeRecord): Promise<void> {
    await this.#deps.child.stop();
    this.#childStarted = false;
    this.#serviceFallback = false;
    await this.#removeLegacyAgent(record);
  }

  async #removeLegacyAgent(record: NodeRecord): Promise<void> {
    if (this.#deps.platform !== "darwin") return;
    const path = this.#plistPath(record);
    if (!(await this.#deps.exists(path))) return;
    const target = `gui/${this.#deps.uid}/${launchAgentLabel(record.installId)}`;
    if (
      (await this.#deps.launchctl(["bootout", target])) !== 0 &&
      (await this.#deps.launchctl(["print", target])) === 0
    ) {
      throw new Error(m(msg("Could not stop the previous PAC login item.")));
    }
    await this.#deps.remove(path);
  }

  async #loadRecord(retry: boolean): Promise<NodeRecord> {
    const shared = await this.#useSharedNode(retry);
    if (shared !== null) return shared;
    const existing = this.#record ?? (await this.#readRecord());
    if (existing !== null) {
      this.#record = existing;
      return existing;
    }
    const record: NodeRecord = {
      registrationChecked: false,
      installId: this.#deps.randomHex(16),
      socksPort: await this.#deps.freePort(),
      statusPort: await this.#deps.freePort(),
      deviceId: null,
      hostname: null,
      controlUrl: null,
      cloudControl: null,
      gatewayControl: false,
      screenControl: false,
      forwards: {},
    };
    await this.#saveRecord(record);
    return record;
  }

  #readRecord(): Promise<NodeRecord | null> {
    return this.#readRecordIn(this.#directory);
  }

  async #readRecordIn(directory: string): Promise<NodeRecord | null> {
    const raw = await this.#deps.readText(this.#deps.join(directory, "node.json"));
    let record: NodeRecord | null = null;
    try {
      const parsed = raw === null ? null : (JSON.parse(raw) as Partial<NodeRecord>);
      if (
        parsed &&
        typeof parsed.installId === "string" &&
        /^[a-f0-9]{32}$/u.test(parsed.installId) &&
        Number.isInteger(parsed.socksPort) &&
        Number.isInteger(parsed.statusPort)
      ) {
        record = {
          registrationChecked: parsed.registrationChecked === true,
          installId: parsed.installId,
          socksPort: parsed.socksPort as number,
          statusPort: parsed.statusPort as number,
          deviceId: typeof parsed.deviceId === "string" ? parsed.deviceId : null,
          hostname: typeof parsed.hostname === "string" ? parsed.hostname : null,
          controlUrl: typeof parsed.controlUrl === "string" ? parsed.controlUrl : null,
          cloudControl: typeof parsed.cloudControl === "boolean" ? parsed.cloudControl : null,
          gatewayControl: parsed.cloudControl === true && parsed.gatewayControl === true,
          screenControl: parsed.screenControl === true,
          forwards:
            typeof parsed.forwards === "object" && parsed.forwards !== null ? parsed.forwards : {},
          ...(parsed.authKeyPendingRestart === true ? { authKeyPendingRestart: true } : {}),
        };
      }
    } catch {
      record = null;
    }
    return record;
  }

  async #saveRecord(record: NodeRecord): Promise<void> {
    this.#record = record;
    await this.#deps.writeText(this.#file("node.json"), `${JSON.stringify(record, null, 2)}\n`);
  }

  async #bringUp(initial: NodeRecord, retry: boolean): Promise<string> {
    let record = initial;
    if (this.#shared) {
      // The node runs already, installed and registered by the App whose directory this is.
      await this.#ensurePairHook();
      await this.#writeExpose();
      await this.refresh();
      return `127.0.0.1:${record.socksPort}`;
    }
    // Retire this install's old autostart even if registration later fails offline.
    await this.#removeLegacyAgent(record);
    // The node keeps its identity in the state directory: tailscaled.state on a Headscale network,
    // pacnet.json on the control plane's own (shared/pac-node internal/tunnel/pacnet.go).
    const joined =
      (await this.#deps.exists(this.#file("tsnet/tailscaled.state"))) ||
      (await this.#deps.exists(this.#file("tsnet/pacnet.json")));
    const hasIdentity = joined && record.deviceId !== null && record.hostname !== null;
    let registered = false;
    const reclaim = retry && !(await this.#status(record))?.running;
    if (reclaim || !hasIdentity || !record.registrationChecked) {
      try {
        record = await this.#registerOnce(record, !joined, reclaim);
        registered = true;
      } catch (error) {
        // A temporary account outage must not disable a healthy pre-upgrade node.
        if (
          !hasIdentity ||
          !(error instanceof Error && "failure" in error && error.failure === "unreachable")
        )
          throw error;
      }
    }
    await this.#ensurePairHook();
    await this.#writeExpose();
    await this.#writeSsh(record);
    await this.#writeGateway(record);
    await this.#writeScreen(record);
    const pendingKey =
      registered ||
      (Boolean(record.authKeyPendingRestart) && (await this.#deps.exists(this.#file("authkey"))));
    // Restart if a fresh one-time join key was just written so an already-loaded service reads it.
    let keyConsumed = await this.#install(record, registered, pendingKey);
    try {
      await this.#waitRunning(record);
    } catch (cause) {
      // The account network may have dropped this node (removed from another device):
      // join again with a fresh key, once.
      if (!joined || this.#handingOver > 0) throw cause;
      if (!registered) record = await this.#registerOnce(record, false);
      keyConsumed = await this.#install(record, true, true);
      await this.#waitRunning(record);
    }
    // Only remove the one-time key once the restarted process is confirmed up (or no fresh restart
    // was needed). Otherwise persist authKeyPendingRestart so even a subsequent App launch will
    // not delete the pending key while the old service process is still running.
    if (keyConsumed) await this.#clearJoinKey(record);
    this.#claimed = true;
    this.#deps.child.markHealthy();
    const pointer = `${JSON.stringify({ directory: this.#deps.directory }, null, 2)}\n`;
    if ((await this.#deps.readText(this.#deps.sharedFile)) !== pointer) {
      await this.#deps.writeText(this.#deps.sharedFile, pointer).catch(() => undefined);
    }
    await this.refresh();
    return `127.0.0.1:${record.socksPort}`;
  }

  /**
   * Joins the network the account is on now: a fresh registration hands out its address and a key,
   * and the node restarts with them. Its identity for the other network stays in its own file.
   */
  async #followNetwork(): Promise<void> {
    this.#networkMoved = false;
    const record = this.#record;
    if (record === null || this.#starting) return;
    await this.#saveRecord({ ...record, registrationChecked: false });
    this.#ready = null;
    this.#starting = this.#start().finally(() => {
      this.#starting = null;
    });
    await this.#starting;
  }

  async #clearJoinKey(record: NodeRecord): Promise<void> {
    await this.#deps.remove(this.#file("authkey"));
    if ((this.#record ?? record).authKeyPendingRestart) {
      const { authKeyPendingRestart: _cleared, ...rest } = this.#record ?? record;
      await this.#saveRecord(rest);
    }
  }

  async #registerOnce(record: NodeRecord, fresh: boolean, retry = false): Promise<NodeRecord> {
    const os = OS_NAMES[this.#deps.platform as keyof typeof OS_NAMES] ?? "linux";
    // Only initial registration and an explicit retry may reclaim a displaced device.
    const grant = await this.#deps.register({
      installId: record.installId,
      name: (await this.#deps.deviceName()).slice(0, 64) || "PAC",
      os,
      machineId: await this.#deps.machineId().catch(() => null),
      takeover: retry || !this.#claimed,
      fresh,
      followsNetwork: true,
    });
    if (this.#shared) {
      const current = await this.#readRecord();
      if (
        current?.installId !== record.installId ||
        current.deviceId !== record.deviceId ||
        current.deviceId !== grant.deviceId ||
        this.#leaving
      ) {
        throw new Error(m(msg("The PAC device changed during registration.")));
      }
      this.#record = current;
    }
    this.#claimed = true;
    this.#published = null;
    this.#publishAfter = 0;
    // The 「开机即在线」 service starts the node with the address it was installed with; the node
    // reads this file instead (pac-node up), so a network the account moved to reaches it too.
    await this.#deps.writeText(this.#file("control-url"), `${grant.controlUrl}\n`);
    await this.#deps.writeText(this.#file("authkey"), `${grant.authKey}\n`);
    // The switch may have been flipped while the registration was on its way.
    const next = {
      ...(this.#record ?? record),
      registrationChecked: true,
      deviceId: grant.deviceId,
      hostname: grant.hostname,
      controlUrl: grant.controlUrl,
      authKeyPendingRestart: true,
    };
    await this.#saveRecord(next);
    this.#set({ hostname: grant.hostname, deviceId: grant.deviceId });
    return next;
  }

  #serviceProgram(): string {
    return this.#deps.platform === "win32"
      ? this.#file("bin/pac-node.exe")
      : this.#deps.pacNodePath;
  }

  #command(record: NodeRecord): ReadonlyArray<string> {
    return deviceNodeArgs({
      pacNodePath: this.#deps.pacNodePath,
      stateDir: this.#file("tsnet"),
      controlUrl: record.controlUrl ?? "",
      authKeyFile: this.#file("authkey"),
      hostname: record.hostname ?? "pac-device",
      socksPort: record.socksPort,
      statusPort: record.statusPort,
      exposeFile: this.#file("expose.json"),
      ...(this.#deps.platform === "darwin"
        ? { gatewayFile: this.#file("gateway.json"), gatewayDir: this.#gatewayDir() }
        : {}),
      sshFile: this.#file("ssh.json"),
      sshHostKeyFile: this.#file("ssh_host_ed25519_key"),
      sshLogFile: this.#file("ssh.log"),
    });
  }

  #plistPath(record: NodeRecord): string {
    return this.#deps.join(
      this.#deps.home,
      "Library",
      "LaunchAgents",
      `${launchAgentLabel(record.installId)}.plist`,
    );
  }

  async #startOwn(record: NodeRecord, restart: boolean, fallback: boolean): Promise<boolean> {
    if (restart) await this.#deps.child.stop();
    this.#deps.child.run(this.#deps.pacNodePath, this.#command(record), this.#file("node.log"));
    this.#childStarted = true;
    this.#serviceFallback = fallback;
    return true;
  }

  /** Returns false when a pending join key is waiting on a system service whose exit has not been observed. */
  async #install(record: NodeRecord, restart = false, pendingKey = restart): Promise<boolean> {
    if (this.#handingOver > 0) {
      await this.#stopOwn(record);
      return !pendingKey;
    }
    const service = this.#deps.systemService;
    if (service !== undefined && (await this.#runByService(record, service))) {
      await this.#stopOwn(record, { forceCopy: restart });
      if (pendingKey) {
        // Ask launchd's process to reload the one-time key without modifying the signed bundle.
        if (this.#deps.platform === "darwin") {
          await this.#deps.writeText(this.#file("service-restart"), this.#deps.randomHex(16));
        }
        const exited = await this.#waitServiceExit(service);
        if (!exited) return false;
      }
      const timeoutMs =
        pendingKey && this.#deps.platform === "win32"
          ? WINDOWS_SERVICE_RESTART_TIMEOUT_MS
          : SERVICE_START_TIMEOUT_MS;
      if (!(await this.#waitService(service, timeoutMs))) {
        if (this.#handingOver > 0) {
          await this.#stopOwn(record);
          return true;
        }
        // An installed service that does not start must not leave this device offline:
        // the App runs its own node until the system service is repaired.
        return await this.#startOwn(record, false, true);
      }
      this.#childStarted = false;
      this.#serviceFallback = false;
      return true;
    }
    if (this.#handingOver > 0) {
      await this.#stopOwn(record);
      return true;
    }
    return await this.#startOwn(record, restart, false);
  }

  /**
   * Whether a system service runs the node. When `app-service status` cannot say, a node already
   * answering on the status port that is not this App's own is taken to be the service's.
   */
  async #runByService(
    record: NodeRecord,
    service: NonNullable<DeviceNodeDeps["systemService"]>,
  ): Promise<boolean> {
    const state = await service.state();
    if (state !== "unknown") return state !== "none";
    if (this.#childStarted) return false;
    return (await this.#status(record)) !== null;
  }

  /**
   * Waits for the OS service manager to report the service as stopped after a restart request.
   * Transient `/status` failures while the service remains `running` never count as an exit.
   */
  async #waitServiceExit(service: NonNullable<DeviceNodeDeps["systemService"]>): Promise<boolean> {
    const deadline = this.#deps.now() + SERVICE_EXIT_TIMEOUT_MS;
    while (this.#deps.now() < deadline) {
      if (this.#handingOver > 0) return false;
      if ((await service.state()) === "stopped") return true;
      await this.#deps.sleep(500);
    }
    return false;
  }

  async #waitService(
    service: NonNullable<DeviceNodeDeps["systemService"]>,
    timeoutMs = SERVICE_START_TIMEOUT_MS,
  ): Promise<boolean> {
    const deadline = this.#deps.now() + timeoutMs;
    for (;;) {
      if (this.#handingOver > 0) return true;
      const state = await service.state();
      if (state === "running" || state === "unknown") return true;
      if (state === "none" || this.#deps.now() >= deadline) return false;
      await this.#deps.sleep(2_000);
    }
  }

  /** A service process being alive is not enough: the node must also answer on its status port. */
  async #waitServiceHealthy(
    record: NodeRecord,
    service: NonNullable<DeviceNodeDeps["systemService"]>,
    timeoutMs: number,
  ): Promise<boolean> {
    const deadline = this.#deps.now() + timeoutMs;
    const maxTries = Math.ceil(timeoutMs / 500);
    for (let attempt = 0; attempt < maxTries; attempt++) {
      if ((await service.state()) === "running" && (await this.#status(record))?.running) {
        return true;
      }
      if (this.#leaving || this.#handingOver > 0 || this.#deps.now() >= deadline) return false;
      await this.#deps.sleep(500);
    }
    return false;
  }

  // The installed service compares argv on every update. Keep its command stable
  // and install the optional helper next to its node just like the App bundle.
  async #syncWindowsService(force = false): Promise<void> {
    const source = this.#deps.screenRtcDir;
    const helper = this.#file("bin/rtc/pac-screen-volc.exe");
    if (source || (await this.#deps.exists(helper))) {
      const disabled = this.#file("bin/rtc.disabled");
      try {
        // A running Windows binary can be locked. Refuse new sessions during an
        // update, after an interrupted copy, or after rolling back to a bundle without RTC.
        await this.#deps.writeText(disabled, "disabled");
        if (source) {
          for (const name of WINDOWS_RTC_FILES) {
            await this.#deps.copyExecutable(
              this.#deps.join(source, name),
              this.#file(`bin/rtc/${name}`),
            );
          }
          await this.#deps.remove(disabled);
        } else {
          await this.#deps.remove(helper);
        }
      } catch {
        // An incomplete RTC update must not prevent normal device access.
        await this.#deps.remove(helper).catch(() => undefined);
      }
    }
    await this.#deps.copyExecutable(
      this.#deps.pacNodePath,
      this.#serviceProgram(),
      force ? { force: true } : undefined,
    );
  }

  /** Stops the node this App started itself, keeping the copy a service runs current. */
  async #stopOwn(
    record: NodeRecord,
    options: { readonly forceCopy?: boolean } = {},
  ): Promise<void> {
    if (this.#deps.platform === "win32") {
      await this.#syncWindowsService(options.forceCopy);
    }
    await this.#uninstall(record);
  }

  async #waitRunning(record: NodeRecord): Promise<void> {
    const deadline = this.#deps.now() + READY_TIMEOUT_MS;
    while (this.#deps.now() < deadline) {
      if (this.#handingOver > 0)
        throw new Error(m(msg("Handing the device node over to the service.")));
      const status = await this.#status(record);
      if (status?.running) return;
      await this.#deps.sleep(500);
    }
    throw new Error(
      m(
        msg(
          "This device could not join the account network: the coordination service or PAC Channel could not be reached.",
        ),
      ),
    );
  }

  async #status(record: NodeRecord): Promise<DeviceNodeStatus | null> {
    try {
      const response = await this.#deps.fetch(`http://127.0.0.1:${record.statusPort}/status`, {
        signal: AbortSignal.timeout(3_000),
      });
      return response.ok ? parseDeviceNodeStatus(await response.json()) : null;
    } catch {
      return null;
    }
  }

  /**
   * The node's channels to the cloud computers behind the privacy gateway. A channel still being
   * set up is reported with its last failure, so the App can show the wait instead of "offline".
   */
  async #gatewayLinks(
    record: NodeRecord,
    timeoutMs = 3_000,
  ): Promise<ReadonlyArray<PacGatewayLink>> {
    if (this.#nodeGateway === false) return [];
    try {
      const response = await this.#deps.fetch(`http://127.0.0.1:${record.statusPort}/gateway`, {
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status === 404) return [];
      return response.ok ? parseGatewayLinks(await response.json()) : this.#view.gatewayLinks;
    } catch {
      return this.#view.gatewayLinks;
    }
  }

  /** During an interruption only, refresh the local channel without touching the account. */
  async checkGatewayRecovery(): Promise<void> {
    const record = this.#record;
    const before = this.#view.gatewayLinks;
    if (
      !record ||
      this.#leaving ||
      this.#refreshes.size ||
      this.#view.state !== "connected" ||
      !before.some((link) => !link.connected)
    )
      return;
    const gatewayLinks = await this.#gatewayLinks(record, 250);
    if (
      !this.#leaving &&
      this.#record === record &&
      this.#view.gatewayLinks === before &&
      this.#view.state === "connected"
    ) {
      this.#set({ gatewayLinks });
    }
  }

  /**
   * Reads the node's state and peers, and offers what this device runs now. `keys` asks the
   * account again which cloud computers are let in and what it knows of the other devices;
   * otherwise those answers are up to a few minutes old.
   */
  async refresh(options: { readonly keys?: boolean } = {}): Promise<void> {
    if (this.#leaving) return;
    const refresh = this.#refresh(options);
    this.#refreshes.add(refresh);
    try {
      await refresh;
    } finally {
      this.#refreshes.delete(refresh);
    }
  }

  async #refresh(options: { readonly keys?: boolean }): Promise<void> {
    if (this.#record === null || this.#view.state === "off") return;
    // Another App on this machine may have flipped a switch of the node both use.
    const record = (await this.#readRecord()) ?? this.#record;
    this.#record = record;
    await this.#writeExpose().catch(() => undefined);
    await this.#syncCloudControl(record, options.keys === true).catch(() => undefined);
    // The node is asked about macOS permissions only while the screen switch is on.
    await this.#syncScreenControl(record, record.screenControl).catch(() => undefined);
    const status = await this.#status(record);
    if (status === null || !status.running) {
      if (this.#view.state === "connected") this.#set({ state: "offline", error: null });
      return;
    }
    await this.#loadNetworkNodes(options.keys === true);
    const present = new Set(status.devices.map((device) => device.address));
    this.#removed = new Set([...this.#removed].filter((address) => present.has(address)));
    const devices: PacAccountDevice[] = status.devices
      .filter((device) => device.address === null || !this.#removed.has(device.address))
      .map((device) => {
        const known =
          device.address === null
            ? undefined
            : this.#nodes.find((node) => node.address === device.address);
        return {
          hostname: device.hostname,
          online: device.online,
          os: device.os,
          address: device.address,
          name: known?.deviceName ?? null,
          nodeId: known?.nodeId ?? null,
          ...(known?.deviceId ? { deviceId: known.deviceId } : {}),
          lastSeen: known?.lastSeen ?? null,
          ...(known?.enrollmentId ? { enrollmentId: known.enrollmentId } : {}),
          ...(known?.headless === true ? { headless: true } : {}),
        };
      });
    this.#watchdogFailures = 0;
    this.#watchdogNextAt = 0;
    this.#set({
      state: "connected",
      error: null,
      ...(record.deviceId ? { deviceId: record.deviceId } : {}),
      hostname: status.hostname,
      address: status.address,
      devices,
      gatewayLinks: await this.#gatewayLinks(record),
    });
    // Keep the loopback forwards of devices paired earlier, so their saved addresses work.
    for (const [hostname, port] of Object.entries(record.forwards)) {
      if (devices.some((device) => device.hostname === hostname && device.online)) {
        void this.#forward(record, hostname, DEVICE_NODE_PORTS.t3, port).catch(() => undefined);
      }
    }
  }

  /** What the account knows of its devices; an account that cannot be asked keeps its last answer. */
  async #loadNetworkNodes(askAccount: boolean): Promise<void> {
    const now = this.#deps.now();
    if (!askAccount && this.#nodesAt !== null && now - this.#nodesAt < NETWORK_NODES_MAX_AGE_MS) {
      return;
    }
    this.#nodesAt = now;
    const nodes = await this.#deps.networkNodes().catch(() => null);
    if (nodes !== null) this.#nodes = nodes;
  }

  /**
   * Removes another device of the account: its node, and its record with it. A device with the
   * App must be offline (it signs out there); one installed without the App has no sign-out.
   */
  async removeDevice(nodeId: string): Promise<void> {
    const device = this.#view.devices.find((entry) => entry.nodeId === nodeId);
    if (device === undefined)
      throw new Error(m(msg("This device is no longer in the account network.")));
    if (device.online && device.headless !== true) {
      throw new Error(m(msg("This device is online. Sign out of PAC on it to remove it.")));
    }
    await this.#deps.removeNetworkNode(nodeId);
    if (device.address !== null) this.#removed = new Set([...this.#removed, device.address]);
    this.#nodes = this.#nodes.filter((node) => node.nodeId !== nodeId);
    this.#set({ devices: this.#view.devices.filter((entry) => entry.nodeId !== nodeId) });
  }

  async #ensurePairHook(): Promise<void> {
    if (this.#pairUrl !== null) return;
    const token = this.#deps.randomHex(32);
    this.#pairUrl = await this.#deps.servePairHook(token, (peer) => this.#mint(peer));
    this.#pairToken = token;
  }

  async #mint(peer: string): Promise<{ readonly credential: string }> {
    const local = this.#local;
    if (local === null || (await local.port()) === null) {
      throw new Error(m(msg("The workspace on this device is not running.")));
    }
    return local.mintPairing(`Pac · ${peer}`.slice(0, 80));
  }

  async #writeExpose(): Promise<void> {
    const port = this.#local ? await this.#local.port() : null;
    const pair =
      this.#pairUrl !== null && this.#pairToken !== null
        ? { url: this.#pairUrl, token: this.#pairToken }
        : null;
    const text = `${JSON.stringify(buildExposeConfig({ t3Port: port, pair }), null, 2)}\n`;
    this.#set({ offersWorkspace: port !== null });
    if (text === this.#exposeText && !this.#shared) return;
    const current = await this.#deps.readText(this.#file("expose.json"));
    if (current !== text) {
      // One node offers one workspace: the App that wrote first keeps it while it runs.
      if (current !== null && text !== this.#exposeText && (await this.#otherAppOffers(current))) {
        return;
      }
      await this.#deps.writeText(this.#file("expose.json"), text);
    }
    this.#exposeText = text;
  }

  /** Whether the pairing endpoint an `expose.json` names is another App's and still answers. */
  async #otherAppOffers(expose: string): Promise<boolean> {
    let url: unknown = null;
    try {
      url = (JSON.parse(expose) as { pair?: { url?: unknown } | null }).pair?.url;
    } catch {
      return false;
    }
    if (typeof url !== "string" || url === this.#pairUrl) return false;
    return this.#deps.fetch(url, { signal: AbortSignal.timeout(2_000) }).then(
      () => true,
      () => false,
    );
  }

  /** The cloud computers let in: the account's last answer, else what `ssh.json` already says. */
  async #authorizedComputers(): Promise<ReadonlyArray<AuthorizedComputer>> {
    if (this.#authorized === null) {
      const saved = parseSshConfig(await this.#deps.readText(this.#file("ssh.json")));
      this.#authorized = (saved?.authorized ?? []).map((entry) => ({
        ...entry,
        label: entry.name,
      }));
    }
    return this.#authorized;
  }

  /**
   * The cloud computers behind the privacy gateway, for the node: it connects to them by itself,
   * so the channel stays up whichever App is open, or none. Both switches off: an empty list,
   * and the node closes the channels. Before the account answered, the node keeps its last list.
   */
  async #writeGateway(record: NodeRecord): Promise<void> {
    if (this.#deps.platform !== "darwin" || record.deviceId === null) return;
    const on = record.cloudControl === true && record.gatewayControl;
    if (on && this.#gateways === null) return;
    const gateways = on ? (this.#gateways ?? []) : [];
    const text = `${JSON.stringify({ deviceId: record.deviceId, gateways }, null, 2)}\n`;
    if (text === this.#gatewayText) return;
    const path = this.#file("gateway.json");
    if ((await this.#deps.readText(path)) !== text) await this.#deps.writeText(path, text);
    this.#gatewayText = text;
  }

  /** Whether the running node keeps the privacy-gateway channels itself; null when it does not answer. */
  async #servesGateway(record: NodeRecord): Promise<boolean | null> {
    try {
      const response = await this.#deps.fetch(`http://127.0.0.1:${record.statusPort}/gateway`, {
        signal: AbortSignal.timeout(3_000),
      });
      this.#nodeGateway = response.ok ? true : response.status === 404 ? false : null;
    } catch {
      this.#nodeGateway = null;
    }
    return this.#nodeGateway;
  }

  async #writeSsh(record: NodeRecord): Promise<void> {
    const config = buildSshConfig({
      enabled: record.cloudControl === true,
      authorized: (await this.#authorizedComputers()).filter(
        (key) => !key.via || record.gatewayControl,
      ),
    });
    const text = `${JSON.stringify(config, null, 2)}\n`;
    if (text === this.#sshText) return;
    await this.#deps.writeText(this.#file("ssh.json"), text);
    this.#sshText = text;
  }

  #syncCloudControl(record: NodeRecord, askAccount: boolean): Promise<void> {
    const run = this.#cloudSync.then(async () => {
      const current = await this.#readRecord();
      if (current?.deviceId === record.deviceId) await this.#applyCloudControl(current, askAccount);
    });
    this.#cloudSync = run.catch(() => undefined);
    return run;
  }

  async #applyCloudControl(record: NodeRecord, askAccount: boolean): Promise<void> {
    const deviceId = record.deviceId;
    if (deviceId === null) return;
    const enabled = record.cloudControl === true;
    const now = this.#deps.now();
    const hostKey = parseSshPublicKey(
      await this.#deps.readText(this.#file("ssh_host_ed25519_key.pub")),
    );
    // The node makes its channel key when it starts; a node from before that has none.
    const gatewayKey =
      this.#deps.platform === "darwin"
        ? parseSshPublicKey(await this.#deps.readText(this.#file("gateway_ed25519_key.pub")))
        : null;
    if (hostKey !== null) {
      // Windows account names may contain spaces or non-ASCII characters. The bundled
      // SSH server authenticates the cloud's key and runs as the logged-in Windows user.
      // Its SSH login name is only a wire alias, subject to the control plane's syntax.
      const name = this.#deps.userName();
      const body = {
        installId: record.installId,
        hostKey,
        user:
          this.#deps.platform === "win32" && !/^[A-Za-z0-9._-]{1,64}$/u.test(name) ? "pac" : name,
        enabled,
        followsNetwork: true as const,
        ...(enabled && record.gatewayControl ? { gatewayEnabled: true } : {}),
        ...(enabled && record.gatewayControl && gatewayKey !== null ? { gatewayKey } : {}),
      };
      const text = JSON.stringify(body);
      if (text !== this.#published && (askAccount || now >= this.#publishAfter)) {
        await this.#deps.publishSsh(deviceId, body).then(
          () => {
            this.#published = text;
          },
          () => {
            this.#publishAfter = now + PUBLISH_RETRY_MS;
          },
        );
      }
    }

    if (
      askAccount ||
      this.#authorizedAt === null ||
      now - this.#authorizedAt >= CLOUD_KEYS_MAX_AGE_MS
    ) {
      // An account that cannot be asked keeps the computers it named last.
      const access = await this.#deps.cloudKeys(deviceId).catch(() => null);
      this.#authorizedAt = now;
      if (access !== null) {
        this.#gateways = access.gateways;
        // The account moved between Headscale and the control plane's own network. A node shared
        // from another App is that App's to move.
        if (
          access.network != null &&
          !this.#shared &&
          record.controlUrl !== null &&
          access.network.controlUrl !== record.controlUrl
        )
          this.#networkMoved = true;
        // The key went out but the account hands out no route (it was sent to an older control
        // plane, which dropped it): send it again.
        if (
          this.#published?.includes('"gatewayKey"') &&
          access.gateways.length === 0 &&
          access.keys.some((key) => key.via === "gateway")
        )
          this.#published = null;
        this.#authorized = access.keys.map((key) => ({
          ...(key.via === "gateway" ? { via: "gateway" as const, serverId: key.serverId } : {}),
          tag: key.tag,
          publicKey: key.publicKey,
          name: key.hostname,
          label: key.label,
        }));
      }
    }
    // Consent can change while the account request is in flight. The queued update will publish it.
    const latest = await this.#readRecord();
    if (
      latest?.cloudControl !== record.cloudControl ||
      latest?.gatewayControl !== record.gatewayControl
    )
      return;
    await this.#writeSsh(record);
    await this.#writeGateway(record);
    if (this.#deps.platform === "darwin") await this.#servesGateway(record);

    const server = await this.#sshStatus(record);
    const cloudControl: PacCloudControl = {
      ...(this.#deps.platform === "darwin" ? { gatewayEnabled: record.gatewayControl } : {}),
      enabled,
      chosen: record.cloudControl !== null,
      listening: enabled && server !== null && server.listening,
      authorizedComputers: (await this.#authorizedComputers())
        .filter((key) => !key.via || record.gatewayControl)
        .map((entry) => entry.label),
      sessions: server === null ? [] : [...server.sessions],
    };
    this.#set({ cloudControl });
  }

  async #sshStatus(record: NodeRecord) {
    try {
      const response = await this.#deps.fetch(`http://127.0.0.1:${record.statusPort}/ssh`, {
        signal: AbortSignal.timeout(3_000),
      });
      return response.ok ? parseSshStatus(await response.json()) : null;
    } catch {
      return null;
    }
  }

  /** Flips 「允许云电脑控制这台设备」: the node obeys within seconds, the account is told now. */
  async setCloudControl(enabled: boolean): Promise<void> {
    const record = (await this.#readRecord()) ?? this.#record;
    if (record === null || this.#view.state === "off") {
      throw new Error(m(msg("Sign in first: this device is not in the account network.")));
    }
    const next = {
      ...record,
      cloudControl: enabled,
      gatewayControl: enabled && record.gatewayControl,
    };
    await this.#saveRecord(next);
    if (!enabled) {
      await this.#writeSsh(next);
      await this.#writeGateway(next);
    }
    await this.#syncCloudControl(next, true);
  }

  #gatewayDir(): string {
    return this.#deps.join(this.#deps.home, ".pac", "gw");
  }

  /**
   * Channels this App opens with its own login: all of them for a node from before it kept them
   * itself, else only computers the account gave the node no route to. Any App on the machine
   * does it, owner or sharer; a second one is refused by the cloud computer and retries.
   */
  gatewayTargets(): ReadonlyArray<{ serverId: string; local: string; remote: string }> {
    const record = this.#record;
    const routed =
      this.#nodeGateway === true ? new Set((this.#gateways ?? []).map((g) => g.serverId)) : null;
    if (
      this.#nodeGateway === null ||
      (this.#nodeGateway === true && this.#gateways === null) ||
      this.#leaving ||
      !record?.cloudControl ||
      !record.gatewayControl ||
      !record.deviceId ||
      !/^tnd_[a-f0-9]{24}$/u.test(record.deviceId)
    )
      return [];
    return (this.#authorized ?? []).flatMap((key) =>
      key.via === "gateway" &&
      key.serverId &&
      !routed?.has(key.serverId) &&
      /^server-[A-Za-z0-9-]+$/u.test(key.serverId) &&
      /^tag:cc-[a-z0-9-]{1,40}$/u.test(key.tag)
        ? [
            {
              serverId: key.serverId,
              local: this.#deps.join(this.#gatewayDir(), key.tag.slice(4) + ".sock"),
              remote: "/home/pac/.ssh/" + record.deviceId + ".sock",
            },
          ]
        : [],
    );
  }

  async setGatewayControl(enabled: boolean): Promise<void> {
    const record = await this.#readRecord();
    if (
      !record ||
      !record.cloudControl ||
      this.#deps.platform !== "darwin" ||
      this.#view.state === "off"
    )
      throw new Error(m(msg("Enable cloud control on this Mac first.")));
    const next = { ...record, gatewayControl: enabled };
    await this.#saveRecord(next);
    await this.#writeSsh(next);
    await this.#writeGateway(next);
    await this.#syncCloudControl(next, true);
  }

  /** The helper resolves a target ID locally. No MAC address is sent to an ACO. */
  async wakeHelper(
    target: string,
    action: PacWakeHelperAction,
    address: string | undefined,
    trusted: () => boolean,
  ): Promise<PacWakeHelperState> {
    const helper = this.#record?.deviceId;
    if (
      !isScreenTargetId(helper) ||
      !isScreenTargetId(target) ||
      helper === target ||
      this.#shared ||
      this.#changingWakeGrant ||
      !trusted()
    )
      return { status: "unavailable" };
    const path = this.#file(`wake-${target}.json`);
    const current = () =>
      trusted() &&
      !this.#shared &&
      this.#record?.deviceId === helper &&
      this.#view.deviceId === helper &&
      this.#file(`wake-${target}.json`) === path;
    if (action !== "read") this.#changingWakeGrant = true;
    try {
      if (action === "allow") {
        const mac = normalizeWakeMac(address);
        if (!mac || !this.#record?.cloudControl) return { status: "unavailable" };
        const nodes = await this.#deps.networkNodes();
        if (
          ![helper, target].every((id) => {
            const found = nodes.filter((n) => n.deviceId === id);
            return found.length === 1 && found[0]?.deviceName;
          }) ||
          !current() ||
          !this.#record?.cloudControl
        )
          return { status: "unavailable" };
        await this.#deps.writeText(path, JSON.stringify({ helper, target, mac }) + "\n");
        if (!current() || !this.#record?.cloudControl) {
          await this.#deps.remove(path);
          return { status: "unavailable" };
        }
        return { status: "enabled", mac };
      }
      const raw = await this.#deps.readText(path);
      if (!current()) return { status: "unavailable" };
      if (raw === null) return { status: "disabled" };
      if (action === "forget") {
        await this.#deps.remove(path);
        return { status: "disabled" };
      }
      const grant = JSON.parse(raw) as { helper?: unknown; target?: unknown; mac?: unknown } | null;
      const mac = normalizeWakeMac(grant?.mac);
      return grant?.helper === helper && grant?.target === target && mac
        ? { status: "enabled", mac }
        : { status: "disabled" };
    } catch {
      return { status: "failed" };
    } finally {
      if (action !== "read") this.#changingWakeGrant = false;
    }
  }

  /** The node reads `screen.json` beside `ssh.json` on every screenshot and input. */
  async #writeScreen(record: NodeRecord): Promise<void> {
    const text = `${JSON.stringify(buildScreenConfig(record.screenControl), null, 2)}\n`;
    if (text === this.#screenText) return;
    await this.#deps.writeText(this.#file("screen.json"), text);
    this.#screenText = text;
  }

  /**
   * Writes the switch and, when asked, has the node say what macOS allows. On the App's Mac the
   * node forwards `screen info` to Pac's screen host, so the answer is Pac's own permissions,
   * read in a fresh process because macOS caches them per process.
   */
  async #syncScreenControl(record: NodeRecord, readPermissions: boolean): Promise<void> {
    const refresh = ++this.#screenRefresh;
    await this.#writeScreen(record);
    const supported = this.#deps.platform === "darwin" || this.#deps.platform === "win32";
    const status = supported && readPermissions ? await this.#screenStatus(record) : null;
    if (refresh !== this.#screenRefresh) return;
    this.#set({
      screenControl: {
        ...this.#off.screenControl,
        supported: this.#deps.askMacPermission !== undefined || (status?.supported ?? supported),
        enabled: record.screenControl,
        screenRecording: status?.screenRecording ?? null,
        accessibility: status?.accessibility ?? null,
        binary: status?.binary ?? null,
      },
    });
  }

  async #screenStatus(record: NodeRecord) {
    try {
      const response = await this.#deps.fetch(`http://127.0.0.1:${record.statusPort}/screen`, {
        signal: AbortSignal.timeout(15_000),
      });
      return response.ok ? parseScreenStatus(await response.json()) : null;
    } catch {
      return null;
    }
  }

  async #screenRecord(): Promise<NodeRecord> {
    const record = (await this.#readRecord()) ?? this.#record;
    if (record === null || this.#view.state === "off") {
      throw new Error(m(msg("Sign in first: this device is not in the account network.")));
    }
    return record;
  }

  /** Flips 「允许云电脑查看屏幕并操作键鼠」: the node obeys on its next screenshot or input. */
  async setScreenControl(enabled: boolean): Promise<void> {
    const next = { ...(await this.#screenRecord()), screenControl: enabled };
    await this.#saveRecord(next);
    await this.#syncScreenControl(next, true);
  }

  /** Asks the node again what macOS allows it; the settings page calls this while it is open. */
  async refreshScreenControl(): Promise<void> {
    const record = this.#record;
    if (record === null || this.#view.state === "off") return;
    await this.#syncScreenControl(record, true);
  }

  /** Electron's own macOS grant can differ from the running screen host's. */
  async requestScreenPermission(permission: PacScreenPermission): Promise<void> {
    const ask = this.#deps.askMacPermission;
    if (this.#deps.platform !== "darwin" || ask === undefined) {
      throw new Error(m(msg("Remote screen access needs PAC on macOS.")));
    }
    const record = await this.#screenRecord();
    if (!record.screenControl) return;
    const config = this.#file("screen.json");
    await this.refreshScreenControl();
    const screen = this.#view.screenControl;
    if (!screen.enabled || this.#file("screen.json") !== config) return;
    const key = permission === "accessibility" ? "accessibility" : "screenRecording";
    if (screen[key] === true) return;
    const code = await ask(permission, config);
    await this.refreshScreenControl();
    const latest = this.#view.screenControl;
    if (code !== 0 && latest.enabled && this.#file("screen.json") === config && !latest[key]) {
      throw new Error(
        m(
          msg(
            "PAC couldn’t request permission. If PAC is missing from System Settings, update and restart PAC, then try again.",
          ),
        ),
      );
    }
  }

  /** What cloud computers did on this device over SSH lately, newest first. */
  async activity(): Promise<ReadonlyArray<PacCloudControlActivity>> {
    const text = await this.#deps.readText(this.#file("ssh.log"));
    return text === null ? [] : parseSshLog(text, ACTIVITY_LIMIT);
  }

  /** The node's own log lately, newest first: joining the network, gateway channels being set up. */
  async connectionLog(): Promise<ReadonlyArray<PacNodeLogEntry>> {
    const text = await this.#deps.readTail(this.#file("node.log"), 64 * 1024);
    // Key blocks may span lines. Mask the entire tail before reversing and limiting it for IPC.
    const entries = text === null ? [] : parseNodeLog(redactConnectionLog(text), NODE_LOG_LIMIT);
    return this.#deps.platform === "darwin"
      ? entries.map((entry) => ({ ...entry, text: entry.text.replace(/^pac-node:/u, "PAC:") }))
      : entries;
  }

  async #forward(record: NodeRecord, host: string, port: number, local = 0): Promise<string> {
    const url = `http://127.0.0.1:${record.statusPort}/forward?host=${encodeURIComponent(host)}&port=${port}&local=${local}`;
    const response = await this.#deps.fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(m(msg`The device ${{ host }} could not be reached.`));
    const body = (await response.json()) as { local?: unknown };
    if (typeof body.local !== "string")
      throw new Error(m(msg`The device ${{ host }} could not be reached.`));
    return body.local;
  }

  /** A passive, loopback-only snapshot. Never start a node or refresh its peer map. */
  async sshRecoveryMs(hostname: string): Promise<number> {
    const record = this.#record;
    if (!record || !this.#ready || this.#leaving || !hostname) return 0;
    try {
      const response = await this.#deps.fetch(`http://127.0.0.1:${record.statusPort}/status`, {
        redirect: "error",
        signal: AbortSignal.timeout(200),
      });
      if (!response.ok) return 0;
      const status = await response.json();
      if (
        this.#record !== record ||
        this.#leaving ||
        status?.backend_state !== "Running" ||
        !Array.isArray(status.peers)
      )
        return 0;
      const matches = status.peers.filter(
        (peer: unknown) =>
          typeof peer === "object" && peer !== null && "host" in peer && peer.host === hostname,
      );
      const ms = matches.length === 1 ? matches[0]?.ssh_recovery_ms : null;
      return Number.isSafeInteger(ms) && ms > 0 && ms <= 15_000 ? ms : 0;
    } catch {
      return 0;
    }
  }

  /** Only an already running device can use this hint. Dial rechecks the peer. */
  async prepareSsh(hostname: string): Promise<void> {
    const record = this.#record;
    if (
      !record ||
      !this.#ready ||
      this.#leaving ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(hostname)
    )
      return;
    await this.#deps.fetch(
      `http://127.0.0.1:${record.statusPort}/prepare-ssh?host=${encodeURIComponent(hostname)}`,
      {
        method: "POST",
        headers: { "X-Pac-Prepare-SSH": "1" },
        redirect: "error",
        signal: AbortSignal.timeout(750),
      },
    );
  }

  /** Overlap peer negotiation with the remote window opening. Older nodes ignore this hint. */
  async prepareScreen(deviceId: string, route?: PacScreenRoute): Promise<void> {
    const record = this.#record;
    if (record === null || this.#view.state !== "connected" || !deviceId) return;
    const peer = this.#view.devices.find((entry) => entry.deviceId === deviceId);
    if (!peer?.online || !peer.address) return;
    const query = new URLSearchParams({ ip: peer.address });
    if (route === "weak") query.set("route", "turn");
    const url = `http://127.0.0.1:${record.statusPort}/prepare-screen?${query}`;
    await this.#deps
      .fetch(url, {
        method: "POST",
        headers: { "X-Pac-Prepare-Screen": "1" },
        redirect: "error",
        signal: AbortSignal.timeout(1_000),
      })
      .catch(() => undefined);
  }

  /** Whether traffic to a peer is direct or relayed, and its round trip; one ping. */
  async path(peer: string, passive = false): Promise<PacNodePath | null> {
    const record = this.#record;
    if (record === null || this.#view.state !== "connected") return null;
    try {
      const response = await this.#deps.fetch(
        `http://127.0.0.1:${record.statusPort}/path?host=${encodeURIComponent(peer)}&ping=${passive ? 0 : 1}`,
        { signal: AbortSignal.timeout(8_000) },
      );
      return parsePeerPath(response.ok ? await response.json() : null);
    } catch {
      return parsePeerPath(null);
    }
  }

  /** Asks another device of the account for a pairing code and a stable local address to it. */
  async pair(hostname: string): Promise<PacDevicePairing> {
    await this.socks();
    const record = this.#record;
    const device = this.#view.devices.find((entry) => entry.hostname === hostname);
    if (record === null || device === undefined) {
      throw new Error(m(msg("This device is not in the account network.")));
    }
    if (!device.online) throw new Error(m(msg`${{ hostname }} is offline.`));
    const pairAddress = await this.#forward(record, hostname, DEVICE_NODE_PORTS.pair);
    const response = await this.#deps.fetch(`http://${pairAddress}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await response.json().catch(() => null)) as {
      credential?: unknown;
      error?: unknown;
    } | null;
    if (!response.ok || typeof body?.credential !== "string") {
      const reason = typeof body?.error === "string" ? body.error : null;
      throw new Error(
        reason ?? m(msg`${{ hostname }} did not hand out a pairing code. Is PAC open there?`),
      );
    }
    const local = await this.#forward(
      record,
      hostname,
      DEVICE_NODE_PORTS.t3,
      record.forwards[hostname] ?? 0,
    );
    const localPort = Number(local.split(":").at(-1));
    if (record.forwards[hostname] !== localPort) {
      await this.#saveRecord({
        ...record,
        forwards: { ...record.forwards, [hostname]: localPort },
      });
    }
    return { host: `http://${local}`, pairingCode: body.credential, label: hostname };
  }

  /** Signed out: the node leaves the account network and nothing of it stays on this device. */
  leave(): Promise<void> {
    this.#leaving ??= this.#leave().finally(() => {
      this.#leaving = null;
    });
    return this.#leaving;
  }

  async #leave(): Promise<void> {
    await this.#starting?.catch(() => undefined);
    await Promise.allSettled(this.#refreshes);
    const record = this.#record ?? (await this.#readRecord());
    this.#ready = null;
    let serviceLeft = false;
    // A node another App on this machine runs stays: that App is still signed in.
    if (!this.#shared) {
      const service = this.#deps.systemService;
      const state = (await service?.state().catch(() => "unknown" as const)) ?? "none";
      if (
        service !== undefined &&
        (state === "running" || state === "stopped") &&
        !this.#deps.sharedMacService
      ) {
        // Nothing of the account may keep running on this device once signed out.
        serviceLeft = !(await service.remove().catch(() => false));
      }
      if (record !== null) {
        await this.#uninstall(record);
        if (record.deviceId !== null)
          await this.#deps.unregister(record.deviceId, record.installId).catch(() => undefined);
      }
      await this.#deps.remove(this.#deps.directory);
      const pointer = await this.#deps.readText(this.#deps.sharedFile);
      if (pointer?.includes(JSON.stringify(this.#deps.directory))) {
        await this.#deps.remove(this.#deps.sharedFile);
      }
    }
    this.#directory = this.#deps.directory;
    this.#shared = false;
    this.#childStarted = false;
    this.#serviceFallback = false;
    this.#record = null;
    this.#forgetFiles();
    this.#claimed = false;
    this.#watchdogFailures = 0;
    this.#watchdogNextAt = 0;
    this.#nodes = [];
    this.#nodesAt = null;
    this.#removed = new Set();
    this.#offlineRegistration = null;
    this.#view = serviceLeft
      ? {
          ...this.#off,
          error: m(
            msg(
              "The device service is still installed. Sign in and turn “Stay online from startup” off, or allow PAC to remove it.",
            ),
          ),
        }
      : this.#off;
    this.#deps.onChange();
  }
}
