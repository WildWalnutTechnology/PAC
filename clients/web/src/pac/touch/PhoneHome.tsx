import { Dialog } from "@base-ui/react/dialog";
import { useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type TouchEvent,
} from "react";

import { observeResize } from "~/lib/observeResize";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { ThemeLogo } from "../shell/ThemeLogo";
import { pacHaptic } from "../shell/pacPhone";
import { useDuoLayout } from "./useDuoLayout";
import { TouchDock } from "./TouchDock";
import { useTouchNavigation } from "./navigation";
import { PhoneAppButton, PhoneLibrary, Spotlight, usePhoneApps, type PhoneApp } from "./PhoneApps";
import { PhoneHomePanels, type PanelName } from "./PhoneHomePanels";
import {
  Widget,
  WorkWidget,
  useWidgetTitles,
  type PhoneWidget,
  type PhoneHomeProps,
} from "./PhoneWidgets";
import { Today } from "./PhoneToday";
import { usePhoneHomeLayout } from "./phoneHomeLayout";
import { useItemMenuGesture } from "./useItemMenuGesture";
import "./phoneHome.css";

type Pane = "today" | "home" | "more" | "apps";
const compactPages: readonly Pane[] = ["today", "home", "apps"];
const allPages: readonly Pane[] = ["today", "home", "more", "apps"];

const ease = (distance: number) => {
  const t = Math.max(0, Math.min(1, distance));
  return t * t * (3 - 2 * t);
};

// Follow the actual offset, including an interrupted swipe. Only these two
// small subtrees need a style update, never a React render per frame.
function paintSwipe(
  index: number,
  pageCount: number,
  glass: HTMLDivElement | null,
  bottom: HTMLDivElement | null,
) {
  const library = index - (pageCount - 2);
  const distance = Math.max(1 - index, library);
  if (glass) glass.style.opacity = String(ease(library));
  if (bottom) {
    const hide = ease(distance / 0.86);
    bottom.style.opacity = String(1 - hide);
    bottom.style.setProperty("--dock-exit", String(hide));
    bottom.style.setProperty("--pager-dots", String(pageCount > 3 ? ease(index - 1) : 0));
    bottom.style.setProperty(
      "--pager-position",
      String(Math.max(0, Math.min(pageCount - 1, index))),
    );
    bottom.toggleAttribute("data-sliding-away", distance > 0.1);
  }
}

