import { useSyncExternalStore } from "react";

import { observeResize } from "~/lib/observeResize";
import { isPacApiError, type PacApi } from "../api";
import { invalidateBotSession, openBotSession, watchBotReload } from "./botSession";
import { takeReloadDocument } from "./botReload";
import { startBotOpeningReads } from "./botOpeningReads";
import {
  invalidatePacRead,
  pacApiScope,
  pacCache,
  pacCacheKey,
  pacReadName,
} from "../cache/pacCache";
import {
  connectBotApp,
  currentBotRoster,
  highlightBot,
  notifyBotUnreadStale,
  pickInBotMenu,
  setBotRoster,
  setLiveBotUnreadCount,
  showBotRosterOf,
  type BotRosterItem,
} from "./botRoster";

/**
 * The Bot app's frame, kept for the whole visit. Leaving the BOTS view parks the frame off
 * screen instead of closing it, so coming back shows the app as it was, without loading it again
 * over the link to the computer. On phones the frame never changes parents, even on WebKit
 * without moveBefore. The viewport and local composer are positioned over the route's slot.
 */
/** Which session of the Bot app fits this window: computer, language, layout. */
export function botFrameKey(input: {
  readonly place: string | null;
  readonly locale: string;
  readonly roster: boolean;
}) {
  return JSON.stringify([input.place, input.locale, input.roster]);
}

export interface BotFrameState {
  readonly key: string;
  readonly origin: string | null;
  readonly loaded: boolean;
  /** The app has started and reported: its page is drawn. */
  readonly ready: boolean;
  /** The phone app has removed the embedded toolbar and supplies its own. */
  readonly hostBar?: boolean;
  /** A modal confined to the child document needs to cover the host controls too. */
  readonly phoneModal?: boolean;
  /** Only updated ACO pages can return directly to the phone roster. */
  readonly phoneNavigation?: boolean;
  readonly failed: {
    readonly message: string;
    readonly missing: boolean;
    readonly retry: () => void;
  } | null;
  /** The app's names for its own panel tabs, once it shows PAC's switch and tabs. */
  readonly tabs: { readonly details: string; readonly library: string } | null;
  /** The app's own panel is open. */
  readonly panelOpen: boolean;
  /** The inspector has rendered its toolbar, even if its body is too wide for a desktop tab. */
  readonly panelMounted?: boolean;
  readonly resizablePanel: boolean;
  readonly panelBody: { top: number; width: number } | null;
  readonly selection: { readonly id: string; readonly name: string } | null;
}

export interface BotFrameRequest {
  readonly warmup?: boolean;
  readonly onSessionOpened?: () => void;
  readonly api: PacApi;
  readonly key: string;
  readonly botId: string | undefined;
  readonly theme: string;
  readonly avatarStyle?: string;
  readonly conversation?: { bot: string; thread?: string | undefined };
  readonly locale: string;
  readonly roster: boolean;
  readonly title: string;
}

type Element2 = Element & { moveBefore?: (node: Node, child: Node | null) => void };
const canMove = typeof Element !== "undefined" && "moveBefore" in Element.prototype;

let state: BotFrameState | null = null;
let element: HTMLIFrameElement | null = null;
let opening: AbortController | null = null;
let resumedRequest: BotFrameRequest | null = null;
let disconnect: (() => void) | null = null;
let threadLinks = false;
let botLinks = false;
let targetId: string | null = null;
// A bot may have several live conversations. Until this exact link is resolved, a
// report from the previously visible thread must never activate the local editor.
let linkTarget: BotFrameRequest | null = null;
let queuedLink = false;
let resumeId: string | null = null;
let resuming = false;
let navigation: { controller: AbortController; report?: MessageEvent } | null = null;
let selectionTimer: number | undefined;

// The frame keeps reporting the live editor even while parked. Reuse its last
// placement on the first render, without persisting it or waiting for a probe.
let editor: MessageEvent | null = null;
const editorListeners = new Set<() => void>();

function setEditor(next: MessageEvent | null) {
  if (next === editor) return;
  editor = next;
  for (const notify of editorListeners) notify();
}

function subscribeEditor(notify: () => void) {
  editorListeners.add(notify);
  if (!editor) postToBotFrame({ type: "bot-composer", action: "probe" });
  return () => editorListeners.delete(notify);
}

export function useBotEditorReport(origin: string) {
  return useSyncExternalStore(subscribeEditor, () => (editor?.origin === origin ? editor : null));
}

