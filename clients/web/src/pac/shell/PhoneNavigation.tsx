import { useLocation } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronLeftIcon, PanelLeftIcon } from "lucide-react";

import { useSidebar } from "~/components/ui/sidebar";
import { createContext, use, useEffect, useRef } from "react";

import { pacPageOfPath } from "../pages.logic";
import { phoneDrawerSwipe } from "../touch/phoneDrawerSwipe";
import { useTouchNavigation, type PhoneLibrarySection } from "../touch/navigation";
import { TouchBackBar } from "../touch/TouchStatus";
import { pacHaptic, usePacCompact, usePaperTouch } from "./pacPhone";

/** Set on `<html>` while a phone shows a screen pushed over a list (a session, a Space page). */
const DETAIL_ATTRIBUTE = "data-pac-phone-detail";
/** Set on `<html>` for the length of the iOS push animation (pacPhone.css). */
const PUSH_ATTRIBUTE = "data-pac-push";
const PUSH_MS = 440;

/**
 * The phone's navigation stack over the Chats / Work list: while a session is shown, the
 * sidebar toggle gives way to an iOS back button, and opening a session from the list plays the
 * push animation.
 */
export function usePhoneDetailChrome(input: {
  readonly enabled: boolean;
  readonly listOpen: boolean;
}): void {
  const { enabled, listOpen } = input;
  const detail = enabled && !listOpen;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks <html> so pacPhone.css swaps the desktop chrome for the iOS back button
  useEffect(() => {
    if (!detail) return;
    const root = document.documentElement;
    root.setAttribute(DETAIL_ATTRIBUTE, "");
    return () => root.removeAttribute(DETAIL_ATTRIBUTE);
  }, [detail]);
  const wasOpen = useRef(listOpen);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays the push animation when the list gives way to a session
  useEffect(() => {
    const closed = wasOpen.current && !listOpen;
    wasOpen.current = listOpen;
    if (!enabled || !closed) return;
    const root = document.documentElement;
    root.setAttribute(PUSH_ATTRIBUTE, "");
    const timer = window.setTimeout(() => root.removeAttribute(PUSH_ATTRIBUTE), PUSH_MS);
    return () => {
      window.clearTimeout(timer);
      root.removeAttribute(PUSH_ATTRIBUTE);
    };
  }, [enabled, listOpen]);
}

/**
 * iOS back button: a chevron and the title of the screen it returns to. It floats over the
 * session header unless `inline` places it in a bar of its own.
 */
export function PhoneBackButton(props: {
  readonly label: string;
  readonly onBack: () => void;
  readonly inline?: boolean;
  readonly library?: boolean;
}) {
  return (
    <button
      type="button"
      data-pac-phone-back={props.inline ? "inline" : ""}
      data-pac-phone-circle={props.inline ? undefined : ""}
      aria-haspopup={props.library ? "dialog" : undefined}
      aria-label={props.label}
      onClick={props.onBack}
      className="flex h-11 items-center gap-0.5 rounded-full pr-3 pl-1 text-lg leading-5.5 font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
    >
      {props.library ? (
        <PanelLeftIcon size={21} strokeWidth={1.8} aria-hidden />
      ) : (
        <ChevronLeftIcon
          aria-hidden
          size={props.inline ? 28 : 21}
          strokeWidth={2.2}
          className="shrink-0"
        />
      )}
      {props.inline && <span className="max-w-24 truncate">{props.label}</span>}
    </button>
  );
}

/**
 * The session's workspace panel (files, side chat, browser…) is a full-screen page over the
 * session on a phone (pacPhone.css), so Back closes it before leaving the session. Returns
 * whether it did.
 */
export function closePhonePanelPage(): boolean {
  const panel = document.querySelector<HTMLElement>(
    '[data-slot="sheet-popup"][data-open] > [data-workspace-area="panel"]',
  );
  const toggle = panel?.querySelector<HTMLElement>("[data-right-panel-toggle]");
  if (!toggle) return false;
  toggle.click();
  return true;
}