function usePhonePager(active: boolean, pages: readonly Pane[]) {
  const [pane, setPane] = useState<Pane>("home");
  const [preview, setPreview] = useState<"today" | "apps" | null>(null);
  const previousPreview = useRef(preview);
  const scroller = useRef<HTMLDivElement>(null);
  const glass = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const last = useRef<Pane>("home");
  const selecting = useRef(false);
  const interrupt = () => {
    selecting.current = false;
  };
  const measuredWidth = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- iOS may snap the old offset before ResizeObserver reports a rotation.
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !active) return;
    const sync = () => {
      measuredWidth.current = node.clientWidth;
      if (!measuredWidth.current) return;
      const target = pages.includes(last.current) ? last.current : "home";
      selecting.current = false;
      paintSwipe(pages.indexOf(target), pages.length, glass.current, bottom.current);
      node.scrollTo({ left: measuredWidth.current * pages.indexOf(target), behavior: "instant" });
      if (target !== last.current) {
        last.current = target;
        setPane(target);
      }
    };
    sync();
    return observeResize(node, () => {
      // A late initial observation or a height-only resize must not cancel a pending page turn.
      if (node.clientWidth !== measuredWidth.current) sync();
    });
  }, [active, pages]);

  const select = (next: Pane) => {
    if (last.current !== next) pacHaptic("selection");
    const node = scroller.current;
    if (!node || !pages.includes(next)) return;
    last.current = next;
    setPane(next);
    const left = node.clientWidth * pages.indexOf(next);
    selecting.current = Math.abs(node.scrollLeft - left) > 1;
    node.scrollTo({
      left,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  };
  const onScroll = () => {
    const node = scroller.current;
    if (!node || !active) return;
    const width = node.clientWidth;
    if (!width || width !== measuredWidth.current) return;
    const index = node.scrollLeft / width;
    paintSwipe(index, pages.length, glass.current, bottom.current);
    // Mount adjacent content as soon as a swipe starts, before iOS snaps.
    const adjacent = index < 1 ? "today" : index > pages.length - 2 ? "apps" : null;
    if (previousPreview.current !== adjacent) {
      previousPreview.current = adjacent;
      setPreview(adjacent);
    }
    const next = pages[Math.round(index)];
    if (!next || Math.abs(index - Math.round(index)) >= 0.025) return;
    // WebKit reports the first few points of a smooth scroll inside the old page's
    // snap tolerance. Don't reactivate it while moving to the requested page.
    if (selecting.current && next !== last.current) return;
    selecting.current = false;
    if (next !== last.current) {
      last.current = next;
      setPane(next);
    }
  };
  return { pane, preview, scroller, glass, bottom, select, onScroll, interrupt };
}

export function PhoneHome(home: PhoneHomeProps) {
  const duo = useDuoLayout();
  const gt = useGT();
  const nav = useTouchNavigation();
  const titles = useWidgetTitles();
  const { layout, save } = usePhoneHomeLayout(home.environmentId);
  const [panel, setPanel] = useState<PanelName | null>(null);
  const darkPanel =
    home.active &&
    (panel === "control" ||
      panel === "search" ||
      panel === "folder" ||
      panel === "windows" ||
      panel === "quick");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the iOS host reads the visible panel's contrast after mount and unmount.
  useEffect(() => {
    if (!darkPanel || window.__pacFormFactor !== "phone") return;
    const notify = () => {
      window.dispatchEvent(new Event("pac-screen-appearance"));
    };
    notify();
    return notify;
  }, [darkPanel]);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [widgetSlot, setWidgetSlot] = useState<0 | 1>(0);
  const apps = usePhoneApps(home, setPanel, (item) => {
    setSelected(item.id);
    setPanel("folder");
  });
  const pinIds = new Set(layout.pinned);
  const hidden = new Set(layout.hidden);
  const pins = layout.pinned.flatMap((id) => apps.byId.get(id) ?? []);
  const icons = [...pins, ...apps.first.filter((item) => !pinIds.has(item.id))].filter(
    (item) => !hidden.has(item.id),
  );
  const first = icons.slice(0, 16);
  const more = [
    ...icons.slice(16),
    ...apps.more.filter((item) => !hidden.has(item.id) && !pinIds.has(item.id)),
  ];
  const pages = more.length ? allPages : compactPages;
  const { pane, preview, scroller, glass, bottom, select, onScroll, interrupt } = usePhonePager(
    home.active,
    pages,
  );
  const selectedApp = selected
    ? (apps.byId.get(selected) ?? apps.first.find((item) => item.id === selected))
    : undefined;
  const onHold = (app: PhoneApp) => {
    pacHaptic("light");
    setSelected(app.id);
    setPanel("quick");
  };
  const remove = (app: PhoneApp) =>
    save({
      hidden: [...layout.hidden, app.id],
      pinned: layout.pinned.filter((id) => id !== app.id),
    });
  const pin = (app: PhoneApp) => {
    save({
      hidden: layout.hidden.filter((id) => id !== app.id),
      pinned: [app.id, ...layout.pinned.filter((id) => id !== app.id)],
    });
    select("home");
  };
  const run = (app: PhoneApp) => {
    setPanel(null);
    setEditing(false);
    app.launch();
  };
  const openWidget = (kind: PhoneWidget) => {
    if (kind === "computer") setPanel("devices");
    else if (kind === "bots") nav.section("assistants");
    else if (kind === "clock") select("today");
    else {
      const calendar = apps.byId.get("pac.calendar");
      if (calendar) run(calendar);
      else setPanel("agenda");
    }
  };
  const search = () => setPanel("search");
  const names = { today: gt`Today`, home: gt`Home`, more: gt`More apps`, apps: gt`Apps` };
  const paneMain = pane === "home" || pane === "more";
  const close = () => setPanel(null);
  const bounds = useRef<{ x: number; y: number; top: number } | null>(null);
  const beginPull = (event: TouchEvent<HTMLDivElement>) => {
    const finger = event.touches[0];
    bounds.current =
      paneMain && !editing && finger && event.touches.length === 1
        ? {
            x: finger.clientX,
            y: finger.clientY,
            top: (event.target as HTMLElement).closest("[data-phone-page]")?.scrollTop ?? 0,
          }
        : null;
  };
  const endPull = (event: TouchEvent<HTMLDivElement>) => {
    const first = bounds.current;
    bounds.current = null;
    const finger = event.changedTouches[0];
    if (!first || !finger || Math.abs(finger.clientX - first.x) > 42) return;
    const delta = finger.clientY - first.y;
    if (delta > 78 && first.top < 1)
      setPanel(
        first.x > window.innerWidth * 0.76 ? "control" : first.y < 126 ? "notices" : "search",
      );
    else if (delta < -74 && first.y > window.innerHeight - 146) setPanel("windows");
  };
  const background = useItemMenuGesture<null>("data-touch-app", () => {
    setEditing(true);
    pacHaptic("selection");
  });
  usePhonePageBack(
    home.active && (panel || editing) ? () => (panel ? close() : setEditing(false)) : null,
  );

  return (
    <div
      data-pac-touch-home={pane}
      data-pac-phone-home=""
      data-pac-dark-viewer={darkPanel ? "" : undefined}
      data-wallpaper-tone={home.tone}
      data-large-icons={layout.large ? "" : undefined}
      data-finish={layout.finish}
      data-editing={editing ? "" : undefined}
      inert={!home.active}
      onTouchStart={beginPull}
      onTouchEnd={endPull}
      onTouchCancel={() => {
        bounds.current = null;
      }}
    >
      <div data-phone-library-glass="" ref={glass} aria-hidden />
      <div
        data-pac-touch-panes=""
        ref={scroller}
        onScroll={onScroll}
        onPointerDownCapture={interrupt}
        onWheelCapture={interrupt}
        onKeyDownCapture={interrupt}
      >
        <section data-phone-page="today" aria-label={names.today} inert={pane !== "today"}>
          {(pane === "today" || preview === "today") && (
            <Today
              home={home}
              apps={apps}
              visible={home.active && pane === "today"}
              layout={layout}
              save={save}
              open={openWidget}
              search={search}
            />
          )}
        </section>
        {(["home", "more"] as const).map((page) => {
          if (page === "more" && !more.length) return null;
          const hold = background.bind(null, !editing);
          return (
            <section
              key={page}
              data-phone-page={page}
              aria-label={names[page]}
              inert={pane !== page}
              {...hold}
              onPointerDown={(event) => {
                // Reset suppression from the previous hold even when its release never clicked.
                // Buttons handle their own long press, so only the wallpaper keeps this timer.
                hold.onPointerDown(event);
                if ((event.target as Element).closest("button")) background.cancelHold();
              }}
            >
              <div data-phone-icons-page="">
                {page === "home" ? (
                  <div data-phone-widget-pair="">
                    {layout.pair.map((kind, index) => (
                      <div key={kind} data-phone-widget-slot="">
                        <Widget
                          home={home}
                          kind={kind}
                          open={() => {
                            if (editing) {
                              setWidgetSlot(index === 0 ? 0 : 1);
                              setPanel("widgets");
                            } else openWidget(kind);
                          }}
                        />
                        <span>{titles[kind]}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div data-phone-widget-slot="">
                    <WorkWidget home={home} />
                    <span>{gt({
                      context: "PAC phone tab: projects and their sessions",
                    })`Workspace`}</span>
                  </div>
                )}
                {page === "home" && duo?.split && (
                  <div data-duo-resume="" inert={editing}>
                    <WorkWidget home={home} />
                  </div>
                )}
                <div data-phone-grid="">
                  {(page === "home" ? first : more).map((app) => (
                    <PhoneAppButton
                      key={app.id}
                      app={app}
                      run={run}
                      editing={editing}
                      onRemove={remove}
                      onHold={onHold}
                    />
                  ))}
                </div>
              </div>
            </section>
          );
        })}
        <section data-phone-page="apps" aria-label={names.apps} inert={pane !== "apps"}>
          {(pane === "apps" || preview === "apps") && (
            <PhoneLibrary apps={apps} run={run} onHold={onHold} onBack={() => select("home")} />
          )}
        </section>
      </div>
      <div data-phone-bottom-glass="" aria-hidden>
        <i />
        <i />
        <i />
      </div>
      <div data-phone-bottom="" ref={bottom} inert={!paneMain}>
        <div role="group" data-phone-pager="" aria-label={gt`Desktop pages`}>
          <div data-phone-dots="" inert={!editing && pane !== "more"}>
            {pages.map((page, index) => (
              <button
                key={page}
                type="button"
                aria-label={names[page]}
                aria-pressed={page === pane}
                style={{ "--dot-index": index } as CSSProperties}
                onClick={() => select(page)}
              >
                <span />
              </button>
            ))}
          </div>
          <div data-phone-spotlight-bar="" inert={editing || pane !== "home"}>
            <button
              type="button"
              aria-label={gt`Control Center`}
              onClick={() => setPanel("control")}
            >
              <ThemeLogo width={45} />
            </button>
            <button type="button" aria-label={gt`Search apps, files, and chats`} onClick={search}>
              <SearchIcon size={18} />
              <span className="truncate">{gt`Search apps, files, and chats`}</span>
            </button>
          </div>
          {!editing && pane === "home" && (
            <button
              className="sr-only focus:not-sr-only"
              type="button"
              onClick={() => select("apps")}
            >
              {names.apps}
            </button>
          )}
        </div>
        {(duo || window.__pacFormFactor === "tablet") && (
          <TouchDock
            counts={home.counts}
            onHold={(id) => {
              const app = apps.byId.get(id);
              if (app) onHold(app);
            }}
          />
        )}
      </div>
      {editing && paneMain && (
        <div data-phone-edit-bar="">
          <button
            data-pac-phone-capsule=""
            type="button"
            onClick={() => setPanel("edit")}
          >{gt`Edit`}</button>
          <button
            data-pac-phone-capsule=""
            type="button"
            onClick={() => setEditing(false)}
          >{gt`Done`}</button>
        </div>
      )}
      <Dialog.Root
        open={home.active && panel !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        {home.active && panel && (
          <Dialog.Portal>
            <Dialog.Backdrop data-phone-dim={panel} />
            <Dialog.Popup
              data-phone-panel={panel}
              onClick={(event) => {
                if (event.target === event.currentTarget) close();
              }}
              data-wallpaper-tone={home.tone}
              className="outline-none"
            >
              <Dialog.Title className="sr-only">
                {panel === "folder"
                  ? selectedApp?.title
                  : panel === "search"
                    ? gt`Search`
                    : gt`Home`}
              </Dialog.Title>
              {panel === "search" ? (
                <Spotlight apps={apps} home={home} close={close} />
              ) : (
                <PhoneHomePanels
                  home={home}
                  apps={apps}
                  panel={panel}
                  setPanel={setPanel}
                  selected={selectedApp}
                  run={run}
                  onHold={onHold}
                  layout={layout}
                  save={save}
                  widgetSlot={widgetSlot}
                  remove={remove}
                  pin={pin}
                  onHome={
                    first.some((app) => app.id === selectedApp?.id) ||
                    more.some((app) => app.id === selectedApp?.id)
                  }
                  edit={() => {
                    setEditing(true);
                    select("home");
                    close();
                  }}
                  close={close}
                />
              )}
            </Dialog.Popup>
          </Dialog.Portal>
        )}
      </Dialog.Root>
    </div>
  );
}
