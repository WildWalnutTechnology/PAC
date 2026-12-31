/** `window.desktopBridge.pac`, built in the preload. */
import type {
  DesktopPacBridge,
  PacAppWindowEvent,
  PacAppWindowsBridge,
  PacRemoteScreenBridge,
  PacSnapshot,
} from "@t3tools/pac-bridge";
import { contextBridge, ipcRenderer } from "electron";
import type { PacScreenTab } from "@t3tools/pac-contracts";

import * as Channels from "./ipcChannels.ts";
import { pageOpenDirect } from "./pageOpenDirect.ts";
import { PAC_PRODUCT, remoteScreenCapabilities } from "./product.ts";
import { remoteMicrophonePreload } from "./remoteMicrophonePreload.ts";

let nextRequest = 0;
const dialDirect = async (input: unknown): Promise<string> => {
  nextRequest += 1;
  const requestId = `direct-${nextRequest}`;
  await ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_OPEN_DIRECT_CHANNEL, {
    ...(typeof input === "object" && input !== null ? input : {}),
    requestId,
  });
  return requestId;
};

ipcRenderer.on(Channels.PAC_REMOTE_SCREEN_PORT_CHANNEL, (event, requestId: unknown) => {
  const port = event.ports[0];
  if (typeof requestId !== "string" || port === undefined) return;
  window.postMessage({ pacRemoteScreenPort: requestId }, "*", [port]);
});

/** A failure here must not cost the page the rest of `desktopBridge`. */
function pageWorldOpenDirect(): PacRemoteScreenBridge["openDirect"] {
  const unavailable = () => Promise.reject(new Error("Direct sessions are not available."));
  if (!PAC_PRODUCT) return unavailable;
  try {
    return contextBridge.executeInMainWorld({ func: pageOpenDirect, args: [dialDirect] });
  } catch {
    return unavailable;
  }
}

const appFrame =
  PAC_PRODUCT &&
  process.isMainFrame &&
  window.top === window &&
  /^t3code(?:-dev)?:\/\/app\/(?:#|$)/u.test(window.location.href) &&
  !window.location.hash.startsWith("#/pac/app/");
// oxlint-disable-next-line t3code/no-global-process-runtime -- sandboxed Electron preload, like clientPlatform in preload.ts.
const platform = process.platform;
const capabilities = remoteScreenCapabilities(
  platform,
  appFrame,
  PAC_PRODUCT ? (process.argv ?? []) : [],
);
const { standaloneWindow } = capabilities;

const remoteScreen: PacRemoteScreenBridge = {
  onClientLocked: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on(Channels.PAC_CLIENT_LOCKED_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(Channels.PAC_CLIENT_LOCKED_CHANNEL, wrapped);
    };
  },
  ...(appFrame
    ? remoteMicrophonePreload(ipcRenderer, platform, standaloneWindow ? window.location.hash : null)
    : {}),
  wakeDevice: (deviceId, mac) =>
    ipcRenderer.invoke(Channels.PAC_WAKE_DEVICE_CHANNEL, { deviceId, mac }),
  wakeHelper: (deviceId, action, mac) =>
    ipcRenderer.invoke(Channels.PAC_WAKE_HELPER_CHANNEL, { deviceId, action, mac }),
  supportsAudioFrames: true,
  supportsImageFrames: true,
  ...capabilities,
  supportsWindowActions: true,
  supportsScreenRoutes: true,
  startupStage: (stage) => ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_STARTUP_CHANNEL, stage),
  prepareDirect: (computerId, deviceId, route) =>
    ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_PREPARE_CHANNEL, { computerId, deviceId, route }),
  localAddress: (computerId) =>
    ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_LOCAL_ADDRESS_CHANNEL, computerId),
  deviceAddress: (hostname) =>
    ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_DEVICE_ADDRESS_CHANNEL, hostname),
  openDirect: pageWorldOpenDirect(),
  openWindow: (input) => ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_OPEN_WINDOW_CHANNEL, input),
  setKeyboardCapture: (captured) =>
    ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_SET_KEYBOARD_CAPTURE_CHANNEL, captured),
  setBossKey: (accelerator) =>
    ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_BOSS_KEY_CHANNEL, accelerator),
  pasteFiles: () => ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_PASTE_FILES_CHANNEL),
  ...(appFrame && standaloneWindow
    ? {
        setSessionTab: (environmentId: string, tab: PacScreenTab, open: boolean) => {
          if (open && !navigator.userActivation?.isActive) return Promise.resolve(false);
          return ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_TAB_CHANNEL, {
            environmentId,
            tab,
            open,
          });
        },
        onSelectTab: (listener: (tab: PacScreenTab) => void) => {
          const select = (_event: Electron.IpcRendererEvent, tab: PacScreenTab) => listener(tab);
          ipcRenderer.on(Channels.PAC_REMOTE_SCREEN_SELECT_TAB_CHANNEL, select);
          return () => {
            ipcRenderer.removeListener(Channels.PAC_REMOTE_SCREEN_SELECT_TAB_CHANNEL, select);
          };
        },
        ...(platform === "darwin" || platform === "win32"
          ? {
              setCompactWindow: (opacity: number | null) => {
                if (opacity !== null && !navigator.userActivation?.isActive)
                  return Promise.resolve(false);
                return ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_COMPACT_CHANNEL, opacity);
              },
            }
          : {}),
      }
    : {}),
  focusNextWindow: () => ipcRenderer.invoke(Channels.PAC_REMOTE_SCREEN_NEXT_WINDOW_CHANNEL),
};

