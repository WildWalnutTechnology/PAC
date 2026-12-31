// oxlint-disable effecttsgo/node-builtin-import -- runs before any layer exists.
/**
 * Imported first by main.ts. Keep PAC state separate from an installed upstream app.
 * Packaged updates use the feed configured by the PAC build.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { app } from "electron";

import { installCloudflareUpdateRanges } from "./cloudflareUpdate.ts";
import {
  PAC_HOME_DIRECTORY_NAME,
  PAC_MAC_PREVIEW,
  PAC_MAC_TRIAL,
  PAC_MAC_TRIAL_SHA,
  PAC_MAC_PREVIEW_SHA,
  PAC_PRODUCT,
  PAC_SOURCE_PREVIEW_SHA,
} from "./product.ts";

if (PAC_SOURCE_PREVIEW_SHA) {
  const root = NodePath.resolve(NodeOS.homedir(), "..");
  if (
    app.isPackaged ||
    !/^[0-9a-f]{40}$/.test(PAC_SOURCE_PREVIEW_SHA) ||
    process.env.PAC_SOURCE_PREVIEW_SHA !== PAC_SOURCE_PREVIEW_SHA ||
    !root.endsWith("/.local/share/pac-main-preview/source-dev") ||
    process.env.T3CODE_HOME !== NodePath.join(root, "state") ||
    process.env.T3CODE_DESKTOP_USER_DATA_DIR !== NodePath.join(root, "profile")
  ) {
    throw new Error("Invalid PAC source preview profile");
  }
  delete process.env.PAC_ACCOUNT_TOKEN;
  process.env.T3CODE_DISABLE_AUTO_UPDATE = "true";
  app.on("browser-window-created", (_event, window) => {
    window.webContents.on("did-finish-load", () => {
      const url = new URL(window.webContents.getURL());
      if (url.protocol !== "t3code-dev:" || url.host !== "app" || url.pathname !== "/") return;
      const file = NodePath.join(root, "loaded.json");
      NodeFS.writeFileSync(
        file + ".next",
        JSON.stringify({ sha: PAC_SOURCE_PREVIEW_SHA, pid: process.pid }),
      );
      NodeFS.renameSync(file + ".next", file);
    });
  });
}

if (PAC_MAC_TRIAL) {
  // Every trial commit gets a separate home, login, device registration and renderer.
  const root = NodePath.join(
    NodeOS.homedir(),
    ".local",
    "share",
    "pac-mac-trial",
    PAC_MAC_TRIAL_SHA,
  );
  process.env.HOME = NodePath.join(root, "home");
  process.env.T3CODE_HOME = NodePath.join(root, "state");
  process.env.T3CODE_DESKTOP_USER_DATA_DIR = NodePath.join(root, "profile");
  process.env.T3CODE_DEV_SEED = "0";
  process.env.PAC_NODE_CHANNEL_PORT = "0";
  process.env.PAC_CLI_CONFIG = "0";
} else if (PAC_MAC_PREVIEW) {
  // Only the launcher sets this path. Never fall back to an installed App's HOME on a direct launch.
  const root = process.env.PAC_MAC_PREVIEW_ROOT;
  if (root && NodePath.isAbsolute(root)) {
    const binary = NodePath.join(root, "shells", PAC_MAC_PREVIEW_SHA, "Pac.app/Contents/MacOS/Pac");
    if (NodePath.resolve(process.execPath) !== binary) {
      throw new Error("Unexpected PAC Preview executable.");
    }
    process.env.HOME = NodePath.join(root, "home");
    process.env.T3CODE_HOME = NodePath.join(root, "state");
    process.env.T3CODE_DESKTOP_USER_DATA_DIR = NodePath.join(root, "profile");
  } else if (
    process.env.GITHUB_ACTIONS !== "true" ||
    !process.env.T3CODE_HOME ||
    !process.env.T3CODE_DESKTOP_USER_DATA_DIR
  ) {
    throw new Error("Start PAC Preview with scripts/preview-mac.sh.");
  }
}
if (PAC_MAC_PREVIEW || PAC_MAC_TRIAL) {
  delete process.env.VITE_DEV_SERVER_URL;
  delete process.env.PAC_ACCOUNT_TOKEN;
  process.env.T3CODE_DISABLE_AUTO_UPDATE = "true";
  process.env.T3CODE_TELEMETRY_ENABLED = "false";
}

if (PAC_PRODUCT) {
  installCloudflareUpdateRanges();
  // Defaults for the whole process, set before the Effect runtime reads its config.
  if (!process.env.T3CODE_HOME?.trim()) {
    process.env.T3CODE_HOME = NodePath.join(NodeOS.homedir(), PAC_HOME_DIRECTORY_NAME);
  }
  // PAC: PAC never touches the macOS login Keychain. Chromium uses its mock keychain and
  // safeStorage secrets use the local key file (see ElectronSafeStorage).
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Chromium reads the keychain switch before the Effect platform layer starts.
  if (process.platform === "darwin") {
    app.commandLine.appendSwitch("use-mock-keychain");
  }
}