// Keep stale reports from a previous conversation out of both the sidebar and the editor.
function waitForBot(id: string | null, request?: BotFrameRequest) {
  targetId = id;
  linkTarget = request?.conversation || request?.botId ? request : null;
  queuedLink = false;
  setEditor(null);
  highlightBot(id);
  update({ ready: false, failed: null, selection: null });
  armSelectionTimeout();
}

function selectionFailed(retry: () => void) {
  update({ ready: false, selection: null, failed: { missing: false, message: "", retry } });
}

function armSelectionTimeout() {
  window.clearTimeout(selectionTimer);
  // The document and its scripts can take longer than the selection timeout.
  // Start the clock only when the page has loaded or the app has spoken.
  if ((state?.ready && !targetId) || (!state?.loaded && !disconnect)) return;
  // Do not leave a stale link or an older, silent app behind a permanent skeleton.
  selectionTimer = window.setTimeout(() => {
    if (linkTarget) {
      const request = linkTarget;
      navigation?.controller.abort();
      navigation = null;
      // An older document may not listen for thread links. Try the real URL once,
      // then show a retry instead of exposing another conversation on timeout.
      if (queuedLink) startBotFrame(request);
      else selectionFailed(() => startBotFrame(request));
      return;
    }
    if (targetId && !resuming && !state?.ready) {
      const id = targetId;
      selectionFailed(() => openLinkedBot(id));
      return;
    }
    highlightBot(state?.selection?.id ?? null);
    confirmed();
  }, 10_000);
}

function confirmed() {
  window.clearTimeout(selectionTimer);
  targetId = null;
  linkTarget = null;
  queuedLink = false;
  resumeId = null;
  resuming = false;
  if (!state?.ready) update({ ready: true });
  flushNewBot();
}

/** What the Bot app answers to `requestBotAppNewBot`. */
export type BotAppNewBotReply =
  | { readonly request: string; readonly created: string }
  | { readonly request: string; readonly failed: string }
  | { readonly request: string; readonly legacy: true };

// Space and a workspace's + make a Bot with the app's own New bot. The request waits until
// the app has reported its roster and settled the opening selection: a late resume would
// otherwise reopen the previous Bot over the new one.
let newBotRequest: { scope: string; request: string; at: number } | null = null;
// Whether this document runs New bot for PAC; null until it reports its roster.
let rosterNewBot: boolean | null = null;
const newBotReplies = new Set<(reply: BotAppNewBotReply) => void>();

export function requestBotAppNewBot(scope: string, request: string) {
  newBotRequest = { scope, request, at: Date.now() };
  flushNewBot();
}

export function onBotAppNewBot(listener: (reply: BotAppNewBotReply) => void) {
  newBotReplies.add(listener);
  return () => newBotReplies.delete(listener);
}

/** Whether the live app for `scope` lacks New bot requests; false while that is unknown. */
export function botAppLacksNewBot(scope: string) {
  return currentScope === scope && !!disconnect && rosterNewBot === false;
}

function flushNewBot() {
  const pending = newBotRequest;
  if (!pending) return;
  if (Date.now() - pending.at > 120_000) {
    newBotRequest = null;
    return;
  }
  if (pending.scope !== currentScope || !disconnect || rosterNewBot === null) return;
  if (targetId || navigation || !state?.ready) return;
  newBotRequest = null;
  if (rosterNewBot) postToBotFrame({ type: "new-bot", request: pending.request });
  else {
    // An older Bot app: open its New chat panel, the BOTS page's own +.
    postToBotFrame({ type: "create" });
    for (const listener of newBotReplies) listener({ request: pending.request, legacy: true });
  }
}

let parking: HTMLDivElement | null = null;
let revealFrame = 0;
let warming: number | undefined;
let lastSize = { width: 0, height: 0 };
const listeners = new Set<() => void>();

// WKWebView composites the child document independently. Block its pixels as well
// as its input before moving it on screen. Let the target finish its first layout
// before revealing it, including when a parked document replies synchronously.
function setPhoneFrameReady(frame: HTMLIFrameElement, ready: boolean) {
  window.cancelAnimationFrame(revealFrame);
  frame.inert = !ready;
  if (!ready) {
    frame.style.visibility = "hidden";
    return;
  }
  if (frame.style.visibility !== "hidden") return;
  revealFrame = window.requestAnimationFrame(() => {
    revealFrame = window.requestAnimationFrame(() => {
      if (frame === element && state?.ready) frame.style.visibility = "";
    });
  });
}