ipcRenderer.on(Channels.PAC_APP_VIEW_PORT, (event, id: unknown) => {
  const port = event.ports[0];
  if (typeof id !== "string") return;
  // A missing port reports that the isolated host crashed.
  window.postMessage({ pacAppView: id }, window.location.origin, port ? [port] : []);
});

// The OS can finish entering fullscreen before the standalone page has mounted.
// Replay only the last state of this renderer, never a launch or a dock-back command.
let browserWindowState: Extract<PacAppWindowEvent, { type: "browser-window-state" }> | undefined;
ipcRenderer.on(Channels.PAC_APP_WINDOW_EVENT_CHANNEL, (_event, event: PacAppWindowEvent) => {
  if (event?.type === "browser-window-state") browserWindowState = event;
});

const appWindows: PacAppWindowsBridge = {
  closedWindowLimit: () => {
    const memory = process.getSystemMemoryInfo();
    const available =
      memory.available ?? memory.free + (memory.purgeable ?? 0) + (memory.fileBacked ?? 0);
    if (available < 512 * 1024) return 0;
    return available < 1536 * 1024 || memory.total <= 4 * 1024 * 1024 ? 1 : 3;
  },
  view: (command) => ipcRenderer.invoke(Channels.PAC_APP_VIEW_CHANNEL, command),
  open: (input) => ipcRenderer.invoke(Channels.PAC_APP_WINDOW_OPEN_CHANNEL, input),
  list: () => ipcRenderer.invoke(Channels.PAC_APP_WINDOW_LIST_CHANNEL),
  dockBack: (target) => ipcRenderer.invoke(Channels.PAC_APP_WINDOW_DOCK_BACK_CHANNEL, target),
  close: (target) => ipcRenderer.invoke(Channels.PAC_APP_WINDOW_CLOSE_CHANNEL, target),
  takeDockBacks: () => ipcRenderer.invoke(Channels.PAC_APP_WINDOW_TAKE_DOCK_BACKS_CHANNEL),
  onEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (typeof payload === "object" && payload !== null && "type" in payload) {
        listener(payload as PacAppWindowEvent);
      }
    };
    ipcRenderer.on(Channels.PAC_APP_WINDOW_EVENT_CHANNEL, wrapped);
    if (browserWindowState) listener(browserWindowState);
    return () => {
      ipcRenderer.removeListener(Channels.PAC_APP_WINDOW_EVENT_CHANNEL, wrapped);
    };
  },
};

