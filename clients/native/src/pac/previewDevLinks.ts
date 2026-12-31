import {
  devBrowserUrl,
  hasDevBrowserCredentials,
  isDevBrowserAuthCallback,
} from "@t3tools/pac-contracts";

export const PAC_DEV_LINK_CHANNEL = "pac:preview-dev-link";

/** Only the preview's own isolated preload can ask to open a link in its Work thread. */
export function previewDevLinks(open: (url: string) => void) {
  function windowOpenAction(details: Pick<Electron.HandlerDetails, "url" | "postBody">) {
    const url = devBrowserUrl(details.url);
    if (!url) return undefined;
    if (hasDevBrowserCredentials(url)) return "deny";
    if (details.postBody) return undefined;
    if (isDevBrowserAuthCallback(url)) return "popup";
    open(url);
    return "deny";
  }

  function attach(contents: Electron.WebContents) {
    const ipc = contents.ipc;
    const onLink = (event: Electron.IpcMainEvent, raw: unknown) => {
      if (event.senderFrame !== contents.mainFrame || typeof raw !== "string") return;
      const url = devBrowserUrl(raw);
      if (url && !hasDevBrowserCredentials(url) && !isDevBrowserAuthCallback(url)) open(url);
    };
    ipc.on(PAC_DEV_LINK_CHANNEL, onLink);
    return () => ipc.off(PAC_DEV_LINK_CHANNEL, onLink);
  }

  return { attach, windowOpenAction };
}
