// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers, effecttsgo/global-fetch -- Key material, child processes and the device node use Node APIs in the main process.
/**
 * The PAC side of the desktop main process: the account, the computers it owns, this
 * device's node in the account network and its route to each computer. Upstream's SSH
 * environment machinery does the rest; it asks `sshTargetArgs` for every ssh it spawns and
 * gets `-F <config>` for a PAC computer.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeDgram from "node:dgram";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { DesktopSshEnvironmentTarget } from "@t3tools/contracts";
import type {
  PacBootOnline,
  PacAccountComputer,
  PacRuntimeChannel,
  PacAccountDetails,
  PacComputer,
  PacComputerCredentials,
  PacComputerPowerAction,
  PacSoftAction,
  PacSoftRecovery,
  PacComputerSnapshots,
  PacComputerStatus,
  PacVpsRequest,
  PacDiagnosticReport,
  PacComputerChecks,
  PacEditorRequest,
  PacApiBalance,
  PacInvoices,
  PacOpenAppWindow,
  PacProfileInput,
  PacSnapshotSchedule,
  PacSnapshotScheduleKind,
  PacConnectionMode,
  PacCloudControlActivity,
  PacDeviceInstall,
  PacDevicePairing,
  PacNodeLogEntry,
  PacRouteInfo,
  PacRuntimeMode,
  PacScreenPermission,
  PacSnapshot,
  PacTerminalMode,
} from "@t3tools/pac-bridge";
import { makeSnapshotPublisher, PacSnapshotSchema } from "@t3tools/pac-bridge";
import { PacAccountError, PacComputerPoll } from "@t3tools/pac-account/client";
import type * as PacAccountModel from "@t3tools/pac-account/model";
import type {
  PacAssistanceFavorites,
  PacAssistanceSettings,
  PacAssistanceState,
  PacScreenRoute,
  PacWakeHelperAction,
  PacWakeHelperState,
  PacWakeResult,
} from "@t3tools/pac-contracts";
import { deviceGatewayKeyScript } from "@t3tools/pac-connection/deviceNode";
import { computerIdFromAlias, sshAliasFor } from "@t3tools/pac-connection/routeFiles";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ConnectionGuard } from "./connectionGuard.ts";
import { GatewayKeySync } from "./gatewayKeySync.ts";
import { makeEditorSsh, type EditorWindow } from "./editorSsh.ts";
import { type ComputerDiagnosisError, makeComputerDiagnostics } from "./computerDiagnostics.ts";
import { makeComputerChecks } from "./diagnosticChecks.ts";
import { RelayBroker } from "./relayBroker.ts";
import type { SshInvocationPurpose, SshTunnelLifecycle } from "@t3tools/ssh/command";
import { SshCommandError } from "@t3tools/ssh/errors";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { DesktopConnectionCatalogStore } from "../app/DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import { PacAccount, type PacTokenStore } from "./account.ts";
import { makeAssistance, type AssistanceWindow } from "./assistance.ts";
import { makeAssistanceAccess } from "./assistanceAccess.ts";
import { observeAssistancePower } from "./assistanceWindow.ts";
import { PacBootOnlineService } from "./bootOnline.ts";
import { installPacClientLock } from "./clientLock.ts";
import { awaitPacClientUnlock, pacClientLocked, revealPacClientLock } from "./clientLockState.ts";
import { DeviceNode, type LocalWorkspace } from "./deviceNode.ts";
import { readMachineId } from "./machineId.ts";
import {
  setPacComputerHandler,
  setPacRemoteHandler,
  setPacSignInHandler,
  setPacTerminalHandler,
} from "./deepLinks.ts";
import {
  PAC_APP_WINDOW_EVENT_CHANNEL,
  PAC_CLIENT_LOCKED_CHANNEL,
  PAC_REMOTE_SCREEN_PORT_CHANNEL,
  PAC_SNAPSHOT_CHANNEL,
} from "./ipcChannels.ts";
import { WINDOW_FULLSCREEN_STATE_CHANNEL } from "../ipc/channels.ts";
import { ScreenHost } from "./screenHost.ts";
import { registerSystemAudioBackdrop } from "./SystemAudioBackdrop.ts";
import { PacAppWindows, parseAppWindowInput, parseAppWindowTarget } from "./appWindows.ts";
import { PacAvatarCache } from "./avatar.ts";
import { replaceNodeExecutable } from "./nodeExecutable.ts";
import { accountFetch, installPacNetworkPolicy, pacPageProxy } from "./networkPolicy.ts";
import { resolvePacNodePath, resolveScreenVideoHelper } from "./nodePaths.ts";
import { PacNodeChild } from "./pacNode.ts";
import { makeRouteFiles } from "./routeFileStore.ts";
import {
  PAC_DEFAULT_CONTROL_PLANE_FALLBACK_URL,
  PAC_DEFAULT_CONTROL_PLANE_URL,
  PAC_ISOLATED_PREVIEW,
  PAC_MAC_TRIAL,
  PAC_MAC_TRIAL_SHA,
  PAC_PRODUCT,
  pacUrlScheme,
  pacWindowBackground,
} from "./product.ts";
import {
  PAC_TUNNEL_KEEPALIVE_ARGS,
  PacRoutes,
  type PreparedRoute,
  routeSshArgs,
} from "./routes.ts";
import { DirectSessions, parseDirectInput } from "./remoteScreenDirect.ts";
import {
  isPacRemoteKeyboardCaptured,
  setPacRemoteKeyboardCapture,
} from "./remoteKeyboardCapture.ts";
import { makeRemoteMicrophone } from "./remoteMicrophone.ts";
import { openRemoteLink } from "./remoteLink.ts";
import { allowsDirectConnection, allowsDirectScreen } from "./screenDirectPolicy.ts";
import { PacRemoteWindows, parseRemoteWindowInput } from "./remoteWindows.ts";
import { socks5Connect } from "./socks5.ts";
import { socksRoundTrip } from "./socksProbe.ts";
import { openSystemTerminal, terminalSshArgv } from "./terminalLaunch.ts";
import { openFolderSource } from "./folderSource.ts";
import { makeClipboardFolders } from "./clipboardFolders.ts";
import { clipboardHasFiles, copyFilesToMacClipboard } from "./clipboardFiles.ts";
import { makeRemoteDownloads, type DownloadWindow } from "./remoteDownloads.ts";
import { makeWakeDevice } from "./wakeDevice.ts";

export class PacDesktopError extends Schema.TaggedError<PacDesktopError>()("PacDesktopError", {
  message: Schema.String,
}) {}

export class PacDesktop extends Context.Service<
  PacDesktop,
  {
    readonly snapshot: Effect.Effect<PacSnapshot>;
    readonly signIn: Effect.Effect<void, PacDesktopError>;
    readonly copySignInLink: Effect.Effect<void, PacDesktopError>;
    readonly submitSignInCode: (code: string) => Effect.Effect<void, PacDesktopError>;
    readonly signOut: Effect.Effect<void>;
    readonly takeComputerLink: (request: number) => Effect.Effect<string | null>;
    readonly lockClient: Effect.Effect<boolean>;
    readonly refreshComputers: Effect.Effect<PacSnapshot>;
    readonly retryDeviceNode: Effect.Effect<PacSnapshot, PacDesktopError>;
    readonly acknowledgeDirect: (
      computerId: string,
      explicit: boolean,
    ) => Effect.Effect<void, PacDesktopError>;
    readonly confirmSession: (httpBaseUrl: string) => Effect.Effect<void>;
    readonly bindRouteCloser: (close: (id: string) => Promise<void>) => Effect.Effect<void>;
    readonly connect: (computerId: string) => Effect.Effect<PacComputer, PacDesktopError>;
    readonly disconnect: (computerId: string) => Effect.Effect<void>;
    readonly routeInfo: (computerId: string, passive?: boolean) => Effect.Effect<PacRouteInfo>;
    readonly sshRecoveryMs: (httpBaseUrl: string) => Effect.Effect<number>;
    readonly pairDevice: (hostname: string) => Effect.Effect<PacDevicePairing, PacDesktopError>;
    readonly removeAccountDevice: (nodeId: string) => Effect.Effect<PacSnapshot, PacDesktopError>;
    readonly createDeviceInstall: Effect.Effect<PacDeviceInstall, PacDesktopError>;
    readonly setCloudControl: (enabled: boolean) => Effect.Effect<PacSnapshot, PacDesktopError>;
    readonly setGatewayControl: (enabled: boolean) => Effect.Effect<PacSnapshot, PacDesktopError>;
    readonly cloudControlActivity: Effect.Effect<ReadonlyArray<PacCloudControlActivity>>;
    readonly deviceConnectionLog: Effect.Effect<ReadonlyArray<PacNodeLogEntry>>;
    readonly setScreenControl: (enabled: boolean) => Effect.Effect<PacSnapshot, PacDesktopError>;
    readonly refreshScreenControl: Effect.Effect<PacSnapshot>;
    readonly requestScreenPermission: (
      permission: PacScreenPermission,
    ) => Effect.Effect<PacSnapshot, PacDesktopError>;
    /** The local server, offered to the account's devices through the device node. */
    readonly attachLocalWorkspace: (local: LocalWorkspace) => Effect.Effect<void>;
    readonly connectionStatus: (computerId: string) => Effect.Effect<PacComputer, PacDesktopError>;
    readonly setConnectionMode: (
      computerId: string,
      mode: PacConnectionMode,
    ) => Effect.Effect<PacComputer, PacDesktopError>;
    readonly setDirectOnly: (
      computerId: string,
      enabled: boolean,
    ) => Effect.Effect<PacComputer, PacDesktopError>;
    readonly setMaxRuntimeMode: (
      computerId: string,
      maxRuntimeMode: PacRuntimeMode | null,
    ) => Effect.Effect<PacComputer, PacDesktopError>;
    readonly markOnboardingComplete: (email: string) => Effect.Effect<void, PacDesktopError>;
    readonly profile: (input: PacProfileInput) => Effect.Effect<unknown, PacDesktopError>;
    readonly accountDetails: Effect.Effect<PacAccountDetails, PacDesktopError>;
    readonly apiBalance: Effect.Effect<PacApiBalance, PacDesktopError>;
    readonly apiUsage: (days: 1 | 7 | 30) => Effect.Effect<unknown, PacDesktopError>;
    readonly routerModels: Effect.Effect<unknown, PacDesktopError>;
    readonly apiCheckout: (locale?: string) => Effect.Effect<string, PacDesktopError>;
    readonly invoices: Effect.Effect<PacInvoices, PacDesktopError>;
    readonly renameComputer: (
      computerId: string,
      label: string,
    ) => Effect.Effect<PacAccountComputer, PacDesktopError>;
    readonly setRuntimeChannel: (
      computerId: string,
      channel: PacRuntimeChannel,
    ) => Effect.Effect<PacAccountComputer, PacDesktopError>;
    readonly setComputerLink: (
      sourceId: string,
      targetId: string,
      linked: boolean,
    ) => Effect.Effect<void, PacDesktopError>;
    readonly computerSnapshots: (
      computerId: string,
    ) => Effect.Effect<PacComputerSnapshots, PacDesktopError>;
    readonly snapshotAction: (
      computerId: string,
      action: "create" | "restore" | "delete",
      snapshotId: string | null,
    ) => Effect.Effect<PacComputerSnapshots, PacDesktopError>;
    readonly setSnapshotSchedule: (
      computerId: string,
      schedule: PacSnapshotScheduleKind,
      minuteUtc: number,
    ) => Effect.Effect<PacSnapshotSchedule, PacDesktopError>;
    readonly vpsRequest: (input: PacVpsRequest) => Effect.Effect<unknown, PacDesktopError>;
    readonly issueSpaceGrant: (
      computerId: string,
      challenge: string,
    ) => Effect.Effect<string, PacDesktopError>;
    readonly computerStatus: (
      computerId: string,
    ) => Effect.Effect<PacComputerStatus, PacDesktopError>;
    readonly diagnoseComputer: (
      computerId: string,
      report: PacDiagnosticReport,
    ) => Effect.Effect<string, ComputerDiagnosisError>;
    readonly checkComputer: (
      computerId: string,
    ) => Effect.Effect<PacComputerChecks, ComputerDiagnosisError>;
    readonly computerPower: (
      computerId: string,
      action: PacComputerPowerAction,
      operationId?: string,
    ) => Effect.Effect<PacComputerStatus, PacDesktopError>;
    readonly recoverComputer: (
      computerId: string,
      action: PacSoftAction,
      operationId: string,
    ) => Effect.Effect<PacSoftRecovery, PacDesktopError>;
    readonly computerRootCredentials: (
      computerId: string,
    ) => Effect.Effect<PacComputerCredentials, PacDesktopError>;
    /** Opens the system terminal with ssh to the normal system (as pac) or its rescue system. */
    readonly openComputerTerminal: (
      computerId: string,
      mode: PacTerminalMode,
    ) => Effect.Effect<void, PacDesktopError>;
    readonly editorSsh: (request: PacEditorRequest, owner: EditorWindow) => Effect.Effect<boolean>;
    /** ssh arguments of the route this device holds now, without asking the control plane. */
    readonly heldRouteArgs: (computerId: string) => Effect.Effect<ReadonlyArray<string> | null>;
    readonly sshTargetArgs: (
      target: DesktopSshEnvironmentTarget,
      purpose: SshInvocationPurpose,
      lifecycle?: SshTunnelLifecycle,
    ) => Effect.Effect<ReadonlyArray<string>, SshCommandError>;
    readonly prepareRemoteScreen: (
      computerId: string,
      deviceId: string,
      route?: PacScreenRoute,
    ) => Effect.Effect<void>;
    readonly canStartRemoteMicrophone: (senderId: number, frame: unknown) => Effect.Effect<boolean>;
    readonly assistance: (
      input: unknown,
      owner: AssistanceWindow,
    ) => Effect.Effect<PacAssistanceState, PacDesktopError>;
    readonly assistanceSettings: (
      input: unknown,
      trusted: () => boolean,
    ) => Effect.Effect<PacAssistanceSettings, PacDesktopError>;
    readonly assistanceFavorites: (
      input: unknown,
      trusted: () => boolean,
    ) => Effect.Effect<PacAssistanceFavorites, PacDesktopError>;
    readonly remoteDownload: (
      input: unknown,
      owner: DownloadWindow,
    ) => Effect.Effect<string | null>;
    readonly wakeDevice: (
      deviceId: string,
      mac: string,
      trusted: () => boolean,
    ) => Effect.Effect<PacWakeResult>;
    readonly wakeHelper: (
      deviceId: string,
      action: PacWakeHelperAction,
      mac: string | undefined,
      trusted: () => boolean,
    ) => Effect.Effect<PacWakeHelperState>;
    /** This device's IPv4 address in the account network that computer is in; null without one. */
    readonly remoteScreenLocalAddress: (computerId: string) => Effect.Effect<string | null>;
    /**
     * The IPv4 address in the account network of the account's device with that host name, as
     * this device's node sees it; null when it is offline or unknown.
     */
    readonly remoteScreenDeviceAddress: (hostname: string) => Effect.Effect<string | null>;
    /**
     * Dials a device's direct screen port through the device node and hands the page of
     * `senderId` a MessagePort for it, tagged with `requestId` (screen-protocol-v2 §6).
     */
    readonly openRemoteScreenDirect: (
      senderId: number,
      input: unknown,
    ) => Effect.Effect<void, PacDesktopError>;
    readonly openRemoteScreenWindow: (
      input: unknown,
    ) => Effect.Effect<string | null, PacDesktopError>;
    readonly openAppWindow: (input: unknown) => Effect.Effect<void, PacDesktopError>;
    readonly listAppWindows: Effect.Effect<ReadonlyArray<PacOpenAppWindow>>;
    readonly dockBackAppWindow: (input: unknown) => Effect.Effect<void, PacDesktopError>;
    readonly takeAppWindowDockBacks: Effect.Effect<ReadonlyArray<PacOpenAppWindow>>;
    readonly closeAppWindow: (input: unknown) => Effect.Effect<void, PacDesktopError>;
    /**
     * Remote screen sessions in either direction: this App's windows and direct sessions, and
     * cloud computers sharing this device's screen over its SSH server.
     */
    readonly remoteScreenSessions: Effect.Effect<number>;
    readonly bootOnline: Effect.Effect<PacBootOnline>;
    readonly setBootOnline: (enabled: boolean) => Effect.Effect<PacBootOnline, PacDesktopError>;
  }
