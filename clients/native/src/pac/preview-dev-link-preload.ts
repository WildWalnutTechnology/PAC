import { ipcRenderer } from "electron";
import {
  devBrowserUrl,
  hasDevBrowserCredentials,
  isDevBrowserAuthCallback,
} from "@t3tools/pac-contracts";
import { PAC_DEV_LINK_CHANNEL } from "./previewDevLinks.ts";

// Electron's will-navigate omits the HTTP method. Only Navigation API exposes POST form data
// before the request and lets us cancel a link without replacing the source document.
if (window.top === window) {
  window.navigation?.addEventListener("navigate", (event) => {
    if (!event.isTrusted || !event.cancelable || event.defaultPrevented) return;
    const url = devBrowserUrl(event.destination.url);
    if (!url) return;
    if (hasDevBrowserCredentials(url)) {
      event.preventDefault();
      return;
    }
    if (
      (!event.userInitiated && !navigator.userActivation.isActive) ||
      event.formData ||
      event.downloadRequest !== null ||
      event.destination.sameDocument ||
      event.navigationType === "reload" ||
      event.navigationType === "traverse" ||
      isDevBrowserAuthCallback(url)
    )
      return;
    event.preventDefault();
    ipcRenderer.send(PAC_DEV_LINK_CHANNEL, url);
  });
}
