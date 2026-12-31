/**
 * PAC's thread-to-desktop bridge for the preview browser. A thread's websites open in the
 * Chrome of its Agent 电脑, and pages served on this computer in the server's headless browser
 * (开发浏览器). A Bot's tabs all open on its own computer.
 */
import {
  botIdFromComputerDesktopId,
  DESKTOP_TERMINAL_THREAD_ID,
  DEV_BROWSER_THREAD_ID,
  hasDevBrowserCredentials,
  isDevBrowserAuthCallback,
  isDevBrowserLocation,
  isDevBrowserUrl,
  WORKSPACE_COMPUTER_DESKTOP_ID,
} from "@t3tools/pac-contracts";
import type { Browser, BrowserContext, CDPSession } from "playwright-core";

type PreviewAccess = "read" | "write" | "interrupt";

export interface PacPreviewBrowser {
  /** The Agent 电脑 whose Chrome holds this thread's preview tabs. */
  desktopId(threadId: string): string | undefined | Promise<string | undefined>;
  /** Starts the thread's Agent 电脑 and returns its Chrome's CDP endpoint, or fails. */
  endpoint(
    threadId?: string,
    expectedBotDesktopId?: string,
  ): string | undefined | Promise<string | undefined>;
  withAgentControl<T>(
    threadId: string,
    run: () => Promise<T>,
    expectedBotDesktopId?: string,
    access?: PreviewAccess,
    operation?: string,
    tabId?: string,
  ): Promise<T>;
  /** Headless tabs need no Agent 电脑, but still obey a person who took over the task. */
  withDevBrowserControl?<T>(
    threadId: string,
    run: () => Promise<T>,
    access: PreviewAccess,
    operation: string,
  ): Promise<T>;
  opened(threadId: string): void | Promise<void>;
  capturePreview?(threadId: string, bytes: Uint8Array, contentType?: string): void;
}

let current: PacPreviewBrowser | undefined;

export function setPacPreviewBrowser(next: PacPreviewBrowser | undefined): void {
  current = next;
}

/** The desktop shell has no preview panel of its own. Keep chat and Bot terminals scoped. */
export function pacTerminalPreviewThread(threadId: string, url: string) {
  return current && threadId === DESKTOP_TERMINAL_THREAD_ID && isDevBrowserUrl(url)
    ? DEV_BROWSER_THREAD_ID
    : threadId;
}

/**
 * The Agent 电脑 for a thread's next preview operation. While the thread still has tabs open in
 * one non-Bot computer, it stays there, even after the thread moves to a Space computer: its
 * tabs, takeover and CDP connection all belong to that Chrome.
 */
export async function pacPreviewDesktopId(
  threadId: string,
  openTabDesktops: Iterable<string | undefined> = [],
) {
  // No desktop means the server's own headless browser.
  if (threadId === DEV_BROWSER_THREAD_ID) return undefined;
  const desktopId = await current?.desktopId(threadId);
  if (!desktopId || botIdFromComputerDesktopId(desktopId)) return desktopId;
  for (const open of openTabDesktops) {
    if (open && !botIdFromComputerDesktopId(open)) return open;
  }
  return desktopId;
}

/** Which browser a page belongs in, unless the agent named one. */
export function pacPreviewBrowserFor(
  url: string | undefined,
  requested?: "chrome" | "dev",
): "chrome" | "dev" | undefined {
  if (requested || !url) return requested;
  return isDevBrowserUrl(url) ? "dev" : "chrome";
}

/** Whether a thread on this computer opens local pages headless. Bots keep one browser. */
export const pacPreviewSplitsBrowsers = (desktopId: string | undefined) =>
  desktopId !== undefined && botIdFromComputerDesktopId(desktopId) === null;

const LINK_WORLD = "pac-dev-links";
const LINK_BINDING = "__pacDevLink";
const OPEN_EVENT = "pac-dev-window-open";

/** A popup's first request precedes Playwright's popup event. Cancel the link in its source
 * document instead, before either a popup or a same-page navigation can reach Chrome. */
