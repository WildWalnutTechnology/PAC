/**
 * PAC product switch for the desktop App. The build defines `__PAC_PRODUCT__` (true unless
 * built with `PAC_PRODUCT=0`); unit tests do not, so upstream's suites see upstream
 * behaviour. Everything PAC-specific in the main process lives under `src/pac/` and is
 * reached from upstream files through small mount points marked `// PAC:`.
 */
declare const __PAC_MAC_TRIAL_SHA__: string | undefined;
declare const __PAC_PRODUCT__: boolean | undefined;
declare const __PAC_SOURCE_PREVIEW_SHA__: string | undefined;
declare const __PAC_MAC_PREVIEW_SHA__: string | undefined;

export const PAC_PRODUCT: boolean =
  typeof __PAC_PRODUCT__ === "undefined" ? false : __PAC_PRODUCT__ === true;
export const PAC_MAC_PREVIEW_SHA =
  PAC_PRODUCT && typeof __PAC_MAC_PREVIEW_SHA__ === "string" ? __PAC_MAC_PREVIEW_SHA__ : "";
export const PAC_MAC_PREVIEW = /^[0-9a-f]{40}$/.test(PAC_MAC_PREVIEW_SHA);

export const PAC_SOURCE_PREVIEW_SHA =
  PAC_PRODUCT && typeof __PAC_SOURCE_PREVIEW_SHA__ === "string" ? __PAC_SOURCE_PREVIEW_SHA__ : "";
export const PAC_MAC_TRIAL_SHA =
  PAC_PRODUCT && typeof __PAC_MAC_TRIAL_SHA__ === "string" ? __PAC_MAC_TRIAL_SHA__ : "";
export const PAC_MAC_TRIAL = /^[0-9a-f]{40}$/.test(PAC_MAC_TRIAL_SHA);
export const PAC_ISOLATED_PREVIEW =
  PAC_MAC_TRIAL || PAC_MAC_PREVIEW || /^[0-9a-f]{40}$/.test(PAC_SOURCE_PREVIEW_SHA);

/** Distinguishes the dedicated viewer from the same route in the main window. */
export const PAC_REMOTE_WINDOW_ARG = "--pac-remote-screen-window";
export const PAC_SCREEN_GLOBAL_ARG = "--pac-screen-global-available";

/** The main viewer and the dedicated viewer can both use an installed transport.
 * Drive mounting stays exclusive to a dedicated viewer in a trusted App frame.
 */
export function remoteScreenCapabilities(
  platform: string,
  appFrame: boolean,
  argv: readonly string[],
) {
  const standaloneWindow = argv.includes(PAC_REMOTE_WINDOW_ARG);
  const desktop = platform === "darwin" || platform === "win32";
  return {
    standaloneWindow,
    supportsDrive: appFrame && standaloneWindow && desktop,
    supportsFolderPaste: appFrame && desktop,
    supportsGlobalAcceleration:
      (appFrame || standaloneWindow) && desktop && argv.includes(PAC_SCREEN_GLOBAL_ARG),
  };
}

/** Native windows paint before the renderer can apply the PAC canvas palette. */
export const pacWindowBackground = (dark: boolean): string => (dark ? "#0a0a0c" : "#ffffff");

/** Use the same display name as the installer and system menus. */
export const PAC_BASE_NAME = PAC_MAC_TRIAL ? "PAC Trial" : PAC_ISOLATED_PREVIEW ? "PAC Preview" : "PAC";

export const DESKTOP_APP_BASE_NAME = PAC_PRODUCT ? PAC_BASE_NAME : "T3 Code";

/** Keep this ID distinct from `com.t3tools.t3code` and the earlier `com.agentcloudos.app`. */
export const PAC_APP_ID = PAC_MAC_TRIAL
  ? "com.personalagentcomputer.pac.trial"
  : PAC_ISOLATED_PREVIEW
    ? "com.personalagentcomputer.pac.preview"
    : "com.personalagentcomputer.pac";

/** OS-level link scheme: the control plane's sign-in ends on `pac://app/account/callback`. */
export const pacUrlScheme = (isDevelopment: boolean): string =>
  PAC_MAC_TRIAL ? "pac-trial" : PAC_ISOLATED_PREVIEW || isDevelopment ? "pac-dev" : "pac";

/** Electron profile directory under the system's application data directory. */
export const pacUserDataName = (isDevelopment: boolean): string =>
  PAC_MAC_TRIAL ? "pac-desktop-trial" : PAC_MAC_PREVIEW ? "pac-desktop-preview" : isDevelopment ? "pac-desktop-dev" : "pac-desktop";

/** The app keeps its state in `~/.pac`, separate from the upstream `~/.t3` directory. */
export const PAC_HOME_DIRECTORY_NAME = ".pac";

export const PAC_DEFAULT_CONTROL_PLANE_URL = "https://www.pac.computer";

export const PAC_DEFAULT_CONTROL_PLANE_FALLBACK_URL = "https://relay-cn.pac.computer";
