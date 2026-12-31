/**
 * IPC behind `window.desktopBridge.pac`. Changing the connection mode or the permission
 * ceiling is saved in the control plane. Network policy travels out of band.
 */
import {
  PAC_INSTALL_REASON,
  PacAccountComputerSchema,
  PacAccountDetailsSchema,
  PacBootOnlineSchema,
  PacCloudControlActivityListSchema,
  PacComputerSchema,
  PacComputerCredentialsSchema,
  PacComputerPowerInputSchema,
  PacVpsRequestSchema,
  PacSoftRecoveryInputSchema,
  PacSoftRecoverySchema,
  PacComputerSnapshotsSchema,
  PacComputerStatusSchema,
  PacDiagnoseComputerInputSchema,
  PacCheckComputerInputSchema,
  PacComputerChecksSchema,
  PacOpenTerminalInputSchema,
  PacEditorRequestSchema,
  PacDeviceInstallSchema,
  PacDevicePairingSchema,
  PacApiBalanceSchema,
  PacInvoicesSchema,
  PacOpenAppWindowSchema,
  PacAppViewCommandSchema,
  PacProfileSchema,
  PacProfileInputSchema,
  PacGitHubTasksSchema,
  PacGitHubTaskQuerySchema,
  PacNodeLogSchema,
  PacRenameComputerInputSchema,
  PacSetRuntimeChannelInputSchema,
  PacSetComputerLinkInputSchema,
  PacSetSnapshotScheduleInputSchema,
  PacSnapshotActionInputSchema,
  PacSnapshotScheduleSchema,
  PacRouteInfoSchema,
  PacScreenPermissionSchema,
  PacSetConnectionModeInputSchema,
  PacSetDirectOnlyInputSchema,
  PacSetMaxRuntimeModeInputSchema,
  PacSnapshotSchema,
} from "@t3tools/pac-bridge";
import {
  PAC_SCREEN_ROUTES,
  PAC_SCREEN_STARTUP_STAGES,
  PAC_WAKE_RESULTS,
} from "@t3tools/pac-contracts";
import { captureAppDesktopFrame } from "./appDesktopFrame.ts";
import { botReload } from "./botReload.ts";
import { createBossKey } from "./bossKey.ts";
import { clipboardHasFiles } from "./clipboardFiles.ts";
import { updateAppView } from "./liveAppViews.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import { BrowserWindow, globalShortcut, webContents } from "electron";
import { autoUpdater } from "electron-updater";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { createCliToolsService } from "@t3tools/pac-cli-tools";
import { runSshCommand, SshTargetArgs } from "@t3tools/ssh/command";
import { githubTasks } from "./githubTasks.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

import * as DesktopCustomFrontend from "../app/DesktopCustomFrontend.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../app/DesktopLifecycle.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";

import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as DesktopSshEnvironment from "../ssh/DesktopSshEnvironment.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import { assistanceWindow } from "./assistanceWindow.ts";
import { pacClientLocked } from "./clientLockState.ts";
import * as Channels from "./ipcChannels.ts";
import { installNotch } from "./notch/installNotch.ts";
import * as PacDesktop from "./PacDesktop.ts";
import { cancelOAuthLoopback, catchOAuthLoopback } from "./oauthLoopback.ts";
import { PAC_PRODUCT } from "./product.ts";
import { setPacRemoteKeyboardCapture } from "./remoteKeyboardCapture.ts";
import {
  isAppPage,
  isPacRemoteDownloadSender,
  isPacRemoteControlSender,
  setPacSessionTab,
  setRemoteCompactWindow,
  nextRemoteContents,
  remoteWindowStartup,
} from "./remoteWindows.ts";
import { reservePacAppRestart } from "./restartApp.ts";
import { pacRestartGuard } from "./restartGuard.ts";

const HEARTBEAT_COMMAND = ["sudo", "-n", "systemctl", "start", "--no-block", "pac-agent.service"];

// Only runtime settings use this hint. Network changes cannot depend on the old path.
const requestHeartbeat = Effect.fn("desktop.pac.requestHeartbeat")(function* (computerId: string) {
  const pac = yield* PacDesktop.PacDesktop;
  const args = yield* pac.heldRouteArgs(computerId);
  if (args === null) return;
  yield* runSshCommand(PacDesktop.sshTargetFor(computerId), {
    remoteCommandArgs: HEARTBEAT_COMMAND,
    timeoutMs: 20_000,
  }).pipe(
    Effect.provideService(SshTargetArgs, () => Effect.succeed(args)),
    Effect.ignore,
  );
});

const appDesktopFrame = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_APP_DESKTOP_FRAME_CHANNEL,
  payload: Schema.Struct({ x: Schema.Int, y: Schema.Int, width: Schema.Int, height: Schema.Int }),
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.appDesktopFrame")(function* (bounds, event) {
    const page = event && webContents.fromId(event.sender.id);
    if (
      !page ||
      page.isDestroyed() ||
      page.mainFrame !== event?.senderFrame ||
      bounds.x < 0 ||
      bounds.y < 0 ||
      bounds.width < 1 ||
      bounds.height < 1
    )
      return null;
    const zoom = page.getZoomFactor();
    const rect = {
      x: Math.round(bounds.x * zoom),
      y: Math.round(bounds.y * zoom),
      width: Math.round(bounds.width * zoom),
      height: Math.round(bounds.height * zoom),
    };
    return yield* Effect.promise(() => captureAppDesktopFrame(page, rect).catch(() => null));
  }),
});

const localWallpaper = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_LOCAL_WALLPAPER_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.localWallpaper")(
    function* () {
      if ((yield* HostProcess.Platform) !== "darwin") return null;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const file = yield* spawner.string(
        ChildProcess.make(
          "/usr/bin/osascript",
          [
            "-l",
            "JavaScript",
            "-e",
            "ObjC.import('AppKit'); ObjC.unwrap($.NSWorkspace.sharedWorkspace.desktopImageURLForScreen($.NSScreen.mainScreen).path)",
          ],
          { stdin: "ignore", stderr: "ignore" },
        ),
      );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "pac-wallpaper-" });
      const output = path.join(directory, "preview.jpg");
      // Resample the wallpaper itself. Finder thumbnails may be framed or cropped.
      yield* spawner.string(
        ChildProcess.make(
          "/usr/bin/sips",
          ["-s", "format", "jpeg", "-Z", "640", file.trim(), "--out", output],
          { stdin: "ignore", stderr: "ignore" },
        ),
      );
      return "data:image/jpeg;base64," + Buffer.from(yield* fs.readFile(output)).toString("base64");
    },
    Effect.scoped,
    Effect.timeout("4 seconds"),
    Effect.orElseSucceed(() => null),
  ),
});

