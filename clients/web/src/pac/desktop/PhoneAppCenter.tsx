import {
  type AppCategory,
  type CatalogApp,
  type InstalledApp,
  isSlidesApp,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import {
  ArrowUpRightIcon,
  BotIcon,
  BriefcaseBusinessIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleXIcon,
  CompassIcon,
  DatabaseIcon,
  EllipsisIcon,
  Grid2x2Icon,
  HammerIcon,
  LayoutGridIcon,
  NotebookTextIcon,
  PaletteIcon,
  PlayIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Switch } from "~/components/ui/switch";
import { appDescription } from "../appNames";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import { PhoneAccount } from "../touch/PhoneAccount";
import { PhoneDictation } from "../touch/PhoneDictation";
import { usePhoneWindowNavigation } from "../touch/PhoneWindowNavigation";
import {
  type AppCenterSection,
  type ParsedSection,
  categoryCounts,
  memoryLabel,
} from "./appCenter.logic";
import { hasDesktopWindow } from "./desktop.logic";
import { DiscoverDemos } from "./featured/DiscoverDemos";
import { DesktopGlyph } from "./glyphs";
import "./phoneAppCenter.css";

type MarketTab = "discover" | "capabilities" | "create" | "installed";

interface PhoneAppCenterProps {
  readonly section: ParsedSection;
  readonly computer: string | null;
  readonly catalog: readonly CatalogApp[];
  readonly results: readonly CatalogApp[];
  readonly selected: CatalogApp | undefined;
  readonly onInstalled: (app: InstalledApp) => void;
  readonly stale: boolean;
  readonly onSelect: (id: string | null) => void;
  readonly onSection: (section: AppCenterSection) => void;
  readonly query: string;
  readonly onQuery: (q: string) => void;
  readonly categoryLabel: (category: AppCategory) => string;
  readonly renderAppAction: (entry: CatalogApp, details?: boolean) => ReactNode;
  readonly renderStatus: (id: string, details?: boolean) => ReactNode;
  readonly renderConstraints: (entry: CatalogApp) => ReactNode;
  readonly renderRecovery: (app: InstalledApp) => ReactNode;
  readonly renderBusy: (app: InstalledApp) => ReactNode;
  readonly description: (app: InstalledApp) => string;
  readonly installed: readonly InstalledApp[];
  readonly allInstalled: ReadonlyMap<string, InstalledApp>;
  readonly onOpen: (app: InstalledApp) => void;
  readonly setRunning: (id: string, action: "start" | "stop") => void;
  readonly onLogs: (app: InstalledApp) => void;
  readonly onUninstall: (app: InstalledApp) => void;
  readonly refresh: () => void;
  readonly refreshing: boolean;
  readonly autoUpdate: boolean | undefined;
  readonly setAutoUpdate: ((checked: boolean) => void) | null;
  readonly updateAll: (() => void) | null;
  readonly updateCount: number;
  readonly updatesProgress: ReactNode;
  readonly alert: ReactNode;
  readonly loading: ReactNode;
  readonly capabilities: ReactNode;
  readonly studio: (manual: boolean) => ReactNode;
  readonly matchedCapabilities: readonly { id: string; title: string }[];
  readonly collections: readonly {
    readonly collection: { id: string; title: string };
    readonly apps: readonly CatalogApp[];
  }[];
}

function MarketGlyph({ app, size }: { app: CatalogApp | InstalledApp; size: number }) {
  return <DesktopGlyph kind="app" appId={app.id} icon={app.icon} size={size} />;
}

function MarketBar({
  active,
  search,
  go,
}: {
  active: MarketTab | "search";
  search: () => void;
  go: (tab: MarketTab) => void;
}) {
  const gt = useGT();
  const tabs = [
    { id: "discover", icon: CompassIcon, label: gt({ context: "app center section" })`Discover` },
    {
      id: "capabilities",
      icon: LayoutGridIcon,
      label: gt({ context: "app center section: services Agents can work with" })`Capabilities`,
    },
    { id: "create", icon: HammerIcon, label: gt({ context: "app center tab" })`Create` },
    { id: "installed", icon: Grid2x2Icon, label: gt({ context: "app center section" })`Installed` },
  ] as const;
  return (
    <nav data-pac-market-tabs="" aria-label={gt`Applications`}>
      <div data-pac-phone-capsule="">
        {tabs.map(({ id, icon: Icon, label }) => (
          <button
            type="button"
            key={id}
            onClick={() => go(id)}
            aria-current={active === id ? "page" : undefined}
          >
            <Icon size={23} strokeWidth={1.9} />
            <span className="max-w-full truncate">{label}</span>
          </button>
        ))}
      </div>
      <button
        type="button"
        data-pac-phone-capsule=""
        aria-label={gt`Search apps`}
        aria-current={active === "search" ? "page" : undefined}
        onClick={search}
      >
        <SearchIcon size={25} />
      </button>
    </nav>
  );
}

const categoryGlyphs = {
  productivity: BriefcaseBusinessIcon,
  developer: TerminalIcon,
  ai: BotIcon,
  design: PaletteIcon,
  data: DatabaseIcon,
  network: ShieldCheckIcon,
};

function MarketFeatures({
  collections,
  onCollection,
  onDemo,
}: {
  collections: PhoneAppCenterProps["collections"];
  onCollection: (id: string) => void;
  onDemo: () => void;
}) {
  const gt = useGT();
  const scroller = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const title = gt`PAC · Editor’s picks`;
  return (
    <section aria-label={title}>
      <div
        data-pac-market-features=""
        ref={scroller}
        onScroll={({ currentTarget }) =>
          setIndex(Math.round(currentTarget.scrollLeft / currentTarget.clientWidth))
        }
      >
        <div data-pac-market-art="discover">
          <small>{title}</small>
          <strong>{gt`Give your cloud computer new skills`}</strong>
          <button type="button" onClick={onDemo}>
            <PlayIcon size={17} />
            {gt`Watch demo`}
          </button>
        </div>
        {collections.map(({ collection, apps }) => (
          <button key={collection.id} type="button" onClick={() => onCollection(collection.id)}>
            <small>{title}</small>
            <strong>{collection.title}</strong>
            <span>
              {apps.slice(0, 4).map((entry) => (
                <MarketGlyph key={entry.id} app={entry} size={48} />
              ))}
            </span>
            <span>
              {gt`See all`}
              <ChevronRightIcon size={16} />
            </span>
          </button>
        ))}
      </div>
      {collections.length > 0 && (
        <div data-pac-market-links="">
          {[title, ...collections.map(({ collection }) => collection.title)].map((label, i) => (
            <button
              key={label}
              type="button"
              aria-label={label}
              aria-pressed={i === index}
              onClick={() => {
                const viewport = scroller.current;
                if (viewport)
                  viewport.scrollTo({
                    left: i * viewport.clientWidth,
                    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
                      ? "instant"
                      : "smooth",
                  });
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}
function CategoryRow({
  id,
  label,
  choose,
}: {
  id: AppCategory;
  label: string;
  choose: () => void;
}) {
  const Icon = categoryGlyphs[id];
  return (
    <button type="button" data-pac-market-category={id} onClick={choose}>
      <span aria-hidden>
        <Icon size={18} />
      </span>
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      <ChevronRightIcon size={16} />
    </button>
  );
}

export function PhoneAppCenter(props: PhoneAppCenterProps) {
  const gt = useGT();
  const formattingLocale = useFormattingLocale();
  const navigation = usePhoneWindowNavigation();
  const { section, selected, onSelect, onSection } = props;
  const [overlay, setOverlay] = useState<"categories" | "search" | "demo" | null>(null);
  const [manual, setManual] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const active =
    section.kind === "installed" || section.kind === "updates"
      ? "installed"
      : section.kind === "create" || section.kind === "capabilities"
        ? section.kind
        : "discover";
  const searching = overlay === "search";
  const categories = overlay === "categories";
  const demo = overlay === "demo";
  const subpage =
    section.kind === "category" || section.kind === "collection" || section.kind === "collections";
  const grouped = categories || active === "create";
  const go = (section: AppCenterSection, manual = false) => {
    setManual(manual);
    setOverlay(null);
    onSection(section);
  };
  const openSearch = () => {
    if (searching) {
      search.current?.focus();
      return;
    }
    onSection("discover");
    setOverlay("search");
  };
  const back = () => {
    if (selected) return onSelect(null);
    if (overlay || subpage) return go("discover");
    return navigation.back();
  };
  usePhonePageBack(back);
  const categoriesList = categoryCounts(props.catalog);
  const bucket = section.kind === "category" ? section.category : categoriesList[0]?.category;
  const matches = categoriesList.filter(
    ({ category }) =>
      !searching ||
      props.results.some((entry) => entry.category === category) ||
      props
        .categoryLabel(category)
        .toLocaleLowerCase()
        .includes(props.query.trim().toLocaleLowerCase()),
  );
  const showCategories = (
    <div data-pac-market-group="">
      {matches.map(({ category }) => (
        <CategoryRow
          key={category}
          id={category}
          label={props.categoryLabel(category)}
          choose={() => go(`category:${category}`)}
        />
      ))}
    </div>
  );
  const toolbar = (title?: string, trailing?: ReactNode) => (
    <header data-pac-market-head="">
      <button type="button" data-pac-phone-circle="" aria-label={gt`Back`} onClick={back}>
        <ChevronLeftIcon size={21} />
      </button>
      {title ? <h1>{title}</h1> : <span className="flex-1" />}
      {trailing ?? <span className="size-11" />}
    </header>
  );
  const searchField = (label: string) => (
    <div data-pac-market-search="">
      <SearchIcon size={21} strokeWidth={1.9} />
      <input
        type="search"
        value={props.query}
        placeholder={label}
        aria-label={label}
        enterKeyHint="search"
        ref={search}
        autoFocus={searching}
        onChange={(event) => props.onQuery(event.target.value)}
      />
      {props.query ? (
        <button
          type="button"
          aria-label={gt`Clear search`}
          onClick={() => {
            props.onQuery("");
            search.current?.focus();
          }}
        >
          <CircleXIcon size={20} />
        </button>
      ) : (
        <PhoneDictation key={label} onText={props.onQuery} />
      )}
    </div>
  );
  const rows = (entries: readonly CatalogApp[]) =>
    entries.length === 0 ? (
      <p className="px-5 py-10 text-center text-muted-foreground">{gt`No apps match.`}</p>
    ) : (
      <div data-pac-market-rows="">
        {entries.map((entry) => (
          <div data-pac-market-row="" key={entry.id}>
            <button type="button" onClick={() => onSelect(entry.id)}>
              <MarketGlyph app={entry} size={searching || section.kind === "updates" ? 56 : 44} />
              <span>
                <strong>{entry.title}</strong>
                <small>
                  {section.kind === "updates"
                    ? [
                        props.allInstalled.get(entry.id)?.version ?? entry.installedVersion,
                        entry.version,
                      ]
                        .filter(Boolean)
                        .join(" → ")
                    : appDescription(entry.id, entry.description)}
                </small>
              </span>
            </button>
            <div data-pac-market-action="">{props.renderAppAction(entry)}</div>
            {props.renderStatus(entry.id)}
          </div>
        ))}
      </div>
    );
  const appMenu = (app: InstalledApp, inTitle = false) => (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={gt`More actions`}
            data-pac-phone-circle={inTitle ? "" : undefined}
            className="grid size-11 place-items-center text-(--pac-touch-blue)"
          />
        }
      >
        <EllipsisIcon size={22} />
      </MenuTrigger>
      <MenuPopup align="end" data-pac-market-menu="">
        {hasDesktopWindow(app) && (
          <MenuItem onClick={() => props.onOpen(app)}>
            {gt({ context: "verb, opens an app" })`Open`}
            <ArrowUpRightIcon />
          </MenuItem>
        )}
        {app.kind !== "link" && (
          <>
            <MenuItem
              onClick={() => props.setRunning(app.id, app.state === "running" ? "stop" : "start")}
            >
              {app.state === "running"
                ? gt({ context: "stop an app" })`Stop`
                : gt({ context: "start an app" })`Start`}
              {app.state === "running" ? <SquareIcon /> : <PlayIcon />}
            </MenuItem>
            <MenuItem onClick={() => props.onLogs(app)}>
              {gt`Logs`}
              <NotebookTextIcon />
            </MenuItem>
          </>
        )}
        <MenuSeparator />
        <MenuItem variant="destructive" onClick={() => props.onUninstall(app)}>
          {gt`Uninstall`}
          <Trash2Icon />
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
  const details = (entry: CatalogApp) => {
    const installed = props.allInstalled.get(entry.id);
    return (
      <>
        {toolbar(undefined, installed ? appMenu(installed, true) : undefined)}
        <section data-pac-market-details="">
          <div data-pac-market-summary="">
            <MarketGlyph app={entry} size={113} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <h1>{entry.title}</h1>
              <p className="line-clamp-2">{appDescription(entry.id, entry.description)}</p>
              {entry.category && (
                <button
                  type="button"
                  onClick={() => entry.category && go(`category:${entry.category}`)}
                >
                  {props.categoryLabel(entry.category)}
                </button>
              )}
            </div>
          </div>
          <dl data-pac-market-specs="">
            <div>
              <dt>{gt`Version`}</dt>
              <dd>{entry.version}</dd>
            </div>
            {entry.memoryMb != null && (
              <div>
                <dt>{gt`Memory`}</dt>
                <dd>{memoryLabel(entry.memoryMb, formattingLocale)}</dd>
              </div>
            )}
            {entry.category && (
              <div>
                <dt>{gt`Category`}</dt>
                <dd>{props.categoryLabel(entry.category)}</dd>
              </div>
            )}
          </dl>
          {isSlidesApp(entry.id) && <div data-pac-market-art="slides" aria-hidden />}
          <p>{appDescription(entry.id, entry.description)}</p>
          <h2>{props.computer ? gt`Install on ${{ name: props.computer }}` : gt`Access`}</h2>
          <div data-pac-market-permissions="">
            {props.renderConstraints(entry)}
            {entry.opens?.length ? (
              <p>
                {gt`Opens`} · {entry.opens.join(", ")}
              </p>
            ) : null}
            {entry.kind === "link" && entry.linkUrl && <p>{entry.linkUrl}</p>}
            {entry.toolOnly && <p>{gt`Tools only`}</p>}
          </div>
          {props.renderStatus(entry.id, true)}
          {props.alert}
        </section>
        <div data-pac-market-primary="">{props.renderAppAction(entry, true)}</div>
      </>
    );
  };
  const home = (
    <>
      <MarketFeatures
        collections={props.collections}
        onCollection={(id) => go(`collection:${id}`)}
        onDemo={() => setOverlay("demo")}
      />
      <div data-pac-market-label="">
        <h2>{gt`For you`}</h2>
        {categoriesList.length > 0 && (
          <button
            type="button"
            onClick={() => setOverlay("categories")}
          >{gt`All categories`}</button>
        )}
      </div>
      {props.loading ?? rows(props.results)}
    </>
  );
  const library =
    section.kind === "updates" ? (
      <>
        {props.autoUpdate !== undefined && (
          <label data-pac-market-policy="">
            <RefreshCwIcon size={20} />
            <span className="flex-1">{gt`Automatically update installed apps`}</span>
            <Switch
              size="pac"
              checked={props.autoUpdate}
              disabled={!props.setAutoUpdate}
              onCheckedChange={(enabled) => props.setAutoUpdate?.(enabled)}
            />
          </label>
        )}
        <div data-pac-market-label="">
          <h2>{gt`Available updates`}</h2>
          {props.updateCount > 0 && (
            <button
              type="button"
              disabled={!props.updateAll}
              onClick={() => props.updateAll?.()}
            >{gt`Update all`}</button>
          )}
        </div>
        {props.updatesProgress}
        {props.stale && props.updateCount > 0 && (
          <p
            role="status"
            className="py-3 text-sm text-pac-warn-text"
          >{gt`Showing the last available app catalog.`}</p>
        )}
        {props.loading ??
          (props.updateCount === 0 ? (
            <p className="p-5 text-muted-foreground">
              {props.stale
                ? gt`Showing the last available app catalog.`
                : props.refreshing
                  ? gt`Checking…`
                  : gt`All apps are up to date.`}
            </p>
          ) : (
            rows(props.results)
          ))}
        <button
          type="button"
          data-pac-market-refresh=""
          onClick={props.refresh}
          disabled={props.refreshing}
        >
          <RefreshCwIcon size={19} />
          {gt`Check for updates`}
        </button>
      </>
    ) : (
      <>
        {searchField(gt`Search installed apps`)}
        <div data-pac-market-label="">
          <h2>{props.computer ?? gt`My apps`}</h2>
        </div>
        {props.loading ??
          (props.installed.length ? (
            props.installed.map((app) => (
              <div data-pac-market-row="" key={app.id}>
                <button type="button" onClick={() => props.onInstalled(app)}>
                  <MarketGlyph app={app} size={56} />
                  <span>
                    <strong>{app.title}</strong>
                    <small>{props.description(app)}</small>
                  </span>
                </button>
                {props.renderBusy(app) ?? (
                  <>
                    {props.renderRecovery(app)}
                    {appMenu(app)}
                  </>
                )}
              </div>
            ))
          ) : (
            <p className="p-5 text-center text-muted-foreground">
              {props.query ? gt`No apps match.` : gt`Nothing installed yet.`}
            </p>
          ))}
      </>
    );
  const title = searching
    ? gt`Search`
    : section.kind === "collections"
      ? gt`Collections`
      : demo
        ? gt`Watch demo`
        : categories
          ? gt`App categories`
          : section.kind === "category"
            ? props.categoryLabel(section.category)
            : section.kind === "collection"
              ? (props.collections.find((c) => c.collection.id === section.id)?.collection.title ??
                gt`Applications`)
              : active === "create"
                ? gt`Create app`
                : undefined;
  const headerTitle =
    active === "installed"
      ? gt({ context: "app center section" })`Installed`
      : active === "capabilities"
        ? gt({ context: "app center section: services Agents can work with" })`Capabilities`
        : gt({ context: "app center section" })`Discover`;
  return (
    <div data-pac-phone-market="" className="h-dvh" data-grouped={grouped ? "" : undefined}>
      {selected ? (
        details(selected)
      ) : (
        <>
          {toolbar(
            title,
            categories || subpage ? (
              <button
                type="button"
                data-pac-phone-circle=""
                aria-label={gt`Search apps`}
                onClick={openSearch}
              >
                <SearchIcon size={21} />
              </button>
            ) : active === "installed" ? (
              <button
                type="button"
                className="min-h-11 text-(--pac-touch-blue)"
                onClick={() => go("create", true)}
              >
                {gt`Add from Docker`}
              </button>
            ) : active === "create" ? (
              <Menu>
                <MenuTrigger
                  render={
                    <button type="button" data-pac-phone-circle="" aria-label={gt`More actions`} />
                  }
                >
                  <EllipsisIcon size={22} />
                </MenuTrigger>
                <MenuPopup align="end" data-pac-market-menu="">
                  <MenuItem onClick={() => go("installed")}>
                    {gt`Manage installed apps`}
                    <Grid2x2Icon />
                  </MenuItem>
                  <MenuItem onClick={openSearch}>
                    {gt`Search apps`}
                    <SearchIcon />
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : active === "discover" && !title ? (
              <PhoneAccount />
            ) : undefined,
          )}
          <div data-pac-market-scroll="" key={overlay ?? section.kind}>
            {!title && <h1>{headerTitle}</h1>}
            {props.alert}
            {demo ? (
              <DiscoverDemos />
            ) : searching ? (
              <>
                {searchField(gt`Search apps`)}
                <h2>{gt`Apps`}</h2>
                {props.loading ?? rows(props.results)}
                {props.matchedCapabilities.length > 0 && (
                  <>
                    <h2>{gt({
                      context: "app center section: services Agents can work with",
                    })`Capabilities`}</h2>
                    <div data-pac-market-group="">
                      {props.matchedCapabilities.map((pack) => (
                        <button
                          type="button"
                          key={pack.id}
                          onClick={() => {
                            go("capabilities");
                            props.onQuery(pack.title);
                          }}
                        >
                          {pack.title}
                          <ChevronRightIcon size={16} />
                        </button>
                      ))}
                    </div>
                  </>
                )}
                {matches.length > 0 && (
                  <>
                    <h2>{gt`Related categories`}</h2>
                    {showCategories}
                  </>
                )}
              </>
            ) : categories ? (
              <>
                {showCategories}
                {bucket && (
                  <>
                    <div data-pac-market-label="">
                      <h2>{props.categoryLabel(bucket)}</h2>
                      <button
                        type="button"
                        onClick={() => go(`category:${bucket}`)}
                      >{gt`See all`}</button>
                    </div>
                    <div data-pac-market-group="">
                      {rows(props.catalog.filter((app) => app.category === bucket).slice(0, 3))}
                    </div>
                  </>
                )}
              </>
            ) : active === "installed" ? (
              <>
                <div data-pac-market-segments="">
                  <button
                    type="button"
                    aria-pressed={section.kind === "installed"}
                    onClick={() => go("installed")}
                  >{gt({ context: "app center section" })`Installed`}</button>
                  <button
                    type="button"
                    aria-pressed={section.kind === "updates"}
                    onClick={() => go("updates")}
                  >
                    {gt({ context: "app center section" })`Updates`} {props.updateCount || ""}
                  </button>
                </div>
                {library}
              </>
            ) : active === "capabilities" ? (
              <>
                {searchField(gt`Search capabilities`)}
                {props.capabilities}
              </>
            ) : active === "create" ? (
              props.studio(manual)
            ) : section.kind === "collections" ? (
              props.collections.map(({ collection, apps }) => (
                <section key={collection.id}>
                  <div data-pac-market-label="">
                    <h2>{collection.title}</h2>
                    <button
                      type="button"
                      onClick={() => go(`collection:${collection.id}`)}
                    >{gt`See all`}</button>
                  </div>
                  {rows(apps)}
                </section>
              ))
            ) : subpage ? (
              (props.loading ?? rows(props.results))
            ) : (
              home
            )}
          </div>
          {!demo && (
            <MarketBar
              active={searching ? "search" : active}
              search={openSearch}
              go={(tab) => go(tab)}
            />
          )}
        </>
      )}
    </div>
  );
}
