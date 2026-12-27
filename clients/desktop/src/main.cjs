const { app, BrowserWindow, WebContentsView, ipcMain, session, Menu } = require("electron");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { connect, originOf, readServers, writeServers } = require("./connection.cjs");

const launcher = pathToFileURL(join(__dirname, "index.html")).href;
const dataFile = join(app.getPath("userData"), "servers.json");
const preferences = {
  nodeIntegration: false,
  sandbox: true,
  contextIsolation: true,
  spellcheck: false,
};
let window;
let workspace;
let pending = false;
const barHeight = 44;

function workspaceSession(entry) {
  const isolated = session.fromPartition("persist:aco-" + entry.id);
  const origin = originOf(entry.port);
  const socket = origin.replace(/^http:/, "ws:");
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  // HTTP cookies are not port-scoped. Keep local requests in this server's tunnel.
  isolated.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url);
    const local = url.origin === origin || url.origin === socket;
    const remote = url.protocol === "https:" && url.hostname !== "127.0.0.1";
    const internal = ["blob:", "data:", "about:"].includes(url.protocol);
    callback({
      cancel:
        details.resourceType === "mainFrame"
          ? url.origin !== origin
          : !(local || remote || internal),
    });
  });
  return isolated;
}

function resize() {
  if (!workspace || !window || window.isDestroyed()) return;
  const [width, height] = window.getContentSize();
  workspace.setBounds({ x: 0, y: barHeight, width, height: Math.max(height - barHeight, 0) });
}

function leave() {
  if (!workspace) return;
  window.contentView.removeChildView(workspace);
  workspace.webContents.close({ waitForBeforeUnload: false });
  workspace = null;
}

async function enter(entry) {
  leave();
  const origin = originOf(entry.port);
  // Only the local launcher has a preload. The remote workspace never receives native IPC.
  const view = new WebContentsView({
    webPreferences: { ...preferences, session: workspaceSession(entry) },
  });
  const web = view.webContents;
  web.setWindowOpenHandler(() => ({ action: "deny" }));
  web.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  web.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  try {
    await web.loadURL(origin);
    window.contentView.addChildView(view);
    workspace = view;
    resize();
    web.focus();
  } catch {
    if (!web.isDestroyed()) web.close();
    throw new Error("offline");
  }
}

const actions = {
  list: () => readServers(dataFile).map(({ id, name, port }) => ({ id, name, port })),
  back: () => leave(),
  async open({ id, name, link }) {
    const servers = readServers(dataFile);
    const saved = servers.find((entry) => entry.id === id);
    if (!saved && id) throw new Error("invalid");
    const entry = await connect({ saved, name, link }, servers, workspaceSession);
    if (link) writeServers(dataFile, [entry, ...servers.filter((item) => item.id !== entry.id)]);
    await enter(entry);
    return entry.name;
  },
  async remove({ id }) {
    const servers = readServers(dataFile);
    const entry = servers.find((item) => item.id === id);
    if (!entry || workspace) throw new Error("invalid");
    const scope = workspaceSession(entry);
    await scope.closeAllConnections();
    await scope.clearData();
    await scope.cookies.flushStore();
    writeServers(
      dataFile,
      servers.filter((item) => item !== entry),
    );
  },
};

for (const [name, action] of Object.entries(actions)) {
  ipcMain.handle("servers:" + name, async (event, payload) => {
    if (
      pending ||
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame.url !== launcher
    ) {
      return { error: "invalid" };
    }
    pending = true;
    try {
      return { result: await action(payload) };
    } catch (error) {
      const known = ["invalid", "expired", "name", "offline", "mismatch", "inUse", "storage"];
      return { error: known.includes(error.message) ? error.message : "offline" };
    } finally {
      pending = false;
    }
  });
}

function launch() {
  window = new BrowserWindow({
    title: "PAC Community",
    width: 1190,
    height: 780,
    minWidth: 700,
    minHeight: 570,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    backgroundColor: "#111113",
    autoHideMenuBar: true,
    icon: join(__dirname, "../art/pac.png"),
    webPreferences: { ...preferences, preload: join(__dirname, "preload.cjs") },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.on("resize", resize);
  window.on("close", leave);
  window.on("closed", () => {
    window = null;
  });
  window.loadURL(launcher);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("window-all-closed", () => app.quit());
  app.whenReady().then(() => {
    const menu = [{ role: "editMenu" }, { role: "windowMenu" }];
    if (process.platform === "darwin") menu.unshift({ role: "appMenu" });
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
    launch();
  });
}
