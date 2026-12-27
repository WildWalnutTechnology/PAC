import { useGT } from "gt-react";
import { type CSSProperties, type ReactNode, use, useEffect, useState } from "react";

import { cn } from "~/lib/utils";

import type { PacRailDestination } from "../pages.logic";
import { ThemedRailIcon } from "../themes/ThemeIconImage";
import { BotsIcon, ChatsIcon, DesktopIcon, FilesIcon, WorkspaceIcon } from "./icons";
import { PacCountBadge } from "./PacCountBadge";
import { PacBadgeCounts } from "./PacNavigationBadges";
import { PAC_TABBAR_ATTRIBUTE, pacHaptic } from "./pacPhone";
import "./pacPhone.css";

/** The tabs of a narrow window, in order. iPhone and iPad use TouchDock (docs/design/23.md). */
export type PacMobileTab = "workspace" | "assistants" | "bots" | "files" | "desktop";

/** Which tab a rail destination belongs to; null for places outside the tabs (settings, memory…). */
export function pacMobileTabOf(destination: PacRailDestination): PacMobileTab | null {
  switch (destination) {
    case "workspace":
    case "assistants":
    case "bots":
    case "files":
    case "desktop":
      return destination;
    default:
      return null;
  }
}

/**
 * Hide the tab bar while typing. Only reserve the part of the keyboard that
 * overlaps the current layout viewport (see pacPhone.css).
 */
function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the visual viewport, which only the browser knows
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    // A rotation or a resized iPad split changes the resting height. Keep a baseline
    // only while the viewport width is stable, or landscape looks like a keyboard.
    let width = root.clientWidth;
    let full = 0;
    const update = () => {
      if (width !== root.clientWidth) {
        width = root.clientWidth;
        full = 0;
      }
      // A pinch or WebKit's focus zoom changes the visual viewport without
      // reducing the keyboard-free area. Compare sizes at the same scale.
      const scale = viewport.scale || 1;
      const visible = viewport.height * scale;
      // A portrait window can get shorter at exactly the same width when
      // another app takes the top area. UIKit supplies the new resting height.
      const layout = window.__pacWindowLayout;
      full =
        layout && (layout.regular || layout.edge !== "bottom")
          ? layout.height
          : Math.max(full, window.innerHeight, root.clientHeight, visible);
      const up = Math.round(full - visible) > KEYBOARD_MIN_PX;
      if (up) {
        // With interactive-widget=resizes-content, Android already reduces
        // 100dvh. WebKit can keep the layout tall and cover the bottom instead.
        const overlap = Math.max(0, Math.round(root.clientHeight - visible));
        root.setAttribute(KEYBOARD_ATTRIBUTE, "");
        root.style.setProperty("--pac-keyboard-height", `${overlap}px`);
        if (scale === 1 && (window.scrollY !== 0 || viewport.offsetTop !== 0))
          window.scrollTo(0, 0);
      } else {
        root.removeAttribute(KEYBOARD_ATTRIBUTE);
        root.style.removeProperty("--pac-keyboard-height");
      }
      setOpen(up);
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("pac:window-layout", update);
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("pac:window-layout", update);
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      root.removeAttribute(KEYBOARD_ATTRIBUTE);
      root.style.removeProperty("--pac-keyboard-height");
    };
  }, []);
  return open;
}

/** Shorter than any keyboard: browser toolbars that come and go do not count. */
const KEYBOARD_MIN_PX = 140;
const KEYBOARD_ATTRIBUTE = "data-pac-keyboard";

/**
 * Phone navigation in place of the icon rail: 探索, BOTS, 工作区, 文件, 桌面. Icons are the rail's own
 * (and follow a theme's rail icons), current one in the foreground colour, the others muted.
 */
export function PacMobileTabBar(props: {
  readonly active: PacRailDestination;
  /**
   * Covered by a pushed screen (a session). The bar still follows the keyboard meanwhile: the
   * App shrinks above it only while this component is mounted.
   */
  readonly hidden?: boolean;
  readonly children?: ReactNode;
  readonly onNavigate: (destination: PacMobileTab) => void;
  readonly onWarm?: (destination: PacMobileTab) => void;
}) {
  const gt = useGT();
  const keyboardOpen = useKeyboardOpen();
  const { chats, bots, work } = use(PacBadgeCounts);
  const current = pacMobileTabOf(props.active);
  const hidden = keyboardOpen || props.hidden === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the page CSS (pacPhone.css) to leave room for the bar
  useEffect(() => {
    if (hidden) return;
    const root = document.documentElement;
    root.setAttribute(PAC_TABBAR_ATTRIBUTE, "");
    return () => root.removeAttribute(PAC_TABBAR_ATTRIBUTE);
  }, [hidden]);
  if (hidden) return null;
  if (props.children) return props.children;
  const order: readonly PacMobileTab[] = ["workspace", "assistants", "bots", "files", "desktop"];
  const index = current === null ? -1 : order.indexOf(current);
  const tab = (id: PacMobileTab, label: string, icon: ReactNode, badge = 0) => (
    <button
      key={id}
      type="button"
      data-pac-tab={id}
      aria-label={badge ? `${label} (${badge})` : label}
      aria-current={current === id ? "page" : undefined}
      onClick={() => {
        if (current !== id) pacHaptic("selection");
        props.onNavigate(id);
      }}
      onPointerDown={() => props.onWarm?.(id)}
      className={cn(
        "relative z-10 grid h-full min-w-0 flex-1 place-items-center content-center gap-0.5 rounded-full text-foreground/55 outline-none transition-[color,transform] duration-200 select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus active:scale-[0.92] motion-reduce:transition-none",
        "aria-[current=page]:text-foreground",
      )}
    >
      {icon}
      <span className="max-w-full truncate text-3xs leading-3.5 font-semibold">{label}</span>
      <PacCountBadge placement="tab" count={badge} />
    </button>
  );
  return (
    <nav aria-label={gt`Pac sections`} data-pac-mobile-tabbar="" className="fixed flex">
      {/* The selection sits under the current tab and slides between tabs, as on iOS. */}
      <span
        aria-hidden
        data-pac-tabbar-pill=""
        style={
          {
            "--pac-tab-index": Math.max(index, 0),
            "--pac-tab-count": order.length,
          } as CSSProperties
        }
        data-hidden={index < 0 ? "" : undefined}
      />
      {tab(
        "workspace",
        gt({ context: "PAC phone tab: conversations" })`Explore`,
        <ThemedRailIcon slot="chats" size={22}>
          <ChatsIcon size={22} />
        </ThemedRailIcon>,
        chats,
      )}
      {tab(
        "assistants",
        gt`BOTS`,
        <ThemedRailIcon slot="bots" size={22}>
          <BotsIcon size={22} />
        </ThemedRailIcon>,
        bots,
      )}
      {tab(
        "bots",
        gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`,
        <ThemedRailIcon slot="work" size={22}>
          <WorkspaceIcon size={22} />
        </ThemedRailIcon>,
        work,
      )}
      {tab(
        "files",
        gt({ context: "PAC phone tab: files" })`Files`,
        <ThemedRailIcon slot="files" size={22}>
          <FilesIcon size={22} />
        </ThemedRailIcon>,
      )}
      {tab(
        "desktop",
        gt({ context: "PAC phone tab: the app desktop" })`Desktop`,
        <ThemedRailIcon slot="desktop" size={22}>
          <DesktopIcon size={22} viewBox="-0.5 -0.5 25 25" />
        </ThemedRailIcon>,
      )}
    </nav>
  );
}