export const pacBridge: DesktopPacBridge = {
  ...(platform === "darwin"
    ? {
        notch: {
          setState: (state) => ipcRenderer.invoke(Channels.SET_NOTCH_STATE_CHANNEL, state),
          onAction: (listener) => {
            const wrapped = (
              _event: Electron.IpcRendererEvent,
              action: Parameters<typeof listener>[0],
            ) => listener(action);
            ipcRenderer.on(Channels.NOTCH_ACTION_CHANNEL, wrapped);
            return () => {
              ipcRenderer.removeListener(Channels.NOTCH_ACTION_CHANNEL, wrapped);
            };
          },
        },
      }
    : {}),
  appWindows,
  ...(appFrame && !remoteScreen.standaloneWindow
    ? {
        restartPacApp: () => {
          if (!navigator.userActivation?.isActive) {
            return Promise.reject(new Error("Restart requires a user action."));
          }
          return ipcRenderer.invoke(Channels.PAC_RESTART_APP_CHANNEL);
        },
        ...(platform === "darwin" || platform === "win32"
          ? { lockClient: () => ipcRenderer.invoke(Channels.PAC_LOCK_CLIENT_CHANNEL) }
          : {}),
        assistance: (request) => ipcRenderer.invoke(Channels.PAC_ASSISTANCE_CHANNEL, request),
        vpsRequest: (input) => ipcRenderer.invoke(Channels.PAC_VPS_REQUEST_CHANNEL, input),
        assistanceSettings: (request) =>
          ipcRenderer.invoke(Channels.PAC_ASSISTANCE_SETTINGS_CHANNEL, request),
        assistanceFavorites: (request) =>
          ipcRenderer.invoke(Channels.PAC_ASSISTANCE_FAVORITES_CHANNEL, request),
        onAssistanceStop: (listener) => {
          const wrapped = () => listener();
          ipcRenderer.on(Channels.PAC_ASSISTANCE_STOP_CHANNEL, wrapped);
          return () => {
            ipcRenderer.removeListener(Channels.PAC_ASSISTANCE_STOP_CHANNEL, wrapped);
          };
        },
      }
    : {}),
  captureAppDesktopFrame: (bounds) =>
    ipcRenderer.invoke(Channels.PAC_APP_DESKTOP_FRAME_CHANNEL, bounds),
  getLocalWallpaper: () => ipcRenderer.invoke(Channels.PAC_LOCAL_WALLPAPER_CHANNEL),
  pickLocalFolder: (initialPath) =>
    ipcRenderer.invoke(Channels.PAC_PICK_LOCAL_FOLDER_CHANNEL, initialPath ?? null),
  getSnapshot: () => ipcRenderer.invoke(Channels.PAC_GET_SNAPSHOT_CHANNEL),
  watchBotReload: (input) =>
    ipcRenderer.invoke(Channels.PAC_BOT_RELOAD_CHANNEL, { ...input, action: "watch" }),
  onSnapshot: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: unknown) => {
      if (typeof snapshot === "object" && snapshot !== null) listener(snapshot as PacSnapshot);
    };
    ipcRenderer.on(Channels.PAC_SNAPSHOT_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(Channels.PAC_SNAPSHOT_CHANNEL, wrapped);
    };
  },
  signIn: () => ipcRenderer.invoke(Channels.PAC_SIGN_IN_CHANNEL),
  copySignInLink: () => ipcRenderer.invoke(Channels.PAC_COPY_SIGN_IN_LINK_CHANNEL),
  submitSignInCode: (code) => ipcRenderer.invoke(Channels.PAC_SUBMIT_SIGN_IN_CODE_CHANNEL, code),
  signOut: () => ipcRenderer.invoke(Channels.PAC_SIGN_OUT_CHANNEL),
  takeComputerLink: (request) =>
    ipcRenderer.invoke(Channels.PAC_TAKE_COMPUTER_LINK_CHANNEL, request),
  refreshComputers: () => ipcRenderer.invoke(Channels.PAC_REFRESH_COMPUTERS_CHANNEL),
  retryDeviceNode: () => ipcRenderer.invoke(Channels.PAC_RETRY_DEVICE_NODE_CHANNEL),
  connect: (computerId) => ipcRenderer.invoke(Channels.PAC_CONNECT_CHANNEL, computerId),
  disconnect: (computerId) => ipcRenderer.invoke(Channels.PAC_DISCONNECT_CHANNEL, computerId),
  getRouteInfo: (computerId, passive) =>
    ipcRenderer.invoke(Channels.PAC_ROUTE_INFO_CHANNEL, passive ? { computerId } : computerId),
  getSshRecoveryMs: (base) => ipcRenderer.invoke(Channels.PAC_SSH_RECOVERY_CHANNEL, base),
  pairDevice: (hostname) => ipcRenderer.invoke(Channels.PAC_PAIR_DEVICE_CHANNEL, hostname),
  removeAccountDevice: (nodeId) =>
    ipcRenderer.invoke(Channels.PAC_REMOVE_ACCOUNT_DEVICE_CHANNEL, nodeId),
  createDeviceInstall: () => ipcRenderer.invoke(Channels.PAC_CREATE_DEVICE_INSTALL_CHANNEL),
  setCloudControl: (enabled) => ipcRenderer.invoke(Channels.PAC_SET_CLOUD_CONTROL_CHANNEL, enabled),
  setGatewayControl: (enabled) =>
    ipcRenderer.invoke(Channels.PAC_SET_GATEWAY_CONTROL_CHANNEL, enabled),
  getCloudControlActivity: () => ipcRenderer.invoke(Channels.PAC_CLOUD_CONTROL_ACTIVITY_CHANNEL),
  listGitHubTasks: (repository) =>
    ipcRenderer.invoke(Channels.PAC_GITHUB_TASKS_CHANNEL, repository),
  getDeviceConnectionLog: () => ipcRenderer.invoke(Channels.PAC_DEVICE_CONNECTION_LOG_CHANNEL),
  setScreenControl: (enabled) =>
    ipcRenderer.invoke(Channels.PAC_SET_SCREEN_CONTROL_CHANNEL, enabled),
  refreshScreenControl: () => ipcRenderer.invoke(Channels.PAC_REFRESH_SCREEN_CONTROL_CHANNEL),
  requestScreenPermission: (permission) =>
    ipcRenderer.invoke(Channels.PAC_REQUEST_SCREEN_PERMISSION_CHANNEL, permission),
  getConnectionStatus: (computerId) =>
    ipcRenderer.invoke(Channels.PAC_CONNECTION_STATUS_CHANNEL, computerId),
  acknowledgeDirect: (computerId, explicit = false) =>
    ipcRenderer.invoke(Channels.PAC_ACKNOWLEDGE_DIRECT_CHANNEL, { computerId, explicit }),
  setConnectionMode: (computerId, mode) =>
    ipcRenderer.invoke(Channels.PAC_SET_CONNECTION_MODE_CHANNEL, { computerId, mode }),
  setDirectOnly: (computerId, enabled) =>
    ipcRenderer.invoke(Channels.PAC_SET_DIRECT_ONLY_CHANNEL, { computerId, enabled }),
  setMaxRuntimeMode: (computerId, maxRuntimeMode) =>
    ipcRenderer.invoke(Channels.PAC_SET_MAX_RUNTIME_MODE_CHANNEL, { computerId, maxRuntimeMode }),
  markOnboardingComplete: (email) =>
    ipcRenderer.invoke(Channels.PAC_ONBOARDING_COMPLETE_CHANNEL, email),
  profile: (input) => ipcRenderer.invoke(Channels.PAC_PROFILE_CHANNEL, input),
  getAccountDetails: () => ipcRenderer.invoke(Channels.PAC_ACCOUNT_DETAILS_CHANNEL),
  getApiUsage: (days) => ipcRenderer.invoke(Channels.PAC_API_USAGE_CHANNEL, days),
  getApiBalance: () => ipcRenderer.invoke(Channels.PAC_API_BALANCE_CHANNEL),
  routerModels: () => ipcRenderer.invoke(Channels.PAC_ROUTER_MODELS_CHANNEL),
  apiCheckout: (locale) => ipcRenderer.invoke(Channels.PAC_API_CHECKOUT_CHANNEL, locale),
  getInvoices: () => ipcRenderer.invoke(Channels.PAC_INVOICES_CHANNEL),
  renameComputer: (computerId, label) =>
    ipcRenderer.invoke(Channels.PAC_RENAME_COMPUTER_CHANNEL, { computerId, label }),
  setRuntimeChannel: (computerId, channel) =>
    ipcRenderer.invoke(Channels.PAC_SET_RUNTIME_CHANNEL_CHANNEL, { computerId, channel }),
  setComputerLink: (sourceId, targetId, linked) =>
    ipcRenderer.invoke(Channels.PAC_SET_COMPUTER_LINK_CHANNEL, { sourceId, targetId, linked }),
  getComputerSnapshots: (computerId) =>
    ipcRenderer.invoke(Channels.PAC_COMPUTER_SNAPSHOTS_CHANNEL, computerId),
  snapshotAction: (computerId, action, snapshotId) =>
    ipcRenderer.invoke(Channels.PAC_SNAPSHOT_ACTION_CHANNEL, { computerId, action, snapshotId }),
  setSnapshotSchedule: (computerId, schedule, minuteUtc) =>
    ipcRenderer.invoke(Channels.PAC_SET_SNAPSHOT_SCHEDULE_CHANNEL, {
      computerId,
      schedule,
      minuteUtc,
    }),
  issueSpaceGrant: (computerId, challenge) =>
    ipcRenderer.invoke(Channels.PAC_SPACE_GRANT_CHANNEL, { computerId, challenge }),
  getComputerStatus: (computerId) =>
    ipcRenderer.invoke(Channels.PAC_COMPUTER_STATUS_CHANNEL, computerId),
  computerPower: (computerId, action, operationId) =>
    ipcRenderer.invoke(Channels.PAC_COMPUTER_POWER_CHANNEL, {
      computerId,
      action,
      ...(operationId === undefined ? {} : { operationId }),
    }),
  recoverComputer: (computerId, action, operationId) =>
    ipcRenderer.invoke(Channels.PAC_RECOVER_COMPUTER_CHANNEL, { computerId, action, operationId }),
  getComputerRootCredentials: (computerId) =>
    ipcRenderer.invoke(Channels.PAC_COMPUTER_CREDENTIALS_CHANNEL, computerId),
  openComputerTerminal: (computerId, mode) =>
    ipcRenderer.invoke(Channels.PAC_OPEN_TERMINAL_CHANNEL, { computerId, mode }),
  editorSsh: (request) => ipcRenderer.invoke(Channels.PAC_EDITOR_SSH_CHANNEL, request),
  diagnoseComputer: (computerId, report) =>
    ipcRenderer.invoke(Channels.PAC_DIAGNOSE_COMPUTER_CHANNEL, { computerId, report }),
  checkComputer: (computerId) =>
    ipcRenderer.invoke(Channels.PAC_CHECK_COMPUTER_CHANNEL, computerId),
  catchOAuthRedirect: (redirectUri) =>
    ipcRenderer.invoke(Channels.PAC_CATCH_OAUTH_REDIRECT_CHANNEL, { redirectUri }),
  cancelOAuthRedirect: () => ipcRenderer.invoke(Channels.PAC_CANCEL_OAUTH_REDIRECT_CHANNEL),
  getCliTools: (refresh) => ipcRenderer.invoke(Channels.PAC_CLI_TOOLS_CHANNEL, { refresh }),
  updateCliTool: (id) => ipcRenderer.invoke(Channels.PAC_UPDATE_CLI_TOOL_CHANNEL, id),
  setRequiredAppVersion: (version) =>
    ipcRenderer.invoke(Channels.PAC_SET_REQUIRED_APP_VERSION_CHANNEL, version),
  onRestartRequest: (listener) => {
    let held: number | null = null;
    const release = () => {
      held = null;
      listener(false);
    };
    const reply = (request: number, allowed: boolean) => {
      if (held !== request) return;
      void ipcRenderer
        .invoke(Channels.PAC_RESTART_REPLY_CHANNEL, { request, allowed })
        .catch(() => {
          if (held === request) release();
        });
    };
    const receive = (_event: Electron.IpcRendererEvent, request: number | null) => {
      if (request === null) {
        release();
        return;
      }
      held = request;
      try {
        reply(request, listener(true, () => reply(request, false)) === true);
      } catch {
        reply(request, false);
      }
    };
    ipcRenderer.on(Channels.PAC_RESTART_REQUEST_CHANNEL, receive);
    void ipcRenderer.invoke(Channels.PAC_RESTART_REPLY_CHANNEL, null).catch(() => undefined);
    return () => {
      ipcRenderer.removeListener(Channels.PAC_RESTART_REQUEST_CHANNEL, receive);
      if (held !== null) {
        reply(held, false);
        release();
      }
    };
  },
  remoteScreen,
  ...(appFrame
    ? {
        remoteDownload: (command) => {
          if (command.action === "begin" && !navigator.userActivation?.isActive)
            return Promise.resolve(null);
          return ipcRenderer.invoke(Channels.PAC_REMOTE_DOWNLOAD_CHANNEL, command);
        },
      }
    : {}),
  getBootOnline: () => ipcRenderer.invoke(Channels.PAC_BOOT_ONLINE_CHANNEL),
  setBootOnline: (enabled) => ipcRenderer.invoke(Channels.PAC_SET_BOOT_ONLINE_CHANNEL, enabled),
};