>()("@t3tools/desktop/pac/PacDesktop") {}

const describe = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export const sshTargetFor = (computerId: string): DesktopSshEnvironmentTarget => {
  const alias = sshAliasFor(computerId);
  return { alias, hostname: alias, username: "pac", port: null };
};

/** Older proxies may have no per-session diagnostic. */
async function lastRouteWasRelay(route: PreparedRoute): Promise<boolean> {
  const result = await NodeFSP.readFile(
    NodePath.join(NodePath.dirname(route.configFile), "route_status.json"),
    "utf8",
  )
    .then((raw): unknown => JSON.parse(raw))
    .catch(() => null);
  return (
    result !== null &&
    typeof result === "object" &&
    "kind" in result &&
    result.kind === "relay" &&
    "mode" in result &&
    result.mode === route.mode
  );
}

function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error("no free port"))));
    });
  });
}

const execCode = (
  command: string,
  args: ReadonlyArray<string>,
  env?: NodeJS.ProcessEnv,
): Promise<number> =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(command, [...args], { timeout: 15_000, env }, (error) => {
      resolve(error === null ? 0 : typeof error.code === "number" ? error.code : 1);
    });
  });

const computerName = (platform: NodeJS.Platform, fallback: string): Promise<string> =>
  platform !== "darwin"
    ? Promise.resolve(fallback)
    : new Promise((resolve) => {
        NodeChildProcess.execFile(
          "/usr/sbin/scutil",
          ["--get", "ComputerName"],
          (error, stdout) => {
            resolve(error === null && stdout.trim() ? stdout.trim() : fallback);
          },
        );
      });

