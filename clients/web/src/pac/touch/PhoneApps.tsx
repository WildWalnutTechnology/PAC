import { APPS, isRetiredCatalogApp, type CatalogResponse } from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import {
  ArrowUpRightIcon,
  BellIcon,
  CircleMinusIcon,
  LayoutGridIcon,
  ListChecksIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { appDiscovery } from "../desktop/appCenter.logic";
import {
  CREATE_APP_ICON_ID,
  DEFAULT_DESKTOP_APP_IDS,
  PAC_APP_IDS,
  matchesAppTitle,
} from "../desktop/desktop.logic";
import { DesktopGlyph } from "../desktop/glyphs";
import { useApiGet } from "../desktop/useApiGet";
import { useDesktopMinute } from "../desktop/useDesktopWidget";
import { useDesktopSearch } from "../desktop/useDesktopSearch";
import { pacPagePath } from "../pages.logic";
import { APP_CATALOG_TIMEOUT_MS } from "../updates/appProgress";
import { useTouchAppCells } from "./TouchApps";
import { TouchIcon, type DockSection } from "./TouchIcon";
import type { PhoneHomeProps } from "./PhoneWidgets";
import { PacCountBadge } from "../shell/PacCountBadge";
import { useTouchNavigation } from "./navigation";
import { PhoneDictation } from "./PhoneDictation";
import { appAlphabet, indexApps } from "./phoneAppIndex";
import { useItemMenuGesture } from "./useItemMenuGesture";

const tools = ["pac.system", "pac.devices", "pac.egress", "pac.trash", "catalog.freshrss"];
const factoryOrder: readonly string[] = [
  ...DEFAULT_DESKTOP_APP_IDS,
  PAC_APP_IDS.browser,
  PAC_APP_IDS.devBrowser,
  PAC_APP_IDS.computer,
  PAC_APP_IDS.appCenter,
  PAC_APP_IDS.terminal,
  PAC_APP_IDS.memory,
  CREATE_APP_ICON_ID,
  PAC_APP_IDS.network,
  "pac.calendar",
  "pac.board",
  "utilities",
  "cloud",
  "pac.settings",
  "pac.tasks",
];
const categories = {
  suggestions: [
    "chats",
    "pac.calendar",
    "work",
    PAC_APP_IDS.browser,
    "files",
    "assistants",
    "pac.docs",
  ],
  office: [
    "pac.docs",
    "pac.slides",
    "pac.sheets",
    "pac.calendar",
    "pac.board",
    "pac.tasks",
    "pac.space",
  ],
  development: [PAC_APP_IDS.devBrowser, PAC_APP_IDS.browser, PAC_APP_IDS.terminal],
  creative: [
    "assistants",
    "chats",
    PAC_APP_IDS.memory,
    "pac.paper",
    "catalog.open-design",
    "pac.board",
    CREATE_APP_ICON_ID,
  ],
  utilities: [
    ...tools,
    PAC_APP_IDS.network,
    PAC_APP_IDS.computer,
    PAC_APP_IDS.appCenter,
    "pac.settings",
    "pac.windows",
    "pac.control",
    "pac.notifications",
  ],
};

export interface PhoneApp {
  id: string;
  title: string;
  aliases?: readonly string[] | undefined;
  icon: (size: number) => ReactNode;
  launch: () => void;
  unread?: number;
  folder?: readonly PhoneApp[];
}

function CalendarIcon({ size }: { size: number }) {
  const now = useDesktopMinute();
  const locale = useLocale();
  return (
    <span aria-hidden data-phone-calendar-icon="" style={{ width: size, height: size }}>
      <span>{now.toLocaleDateString(locale, { weekday: "short" })}</span>
      <span>{now.getDate()}</span>
    </span>
  );
}

function systemIcon(name: string, size: number) {
  return (
    <span data-phone-system-icon={name} style={{ width: size, height: size }} aria-hidden>
      {name === "pac.tasks" ? (
        <ListChecksIcon strokeWidth={1.8} />
      ) : name === "pac.notifications" ? (
        <BellIcon />
      ) : name === "pac.trash" ? (
        <Trash2Icon />
      ) : (
        <LayoutGridIcon />
      )}
    </span>
  );
}

function folderIcon(rows: readonly PhoneApp[], size: number) {
  return (
    <span data-phone-folder-icon="" style={{ width: size, height: size }} aria-hidden>
      {rows.slice(0, 9).map((row) => (
        <span key={row.id}>{row.icon(16)}</span>
      ))}
    </span>
  );
}

export function usePhoneApps(
  props: PhoneHomeProps,
  openPanel: (panel: "devices" | "windows" | "control" | "agenda" | "notices") => void,
  openFolder: (app: PhoneApp) => void,
) {
  const gt = useGT();
  const router = useRouter();
  const nav = useTouchNavigation();
  const cells = useTouchAppCells(props, true);
  const catalog = useApiGet<CatalogResponse>(
    props.active ? props.api : null,
    cells.some((cell) => cell.installed) ? APPS.catalog : null,
    undefined,
    { reuseMs: PAC_NAVIGATION_REUSE_MS, timeoutMs: APP_CATALOG_TIMEOUT_MS },
  );
  // Resolve every surface from the same live registry. Catalog metadata never
  // creates an icon, and a stale pin cannot resurrect a removed app.
  const { isListed } = appDiscovery(catalog.data);
  const installed = new Map(props.installedApps?.map((app) => [app.id, app]));
  const published = new Map(catalog.data?.apps.map((app) => [app.id, app]));
  const entries = cells.filter((cell) => {
    if (!cell.installed) return true;
    const app = installed.get(cell.id);
    if (app?.source === "custom" || (app && isRetiredCatalogApp(app.id))) return true;
    const entry = published.get(cell.id);
    if (!entry && catalog.data && !catalog.data.stale && catalog.data.discover !== null)
      return false;
    return isListed(
      app ??
        entry ?? {
          id: cell.id,
          source: cell.id.startsWith("catalog.") ? "catalog" : "pac",
        },
    );
  });
  const apps = new Map<string, PhoneApp>();
  const register = (app: PhoneApp) => apps.set(app.id, app);
  const calendar = (size: number) => <CalendarIcon size={size} />;
  for (const entry of entries) {
    register(
      entry.id === "pac.calendar" ? { ...entry, title: gt`Calendar`, icon: calendar } : entry,
    );
  }
  const special = (id: string, title: string, launch: () => void, icon?: PhoneApp["icon"]) =>
    register({ id, title, launch, icon: icon ?? ((size) => systemIcon(id, size)) });
  const dock: [DockSection, string][] = [
    ["chats", gt({ context: "PAC phone tab: conversations" })`Chats`],
    ["assistants", gt`BOTS`],
    ["work", gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`],
    ["files", gt({ context: "PAC phone tab: files" })`Files`],
  ];
  for (const [id, title] of dock) {
    register({
      id,
      title,
      launch: () => nav.section(id),
      icon: (size) => <TouchIcon name={id} size={size} />,
      unread: id === "files" ? 0 : props.counts[id === "assistants" ? "bots" : id],
    });
  }
  special("pac.system", gt`Work computer`, props.onSystem, (size) => (
    <DesktopGlyph phone kind="system" appId="pac.system" size={size} />
  ));
  special(
    "pac.devices",
    gt`Device control`,
    () => openPanel("devices"),
    (size) => <DesktopGlyph phone kind="app" appId="pac.device-control" size={size} />,
  );
  special(
    "pac.egress",
    gt`Network egress`,
    () => void router.navigate({ to: pacPagePath("settings", "network/egress") }),
    (size) => <DesktopGlyph phone kind="app" appId="pac.egress" size={size} />,
  );
  special(
    "pac.trash",
    gt`Trash`,
    () => void router.navigate({ to: pacPagePath("files", ":trash") }),
    (size) => <DesktopGlyph phone kind="app" appId="pac.trash" size={size} />,
  );
  special(
    "pac.tasks",
    gt`Tasks`,
    () => void router.navigate({ to: pacPagePath("desktop", "work"), hash: "task-overview" }),
  );
  special(
    "pac.settings",
    gt`Settings`,
    () => void router.navigate({ to: pacPagePath("settings") }),
    (size) => <DesktopGlyph phone kind="app" appId="pac.settings" size={size} />,
  );
  special("pac.notifications", gt`Notifications`, () => openPanel("notices"));
  special("pac.control", gt`Control Center`, () => openPanel("control"));
  special("pac.windows", gt`Open windows`, () => openPanel("windows"));
  const collect = (ids: readonly string[]) => ids.flatMap((id) => apps.get(id) ?? []);
  const byPreference = (ids: readonly string[]) => (a: PhoneApp, b: PhoneApp) => {
    const rank = (id: string) => (ids.includes(id) ? ids.indexOf(id) : ids.length);
    return rank(a.id) - rank(b.id);
  };
  const cloudOrder = ["catalog.excalidraw", "catalog.open-design", "catalog.opentv"];
  const extra = entries
    .filter((cell) => !factoryOrder.includes(cell.id) && !tools.includes(cell.id))
    .sort(byPreference(cloudOrder));
  const folder = (id: string, title: string, rows: readonly PhoneApp[]) => {
    if (!rows.length) return;
    const item: PhoneApp = {
      id,
      title,
      folder: rows,
      icon: (size) => folderIcon(rows, size),
      launch: () => openFolder(item),
    };
    register(item);
    return item;
  };
  const cloud = entries
    .filter((cell) => cell.installed && !factoryOrder.includes(cell.id))
    .sort(byPreference([...cloudOrder, "catalog.freshrss"]));
  const first = [
    ...collect(factoryOrder.slice(0, factoryOrder.indexOf("utilities"))),
    folder("utilities", gt`Utilities`, collect(tools)),
    folder("cloud", gt`Cloud apps`, extra),
    apps.get("pac.settings"),
    apps.get("pac.tasks"),
  ].filter((app): app is PhoneApp => !!app);
  const library = Array.from(apps.values());
  const recent = [
    ...new Set([
      ...props.windows.map((tab) => tab.appId).toReversed(),
      ...entries
        .filter((cell) => cell.installed)
        .map((cell) => cell.id)
        .toReversed(),
    ]),
  ];
  const grouped = [
    [gt`Suggestions`, collect(categories.suggestions)],
    [
      gt`Recently added`,
      collect(recent.length ? recent : [PAC_APP_IDS.appCenter, "pac.settings", "pac.windows"]),
    ],
    [gt`Productivity and office`, collect(categories.office)],
    [gt`Developer tools`, collect(categories.development)],
    [gt`Intelligence and creativity`, collect(categories.creative)],
    [gt`Utilities`, collect(categories.utilities)],
  ] as const;
  const folders = grouped.map(([label, rows], i) =>
    rows.length > 4 ? folder(`category-${i}`, label, rows) : undefined,
  );
  return { library, first, more: cloud, grouped, folders, byId: apps };
}

export type PhoneApps = ReturnType<typeof usePhoneApps>;

export function PhoneAppButton({
  app,
  run,
  onHold,
  editing = false,
  onRemove,
}: {
  app: PhoneApp;
  run: (app: PhoneApp) => void;
  onHold?: ((app: PhoneApp) => void) | undefined;
  editing?: boolean;
  onRemove?: ((app: PhoneApp) => void) | undefined;
}) {
  const gt = useGT();
  const hold = useItemMenuGesture<PhoneApp>("data-touch-app", (item) => onHold?.(item));
  return (
    <div data-phone-icon-slot="">
      <button
        type="button"
        data-touch-app={app.id}
        aria-label={app.title}
        {...hold.bind(app, !!onHold && !editing)}
        onClick={() => (editing ? onHold?.(app) : run(app))}
      >
        <span data-phone-tile="">
          {app.icon(64)}
          <PacCountBadge placement="dock" count={app.unread ?? 0} />
        </span>
        <span data-phone-icon-label="">
          <span className="truncate">
            {app.id === PAC_APP_IDS.network
              ? gt({ context: "iPhone Home Screen app label" })`Network`
              : app.title}
          </span>
        </span>
      </button>
      {editing && onRemove && (
        <button
          type="button"
          aria-label={gt`Remove from Home Screen` + " · " + app.title}
          data-phone-minus=""
          onClick={() => onRemove(app)}
        >
          <CircleMinusIcon size={23} />
        </button>
      )}
    </div>
  );
}

export function PhoneLibrary({
  apps,
  run,
  onHold,
  onBack,
}: {
  apps: PhoneApps;
  run: (app: PhoneApp) => void;
  onHold: (app: PhoneApp) => void;
  onBack: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [query, setQuery] = useState<string | null>(null);
  const title = gt`App Library`;
  const list = useRef<HTMLDivElement>(null);
  const found = indexApps(
    apps.library.filter(
      (item) => !query || matchesAppTitle(item.id, item.title, query, item.aliases),
    ),
    locale,
  );
  const alphabet = appAlphabet(found);
  const jump = (initial: string) => {
    const column = list.current;
    if (!column) return;
    const row = Array.from(column.querySelectorAll<HTMLElement>("[data-initial]")).find(
      (el) => alphabet.indexOf(el.dataset.initial!) >= alphabet.indexOf(initial),
    );
    column.scrollTop = row?.offsetTop ?? column.scrollHeight;
  };
  const scrub = (nav: HTMLElement, y: number) => {
    const box = nav.getBoundingClientRect();
    const index = Math.floor(((y - box.top) / box.height) * alphabet.length);
    jump(alphabet[Math.max(0, Math.min(index, alphabet.length - 1))]!);
  };
  return (
    <div data-phone-library="" data-index={query !== null ? "" : undefined}>
      <div className="flex shrink-0 items-center gap-2">
        <div data-phone-search-field="">
          <SearchIcon size={21} />
          <input
            type="search"
            value={query ?? ""}
            placeholder={title}
            aria-label={gt`Search apps`}
            onFocus={() => setQuery(query ?? "")}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button
              type="button"
              className="flex size-9 items-center justify-center"
              aria-label={gt`Clear search`}
              onClick={() => setQuery("")}
            >
              <XIcon size={18} />
            </button>
          ) : (
            <PhoneDictation value={query ?? ""} onText={setQuery} />
          )}
        </div>
        {query !== null && (
          <button
            type="button"
            className="h-11 shrink-0 text-base font-medium"
            onClick={() => setQuery(null)}
          >{gt`Cancel`}</button>
        )}
      </div>
      {query === null ? (
        <div data-phone-groups="">
          {apps.grouped.map(([label, rows], i) =>
            rows.length ? (
              <div key={label} data-phone-category="">
                <div>
                  {rows.slice(0, rows.length > 4 ? 3 : 4).map((app) => (
                    <PhoneAppButton key={app.id} app={app} run={run} onHold={onHold} />
                  ))}
                  {apps.folders[i] && (
                    <button type="button" aria-label={label} onClick={() => run(apps.folders[i]!)}>
                      {folderIcon(rows.slice(3, 7), 64)}
                    </button>
                  )}
                </div>
                <span className="truncate">{label}</span>
              </div>
            ) : null,
          )}
        </div>
      ) : (
        <div data-phone-directory="">
          <div ref={list} data-phone-index="" key={query}>
            {found.map(({ app, initial }, i) => (
              <button
                type="button"
                key={app.id}
                data-touch-app={app.id}
                data-initial={initial}
                aria-label={app.title}
                onClick={() => {
                  setQuery(null);
                  run(app);
                }}
              >
                <span aria-hidden>{initial !== found[i - 1]?.initial ? initial : null}</span>
                {app.icon(46)}
                <span className="flex-1 truncate">{app.title}</span>
              </button>
            ))}
            {!found.length && <p className="px-6 py-10 text-center">{gt`No results`}</p>}
          </div>
          {!query && (
            <div
              data-phone-alphabet=""
              style={
                alphabet.length > 32
                  ? { fontSize: `min(11px, ${82 / alphabet.length}cqh)` }
                  : undefined
              }
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                scrub(event.currentTarget, event.clientY);
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  scrub(event.currentTarget, event.clientY);
                }
              }}
            >
              {alphabet.map((initial) => (
                <button key={initial} type="button" onClick={() => jump(initial)}>
                  {initial}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <button
        type="button"
        className="mx-auto flex h-11 items-center gap-2 text-sm"
        onClick={onBack}
        aria-label={gt`Home`}
      >
        <span className="size-1.5 rounded-full bg-current opacity-50" />
        <span className="size-1.5 rounded-full bg-current" />
      </button>
    </div>
  );
}

export function Spotlight({
  apps,
  home,
  close,
}: {
  apps: PhoneApps;
  home: PhoneHomeProps;
  close: () => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const search = query.trim();
  const { hits, status } = useDesktopSearch(search, {
    scope: {
      api: home.api,
      environmentId: home.environmentId,
      computerLabel: home.name,
      windows: home.windows
        .filter((tab) => apps.byId.has(tab.appId))
        .map((tab) => ({
          id: tab.id,
          title: tab.title,
          open: () => home.onSelectWindow(tab.id),
        })),
      openFile: home.onOpenFile,
    },
    entries: [],
    onOpen: undefined,
    titleOf: (entry) => entry.title ?? entry.id,
  });
  const suggestions = apps.grouped[0][1];
  const results = search
    ? apps.library.filter((item) => matchesAppTitle(item.id, item.title, search, item.aliases))
    : suggestions;
  const launch = (action: () => void) => {
    close();
    action();
  };
  const first = results[0];
  return (
    <div data-phone-spotlight="">
      <div data-phone-spotlight-results="">
        {search && first && (
          <button
            type="button"
            className="mb-6 flex w-full items-center gap-4 px-2 text-start text-white"
            onClick={() => launch(first.launch)}
          >
            {first.icon(74)}
            <div className="flex-1 truncate">
              <strong className="text-xl font-semibold">{first.title}</strong>
              <p className="text-sm">{gt`App`}</p>
            </div>
            <ArrowUpRightIcon
              size={40}
              className="rounded-full border border-white/40 bg-white/25 p-2"
            />
          </button>
        )}
        {!search && <h2>{gt`Suggestions`}</h2>}
        <div data-phone-hit-group="">
          {results.slice(search ? 1 : 0, search ? 10 : 4).map((app) => (
            <button type="button" key={app.id} onClick={() => launch(app.launch)}>
              {app.icon(40)}
              <span className="truncate">{app.title}</span>
            </button>
          ))}
        </div>
        {Array.from(new Set(hits.map((hit) => hit.category))).map((category) => (
          <section key={category}>
            <h2>{category}</h2>
            <div data-phone-hit-group="">
              {hits
                .filter((hit) => hit.category === category)
                .map((hit) => (
                  <button key={hit.key} type="button" onClick={() => launch(hit.open)}>
                    {hit.icon}
                    <span className="min-w-0">
                      <span className="block truncate">{hit.title}</span>
                      {hit.detail && (
                        <span className="block truncate text-sm text-(--pac-touch-quiet)">
                          {hit.detail}
                        </span>
                      )}
                    </span>
                  </button>
                ))}
            </div>
          </section>
        ))}
        {(status || (!hits.length && !results.length)) && (
          <p className="py-4 text-center text-white" role="status">
            {status ?? gt`No results`}
          </p>
        )}
      </div>
      <form
        data-phone-search-field=""
        onSubmit={(event) => {
          event.preventDefault();
          const action = first?.launch ?? hits[0]?.open;
          if (search && action) launch(action);
        }}
      >
        <SearchIcon size={22} />
        <input
          type="search"
          autoFocus
          enterKeyHint="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={gt`Search`}
          placeholder={gt`Search apps, files, and chats`}
        />
        <PhoneDictation value={query} onText={setQuery} />
        <button
          type="button"
          aria-label={gt`Close`}
          className="grid size-11 shrink-0 place-items-center"
          onClick={close}
        >
          <XIcon size={19} />
        </button>
      </form>
    </div>
  );
}
