import type { PacAppViewCommand, PacAppWindowInput } from "@t3tools/pac-bridge";
import { MessageChannelMain, WebContentsView, type BrowserWindow } from "electron";
import { PAC_APP_VIEW_MODE, PAC_APP_VIEW_PORT } from "./ipcChannels.ts";

type Mount = Extract<PacAppViewCommand, { type: "mount" }>;
type Bounds = Extract<PacAppViewCommand, { type: "place" }>["bounds"];

const views = new Map<string, LiveAppView>();

export function liveAppViewFor(input: PacAppWindowInput) {
  if (!input.viewId) return undefined;
  const live = views.get(input.viewId);
  if (
    !live ||
    live.mount.appId !== input.appId ||
    live.mount.environmentId !== input.environmentId
  ) {
    throw new Error("The app view is no longer available.");
  }
  return live;
}

export async function updateAppView(
  owner: BrowserWindow,
  command: PacAppViewCommand,
  hostUrl: string,
  preload: string,
): Promise<string | null> {
  const existing = views.get(command.id);
  if (command.type === "mount") {
    if (existing || !/^[a-f0-9-]{36}$/u.test(command.id)) throw new Error("Invalid app view.");
    const live = new LiveAppView(owner, command, preload);
    views.set(command.id, live);
    try {
      await live.start(hostUrl);
    } catch (error) {
      live.dispose();
      throw error;
    }
  } else if (existing?.owner === owner) {
    if (command.type === "release") existing.dispose();
    else return existing.place(command.bounds, command.capture);
  }
  return null;
}

class LiveAppView {
  readonly owner: BrowserWindow;
  readonly mount: Mount;
  readonly #view: WebContentsView;
  #popup: BrowserWindow | null = null;
  #shown = false;
  #started = false;
  #placement = 0;

  constructor(owner: BrowserWindow, mount: Mount, preload: string) {
    this.owner = owner;
    this.mount = mount;
    const view = new WebContentsView({
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // A parked view keeps its document, but must stop requesting display frames.
        backgroundThrottling: true,
      },
    });
    this.#view = view;
    view.setVisible(false);
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (event) => event.preventDefault());
    view.webContents.on("will-redirect", (event) => {
      if (event.isMainFrame) event.preventDefault();
    });
    view.webContents.once("render-process-gone", () => {
      if (views.get(mount.id) !== this || owner.isDestroyed()) return;
      owner.webContents.send(PAC_APP_VIEW_PORT, mount.id);
      this.dispose();
    });
    owner.webContents.once("destroyed", this.dispose);
    owner.webContents.once("render-process-gone", this.dispose);
    owner.webContents.on("did-start-navigation", this.#onNavigation);
    owner.contentView.addChildView(view);
  }

  #onNavigation = (event: Electron.WebContentsDidStartNavigationEventParams) => {
    if (event.isMainFrame && !event.isSameDocument) this.dispose();
  };

  async start(hostUrl: string) {
    const contents = this.#view.webContents;
    await contents.loadURL(hostUrl);
    if (contents.isDestroyed() || contents.getURL() !== hostUrl)
      throw new Error("Invalid app host.");
    const { port1, port2 } = new MessageChannelMain();
    contents.postMessage(PAC_APP_VIEW_PORT, null, [port1]);
    this.owner.webContents.postMessage(PAC_APP_VIEW_PORT, this.mount.id, [port2]);
    this.#started = true;
    if (this.#popup) contents.send(PAC_APP_VIEW_MODE, true);
  }

  async place(bounds: Bounds, captureStill = true) {
    if (this.#popup) return null;
    const placement = ++this.#placement;
    const view = this.#view;
    if (!bounds) {
      if (!this.#shown) return null;
      this.#shown = false;
      // Native child views sit above every DOM layer. Leave a still underneath menus and splitters.
      const capture = captureStill ? view.webContents.capturePage() : null;
      view.setVisible(false);
      if (!capture) return null;
      const image = await capture.catch(() => null);
      if (
        !image ||
        image.isEmpty() ||
        placement !== this.#placement ||
        view.webContents.isDestroyed()
      )
        return null;
      const scaled =
        image.getSize().width > 1600 ? image.resize({ width: 1600, quality: "better" }) : image;
      return "data:image/jpeg;base64," + scaled.toJPEG(85).toString("base64");
    }
    const zoom = this.owner.webContents.getZoomFactor();
    const { width: w, height: h } = this.owner.getContentBounds();
    const x = Math.round(bounds.x * zoom);
    const y = Math.round(bounds.y * zoom);
    const width = Math.min(w - x, Math.round(bounds.width * zoom));
    const height = Math.min(h - y, Math.round(bounds.height * zoom));
    if (x < 0 || y < 0 || width < 1 || height < 1) {
      view.setVisible(false);
      this.#shown = false;
      return null;
    }
    view.setBounds({ x, y, width, height });
    view.setVisible(true);
    this.#shown = true;
    return null;
  }

  #resize = () => {
    if (!this.#popup || this.#popup.isDestroyed()) return;
    const { width, height } = this.#popup.getContentBounds();
    this.#view.setBounds({ x: 0, y: 0, width, height });
  };

  detach(popup: BrowserWindow) {
    if (this.#popup || views.get(this.mount.id) !== this) throw new Error("App view unavailable.");
    this.#placement++;
    this.#popup = popup;
    this.#shown = false;
    this.owner.contentView.removeChildView(this.#view);
    popup.contentView.addChildView(this.#view);
    if (this.#started) this.#view.webContents.send(PAC_APP_VIEW_MODE, true);
    this.#resize();
    this.#view.setVisible(true);
    popup.on("resize", this.#resize);
    popup.on("focus", this.#focus);
    popup.once("closed", this.#return);
  }

  #focus = () => this.#view.webContents.focus();

  #return = () => {
    this.#popup = null;
    if (this.owner.isDestroyed() || this.#view.webContents.isDestroyed()) return;
    this.#view.setVisible(false);
    this.owner.contentView.addChildView(this.#view);
    if (this.#started) this.#view.webContents.send(PAC_APP_VIEW_MODE, false);
  };

  dispose = () => {
    if (views.get(this.mount.id) !== this) return;
    views.delete(this.mount.id);
    if (!this.owner.isDestroyed()) {
      const contents = this.owner.webContents;
      contents.off("destroyed", this.dispose);
      contents.off("render-process-gone", this.dispose);
      contents.off("did-start-navigation", this.#onNavigation);
      if (!this.#popup) this.owner.contentView.removeChildView(this.#view);
    }
    if (this.#popup && !this.#popup.isDestroyed()) {
      this.#popup.off("closed", this.#return);
      this.#popup.destroy();
    }
    if (!this.#view.webContents.isDestroyed()) this.#view.webContents.close();
  };
}