const pickLocalFolder = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_PICK_LOCAL_FOLDER_CHANNEL,
  payload: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.pickLocalFolder")(function* (initialPath) {
    const dialog = yield* ElectronDialog.ElectronDialog;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const defaultPath = environment.resolvePickFolderDefaultPath(
      initialPath === null ? undefined : { initialPath },
    );
    const selectedPath = yield* dialog.pickFolder({
      owner: yield* electronWindow.focusedMainOrFirst,
      defaultPath,
    });
    return Option.getOrNull(selectedPath);
  }),
});

const getSnapshot = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_GET_SNAPSHOT_CHANNEL,
  payload: Schema.Void,
  result: PacSnapshotSchema,
  handler: Effect.fn("desktop.ipc.pac.getSnapshot")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).snapshot;
  }),
});

const reloadBot = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_BOT_RELOAD_CHANNEL,
  payload: Schema.Struct({
    action: Schema.Literals(["watch", "take"]),
    origin: Schema.String,
    binding: Schema.String,
  }),
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.reloadBot")(function* (input, event) {
    const page = event && webContents.fromId(event.sender.id);
    const { liveForward } = yield* DesktopSshEnvironment.DesktopSshEnvironment;
    if (!page || page.isDestroyed() || page.mainFrame !== event?.senderFrame || !liveForward)
      return null;
    return yield* botReload(page, input, liveForward);
  }),
});

const signIn = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SIGN_IN_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.signIn")(function* () {
    yield* (yield* PacDesktop.PacDesktop).signIn;
  }),
});

const copySignInLink = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_COPY_SIGN_IN_LINK_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.copySignInLink")(function* () {
    yield* (yield* PacDesktop.PacDesktop).copySignInLink;
  }),
});

const submitSignInCode = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SUBMIT_SIGN_IN_CODE_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.submitSignInCode")(function* (code) {
    yield* (yield* PacDesktop.PacDesktop).submitSignInCode(code);
  }),
});

const signOut = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SIGN_OUT_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.signOut")(function* () {
    const sshEnvironment = yield* DesktopSshEnvironment.DesktopSshEnvironment;
    // Tunnels first: their ssh still needs the keys that signing out deletes.
    yield* sshEnvironment.closeAllTunnels;
    yield* (yield* PacDesktop.PacDesktop).signOut;
  }),
});

const takeComputerLink = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_TAKE_COMPUTER_LINK_CHANNEL,
  payload: Schema.Number,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.takeComputerLink")(function* (request) {
    return yield* (yield* PacDesktop.PacDesktop).takeComputerLink(request);
  }),
});

const refreshComputers = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REFRESH_COMPUTERS_CHANNEL,
  payload: Schema.Void,
  result: PacSnapshotSchema,
  handler: Effect.fn("desktop.ipc.pac.refreshComputers")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).refreshComputers;
  }),
});

const retryDeviceNode = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_RETRY_DEVICE_NODE_CHANNEL,
  payload: Schema.Void,
  result: PacSnapshotSchema,
  handler: Effect.fn("desktop.ipc.pac.retryDeviceNode")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).retryDeviceNode;
  }),
});

const acknowledgeDirect = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_ACKNOWLEDGE_DIRECT_CHANNEL,
  payload: Schema.Struct({ computerId: Schema.String, explicit: Schema.Boolean }),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.acknowledgeDirect")(function* ({ computerId, explicit }) {
    yield* (yield* PacDesktop.PacDesktop).acknowledgeDirect(computerId, explicit);
  }),
});

const connect = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_CONNECT_CHANNEL,
  payload: Schema.String,
  result: PacComputerSchema,
  handler: Effect.fn("desktop.ipc.pac.connect")(function* (computerId) {
    return yield* (yield* PacDesktop.PacDesktop).connect(computerId);
  }),
});

const disconnect = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_DISCONNECT_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.disconnect")(function* (computerId) {
    yield* (yield* PacDesktop.PacDesktop).disconnect(computerId);
  }),
});

const getSshRecoveryMs = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SSH_RECOVERY_CHANNEL,
  payload: Schema.String,
  result: Schema.Number,
  handler: Effect.fn("desktop.ipc.pac.getSshRecoveryMs")(function* (base) {
    return yield* (yield* PacDesktop.PacDesktop).sshRecoveryMs(base);
  }),
});

const getRouteInfo = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_ROUTE_INFO_CHANNEL,
  payload: Schema.Union([Schema.String, Schema.Struct({ computerId: Schema.String })]),
  result: PacRouteInfoSchema,
  handler: Effect.fn("desktop.ipc.pac.getRouteInfo")(function* (input) {
    return yield* (yield* PacDesktop.PacDesktop).routeInfo(
      typeof input === "string" ? input : input.computerId,
      typeof input !== "string",
    );
  }),
});

const pairDevice = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_PAIR_DEVICE_CHANNEL,
  payload: Schema.String,
  result: PacDevicePairingSchema,
  handler: Effect.fn("desktop.ipc.pac.pairDevice")(function* (hostname: string) {
    return yield* (yield* PacDesktop.PacDesktop).pairDevice(hostname);
  }),
});

const removeAccountDevice = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOVE_ACCOUNT_DEVICE_CHANNEL,
  payload: Schema.String,
  result: PacSnapshotSchema,
  handler: Effect.fn("desktop.ipc.pac.removeAccountDevice")(function* (nodeId: string) {
    return yield* (yield* PacDesktop.PacDesktop).removeAccountDevice(nodeId);
  }),
});

const setCloudControl = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_CLOUD_CONTROL_CHANNEL,
  payload: Schema.Boolean,
  result: PacSnapshotSchema,
  handler: Effect.fn("desktop.ipc.pac.setCloudControl")(function* (enabled) {
    return yield* (yield* PacDesktop.PacDesktop).setCloudControl(enabled);
  }),
});
const setGatewayControl = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_GATEWAY_CONTROL_CHANNEL,
  payload: Schema.Boolean,
  result: PacSnapshotSchema,
  handler: Effect.fn("desktop.ipc.pac.setGatewayControl")(function* (enabled) {
    return yield* (yield* PacDesktop.PacDesktop).setGatewayControl(enabled);
  }),
});

const createDeviceInstall = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_CREATE_DEVICE_INSTALL_CHANNEL,
  payload: Schema.Void,
  result: PacDeviceInstallSchema,
  handler: Effect.fn("desktop.ipc.pac.createDeviceInstall")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).createDeviceInstall;
  }),
});

