import type { EnvironmentId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { FolderIcon, HouseIcon, MousePointerClickIcon } from "lucide-react";
import { use, useEffect, useId, useRef, useState } from "react";
import { pacPagePath } from "../pages.logic";
import { DesktopGlyph, useEntryTitle } from "../desktop/glyphs";
import {
  activateDesktopTab,
  currentDesktopTabs,
  desktopCacheOf,
  useDesktopCache,
  useDesktopSync,
} from "../desktop/desktopStore";
import { PacCountBadge } from "../shell/PacCountBadge";
import { PacBadgeCounts } from "../shell/PacNavigationBadges";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { WorkspaceIcon } from "../shell/icons";
import { pacHaptic } from "../shell/pacPhone";
import { usePacApiFor } from "../usePacApi";
import { useTouchNavigation } from "./navigation";
import desktopMonitor from "./desktop-monitor.svg";
import { usePhoneCompose } from "./usePhoneCompose";
import "./phoneDock.css";

export type PhoneDestination = "chats" | "work" | "files" | "devices";

function ChatBubbles({ selected }: { selected: boolean }) {
  const id = useId();
  const bubble =
    "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719";
  const front = "translate(23.2 9.3) scale(-.615 .615)";
  return (
    <svg
      viewBox="0 0 24 24"
      width="23"
      height="23"
      fill={selected ? "currentColor" : "none"}
      stroke="currentColor"
      aria-hidden
    >
      <mask id={id}>
        <rect width="24" height="24" fill="var(--color-white)" stroke="none" />
        <path
          d={bubble}
          transform={front}
          strokeWidth="7.5"
          fill="var(--color-black)"
          stroke="var(--color-black)"
        />
      </mask>
      <g mask={`url(#${id})`}>
        <path d={bubble} transform="translate(.8 .8) scale(.72)" strokeWidth="2.35" />
      </g>
      <path d={bubble} transform={front} strokeWidth="2.75" />
    </svg>
  );
}

function WindowStrip({
  computer,
  close,
  id,
}: {
  computer: EnvironmentId;
  close: () => void;
  id: string;
}) {
  const gt = useGT();
  const title = useEntryTitle();
  const router = useRouter();
  const nav = useTouchNavigation();
  const api = usePacApiFor(computer);
  const cache = useDesktopCache(computer);
  const { retry } = useDesktopSync(api, computer, { stateOnly: true });
  const tabs = currentDesktopTabs(cache).reverse();
  return (
    <div data-phone-windows-strip="" id={id} role="group" aria-label={gt`Open windows`}>
      <div data-phone-window-icons="">
        {tabs.map((tab) => {
          const name = tab.title || title(tab.kind, null);
          return (
            <button
              type="button"
              key={tab.id}
              aria-label={name}
              onClick={() => {
                if (
                  !currentDesktopTabs(desktopCacheOf(computer)).some((item) => item.id === tab.id)
                )
                  return;
                close();
                pacHaptic("selection");
                activateDesktopTab(computer, tab.id);
                void router.navigate({ to: pacPagePath("desktop"), search: {} });
              }}
            >
              <DesktopGlyph phone kind={tab.kind} appId={tab.appId} size={44} />
            </button>
          );
        })}
        {!tabs.length &&
          (cache.stateError && api ? (
            <button
              type="button"
              data-phone-window-retry=""
              onClick={retry}
            >{gt`Try again`}</button>
          ) : (
            <span role="status">
              {cache.state ? gt`No open windows` : api ? gt`Loading…` : gt`Offline`}
            </span>
          ))}
      </div>
      <button
        type="button"
        aria-label={gt`Home`}
        onClick={() => {
          close();
          nav.home();
        }}
      >
        <HouseIcon size={29} strokeWidth={1.8} aria-hidden />
      </button>
    </div>
  );
}

/** The computer opens a window switcher without changing the current page. */
export function PhoneDock({
  computer,
  current,
}: {
  computer: EnvironmentId;
  current: PhoneDestination | null;
}) {
  const gt = useGT();
  const router = useRouter();
  const nav = useTouchNavigation();
  const compose = usePhoneCompose(computer);
  const { chats, bots, work } = use(PacBadgeCounts);
  const [open, setOpen] = useState(false);
  const stripId = useId();
  const root = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  usePhonePageBack(open ? close : null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismiss the floating strip on outside interaction or route changes.
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    const unsubscribe = router.subscribe("onBeforeLoad", () => setOpen(false));
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      unsubscribe();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, router]);
  const sections = [
    ["chats", gt({ context: "PAC phone tab: conversations" })`Chats`, chats + bots, null],
    ["work", gt({ context: "PAC sidebar view: the workspace" })`Work`, work, WorkspaceIcon],
    ["files", gt({ context: "PAC phone tab: files" })`Files`, 0, FolderIcon],
    ["devices", gt`Remote control`, 0, MousePointerClickIcon],
  ] as const;
  return (
    <nav ref={root} data-phone-navigation="" aria-label={gt`Pac sections`}>
      <div data-phone-primary="">
        {sections.map(([section, label, count, Icon]) => {
          const selected = section === current;
          return (
            <button
              key={section}
              type="button"
              data-pac-touch-tab={section}
              aria-current={selected ? "page" : undefined}
              aria-label={count ? `${label} (${count})` : label}
              onClick={() => {
                close();
                if (section === "chats" || section === "work") {
                  pacHaptic("selection");
                  compose(section);
                } else if (section === "devices") {
                  pacHaptic("selection");
                  void router.navigate({ to: pacPagePath("desktop", "devices") });
                } else nav.section(section);
              }}
            >
              <span data-phone-nav-icon="">
                {Icon ? (
                  <Icon
                    size={23}
                    aria-hidden
                    strokeWidth={1.75}
                    fill={selected ? "currentColor" : "none"}
                  />
                ) : (
                  <ChatBubbles selected={selected} />
                )}
                <PacCountBadge placement="dock" count={count} />
              </span>
            </button>
          );
        })}
      </div>
      <button
        ref={trigger}
        type="button"
        data-phone-computer=""
        aria-label={gt`Open windows`}
        aria-expanded={open}
        aria-controls={open ? stripId : undefined}
        onClick={() => {
          pacHaptic("light");
          setOpen(!open);
        }}
      >
        <span aria-hidden data-phone-glass="" />
        <img alt="" draggable={false} src={desktopMonitor} />
      </button>
      {open && <WindowStrip id={stripId} computer={computer} close={close} />}
    </nav>
  );
}
