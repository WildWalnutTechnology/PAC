import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogDescription,
  DialogTitle,
} from "~/components/ui/dialog";
import snapshot from "@t3tools/pac-contracts/marketSnapshot.json";
import { MCP_SERVER_PRESETS, macOnlyCli } from "@t3tools/pac-contracts";
import { useGT, useMessages, useLocale } from "gt-react";
import {
  StarIcon,
  CheckIcon,
  FolderOpenIcon,
  ExternalLinkIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  ChevronDownIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuGroup,
  MenuGroupLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuItem,
} from "~/components/ui/menu";
import { cn } from "~/lib/utils";

import { usePacCompact } from "../shell/pacPhone";
import { PhoneAiosSearch, PhoneMemoryChrome } from "./PhoneMemoryChrome";
import { CatalogSection, ConnectedStack } from "../settings/ConnectorCatalog";
import { matchesServer, serverIconId, serverStatus } from "../settings/connectorStatus.logic";
import { ExtensionIcon } from "../settings/ExtensionIcon";
import { useLocalizedPreset } from "../settings/ConnectorsPage";
import { MiniBadge, PillButton, Segmented, SettingsNote, SettingsPageBody } from "../settings/ui";
import { usePacComputer } from "../usePacApi";
import {
  connectionState,
  curatedExtensions,
  detected,
  directRepository,
  EXTENSION_KINDS,
  isExtensionKind,
  marketInstallPlan,
  mergeMarket,
  readMarket,
  type CuratedExtension,
  type ExtensionFilter,
  type Repository,
} from "./extensionCatalog.logic";
import {
  directoryQuery,
  marketDirectory,
  marketOverview,
  marketResults,
  marketTopics,
  type MarketSort,
  type MarketItem,
  type MarketTopic,
} from "./marketDirectory.logic";
import { NativePluginDialog } from "./NativePluginDialog";
import {
  installedPlugin,
  installedTarget,
  pluginDescription,
  type NativePlugin,
} from "./nativePlugins.logic";
import { ExtensionDialog } from "./ExtensionDialog";
import { GitHubSkillsDialog } from "./GitHubSkillsDialog";
import type { AiosInventory } from "./useAiosInventory";
import { useOpenMemoryView } from "./useMemoryNav";

const batch = 48;
const baseline = readMarket(snapshot);
const views = { cli: "cli", mcp: "connectors", skill: "skills" } as const;