const getCloudControlActivity = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_CLOUD_CONTROL_ACTIVITY_CHANNEL,
  payload: Schema.Void,
  result: PacCloudControlActivityListSchema,
  handler: Effect.fn("desktop.ipc.pac.getCloudControlActivity")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).cloudControlActivity;
  }),
});

const listGitHubTasks = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_GITHUB_TASKS_CHANNEL,
  payload: PacGitHubTaskQuerySchema,
  result: Schema.NullOr(PacGitHubTasksSchema),
  handler: (repository) => githubTasks(repository).pipe(Effect.orElseSucceed(() => null)),
});

const getDeviceConnectionLog = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_DEVICE_CONNECTION_LOG_CHANNEL,
  payload: Schema.Void,
  result: PacNodeLogSchema,
  handler: Effect.fn("desktop.ipc.pac.getDeviceConnectionLog")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).deviceConnectionLog;
  }),
});

const setScreenControl = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_SCREEN_CONTROL_CHANNEL,
  payload: Schema.Boolean,
  result: PacSnapshotSchema,
  handler: Effect.fn("desktop.ipc.pac.setScreenControl")(function* (enabled) {
    return yield* (yield* PacDesktop.PacDesktop).setScreenControl(enabled);
  }),
});

const refreshScreenControl = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REFRESH_SCREEN_CONTROL_CHANNEL,
  payload: Schema.Void,
  result: PacSnapshotSchema,
  handler: Effect.fn("desktop.ipc.pac.refreshScreenControl")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).refreshScreenControl;
  }),
});

const requestScreenPermission = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REQUEST_SCREEN_PERMISSION_CHANNEL,
  payload: PacScreenPermissionSchema,
  result: PacSnapshotSchema,
  handler: Effect.fn("desktop.ipc.pac.requestScreenPermission")(function* (permission) {
    return yield* (yield* PacDesktop.PacDesktop).requestScreenPermission(permission);
  }),
});

const getConnectionStatus = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_CONNECTION_STATUS_CHANNEL,
  payload: Schema.String,
  result: PacComputerSchema,
  handler: Effect.fn("desktop.ipc.pac.getConnectionStatus")(function* (computerId) {
    return yield* (yield* PacDesktop.PacDesktop).connectionStatus(computerId);
  }),
});

const setConnectionMode = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_CONNECTION_MODE_CHANNEL,
  payload: PacSetConnectionModeInputSchema,
  result: PacComputerSchema,
  handler: Effect.fn("desktop.ipc.pac.setConnectionMode")(function* ({ computerId, mode }) {
    const pac = yield* PacDesktop.PacDesktop;
    return yield* pac.setConnectionMode(computerId, mode);
  }),
});

const setDirectOnly = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_DIRECT_ONLY_CHANNEL,
  payload: PacSetDirectOnlyInputSchema,
  result: PacComputerSchema,
  handler: Effect.fn("desktop.ipc.pac.setDirectOnly")(function* ({ computerId, enabled }) {
    return yield* (yield* PacDesktop.PacDesktop).setDirectOnly(computerId, enabled);
  }),
});

const setMaxRuntimeMode = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_MAX_RUNTIME_MODE_CHANNEL,
  payload: PacSetMaxRuntimeModeInputSchema,
  result: PacComputerSchema,
  handler: Effect.fn("desktop.ipc.pac.setMaxRuntimeMode")(function* ({
    computerId,
    maxRuntimeMode,
  }) {
    const computer = yield* (yield* PacDesktop.PacDesktop).setMaxRuntimeMode(
      computerId,
      maxRuntimeMode,
    );
    yield* requestHeartbeat(computerId);
    return computer;
  }),
});

const markOnboardingComplete = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_ONBOARDING_COMPLETE_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.markOnboardingComplete")(function* (email) {
    return yield* (yield* PacDesktop.PacDesktop).markOnboardingComplete(email);
  }),
});

const decodeProfile = Schema.decodeUnknownEffect(PacProfileSchema);
const profile = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_PROFILE_CHANNEL,
  payload: PacProfileInputSchema,
  result: PacProfileSchema,
  handler: Effect.fn("desktop.ipc.pac.profile")(function* (input) {
    const data = yield* (yield* PacDesktop.PacDesktop).profile(input);
    return yield* decodeProfile(data);
  }),
});

const getAccountDetails = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_ACCOUNT_DETAILS_CHANNEL,
  payload: Schema.Void,
  result: PacAccountDetailsSchema,
  handler: Effect.fn("desktop.ipc.pac.getAccountDetails")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).accountDetails;
  }),
});

const getApiUsage = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_API_USAGE_CHANNEL,
  payload: Schema.Literals([1, 7, 30]),
  result: Schema.Unknown,
  handler: Effect.fn("desktop.ipc.pac.getApiUsage")(function* (days) {
    return yield* (yield* PacDesktop.PacDesktop).apiUsage(days);
  }),
});

const getApiBalance = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_API_BALANCE_CHANNEL,
  payload: Schema.Void,
  result: PacApiBalanceSchema,
  handler: Effect.fn("desktop.ipc.pac.getApiBalance")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).apiBalance;
  }),
});

const routerModels = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_ROUTER_MODELS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Unknown,
  handler: Effect.fn("desktop.ipc.pac.routerModels")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).routerModels;
  }),
});

const apiCheckout = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_API_CHECKOUT_CHANNEL,
  payload: Schema.UndefinedOr(Schema.String),
  result: Schema.String,
  handler: Effect.fn("desktop.ipc.pac.apiCheckout")(function* (locale) {
    return yield* (yield* PacDesktop.PacDesktop).apiCheckout(locale);
  }),
});

const getInvoices = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_INVOICES_CHANNEL,
  payload: Schema.Void,
  result: PacInvoicesSchema,
  handler: Effect.fn("desktop.ipc.pac.getInvoices")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).invoices;
  }),
});

const renameComputer = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_RENAME_COMPUTER_CHANNEL,
  payload: PacRenameComputerInputSchema,
  result: PacAccountComputerSchema,
  handler: Effect.fn("desktop.ipc.pac.renameComputer")(function* ({ computerId, label }) {
    return yield* (yield* PacDesktop.PacDesktop).renameComputer(computerId, label);
  }),
});

const setRuntimeChannel = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_RUNTIME_CHANNEL_CHANNEL,
  payload: PacSetRuntimeChannelInputSchema,
  result: PacAccountComputerSchema,
  handler: Effect.fn("desktop.ipc.pac.setRuntimeChannel")(function* ({ computerId, channel }) {
    return yield* (yield* PacDesktop.PacDesktop).setRuntimeChannel(computerId, channel);
  }),
});

