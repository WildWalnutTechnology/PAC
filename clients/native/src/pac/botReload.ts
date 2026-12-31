import { botHandoffMs, isDesktopBotHome } from "@t3tools/pac-bridge/botReload";
import type { WebContents } from "electron";
import * as Effect from "effect/Effect";

// A reload replaces the renderer but leaves its SSH forward and WebContents
// alive. Remember the frame itself, never a URL on disk or a copy of a chat.
const active = new WeakMap<WebContents, () => void>();
const handoffs = new WeakMap<
  WebContents,
  { binding: string; origin: string; path: string; forward: object; at: number }
>();

export const botReload = Effect.fn("pac.botReload")(function* (
  page: WebContents,
  input: { readonly action: "watch" | "take"; readonly origin: string; readonly binding: string },
  liveForward: (baseUrl: string) => Effect.Effect<object | null>,
) {
  const { origin, binding } = input;
  if (!/^[a-f0-9]{64}$/u.test(binding)) return null;
  if (input.action === "take") {
    const saved = handoffs.get(page);
    handoffs.delete(page);
    if (!saved || saved.binding !== binding || !isDesktopBotHome(page.getURL())) return null;
    const forward = yield* liveForward(saved.origin + "/");
    return forward === saved.forward &&
      !page.isDestroyed() &&
      isDesktopBotHome(page.getURL()) &&
      performance.now() - saved.at < botHandoffMs
      ? saved.origin + saved.path
      : null;
  }
  if (!/^http:\/\/127\.0\.0\.1:\d+$/u.test(origin)) return null;
  const forward = yield* liveForward(origin + "/");
  if (!forward || page.isDestroyed() || !page.getURL().startsWith("t3code://app/")) return null;
  const frames = page.mainFrame.frames.filter((frame) =>
    frame.url.startsWith(origin + "/pac/omb/~s/"),
  );
  const frame = frames[0];
  if (!frame || frames.length !== 1) return null;
  active.get(page)?.();
  const remove = () => {
    page.off("did-start-navigation", navigate);
    active.delete(page);
  };
  const navigate = (event: Electron.WebContentsDidStartNavigationEventParams) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    remove();
    if (!isDesktopBotHome(event.url) || !isDesktopBotHome(page.getURL())) return;
    try {
      // Only carry a plain, still attached home document into the next load.
      if (frame.parent !== page.mainFrame) return;
      const url = new URL(frame.url);
      if (
        url.origin !== origin ||
        !/^\/pac\/omb\/~s\/[\w-]+\/$/u.test(url.pathname) ||
        url.searchParams.has("bot") ||
        url.searchParams.has("thread")
      )
        return;
      const appearance = new URLSearchParams();
      for (const key of ["pacAvatarStyle", "pacTheme", "pacLocale", "pacRoster"]) {
        const value = url.searchParams.get(key);
        if (value && value.length <= 64) appearance.set(key, value);
      }
      if (appearance.get("pacRoster") !== "1") return;
      const entry = {
        binding,
        origin,
        forward,
        path: url.pathname + "?" + appearance.toString(),
        at: performance.now(),
      };
      handoffs.set(page, entry);
      // oxlint-disable-next-line effecttsgo/global-timers -- The window owns this one-shot expiry across two separate renderer lifetimes and IPC calls.
      setTimeout(() => {
        if (handoffs.get(page) === entry) handoffs.delete(page);
      }, botHandoffMs).unref();
    } catch {
      // A detached or replaced child always gets a new session.
    }
  };
  active.set(page, remove);
  page.on("did-start-navigation", navigate);
  return null;
});