export async function installPacDevLinks(cdp: CDPSession, open: (url: string) => Promise<void>) {
  cdp.on("Runtime.bindingCalled", ({ name, payload, executionContextId }) => {
    if (
      name !== LINK_BINDING ||
      !isDevBrowserUrl(payload) ||
      hasDevBrowserCredentials(payload) ||
      isDevBrowserAuthCallback(payload)
    )
      return;
    void open(payload).catch(
      () =>
        cdp
          .send("Runtime.evaluate", {
            contextId: executionContextId,
            expression: "showPacDevLinkError()",
          })
          .catch(() => {}), // The source document may have gone away.
    );
  });
  await cdp.send("Runtime.enable");
  await cdp.send("Runtime.addBinding", { name: LINK_BINDING, executionContextName: LINK_WORLD });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    worldName: LINK_WORLD,
    runImmediately: true,
    source: `(() => {
      if (window !== window.top) return;
      const isLocal = ${isDevBrowserLocation};
      const isCallback = ${isDevBrowserAuthCallback};
      window.showPacDevLinkError = () => {
        const notice = document.createElement("div");
        notice.setAttribute("role", "status");
        notice.popover = "manual";
        notice.textContent = navigator.language.startsWith("zh")
          ? "无法在 DEV 浏览器打开此链接。"
          : "Could not open this link in the DEV browser.";
        document.documentElement.append(notice);
        notice.showPopover();
        setTimeout(() => notice.remove(), 4000);
      };
      let activation;
      function follow(event, url) {
        const page = URL.parse(url);
        if (!page || !isLocal(page)) return;
        if (page.username || page.password) {
          event.preventDefault();
          return showPacDevLinkError();
        }
        if (page.origin === location.origin || isCallback(page.href)) return;
        event.preventDefault();
        activation = undefined;
        ${LINK_BINDING}(page.href);
      }
      function start(event) {
        if (event.isTrusted && event.cancelable && !event.altKey && event.button <= 1)
          activation = new WeakRef(event);
      }
      function click(event) {
        if (activation?.deref() !== event || !event.isTrusted || event.defaultPrevented) return;
        const link = event.composedPath().find(node => node instanceof HTMLAnchorElement);
        if (!link || !link.href || link.hasAttribute("download")) return;
        const target = link.target || document.querySelector("base[target]")?.target;
        if (target && Array.from(window.frames).includes(window.frames[target])) return;
        follow(event, link.href);
      }
      window.addEventListener("click", start, true);
      window.addEventListener("auxclick", start, true);
      window.addEventListener("click", click);
      window.addEventListener("auxclick", click);
      window.addEventListener("${OPEN_EVENT}", event => {
        const click = activation?.deref();
        if (click?.isTrusted && click.eventPhase !== Event.NONE && event.cancelable &&
            typeof event.detail === "string") follow(event, event.detail);
      });
    })()`,
  });
  // A page script cannot call the isolated binding. Its popup intent is accepted once, only
  // while Chrome is dispatching the original trusted click, never on a timer or a synthetic click.
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    runImmediately: true,
    source: `(() => {
      if (window !== window.top) return;
      const isLocal = ${isDevBrowserLocation};
      window.open = new Proxy(window.open, {
        apply(open, receiver, args) {
          const [url, target] = args;
          const page = typeof url === "string" && URL.parse(url, document.baseURI);
          if (page && isLocal(page) && !(target && Array.from(frames).includes(frames[target])) &&
              !window.dispatchEvent(new CustomEvent("${OPEN_EVENT}", { detail: page.href, cancelable: true })))
            return null;
          return Reflect.apply(open, receiver, args);
        }
      });
    })()`,
  });
}

/** The first snapshot must keep Electron from claiming a dev tab, even before it has a URL. */
export async function pacPreviewStartsInDevBrowser(
  threadId: string,
  url: string | undefined,
  reserved?: { readonly id: string | undefined },
  restoreDev = false,
): Promise<boolean> {
  if (!current) return false;
  if (threadId === DEV_BROWSER_THREAD_ID) return true;
  // Agent opens and popups already chose their browser, including explicit Chrome overrides.
  if (reserved) return reserved.id === undefined;
  return (
    (restoreDev || pacPreviewBrowserFor(url) === "dev") &&
    pacPreviewSplitsBrowsers(await pacPreviewDesktopId(threadId))
  );
}

/** Choose the browser before taking control. A rejected local navigation must not open Chrome. */
export async function pacPreviewRoute(
  request: {
    readonly threadId: string;
    readonly url: string | undefined;
    readonly browser: "chrome" | "dev" | undefined;
    readonly pinned: boolean;
    readonly newTab: boolean;
  },
  openTabDesktops: Iterable<string | undefined>,
  findTab: (
    desktopId: string | undefined,
    includePending: boolean,
  ) => Promise<{ readonly pacBotDesktop: string | undefined } | undefined>,
) {
  const computer = await pacPreviewDesktopId(request.threadId, openTabDesktops);
  if (!pacPreviewSplitsBrowsers(computer))
    return {
      desktopId: computer,
      headless: await pacPreviewStartsInDevBrowser(request.threadId, undefined),
    };
  const { url, browser, pinned } = request;
  const wanted = pacPreviewBrowserFor(url, browser);
  const tab = await findTab(computer, pinned && wanted !== undefined);
  // Never retarget a named tab. A dev tab can follow a redirect to a public login page.
  if (pinned && tab) {
    if ((wanted === "dev" && tab.pacBotDesktop) || (browser === "chrome" && !tab.pacBotDesktop))
      return {
        conflict: `This tab belongs to a different browser. Call preview_open without tabId, with browser="${wanted}" and open=true.`,
      };
    return { desktopId: tab.pacBotDesktop, headless: !tab.pacBotDesktop };
  }
  const destination = wanted ?? (request.newTab ? "chrome" : undefined);
  const headless = destination ? destination === "dev" : tab !== undefined && !tab.pacBotDesktop;
  return { desktopId: headless ? undefined : (tab?.pacBotDesktop ?? computer), headless };
}

