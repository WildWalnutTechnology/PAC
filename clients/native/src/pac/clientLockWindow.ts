import type * as Electron from "electron";
import type { ClientLockHost } from "./clientLock.ts";
import { msg } from "gt-i18n";

import { m, onLocaleChange } from "../i18n/messages.ts";
import { identifyClientLockWindow } from "./clientLockState.ts";
import { PAC_BASE_NAME } from "./product.ts";

const touchAction = "https://pac-lock.invalid/touch-id";
const quitAction = "https://pac-lock.invalid/quit";
const escapeHtml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const title = () => m(msg("PAC is locked"));
const touchLabel = () => m(msg("Unlock with Touch ID"));
const quitLabel = () => m(msg("Quit"));
const guidance = () => m(msg("To reopen PAC, lock your computer, then unlock it."));
const shortcutFor = (mac: boolean) => (mac ? "Control + Command + Q" : "Win + L");

function promptPage(mac: boolean, biometric: boolean) {
  const shortcut = shortcutFor(mac);
  const instruction = guidance();
  const text = escapeHtml(title());
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${text}</title><style>
:root{color-scheme:light dark;--bg:#fff;--ink:#121214;--muted:#5f5f66;--line:#12121433;--focus:#3b5bff}
@media(prefers-color-scheme:dark){:root{--bg:#18181b;--ink:#f1f3f7;--muted:#a3a3a3;--line:#ffffff52;--focus:#4fd6e8}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;color:var(--ink);background:var(--bg);font:14px/22px Montserrat,MiSans,system-ui,sans-serif;text-align:center}
main{max-width:380px;overflow-wrap:anywhere}
svg{display:block;margin:0 auto 16px;filter:drop-shadow(-8px 8px 12px #5b7cff88) drop-shadow(8px 4px 12px #4fd6e878)}
h1{font-size:18px;line-height:26px;font-weight:600;margin:0}
p{margin:8px 0 12px;color:var(--muted);text-wrap:balance}
kbd{display:inline-block;font:inherit;font-weight:500;font-size:13px;line-height:18px;padding:4px 8px;border:1px solid var(--line);border-radius:6px}
nav{display:flex;justify-content:center;gap:8px;flex-wrap:wrap;margin-top:24px}
a{display:inline-flex;align-items:center;min-height:36px;padding:6px 16px;border:1px solid var(--line);border-radius:999px;color:inherit;text-decoration:none;font-weight:500}
.primary{background:var(--ink);color:var(--bg)}
a:focus-visible{outline:2px solid var(--focus);outline-offset:3px}
a:hover{opacity:.85}
</style></head><body><main>
<svg aria-hidden="true" width="44" height="44" viewBox="0 0 44 44" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
<path d="M13 18v-5a9 9 0 0 1 18 0v5"/><rect x="7" y="18" width="30" height="22" rx="6"/><path d="M22 27v4"/></svg>
<h1>${text}</h1><p>${escapeHtml(instruction)}</p><kbd>${shortcut}</kbd>
<nav><a href="${quitAction}">${escapeHtml(quitLabel())}</a>
${biometric ? `<a class="primary" href="${touchAction}">${escapeHtml(touchLabel())}</a>` : ""}</nav>
</main></body></html>`;
}

interface Options {
  readonly host: ClientLockHost;
  readonly mac: boolean;
  readonly exempt: (window: Electron.BrowserWindow) => void;
  readonly authenticate: () => void;
  readonly exiting: () => boolean;
}

export function createClientLockWindow(options: Options) {
  const { host } = options;
  const previousMenu = host.Menu.getApplicationMenu();
  let window: Electron.BrowserWindow | undefined;
  let page = "";
  let stopped = false;
  let recovery: AbortController | undefined;
  let touch = false;
  try {
    touch = options.mac && host.systemPreferences.canPromptTouchID();
  } catch {
    // A local lock/unlock cycle remains available even without Touch ID.
  }

  const quit = () => host.app.quit();
  const authenticate = () => {
    if (touch && window?.isFocused() && !options.exiting()) options.authenticate();
  };
  const failed = (target: Electron.BrowserWindow) => {
    if (recovery || stopped || options.exiting() || target !== window || target.isDestroyed())
      return;
    const dialog = new AbortController();
    recovery = dialog;
    void host.dialog
      .showMessageBox(target, {
        message: title(),
        detail: guidance() + "\n" + shortcutFor(options.mac),
        buttons: [m(msg("Try again")), quitLabel()],
        cancelId: 1,
        signal: dialog.signal,
      })
      .then(({ response }) => {
        recovery = undefined;
        if (stopped || options.exiting() || target !== window || target.isDestroyed()) return;
        if (response === 1) quit();
        else render();
      })
      .catch(() => {
        recovery = undefined;
      });
  };
  const render = () => {
    if (stopped || options.exiting()) return;
    const submenu: Electron.MenuItemConstructorOptions[] = [];
    if (touch) submenu.push({ label: touchLabel(), click: authenticate });
    submenu.push({ label: quitLabel(), role: "quit" });
    const menu = host.Menu.buildFromTemplate([{ label: PAC_BASE_NAME, submenu }]);
    host.Menu.setApplicationMenu(menu);
    if (!window || window.isDestroyed()) return;
    window.setTitle(title());
    page = "data:text/html;charset=utf-8," + encodeURIComponent(promptPage(options.mac, touch));
    // The restricted menu and the system unlock listener are independent of page loading.
    const target = window;
    const url = page;
    void target.loadURL(url).catch(() => {
      if (page === url) failed(target);
    });
  };
  const unsubscribe = onLocaleChange(render);

  function reveal() {
    if (stopped || options.exiting()) return;
    if (!window || window.isDestroyed()) {
      const target = new host.BrowserWindow({
        width: 460,
        height: 356,
        useContentSize: true,
        title: title(),
        show: false,
        maximizable: false,
        fullscreenable: false,
        resizable: false,
        backgroundColor: host.nativeTheme.shouldUseDarkColors ? "#18181b" : "#ffffff",
        webPreferences: {
          partition: "pac-client-lock",
          javascript: false,
          devTools: false,
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          webviewTag: false,
          disableDialogs: true,
          navigateOnDragDrop: false,
        },
      });
      window = target;
      identifyClientLockWindow(target);
      options.exempt(target);
      const contents = target.webContents;
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("render-process-gone", () => failed(target));
      contents.on("will-redirect", (event) => event.preventDefault());
      contents.on("will-navigate", (event) => {
        event.preventDefault();
        if (
          stopped ||
          options.exiting() ||
          target !== window ||
          !event.isMainFrame ||
          contents.getURL() !== page ||
          !target.isFocused()
        )
          return;
        if (event.url === touchAction) authenticate();
        else if (event.url === quitAction) quit();
      });
      target.on("close", (event) => {
        if (stopped || options.exiting()) return;
        event.preventDefault();
        quit();
      });
      target.once("closed", () => {
        if (window === target) window = undefined;
      });
      render();
    }
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  return {
    reveal,
    stop(restore: boolean) {
      stopped = true;
      recovery?.abort();
      unsubscribe();
      if (restore) host.Menu.setApplicationMenu(previousMenu);
      const target = window;
      window = undefined;
      if (!target || target.isDestroyed()) return;
      if (
        restore &&
        !host.BrowserWindow.getAllWindows().some(
          (other) => other !== target && !other.isDestroyed(),
        )
      ) {
        // At cold start the lock window can be the only one. Closing it now would
        // emit window-all-closed and quit on Windows before bootstrap resumes.
        target.hide();
        const handoff = () => {
          if (!target.isDestroyed()) target.destroy();
        };
        host.app.once("browser-window-created", handoff);
        target.once("closed", () => host.app.removeListener("browser-window-created", handoff));
      } else target.destroy();
    },
  };
}

export const promptForClientUnlock = (host: ClientLockHost) =>
  host.systemPreferences.promptTouchID(m(msg("unlock PAC")));