const setComputerLink = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_COMPUTER_LINK_CHANNEL,
  payload: PacSetComputerLinkInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.setComputerLink")(function* (input) {
    yield* (yield* PacDesktop.PacDesktop).setComputerLink(
      input.sourceId,
      input.targetId,
      input.linked,
    );
  }),
});

const getComputerSnapshots = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_COMPUTER_SNAPSHOTS_CHANNEL,
  payload: Schema.String,
  result: PacComputerSnapshotsSchema,
  handler: Effect.fn("desktop.ipc.pac.getComputerSnapshots")(function* (computerId) {
    return yield* (yield* PacDesktop.PacDesktop).computerSnapshots(computerId);
  }),
});

const snapshotAction = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SNAPSHOT_ACTION_CHANNEL,
  payload: PacSnapshotActionInputSchema,
  result: PacComputerSnapshotsSchema,
  handler: Effect.fn("desktop.ipc.pac.snapshotAction")(function* ({
    computerId,
    action,
    snapshotId,
  }) {
    return yield* (yield* PacDesktop.PacDesktop).snapshotAction(computerId, action, snapshotId);
  }),
});

const setSnapshotSchedule = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_SNAPSHOT_SCHEDULE_CHANNEL,
  payload: PacSetSnapshotScheduleInputSchema,
  result: PacSnapshotScheduleSchema,
  handler: Effect.fn("desktop.ipc.pac.setSnapshotSchedule")(function* ({
    computerId,
    schedule,
    minuteUtc,
  }) {
    return yield* (yield* PacDesktop.PacDesktop).setSnapshotSchedule(
      computerId,
      schedule,
      minuteUtc,
    );
  }),
});

const vpsRequest = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_VPS_REQUEST_CHANNEL,
  payload: PacVpsRequestSchema,
  result: Schema.Unknown,
  handler: Effect.fn("desktop.ipc.pac.vpsRequest")(function* (input, event) {
    const caller = yield* currentMainDocument(event, Channels.PAC_VPS_REQUEST_CHANNEL);
    const result = yield* (yield* PacDesktop.PacDesktop).vpsRequest(input);
    if (!caller.trusted())
      return yield* new DesktopIpc.DesktopIpcUntrustedSenderError({
        channel: Channels.PAC_VPS_REQUEST_CHANNEL,
      });
    return result;
  }),
});

const issueSpaceGrant = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SPACE_GRANT_CHANNEL,
  payload: Schema.Struct({ computerId: Schema.String, challenge: Schema.String }),
  result: Schema.String,
  handler: Effect.fn("desktop.ipc.pac.issueSpaceGrant")(function* (input, event) {
    const caller = yield* currentMainDocument(event, Channels.PAC_SPACE_GRANT_CHANNEL);
    const service = yield* PacDesktop.PacDesktop;
    const grant = yield* service.issueSpaceGrant(input.computerId, input.challenge);
    if (!caller.trusted())
      return yield* new DesktopIpc.DesktopIpcUntrustedSenderError({
        channel: Channels.PAC_SPACE_GRANT_CHANNEL,
      });
    return grant;
  }),
});

const getComputerStatus = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_COMPUTER_STATUS_CHANNEL,
  payload: Schema.String,
  result: PacComputerStatusSchema,
  handler: Effect.fn("desktop.ipc.pac.getComputerStatus")(function* (computerId) {
    return yield* (yield* PacDesktop.PacDesktop).computerStatus(computerId);
  }),
});

const computerPower = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_COMPUTER_POWER_CHANNEL,
  payload: PacComputerPowerInputSchema,
  result: PacComputerStatusSchema,
  handler: Effect.fn("desktop.ipc.pac.computerPower")(function* ({
    computerId,
    action,
    operationId,
  }) {
    return yield* (yield* PacDesktop.PacDesktop).computerPower(computerId, action, operationId);
  }),
});

const recoverComputer = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_RECOVER_COMPUTER_CHANNEL,
  payload: PacSoftRecoveryInputSchema,
  result: PacSoftRecoverySchema,
  handler: Effect.fn("desktop.ipc.pac.recoverComputer")(function* ({
    computerId,
    action,
    operationId,
  }) {
    return yield* (yield* PacDesktop.PacDesktop).recoverComputer(computerId, action, operationId);
  }),
});

const getComputerRootCredentials = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_COMPUTER_CREDENTIALS_CHANNEL,
  payload: Schema.String,
  result: PacComputerCredentialsSchema,
  handler: Effect.fn("desktop.ipc.pac.getComputerRootCredentials")(function* (computerId) {
    return yield* (yield* PacDesktop.PacDesktop).computerRootCredentials(computerId);
  }),
});

const openComputerTerminal = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_OPEN_TERMINAL_CHANNEL,
  payload: PacOpenTerminalInputSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.openComputerTerminal")(function* ({ computerId, mode }) {
    return yield* (yield* PacDesktop.PacDesktop).openComputerTerminal(computerId, mode);
  }),
});

const editorSsh = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_EDITOR_SSH_CHANNEL,
  payload: PacEditorRequestSchema,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.pac.editorSsh")(function* (request, event) {
    if (!PAC_PRODUCT || !event) return false;
    const page = webContents.fromId(event.sender.id);
    const owner = page && BrowserWindow.fromWebContents(page);
    if (!owner) return false;
    const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
    const appUrl = getDesktopUrl((yield* DesktopEnvironment.DesktopEnvironment).isDevelopment);
    const document = assistanceWindow(
      owner,
      event,
      appUrl,
      () => !frontend.current() && !pacClientLocked(),
    );
    if (!document) return false;
    const dialog = yield* ElectronDialog.ElectronDialog;
    return yield* (yield* PacDesktop.PacDesktop).editorSsh(request, {
      trusted: document.trusted,
      show: (options) =>
        dialog.showMessageBox(options, owner).pipe(
          Effect.map(({ response }) => response),
          Effect.orElseSucceed(() => 0),
        ),
    });
  }),
});

const checkComputer = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_CHECK_COMPUTER_CHANNEL,
  payload: PacCheckComputerInputSchema,
  result: PacComputerChecksSchema,
  handler: Effect.fn("desktop.ipc.pac.checkComputer")(function* (computerId) {
    return yield* (yield* PacDesktop.PacDesktop).checkComputer(computerId);
  }),
});

const diagnoseComputer = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_DIAGNOSE_COMPUTER_CHANNEL,
  payload: PacDiagnoseComputerInputSchema,
  result: Schema.String,
  handler: Effect.fn("desktop.ipc.pac.diagnoseComputer")(function* ({ computerId, report }) {
    return yield* (yield* PacDesktop.PacDesktop).diagnoseComputer(computerId, report);
  }),
});

