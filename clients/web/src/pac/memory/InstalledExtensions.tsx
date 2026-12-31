import { useAiosVisitField } from "./phoneAiosVisit";
import { TouchLoading } from "../cache/PhoneLoading";
import {
  MEMORY_API,
  MCP_SERVER_PRESETS,
  type McpServerInfo,
  type PacHarnessPlugin,
  TOOLKIT,
  TOOLS,
  type ToolUsage,
  type ToolInfo,
  type SkillInfo,
} from "@t3tools/pac-contracts";
import { part, plural, T, useGT, useLocale } from "gt-react";
import {
  BlocksIcon,
  ClockIcon,
  EllipsisIcon,
  StoreIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
} from "lucide-react";
import { useState } from "react";
import { OpenAI } from "~/components/Icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Switch } from "~/components/ui/switch";
import {
  Dialog,
  DialogPanel,
  DialogHeader,
  DialogFooter,
  DialogPopup,
  DialogTitle,
  DialogDescription,
} from "~/components/ui/dialog";
import { cn } from "~/lib/utils";
import { ExtensionIcon } from "../settings/ExtensionIcon";
import {
  ConnectorToolsList,
  ConnectorToolsToolbar,
  OAuthDialog,
  useConnectorToolFilter,
  useLocalizedPreset,
} from "../settings/ConnectorsPage";
import {
  HARNESS_SOURCE_NAMES,
  harnessEntriesToShow,
  harnessEntryOff,
  harnessSources,
  type HarnessEntry,
} from "../settings/harnessCapabilities.logic";
import { matchesServer, serverIconId, serverStatus } from "../settings/connectorStatus.logic";
import { toolsOfServer } from "../settings/data.logic";
import type { PacTone } from "../settings/ui.logic";
import {
  InlineError,
  PillButton,
  Segmented,
  SettingsNote,
  SettingsPageBody,
  StatusDot,
} from "../settings/ui";
import { usePacApi, usePacResource } from "../usePacApi";
import { isPacApiError } from "../api";
import { inventoryState } from "./phoneInventory";

import { usePacCompact } from "../shell/pacPhone";
import { navRow } from "./MemoryShell";
import type { MemoryView } from "./memoryNav.logic";
import type { AiosInventory } from "./useAiosInventory";
import { useOpenMemoryView } from "./useMemoryNav";

const types = ["mcp", "skill", "cli", "plugin"] as const;
export type Category = (typeof types)[number];
const labels = { mcp: "MCP", skill: "Skill", cli: "CLI", plugin: "Plugin" };
const manage = { mcp: "connectors", skill: "skills", cli: "cli", plugin: "plugins" } as const;
interface Entry {
  key: string;
  kind: Category;
  name: string;
  icon: string;
  description: string;
  status: string;
  skill?: SkillInfo;
  tools?: ToolInfo[];
  server?: McpServerInfo;
  plugin?: PacHarnessPlugin;
  tone?: PacTone;
  countLabel?: string;
  last?: string | undefined;
  warning?: boolean;
}