/** Whether two tabs of one thread belong to the same agent's work. A Bot's never mix with others. */
export const pacPreviewSharesTabs = (left: string | undefined, right: string | undefined) =>
  left === right || (!botIdFromComputerDesktopId(left) && !botIdFromComputerDesktopId(right));

/** Whether idle tabs in this computer stay open. A Bot's computer sleeps as a whole. */
export function pacPreviewDesktopKeepsIdleTabs(desktopId: string | undefined) {
  return botIdFromComputerDesktopId(desktopId) !== null;
}

/** A tab stays in the Chrome it opened in. Only a Bot's ownership change must stop it. */
export function assertPacPreviewDesktop(actual: string | undefined, expected: string | undefined) {
  if (actual === expected) return;
  if (botIdFromComputerDesktopId(actual) || botIdFromComputerDesktopId(expected))
    throw new Error("此标签页所属的电脑已变化。请在 Bot 自己的电脑重新打开页面。");
}

const previewAccess = (operation: string, readOnly: boolean): PreviewAccess =>
  readOnly ? "read" : operation === "dialog" || operation === "close" ? "interrupt" : "write";

export function withPacDevBrowserControl<T>(
  threadId: string,
  run: () => Promise<T>,
  operation: string,
  readOnly: boolean,
) {
  return (
    current?.withDevBrowserControl?.(
      threadId,
      run,
      previewAccess(operation, readOnly),
      operation,
    ) ?? run()
  );
}

export function withPacPreviewAgentControl<T>(
  threadId: string,
  run: () => Promise<T>,
  desktopId: string | undefined,
  operation: string,
  readOnly: boolean,
  tabId?: string,
) {
  if (!current) {
    assertPacPreviewDesktop(undefined, desktopId);
    return run();
  }
  return current.withAgentControl(
    threadId,
    run,
    desktopId ?? WORKSPACE_COMPUTER_DESKTOP_ID,
    previewAccess(operation, readOnly),
    operation,
    tabId,
  );
}

/** Feed a server-side browser screenshot into the owning Space's live thumbnail preview. */
export function reportPacPreviewImage(
  isolationKey: string | undefined,
  bytes: Uint8Array,
  contentType = "image/jpeg",
): void {
  const threadId = isolationKey?.split("\u0000")[0];
  if (threadId) current?.capturePreview?.(threadId, bytes, contentType);
}

export function pacPreviewBrowserEndpoint(isolationKey?: string, expectedBotDesktopId?: string) {
  return current?.endpoint(isolationKey?.split("\u0000")[0], expectedBotDesktopId);
}

/** The server keys isolated preview contexts as `<threadId>\0<tabId>`. */
export function notePacPreviewPage(isolationKey?: string) {
  const threadId = isolationKey?.split("\u0000")[0];
  if (threadId) return current?.opened(threadId);
}

/** Owns Playwright connections to supervised Chrome instances. The default context belongs to the desktop. */
export class PacPreviewContexts {
  private readonly browsers = new Map<string, Promise<Browser>>();

  private readonly connect: (endpoint: string) => Promise<Browser>;

  constructor(connect: (endpoint: string) => Promise<Browser>) {
    this.connect = connect;
  }

  private browserFor(endpoint: string) {
    const cached = this.browsers.get(endpoint);
    if (cached) return cached;
    const forget = () => {
      if (this.browsers.get(endpoint) === pending) this.browsers.delete(endpoint);
    };
    const pending = this.connect(endpoint).then((browser) => {
      browser.on("disconnected", forget);
      return browser;
    });
    this.browsers.set(endpoint, pending);
    void pending.catch(forget);
    return pending;
  }

  /** The tab's context in its Agent 电脑: the desktop's own profile, or a fresh one for incognito. */
  async forDesktop(
    threadId: string,
    expectedDesktopId: string,
    incognito: boolean,
  ): Promise<BrowserContext> {
    const endpoint = await pacPreviewBrowserEndpoint(threadId, expectedDesktopId);
    if (!endpoint) throw new Error("Agent 电脑的 Chrome 尚未就绪。");
    const browser = await this.browserFor(endpoint);
    if (incognito) return browser.newContext({ viewport: null });
    const context = browser.contexts()[0];
    if (!context) throw new Error("Agent 电脑的 Chrome 没有可用的浏览器会话。");
    return context;
  }

  async close() {
    // connectOverCDP's close disconnects the transport. The supervisor owns the Chrome process.
    await Promise.allSettled([...this.browsers.values()].map(async (cdp) => (await cdp).close()));
    this.browsers.clear();
  }
}