/**
 * A back step inside a page (Settings: a section back to its list). While set, the edge swipe
 * takes it before the shell's own back.
 */
const pageSteps: Array<() => void> = [];

/** A still-visible list must not intercept the detail's edge swipe. */
export const PhoneCompanion = createContext(false);

export function usePhonePageBack(onBack: (() => void) | null): void {
  const latest = useRef(onBack);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the module-level back step on the newest handler
  useEffect(() => {
    latest.current = onBack;
  });
  const companion = use(PhoneCompanion);
  const active = onBack !== null && !companion;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the page's back step with the document-wide edge swipe
  useEffect(() => {
    if (!active) return;
    const step = () => latest.current?.();
    pageSteps.push(step);
    return () => {
      const index = pageSteps.indexOf(step);
      if (index >= 0) pageSteps.splice(index, 1);
    };
  }, [active]);
}

/** How far from the left edge a swipe must start, and how far right it must travel. */
const EDGE_PX = 24;
const TRAVEL_PX = 72;

/**
 * iOS's interactive back: a swipe that starts at the left screen edge and moves right goes back
 * one screen. The page under the finger follows it, then settles or slides back.
 */
export function usePhoneEdgeSwipeBack(
  onBack: (() => void) | null,
  drawerSection: PhoneLibrarySection | null,
): void {
  const section = useRef(drawerSection);
  const latest = useRef(onBack);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the document listeners on the newest back action without re-adding them
  useEffect(() => {
    latest.current = onBack;
    section.current = drawerSection;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the edge swipe on the whole document, which only the browser knows
  useEffect(() => {
    let start: {
      x: number;
      y: number;
      target: HTMLElement | null;
      swipe?: ReturnType<typeof phoneDrawerSwipe>;
    } | null = null;
    const surface = () =>
      document.querySelector<HTMLElement>(
        'main[data-slot="sidebar-inset"], [data-pac-page], [data-pac-desktop]',
      );
    const reset = (target: HTMLElement | null, animate: boolean) => {
      if (!target) return;
      target.style.transition = animate ? "translate 300ms cubic-bezier(0.32, 0.72, 0, 1)" : "";
      target.style.translate = "";
    };
    const cancel = () => {
      if (start) {
        document.removeEventListener("touchmove", onMove);
        start.swipe?.finish(0, true);
        reset(start.target, true);
        start = null;
      }
    };
    const onStart = (event: TouchEvent) => {
      cancel();
      const touch = event.touches[0];
      if (!touch || event.touches.length !== 1 || !(event.target instanceof Element)) return;
      const point = { x: touch.clientX, y: touch.clientY };
      const pane = event.target.closest<HTMLElement>("[data-phone-session-drawer]");
      if (pane) {
        // Preserve row actions, horizontal branches, text editing and nested panels.
        if (
          event.target.closest(
            "[data-pac-thread-id], [data-work-rail], [data-pac-work-members], input, textarea, [contenteditable=true]",
          )
        )
          return;
        document.addEventListener("touchmove", onMove, { passive: false });
        start = { ...point, target: null, swipe: phoneDrawerSwipe(null, pane) };
        return;
      }
      if (
        touch.clientX > EDGE_PX ||
        document.querySelector("[data-phone-session-drawer]") ||
        (pageSteps.at(-1) ?? latest.current) === null
      )
        return;
      if (
        section.current &&
        !pageSteps.length &&
        !document.querySelector(
          '[data-slot="sheet-popup"][data-open], [role="dialog"][data-open], [role="menu"]',
        )
      ) {
        document.addEventListener("touchmove", onMove, { passive: false });
        start = { ...point, target: null, swipe: phoneDrawerSwipe(section.current, null) };
        return;
      }
      const bot = event.target.closest<HTMLElement>("[data-pac-phone-bot-surface]");
      document.addEventListener("touchmove", onMove, { passive: true });
      start = { ...point, target: bot ?? surface() };
    };
    const onMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!start || !touch) return;
      const dx = touch.clientX - start.x;
      const dy = Math.abs(touch.clientY - start.y);
      if (start.swipe) {
        if (dy > 8 && dy > Math.abs(dx)) return cancel();
        if (Math.abs(dx) > 8 && event.cancelable) event.preventDefault();
        start.swipe.move(dx);
        return;
      }
      if (dy > 40 && dy > dx) {
        reset(start.target, true);
        start = null;
        return;
      }
      if (dx > 0 && start.target) {
        start.target.style.transition = "none";
        start.target.style.translate = `${Math.min(dx, window.innerWidth) * 0.9}px 0`;
      }
    };
    const onEnd = (event: TouchEvent) => {
      if (!start) return;
      document.removeEventListener("touchmove", onMove);
      const touch = event.changedTouches[0];
      const dx = touch ? touch.clientX - start.x : 0;
      if (start.swipe) {
        if (start.swipe.finish(dx, !touch)) pacHaptic("light");
        start = null;
        return;
      }
      const target = start.target;
      start = null;
      const back = pageSteps.at(-1) ?? latest.current;
      if (dx > TRAVEL_PX && back) {
        reset(target, false);
        pacHaptic("light");
        back();
      } else {
        reset(target, true);
      }
    };
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchend", onEnd, { passive: true });
    document.addEventListener("touchcancel", cancel, { passive: true });
    window.addEventListener("pagehide", cancel);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", cancel);
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, []);
}

/** Pages a phone opens from the Desktop tab's header: they go back to the desktop. */
const PAGES_FROM_DESKTOP: ReadonlySet<string> = new Set([
  "computers",
  "create",
  "memory",
  "space",
  "docs",
]);

/**
 * The top of a page opened from the Desktop tab on a phone (Settings, Computers, Create, AIOS,
 * Space): an iOS back button to the desktop.
 */
export function PhonePageBackBar() {
  const touch = usePaperTouch();
  const compact = usePacCompact();
  const pathname = useLocation({ select: (location) => location.pathname });
  const page = pacPageOfPath(pathname);
  if (!compact || page === null || !PAGES_FROM_DESKTOP.has(page.id)) return null;
  if (touch && ["space", "memory", "create"].includes(page.id)) return null;
  const hasList = page.id === "create" || page.id === "space";
  return (
    <div
      data-pac-phone-page-back=""
      className="flex h-11 shrink-0 items-center justify-between px-1"
    >
      {touch ? (
        <div className="min-w-0 flex-1">
          <TouchBackBar />
        </div>
      ) : (
        <PhoneBackToDesktop />
      )}
      {hasList ? <PhoneListButton /> : null}
    </div>
  );
}

function PhoneListButton() {
  const gt = useGT();
  const { toggleSidebar } = useSidebar();
  return (
    <button
      type="button"
      aria-label={gt`Toggle Sidebar`}
      onClick={toggleSidebar}
      className="grid size-11 place-items-center rounded-full text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
    >
      <PanelLeftIcon aria-hidden size={22} strokeWidth={1.8} />
    </button>
  );
}

/** iOS back button to the Desktop tab, for the pages opened from its header. */
export function PhoneBackToDesktop() {
  const compact = usePacCompact();
  const nav = useTouchNavigation();
  const gt = useGT();
  if (!compact) return null;
  return (
    <button
      type="button"
      onClick={nav.home}
      className="flex h-11 shrink-0 items-center rounded-full pr-2 text-lg leading-5.5 font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
    >
      <ChevronLeftIcon aria-hidden size={28} strokeWidth={2.2} />
      {gt({ context: "PAC phone tab: the app desktop" })`Desktop`}
    </button>
  );
}