function update(next: Partial<BotFrameState>) {
  if (!state) return;
  state = { ...state, ...next };
  // The previous editor can still receive focus through the keyboard while its
  // replacement loads. Keep only the local draft interactive until confirmation.
  if (element && next.ready !== undefined && parking?.hasAttribute("data-pac-phone-bot-surface")) {
    setPhoneFrameReady(element, next.ready);
  }
  for (const listener of listeners) listener();
}

function parkingLot(): HTMLDivElement {
  if (parking?.isConnected) return parking;
  parking = document.createElement("div");
  parking.setAttribute("aria-hidden", "true");
  parking.inert = true;
  parking.dataset.pacBotParking = "";
  parking.style.cssText =
    "position:fixed;top:0;left:-30000px;visibility:hidden;pointer-events:none;overflow:hidden;";
  document.body.append(parking);
  return parking;
}

function sizeParking(phone = false) {
  const lot = parkingLot();
  // Until the BOTS view has been seen, guess its size: the window less PAC's rail and sidebar.
  if (lot.hasAttribute("data-pac-phone-bot-surface")) return lot;
  const width = phone
    ? window.innerWidth
    : lastSize.width || Math.max(480, window.innerWidth - 395);
  const height = lastSize.height || window.innerHeight;
  lot.style.width = `${width}px`;
  lot.style.height = `${height}px`;
  return lot;
}

// Chromium can defer cross-origin scripts in a frame entirely outside the
// viewport until the first click. Give the inert frame a viewport only while
// it starts, then park it offscreen again so idle animations can be throttled.
function warmViewport(lot: HTMLDivElement) {
  if (!lot.inert) return;
  Object.assign(lot.style, { left: "0", visibility: "visible", opacity: "0", zIndex: "-1" });
  warming = window.setTimeout(finishWarmup, 10_000);
}

function finishWarmup() {
  if (warming === undefined) return;
  window.clearTimeout(warming);
  warming = undefined;
  if (parking?.inert) {
    Object.assign(parking.style, {
      left: "-30000px",
      visibility: "hidden",
      opacity: "",
      zIndex: "",
    });
  }
}

/** Drops the frame and its session, e.g. when the computer, language or layout changes. */
export function closeBotFrame() {
  finishWarmup();
  restoreMenuFrame();
  window.cancelAnimationFrame(revealFrame);
  navigation?.controller.abort();
  navigation = null;
  window.clearTimeout(selectionTimer);
  targetId = null;
  linkTarget = null;
  queuedLink = false;
  resumeId = null;
  resuming = false;
  threadLinks = false;
  botLinks = false;
  opening?.abort();
  opening = null;
  resumedRequest = null;
  rosterNewBot = null;
  disconnect?.();
  disconnect = null;
  setEditor(null);
  element?.remove();
  element = null;
  state = null;
  for (const listener of listeners) listener();
}

// A cached mapping is only a loading hint. A PAC id may now name another Bot.
function botHint(api: PacApi, botId: string) {
  const scope = pacApiScope(api);
  const cached = scope ? pacCache.read(pacCacheKey(scope, pacReadName("/pac/omb/bots"))) : null;
  const list = cached?.data as { bots?: { botId: string; homeId?: string }[] } | undefined;
  return Array.isArray(list?.bots)
    ? list.bots.find((bot) => bot.botId === botId)?.homeId
    : undefined;
}

function openLinkedBot(id: string, request?: BotFrameRequest) {
  if (state?.selection?.id !== id || targetId) waitForBot(id, request);
  else {
    highlightBot(id);
    confirmed();
    return;
  }
  if (request && !request.roster && botLinks) {
    postToBotFrame({ type: "open-bot", bot: id });
  } else {
    postToBotFrame({ type: "open", id });
  }
}

