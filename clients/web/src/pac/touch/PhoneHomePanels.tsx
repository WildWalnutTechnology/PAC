import { useGT } from "gt-react";
import { useRouter } from "@tanstack/react-router";
import {
  ArrowLeftRightIcon,
  ArrowUpRightIcon,
  ChevronRightIcon,
  CircleMinusIcon,
  HistoryIcon,
  LayoutGridIcon,
  PaintbrushIcon,
  PlusIcon,
  PowerIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import { useState, useRef } from "react";
import { DesktopGlyph, useEntryTitle } from "../desktop/glyphs";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { useDesktopConversations } from "../desktop/DesktopActivityWidgets";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { navigateToThread } from "./phoneThreadVisit";
import { pacPagePath } from "../pages.logic";
import { DeviceStatus } from "./DeviceStatus";
import { PhoneNotifications } from "./PhoneNotifications";
import { PhoneAgenda } from "./PhoneAgenda";
import { PhoneComputerSwitch, PhoneAccount } from "./PhoneAccount";
import { PhoneAppButton, type PhoneApp, type PhoneApps } from "./PhoneApps";
import {
  PhoneRings,
  useWidgetTitles,
  widgets,
  Widget,
  type PhoneHomeProps,
  type PhoneWidget,
} from "./PhoneWidgets";
import { defaultLayout, type PhoneHomeLayout } from "./phoneHomeLayout";
import { ViewCapture } from "./ViewCapture";

export type PanelName =
  | "notices"
  | "agenda"
  | "folder"
  | "devices"
  | "control"
  | "windows"
  | "quick"
  | "search"
  | "widgets"
  | "customize"
  | "edit";

interface PanelProps {
  home: PhoneHomeProps;
  apps: PhoneApps;
  panel: Exclude<PanelName, "search">;
  setPanel: (name: PanelName) => void;
  selected: PhoneApp | undefined;
  onHold: (item: PhoneApp) => void;
  layout: PhoneHomeLayout;
  save: (change: Partial<PhoneHomeLayout>) => void;
  widgetSlot: 0 | 1;
  edit: () => void;
  remove: (app: PhoneApp) => void;
  pin: (app: PhoneApp) => void;
  onHome: boolean;
  run: (app: PhoneApp) => void;
  close: () => void;
}

function Windows({ home, close }: PanelProps) {
  const gt = useGT();
  const title = useEntryTitle();
  return (
    <>
      <div data-phone-windows="">
        {home.windows.length ? (
          [...home.windows].reverse().map((tab) => {
            const name = tab.title || title(tab.kind, null);
            return (
              <section key={tab.id}>
                <header className="flex items-center gap-3 font-semibold text-white">
                  <DesktopGlyph kind={tab.kind} appId={tab.appId} size={38} />
                  <span className="mr-auto truncate">{name}</span>
                  <button
                    type="button"
                    className="grid size-11 place-items-center rounded-full bg-black/15"
                    aria-label={gt`Close` + " · " + name}
                    onClick={() => home.onCloseWindow(tab)}
                  >
                    <XIcon size={18} />
                  </button>
                </header>
                <button
                  type="button"
                  data-phone-window-card=""
                  onClick={() => {
                    close();
                    home.onSelectWindow(tab.id);
                  }}
                >
                  <DesktopGlyph kind={tab.kind} appId={tab.appId} size={88} />
                  <strong className="line-clamp-2 max-w-full break-words">{name}</strong>
                  <span className="text-base text-(--pac-touch-quiet)">
                    {title(tab.kind, name)}
                  </span>
                </button>
              </section>
            );
          })
        ) : (
          <p className="m-auto text-center text-lg font-semibold text-white">{gt`No open windows`}</p>
        )}
      </div>
      <button
        type="button"
        className="mx-auto min-h-11 px-5 font-medium"
        data-pac-phone-capsule=""
        onClick={close}
      >
        {gt`Open windows`} · {home.windows.length}
      </button>
    </>
  );
}

function ControlCenter({ home, apps, setPanel, close, run }: PanelProps) {
  const gt = useGT();
  const router = useRouter();
  const { tone, latencyMs, path } = home.readout;
  const status =
    tone === "online" ? gt`Connected` : tone === "connecting" ? gt`Connecting…` : gt`Offline`;
  return (
    <div data-phone-control="">
      <header className="flex items-center gap-3">
        <h1 className="mr-auto truncate text-pac-mobile-heading font-bold">
          <button
            type="button"
            aria-label={gt`Back`}
            onClick={close}
            className="min-h-11"
          >{gt`Control Center`}</button>
        </h1>
        <ViewCapture />
        <PhoneAccount />
      </header>
      <section>
        <button
          type="button"
          className="flex w-full items-center gap-3 text-left"
          onClick={() => setPanel("devices")}
        >
          <DesktopGlyph kind="computer" appId={PAC_APP_IDS.computer} size={62} />
          <span className="min-w-0 flex-1">
            <strong className="block truncate text-xl font-semibold">{home.name}</strong>
            <span className="mt-1 block truncate text-sm opacity-90">
              {status}
              {path &&
                " · " +
                  (path === "relay"
                    ? gt({ context: "connection path through a relay server" })`Relay`
                    : gt({ context: "connection path, peer to peer" })`Direct`)}
              {latencyMs !== null && " · " + latencyMs + " ms"}
            </span>
          </span>
          <ChevronRightIcon size={20} />
        </button>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <PhoneComputerSwitch>
            <ArrowLeftRightIcon size={16} />
            {gt`Switch cloud computer`}
          </PhoneComputerSwitch>
          <button
            type="button"
            className="flex min-h-11 items-center justify-center gap-2 rounded-full bg-white/15 text-sm font-medium"
            onClick={() => setPanel("devices")}
          >
            <PowerIcon size={17} />
            {gt`Device control`}
          </button>
        </div>
      </section>
      <div data-phone-controls="">
        {[PAC_APP_IDS.browser, PAC_APP_IDS.terminal, PAC_APP_IDS.network, PAC_APP_IDS.system].map(
          (id) => {
            const app = apps.byId.get(id);
            return (
              app && (
                <button type="button" key={id} onClick={() => run(app)}>
                  {app.icon(42)}
                  <span className="line-clamp-2">{app.title}</span>
                </button>
              )
            );
          },
        )}
      </div>
      <button
        type="button"
        aria-label={gt`System information`}
        onClick={() => {
          close();
          home.onSystem();
        }}
      >
        <PhoneRings info={home.system} />
      </button>
      <button
        type="button"
        className="mt-auto flex min-h-14 items-center justify-center gap-2 font-semibold text-(--pac-touch-ink)"
        data-pac-phone-capsule=""
        onClick={() => {
          close();
          void router.navigate({ to: pacPagePath("settings") });
        }}
      >
        <SettingsIcon size={19} />
        {gt`Settings`}
      </button>
    </div>
  );
}

function QuickActions({ home, selected, run, close, edit, remove, pin, onHome }: PanelProps) {
  const gt = useGT();
  const router = useRouter();
  const { latest } = useDesktopConversations(home.environmentId);
  if (!selected) return null;
  const chat = (hash: string) => {
    close();
    void router.navigate({ to: pacPagePath("desktop", "chats"), hash });
  };
  const dock = ["chats", "assistants", "files", "work"].includes(selected.id);
  return (
    <div data-phone-shortcuts="">
      <div className="mb-5">{selected.icon(86)}</div>
      <div data-phone-actions="">
        {selected.id === "chats" ? (
          <>
            <button type="button" onClick={() => chat("new")}>
              {gt`New chat`}
              <SquarePenIcon />
            </button>
            <button type="button" onClick={() => chat("search")}>
              {gt`Search chats`}
              <SearchIcon />
            </button>
            {latest && (
              <button
                type="button"
                onClick={() => {
                  close();
                  void navigateToThread(router, scopeThreadRef(home.environmentId, latest.id));
                }}
              >
                {gt`Resume last conversation`}
                <HistoryIcon />
              </button>
            )}
          </>
        ) : (
          <button type="button" onClick={() => run(selected)}>
            <span className="truncate">{selected.title}</span>
            <ArrowUpRightIcon />
          </button>
        )}
        <button type="button" onClick={edit}>
          {gt`Edit Home Screen`}
          <LayoutGridIcon />
        </button>
        {!dock &&
          (onHome ? (
            <button
              type="button"
              className="text-destructive"
              onClick={() => {
                remove(selected);
                close();
              }}
            >
              {gt`Remove from Home Screen`}
              <CircleMinusIcon />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                pin(selected);
                close();
              }}
            >
              {gt`Add to Home Screen`}
              <PlusIcon />
            </button>
          ))}
      </div>
    </div>
  );
}