const catchOAuthRedirect = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_CATCH_OAUTH_REDIRECT_CHANNEL,
  payload: Schema.Struct({ redirectUri: Schema.String }),
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.catchOAuthRedirect")(function* ({ redirectUri }) {
    return yield* Effect.promise(() =>
      catchOAuthLoopback(redirectUri).catch((error: unknown) => {
        throw error instanceof Error ? error : new Error(String(error));
      }),
    );
  }),
});

const cancelOAuthRedirect = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_CANCEL_OAUTH_REDIRECT_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: () => Effect.sync(cancelOAuthLoopback),
});

const lockClient = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_LOCK_CLIENT_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.pac.lockClient")(function* (_input, event) {
    const owner = yield* (yield* ElectronWindow.ElectronWindow).main;
    const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
    const applicationUrl = getDesktopUrl(
      (yield* DesktopEnvironment.DesktopEnvironment).isDevelopment,
    );
    if (
      !PAC_PRODUCT ||
      Option.isNone(owner) ||
      pacClientLocked() ||
      !assistanceWindow(
        owner.value,
        event,
        applicationUrl,
        () => !frontend.current() && owner.value.isFocused() && owner.value.isVisible(),
      )
    ) {
      return false;
    }
    return yield* (yield* PacDesktop.PacDesktop).lockClient;
  }),
});

const currentMainDocument = Effect.fn("desktop.ipc.pac.currentMainDocument")(function* (
  event: DesktopIpc.DesktopIpcInvokeEvent | undefined,
  channel: string,
) {
  const windows = yield* ElectronWindow.ElectronWindow;
  const owner = yield* windows.main;
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
  const appUrl = getDesktopUrl((yield* DesktopEnvironment.DesktopEnvironment).isDevelopment);
  const caller =
    PAC_PRODUCT &&
    Option.isSome(owner) &&
    (channel === Channels.PAC_ASSISTANCE_CHANNEL ||
      channel === Channels.PAC_VPS_REQUEST_CHANNEL ||
      owner.value.isFocused())
      ? assistanceWindow(owner.value, event, appUrl, () => {
          const current = runSync(windows.main);
          return (
            !pacClientLocked() &&
            Option.isSome(current) &&
            current.value === owner.value &&
            !frontend.current()
          );
        })
      : null;
  if (!caller) return yield* new DesktopIpc.DesktopIpcUntrustedSenderError({ channel });
  return caller;
});

const assistance = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_ASSISTANCE_CHANNEL,
  // Validate inside the broker. Schema failures must never echo an SDP or handle into diagnostics.
  payload: Schema.Unknown,
  result: Schema.Unknown,
  handler: Effect.fn("desktop.ipc.pac.assistance")(function* (input, event) {
    const caller = yield* currentMainDocument(event, Channels.PAC_ASSISTANCE_CHANNEL);
    return yield* (yield* PacDesktop.PacDesktop).assistance(input, caller);
  }),
});

const assistanceSettings = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_ASSISTANCE_SETTINGS_CHANNEL,
  payload: Schema.Unknown,
  result: Schema.Unknown,
  handler: Effect.fn("desktop.ipc.pac.assistanceSettings")(function* (input, event) {
    const caller = yield* currentMainDocument(event, Channels.PAC_ASSISTANCE_SETTINGS_CHANNEL);
    return yield* (yield* PacDesktop.PacDesktop).assistanceSettings(input, caller.trusted);
  }),
});

const assistanceFavorites = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_ASSISTANCE_FAVORITES_CHANNEL,
  payload: Schema.Unknown,
  result: Schema.Unknown,
  handler: Effect.fn("desktop.ipc.pac.assistanceFavorites")(function* (input, event) {
    const caller = yield* currentMainDocument(event, Channels.PAC_ASSISTANCE_FAVORITES_CHANNEL);
    return yield* (yield* PacDesktop.PacDesktop).assistanceFavorites(input, caller.trusted);
  }),
});

const wakeHelper = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_WAKE_HELPER_CHANNEL,
  payload: Schema.Struct({
    deviceId: Schema.String.check(Schema.isMaxLength(28)),
    action: Schema.Literals(["read", "allow", "forget"]),
    mac: Schema.optional(Schema.String.check(Schema.isMaxLength(24))),
  }),
  result: Schema.Unknown,
  handler: Effect.fn("desktop.ipc.pac.wakeHelper")(function* ({ deviceId, action, mac }, event) {
    const caller = yield* currentMainDocument(event, Channels.PAC_WAKE_HELPER_CHANNEL);
    return yield* (yield* PacDesktop.PacDesktop).wakeHelper(deviceId, action, mac, caller.trusted);
  }),
});

const wakeDevice = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_WAKE_DEVICE_CHANNEL,
  payload: Schema.Struct({
    deviceId: Schema.String.check(Schema.isMaxLength(28)),
    mac: Schema.String.check(Schema.isMaxLength(24)),
  }),
  result: Schema.Literals(PAC_WAKE_RESULTS),
  handler: Effect.fn("desktop.ipc.pac.wakeDevice")(function* ({ deviceId, mac }, event) {
    const owner = yield* (yield* ElectronWindow.ElectronWindow).main;
    const appUrl = getDesktopUrl((yield* DesktopEnvironment.DesktopEnvironment).isDevelopment);
    const trusted = () =>
      !pacClientLocked() &&
      Option.isSome(owner) &&
      !owner.value.isDestroyed() &&
      !owner.value.webContents.isDestroyed() &&
      owner.value.webContents.id === event?.sender.id &&
      owner.value.webContents.mainFrame === event.senderFrame &&
      isAppPage(appUrl, owner.value.webContents.getURL());
    if (!trusted()) {
      return yield* new DesktopIpc.DesktopIpcUntrustedSenderError({
        channel: Channels.PAC_WAKE_DEVICE_CHANNEL,
      });
    }
    return yield* (yield* PacDesktop.PacDesktop).wakeDevice(deviceId, mac, trusted);
  }),
});

const remoteMicrophoneCheck = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_MICROPHONE_CHECK_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.pac.remoteMicrophoneCheck")(function* (_, event) {
    if (!PAC_PRODUCT || !event || (yield* DesktopCustomFrontend.DesktopCustomFrontend).current())
      return false;
    return yield* (yield* PacDesktop.PacDesktop).canStartRemoteMicrophone(
      event.sender.id,
      event.senderFrame,
    );
  }),
});