async function verifyBot(request: BotFrameRequest) {
  const controller = new AbortController();
  navigation = { controller };
  resuming = false;
  resumeId = null;
  waitForBot(null, request);
  try {
    const { bots } = await request.api.get<{ bots: { botId: string; homeId?: string }[] }>(
      "/pac/omb/bots",
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    const report = navigation.report;
    navigation = null;
    const matches = bots.filter((bot) => bot.botId === request.botId);
    const id = matches[0]?.homeId;
    // Older ACO versions expose the mapping only in a targeted session link.
    if (!id) return startBotFrame(request);
    if (matches.length !== 1 || bots.filter((bot) => bot.homeId === id).length !== 1)
      return selectionFailed(() => openBotFrame(request));
    openLinkedBot(id, request);
    // Opening the already active Bot may not trigger a second selection report.
    if (report) onMessage(report);
    postToBotFrame({ type: "bot-composer", action: "probe" });
  } catch {
    if (!controller.signal.aborted) startBotFrame(request);
  }
}

export function openBotFrame(request: BotFrameRequest) {
  if (request.warmup && state?.key === request.key) return;
  const { api, botId, conversation } = request;
  if (state?.key === request.key && !state.failed) {
    if (!botId && !conversation) return;
    navigation?.controller.abort();
    navigation = null;
    if (conversation && element) {
      const { bot, thread } = conversation;
      if (
        state.ready &&
        !targetId &&
        (thread ? editor?.data.id === "bot:" + bot + ":" + thread : state.selection?.id === bot)
      ) {
        if (!request.roster) {
          postToBotFrame({ type: "phone-show" });
          element.contentWindow?.focus();
        }
        return;
      }
      if (!thread && request.roster && threadLinks) {
        openLinkedBot(bot, request);
        return;
      }
      // A click can race the first document. Wait for its link listener instead
      // of downloading the app again. Legacy documents still use the URL.
      if ((thread ? threadLinks : botLinks) || (!disconnect && (thread || !request.roster))) {
        resumeId = null;
        resuming = false;
        waitForBot(bot, request);
        queuedLink = true;
        sendQueuedLink();
        return;
      }
    }
    if (conversation) return startBotFrame(request);
    if (botId && (request.roster || botLinks)) {
      if (resuming && !disconnect) {
        // Keep the in-flight session and document. Check the binding when the app connects.
        resumeId = botHint(api, botId) ?? null;
        waitForBot(resumeId, request);
        return;
      }
      if (!disconnect) return startBotFrame(request);
      void verifyBot(request);
      return;
    }
  }
  startBotFrame(request);
}

function sendQueuedLink() {
  const link = linkTarget?.conversation;
  if (!queuedLink || !link || !(link.thread ? threadLinks : botLinks)) return;
  queuedLink = false;
  postToBotFrame(
    link.thread ? { type: "open-thread", ...link } : { type: "open-bot", bot: link.bot },
  );
}

function selectedBot() {
  const { items, selected } = currentBotRoster();
  return items.some((item) => item.id === selected && item.kind === "bot") ? selected : null;
}

function configureDocument(
  url: URL,
  request: Pick<BotFrameRequest, "theme" | "avatarStyle" | "locale" | "roster">,
  selected: string | null,
) {
  if (selected) url.searchParams.set("pacResume", selected);
  if (request.avatarStyle) url.searchParams.set("pacAvatarStyle", request.avatarStyle);
  url.searchParams.set("pacTheme", request.theme);
  url.searchParams.set("pacLocale", request.locale);
  if (request.roster) url.searchParams.set("pacRoster", "1");
  else {
    url.searchParams.set("pacPhone", "1");

  }
}

function startBotFrame(request: BotFrameRequest) {
  closeBotFrame();
  state = {
    key: request.key,
    origin: null,
    loaded: false,
    ready: false,
    failed: null,
    tabs: null,
    panelOpen: false,
    resizablePanel: false,
    panelBody: null,
    selection: null,
  };
  for (const listener of listeners) listener();
  const abort = new AbortController();
  opening = abort;
  const { api } = request;
  resuming = !request.botId && !request.conversation && request.roster;
  resumeId = resuming ? selectedBot() : null;
  const initialId = request.conversation?.bot ?? resumeId;
  highlightBot(initialId ?? null);
  void openBotSession(api, abort.signal, request.botId)
    .then((opened) => {
      if (abort.signal.aborted) return;
      const url = new URL(opened.path + (opened.query ?? ""), api.connection.baseUrl);
      if (request.conversation) {
        url.searchParams.set("bot", request.conversation.bot);
        if (request.conversation.thread)
          url.searchParams.set("thread", request.conversation.thread);
      }
      const linked = url.searchParams.get("bot");
      if (request.botId && !linked) return selectionFailed(() => startBotFrame(request));
      configureDocument(url, request, resumeId);
      if (!linkTarget && (linked || resumeId)) waitForBot(linked || resumeId, request);
      const lot = sizeParking(!request.roster);
      const early = opened.resumed ? takeReloadDocument(opened, url, lot, abort.signal) : null;
      if (opened.resumed) resumedRequest = request;
      const frame = early?.frame ?? document.createElement("iframe");
      frame.title = request.title;
      frame.allow = "clipboard-read; clipboard-write; fullscreen";
      frame.className = "h-full min-h-0 w-full min-w-0 flex-1 border-0 bg-background";
      frame.dataset.pacBotFrame = "";
      if (parking?.hasAttribute("data-pac-phone-bot-surface")) setPhoneFrameReady(frame, false);
      const origin = url.origin;
      const loaded = () => {
        if (element !== frame) return;
        if (request.roster && !request.botId && !request.conversation)
          void watchBotReload(api, pacApiScope(api)).catch(() => {});
        restoreMenuFrame();
        // A page loaded again listens again: the app's first report reconnects it.
        if (state?.loaded) {
          disconnect?.();
          disconnect = null;
          setEditor(null);
          // WebKit can fire load after the Bot drawer has already reported its editor.
          // Ask the active document for a fresh measurement without replaying a draft.
          postToBotFrame({ type: "bot-composer", action: "probe" });
        }
        update({ loaded: true });
        armSelectionTimeout();
      };
      frame.addEventListener("load", loaded);
      if (!early) {
        if (url.origin === new URL(api.connection.baseUrl).origin) {
          startBotOpeningReads(frame, url, abort.signal);
        }
        frame.src = url.toString();
      }
      element = frame;
      if (request.warmup) warmViewport(lot);
      if (!early) lot.prepend(frame);
      update({ origin });
      if (early?.loaded) loaded();
      if (early) for (const report of early.messages) onMessage(report);
      if (!abort.signal.aborted) request.onSessionOpened?.();
    })
    .catch((error: unknown) => {
      if (abort.signal.aborted) return;
      opening = null;
      update({
        failed: {
          retry: () => startBotFrame(request),
          message: error instanceof Error ? error.message : String(error),
          // An older ACO has no such route; one without the app's files answers "unavailable".
          missing: isPacApiError(error) && (error.status === 404 || error.status === 503),
        },
      });
    });
}

/**
 * Reparenting an iframe on WKWebView discards the document, its socket and its scroll
 * position. Instead, put its existing container over the phone slot for this visit.
 * The local composer portals into the same stacking context, including while typing.
 */
export function presentPhoneBot(slot: HTMLElement) {
  finishWarmup();
  const lot = parkingLot();
  const measure = () => {
    const rect = slot.getBoundingClientRect();
    const html = document.documentElement;
    // The slot moves with #root, but the portal is its sibling. A keyboard
    // resize during a drag must not bake the drawer transform into its layout.
    const root =
      html.dataset.pacIos === "phone" && document.querySelector("[data-phone-session-drawer]")
        ? slot.closest<HTMLElement>("#root")
        : null;
    const page = root?.getBoundingClientRect();
    const scale = root && page?.width && root.offsetWidth ? page.width / root.offsetWidth : 1;
    const top = (rect.top - (page?.top ?? 0)) / scale;
    const width = rect.width / scale;
    const height = rect.height / scale;
    // A phone push translates the page transiently. A Duo's asymmetric inset
    // and companion list are permanent, including when both panes have equal size.
    const left = html.hasAttribute("data-pac-duo")
      ? (rect.left - (page?.left ?? 0)) / scale
      : Math.max(0, (html.clientWidth - width) / 2);
    lot.style.setProperty("--pac-bot-drawer-origin", `${-left}px calc(50dvh - ${top}px)`);
    Object.assign(lot.style, {
      top: top + "px",
      left: left + "px",
      width: width + "px",
      height: height + "px",
    });
  };
  if (element) {
    setPhoneFrameReady(element, Boolean(state?.ready));
    if (state?.loaded) {
      postToBotFrame({ type: "phone-show" });
      element.contentWindow?.focus();
    }
  }
  lot.dataset.pacPhoneBotSurface = "";
  lot.removeAttribute("aria-hidden");
  lot.inert = false;
  lot.className = "@container/bots flex bg-(--pac-touch-canvas)";
  Object.assign(lot.style, { visibility: "visible", pointerEvents: "auto", zIndex: "1" });
  measure();
  // The slot is deeper in the DOM than the observed host. WKWebView sometimes
  // reports its keyboard resize before window.resize. Writing the host in that
  // same delivery would cause a ResizeObserver loop and skip the editor update.
  let pending: number | undefined;
  const stopMeasuring = observeResize(slot, () => {
    pending ??= requestAnimationFrame(() => {
      pending = undefined;
      measure();
    });
  });
  // Moving a split-screen app from left to right needn't resize its slot.
  const position = new MutationObserver(measure);
  position.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-pac-duo"],
  });
  window.addEventListener("resize", measure);
  return {
    lot,
    hide: () => {
      stopMeasuring();
      if (pending !== undefined) cancelAnimationFrame(pending);
      position.disconnect();
      window.removeEventListener("resize", measure);
      lot.setAttribute("aria-hidden", "true");
      lot.inert = true;
      lot.className = "";
      if (element) element.inert = false;
      lot.style.translate = "";
      lot.style.transition = "";
      lot.style.removeProperty("--pac-bot-drawer-origin");
      delete lot.dataset.pacPhoneBotSurface;
      Object.assign(lot.style, {
        top: "0",
        left: "-30000px",
        visibility: "hidden",
        pointerEvents: "none",
        zIndex: "",
      });
      invalidatePacRead(currentApi, "/pac/omb/summary");
      invalidatePacRead(currentApi, "/pac/omb/bots");
      notifyBotUnreadStale();
    },
  };
}