export function useInstalled(data: AiosInventory) {
  const gt = useGT();
  const tools = usePacResource<{ tools: ToolInfo[] }>(TOOLS.list, { persist: false });
  const usage = usePacResource<{ usage: ToolUsage[] }>(TOOLKIT.usage, { persist: false });
  const last = new Map(usage.data?.usage?.map((row) => [row.tool, row.lastAt]));
  const entries: Entry[] = [];
  function extra(kind: "mcp" | "skill", harness: HarnessEntry[] | undefined) {
    const managed = new Set(
      entries.filter((row) => row.kind === kind).map((row) => row.server?.name ?? row.name),
    );
    for (const item of harnessEntriesToShow(harness ?? [], managed)) {
      const source = harnessSources(item)
        .map((s) => HARNESS_SOURCE_NAMES[s])
        .join(" · ");
      entries.push({
        key: kind + ":harness:" + item.name,
        kind,
        name: item.name,
        icon: item.name,
        description: item.description || source,
        status: harnessEntryOff(item) ? gt`Off` : source,
      });
    }
  }
  const localize = useLocalizedPreset();
  for (const server of data.servers.data?.servers ?? []) {
    const members = toolsOfServer(tools.data?.tools ?? [], server.name);
    const preset = MCP_SERVER_PRESETS.find((item) => matchesServer(server, item.connect));
    const source = preset && localize(preset);
    const count = server.toolCount ?? members.length;
    const state = serverStatus(server);
    const status = {
      removing: gt`Off`,
      signin: gt`Sign in again`,
      down: gt`Unreachable`,
      pending: gt`Needs your review`,
      inactive: gt`Needs attention`,
      connected: gt`Connected`,
      checking: gt`Configured`,
    }[state];
    entries.push({
      key: "server:" + server.name,
      kind: "mcp",
      name: source?.title ?? server.name,
      icon: serverIconId(server.name, preset?.id),
      description: source?.description ?? "",
      countLabel: gt`${plural({ count }, { one: part`${{ count }} tool`, other: part`${{ count }} tools` })}`,
      status,
      tone:
        state === "connected"
          ? "ok"
          : state === "down"
            ? "error"
            : state === "checking" || state === "removing"
              ? "off"
              : "warn",
      server,
      tools: members,
      last: members
        .map((t) => last.get(t.name))
        .filter((v): v is string => !!v)
        .sort()
        .at(-1),
    });
  }
  extra("mcp", data.harnessServers);
  for (const skill of data.skills.data?.skills ?? []) {
    const source = skill.builtin ? gt`Built in` : skill.shared ? gt`Shared` : gt`Personal`;
    entries.push({
      key: (skill.shared ? "shared:" : "mine:") + skill.name,
      kind: "skill",
      icon: skill.name,
      name: skill.name,
      description: skill.description || source,
      status: !skill.enabled ? gt`Off` : skill.missingTools?.length ? gt`Needs attention` : source,
      warning: skill.enabled && !!skill.missingTools?.length,
      skill,
    });
  }
  extra("skill", data.harnessSkills);
  for (const tool of data.cli.data?.tools ?? []) {
    entries.push({
      key: "cli:" + tool.id + ":" + tool.path,
      kind: "cli",
      name: tool.name,
      icon: tool.command,
      description: [tool.command, tool.version].filter(Boolean).join(" · "),
      status:
        tool.auth?.state === "expired"
          ? gt`Sign in again`
          : tool.auth?.state === "signed-out"
            ? gt`Sign in`
            : tool.update
              ? gt`Update available`
              : gt`Installed`,
      warning: !!tool.update || tool.auth?.state === "expired" || tool.auth?.state === "signed-out",
    });
  }
  for (const plugin of data.plugins.data?.plugins ?? []) {
    const provider = HARNESS_SOURCE_NAMES[plugin.source];
    entries.push({
      key: "plugin:" + plugin.source + ":" + plugin.id,
      kind: "plugin",
      plugin,
      name: plugin.name,
      icon: plugin.id,
      description: [provider, plugin.version, plugin.projectOnly && gt`Project only`]
        .filter(Boolean)
        .join(" · "),
      status: plugin.enabled ? gt`On` : gt`Off`,
      tone: plugin.enabled ? "ok" : "off",
    });
  }
  return { entries, tools, usage, data };
}
type Installed = ReturnType<typeof useInstalled>;
export function InstalledNav({ count, view }: { count: number; view: MemoryView }) {
  const gt = useGT();
  const open = useOpenMemoryView();


  return (
    <>
      <div className="min-h-0 flex-1 overflow-auto pt-2">
        <button
          type="button"
          data-aios-target=""
          className={navRow}
          aria-current={view !== "discover" && view !== "activity" ? "page" : undefined}
          onClick={() => open("extensions")}
        >
          <BlocksIcon className="size-4" />
          {gt`Plugins`}
          <span className="ml-auto text-xs tabular-nums text-muted-foreground">{count}</span>
        </button>
      </div>
      <button
        type="button"
        data-aios-target=""
        className={navRow}
        aria-current={view === "discover" ? "page" : undefined}
        onClick={() => open("discover")}
      >
        <StoreIcon className="size-4" />
        {gt`Market`}
      </button>
    </>
  );
}

function SkillToggle({ skill, reload }: { skill: SkillInfo; reload: () => void }) {
  const gt = useGT();
  const api = usePacApi();
  const [state, setState] = useState<"busy" | "error" | "ready">("ready");
  return (
    <>
      {state === "error" && (
        <span role="alert" className="text-xs text-destructive">{gt`Try again`}</span>
      )}
      <Switch
        size="pac"
        checked={skill.enabled}
        disabled={!api || state === "busy"}
        aria-label={gt`Turn ${{ name: skill.name }} on or off`}
        onCheckedChange={(enabled) => {
          if (!api) return;
          setState("busy");
          void api.put(MEMORY_API.skillState(skill.name), { enabled, shared: skill.shared }).then(
            () => {
              reload();
              setState("ready");
            },
            () => setState("error"),
          );
        }}
      />
    </>
  );
}