const remoteDownload = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_DOWNLOAD_CHANNEL,
  // The broker validates the discriminated payload without logging file names or binary data.
  payload: Schema.Unknown,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.remoteDownload")(function* (input, event) {
    if (!PAC_PRODUCT || !event || pacClientLocked()) return null;
    const page = webContents.fromId(event.sender.id);
    const owner = page && BrowserWindow.fromWebContents(page);
    if (!owner || owner.isDestroyed()) return null;
    if (
      input &&
      typeof input === "object" &&
      "action" in input &&
      input.action === "begin" &&
      (!owner.isFocused() || !owner.isVisible())
    )
      return null;
    const windows = yield* ElectronWindow.ElectronWindow;
    const runSync = Effect.runSyncWith(yield* Effect.context<never>());
    const frontend = yield* DesktopCustomFrontend.DesktopCustomFrontend;
    const appUrl = getDesktopUrl((yield* DesktopEnvironment.DesktopEnvironment).isDevelopment);
    const document = assistanceWindow(
      owner,
      event,
      appUrl,
      () => !frontend.current() && !pacClientLocked(),
    );
    if (!document) return null;
    const dialog = yield* ElectronDialog.ElectronDialog;
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    return yield* (yield* PacDesktop.PacDesktop).remoteDownload(input, {
      ...(isPacRemoteControlSender(event)
        ? {
            pickFolder: async () => {
              if (
                !document.trusted() ||
                !owner.isFocused() ||
                !owner.isVisible() ||
                !isPacRemoteControlSender(event)
              )
                return null;
              const selection = await runPromise(
                dialog.pickFolder({ owner: Option.some(owner), defaultPath: Option.none() }),
              );
              return document.trusted() && isPacRemoteControlSender(event) && owner.isVisible()
                ? Option.getOrNull(selection)
                : null;
            },
          }
        : {}),
      ...document,
      accepts: (deviceId) =>
        Option.getOrUndefined(runSync(windows.main)) === owner ||
        isPacRemoteDownloadSender(event, deviceId),
    });
  }),
});

const remoteScreenPrepare = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_PREPARE_CHANNEL,
  payload: Schema.Struct({
    computerId: Schema.String,
    deviceId: Schema.String,
    route: Schema.optional(Schema.Literals(PAC_SCREEN_ROUTES)),
  }),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.remoteScreenPrepare")(function* ({
    computerId,
    deviceId,
    route,
  }) {
    yield* (yield* PacDesktop.PacDesktop).prepareRemoteScreen(computerId, deviceId, route);
  }),
});

const remoteScreenLocalAddress = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_LOCAL_ADDRESS_CHANNEL,
  payload: Schema.String,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.remoteScreenLocalAddress")(function* (computerId) {
    return yield* (yield* PacDesktop.PacDesktop).remoteScreenLocalAddress(computerId);
  }),
});

const remoteScreenDeviceAddress = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_DEVICE_ADDRESS_CHANNEL,
  payload: Schema.String,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.remoteScreenDeviceAddress")(function* (hostname) {
    return yield* (yield* PacDesktop.PacDesktop).remoteScreenDeviceAddress(hostname);
  }),
});

const remoteScreenOpenDirect = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_OPEN_DIRECT_CHANNEL,
  payload: Schema.Unknown,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.remoteScreenOpenDirect")(function* (input, event) {
    if (event === undefined) {
      return yield* new PacDesktop.PacDesktopError({ message: m(msg("No window to answer.")) });
    }
    yield* (yield* PacDesktop.PacDesktop).openRemoteScreenDirect(event.sender.id, input);
  }),
});

const remoteScreenOpenWindow = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_OPEN_WINDOW_CHANNEL,
  payload: Schema.Unknown,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.remoteScreenOpenWindow")(function* (input) {
    return yield* (yield* PacDesktop.PacDesktop).openRemoteScreenWindow(input);
  }),
});

const remoteScreenStartup = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_STARTUP_CHANNEL,
  payload: Schema.Literals(PAC_SCREEN_STARTUP_STAGES),
  result: Schema.Void,
  handler: (stage, event) =>
    Effect.suspend(() => {
      const timing = event && remoteWindowStartup(event, stage);
      return timing
        ? Effect.void.pipe(
            Effect.withSpan("desktop.ipc.pac.remoteScreenStartup", { attributes: timing }),
          )
        : Effect.void;
    }),
});

const remoteScreenSetKeyboardCapture = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_SET_KEYBOARD_CAPTURE_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: (captured, event) =>
    Effect.sync(() => {
      const page = event && webContents.fromId(event.sender.id);
      if (!page || page.isDestroyed() || page.mainFrame !== event?.senderFrame) return;
      setPacRemoteKeyboardCapture(page, captured);
    }),
});

const bossKey = createBossKey({
  shortcuts: globalShortcut,
  windows: () => BrowserWindow.getAllWindows(),
  locked: pacClientLocked,
});

const remoteScreenBossKey = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_BOSS_KEY_CHANNEL,
  payload: Schema.NullOr(Schema.String),
  result: Schema.Boolean,
  handler: (accelerator, event) =>
    Effect.sync(() => {
      const page = event && webContents.fromId(event.sender.id);
      if (!page || page.isDestroyed() || page.mainFrame !== event?.senderFrame) return false;
      return bossKey.set(page, accelerator);
    }),
});

const remoteScreenPasteFiles = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_PASTE_FILES_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.pac.remoteScreenPasteFiles")(function* (_input, event) {
    const mac = (yield* HostProcess.Platform) === "darwin";
    const page = event && !pacClientLocked() ? webContents.fromId(event.sender.id) : null;
    if (!page || page.isDestroyed() || page.mainFrame !== event?.senderFrame) return false;
    if (!(yield* Effect.promise(() => clipboardHasFiles(mac)))) return false;
    if (page.isDestroyed() || !page.isFocused()) return false;
    page.paste();
    return true;
  }),
});

const remoteScreenCompact = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_COMPACT_CHANNEL,
  payload: Schema.NullOr(Schema.Number),
  result: Schema.Boolean,
  handler: (opacity, event) =>
    Effect.sync(() => !!event && PAC_PRODUCT && setRemoteCompactWindow(event, opacity)),
});

const remoteScreenTab = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_TAB_CHANNEL,
  payload: Schema.Struct({
    environmentId: Schema.String,
    tab: Schema.Struct({
      deviceId: Schema.String,
      slug: Schema.String,
      mode: Schema.Literals(["control", "view"]),
    }),
    open: Schema.Boolean,
  }),
  result: Schema.Boolean,
  handler: ({ environmentId, tab, open }, event) =>
    Effect.sync(() => {
      if (!event || !PAC_PRODUCT) return false;
      const page = webContents.fromId(event.sender.id);
      const owner = page && BrowserWindow.fromWebContents(page);
      if (!owner || owner.isDestroyed() || (open && (!owner.isFocused() || !owner.isVisible())))
        return false;
      return setPacSessionTab(event, environmentId, tab, open);
    }),
});