/** Shows the frame in the BOTS view. */
export function placeBotFrame(slot: HTMLElement) {
  if (!element || element.parentElement === slot) return;
  finishWarmup();
  try {
    if (canMove && element.isConnected && slot.isConnected) {
      (slot as Element2).moveBefore!(element, null);
      return;
    }
  } catch {
    // Falls through: the frame reloads in its new place.
  }
  slot.append(element);
}

/**
 * Leaves the BOTS view: the frame waits off screen at the size it had. Call it before the view
 * leaves the page (a layout effect's cleanup): a frame inside a removed tree is already unloaded.
 */
export function parkBotFrame(slot: HTMLElement) {
  if (!element || element.parentElement !== slot) return;
  restoreMenuFrame();
  const rect = slot.getBoundingClientRect();
  if (rect.width && rect.height) lastSize = { width: rect.width, height: rect.height };
  if (!canMove || !slot.isConnected) {
    closeBotFrame();
    return;
  }
  try {
    (sizeParking() as Element2).moveBefore!(element, null);
  } catch {
    closeBotFrame();
  }
}

export function postToBotFrame(message: Record<string, unknown>) {
  if (element && state?.origin)
    element.contentWindow?.postMessage({ source: "pac", ...message }, state.origin);
}

export function botFrameWindow(): Window | null {
  return element?.contentWindow ?? null;
}