function WidgetEditor({ home, widgetSlot, layout, save, close }: PanelProps) {
  const gt = useGT();
  const titles = useWidgetTitles();
  const [slot, setSlot] = useState(widgetSlot);
  const change = (kind: PhoneWidget) => {
    const next: [PhoneWidget, PhoneWidget] = [...layout.pair];
    if (next[1 - slot] === kind) next[1 - slot] = next[slot];
    next[slot] = kind;
    save({ pair: next });
    close();
  };
  return (
    <div data-phone-sheet="">
      <h2>{gt`Add Widget`}</h2>
      <div data-phone-segments="">
        {([0, 1] as const).map((i) => (
          <button type="button" key={i} aria-pressed={slot === i} onClick={() => setSlot(i)}>
            {titles[layout.pair[i]]}
          </button>
        ))}
      </div>
      <div data-phone-widget-pair="" className="gap-y-5">
        {widgets.map((kind) => (
          <div data-phone-widget-slot="" key={kind}>
            <Widget home={home} kind={kind} open={() => change(kind)} />
            <span>{titles[kind]}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Customize({ layout, save, home, close }: PanelProps) {
  const gt = useGT();
  const [choice, setChoice] = useState(layout);
  const finishes = {
    default: gt`Default`,
    dark: gt`Dark`,
    clear: gt({ context: "Liquid Glass style" })`Clear`,
    tinted: gt({ context: "Liquid Glass style" })`Tinted`,
  } as const;
  return (
    <div data-phone-sheet="">
      <div className="flex items-center justify-between">
        <button type="button" className="h-11 px-2" onClick={close}>{gt`Cancel`}</button>
        <button
          type="button"
          className="h-11 px-2 font-semibold text-(--pac-touch-blue)"
          onClick={() => {
            save(choice);
            close();
          }}
        >{gt`Done`}</button>
      </div>
      <div data-phone-segments="">
        <button
          type="button"
          aria-pressed={!choice.large}
          onClick={() => setChoice({ ...choice, large: false })}
        >{gt`Small icons`}</button>
        <button
          type="button"
          aria-pressed={choice.large}
          onClick={() => setChoice({ ...choice, large: true })}
        >{gt`Large icons`}</button>
      </div>
      <div className="grid grid-cols-4">
        {(["default", "dark", "clear", "tinted"] as const).map((key) => (
          <button
            key={key}
            type="button"
            data-finish={key}
            aria-pressed={choice.finish === key}
            className="flex flex-col items-center gap-2 text-sm aria-pressed:font-semibold aria-pressed:text-(--pac-touch-blue)"
            onClick={() => setChoice({ ...choice, finish: key })}
          >
            <span data-phone-tile="">
              <DesktopGlyph kind="app" appId="pac.calendar" size={50} />
            </span>
            <span className="max-w-full hyphens-auto wrap-anywhere">{finishes[key]}</span>
          </button>
        ))}
      </div>
      <button
        type="button"
        className="min-h-11 text-(--pac-touch-blue)"
        onClick={() => {
          close();
          home.onAppearance();
        }}
      >{gt`Wallpaper`}</button>
    </div>
  );
}

function AppFolder({
  selected,
  run,
  onHold,
  close,
}: Pick<PanelProps, "selected" | "run" | "onHold" | "close">) {
  const gt = useGT();
  const [page, setPage] = useState(0);
  const strip = useRef<HTMLDivElement>(null);
  const items = selected?.folder ?? [];
  const pages = Array.from({ length: Math.ceil(items.length / 9) }, (_, i) =>
    items.slice(9 * i, 9 * i + 9),
  );
  return (
    <div data-phone-folder="">
      <h2>
        <button type="button" aria-label={gt`Close`} onClick={close}>
          {selected?.title}
        </button>
      </h2>
      <div data-phone-folder-card="">
        <div
          data-phone-folder-pages=""
          ref={strip}
          onScroll={({ currentTarget }) => {
            if (currentTarget.clientWidth > 0)
              setPage(Math.round(currentTarget.scrollLeft / currentTarget.clientWidth));
          }}
        >
          {pages.map((rows) => (
            <div key={rows[0]!.id} data-phone-grid="">
              {rows.map((app) => (
                <PhoneAppButton key={app.id} app={app} run={run} onHold={onHold} />
              ))}
            </div>
          ))}
        </div>
        {pages.length > 1 && (
          <div data-phone-folder-dots="" role="group" aria-label={selected?.title}>
            {pages.map((rows, i) => (
              <button
                type="button"
                key={rows[0]!.id}
                aria-label={String(i + 1)}
                aria-pressed={i === page}
                onClick={() => {
                  const el = strip.current;
                  if (el) el.scrollTo({ left: i * el.clientWidth, behavior: "smooth" });
                }}
              >
                <span />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function PhoneHomePanels(props: PanelProps) {
  const gt = useGT();
  const { panel, selected, home, run, onHold, close, edit, setPanel, save } = props;
  const exit = (action: () => void) => () => {
    close();
    action();
  };
  return (
    <>
      {panel !== "control" &&
        panel !== "devices" &&
        panel !== "folder" &&
        panel !== "customize" &&
        panel !== "notices" &&
        panel !== "agenda" && (
          <button
            type="button"
            data-pac-phone-circle=""
            data-home-dismiss=""
            aria-label={gt`Close`}
            onClick={close}
          >
            <XIcon size={20} />
          </button>
        )}
      {panel === "folder" && (
        <AppFolder selected={selected} run={run} onHold={onHold} close={close} />
      )}
      {panel === "quick" && <QuickActions {...props} />}
      {panel === "control" && <ControlCenter {...props} />}
      {panel === "notices" && (
        <PhoneNotifications home={home} apps={props.apps} run={run} close={close} />
      )}
      {panel === "agenda" && <PhoneAgenda home={home} close={close} />}
      {panel === "windows" && <Windows {...props} />}
      {panel === "devices" && (
        <DeviceStatus
          api={home.api}
          id={home.environmentId}
          active={home.active}
          label={home.name}
          readout={home.readout}
          info={home.system}
          onBack={close}
          onCloud={exit(home.onCloud)}
          onNetwork={exit(home.onNetwork)}
          onSystem={exit(home.onSystem)}
        />
      )}
      {panel === "edit" && (
        <div data-phone-actions="">
          <button type="button" onClick={() => setPanel("widgets")}>
            {gt`Add Widget`}
            <PlusIcon />
          </button>
          <button type="button" onClick={() => setPanel("customize")}>
            {gt`Customize`}
            <PaintbrushIcon />
          </button>
          <button type="button" onClick={edit}>
            {gt`Edit Home Screen`}
            <LayoutGridIcon />
          </button>
          <button
            type="button"
            onClick={() => {
              save(defaultLayout);
              close();
            }}
          >
            {gt`Reset Home Screen`}
            <HistoryIcon />
          </button>
        </div>
      )}
      {panel === "customize" && <Customize {...props} />}
      {panel === "widgets" && <WidgetEditor {...props} />}
    </>
  );
}