const remoteScreenNextWindow = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_REMOTE_SCREEN_NEXT_WINDOW_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: (_input, event) =>
    Effect.sync(() => {
      const page = event && !pacClientLocked() ? nextRemoteContents(event.sender.id) : null;
      const window = page && BrowserWindow.fromWebContents(page);
      if (!window) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      page.focus();
    }),
});

const appView = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_APP_VIEW_CHANNEL,
  payload: PacAppViewCommandSchema,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.pac.appView")(function* (command, event) {
    const owner = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (Option.isNone(owner) || owner.value.webContents.id !== event?.sender.id) {
      return yield* new DesktopIpc.DesktopIpcUntrustedSenderError({
        channel: Channels.PAC_APP_VIEW_CHANNEL,
      });
    }
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* Effect.tryPromise({
      try: () =>
        updateAppView(
          owner.value,
          command,
          new URL("pac-app-view.html", getDesktopUrl(env.isDevelopment)).href,
          env.path.join(env.dirname, "app-view-preload.cjs"),
        ),
      catch: () =>
        new PacDesktop.PacDesktopError({ message: m(msg("Could not attach the app view.")) }),
    });
  }),
});

const appWindowOpen = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_APP_WINDOW_OPEN_CHANNEL,
  payload: Schema.Unknown,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.appWindowOpen")(function* (input) {
    yield* (yield* PacDesktop.PacDesktop).openAppWindow(input);
  }),
});

const appWindowList = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_APP_WINDOW_LIST_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(PacOpenAppWindowSchema),
  handler: Effect.fn("desktop.ipc.pac.appWindowList")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).listAppWindows;
  }),
});

const appWindowDockBack = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_APP_WINDOW_DOCK_BACK_CHANNEL,
  payload: Schema.Unknown,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.appWindowDockBack")(function* (input) {
    yield* (yield* DesktopWindow.DesktopWindow).revealOrCreateMain.pipe(Effect.ignore);
    yield* (yield* PacDesktop.PacDesktop).dockBackAppWindow(input);
  }),
});

const appWindowTakeDockBacks = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_APP_WINDOW_TAKE_DOCK_BACKS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(PacOpenAppWindowSchema),
  handler: Effect.fn("desktop.ipc.pac.appWindowTakeDockBacks")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).takeAppWindowDockBacks;
  }),
});

const appWindowClose = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_APP_WINDOW_CLOSE_CHANNEL,
  payload: Schema.Unknown,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.appWindowClose")(function* (input) {
    yield* (yield* PacDesktop.PacDesktop).closeAppWindow(input);
  }),
});

const getBootOnline = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_BOOT_ONLINE_CHANNEL,
  payload: Schema.Void,
  result: PacBootOnlineSchema,
  handler: Effect.fn("desktop.ipc.pac.getBootOnline")(function* () {
    return yield* (yield* PacDesktop.PacDesktop).bootOnline;
  }),
});

const setBootOnline = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_BOOT_ONLINE_CHANNEL,
  payload: Schema.Boolean,
  result: PacBootOnlineSchema,
  handler: Effect.fn("desktop.ipc.pac.setBootOnline")(function* (enabled) {
    return yield* (yield* PacDesktop.PacDesktop).setBootOnline(enabled);
  }),
});

/** CLI 工具 of this device (the one the App runs on), scanned by the App itself. */
const localCliTools = createCliToolsService();

const cliToolsError = (cause: unknown) =>
  new PacDesktop.PacDesktopError({
    message: cause instanceof Error ? cause.message : String(cause),
  });

const getCliTools = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_CLI_TOOLS_CHANNEL,
  payload: Schema.Struct({ refresh: Schema.Boolean }),
  result: Schema.Unknown,
  handler: Effect.fn("desktop.ipc.pac.getCliTools")(function* ({ refresh }) {
    return yield* Effect.tryPromise({
      try: () => localCliTools.report(refresh),
      catch: cliToolsError,
    });
  }),
});

const APP_VERSION_PATTERN = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;

/**
 * The connected computer needs at least this App: the control plane's feed then offers the
 * rolled-out version even when this install is outside its batch (platform/control-plane/worker/
 * appReleases.js, `x-pac-min-version`).
 */
const setRequiredAppVersion = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_SET_REQUIRED_APP_VERSION_CHANNEL,
  payload: Schema.NullOr(Schema.String),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.setRequiredAppVersion")(function* (version) {
    yield* Effect.sync(() => {
      const headers = { ...autoUpdater.requestHeaders };
      if (version !== null && APP_VERSION_PATTERN.test(version)) {
        headers["x-pac-min-version"] = version;
      } else {
        delete headers["x-pac-min-version"];
      }
      autoUpdater.requestHeaders = headers;
    });
  }),
});

const restartApp = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_RESTART_APP_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.restartApp")(function* (_, event) {
    const caller = yield* currentMainDocument(event, Channels.PAC_RESTART_APP_CHANNEL);
    const page = event && webContents.fromId(event.sender.id);
    if (!page || !(yield* reservePacAppRestart(page, caller.trusted))) {
      return yield* new PacDesktop.PacDesktopError({ message: PAC_INSTALL_REASON.busy });
    }
    yield* (yield* DesktopLifecycle.DesktopLifecycle).relaunch("PAC restart requested");
  }),
});

const restartReply = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_RESTART_REPLY_CHANNEL,
  payload: Schema.NullOr(Schema.Struct({ request: Schema.Int, allowed: Schema.Boolean })),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.pac.restartReply")(function* (reply, event) {
    yield* Effect.sync(() => {
      const page = event && webContents.fromId(event.sender.id);
      if (!page || page.isDestroyed() || page.mainFrame !== event?.senderFrame) return;
      if (reply === null) pacRestartGuard.track(page);
      else pacRestartGuard.reply(page.id, reply.request, reply.allowed);
    });
  }),
});

const updateCliTool = DesktopIpc.makeIpcMethod({
  channel: Channels.PAC_UPDATE_CLI_TOOL_CHANNEL,
  payload: Schema.String,
  result: Schema.Unknown,
  handler: Effect.fn("desktop.ipc.pac.updateCliTool")(function* (id) {
    return yield* Effect.tryPromise({
      try: () => localCliTools.update(id),
      catch: cliToolsError,
    });
  }),
});

/**
 * Offers the local server through the device node (01 · 1.5) when 「也在这台设备上运行本地
 * Agent」 is on: its port while it runs, and one-time pairing codes for the account's devices.
 */