// A child document cannot paint outside its frame. While the local roster menu
// is open, let it span the pointer and chat without moving or reloading the iframe.
let restoreMenuFrame: () => void = () => {};
let pointerMenus = false;
function menuPosition(frame: HTMLIFrameElement, x: number, y: number) {
  restoreMenuFrame();
  const rect = frame.getBoundingClientRect();
  const left = Math.max(0, Math.min(rect.left, x - 16));
  const inset = rect.left - left;
  if (!pointerMenus || !inset || !frame.showPopover) return { y: y - rect.top };
  const original = frame.style.cssText;
  frame.popover = "manual";
  Object.assign(frame.style, {
    position: "fixed",
    inset: "auto",
    margin: "0",
    padding: "0",
    background: "transparent",
    // Match the Bot document's default scheme so Chromium keeps the expanded gutter transparent.
    colorScheme: "normal",
    top: rect.top + "px",
    left: left + "px",
    width: rect.width + inset + "px",
    height: rect.height + "px",
  });
  frame.showPopover();
  const dismiss = () => {
    postToBotFrame({ type: "dismiss-roster-menu" });
    restoreMenuFrame();
  };
  window.addEventListener("pointerdown", dismiss, true);
  window.addEventListener("resize", dismiss);
  window.addEventListener("keydown", dismiss);
  restoreMenuFrame = () => {
    window.removeEventListener("pointerdown", dismiss, true);
    window.removeEventListener("resize", dismiss);
    window.removeEventListener("keydown", dismiss);
    frame.removeAttribute("popover");
    frame.style.cssText = original;
    restoreMenuFrame = () => {};
  };
  return { x: x - left, y: y - rect.top, inset };
}

