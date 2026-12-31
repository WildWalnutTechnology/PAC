import { ipcRenderer } from "electron";
import { PAC_APP_VIEW_MODE, PAC_APP_VIEW_PORT } from "./ipcChannels.ts";

// Only this isolated preload can reach the port. The iframe has no Electron bridge.
ipcRenderer.once(PAC_APP_VIEW_PORT, (event) => {
  const port = event.ports[0];
  const header = document.querySelector("header");
  if (!header || !port || !document.getElementById("dock")) return;
  port.postMessage({ type: "ready" });
  if (navigator.platform.startsWith("Mac")) header.style.paddingLeft = "84px";
  let frame: HTMLIFrameElement | undefined;
  let origin = "";
  let key = "";
  ipcRenderer.on(PAC_APP_VIEW_MODE, (_, detached: boolean) => {
    header.hidden = !detached;
    if (detached) frame?.focus();
  });
  for (const action of ["dock", "agent", "mcp"]) {
    document.getElementById(action)?.addEventListener("click", () => {
      port.postMessage({ type: action });
    });
  }
  window.addEventListener("message", (message) => {
    if (!frame || message.source !== frame.contentWindow || !origin || message.origin !== origin)
      return;
    const data: unknown = message.data;
    port.postMessage({ type: "message", key, data }, [...message.ports]);
  });
  port.onmessage = ({ data }) => {
    if (data.type === "navigate") {
      frame?.contentWindow?.postMessage({ type: "pac.app.navigate", target: data.target }, origin);
      return;
    }
    if (data.type !== "display") return;
    const url = new URL(data.url);
    if (
      url.protocol !== "http:" ||
      !url.hostname.endsWith(".localhost") ||
      url.username ||
      url.password
    )
      return;
    document.documentElement.style.colorScheme = data.theme;
    header.querySelector("strong")!.textContent = data.title;
    for (const action of ["dock", "agent", "mcp"]) {
      document.getElementById(action)!.textContent = data[action];
    }
    if (key === data.key) return;
    key = data.key;
    origin = url.origin;
    // Revoke the old window's message authority before displaying a fresh ticket.
    frame?.remove();
    frame = document.createElement("iframe");
    frame.onload = () => port.postMessage({ type: "loaded", key: data.key });
    frame.title = data.title;
    frame.allow = data.allow;
    frame.src = url.href;
    document.body.append(frame);
  };
});
