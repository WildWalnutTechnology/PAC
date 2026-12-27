import { botHandoffMs } from "@t3tools/pac-bridge/botReload";
import { startBotOpeningReads } from "./botOpeningReads";
import { readStored } from "./storedBotRoster";

type Reload = { binding: string; origin: string; session: { path: string; resumed: true } };
let opening: Promise<Reload | null> | undefined;

// Run alongside the main bundle. The preload supplied this one-use URL
// from a verified, still-owned SSH forward in the same desktop window.
export function startBotReload() {
  const take = window.desktopBridge?.pac?.takeBotReload;
  if (!take) return;
  opening = take()
    .then((saved): Reload | null => {
      if (!saved) return null;
      const url = new URL(saved.url);
      if (
        !/^http:\/\/127\.0\.0\.1:\d+$/u.test(url.origin) ||
        !/^\/pac\/omb\/~s\/[\w-]+\/$/u.test(url.pathname)
      )
        return null;
      const { items, selected } = readStored("environment:" + saved.environmentId);
      if (selected && items.some((item) => item.id === selected && item.kind === "bot")) {
        url.searchParams.set("pacResume", selected);
      }
      const session = { path: url.pathname, resumed: true } as const;
      warmReloadDocument(session, url);
      return { origin: url.origin, session, binding: saved.binding };
    })
    .catch(() => null);
  window.setTimeout(() => {
    opening = undefined;
  }, botHandoffMs);
}

export async function claimBotReload(origin: string, binding: string) {
  const handoff = opening;
  opening = undefined;
  const saved = await handoff;
  if (!saved) return null;
  if (saved.origin === origin && saved.binding === binding) return saved.session;
  pending.get(saved.session)?.discard();
  return null;
}

function documentKey(url: URL) {
  const key = new URL(url);
  key.searchParams.sort();
  return key.href;
}

// Start the live requests alongside the host's permission check. Keep the
// document inert and separate until the matching connection adopts it.
const pending = new WeakMap<
  object,
  {
    frame: HTMLIFrameElement;
    href: string;
    close: () => void;
    discard: () => void;
    controller: AbortController;
    messages: MessageEvent[];
    loaded: boolean;
  }
>();

function warmReloadDocument(session: object, url: URL) {
  if (!("moveBefore" in Element.prototype) || pending.has(session)) return;
  const controller = new AbortController();
  const frame = document.createElement("iframe");
  const holder = document.createElement("div");
  holder.inert = true;
  holder.setAttribute("aria-hidden", "true");
  holder.style.cssText =
    "position:fixed;inset:0 0 0 395px;opacity:0;z-index:-1;pointer-events:none;overflow:hidden";
  const href = documentKey(url);
  frame.className = "h-full w-full border-0";
  frame.allow = "clipboard-read; clipboard-write; fullscreen";
  startBotOpeningReads(frame, url, controller.signal);
  frame.src = url.href;
  // The document can win the race with authentication. Hold its initial
  // reports until the authorized host attaches, without dispatching to the UI.
  const messages: MessageEvent[] = [];
  const report = (event: MessageEvent) => {
    if (
      event.source !== frame.contentWindow ||
      event.origin !== url.origin ||
      event.data?.source !== "pac-omb"
    )
      return;
    if (messages.length >= 32) return discard();
    messages.push(event);
  };
  const loaded = () => {
    if (entry.loaded) return discard();
    entry.loaded = true;
  };
  const close = () => {
    clearTimeout(timer);
    window.removeEventListener("message", report);
    frame.removeEventListener("load", loaded);
    pending.delete(session);
    holder.remove();
  };
  const discard = () => {
    controller.abort();
    close();
  };
  const timer = window.setTimeout(discard, botHandoffMs);
  const entry = { frame, href, close, discard, controller, messages, loaded: false };
  window.addEventListener("message", report);
  frame.addEventListener("load", loaded);
  pending.set(session, entry);
  holder.append(frame);
  document.body.append(holder);
}

export function takeReloadDocument(
  session: object,
  url: URL,
  lot: HTMLElement,
  closed: AbortSignal,
) {
  const entry = pending.get(session);
  if (!entry) return null;
  if (entry.href !== documentKey(url) || !entry.frame.isConnected || !lot.isConnected) {
    entry.discard();
    return null;
  }
  try {
    lot.moveBefore(entry.frame, lot.firstChild);
  } catch {
    entry.discard();
    return null;
  }
  entry.close();
  closed.addEventListener("abort", () => entry.controller.abort(), { once: true });
  return entry;
}