function receiveEditor(event: MessageEvent) {
  const { id, instance, closed, state: box } = event.data;
  if (typeof instance !== "string" || typeof id !== "string" || !/^(bot|group):/.test(id)) return;
  if (closed === true) {
    if (editor?.data.instance === instance && editor.data.id === id) setEditor(null);
    return;
  }
  if (
    navigation ||
    // The old editor closes before its replacement opens. A late measurement
    // must never supersede the confirmed phone editor in the meantime.
    (parking?.hasAttribute("data-pac-phone-bot-surface") &&
      editor &&
      editor.data.id !== id &&
      !targetId) ||
    (linkTarget?.botId && !id.startsWith("bot:")) ||
    (linkTarget?.conversation?.thread &&
      id !== "bot:" + targetId + ":" + linkTarget.conversation.thread) ||
    (targetId &&
      !id.startsWith("bot:" + targetId + ":") &&
      !id.startsWith("group:" + targetId + ":")) ||
    !box ||
    ![box.left, box.bottom, box.width].every(Number.isFinite) ||
    typeof box.model !== "string" ||
    ![
      box.busy,
      box.blocked,
      box.canSteer,
      box.stoppable,
      box.hasFiles,
      box.modelLocked,
      box.covered,
    ].every((value) => typeof value === "boolean")
  )
    return;
  setEditor(event);
  if (box.width > 0) finishWarmup();
  if (linkTarget && box.width > 0) {
    const id = targetId;
    if (id && typeof box.title === "string") update({ selection: { id, name: box.title } });
    confirmed();
    return;
  }
  // Layout is reported before the passive selection and roster effects. Keep
  // filtering stale replies until those effects confirm the same selection.
  if (targetId && !state?.ready && box.width > 0 && !box.covered) {
    update({
      ready: true,
      selection:
        id.startsWith("bot:") && typeof box.title === "string"
          ? { id: targetId, name: box.title }
          : null,
    });
  }
}