export function ExtensionOverview({
  installed,
  category,
}: {
  installed: Installed;
  category: Category | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const open = useOpenMemoryView();
  const [query, setQuery] = useAiosVisitField("installedQuery", "", category);
  const [sort, setSort] = useAiosVisitField("installedSort", "recent", category);
  const [filter, setFilter] = useAiosVisitField("installedType", category, category);
  const [focus, setFocus] = useState("");
  const [reauthorizing, setReauthorizing] = useState("");
  const [expanded, setExpanded] = useAiosVisitField("installedExpanded", false, category);
  const compact = usePacCompact();
  const { entries, data } = installed;
  const resources = { mcp: data.servers, skill: data.skills, cli: data.cli, plugin: data.plugins };
  // Older ACO versions can still show all their other tools without a plugin inventory.
  const kinds = types.filter(
    (kind) =>
      !(
        kind === "plugin" &&
        isPacApiError(data.plugins.error) &&
        data.plugins.error.status === 404
      ),
  );
  const selected = (category);
  const supported = kinds.filter((kind) => !selected || kind === selected);
  const term = query.trim().toLowerCase();
  const names = new Intl.Collator(locale, { numeric: true });
  const visible = entries
    .filter(
      (row) =>
        (!selected || row.kind === selected) &&
        [
          row.name,
          row.description,
          row.status,
          row.kind,
          row.icon,
          row.server?.name,
          row.server?.transport,
          row.countLabel,
        ]
          .join(" ")
          .toLowerCase()
          .includes(term),
    )
    .sort((a, b) =>
      sort === "recent"
        ? (b.last ?? "").localeCompare(a.last ?? "") || names.compare(a.name, b.name)
        : names.compare(a.name, b.name),
    );
  const current = entries.find((e) => e.key === focus);
  const reauthEntry = entries.find((e) => e.key === reauthorizing && e.server);
  const dates = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const dialogs = (
    <>
      {current && (
        <ExtensionDetail
          key={current.key}
          entry={current}
          installed={installed}
          onClose={() => setFocus("")}
          onReauthorize={() => {
            setFocus("");
            setReauthorizing(current.key);
          }}
        />
      )}
      {reauthEntry?.server && (
        <OAuthDialog
          reauthorize={reauthEntry.server.name}
          title={reauthEntry.name}
          onClose={() => setReauthorizing("")}
          onAdded={() => {
            setReauthorizing("");
            installed.tools.reload();
            installed.data.servers.reload();
          }}
        />
      )}
    </>
  );

  return (
    <SettingsPageBody wide title={gt`Plugins`}>
      <div data-aios-installed="" className="flex flex-col gap-4">
        <InputGroup size="lg">
          <InputGroupAddon>
            <SearchIcon className="size-4" />
          </InputGroupAddon>
          <InputGroupInput
            size="lg"
            type="search"
            value={query}
            placeholder={gt`Search plugins`}
            aria-label={gt`Search plugins`}
            onChange={(e) => {
              setQuery(e.target.value);
              setExpanded(false);
            }}
          />
        </InputGroup>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span className="mr-auto">
            {gt`Installed`} · {visible.length}
          </span>
          {category && (
            <PillButton tone="ghost" onClick={() => open("extensions")}>
              {labels[category]} · {gt`Clear filters`}
            </PillButton>
          )}
          <Segmented
            label={gt`Sort by`}
            value={sort}
            onChange={setSort}
            options={[
              { value: "recent", label: gt`Recent calls` },
              { value: "name", label: gt`Name` },
            ]}
          />
        </div>
        {supported.map((kind) => {
          const state = inventoryState([resources[kind]]);
          return state.phase === "error" ? (
            <div key={kind} className="flex items-center gap-2 text-sm text-muted-foreground">
              {labels[kind]}
              <PillButton tone="ghost" onClick={state.retry}>
                <RefreshCwIcon /> {gt`Retry`}
              </PillButton>
            </div>
          ) : null;
        })}
        {!visible.length && (
          <SettingsNote boxed>
            {supported.some((k) => resources[k].loading) ? (
              <TouchLoading page />
            ) : (
              gt`No matching plugins`
            )}
          </SettingsNote>
        )}
        <div className="grid grid-cols-1 gap-x-8 @min-[40rem]:grid-cols-2">
          {visible.slice(0, expanded ? undefined : term ? 25 : 60).map((row) => (
            <article
              data-aios-kind={row.kind}
              key={row.key}
              aria-label={row.name + " · " + labels[row.kind]}
              className="relative -mx-2 flex min-w-0 items-center gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-foreground/[0.035]"
            >
              <ExtensionIcon kind={row.kind} id={row.icon} source={row.skill?.git} />
              <button
                type="button"
                className="min-w-0 flex-1 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-pac-focus"
                aria-label={row.name}
                onClick={() => setFocus(row.key)}
              >
                <span className="block truncate text-sm font-semibold leading-5.5">{row.name}</span>
                <span
                  data-pac-extension-description=""
                  className="block truncate text-pac-sm leading-5 text-muted-foreground"
                >
                  <span>{labels[row.kind]}</span>
                  {row.description && (
                    <>
                      {" "}
                      · <span>{row.description}</span>
                    </>
                  )}
                </span>
              </button>
              <div
                data-aios-meta=""
                className="flex shrink-0 flex-col items-end gap-0.5 text-xs text-muted-foreground"
              >
                <span
                  className={cn("flex items-center gap-1.5", row.warning && "text-pac-warn-text")}
                >
                  {row.tone && <StatusDot tone={row.tone} />}
                  {row.status}
                </span>
                {row.last ? (
                  <span className="hidden items-center gap-1 @sm:flex">
                    <ClockIcon className="size-3" />
                    {dates.format(new Date(row.last))}
                  </span>
                ) : (
                  row.countLabel && <span className="tabular-nums">{row.countLabel}</span>
                )}
              </div>
              <div data-aios-actions="" className="relative flex shrink-0 items-center gap-1">
                {row.skill && <SkillToggle skill={row.skill} reload={data.skills.reload} />}
                <button
                  type="button"
                  className="grid size-7 place-items-center rounded-md hover:bg-muted pointer-coarse:size-10"
                  aria-label={gt`Manage` + " " + row.name}
                  onClick={() => setFocus(row.key)}
                >
                  <EllipsisIcon className="size-4" />
                </button>
              </div>
            </article>
          ))}
        </div>
        {visible.length > (term ? 25 : 60) && (
          <PillButton className="mt-4" onClick={() => setExpanded(!expanded)}>
            {expanded ? gt`Show less` : gt`View all ${{ count: visible.length }}`}
          </PillButton>
        )}
      </div>
      {dialogs}
    </SettingsPageBody>
  );
}

function ExtensionDetailHeader(props: { readonly entry: Entry; readonly transport?: string }) {
  const { entry, transport } = props;
  const compact = usePacCompact();

  return (
    <div className="flex items-center gap-3 pr-10">
      <ExtensionIcon kind={entry.kind} id={entry.icon} source={entry.skill?.git} size="lg" />
      <div className="min-w-0">
        <DialogTitle>
          <Tooltip>
            <TooltipTrigger render={<span className="line-clamp-2 leading-6" />}>
              {entry.name}
            </TooltipTrigger>
            <TooltipPopup>{entry.name}</TooltipPopup>
          </Tooltip>
        </DialogTitle>
        <DialogDescription className="mt-1">
          <span className="flex items-center gap-2 leading-4 whitespace-nowrap">
            {labels[entry.kind]}
            {transport && <> · {transport.toUpperCase()}</>}
            <span className="flex min-w-0 items-center gap-1.5">
              {entry.tone && <StatusDot tone={entry.tone} />}
              <Tooltip>
                <TooltipTrigger render={<span className="truncate" />}>
                  {entry.status}
                </TooltipTrigger>
                <TooltipPopup>{entry.status}</TooltipPopup>
              </Tooltip>
            </span>
          </span>
        </DialogDescription>
      </div>
    </div>
  );
}

function InstalledPlugin({ plugin }: { plugin: PacHarnessPlugin }) {
  const gt = useGT();
  const name = HARNESS_SOURCE_NAMES[plugin.source];
  const command = plugin.source === "claude" ? "/plugin" : "/plugins";
  const source = plugin.id.slice(plugin.id.lastIndexOf("@") + 1);
  return (
    <>
      <p data-aios-caption="">{gt`Install location`}</p>
      <dl data-aios-meta="">
        <div>
          <dt>
            {plugin.source === "codex" ? (
              <span data-aios-codex="">
                <OpenAI className="size-5" />
              </span>
            ) : (
              <ExtensionIcon kind="plugin" id={plugin.source} size="sm" />
            )}
            {gt`Agent`}
          </dt>
          <dd>
            {name}
            {plugin.projectOnly && <> · {gt`Project only`}</>}
          </dd>
        </div>
        {plugin.version && (
          <div>
            <dt>{gt`Version`}</dt>
            <dd>{plugin.version}</dd>
          </div>
        )}
        <div>
          <dt>{gt`Source`}</dt>
          <dd>{source || plugin.id}</dd>
        </div>
      </dl>
      <p data-aios-caption="">{gt`Open ${{ name }} and enter ${{ command }} to manage this plugin.`}</p>
    </>
  );
}

function McpServerDetail({
  entry,
  server,
  installed,
  onClose,
  onReauthorize,
}: {
  entry: Entry;
  server: McpServerInfo;
  installed: Installed;
  onClose: () => void;
  onReauthorize: () => void;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const open = useOpenMemoryView();
  const api = usePacApi();
  const { tools, data } = installed;
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const serverTools = entry.tools ?? [];
  const presetId = (undefined);
  const { query, setQuery, filter, setFilter, visible } = useConnectorToolFilter(
    serverTools,
    presetId,
  );
  const reload = () => {
    tools.reload();
    data.servers.reload();
  };
  const sync = async () => {
    if (!api || syncing) return;
    setSyncing(true);
    setError(null);
    try {
      await api.post(TOOLKIT.sync(server.name), {});
      reload();
    } catch (cause) {
      setError(cause);
      data.servers.reload();
    }
    setSyncing(false);
  };
  return (
    <Dialog open onOpenChange={(value) => !value && onClose()}>
      <DialogPopup
        data-pac-task-dialog=""
        data-aios-task={(undefined)}
        variant="solid"
        className={cn("max-w-2xl", server.toolCount > 5 && "h-[min(82dvh,728px)] max-sm:h-[92dvh]")}
      >
        <DialogHeader>
          <ExtensionDetailHeader entry={entry} transport={server.transport} />
          {(serverTools.length > 0) && (
            <div className="mt-3">
              <ConnectorToolsToolbar
                total={serverTools.length}
                filter={filter}
                onFilterChange={setFilter}
                query={query}
                onQueryChange={setQuery}
              />
            </div>
          )}
        </DialogHeader>
        <DialogPanel>

          {server.health === "down" && server.healthError && (
            <InlineError error={new Error(server.healthError)} />
          )}
          {tools.error ? (
            <div>
              <InlineError error={tools.error} />
              <PillButton onClick={tools.reload}>{gt`Retry`}</PillButton>
            </div>
          ) : ((tools.loading)) && !tools.data ? (
            <SettingsNote>
              <TouchLoading />
            </SettingsNote>
          ) : (
            <ConnectorToolsList
              presetId={presetId}
              tools={visible}
              total={serverTools.length}
              onChanged={reload}
            />
          )}
        </DialogPanel>
        <DialogFooter variant="bare">
          <div className="flex w-full flex-col">
            <InlineError error={error} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              {server.needsSignIn ? (
                <PillButton onClick={onReauthorize}>
                  <T>Sign in</T>
                </PillButton>
              ) : (
                !server.disabled && (
                  <PillButton tone="ghost" disabled={!api || syncing} onClick={() => void sync()}>
                    {syncing ? <Spinner size="sm" /> : <RefreshCwIcon />}
                    <T>Sync tools</T>
                  </PillButton>
                )
              )}
              <PillButton className="ml-auto" onClick={() => open(manage.mcp)}>
                <Settings2Icon />
                {gt`Manage`}
              </PillButton>
            </div>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ExtensionDetail({
  entry,
  installed,
  onClose,
  onReauthorize,
}: {
  entry: Entry;
  installed: Installed;
  onClose: () => void;
  onReauthorize: () => void;
}) {
  const gt = useGT();
  const compact = usePacCompact();
  const open = useOpenMemoryView();
  if (entry.server) {
    return (
      <McpServerDetail
        entry={entry}
        server={entry.server}
        installed={installed}
        onClose={onClose}
        onReauthorize={onReauthorize}
      />
    );
  }
  return (
    <Dialog open onOpenChange={(value) => !value && onClose()}>
      <DialogPopup
        data-aios-task={(undefined)}
        data-pac-task-dialog={(undefined)}
        data-pac-dialog={("")}
        variant="solid"
      >
        <DialogHeader>
          <ExtensionDetailHeader entry={entry} />
        </DialogHeader>
        <DialogPanel>

          {((
            <p className="select-text text-sm leading-6 whitespace-pre-wrap wrap-anywhere">
              {entry.description}
            </p>
          ))}
        </DialogPanel>
        <DialogFooter variant="bare">
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            {(entry.skill) && (
              <SkillToggle skill={entry.skill} reload={installed.data.skills.reload} />
            )}
            <PillButton className="ml-auto" onClick={() => open(manage[entry.kind])}>
              {(<Settings2Icon />)}
              {(gt`Manage`)}
            </PillButton>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