export default function ExtensionCatalog({
  initialKind,
  inventory,
}: {
  readonly initialKind: string;
  readonly inventory: AiosInventory;
}) {
  const gt = useGT();
  const m = useMessages();
  const { computer } = usePacComputer();
  const open = useOpenMemoryView();
  const localize = useLocalizedPreset();
  const compact = usePacCompact();
  const linux = (inventory.cli.data?.platform ?? computer?.os)?.toLowerCase() === "linux";
  const entries = mergeMarket(curatedExtensions(m, localize), baseline).filter(
    (entry) => !linux || entry.kind !== "cli" || !macOnlyCli(entry.id),
  );
  const byKey = new Map(entries.map((item) => [item.key, item]));
  const [kind, setKind] = useState<ExtensionFilter>(
    isExtensionKind(initialKind) ? initialKind : "all",
  );
  const [sort, setSort] = useState<MarketSort>(
    isExtensionKind(initialKind) ? "popular" : "recommended",
  );
  const [topic, setTopic] = useState<MarketTopic | "all">("all");
  const top = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(batch);
  const [active, setActive] = useState<CuratedExtension[]>([]);
  const [native, setNative] = useState<NativePlugin | null>(null);
  const [repo, setRepo] = useState<Repository | null>(null);
  const [draft, setDraft] = useState<{ kind: ExtensionFilter; sort: MarketSort } | null>(null);
  const [added, setAdded] = useState<CuratedExtension | null>(null);
  const labels = { all: gt`All`, mcp: "MCP", cli: "CLI", skill: "Skill", plugin: "Plugin" };
  const titles = {
    all: labels.all,
    work: gt`Work and teams`,
    documents: gt`Document tools`,
    design: gt`Design and media`,
    dev: gt`Development`,
    knowledge: gt`Search and docs`,
    data: gt`Data and monitoring`,
    business: gt`Business`,
    finance: gt`Payments and finance`,
    life: gt`Travel and maps`,
    other: gt`More plugins`,
  };
  const sorts = { recommended: gt`Recommended`, popular: gt`Popular`, latest: gt`Latest` };
  const directory = marketDirectory(entries, snapshot.stars);
  const connected = (inventory.servers.data?.servers ?? [])
    .filter((server) => serverStatus(server) === "connected")
    .map((server) => {
      const preset = MCP_SERVER_PRESETS.find(({ connect }) => matchesServer(server, connect));
      return { id: serverIconId(server.name, preset?.id), title: preset?.title ?? server.name };
    });
  const overview =
    topic === "all" && kind === "all" && sort === "recommended" && !query.trim()
      ? marketOverview(directory, (item) => {
          if (item.kind === "plugin") return false;
          const state = detected(item, inventory);
          return !!state && state !== "matched";
        })
      : null;
  const matches = overview ? [] : marketResults(directory, topic, kind, sort, query, labels, m);
  const chooseTopic = (next: MarketTopic | "all") => {
    setTopic(next);
    setLimit(batch);
  };
  const resetFilters = () => {
    chooseTopic("all");
    setKind("all");
    setSort("recommended");
  };
  const term = query.trim().replace(/\/$/u, "");
  const repository = directRepository(term);
  const showRepo =
    (kind === "all" || kind === "skill") && repository && (!repository.folder || !matches.length);
  const choose = (items: CuratedExtension[]) => {
    setAdded(null);
    setRepo(null);
    setActive(items);
  };
  const { source } = directoryQuery(query);
  const preferredHost = source === "codex" || source === "grok" ? source : undefined;
  const visible = matches.slice(0, limit);
  const titleCounts = new Map<string, number>();
  for (const item of visible) {
    titleCounts.set(item.title, (titleCounts.get(item.title) ?? 0) + 1);
  }
  const row = (item: MarketItem) => {
    const plugin = item.kind === "plugin" ? item : directory.byService.get(item.key);
    const host = preferredHost && plugin?.targets.find((entry) => entry.host === preferredHost);
    // A local Grok CLI installation does not tell us what is in the user's Grok Bot.
    const installed =
      host?.host === "grok"
        ? undefined
        : host
          ? installedTarget(host.name, host.host, inventory.plugins.data?.plugins)
          : item.kind === "plugin" && installedPlugin(item, inventory.plugins.data?.plugins);
    const state = host
      ? undefined
      : item.kind !== "plugin"
        ? detected(item, inventory)
        : kind !== "plugin" && item.server
          ? connectionState(item.server.name, item.server.url, inventory)
          : undefined;
    const showPlugin = plugin ? () => setNative(plugin) : undefined;
    const companions =
      item.kind === "skill" ? item.companions.flatMap((key) => byKey.get(key) ?? []) : [];
    return (
      <ExtensionRow
        key={item.key}
        item={item}
        label={labels[host ? "plugin" : item.kind]}
        description={item.kind === "plugin" ? pluginDescription(item, m) : item.description}
        showPlugin={showPlugin}
        connect={
          !host &&
          (item.kind === "mcp" || (item.kind === "plugin" && kind !== "plugin" && !!item.server))
        }
        showSource={(titleCounts.get(item.title) ?? 0) > 1}
        state={state ?? (installed ? (installed.enabled ? "installed" : "off") : undefined)}
        manual={
          item.kind === "cli" &&
          !!inventory.cli.data?.installPlans &&
          !marketInstallPlan(item.id, inventory.cli.data, computer?.os ?? "")?.canRun
        }
        companions={companions}
        action={() =>
          item.kind !== "plugin" && !host ? choose([item, ...companions]) : showPlugin?.()
        }
        manage={() => (item.kind !== "plugin" && !host ? open(views[item.kind]) : showPlugin?.())}
      />
    );
  };
  const filtered = kind !== "all" || sort !== "recommended";
  const moreTopics = marketTopics.slice(5);
  const moreActive = topic !== "all" && moreTopics.includes(topic);
  const filters = compact ? (
    <>
      <button
        type="button"
        data-pac-phone-circle=""
        aria-label={gt`Filter`}
        data-filtered={filtered ? "" : undefined}
        onClick={() => setDraft({ kind, sort })}
      >
        <SlidersHorizontalIcon size={20} />
      </button>
      {draft && (
        <Dialog open onOpenChange={(value) => !value && setDraft(null)}>
          <DialogPopup data-aios-popup="filter">
            <DialogHeader>
              <DialogTitle>{gt`Filter`}</DialogTitle>
              <button
                type="button"
                data-pac-phone-circle="solid"
                aria-label={gt`Done`}
                onClick={() => {
                  setKind(draft.kind);
                  setSort(draft.sort);
                  setLimit(batch);
                  setDraft(null);
                }}
              >
                <CheckIcon size={21} />
              </button>
            </DialogHeader>
            <DialogPanel>
              <p data-aios-caption="">{gt`Sort by`}</p>
              <Segmented
                label={gt`Sort by`}
                value={draft.sort}
                options={(["recommended", "popular", "latest"] as const).map((value) => ({
                  value,
                  label: sorts[value],
                }))}
                onChange={(value) => setDraft({ ...draft, sort: value })}
              />
              <p data-aios-caption="">{gt`Filter by type`}</p>
              <Segmented
                label={gt`Filter by type`}
                value={draft.kind}
                options={(["all", ...EXTENSION_KINDS] as const).map((value) => ({
                  value,
                  label: labels[value],
                }))}
                onChange={(value) => setDraft({ ...draft, kind: value })}
              />
            </DialogPanel>
            <DialogFooter>
              <button
                type="button"
                onClick={() => {
                  resetFilters();
                  setDraft(null);
                }}
              >{gt`Clear filters`}</button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </>
  ) : (
    <Menu>
      <MenuTrigger render={<PillButton />} aria-label={gt`Filter`}>
        <SlidersHorizontalIcon />
        {filtered ? (
          [kind !== "all" && labels[kind], sort !== "recommended" && sorts[sort]]
            .filter(Boolean)
            .join(" · ")
        ) : (
          <span className="hidden @sm:inline">{gt`Filter`}</span>
        )}
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>{gt`Sort by`}</MenuGroupLabel>
          <MenuRadioGroup
            value={sort}
            onValueChange={(value) => {
              if (value === "recommended" || value === "popular" || value === "latest") {
                setSort(value);
                setLimit(batch);
              }
            }}
          >
            {(["recommended", "popular", "latest"] as const).map((value) => (
              <MenuRadioItem key={value} value={value} closeOnClick>
                {sorts[value]}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>{gt`Filter by type`}</MenuGroupLabel>
          <MenuRadioGroup
            value={kind}
            onValueChange={(value) => {
              if (typeof value === "string" && (value === "all" || isExtensionKind(value))) {
                setKind(value);
                setLimit(batch);
              }
            }}
          >
            {(["all", ...EXTENSION_KINDS] as const).map((value) => (
              <MenuRadioItem key={value} value={value} closeOnClick>
                {labels[value]}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        {(filtered || topic !== "all") && (
          <>
            <MenuSeparator />
            <MenuItem onClick={resetFilters}>{gt`Clear filters`}</MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
  const catalog = (
    <>
      <div className="flex flex-col gap-6">
        <div ref={top} className="flex scroll-mt-24 flex-col gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">
              {compact ? (
                <PhoneAiosSearch
                  label={gt`Search plugins`}
                  placeholder={gt`Search plugins or paste a GitHub link`}
                  value={query}
                  onChange={(text) => {
                    setQuery(text);
                    setLimit(batch);
                  }}
                />
              ) : (
                <InputGroup size="lg">
                  <InputGroupAddon>
                    <SearchIcon className="size-4" />
                  </InputGroupAddon>
                  <InputGroupInput
                    type="search"
                    size="lg"
                    aria-label={gt`Search plugins`}
                    placeholder={gt`Search plugins or paste a GitHub link`}
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setLimit(batch);
                    }}
                  />
                </InputGroup>
              )}
            </div>
            {!compact && filters}
          </div>
          {(!compact || !showRepo) && (
            <div
              role="group"
              aria-label={gt`Category`}
              className="flex flex-wrap items-center gap-2"
            >
              {(["all", ...marketTopics.slice(0, 5)] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={topic === value}
                  className={topicClass(topic === value)}
                  onClick={() => chooseTopic(value)}
                >
                  {titles[value]}
                </button>
              ))}
              <Menu>
                <MenuTrigger render={<button type="button" className={topicClass(moreActive)} />}>
                  {moreActive ? titles[topic] : gt`More`}
                  <ChevronDownIcon className="size-3.5" />
                </MenuTrigger>
                <MenuPopup align="start">
                  {moreTopics.map((value) => (
                    <MenuItem key={value} onClick={() => chooseTopic(value)}>
                      {titles[value]}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            </div>
          )}
        </div>
        {added && (
          <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
            {added.kind === "mcp"
              ? gt`Connected ${{ name: added.title }}`
              : gt`Installed ${{ name: added.title }}`}
            <PillButton
              tone="ghost"
              onClick={() => open(views[added.kind])}
            >{gt`Manage`}</PillButton>
            <PillButton tone="ghost" onClick={() => setAdded(null)}>{gt`Dismiss`}</PillButton>
          </div>
        )}
        {showRepo &&
          (compact ? (
            <section data-aios-repo="">
              <header>
                <ExtensionIcon kind="repo" id="github" size="lg" />
                <div className="min-w-0 wrap-anywhere">
                  <h2>{repository.folder ? term : repository.title.replace("/", " / ")}</h2>
                  <p>{gt`GitHub repository`}</p>
                </div>
              </header>
              <p>{gt`Browse skills in the repository and choose the folder you need.`}</p>
              <button type="button" onClick={() => setRepo(repository)}>
                <FolderOpenIcon size={19} />
                {gt`Browse skills`}
              </button>
            </section>
          ) : (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-pac-card border border-foreground/10 bg-card p-4">
              <span className="min-w-0 text-sm wrap-anywhere">
                {repository.folder ? term : repository.title}
              </span>
              <PillButton onClick={() => setRepo(repository)}>{gt`Browse skills`}</PillButton>
            </div>
          ))}
        {overview ? (
          <>
            {overview.featured.length > 0 && (
              <CatalogSection title={gt`Recommended for you`}>
                {overview.featured.map(row)}
              </CatalogSection>
            )}
            {overview.sections.map((section) => (
              <CatalogSection
                key={section.topic}
                title={titles[section.topic]}
                hidden={section.total}
                onShowAll={() => {
                  chooseTopic(section.topic);
                  top.current?.scrollIntoView({ block: "start" });
                }}
              >
                {section.items.map(row)}
              </CatalogSection>
            ))}
          </>
        ) : matches.length ? (
          <CatalogSection
            title={
              source === "manus"
                ? gt`Services also listed by Manus`
                : query.trim()
                  ? gt`Search results`
                  : topic === "all"
                    ? sorts[sort]
                    : titles[topic]
            }
          >
            {visible.map(row)}
          </CatalogSection>
        ) : (
          !showRepo && (
            <div>
              <SettingsNote boxed>{gt`No matching extensions. Try another keyword.`}</SettingsNote>
              {(filtered || topic !== "all") && (
                <PillButton tone="ghost" onClick={resetFilters}>{gt`Clear filters`}</PillButton>
              )}
            </div>
          )
        )}
        {matches.length > limit && (
          <div className="flex justify-center">
            <PillButton onClick={() => setLimit(limit + batch)}>{gt`Load more`}</PillButton>
          </div>
        )}
      </div>
      {native && (
        <NativePluginDialog
          plugin={native}
          service={directory.connections.get(native.key)}
          preferredHost={preferredHost}
          preferService={kind !== "plugin"}
          inventory={inventory}
          onConnect={(service) => {
            setNative(null);
            choose([service]);
          }}
          onClose={() => setNative(null)}
        />
      )}
      {repo && (
        <GitHubSkillsDialog
          repo={repo}
          entries={byKey}
          inventory={inventory}
          onClose={() => setRepo(null)}
          onChoose={choose}
        />
      )}
      {active.length > 0 && (
        <ExtensionDialog
          items={active}
          inventory={inventory}
          onClose={() => setActive([])}
          onAdded={setAdded}
        />
      )}
    </>
  );
  if (compact)
    return (
      <PhoneMemoryChrome
        page={showRepo ? "discover/repository" : "discover"}
        {...(showRepo
          ? {
              back: () => {
                setQuery("");
                setLimit(batch);
              },
            }
          : {})}
        title={gt`Plugin marketplace`}
        standalone
        actions={filters}
        aside={
          <button
            type="button"
            onClick={() => open("connectors")}
          >{gt`Connected · ${{ count: connected.length }}`}</button>
        }
      >
        <div data-aios-market="">{catalog}</div>
      </PhoneMemoryChrome>
    );
  return (
    <SettingsPageBody
      wide
      title={gt`Plugin marketplace`}
      actions={<ConnectedStack items={connected} onClick={() => open("connectors")} />}
    >
      {catalog}
    </SettingsPageBody>
  );
}

function topicClass(active: boolean) {
  return cn(
    "inline-flex min-h-8 items-center gap-1 rounded-full px-3.5 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:min-h-11",
    active
      ? "bg-foreground text-background"
      : "bg-foreground/6 text-foreground/85 hover:bg-foreground/10",
  );
}

function ExtensionRow({
  item,
  label,
  description,
  showPlugin,
  connect,
  showSource,
  state,
  manual,
  companions,
  action,
  manage,
}: {
  readonly item: MarketItem;
  readonly connect: boolean;
  readonly showPlugin: (() => void) | undefined;
  readonly description: string;
  readonly label: string;
  readonly showSource: boolean;
  readonly state: ReturnType<typeof detected>;
  readonly manual: boolean;
  readonly companions: CuratedExtension[];
  readonly action: () => void;
  readonly manage: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const compact = usePacCompact();
  const url = new URL(item.url);
  const source =
    url.hostname === "github.com" ? url.pathname.split("/").slice(1, 3).join("/") : url.hostname;
  const id = item.kind === "mcp" ? item.preset.id : item.kind === "cli" ? item.command : item.name;
  const [details, setDetails] = useState(false);
  const installed = state && state !== "matched";
  const launch = () => {
    setDetails(false);
    action();
  };
  const actionLabel = installed
    ? gt`Related tools`
    : manual
      ? gt`Manual install`
      : connect
        ? gt`Connect`
        : gt`Install`;
  const statuses = {
    off: gt`Off`,
    configured: gt`Configured`,
    connected: gt`Connected`,
    attention: gt`Needs attention`,
    installed: gt`Installed`,
  };
  return (
    <article
      aria-label={[item.title, label, item.kind === "cli" ? item.command : ""]
        .filter(Boolean)
        .join(" · ")}
      className="relative -mx-2 flex min-w-0 items-center gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-foreground/[0.035]"
    >
      <ExtensionIcon kind={item.kind} id={id} source={item.url} />
      <button
        type="button"
        className="min-w-0 flex-1 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-pac-focus"
        aria-label={item.title}
        onClick={showPlugin ?? (() => setDetails(true))}
      >
        <span className="flex items-baseline gap-2">
          <span className="truncate text-sm font-semibold leading-5.5">{item.title}</span>
          {showSource && (
            <span className="min-w-0 truncate text-xs text-muted-foreground">{source}</span>
          )}
        </span>
        <span
          data-pac-extension-description=""
          className="block truncate text-pac-sm leading-5 text-muted-foreground"
        >
          <span className="text-xs">{label}</span> · {description}
        </span>
      </button>
      {installed ? (
        <PillButton
          tone="ghost"
          className="relative min-h-8 shrink-0 px-2 text-pac-sm font-medium text-muted-foreground"
          onClick={manage}
        >
          {statuses[state]}
        </PillButton>
      ) : (
        <PillButton
          tone="ghost"
          onClick={launch}
          className="relative min-h-8 shrink-0 bg-foreground/6 px-3.5 text-pac-sm font-medium hover:bg-foreground/12"
        >
          {actionLabel}
        </PillButton>
      )}
      {details && item.kind !== "plugin" && (
        <Dialog open onOpenChange={setDetails}>
          <DialogPopup data-pac-task-dialog="" className="max-w-md">
            <DialogHeader>
              {compact && <DialogTitle>{item.title}</DialogTitle>}
              <div data-aios-identity="" className="flex min-w-0 items-center gap-3 pr-6">
                <ExtensionIcon kind={item.kind} id={id} source={item.url} size="lg" />
                <div className="min-w-0">
                  {compact ? <h2>{item.title}</h2> : <DialogTitle>{item.title}</DialogTitle>}
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground wrap-anywhere hover:text-foreground"
                  >
                    {source}
                    <ExternalLinkIcon className="size-3 shrink-0" />
                  </a>
                </div>
              </div>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-4">
                <DialogDescription>{item.description}</DialogDescription>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>{label}</span>
                  {companions.map((extra) => (
                    <MiniBadge key={extra.key}>
                      {extra.title} · {extra.kind.toUpperCase()}
                    </MiniBadge>
                  ))}
                  {item.stars !== undefined && (
                    <span className="inline-flex items-center gap-1">
                      <StarIcon className="size-3.5" />
                      {item.stars.toLocaleString(locale)}
                    </span>
                  )}
                  {item.updatedAt && <time>{item.updatedAt.slice(0, 10)}</time>}
                  {state === "matched" && <MiniBadge>{gt`Same name found`}</MiniBadge>}
                </div>
                {item.kind === "cli" && (
                  <code className="block rounded-lg bg-muted p-3 wrap-anywhere">
                    {item.command}
                  </code>
                )}
                {!installed && (
                  <p className="text-sm leading-6">
                    {item.kind === "mcp"
                      ? gt`Review the tools before connecting.`
                      : item.kind === "cli"
                        ? gt`Review the install command before running it.`
                        : gt`Review the source before installing this skill.`}
                  </p>
                )}
              </div>
            </DialogPanel>
            <DialogFooter>
              {state && <Button variant="outline" onClick={manage}>{gt`Manage`}</Button>}
              {(!installed || companions.length > 0) && (
                <Button onClick={launch}>{actionLabel}</Button>
              )}
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </article>
  );
}