/** The loopback endpoint pac-node relays pairing requests from the account's devices to. */
function servePairHook(
  token: string,
  handle: (peer: string) => Promise<{ readonly credential: string }>,
): Promise<string> {
  const expected = Buffer.from(`Bearer ${token}`);
  const server = NodeHttp.createServer((request, response) => {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const auth = Buffer.from(request.headers.authorization ?? "");
    if (
      request.method !== "POST" ||
      request.url !== "/pair" ||
      auth.length !== expected.length ||
      !NodeCrypto.timingSafeEqual(auth, expected)
    ) {
      reply(404, { error: "not found" });
      return;
    }
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      raw = (raw + chunk).slice(0, 4096);
    });
    request.on("end", () => {
      let peer = "a device";
      try {
        const body: unknown = JSON.parse(raw || "{}");
        if (typeof body === "object" && body !== null && "peer" in body) {
          peer = String(body.peer).slice(0, 64) || peer;
        }
      } catch {
        // The node always sends JSON; a bad body only loses the label.
      }
      handle(peer).then(
        (result) => reply(200, { credential: result.credential }),
        (cause: unknown) =>
          reply(503, { error: cause instanceof Error ? cause.message : String(cause) }),
      );
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve(`http://127.0.0.1:${port}/pair`);
    });
  });
}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const catalog = yield* DesktopConnectionCatalogStore;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const shell = yield* ElectronShell.ElectronShell;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const env = yield* HostProcess.Environment;
  const hostname = yield* HostProcess.Hostname;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const runSync = Effect.runSyncWith(context);

  const rootDirectory = NodePath.join(environment.stateDir, "pac");
  const tokenFile = NodePath.join(rootDirectory, "account.bin");

  // The token is encrypted by local safe storage on macOS and the OS keychain elsewhere; without one it is not stored at all.
  const tokens: PacTokenStore = {
    read: async () => {
      const sealed = await NodeFSP.readFile(tokenFile).catch(() => null);
      if (sealed === null) return null;
      return runPromise(safeStorage.decryptString(sealed).pipe(Effect.orElseSucceed(() => null)));
    },
    write: async (token) => {
      const sealed = await runPromise(
        Effect.gen(function* () {
          if (!(yield* safeStorage.isEncryptionAvailable)) return null;
          return yield* safeStorage.encryptString(token);
        }).pipe(Effect.orElseSucceed(() => null)),
      );
      if (sealed === null) return;
      await NodeFSP.mkdir(rootDirectory, { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(tokenFile, sealed, { mode: 0o600 });
    },
    clear: () => NodeFSP.rm(tokenFile, { force: true }),
  };

  let computers: ReadonlyArray<PacAccountModel.PacComputer> = [];
  let pendingComputers: ReadonlyArray<PacAccountModel.PacPendingComputer> = [];
  const policyPoll = new PacComputerPoll();
  let loading: Promise<void> | null = null;
  let refreshing: Promise<PacSnapshot> | null = null;
  // Keep only the most recent website choice, in memory, through a cold start or browser sign-in.
  // The renderer sees a request number only after a fresh account read confirms ownership.
  let linkSequence = 0;
  let requestedComputer: string | null = null;
  let computerLink: { request: number; id: string } | null = null;
  let computersLoaded = false;
  let computersError: string | null = null;
  let wasSignedIn = false;

  const toContract = (computer: PacAccountModel.PacComputer): PacComputer => ({
    id: computer.id,
    label: computer.label,
    target: sshTargetFor(computer.id),
    connectionMode: computer.connectionMode,
    ...(computer.connectionMode === "direct" &&
    !transitioning.has(computer.id) &&
    guard.blocked(computer.id)
      ? { directConfirmationRequired: true }
      : {}),
    ...(computer.connectionMode === "direct" && directOnly(computer.id)
      ? { directOnly: true }
      : {}),
    ...(computer.connectionRevision !== undefined
      ? { connectionRevision: computer.connectionRevision }
      : {}),
    connectionApplied: computer.connectionApplied,
    connectionState: computer.connectionState,
    maxRuntimeMode: computer.maxRuntimeMode,
    lastSeenAt: computer.lastSeen ?? null,
  });

  const readSnapshot = (): PacSnapshot => {
    const session = account.session;
    return {
      account:
        session.user === null
          ? session
          : { ...session, user: { ...session.user, avatar: avatar.resolve(session.user.avatar) } },
      deviceNode: deviceNode.snapshot,
      computers: computers.map(toContract),
      pendingComputers,
      ...(computerLink ? { openComputerRequest: computerLink.request } : {}),
      computersLoaded,
      computersError,
    };
  };

  // Each window reads its own initial snapshot. Only changes need a broadcast.
  const broadcastSnapshot = makeSnapshotPublisher(PacSnapshotSchema, (snapshot) =>
    runPromise(electronWindow.sendAll(PAC_SNAPSHOT_CHANNEL, snapshot)),
  );
  const publish = () => {
    assistance.reconcile();
    if (PAC_PRODUCT)
      pacPageProxy.protect(
        account.session.status === "restoring" ||
          (account.session.status === "signed-in" &&
            (!computersLoaded ||
              computers.some(
                (entry) =>
                  entry.connectionMode === "gateway" ||
                  entry.connectionState !== "ready" ||
                  transitioning.has(entry.id) ||
                  guard.blocked(entry.id),
              ))),
      );
    broadcastSnapshot(readSnapshot());
  };

  // The pages cannot load the account picture themselves before a computer is connected.
  const avatar = new PacAvatarCache({
    fetch: accountFetch,
    onReady: publish,
    now: () => Date.now(),
  });

  const pacNodePath = resolvePacNodePath(environment, env.PAC_NODE_PATH);
  const volcHelper = resolveScreenVideoHelper(environment, env.PAC_SCREEN_VOLC_HELPER);
  const childNode = new PacNodeChild();
  // Pac itself uses the screen, mouse and keyboard for the device service, so macOS asks the
  // user to allow Pac, never a separate pac-node (screenHost.ts).
  const screenHost =
    PAC_PRODUCT && environment.platform === "darwin"
      ? new ScreenHost({
          program: pacNodePath,
          directory: NodePath.join(rootDirectory, "device"),
          volcHelper,
          volcSocket: environment.isPackaged ? undefined : env.PAC_SCREEN_VOLC_SOCKET,
        })
      : null;
  const askMacPermission = async (
    permission: PacScreenPermission,
    config: string,
  ): Promise<number> => {
    // Preview has a private device pointer. Its helper runs directly under Preview.
    // Other installs forward to the active screen host, just like /screen and input.
    const preview =
      PAC_ISOLATED_PREVIEW && config === NodePath.join(rootDirectory, "device", "screen.json");
    const code = await execCode(
      pacNodePath,
      ["screen", "permissions", "--config", config, "--request", "--only", permission],
      preview ? { HOME: env.HOME, PATH: env.PATH, PAC_NODE_SCREEN_HOSTED: "1" } : undefined,
    );
    // Keep Settings reachable even if an older host rejects --request.
    const pane = permission === "accessibility" ? "Privacy_Accessibility" : "Privacy_ScreenCapture";
    await runPromise(
      shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`),
    );
    return code;
  };
  // Read once: the hardware id does not change while the App runs.
  const machineId = readMachineId({
    platform: environment.platform,
    userName: () => NodeOS.userInfo().username,
    // A new install with the same machine id would take over the signed-in App's registration.
    sha256Hex: (text) =>
      NodeCrypto.createHash("sha256")
        .update(PAC_MAC_TRIAL ? text + "\nmac-trial:" + PAC_MAC_TRIAL_SHA : PAC_ISOLATED_PREVIEW ? text + "\nmac-preview" : text)
        .digest("hex"),
    readText: (path) => NodeFSP.readFile(path, "utf8").catch(() => null),
    run: (program, args) =>
      new Promise((resolve) => {
        NodeChildProcess.execFile(
          program,
          [...args],
          { timeout: 10_000, windowsHide: true },
          (error, stdout) => {
            resolve(error === null ? stdout : null);
          },
        );
      }),
  }).catch(() => null);
  const standardRoot = NodePath.join(NodeOS.homedir(), ".pac", "userdata", "pac");
  const deviceNode: DeviceNode = new DeviceNode({
    askMacPermission: screenHost === null ? undefined : askMacPermission,
    directory: NodePath.join(rootDirectory, "device"),
    // Outside any App's data directory, so the installed and the development App find each other.
    sharedFile: PAC_ISOLATED_PREVIEW
      ? NodePath.join(rootDirectory, "device-node.json")
      : NodePath.join(NodeOS.homedir(), ".pac", "device-node.json"),
    join: (...parts) => NodePath.join(...parts),
    platform: environment.platform,
    pacNodePath,
    ...(environment.platform === "win32" && volcHelper
      ? { screenRtcDir: NodePath.dirname(volcHelper) }
      : {}),
    home: NodeOS.homedir(),
    deviceName: () =>
      computerName(environment.platform, hostname.split(".")[0] ?? hostname).then((name) =>
        PAC_MAC_TRIAL ? `PAC Trial (${name})` : PAC_ISOLATED_PREVIEW ? `PAC Preview · ${name}` : name,
      ),
    readText: (path) => NodeFSP.readFile(path, "utf8").catch(() => null),
    readTail: async (path, maxBytes) => {
      const handle = await NodeFSP.open(path, "r").catch(() => null);
      if (handle === null) return null;
      try {
        const { size } = await handle.stat();
        const offset = Math.max(0, size - maxBytes);
        const buffer = Buffer.alloc(size - offset);
        await handle.read(buffer, 0, buffer.length, offset);
        const text = buffer.toString("utf8");
        if (offset === 0) return text;
        const first = text.indexOf("\n");
        return first === -1 ? "" : text.slice(first + 1);
      } finally {
        await handle.close();
      }
    },
    writeText: async (path, content) => {
      await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
      const temporary = `${path}.${process.pid}.tmp`;
      await NodeFSP.writeFile(temporary, content, { mode: 0o600 });
      await NodeFSP.rename(temporary, path);
    },
    exists: (path) =>
      NodeFSP.access(path).then(
        () => true,
        () => false,
      ),
    remove: (path) => NodeFSP.rm(path, { recursive: true, force: true }),
    copyExecutable: (source, target, options) =>
      replaceNodeExecutable(
        {
          platform: environment.platform,
          readFile: (path) => NodeFSP.readFile(path),
          writeFile: (path, data, writeOptions) => NodeFSP.writeFile(path, data, writeOptions),
          mkdir: async (path, mkdirOptions) => {
            await NodeFSP.mkdir(path, mkdirOptions);
          },
          rename: (from, to) => NodeFSP.rename(from, to),
          readdir: (path) => NodeFSP.readdir(path),
          remove: (path) => NodeFSP.rm(path, { force: true }),
          dirname: NodePath.dirname,
          basename: NodePath.basename,
          join: NodePath.join,
          now: () => Date.now(),
          pid: process.pid,
        },
        source,
        target,
        options,
      ),
    randomHex: (bytes) => NodeCrypto.randomBytes(bytes).toString("hex"),
    freePort: freeLoopbackPort,
    fetch: (url, init) => globalThis.fetch(url, init),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    random: Math.random,
    machineId: () => machineId,
    register: (input) =>
      account.api.registerDeviceNode(input).catch((cause: unknown) => {
        if (cause instanceof PacAccountError && cause.code === "device_held") {
          throw new Error(
            m(msg("Another copy of PAC registered this device. Retry to reconnect it here.")),
            {
              cause,
            },
          );
        }
        throw cause;
      }),
    unregister: (deviceId, installId) => account.api.removeDeviceNode(deviceId, installId),
    networkNodes: () => account.api.networkNodes(),
    removeNetworkNode: (nodeId) => account.api.removeNetworkNode(nodeId),
    launchctl: (args) =>
      PAC_ISOLATED_PREVIEW ? Promise.resolve(1) : execCode("/bin/launchctl", args),
    uid: process.getuid?.() ?? 0,
    ...(!PAC_ISOLATED_PREVIEW && environment.platform === "darwin" && rootDirectory !== standardRoot
      ? {
          sharedMacService: {
            directory: NodePath.join(standardRoot, "device"),
            installed: () => bootOnline.hasStandardMacService(),
            ownsDevice: async (id) => (await account.api.deviceNodes()).some((d) => d.id === id),
          },
        }
      : {}),
    child: childNode,
    userName: () => NodeOS.userInfo().username,
    cloudKeys: (deviceId) => account.api.cloudAccess(deviceId),
    publishSsh: (deviceId, input) => account.api.publishDeviceSsh(deviceId, input),
    servePairHook,
    systemService: {
      state: () => bootOnline.serviceState(),
      remove: () => bootOnline.remove(),
    },
    onChange: () => publish(),
  });

  const marker = (id: string) => NodePath.join(rootDirectory, "privacy-" + id);
  const guard = new ConnectionGuard({
    has: (id) => NodeFS.existsSync(marker(id)),
    set: (id, blocked) => {
      if (blocked) {
        NodeFS.mkdirSync(rootDirectory, { recursive: true, mode: 0o700 });
        NodeFS.writeFileSync(marker(id), "pending", { mode: 0o600 });
      } else NodeFS.rmSync(marker(id), { force: true });
    },
  });
  // Refusing relays is a choice of this device. The account keeps Auto, so other
  // devices are not affected and an older App still connects.
  const directOnlyMarker = (id: string) => NodePath.join(rootDirectory, "direct-only-" + id);
  const directOnly = (id: string) => NodeFS.existsSync(directOnlyMarker(id));
  const setDirectOnly = (id: string, enabled: boolean) => {
    if (!enabled) return NodeFS.rmSync(directOnlyMarker(id), { force: true });
    NodeFS.mkdirSync(rootDirectory, { recursive: true, mode: 0o700 });
    NodeFS.writeFileSync(directOnlyMarker(id), "", { mode: 0o600 });
  };
  const broker = new RelayBroker((id, revision, recovery) =>
    account.api.relayTicket(id, revision, recovery),
  );
  let closeForward: (id: string) => Promise<void> = async () => {};
  const transitioning = new Set<string>();
  let accountEpoch = 0;
  const routes = new PacRoutes({
    broker,
    authorizeDirect: (computer) => guard.authorize(computer),
    directOnly,
    prepareSsh: (hostname) => deviceNode.prepareSsh(hostname),
    sshRecoveryMs: (hostname) => deviceNode.sshRecoveryMs(hostname),
    rootDirectory,
    pacNodePath,
    sshPath: environment.platform === "win32" ? "ssh.exe" : "ssh",
    files: makeRouteFiles(environment.platform),
    computer: async (computerId) => {
      // The connection catalog can start restoring SSH before safe storage answers.
      await accountRestoration;
      if (!computersLoaded) await loadComputers();
      if (transitioning.has(computerId)) throw new Error(m(msg("Connection policy is changing.")));
      return accountComputer(computerId);
    },
    secret: (computerId, prepareRevision) => account.api.secret(computerId, prepareRevision),
    deviceNodeSocks: () => deviceNode.socks(),
    pageProxy: pacPageProxy,
    freePort: freeLoopbackPort,
    now: () => Date.now(),
  });

  const controlPlaneBaseUrl = env.PAC_CONTROL_PLANE_URL?.trim() || PAC_DEFAULT_CONTROL_PLANE_URL;
  const controlPlaneFallbackUrl =
    env.PAC_CONTROL_PLANE_FALLBACK_URL !== undefined
      ? env.PAC_CONTROL_PLANE_FALLBACK_URL.trim()
      : controlPlaneBaseUrl === PAC_DEFAULT_CONTROL_PLANE_URL
        ? PAC_DEFAULT_CONTROL_PLANE_FALLBACK_URL
        : undefined;

  const account: PacAccount = new PacAccount({
    baseUrl: controlPlaneBaseUrl,
    fallbackBaseUrl: controlPlaneFallbackUrl,
    fetch: accountFetch,
    tokens,
    openExternal: (url) => runPromise(shell.openExternal(url)),
    scheme: pacUrlScheme(environment.isDevelopment),
    device: hostname.slice(0, 80) || "PAC",
    launchToken: /^[a-f0-9]{64}$/u.test(env.PAC_ACCOUNT_TOKEN?.trim() ?? "")
      ? (env.PAC_ACCOUNT_TOKEN?.trim() ?? null)
      : null,
    onChange: () => {
      const signedIn = account.session.status === "signed-in";
      if (wasSignedIn && !signedIn) {
        stopChannels();
        accountEpoch++;
        gatewayKeys.reset();
        guard.clear();
        for (const entry of computers) directSessions.closeFor(entry.id);
        computers = [];
        pendingComputers = [];
        requestedComputer = null;
        computerLink = null;
        loading = null;
        refreshing = null;
        computersLoaded = false;
        computersError = null;
        void routes.releaseAll().catch(() => undefined);
        void deviceNode.leave().catch(() => undefined);
      }
      if (!wasSignedIn && signedIn) {
        void deviceNode.start();
      }
      wasSignedIn = signedIn;
      microphone.setAccount(activeAccount());
      downloads.accountChanged();
      publish();
    },
  });

  const channels = new Map<string, NodeChildProcess.ChildProcess>();
  const stopChannels = () => {
    for (const child of channels.values()) child.kill();
    channels.clear();
  };
  const syncChannels = async () => {
    const targets = deviceNode.gatewayTargets();
    for (const [id, child] of channels) {
      if (!targets.some((t) => t.serverId === id)) {
        channels.delete(id);
        child.kill();
      }
    }
    for (const target of targets) {
      if (channels.has(target.serverId)) continue;
      const route = await routes.prepare(target.serverId).catch(() => null);
      if (
        route?.mode !== "gateway" ||
        channels.has(target.serverId) ||
        !deviceNode
          .gatewayTargets()
          .some((t) => t.serverId === target.serverId && t.remote === target.remote) ||
        !NodeFS.existsSync(target.local) ||
        account.session.status !== "signed-in"
      )
        continue;
      const config = NodePath.join(NodePath.dirname(route.configFile), "gateway_config");
      const child = NodeChildProcess.spawn(
        "ssh",
        [
          "-F",
          config,
          "-N",
          "-T",
          "-o",
          "BatchMode=yes",
          ...PAC_TUNNEL_KEEPALIVE_ARGS,
          "-o",
          "ExitOnForwardFailure=yes",
          "-R",
          target.remote + ":" + target.local,
          sshAliasFor(target.serverId),
        ],
        { stdio: "ignore", windowsHide: true },
      );
      channels.set(target.serverId, child);
      const closed = () => {
        if (channels.get(target.serverId) === child) channels.delete(target.serverId);
      };
      child.once("error", closed);
      child.once("close", closed);
    }
  };

  /**
   * A device installed without the App reaches a computer behind the privacy gateway with a
   * channel key of its own. This App holds that computer's login, so it writes those keys into
   * the computer's `authorized_keys`, each one limited to opening the device's reverse socket.
   */
  const runOnComputer = (config: string, alias: string, script: string, signal: AbortSignal) =>
    new Promise<boolean>((resolve) => {
      const child = NodeChildProcess.spawn(
        "ssh",
        ["-F", config, "-T", "-o", "BatchMode=yes", alias, "sh -s"],
        { stdio: ["pipe", "ignore", "ignore"], signal, windowsHide: true },
      );
      const timer = setTimeout(() => child.kill(), 45_000);
      child.once("error", () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end(script);
    });
  const gatewayKeys = new GatewayKeySync(
    () => account.api.deviceNodes(),
    async (id, lines, signal) => {
      const route = await routes.prepare(id).catch(() => null);
      if (signal.aborted || route?.mode !== "gateway") return false;
      const config = NodePath.join(NodePath.dirname(route.configFile), "gateway_config");
      if (!NodeFS.existsSync(config)) return false;
      return runOnComputer(config, sshAliasFor(id), deviceGatewayKeyScript(lines), signal);
    },
  );
  const syncDeviceGatewayKeys = async () => {
    if (disposed || account.session.status !== "signed-in") return;
    const ids = computers.filter((c) => c.connectionMode === "gateway").map((c) => c.id);
    await gatewayKeys.sync(ids, Date.now());
  };

  const dropRoute = async (id: string) => {
    directSessions.closeFor(id);
    const child = channels.get(id);
    channels.delete(id);
    child?.kill();
    gatewayKeys.forget(id);
    await Promise.all([routes.release(id), closeForward(id)]);
  };

  const mergeStatus = (status: PacAccountModel.PacConnectionStatus) => {
    computers = computers.map((previous) =>
      previous.id !== status.id ||
      (previous.connectionRevision ?? 0) > (status.connectionRevision ?? 0)
        ? previous
        : applyPolicy(previous, { ...previous, ...status }),
    );
  };

  function applyPolicy(
    previous: PacAccountModel.PacComputer | undefined,
    next: PacAccountModel.PacComputer,
  ): PacAccountModel.PacComputer {
    if (previous && (previous.connectionRevision ?? 0) > (next.connectionRevision ?? 0))
      return previous;
    const changed =
      !previous ||
      previous.connectionMode !== next.connectionMode ||
      previous.connectionRevision !== next.connectionRevision;
    if (next.connectionState !== "ready" && (changed || previous?.connectionState === "ready")) {
      policyPoll.policyChanged(Date.now());
    }
    if (previous && changed) {
      if (!transitioning.has(next.id)) void dropRoute(next.id).catch(() => undefined);
    } else if (
      previous &&
      previous.connectionState !== "ready" &&
      next.connectionState === "ready"
    ) {
      routes.invalidate(next.id);
    }
    if (
      next.connectionMode === "gateway" &&
      next.connectionState === "ready" &&
      !transitioning.has(next.id)
    )
      guard.confirmed(next.id);
    if (next.lastSeen === undefined && previous?.lastSeen !== undefined) {
      return { ...next, lastSeen: previous.lastSeen };
    }
    return next;
  }

  function loadComputers(background = false): Promise<void> {
    if (account.session.status !== "signed-in") return Promise.resolve();
    if (loading) return loading;
    const pending = readComputers(background).finally(() => {
      if (loading === pending) loading = null;
    });
    loading = pending;
    return pending;
  }

  async function readComputers(background: boolean): Promise<void> {
    const epoch = accountEpoch;
    policyPoll.started(Date.now());
    try {
      const list = await account.computerList(!background);
      if (epoch !== accountEpoch) return;
      const next = list.computers;
      policyPoll.succeeded();
      const previous = new Map(computers.map((entry) => [entry.id, entry]));
      let changed =
        !computersLoaded ||
        computersError !== null ||
        list.pending.length !== pendingComputers.length ||
        list.pending.some(
          (entry, index) =>
            entry.id !== pendingComputers[index]?.id ||
            entry.state !== pendingComputers[index]?.state ||
            entry.backupExpiresAt !== pendingComputers[index]?.backupExpiresAt ||
            entry.label !== pendingComputers[index]?.label,
        );
      pendingComputers = list.pending;
      let inventoryChanged = next.length !== computers.length;
      computers = next.map((entry) => {
        const prior = previous.get(entry.id);
        previous.delete(entry.id);
        if (!prior) inventoryChanged = true;
        const current = applyPolicy(prior, entry);
        if (
          !prior ||
          current.connectionRevision !== prior.connectionRevision ||
          current.connectionMode !== prior.connectionMode ||
          current.connectionState !== prior.connectionState ||
          current.connectionApplied !== prior.connectionApplied ||
          current.lastSeen !== prior.lastSeen ||
          current.label !== prior.label ||
          current.maxRuntimeMode !== prior.maxRuntimeMode
        )
          changed = true;
        return current;
      });
      for (const id of previous.keys()) void dropRoute(id).catch(() => undefined);
      computersLoaded = true;
      computersError = null;
      if (!background || inventoryChanged) {
        await routes.prune(next.map((computer) => computer.id)).catch(() => undefined);
      }
      if (epoch !== accountEpoch) return;
      // A link can arrive during the in-flight refresh, including while stale routes are pruned.
      if (requestedComputer) {
        const id = requestedComputer;
        requestedComputer = null;
        if (computers.some((entry) => entry.id === id)) {
          computerLink = { request: ++linkSequence, id };
          changed = true;
        } else {
          void Electron.dialog.showMessageBox({
            type: "info",
            message: pendingComputers.some((entry) => entry.id === id)
              ? m(
                  msg(
                    "This computer is still being set up. Check its progress in the computer list.",
                  ),
                )
              : m(
                  msg(
                    "This computer is not in this account. Sign in with the account you used to buy it and open the link again.",
                  ),
                ),
          });
        }
      }
      if (changed || inventoryChanged || !background) publish();
    } catch (cause) {
      if (epoch !== accountEpoch || account.handleFailure(cause)) return;
      policyPoll.failed(Date.now(), cause);
      if (background && !requestedComputer) return;
      computersError = describe(cause);
      publish();
    }
  }

  async function refreshSwitching(): Promise<void> {
    if (account.session.status !== "signed-in") return;
    // A signed-in buyer can leave the App open while the first computer boots.
    // Once the initial request settles, empty inventories use the normal poll.
    if (!computersLoaded && computersError === null) return;
    if (policyPoll.due(computers, Date.now())) await loadComputers(computersLoaded);
    await deviceNode.checkGatewayRecovery();
  }

  async function refreshComputers(): Promise<PacSnapshot> {
    const epoch = accountEpoch;
    await loadComputers();
    if (epoch === accountEpoch && account.session.status === "signed-in") {
      await deviceNode.start();
      if (epoch === accountEpoch) await deviceNode.refresh({ keys: true });
    }
    return readSnapshot();
  }

  function accountComputer(computerId: string): PacAccountModel.PacComputer {
    const computer = computers.find((entry) => entry.id === computerId);
    if (computer) return computer;
    if (computersError) throw new Error(computersError);
    if (account.session.status !== "signed-in") throw new Error("Sign in to PAC first.");
    throw new Error(m(msg("This computer is not in the signed-in account.")));
  }

  const requireComputer = (computerId: string): PacComputer =>
    toContract(accountComputer(computerId));

  const attempt = <A>(run: () => Promise<A>, recoveryWrite = false) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) => {
        account.handleFailure(cause);
        // A missing response does not mean the provider rejected a restart. Let the UI
        // reconcile the receipt instead of presenting a second submit button.
        if (
          recoveryWrite &&
          cause instanceof PacAccountError &&
          cause.status !== null &&
          [400, 401, 403, 404, 409, 422, 429].includes(cause.status)
        ) {
          return new PacDesktopError({ message: "PAC_RECOVERY_REFUSED " + describe(cause) });
        }
        return new PacDesktopError({ message: describe(cause) });
      },
    });
  const recoveryAttempt = <A>(run: () => Promise<A>) => attempt(run, true);

  const applicationUrl = getDesktopUrl(environment.isDevelopment);
  const createAppWindow = (options: Electron.BrowserWindowConstructorOptions) =>
    runPromise(
      electronWindow.create(
        {
          ...options,
          backgroundColor: pacWindowBackground(Electron.nativeTheme.shouldUseDarkColors),
        },
        { auxiliary: true },
      ),
    );
  const remoteWindows = new PacRemoteWindows({
    supportsGlobalAcceleration: !!volcHelper,
    applicationUrl,
    createOpenId: NodeCrypto.randomUUID,
    preloadPath: environment.preloadPath,
    create: createAppWindow,
    openExternal: (url) => void runPromise(shell.openExternal(url)).catch(() => undefined),
  });

  let appQuitting = false;
  Electron.app?.on?.("before-quit", () => {
    appQuitting = true;
  });
  const appWindows = new PacAppWindows({
    applicationUrl,
    preloadPath: environment.preloadPath,
    platform: environment.platform,
    create: createAppWindow,
    openExternal: (url) => void runPromise(shell.openExternal(url)).catch(() => undefined),
    isQuitting: () => appQuitting,
    displayWorkArea: (point) => {
      try {
        return Electron.screen.getDisplayNearestPoint({ x: point.x, y: point.y }).workArea;
      } catch {
        return null;
      }
    },
    onEvent: (event) => {
      void runPromise(electronWindow.sendAll(PAC_APP_WINDOW_EVENT_CHANNEL, event)).catch(
        () => undefined,
      );
    },
    onCreated: (window) => {
      if (window.webContents?.session) registerSystemAudioBackdrop(window, applicationUrl);
      if (environment.platform === "darwin") {
        window.on("enter-full-screen", () => {
          if (!window.webContents.isDestroyed()) {
            window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, true);
          }
        });
        window.on("leave-full-screen", () => {
          if (!window.webContents.isDestroyed()) {
            window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, false);
          }
        });
      }
    },
  });

  const bootOnline = new PacBootOnlineService({
    platform: environment.platform,
    pacNodePath,
    run: (program, args) => {
      // A preview must not take over, update, or remove the installed App's login service.
      if (PAC_ISOLATED_PREVIEW) {
        return Promise.resolve({ code: 0, stdout: '{"supported":false}', stderr: "" });
      }
      return new Promise((resolve) => {
        NodeChildProcess.execFile(
          program,
          [...args],
          { timeout: 300_000, windowsHide: true },
          (error, stdout, stderr) => {
            resolve({
              code: error === null ? 0 : typeof error.code === "number" ? error.code : 1,
              stdout,
              stderr,
            });
          },
        );
      });
    },
    nodeCommand: (options) => deviceNode.serviceCommand(options),
    sharedNode: () => deviceNode.sharesNode,
    userName: () => NodeOS.userInfo().username,
    home: NodeOS.homedir(),
    recordFile: NodePath.join(rootDirectory, "device", "app-service.json"),
    removeLegacyProgram: async () => {
      const bin = NodePath.join(rootDirectory, "device", "bin");
      if ((await NodeFSP.lstat(bin).catch(() => null))?.isDirectory()) {
        await NodeFSP.rm(NodePath.join(bin, "pac-node"), { force: true });
      }
    },
    readText: (path) => NodeFSP.readFile(path, "utf8").catch(() => null),
    writeText: async (path, content) => {
      await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(path, content, { mode: 0o600 });
    },
    remove: (path) => NodeFSP.rm(path, { force: true }),
  });

  const policyState = (id: string) => ({
    accepted: guard.accepted(id),
    blocked: guard.blocked(id),
    transitioning: transitioning.has(id),
  });
  const directAllowed = (id: string) =>
    computers.some(
      (computer) => computer.id === id && allowsDirectConnection(computer, policyState(id)),
    );
  // A remote screen goes from this App to the device; behind the privacy gateway too.
  const screenDirectAllowed = (id: string) =>
    !pacClientLocked() &&
    computers.some(
      (computer) => computer.id === id && allowsDirectScreen(computer, policyState(id)),
    );
  const activeAccount = () => {
    const session = account.session;
    return session.status === "signed-in" && session.user?.email
      ? `${accountEpoch}:${session.user.email}`
      : null;
  };
  const clipboardFolders = makeClipboardFolders(pacNodePath, () =>
    clipboardHasFiles(environment.platform === "darwin"),
  );
  const downloads = makeRemoteDownloads({
    account: activeAccount,
    directory: () => Electron.app.getPath("downloads"),
    ...(environment.platform === "darwin" || environment.platform === "win32"
      ? {
          clipboardFolders,
          openFolder: (directory, signal) => openFolderSource(pacNodePath, directory, signal),
          copyFiles:
            environment.platform === "darwin" ? copyFilesToMacClipboard : clipboardFolders.copy,
        }
      : {}),
    paired: async (deviceId) => {
      const nodes = await account.api.networkNodes();
      return nodes.filter((node) => node.deviceId === deviceId && node.deviceName).length === 1;
    },
  });
  const microphone = makeRemoteMicrophone({
    applicationUrl,
    main: () => Option.getOrUndefined(runSync(electronWindow.main)),
    windows: () => Electron.BrowserWindow.getAllWindows(),
    idle: () => Electron.powerMonitor.getSystemIdleState(1),
  });
  const assistance = makeAssistance({
    account: activeAccount,
    access: makeAssistanceAccess({
      rootDirectory,
      account: () =>
        account.session.status === "signed-in" ? (account.session.user?.email ?? null) : null,
      localDeviceId: () => deviceNode.view.deviceId,
      encrypt: (value) =>
        runPromise(
          Effect.gen(function* () {
            if (!(yield* safeStorage.isEncryptionAvailable)) return null;
            if (environment.platform === "linux") {
              const backend = Option.getOrNull(yield* safeStorage.selectedStorageBackend);
              if (!backend || backend === "basic_text" || backend === "unknown") return null;
            }
            return yield* safeStorage.encryptString(value);
          }).pipe(Effect.orElseSucceed(() => null)),
        ),
      decrypt: (value) =>
        runPromise(safeStorage.decryptString(value).pipe(Effect.orElseSucceed(() => null))),
    }),
    now: () => Date.now(),
    handle: () => NodeCrypto.randomBytes(32).toString("base64url"),
    local: () => deviceNode.view,
    nodes: () => account.api.networkNodes(),
    exchange: (request, signal) => account.api.assistance(request, signal),
  });
  const pauseRemoteCapture: typeof assistance.pause = (reason, blocked) => {
    microphone.pause(reason, blocked);
    downloads.pause(reason, blocked);
    assistance.pause(reason, blocked);
  };
  const wakeDevice = makeWakeDevice({
    socket: () => NodeDgram.createSocket("udp4"),
    now: () => performance.now(),
    localDeviceId: () => deviceNode.view.deviceId,
    session: () => (account.session.status === "signed-in" ? account.session : null),
    networkNodes: () => account.api.networkNodes(),
  });
  const directSessions = new DirectSessions({
    platform: environment.platform,
    volcHelper,
    onRtcStartupFailure: (windowId, failure) => {
      void runPromise(
        Effect.void.pipe(
          Effect.withSpan("desktop.pac.remoteScreenRtcStartupFailure", {
            attributes: { windowId, ...failure },
          }),
        ),
      ).catch(() => undefined);
    },
    socksAddress: () => deviceNode.socks(),
    devicePath: (host) => deviceNode.path(host, true),
    connect: socks5Connect,
    channel: () => new Electron.MessageChannelMain(),
    sender: (id) => {
      const contents = Electron.webContents.fromId(id);
      if (contents === undefined) return null;
      return {
        isDestroyed: () => contents.isDestroyed(),
        once: (_event, listener) => contents.once("destroyed", listener),
        removeListener: (_event, listener) => contents.removeListener("destroyed", listener),
        postMessage: (channel, message, transfer) =>
          contents.postMessage(channel, message, transfer as Electron.MessagePortMain[]),
      };
    },
    portChannel: PAC_REMOTE_SCREEN_PORT_CHANNEL,
  });

  // Invalidate pending deep-link confirmations even if the client is unlocked before they finish.
  let lockEpoch = 0;
  const clientLock =
    PAC_PRODUCT && (environment.platform === "darwin" || environment.platform === "win32")
      ? installPacClientLock({
          rootDirectory,
          platform: environment.platform,
          onChange: (locked) => {
            pauseRemoteCapture("client-lock", locked);
            if (!locked) return;
            lockEpoch++;
            requestedComputer = null;
            computerLink = null;
            for (const computer of computers) directSessions.closeFor(computer.id);
            if (!Electron.app.isReady()) return;
            for (const window of Electron.BrowserWindow.getAllWindows()) {
              try {
                if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
                const page = window.webContents;
                if (isPacRemoteKeyboardCaptured(page.id)) setPacRemoteKeyboardCapture(page, false);
                page.send(PAC_CLIENT_LOCKED_CHANNEL);
              } catch {
                // A destroyed viewer also releases its connections.
              }
            }
          },
        })
      : null;

  async function launchTerminal(computerId: string, mode: PacTerminalMode) {
    const epoch = lockEpoch;
    const allowed = () => epoch === lockEpoch && !pacClientLocked();
    if (!allowed()) return;
    if (computerIdFromAlias(sshAliasFor(computerId)) !== computerId)
      throw new Error(m(msg("Invalid computer ID.")));
    const ssh = environment.platform === "win32" ? "ssh.exe" : "ssh";
    const host = { platform: environment.platform, env };

    if (mode === "normal") {
      const route = await routes.prepare(computerId);
      if (!allowed()) return;
      return openSystemTerminal(
        terminalSshArgv({
          mode,
          ssh,
          routeArgs: routeSshArgs(route),
          alias: sshAliasFor(computerId),
        }),
        host,
      );
    }
    const status = await account.api.computerStatus(computerId);
    const ipv4 = status.ipv4 ?? (await account.api.computerCredentials(computerId)).ipv4;
    if (!allowed()) return;
    if (ipv4 === null) throw new Error(m(msg("The computer has no public address yet.")));
    if (status.power !== "rescue")
      throw new Error(m(msg("The computer is no longer in rescue mode.")));
    return openSystemTerminal(
      terminalSshArgv({ mode, ssh, ipv4, computerId, rescueBoot: status.rescueBoot }),
      host,
    );
  }

  let disposed = false;
  if (PAC_PRODUCT) {
    installPacNetworkPolicy();
    screenHost?.start();
    // Synchronous: the process may exit before an asynchronous finalizer has deleted the keys.
    Electron.app.once("will-quit", () => {
      microphone.pause("unavailable", true);
      assistance.stop();
      // Only the explicitly installed startup service outlives the App.
      screenHost?.stop();
      stopChannels();
      childNode.dispose();
      NodeFS.rmSync(NodePath.join(rootDirectory, "routes"), { recursive: true, force: true });
    });
    const revealMainWindow = () =>
      runPromise(
        electronWindow.currentMainOrFirst.pipe(
          Effect.flatMap(
            Option.match({ onNone: () => Effect.void, onSome: electronWindow.reveal }),
          ),
        ),
      ).catch(() => undefined);
    setPacComputerHandler((id) => {
      if (revealPacClientLock()) return;
      requestedComputer = id;
      computerLink = null;
      void revealMainWindow();
      void loadComputers();
    });
    // macOS and Linux declare `pac://` in the package. The Windows installer declares no scheme, so
    // without this the browser has nothing to open when a sign-in finishes.
    if (environment.platform === "win32" && Electron.app.isPackaged)
      Electron.app.setAsDefaultProtocolClient(pacUrlScheme(environment.isDevelopment));
    setPacSignInHandler((code) => {
      if (revealPacClientLock()) return;
      void account.completeSignIn(code).then(async (signedIn) => {
        await revealMainWindow();
        if (signedIn) await loadComputers();
      });
    });
    // Peers come and go, and a stopped/unloaded pac-node is healed automatically by the watchdog.
    const superviseDeviceNode = () =>
      account.session.status === "signed-in"
        ? deviceNode.supervise().then(syncChannels).then(syncDeviceGatewayKeys)
        : Promise.resolve();
    const onSystemResume = () => {
      if (account.session.status === "signed-in") {
        void loadComputers(true);
        void deviceNode
          .supervise({ immediate: true })
          .then(syncChannels)
          .then(syncDeviceGatewayKeys)
          .catch(() => undefined);
      }
    };
    let unwatchPower: (() => void) | undefined;
    void Electron.app.whenReady().then(() => {
      if (disposed) return;
      unwatchPower = observeAssistancePower(Electron.powerMonitor, pauseRemoteCapture);
      if (environment.platform === "darwin" || environment.platform === "win32")
        microphone.pause("unavailable", false);
      Electron.powerMonitor.on("resume", onSystemResume);
    });
    yield* Effect.forkScoped(
      Effect.promise(superviseDeviceNode).pipe(
        Effect.repeat(Schedule.spaced(Duration.seconds(15))),
      ),
    );
    // Poll the account list quickly during a change, then slowly for changes on other devices.
    yield* Effect.forkScoped(
      Effect.promise(refreshSwitching).pipe(Effect.repeat(Schedule.spaced(Duration.seconds(3)))),
    );
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        disposed = true;
        gatewayKeys.reset();
        await downloads.dispose();
        clientLock?.dispose();
        unwatchPower?.();
        microphone.pause("unavailable", true);
        assistance.stop();
        Electron.powerMonitor.removeListener("resume", onSystemResume);
        stopChannels();
        childNode.dispose();
        await routes.releaseAll().catch(() => undefined);
        await broker.close();
      }),
    );
  }
  // The window can open during restoration. Stored SSH routes wait for the account.
  const accountRestoration = PAC_PRODUCT
    ? awaitPacClientUnlock()
        .then(() => (disposed || pacClientLocked() ? undefined : account.restore(loadComputers)))
        .catch(() => undefined)
    : Promise.resolve();

  if (PAC_PRODUCT) {
    let opening = false;
    setPacRemoteHandler((request) => {
      if (revealPacClientLock() || opening) return;
      const epoch = lockEpoch;
      opening = true;
      void (async () => {
        await Electron.app.whenReady();
        await accountRestoration;
        await openRemoteLink(request, {
          owner: () => {
            if (pacClientLocked() || epoch !== lockEpoch) return null;
            const { status, user } = account.session;
            return status === "signed-in" && user?.email
              ? { epoch: accountEpoch, email: user.email }
              : null;
          },
          computer: (id) => {
            if (!computersLoaded || transitioning.has(id)) return null;
            const matches = computers.filter((item) => item.id === id);
            return matches.length === 1 ? toContract(matches[0]!) : null;
          },
          local: () => deviceNode.view,
          account: () => account.api.computerList({ user: true, legacyStatus: false }),
          devices: () => account.api.deviceNodes(),
          catalog: () => runPromise(catalog.get).then(Option.getOrNull, () => null),
          confirm: (options) => Electron.dialog.showMessageBox(options),
          open: (input) => remoteWindows.open(input),
        });
      })()
        .catch((cause) => {
          if (epoch === lockEpoch && !pacClientLocked())
            Electron.dialog.showErrorBox(
              m(msg("Could not open the remote device")),
              describe(cause),
            );
        })
        .finally(() => {
          opening = false;
        });
    });
    setPacTerminalHandler(({ computerId, mode }) => {
      if (revealPacClientLock() || opening) return;
      const lock = lockEpoch;
      opening = true;
      void (async () => {
        await Electron.app.whenReady();
        await accountRestoration;
        if (lock !== lockEpoch || pacClientLocked()) return;
        if (account.session.status !== "signed-in")
          throw new Error(m(msg("Sign in to PAC, then open the terminal from device management.")));
        const epoch = accountEpoch;
        const computer = (await account.api.computers()).find((item) => item.id === computerId);
        if (lock !== lockEpoch || pacClientLocked()) return;
        if (!computer)
          throw new Error(m(msg("This cloud computer is not in the current account.")));
        const result = await Electron.dialog.showMessageBox({
          type: "question",
          message:
            mode === "rescue"
              ? m(msg("Open a rescue SSH terminal?"))
              : m(msg("Open an SSH terminal?")),
          detail: computer.label + " · " + computerId,
          buttons: [m(msg("Cancel")), m(msg("Open terminal"))],
          defaultId: 0,
          cancelId: 0,
        });
        if (
          result.response === 1 &&
          epoch === accountEpoch &&
          lock === lockEpoch &&
          !pacClientLocked()
        )
          await launchTerminal(computerId, mode);
      })()
        .catch((cause) => {
          if (lock === lockEpoch && !pacClientLocked())
            Electron.dialog.showErrorBox(m(msg("Could not open the terminal")), describe(cause));
        })
        .finally(() => {
          opening = false;
        });
    });
  }

  const ownerEpoch = (computerId: string) =>
    account.session.status === "signed-in" &&
    computersLoaded &&
    computers.some((computer) => computer.id === computerId)
      ? accountEpoch
      : null;
  const policyAllowsRoute = (id: string, mode: PreparedRoute["mode"], revision?: number) => {
    const computer = computers.find((entry) => entry.id === id);
    return (
      computer?.connectionState === "ready" &&
      !transitioning.has(id) &&
      computer.connectionRevision === revision &&
      computer.connectionMode === mode &&
      (mode === "gateway" || directAllowed(id))
    );
  };
  const routeAllowed = (route: PreparedRoute) =>
    policyAllowsRoute(route.computerId, route.mode, route.revision);
  const diagnoseComputer = yield* makeComputerDiagnostics(ownerEpoch);
  const checkComputer = yield* makeComputerChecks({
    ownerEpoch,
    current: (id) => routes.current(id),
    status: (id) => account.api.connectionStatus(id),
    allowed: routeAllowed,
  });
  const editorSsh = yield* makeEditorSsh({
    home: NodeOS.homedir(),
    routes,
    target: (id, action) => {
      const epoch = ownerEpoch(id);
      if (epoch === null) return null;
      const lock = lockEpoch;
      const computer = accountComputer(id);
      return {
        name:
          computer.label
            .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
            .trim()
            .slice(0, 80) || id,
        current: () =>
          !disposed &&
          !pacClientLocked() &&
          lockEpoch === lock &&
          ownerEpoch(id) === epoch &&
          (action === "manage" ||
            policyAllowsRoute(id, computer.connectionMode, computer.connectionRevision)),
        allowed: routeAllowed,
      };
    },
    open: shell.openExternal,
  });
  return PacDesktop.of({
    lockClient: Effect.promise(async () =>
      clientLock ? clientLock.lock().catch(() => false) : false,
    ),
    diagnoseComputer,
    checkComputer,
    snapshot: Effect.sync(readSnapshot),
    bindRouteCloser: Effect.fn("PacDesktop.bindRouteCloser")(
      (close: (id: string) => Promise<void>) =>
        Effect.sync(() => {
          closeForward = close;
        }),
    ),
    confirmSession: Effect.fn("PacDesktop.confirmSession")((url: string) =>
      Effect.sync(() => routes.confirmSession(url)),
    ),
    acknowledgeDirect: Effect.fn("PacDesktop.acknowledgeDirect")((id: string, explicit: boolean) =>
      attempt(async () => {
        const current = requireComputer(id);
        if (transitioning.has(id)) throw new Error(m(msg("Connection policy is changing.")));
        guard.acknowledge(id);
        if (explicit && current.directConfirmationRequired) {
          guard.allow(id);
          publish();
        }
      }),
    ),
    signIn: attempt(() => account.signIn()),
    copySignInLink: attempt(() => account.pendingSignInUrl()).pipe(Effect.flatMap(shell.copyText)),
    submitSignInCode: Effect.fn("PacDesktop.submitSignInCode")((code: string) =>
      attempt(async () => {
        if (await account.completeSignIn(code, true)) await loadComputers();
      }),
    ),
    signOut: Effect.promise(async () => {
      pauseRemoteCapture("sign-out", true);
      try {
        if (account.session.status === "signed-in") {
          stopChannels();
          await routes.releaseAll().catch(() => undefined);
          // While the token still works, so the control plane drops the node too.
          await deviceNode.leave().catch(() => undefined);
        }
        await account.signOut();
      } finally {
        pauseRemoteCapture("sign-out", false);
      }
    }),
    takeComputerLink: Effect.fn("PacDesktop.takeComputerLink")((request: number) =>
      Effect.sync(() => {
        if (pacClientLocked() || !computerLink || computerLink.request !== request) return null;
        const { id } = computerLink;
        computerLink = null;
        publish();
        return ownerEpoch(id) !== null ? id : null;
      }),
    ),
    refreshComputers: Effect.promise(() => {
      if (refreshing) return refreshing;
      const pending = refreshComputers().finally(() => {
        if (refreshing === pending) refreshing = null;
      });
      refreshing = pending;
      return pending;
    }),
    retryDeviceNode: attempt(async () => {
      if (account.session.status !== "signed-in") throw new Error("Sign in to PAC first.");
      const epoch = accountEpoch;
      await deviceNode.retry();
      if (epoch === accountEpoch && deviceNode.view.state === "connected") {
        await deviceNode.refresh({ keys: true });
        await syncChannels();
      }
      return readSnapshot();
    }),
    connect: Effect.fn("PacDesktop.connect")(function* (computerId: string) {
      return yield* attempt(async () => {
        await routes.prepare(computerId, { fresh: true });
        return requireComputer(computerId);
      });
    }),
    disconnect: Effect.fn("PacDesktop.disconnect")(function* (computerId: string) {
      yield* Effect.promise(() => routes.release(computerId).catch(() => undefined));
    }),
    sshRecoveryMs: Effect.fn("PacDesktop.sshRecoveryMs")(function* (httpBaseUrl: string) {
      return yield* Effect.promise(() => routes.sshRecoveryMs(httpBaseUrl).catch(() => 0));
    }),
    routeInfo: Effect.fn("PacDesktop.routeInfo")(function* (computerId: string, passive = false) {
      return yield* Effect.promise(async (): Promise<PacRouteInfo> => {
        const route = routes.current(computerId);
        const unknown = { computerId, relayRegion: null, latencyMs: null } as const;
        if (route === null) return { ...unknown, mode: null, path: "unknown" };
        if (route.relayEnabled && pacPageProxy.port(computerId) !== null) {
          if (routes.sessionUsesRelay(computerId) ?? (await lastRouteWasRelay(route))) {
            const port = pacPageProxy.port(computerId);
            return {
              ...unknown,
              mode: route.mode,
              path: "relay",
              relayRegion: "PAC 443",
              latencyMs: port === null || passive ? null : await socksRoundTrip(port),
            };
          }
        }
        if (route.mode === "gateway") {
          // No peer to ping on a gateway route: time one round trip through the tunnel itself.
          const port = pacPageProxy.port(computerId);
          const latencyMs = port === null || passive ? null : await socksRoundTrip(port);
          return { ...unknown, mode: "gateway", path: "gateway", latencyMs };
        }
        // Time the live SSH path end to end. A relay health check only times the first leg.
        const port = pacPageProxy.port(computerId);
        const [path, latencyMs] = await Promise.all([
          route.tailnetHost ? deviceNode.path(route.tailnetHost, passive || port !== null) : null,
          port === null || passive ? null : socksRoundTrip(port),
        ]);
        return {
          computerId,
          mode: "direct",
          path: path?.path ?? "unknown",
          relayRegion: path?.relay ?? null,
          latencyMs: port === null ? (path?.latencyMs ?? null) : latencyMs,
          ...(path?.rxBytes !== undefined && path.txBytes !== undefined
            ? { rxBytes: path.rxBytes, txBytes: path.txBytes }
            : {}),
        };
      });
    }),
    pairDevice: Effect.fn("PacDesktop.pairDevice")(function* (hostname: string) {
      return yield* attempt(() => deviceNode.pair(hostname));
    }),
    removeAccountDevice: Effect.fn("PacDesktop.removeAccountDevice")(function* (nodeId: string) {
      return yield* attempt(async () => {
        await deviceNode.removeDevice(nodeId);
        return readSnapshot();
      });
    }),
    createDeviceInstall: attempt(() => account.api.deviceInstallCommand()),
    setCloudControl: Effect.fn("PacDesktop.setCloudControl")(function* (enabled: boolean) {
      return yield* attempt(async () => {
        await assistance.setPermission(enabled, () => deviceNode.setCloudControl(enabled));
        await syncChannels();
        return readSnapshot();
      });
    }),
    setGatewayControl: Effect.fn("PacDesktop.setGatewayControl")(function* (enabled: boolean) {
      return yield* attempt(async () => {
        await deviceNode.setGatewayControl(enabled);
        await syncChannels();
        return readSnapshot();
      });
    }),
    cloudControlActivity: Effect.promise(() => deviceNode.activity().catch(() => [])),
    deviceConnectionLog: Effect.promise(() => deviceNode.connectionLog().catch(() => [])),
    setScreenControl: Effect.fn("PacDesktop.setScreenControl")(function* (enabled: boolean) {
      return yield* attempt(async () => {
        await assistance.setPermission(enabled, () => deviceNode.setScreenControl(enabled));
        return readSnapshot();
      });
    }),
    refreshScreenControl: Effect.promise(async () => {
      await deviceNode.refreshScreenControl().catch(() => undefined);
      return readSnapshot();
    }),
    requestScreenPermission: Effect.fn("PacDesktop.requestScreenPermission")(function* (
      permission: PacScreenPermission,
    ) {
      return yield* attempt(async () => {
        await deviceNode.requestScreenPermission(permission);
        return readSnapshot();
      });
    }),
    attachLocalWorkspace: Effect.fn("PacDesktop.attachLocalWorkspace")(function* (
      local: LocalWorkspace,
    ) {
      yield* Effect.sync(() => deviceNode.attachLocalWorkspace(local));
    }),
    connectionStatus: Effect.fn("PacDesktop.connectionStatus")(function* (computerId: string) {
      return yield* attempt(async () => {
        mergeStatus(await account.api.connectionStatus(computerId));
        publish();
        return requireComputer(computerId);
      });
    }),
    setConnectionMode: Effect.fn("PacDesktop.setConnectionMode")(function* (
      computerId: string,
      mode: PacConnectionMode,
    ) {
      return yield* attempt(async () => {
        const before = requireComputer(computerId);
        if (transitioning.has(computerId))
          throw new Error(m(msg("Connection policy is changing.")));
        if (mode === "direct" && !guard.accepted(computerId))
          throw new Error(m(msg("Direct connection requires confirmation.")));
        const epoch = accountEpoch;
        transitioning.add(computerId);
        if (mode === "gateway") pacPageProxy.protect(true);
        try {
          if (mode === "gateway") {
            try {
              guard.block(computerId);
            } catch (error) {
              await dropRoute(computerId);
              throw error;
            }
          }
          const [status] = await Promise.all([
            account.api.setConnectionMode(computerId, mode, before.connectionRevision),
            dropRoute(computerId),
          ]);
          if (epoch !== accountEpoch) throw new Error(m(msg("The account changed.")));
          mergeStatus(status);
          if (status.connectionMode === "gateway") setDirectOnly(computerId, false);
          if (mode === "direct" && status.connectionMode === mode) guard.allow(computerId);
          if (status.connectionMode === "gateway" && status.connectionState === "ready")
            guard.confirmed(computerId);
          return requireComputer(computerId);
        } finally {
          transitioning.delete(computerId);
          policyPoll.policyChanged(Date.now());
          publish();
        }
      });
    }),
    setDirectOnly: Effect.fn("PacDesktop.setDirectOnly")(function* (
      computerId: string,
      enabled: boolean,
    ) {
      return yield* attempt(async () => {
        requireComputer(computerId);
        const before = directOnly(computerId);
        // Turning it on again still drops the route, in case an earlier attempt could not.
        if (enabled || before) {
          setDirectOnly(computerId, enabled);
          try {
            await dropRoute(computerId);
          } catch (error) {
            if (before) setDirectOnly(computerId, true);
            throw error;
          } finally {
            publish();
          }
        }
        return requireComputer(computerId);
      });
    }),
    setMaxRuntimeMode: Effect.fn("PacDesktop.setMaxRuntimeMode")(function* (
      computerId: string,
      maxRuntimeMode: PacRuntimeMode | null,
    ) {
      return yield* attempt(async () => {
        const applied = await account.api.setMaxRuntimeMode(computerId, maxRuntimeMode);
        computers = computers.map((computer) =>
          computer.id === computerId ? { ...computer, maxRuntimeMode: applied } : computer,
        );
        publish();
        return requireComputer(computerId);
      });
    }),
    markOnboardingComplete: Effect.fn("PacDesktop.markOnboardingComplete")((email: string) =>
      attempt(() => account.api.markOnboardingComplete(email)),
    ),
    profile: Effect.fn("PacDesktop.profile")((input: PacProfileInput) =>
      attempt(() => account.api.profile(input)),
    ),
    accountDetails: attempt(() => account.api.details()),
    apiBalance: attempt(() => account.api.apiBalance()),
    apiUsage: Effect.fn("PacDesktop.apiUsage")((days: 1 | 7 | 30) =>
      attempt(() => account.api.apiUsage(days)),
    ),
    routerModels: attempt(() => account.routerModels()),
    apiCheckout: Effect.fn("PacDesktop.apiCheckout")(function* (locale?: string) {
      return yield* attempt(() => account.api.apiCheckout(locale));
    }),
    invoices: attempt(() => account.api.invoices()),
    renameComputer: Effect.fn("PacDesktop.renameComputer")(function* (
      computerId: string,
      label: string,
    ) {
      return yield* attempt(async () => {
        const renamed = await account.api.renameComputer(computerId, label);
        computers = computers.map((computer) =>
          computer.id === computerId ? { ...computer, label: renamed.label } : computer,
        );
        publish();
        return renamed;
      });
    }),
    setRuntimeChannel: Effect.fn("PacDesktop.setRuntimeChannel")(function* (
      computerId: string,
      channel: PacRuntimeChannel,
    ) {
      return yield* attempt(() => account.api.setRuntimeChannel(computerId, channel));
    }),
    setComputerLink: Effect.fn("PacDesktop.setComputerLink")(function* (
      sourceId: string,
      targetId: string,
      linked: boolean,
    ) {
      yield* attempt(() => account.api.setComputerLink(sourceId, targetId, linked));
    }),
    computerSnapshots: Effect.fn("PacDesktop.computerSnapshots")(function* (computerId: string) {
      return yield* attempt(() => account.api.snapshots(computerId));
    }),
    snapshotAction: Effect.fn("PacDesktop.snapshotAction")(function* (
      computerId: string,
      action: "create" | "restore" | "delete",
      snapshotId: string | null,
    ) {
      return yield* attempt(() => {
        if (action === "create") return account.api.createSnapshot(computerId, snapshotId);
        if (snapshotId === null) throw new Error(m(msg("Choose a snapshot first.")));
        return action === "restore"
          ? account.api.restoreSnapshot(computerId, snapshotId)
          : account.api.deleteSnapshot(computerId, snapshotId);
      }, action === "restore");
    }),
    setSnapshotSchedule: Effect.fn("PacDesktop.setSnapshotSchedule")(function* (
      computerId: string,
      schedule: PacSnapshotScheduleKind,
      minuteUtc: number,
    ) {
      return yield* attempt(() => account.api.setSnapshotSchedule(computerId, schedule, minuteUtc));
    }),
    vpsRequest: Effect.fn("PacDesktop.vpsRequest")(function* (input: PacVpsRequest) {
      return yield* attempt(() => account.api.vpsRequest(input));
    }),
    issueSpaceGrant: Effect.fn("PacDesktop.issueSpaceGrant")(function* (
      computerId: string,
      challenge: string,
    ) {
      return yield* attempt(() => account.api.issueSpaceGrant(computerId, challenge));
    }),
    computerStatus: Effect.fn("PacDesktop.computerStatus")(function* (computerId: string) {
      return yield* attempt(() => account.api.computerStatus(computerId));
    }),
    computerPower: Effect.fn("PacDesktop.computerPower")(function* (
      computerId: string,
      action: PacComputerPowerAction,
      operationId?: string,
    ) {
      return yield* recoveryAttempt(() =>
        account.api.computerPower(computerId, action, operationId),
      );
    }),
    recoverComputer: Effect.fn("PacDesktop.recoverComputer")(function* (
      computerId: string,
      action: PacSoftAction,
      operationId: string,
    ) {
      return yield* recoveryAttempt(() =>
        account.api.recoverComputer(computerId, action, operationId),
      );
    }),
    computerRootCredentials: Effect.fn("PacDesktop.computerRootCredentials")(function* (
      computerId: string,
    ) {
      return yield* attempt(() => account.api.computerCredentials(computerId));
    }),
    openComputerTerminal: Effect.fn("PacDesktop.openComputerTerminal")(function* (
      computerId: string,
      mode: PacTerminalMode,
    ) {
      return yield* attempt(() => launchTerminal(computerId, mode));
    }),
    editorSsh,
    heldRouteArgs: Effect.fn("PacDesktop.heldRouteArgs")(function* (computerId: string) {
      return yield* Effect.sync(() => {
        const route = routes.current(computerId);
        return route === null ? null : routeSshArgs(route);
      });
    }),
    // Resolved for every ssh spawn; a span each would only add noise.
    sshTargetArgs: Effect.fnUntraced(function* (
      target: DesktopSshEnvironmentTarget,
      purpose: SshInvocationPurpose,
      lifecycle?: SshTunnelLifecycle,
    ) {
      if (!PAC_PRODUCT) return [];
      // Only purchased computers, only over the route this App holds (04 · 4.11).
      if (computerIdFromAlias(target.alias) === null) {
        return yield* new SshCommandError({
          message: m(msg("Only computers from the PAC account can be connected.")),
          command: ["ssh"],
          exitCode: null,
          stderr: "",
        });
      }
      return yield* Effect.tryPromise({
        try: () => routes.sshArgs(target.alias, purpose, lifecycle),
        catch: (cause) => {
          account.handleFailure(cause);
          return new SshCommandError({
            message: describe(cause),
            ...(purpose === "tunnel" && routes.preserveSessionOnFailure(target.alias, cause)
              ? { preserveExistingTunnel: true }
              : {}),
            command: ["ssh"],
            exitCode: null,
            stderr: "",
          });
        },
      });
    }),
    assistance: Effect.fn("PacDesktop.assistance")(function* (input, owner) {
      return yield* attempt(() => assistance.request(input, owner));
    }),
    assistanceSettings: Effect.fn("PacDesktop.assistanceSettings")(function* (input, trusted) {
      return yield* attempt(() => assistance.settings(input, trusted));
    }),
    assistanceFavorites: Effect.fn("PacDesktop.assistanceFavorites")(function* (input, trusted) {
      return yield* attempt(() => assistance.favorites(input, trusted));
    }),
    canStartRemoteMicrophone: Effect.fn("PacDesktop.canStartRemoteMicrophone")((senderId, frame) =>
      Effect.sync(() => microphone.canStart(senderId, frame)),
    ),
    remoteDownload: Effect.fn("PacDesktop.remoteDownload")(function* (input, owner) {
      return yield* Effect.promise(() => downloads.request(input, owner));
    }),
    wakeDevice: Effect.fn("PacDesktop.wakeDevice")(function* (deviceId, mac, trusted) {
      return yield* Effect.promise(() => wakeDevice(deviceId, mac, trusted));
    }),
    wakeHelper: Effect.fn("PacDesktop.wakeHelper")(function* (deviceId, action, mac, trusted) {
      const session = account.session;
      return yield* Effect.promise(() =>
        deviceNode.wakeHelper(
          deviceId,
          action,
          mac,
          () => trusted() && session.status === "signed-in" && account.session === session,
        ),
      );
    }),
    prepareRemoteScreen: Effect.fn("PacDesktop.prepareRemoteScreen")(function* (
      computerId,
      deviceId,
      route?: PacScreenRoute,
    ) {
      if (screenDirectAllowed(computerId))
        yield* Effect.promise(() => deviceNode.prepareScreen(deviceId, route));
    }),
    remoteScreenLocalAddress: Effect.fn("PacDesktop.remoteScreenLocalAddress")(function* (
      computerId: string,
    ) {
      return yield* Effect.sync(() => {
        const view = deviceNode.view;
        if (!screenDirectAllowed(computerId)) return null;
        return view.state === "connected" && view.address !== null && NodeNet.isIPv4(view.address)
          ? view.address
          : null;
      });
    }),
    remoteScreenDeviceAddress: Effect.fn("PacDesktop.remoteScreenDeviceAddress")(function* (
      hostname: string,
    ) {
      return yield* Effect.sync(() => {
        const view = deviceNode.view;
        if (view.state !== "connected") return null;
        const wanted = hostname.toLowerCase();
        const device = view.devices.find((entry) => entry.hostname.toLowerCase() === wanted);
        return device?.online === true && device.address !== null && NodeNet.isIPv4(device.address)
          ? device.address
          : null;
      });
    }),
    openRemoteScreenDirect: Effect.fn("PacDesktop.openRemoteScreenDirect")(function* (
      senderId: number,
      input: unknown,
    ) {
      return yield* attempt(async () => {
        const direct = parseDirectInput(input);
        if (!screenDirectAllowed(direct.computerId))
          throw new Error("Direct screen unavailable under the current policy.");
        await directSessions.open(senderId, direct);
      });
    }),
    openRemoteScreenWindow: Effect.fn("PacDesktop.openRemoteScreenWindow")(function* (
      input: unknown,
    ) {
      return yield* attempt(() => remoteWindows.open(parseRemoteWindowInput(input)));
    }),
    openAppWindow: Effect.fn("PacDesktop.openAppWindow")(function* (input: unknown) {
      return yield* attempt(() => appWindows.open(parseAppWindowInput(input)));
    }),
    listAppWindows: Effect.sync(() => appWindows.list()),
    takeAppWindowDockBacks: Effect.sync(() => appWindows.takeDockBacks()),
    dockBackAppWindow: Effect.fn("PacDesktop.dockBackAppWindow")(function* (input: unknown) {
      return yield* Effect.try({
        try: () => appWindows.dockBack(parseAppWindowTarget(input)),
        catch: (cause) => new PacDesktopError({ message: describe(cause) }),
      });
    }),
    closeAppWindow: Effect.fn("PacDesktop.closeAppWindow")(function* (input: unknown) {
      return yield* Effect.try({
        try: () => appWindows.close(parseAppWindowTarget(input)),
        catch: (cause) => new PacDesktopError({ message: describe(cause) }),
      });
    }),
    remoteScreenSessions: Effect.promise(async () => {
      // Unknown counts as one: no install while this device may be being controlled.
      const incoming = (await deviceNode.incomingScreenShares().catch(() => null)) ?? 1;
      return remoteWindows.count + directSessions.count + incoming;
    }),
    bootOnline: Effect.promise(() => bootOnline.status()),
    setBootOnline: Effect.fn("PacDesktop.setBootOnline")(function* (enabled: boolean) {
      return yield* attempt(() => bootOnline.set(enabled, (change) => deviceNode.handOver(change)));
    }),
  });
});

export const layer = Layer.effect(PacDesktop, make);