/** What the app reports while it is parked as well as on screen. */
function onMessage(event: MessageEvent) {
  if (
    !state?.origin ||
    state.failed ||
    event.origin !== state.origin ||
    event.source !== element?.contentWindow
  )
    return;
  const data = event.data as Record<string, unknown> | null;
  if (data?.source !== "pac-omb") return;
  // ACO's document shim posts these even when the app scripts are still downloading.
  // Flushing a queued click to that document would silently discard it.
  if (data.type === "ready" || data.type === "title" || data.type === "conversation") return;
  if (data.type === "expired") {
    invalidateBotSession(currentApi);
    if (resumedRequest) return startBotFrame(resumedRequest);
    return closeBotFrame();
  }
  // The native appearance hook can run before the actual app starts. It must
  // never flush a pending deep link or acknowledge a conversation.
  if (data.type === "phone-host-bar")
    return update({ hostBar: true, phoneModal: data.modal === true });
  resumedRequest = null;
  if (!disconnect) {
    const frame = element;
    const origin = state.origin;
    disconnect = connectBotApp((message) => {
      if (message.type === "open" && typeof message.id === "string") {
        navigation?.controller.abort();
        navigation = null;
        // Creating a room can resolve before its membership reaches the phone frame.
        // Retry the selection once, when the frame reports that specific room.
        resumeId = message.newRoom === true ? message.id : null;
        resuming = false;
        if (state?.selection?.id !== message.id || targetId) waitForBot(message.id);
        else confirmed();
      }
      if (
        message.type === "roster-menu" &&
        typeof message.y === "number" &&
        typeof message.x === "number"
      ) {
        message = { ...message, ...menuPosition(frame, message.x, message.y) };
      }
      frame.contentWindow?.postMessage({ source: "pac", ...message }, origin);
    });
    if (resuming && linkTarget?.botId) void verifyBot(linkTarget);
    else if (!targetId && !navigation) confirmed();
    else armSelectionTimeout();
  }
  if (data.type === "phone-navigation") {
    // All phone-navigation builds include the external chat link listener.
    threadLinks = true;
    botLinks = data.botLinks === true;
    if (queuedLink && linkTarget && !linkTarget.conversation?.thread && !botLinks)
      return startBotFrame(linkTarget);
    sendQueuedLink();
    update({ phoneNavigation: data.enabled === true });
  }
  if (data.type === "bot-composer") receiveEditor(event);
  if (navigation && (data.type === "roster" || data.type === "selected")) {
    navigation.report = event;
    return;
  }
  const targetThread = linkTarget?.conversation?.thread;
  if (data.type === "selected" && targetThread && data.thread !== targetThread) return;
  if (data.type === "roster-menu-closed") restoreMenuFrame();
  if (
    data.type === "department-renamed" &&
    typeof data.from === "string" &&
    typeof data.to === "string"
  )
    pickInBotMenu({ pick: "department-renamed", from: data.from, to: data.to });
  if (data.type === "roster-pick" && typeof data.id === "string") {
    if (data.pick === "rename" || data.pick === "new-department")
      pickInBotMenu({ pick: data.pick, id: data.id });
    else if (data.pick === "department" && typeof data.name === "string")
      pickInBotMenu({ pick: data.pick, id: data.id, name: data.name });
  }
  if (
    (data.type === "bot-created" || data.type === "bot-create-failed") &&
    typeof data.request === "string"
  ) {
    const reply: BotAppNewBotReply =
      data.type === "bot-created" && typeof data.id === "string"
        ? { request: data.request, created: data.id }
        : { request: data.request, failed: typeof data.message === "string" ? data.message : "" };
    for (const listener of newBotReplies) listener(reply);
    return;
  }
  if (data.type === "unread" && typeof data.count === "number" && currentPlace) {
    setLiveBotUnreadCount(currentPlace, data.count);
  }
  if (data.type === "roster" && Array.isArray(data.items) && currentPlace) {
    pointerMenus = data.pointerMenus === true;
    rosterNewBot = data.newBot === true;
    const items = data.items as BotRosterItem[];
    const selected = typeof data.selected === "string" ? data.selected : null;
    if (
      linkTarget &&
      (selected !== targetId ||
        (linkTarget.botId && !items.some((item) => item.id === selected && item.kind === "bot")) ||
        (targetThread &&
          !items.some((item) => item.id === selected && item.threadId === targetThread)))
    )
      return;
    if (!items.length && !selected && targetId && data.hydrated !== true) return;
    if (
      targetId &&
      selected !== targetId &&
      (!resuming || items.some((item) => item.id === targetId))
    ) {
      if (
        resumeId === targetId &&
        (resuming || items.some((item) => item.id === targetId && item.kind === "group"))
      ) {
        resumeId = null;
        postToBotFrame({ type: "open", id: targetId });
      }
      return;
    }
    // A delayed roster animation can still carry the previous Bot. An open editor
    // identifies the live conversation until it closes or navigation clears it.
    if (!targetId && editor && selected) {
      const liveId = editor.data.id.split(":")[1];
      if (selected !== liveId && items.some((item) => item.id === liveId)) return;
    }
    if (targetId) {
      confirmed();
      const bot = items.find((item) => item.id === selected && item.kind === "bot");
      update({ selection: bot ? { id: bot.id, name: bot.name } : null });
    }
    setBotRoster(currentPlace, {
      items,
      menus: data.menus === true,
      canCreateBot: data.canCreateBot === true,
      selected,
      ...(Array.isArray(data.departments) && {
        departments: data.departments.filter(
          (name: unknown): name is string => typeof name === "string" && !!name.trim(),
        ),
      }),
    });
  }
  if (data.type === "selected") {
    if (targetId && data.id !== targetId) return;
    if (
      !targetId &&
      editor &&
      typeof data.id === "string" &&
      editor.data.id.split(":")[1] !== data.id
    )
      return;
    if (targetId) confirmed();
    update({
      selection:
        typeof data.id === "string" && typeof data.name === "string"
          ? { id: data.id, name: data.name }
          : null,
    });
  }
  if (data.type === "sections") {
    if (queuedLink && linkTarget?.roster && data.threadLinks !== true)
      return startBotFrame(linkTarget);
    if (data.threadLinks === true) {
      threadLinks = true;
      sendQueuedLink();
    }
    const tabs = data.tabs as { details?: unknown; library?: unknown } | undefined;
    update({
      tabs:
        data.shown === true && typeof tabs?.details === "string" && typeof tabs.library === "string"
          ? { details: tabs.details, library: tabs.library }
          : null,
    });
  }
  if (data.type === "panel-body") {
    const { top, width } = data;
    update({
      panelMounted: typeof width === "number" && width > 0 && typeof top === "number" && top >= 0,
      resizablePanel: data.resizable === true,
      panelBody:
        typeof top === "number" &&
        top > 0 &&
        top <= 240 &&
        typeof width === "number" &&
        width > 0 &&
        width <= (data.resizable === true ? window.innerWidth : 480)
          ? { top, width }
          : null,
    });
  }
  if (data.type === "panel") update({ panelOpen: data.open === true });
  flushNewBot();
}

let currentApi: PacApi | null = null;
let currentPlace: string | null = null;
let currentScope: string | null = null;

/** Scope the saved roster to the computer and the live session to its current connection. */
export function setBotFramePlace(api: PacApi | null, environmentId: string | null = null) {
  currentApi = api;
  const place = api?.connection.baseUrl ?? null;
  const scope = pacApiScope(api) ?? environmentId;
  showBotRosterOf(place, scope);
  if (place === currentPlace && scope === currentScope) return;
  closeBotFrame();
  currentPlace = place;
  currentScope = scope;
}

if (typeof window !== "undefined") window.addEventListener("message", onMessage);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBotFrame(enabled = true): BotFrameState | null {
  return useSyncExternalStore(subscribe, () => (enabled ? state : null));
}
