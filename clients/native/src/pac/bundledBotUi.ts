// oxlint-disable effecttsgo/node-builtin-import -- one directory listing at startup, before any page loads.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Electron from "electron";

import { botUiAssets } from "./botUiAssets.ts";

const PREFIX = "/pac/omb/ui/assets/";
const BUNDLE = "pac-omb-ui/assets";

export function installBundledBotUi(root: string, desktopOrigin: string, development: boolean) {
  const client = development ? NodePath.join(root, "node_modules/.cache/pac-desktop") : root;
  let resolveAsset: ReturnType<typeof botUiAssets>;
  try {
    const dir = NodePath.join(client, BUNDLE);
    const names = new Set(NodeFS.readdirSync(dir));
    const index = NodePath.join(dir, "..", "index.html");
    resolveAsset = botUiAssets(
      names,
      NodeFS.existsSync(index) ? NodeFS.readFileSync(index, "utf8") : "",
    );
  } catch {
    return;
  }
  // Vite puts the entry, its modulepreloads, then the stylesheet in the document.
  // Once the entry redirects to PAC, its imports resolve on the desktop origin.
  // Letting the old preloads fill every SSH connection stalls the first chat read.
  const replaced = new WeakSet<Electron.WebFrameMain>();
  Electron.session.defaultSession.webRequest.onBeforeRequest(
    { urls: [`http://127.0.0.1/pac/omb/ui/assets/*`] },
    (details, callback) => {
      if (details.method !== "GET") return callback({});
      const { pathname, origin } = new URL(details.url);
      const name = pathname.startsWith(PREFIX) ? pathname.slice(PREFIX.length) : "";
      const { frame, resourceType } = details;
      const asset = resolveAsset(name, frame?.url ?? "", origin);
      if (frame && resourceType === "script") {
        if (/^index-[\w-]+\.js$/.test(name)) {
          if (asset && asset !== name) replaced.add(frame);
          else replaced.delete(frame);
        } else if (!asset && replaced.has(frame) && /^[\w-]+-[\w-]{8}\.js$/.test(name)) {
          return callback({ cancel: true });
        }
      }
      if (frame && resourceType === "stylesheet") replaced.delete(frame);
      callback(asset ? { redirectURL: `${desktopOrigin}/${BUNDLE}/${asset}` } : {});
    },
  );
  return client;
}