const attachLocalWorkspace = Effect.fn("desktop.pac.attachLocalWorkspace")(function* () {
  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const localAuth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
  const httpClient = yield* HttpClient.HttpClient;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const baseUrl = Effect.gen(function* () {
    const primary = yield* pool.primary;
    if (!(yield* primary.snapshot).ready) return null;
    return Option.getOrNull(yield* primary.currentConfig)?.httpBaseUrl ?? null;
  });
  const mintPairing = Effect.fn("desktop.pac.mintPairing")(function* (label: string) {
    const url = yield* baseUrl;
    if (url === null)
      return yield* new PacDesktop.PacDesktopError({
        message: m(msg("The workspace on this device is not running.")),
      });
    const token = yield* localAuth.getBearerToken;
    const response = yield* HttpClientRequest.post(new URL("/api/auth/pairing-token", url)).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.bodyJsonUnsafe({ label }),
      httpClient.execute,
    );
    const body: unknown = yield* response.json;
    const credential =
      typeof body === "object" && body !== null && "credential" in body ? body.credential : null;
    if (response.status !== 200 || typeof credential !== "string") {
      return yield* new PacDesktop.PacDesktopError({
        message: m(msg("The workspace on this device refused to pair.")),
      });
    }
    return { credential };
  });
  yield* (yield* PacDesktop.PacDesktop).attachLocalWorkspace({
    port: () =>
      runPromise(baseUrl.pipe(Effect.orElseSucceed(() => null))).then((url) =>
        url === null ? null : Number(url.port),
      ),
    mintPairing: (label) => runPromise(mintPairing(label)),
  });
});

export const installPacIpcHandlers = Effect.fn("desktop.ipc.pac.install")(function* () {
  yield* installNotch();
  yield* attachLocalWorkspace();
  const ipc = yield* DesktopIpc.DesktopIpc;
  yield* ipc.handle(getSnapshot);
  yield* ipc.handle(reloadBot);
  yield* ipc.handle(localWallpaper);
  yield* ipc.handle(pickLocalFolder);
  yield* ipc.handle(appDesktopFrame);
  yield* ipc.handle(signIn);
  yield* ipc.handle(copySignInLink);
  yield* ipc.handle(submitSignInCode);
  yield* ipc.handle(signOut);
  yield* ipc.handle(takeComputerLink);
  yield* ipc.handle(refreshComputers);
  yield* ipc.handle(retryDeviceNode);
  const sshEnvironment = yield* DesktopSshEnvironment.DesktopSshEnvironment;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  yield* (yield* PacDesktop.PacDesktop).bindRouteCloser((id) =>
    runPromise(
      sshEnvironment.disconnectEnvironment(PacDesktop.sshTargetFor(id), { localOnly: true }),
    ),
  );
  yield* ipc.handle(acknowledgeDirect);
  yield* ipc.handle(connect);
  yield* ipc.handle(disconnect);
  yield* ipc.handle(getRouteInfo);
  yield* ipc.handle(getSshRecoveryMs);
  yield* ipc.handle(pairDevice);
  yield* ipc.handle(removeAccountDevice);
  yield* ipc.handle(createDeviceInstall);
  yield* ipc.handle(setCloudControl);
  yield* ipc.handle(setGatewayControl);
  yield* ipc.handle(getCloudControlActivity);
  yield* ipc.handle(listGitHubTasks);
  yield* ipc.handle(getDeviceConnectionLog);
  yield* ipc.handle(setScreenControl);
  yield* ipc.handle(refreshScreenControl);
  yield* ipc.handle(requestScreenPermission);
  yield* ipc.handle(getConnectionStatus);
  yield* ipc.handle(setConnectionMode);
  yield* ipc.handle(setDirectOnly);
  yield* ipc.handle(setMaxRuntimeMode);
  yield* ipc.handle(markOnboardingComplete);
  yield* ipc.handle(profile);
  yield* ipc.handle(getAccountDetails);
  yield* ipc.handle(getApiUsage);
  yield* ipc.handle(getApiBalance);
  yield* ipc.handle(routerModels);
  yield* ipc.handle(apiCheckout);
  yield* ipc.handle(getInvoices);
  yield* ipc.handle(renameComputer);
  yield* ipc.handle(setRuntimeChannel);
  yield* ipc.handle(setComputerLink);
  yield* ipc.handle(getComputerSnapshots);
  yield* ipc.handle(snapshotAction);
  yield* ipc.handle(setSnapshotSchedule);
  yield* ipc.handle(issueSpaceGrant);
  yield* ipc.handle(getComputerStatus);
  yield* ipc.handle(vpsRequest);
  yield* ipc.handle(computerPower);
  yield* ipc.handle(recoverComputer);
  yield* ipc.handle(getComputerRootCredentials);
  yield* ipc.handle(openComputerTerminal);
  yield* ipc.handle(editorSsh);
  yield* ipc.handle(diagnoseComputer);
  yield* ipc.handle(checkComputer);
  yield* ipc.handle(catchOAuthRedirect);
  yield* ipc.handle(cancelOAuthRedirect);
  yield* ipc.handle(getCliTools);
  yield* ipc.handle(updateCliTool);
  yield* ipc.handle(setRequiredAppVersion);
  yield* ipc.handle(restartApp).pipe(Effect.provide(DesktopLifecycle.layer));
  yield* ipc.handle(restartReply);
  yield* ipc.handle(remoteMicrophoneCheck);
  yield* ipc.handle(remoteDownload);
  yield* ipc.handle(remoteScreenPrepare);
  yield* ipc.handle(lockClient);
  yield* ipc.handle(assistance);
  yield* ipc.handle(assistanceSettings);
  yield* ipc.handle(assistanceFavorites);
  yield* ipc.handle(wakeDevice);
  yield* ipc.handle(wakeHelper);
  yield* ipc.handle(remoteScreenLocalAddress);
  yield* ipc.handle(remoteScreenDeviceAddress);
  yield* ipc.handle(remoteScreenOpenDirect);
  yield* ipc.handle(remoteScreenOpenWindow);
  yield* ipc.handle(remoteScreenStartup);
  yield* ipc.handle(remoteScreenSetKeyboardCapture);
  yield* ipc.handle(remoteScreenBossKey);
  yield* ipc.handle(remoteScreenPasteFiles);
  yield* ipc.handle(remoteScreenCompact);
  yield* ipc.handle(remoteScreenTab);
  yield* ipc.handle(remoteScreenNextWindow);
  yield* ipc.handle(appView);
  yield* ipc.handle(appWindowOpen);
  yield* ipc.handle(appWindowList);
  yield* ipc.handle(appWindowDockBack);
  yield* ipc.handle(appWindowClose);
  yield* ipc.handle(appWindowTakeDockBacks);
  yield* ipc.handle(getBootOnline);
  yield* ipc.handle(setBootOnline);
});
